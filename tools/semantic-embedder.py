#!/usr/bin/env python3
"""Shared lightweight multilingual sentence embedding worker (MiniLM-L12-v2 INT8 ONNX).

Used by BOTH Page A (auto semantic plot scoring) and Page B (Web-AI plot-to-track matching).
Pure CPU via onnxruntime + tokenizers + numpy; ~0.2s per episode, <150MB RAM.
"""

import argparse
import json
import os
from pathlib import Path
import sys
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer


class SemanticEmbedder:
    def __init__(self, model_dir: str, max_length: int = 192, intra_threads: int = 4):
        base = Path(model_dir)
        model_path = base / "model_quantized.onnx"
        if not model_path.exists():
            model_path = base / "model.onnx"
        tok_path = base / "tokenizer.json"
        if not model_path.exists() or not tok_path.exists():
            raise FileNotFoundError(f"语义模型文件不完整: {model_dir}")

        self.tokenizer = Tokenizer.from_file(str(tok_path))
        self.tokenizer.enable_truncation(max_length=max_length)
        self.tokenizer.enable_padding(pad_id=0, pad_token="<pad>")

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = intra_threads
        opts.inter_op_num_threads = 1
        opts.log_severity_level = 3
        self.sess = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"], sess_options=opts)
        self.input_names = {inp.name for inp in self.sess.get_inputs()}

    def encode(self, texts: list[str], batch_size: int = 32) -> np.ndarray:
        if not texts:
            return np.zeros((0, 384), dtype=np.float32)
        all_vecs = []
        for i in range(0, len(texts), batch_size):
            batch = [str(t or "").strip() or " " for t in texts[i : i + batch_size]]
            encoded = self.tokenizer.encode_batch(batch)
            input_ids = np.array([e.ids for e in encoded], dtype=np.int64)
            attention_mask = np.array([e.attention_mask for e in encoded], dtype=np.int64)
            feeds = {"input_ids": input_ids, "attention_mask": attention_mask}
            if "token_type_ids" in self.input_names:
                feeds["token_type_ids"] = np.zeros_like(input_ids, dtype=np.int64)
            hidden = self.sess.run(None, feeds)[0]  # [B, L, 384]
            mask = attention_mask[:, :, None].astype(np.float32)
            pooled = np.sum(hidden * mask, axis=1) / np.maximum(np.sum(mask, axis=1), 1e-9)
            norms = np.linalg.norm(pooled, axis=1, keepdims=True)
            normalized = pooled / np.maximum(norms, 1e-9)
            all_vecs.append(normalized.astype(np.float32))
        return np.vstack(all_vecs)


def handle_request(embedder: SemanticEmbedder, payload: dict, proto_cache: dict) -> dict:
    queries = payload.get("queries") or []
    prototypes = payload.get("prototypes") or {}
    tracks = payload.get("tracks") or []

    # Cache prototype vectors by key signature across episodes in --serve mode
    proto_keys = list(prototypes.keys())
    proto_sig = json.dumps(prototypes, ensure_ascii=False, sort_keys=True)
    if proto_keys:
        if proto_cache.get("proto_sig") != proto_sig:
            proto_cache["proto_sig"] = proto_sig
            proto_cache["proto_keys"] = proto_keys
            proto_cache["proto_vecs"] = embedder.encode([prototypes[k] for k in proto_keys])
        p_keys = proto_cache["proto_keys"]
        p_vecs = proto_cache["proto_vecs"]
    else:
        p_keys, p_vecs = [], np.zeros((0, 384), dtype=np.float32)

    # Cache track description vectors across episodes in --serve mode
    track_sig = json.dumps(tracks, ensure_ascii=False)
    if tracks:
        if proto_cache.get("track_sig") != track_sig:
            proto_cache["track_sig"] = track_sig
            proto_cache["track_ids"] = [t["id"] for t in tracks]
            proto_cache["track_vecs"] = embedder.encode([t.get("text", "") for t in tracks])
        t_ids = proto_cache["track_ids"]
        t_vecs = proto_cache["track_vecs"]
    else:
        t_ids, t_vecs = [], np.zeros((0, 384), dtype=np.float32)

    q_vecs = embedder.encode(queries)
    mood_results = []
    track_results = []
    if len(q_vecs) and len(p_vecs):
        sims = q_vecs @ p_vecs.T  # [Q, P]
        for row in sims:
            mood_results.append({p_keys[j]: round(float(row[j]), 4) for j in range(len(p_keys))})
    if len(q_vecs) and len(t_vecs):
        tsims = q_vecs @ t_vecs.T  # [Q, T]
        top_k = min(len(t_ids), int(payload.get("topTracks", 40)))
        for row in tsims:
            idx = np.argsort(-row)[:top_k]
            track_results.append({t_ids[int(j)]: round(float(row[int(j)]), 4) for j in idx})

    return {"ok": True, "moodScores": mood_results, "trackScores": track_results}


def main() -> None:
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--serve", action="store_true", help="Read JSONL requests from stdin and emit JSONL responses")
    parser.add_argument("--threads", type=int, default=min(4, max(2, (os.cpu_count() or 4) // 2)))
    args = parser.parse_args()

    embedder = SemanticEmbedder(args.model_dir, intra_threads=args.threads)
    cache: dict = {}

    if args.serve:
        print(json.dumps({"ready": True}), flush=True)
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
                resp = handle_request(embedder, req, cache)
            except Exception as exc:
                resp = {"ok": False, "error": str(exc)}
            print(json.dumps(resp, ensure_ascii=False), flush=True)
    else:
        raw = sys.stdin.read()
        req = json.loads(raw)
        resp = handle_request(embedder, req, cache)
        print(json.dumps(resp, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()

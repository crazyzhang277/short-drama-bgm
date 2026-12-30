#!/usr/bin/env python3
"""Optional faster-whisper sidecar used by the Node MVP when --transcribe is set."""

import argparse
import json
import os
from pathlib import Path
import runpy
import sys


def _maybe_dispatch_subtool() -> bool:
    """Allow the bundled PyInstaller sidecar EXE to run vocal detection and semantic embedding
    using the exact same bundled Python/ONNX/NumPy/Tokenizers runtime (zero duplicate DLLs)."""
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass
    if len(sys.argv) >= 3 and sys.argv[1] == "--tool":
        tool = sys.argv[2]
        mapping = {
            "vocal": "vocal-detector.py",
            "semantic": "semantic-embedder.py",
        }
        script_name = mapping.get(tool)
        if not script_name:
            raise SystemExit(f"Unsupported sidecar --tool: {tool}")
        candidates = []
        if getattr(sys, "_MEIPASS", None):
            candidates.append(Path(sys._MEIPASS) / "sidecar_scripts" / script_name)
        candidates.append(Path(sys.executable).resolve().parent / "_internal" / "sidecar_scripts" / script_name)
        candidates.append(Path(__file__).resolve().parent / script_name)
        target = next((p for p in candidates if p.exists()), None)
        if not target:
            raise SystemExit(f"Missing bundled sidecar script: {script_name}")
        sys.argv = [str(target)] + sys.argv[3:]
        runpy.run_path(str(target), run_name="__main__")
        return True
    return False


def main() -> None:
    if _maybe_dispatch_subtool():
        return
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--model", default="small")
    parser.add_argument("--language", default=os.environ.get("FASTER_WHISPER_LANGUAGE", "auto"))
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--compute-type", default="int8")
    args = parser.parse_args()

    try:
        from faster_whisper import WhisperModel
    except ImportError as exc:
        raise SystemExit("缺少 faster-whisper。请先安装后再使用 --transcribe。") from exc

    model = WhisperModel(args.model, device=args.device, compute_type=args.compute_type)
    language = None if args.language.strip().lower() in {"", "auto", "detect"} else args.language.strip()
    segments, info = model.transcribe(
        str(Path(args.input)),
        language=language,
        vad_filter=True,
        word_timestamps=True,
    )
    result = [
        {"start": float(segment.start), "end": float(segment.end), "text": segment.text.strip(),
         "words": [{"start": float(word.start), "end": float(word.end), "word": word.word,
                    "probability": float(word.probability)} for word in (segment.words or []) if word.end > word.start]}
        for segment in segments
        if segment.end > segment.start
    ]
    Path(args.output).write_text(
        json.dumps({"provider": "faster-whisper", "analysis_version": "words-v1", "word_timestamps": True, "language": info.language, "language_probability": info.language_probability, "segments": result}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()

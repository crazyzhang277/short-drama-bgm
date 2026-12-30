#!/usr/bin/env python3
"""Universal fast pure-music / vocal detector using RMVPE-ONNX INT8 + Silero VAD v6.

100% waveform-only: never inspects filenames, folders, or external CSV labels.
Works across languages (Chinese, English, Korean, Japanese, etc.) and genres
(pop, rap, R&B, orchestral, electronic, vocal chops).
"""

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import time
import numpy as np
import onnxruntime as ort


SAMPLE_RATE = 16000
N_FFT = 1024
HOP_LENGTH = 160
N_MELS = 128
FMIN = 30.0
FMAX = 8000.0
WINDOW_SECONDS = 6.0


def _hz_to_mel_htk(hz: np.ndarray) -> np.ndarray:
    return 2595.0 * np.log10(1.0 + hz / 700.0)


def _mel_to_hz_htk(mel: np.ndarray) -> np.ndarray:
    return 700.0 * (10.0 ** (mel / 2595.0) - 1.0)


def build_mel_basis() -> np.ndarray:
    """Exact HTK mel filterbank matching RVC RMVPE (sr=16000, n_fft=1024, 128 mels, 30-8000Hz)."""
    n_freqs = N_FFT // 2 + 1
    fft_freqs = np.linspace(0.0, SAMPLE_RATE / 2.0, n_freqs, dtype=np.float64)
    mel_min = _hz_to_mel_htk(np.array([FMIN]))[0]
    mel_max = _hz_to_mel_htk(np.array([FMAX]))[0]
    mels = np.linspace(mel_min, mel_max, N_MELS + 2, dtype=np.float64)
    hz = _mel_to_hz_htk(mels)
    ramps = hz[:, None] - fft_freqs[None, :]
    fdiff = np.diff(hz)
    weights = np.zeros((N_MELS, n_freqs), dtype=np.float64)
    for i in range(N_MELS):
        lower = -ramps[i] / fdiff[i]
        upper = ramps[i + 2] / fdiff[i + 1]
        weights[i] = np.maximum(0.0, np.minimum(lower, upper))
    enorm = 2.0 / (hz[2 : N_MELS + 2] - hz[:N_MELS])
    weights *= enorm[:, None]
    return weights.astype(np.float32)


MEL_BASIS = build_mel_basis()
HANN_WINDOW = np.hanning(N_FFT + 1)[:-1].astype(np.float32)


def compute_log_mel(audio: np.ndarray) -> tuple[np.ndarray, int]:
    """Compute [1, 128, T_padded] HTK log-mel spectrogram for RMVPE."""
    pad = N_FFT // 2
    if len(audio) < N_FFT:
        audio = np.pad(audio, (0, N_FFT - len(audio)))
    padded = np.pad(audio, (pad, pad), mode="reflect")
    n_frames = 1 + (len(padded) - N_FFT) // HOP_LENGTH
    stride = padded.strides[0]
    frames = np.lib.stride_tricks.as_strided(
        padded,
        shape=(n_frames, N_FFT),
        strides=(HOP_LENGTH * stride, stride),
    )
    spec = np.abs(np.fft.rfft(frames * HANN_WINDOW[None, :], axis=1)).astype(np.float32)
    mel = MEL_BASIS @ spec.T
    log_mel = np.log(np.maximum(mel, 1e-5))
    rem = n_frames % 32
    if rem:
        log_mel = np.pad(log_mel, ((0, 0), (0, 32 - rem)), mode="edge")
    return log_mel[None, :, :].astype(np.float32), n_frames


def decode_audio_mono_16k(file_path: str, ffmpeg: str) -> np.ndarray:
    proc = subprocess.run(
        [
            ffmpeg, "-hide_banner", "-loglevel", "error",
            "-i", file_path, "-vn", "-ac", "1", "-ar", str(SAMPLE_RATE),
            "-f", "f32le", "pipe:1",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"FFmpeg decode failed: {proc.stderr.decode('utf-8', 'ignore')[:300]}")
    if not proc.stdout:
        return np.zeros(0, dtype=np.float32)
    return np.frombuffer(proc.stdout, dtype=np.float32)


def detect_onset_cue_in(audio: np.ndarray, duration: float) -> dict:
    """Compute smart introCueIn (effective audio start) and impactCueIn (first energy rise)."""
    if len(audio) < SAMPLE_RATE:
        return {"introCueIn": 0.0, "impactCueIn": 0.0}
    hop = SAMPLE_RATE // 4  # 0.25s frames
    n_frames = min(len(audio) // hop, int(min(duration, 24.0) * 4))
    if n_frames < 4:
        return {"introCueIn": 0.0, "impactCueIn": 0.0}
    rms = np.array(
        [math.sqrt(float(np.mean(audio[i * hop : (i + 1) * hop] ** 2)) + 1e-12) for i in range(n_frames)],
        dtype=np.float32,
    )
    mid_start = int(len(audio) * 0.25)
    mid_end = int(len(audio) * 0.75)
    mid_rms = math.sqrt(float(np.mean(audio[mid_start:mid_end] ** 2)) + 1e-12) if mid_end > mid_start else float(np.max(rms))
    intro_th = max(0.012, mid_rms * 0.18)
    impact_th = max(0.03, mid_rms * 0.55)
    intro_idx = next((i for i, v in enumerate(rms) if v >= intro_th), 0)
    impact_idx = next((i for i, v in enumerate(rms) if v >= impact_th), intro_idx)
    intro_sec = round(min(12.0, max(0.0, intro_idx * 0.25 - 0.15)), 2) if intro_idx * 0.25 >= 1.2 else 0.0
    impact_sec = round(min(16.0, max(intro_sec, impact_idx * 0.25 - 0.15)), 2) if impact_idx * 0.25 >= 2.0 else intro_sec
    return {"introCueIn": intro_sec, "impactCueIn": impact_sec}


def find_silero_vad_path(explicit: str | None = None) -> str | None:
    if explicit and os.path.exists(explicit):
        return explicit
    candidates = []
    if getattr(sys, "_MEIPASS", None):
        candidates.append(Path(sys._MEIPASS) / "faster_whisper/assets/silero_vad_v6.onnx")
    exe_dir = Path(sys.executable).resolve().parent
    candidates.extend([
        exe_dir / "_internal/faster_whisper/assets/silero_vad_v6.onnx",
        exe_dir / "faster_whisper/assets/silero_vad_v6.onnx",
        Path(__file__).resolve().parent.parent / "runtime/transcriber/bgm-transcriber/_internal/faster_whisper/assets/silero_vad_v6.onnx",
        Path(__file__).resolve().parent.parent / ".venv/Lib/site-packages/faster_whisper/assets/silero_vad_v6.onnx",
    ])
    for p in candidates:
        if p.exists():
            return str(p)
    return None


class SileroVadRunner:
    def __init__(self, model_path: str):
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 1
        opts.inter_op_num_threads = 1
        opts.log_severity_level = 3
        self.sess = ort.InferenceSession(model_path, providers=["CPUExecutionProvider"], sess_options=opts)
        self.inputs = {inp.name: inp for inp in self.sess.get_inputs()}

    def run(self, audio: np.ndarray) -> np.ndarray:
        """Return per-32ms speech probability array for 16kHz mono float32 audio."""
        win = 512
        ctx = 64
        rem = len(audio) % win
        if rem:
            audio = np.pad(audio, (0, win - rem))
        n_chunks = len(audio) // win
        if n_chunks == 0:
            return np.zeros(0, dtype=np.float32)
        out = np.empty(n_chunks, dtype=np.float32)
        if "state" in self.inputs:
            state = np.zeros((2, 1, 128), dtype=np.float32)
            context = np.zeros((1, ctx), dtype=np.float32)
            for i in range(n_chunks):
                chunk = audio[i * win : (i + 1) * win][None, :]
                inp = np.concatenate([context, chunk], axis=1)
                prob, state = self.sess.run(None, {"input": inp, "state": state})
                out[i] = float(np.asarray(prob).flat[0])
                context = inp[:, -ctx:]
        else:
            h_shape = [1 if not isinstance(d, int) else d for d in self.inputs["h"].shape]
            c_shape = [1 if not isinstance(d, int) else d for d in self.inputs["c"].shape]
            h = np.zeros(h_shape, dtype=np.float32)
            c = np.zeros(c_shape, dtype=np.float32)
            context = np.zeros((1, ctx), dtype=np.float32)
            for i in range(n_chunks):
                chunk = audio[i * win : (i + 1) * win][None, :]
                inp = np.concatenate([context, chunk], axis=1)
                feeds = {"input": inp, "h": h, "c": c}
                if "sr" in self.inputs:
                    feeds["sr"] = np.array(SAMPLE_RATE, dtype=np.int64)
                prob, h, c = self.sess.run(None, feeds)
                out[i] = float(np.asarray(prob).flat[0])
                context = inp[:, -ctx:]
        return out


class UniversalVocalDetector:
    """Generic waveform-only vocal detector:
    - RMVPE-ONNX INT8 (HTK mel) for polyphonic singing across any language/genre
    - Silero VAD v6 for rap / spoken-word / dialogue snippets
    - Middle-outward 5x8s windowing with early-exit for 5-7x speedup on CPU
    """

    def __init__(self, rmvpe_path: str, vad_path: str | None = None, intra_threads: int = 4, shared_rmvpe=None):
        if shared_rmvpe is not None:
            self.rmvpe = shared_rmvpe
        else:
            opts = ort.SessionOptions()
            opts.intra_op_num_threads = intra_threads
            opts.inter_op_num_threads = 1
            opts.log_severity_level = 3
            self.rmvpe = ort.InferenceSession(rmvpe_path, providers=["CPUExecutionProvider"], sess_options=opts)
        self.rmvpe_in = self.rmvpe.get_inputs()[0].name
        self.vad = SileroVadRunner(vad_path) if vad_path else None

    def _select_windows(self, audio: np.ndarray) -> list[tuple[float, np.ndarray]]:
        """Select 5 representative 8-second windows in middle-outward order (or full track if <=44s)."""
        total = len(audio)
        dur = total / SAMPLE_RATE
        win_samples = int(WINDOW_SECONDS * SAMPLE_RATE)
        if dur <= 44.0:
            # Scan 100% of short tracks in 8s blocks starting from middle
            n_blocks = max(1, math.ceil(total / win_samples))
            mid = n_blocks // 2
            order = sorted(range(n_blocks), key=lambda i: abs(i - mid))
            return [(i * WINDOW_SECONDS, audio[i * win_samples : min(total, (i + 1) * win_samples)]) for i in order]
        # Middle-outward fractions covering verse 1, chorus 1, bridge, chorus 2, intro/outro
        fracs = (0.38, 0.58, 0.20, 0.78, 0.08)
        windows = []
        span = max(1, total - win_samples)
        for frac in fracs:
            start = int(frac * span)
            windows.append((start / SAMPLE_RATE, audio[start : start + win_samples]))
        return windows

    def analyze_file(self, file_path: str, ffmpeg: str, early_exit: bool = True) -> dict:
        t0 = time.time()
        audio = decode_audio_mono_16k(file_path, ffmpeg)
        duration = len(audio) / SAMPLE_RATE
        if duration < 0.5:
            return {
                "file": file_path,
                "status": "unknown",
                "complete": False,
                "duration": duration,
                "reason": "音频过短",
                "elapsedMs": int((time.time() - t0) * 1000),
            }

        cue = detect_onset_cue_in(audio, duration)
        windows = self._select_windows(audio)

        intervals = []
        max_salience = 0.0
        best_win_r90 = 0.0
        best_win_r93 = 0.0
        total_r90_sec = 0.0
        total_r93_sec = 0.0
        total_vad_sec = 0.0
        total_vad_soft_sec = 0.0
        max_vad = 0.0
        windows_scanned = 0
        early_stopped = False

        for win_start, seg in windows:
            if len(seg) < SAMPLE_RATE // 4:
                continue
            windows_scanned += 1
            seg_dur = len(seg) / SAMPLE_RATE

            # 1. RMVPE polyphonic singing salience (HTK mel, 10ms frames)
            mel, n_frames = compute_log_mel(seg)
            salience = self.rmvpe.run(None, {self.rmvpe_in: mel})[0][0, :n_frames, :]
            frame_max = np.max(salience, axis=1)
            win_peak = float(np.max(frame_max)) if len(frame_max) else 0.0
            if win_peak > max_salience:
                max_salience = win_peak

            win_r90 = float(np.mean(frame_max >= 0.90))
            win_r93 = float(np.mean(frame_max >= 0.93))
            if win_r90 > best_win_r90:
                best_win_r90 = win_r90
            if win_r93 > best_win_r93:
                best_win_r93 = win_r93
            total_r90_sec += float(np.sum(frame_max >= 0.90) * 0.01)
            total_r93_sec += float(np.sum(frame_max >= 0.93) * 0.01)

            if win_r90 >= 0.05 or win_r93 >= 0.015:
                # Locate strongest local vocal sub-span for UI auditioning
                idx_hi = np.where(frame_max >= 0.90)[0]
                if len(idx_hi):
                    iv_start = win_start + float(idx_hi[0]) * 0.01
                    iv_end = min(duration, win_start + float(idx_hi[-1]) * 0.01 + 0.5)
                    intervals.append({
                        "start": round(iv_start, 2),
                        "end": round(max(iv_start + 1.0, iv_end), 2),
                        "label": "Singing",
                        "score": round(win_peak, 3),
                    })

            # 2. Silero VAD for unpitched rap / spoken-word / dialogue snippets
            if self.vad is not None:
                vprobs = self.vad.run(seg)
                if len(vprobs):
                    vp_max = float(np.max(vprobs))
                    if vp_max > max_vad:
                        max_vad = vp_max
                    vad_sec = float(np.sum(vprobs >= 0.55) * (512 / SAMPLE_RATE))
                    vad_soft = float(np.sum(vprobs >= 0.25) * (512 / SAMPLE_RATE))
                    total_vad_sec += vad_sec
                    total_vad_soft_sec += vad_soft
                    if vad_sec >= 0.8 or vad_soft >= 1.2:
                        intervals.append({
                            "start": round(win_start, 2),
                            "end": round(min(duration, win_start + seg_dur), 2),
                            "label": "Speech/Rap",
                            "score": round(vp_max, 3),
                        })

            # Fast early-exit when unmistakable singing or rap is confirmed
            if early_exit and (
                (best_win_r90 >= 0.075 and best_win_r93 >= 0.022 and max_salience >= 0.95)
                or best_win_r90 >= 0.14
                or total_vad_sec >= 1.8
            ):
                early_stopped = True
                break
            # Fast-pass after 3 core middle windows (18s) if unequivocally clean instrumental
            if early_exit and windows_scanned >= 3 and max_salience < 0.88 and total_vad_soft_sec < 0.25 and best_win_r90 == 0.0:
                early_stopped = True
                break

        intervals.sort(key=lambda x: x["start"])
        merged = []
        for iv in intervals:
            if merged and iv["start"] <= merged[-1]["end"] + 1.0 and iv["label"] == merged[-1]["label"]:
                merged[-1]["end"] = max(merged[-1]["end"], iv["end"])
                merged[-1]["score"] = max(merged[-1]["score"], iv["score"])
            else:
                merged.append(iv)

        # Calibrated universal pure-music decision boundaries (zero CSV/filename dependence):
        # - True singing across EN/ZH/KR hits max>=0.95, bestW90>=0.075, bestW93>=0.022
        # - Spoken/rap hits vadSec>=1.2
        is_vocal = (
            (max_salience >= 0.945 and best_win_r90 >= 0.065 and best_win_r93 >= 0.018)
            or best_win_r90 >= 0.12
            or total_r93_sec >= 0.65
            or total_vad_sec >= 1.2
            or total_vad_soft_sec >= 1.6
        )
        is_uncertain = (not is_vocal) and (
            (max_salience >= 0.925 and best_win_r90 >= 0.016)
            or total_vad_sec >= 0.45
            or total_vad_soft_sec >= 0.85
        )
        status = "vocal" if is_vocal else ("unknown" if is_uncertain else "instrumental")

        return {
            "file": file_path,
            "status": status,
            "complete": True,
            "duration": round(duration, 2),
            "maxVocal": round(max(best_win_r90, max_vad if total_vad_sec >= 0.5 else 0.0), 3),
            "maxSalience": round(max_salience, 3),
            "bestWinR90": round(best_win_r90, 4),
            "bestWinR93": round(best_win_r93, 4),
            "totalR90Sec": round(total_r90_sec, 2),
            "totalR93Sec": round(total_r93_sec, 2),
            "vadSec": round(total_vad_sec, 2),
            "maxVad": round(max_vad, 3),
            "windowsScanned": windows_scanned,
            "totalWindows": len(windows),
            "earlyStopped": early_stopped,
            "intervals": merged[:20],
            "introCueIn": cue["introCueIn"],
            "impactCueIn": cue["impactCueIn"],
            "elapsedMs": int((time.time() - t0) * 1000),
        }


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass
    parser = argparse.ArgumentParser()
    parser.add_argument("--rmvpe", required=True, help="Path to rmvpe_int8.onnx")
    parser.add_argument("--vad", default=None, help="Optional path to silero_vad_v6.onnx")
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--workers", type=int, default=min(4, max(2, (os.cpu_count() or 4) // 2)))
    parser.add_argument("--no-early-exit", action="store_true")
    parser.add_argument("--files-json", help="JSON file containing array of audio file paths")
    parser.add_argument("files", nargs="*")
    args = parser.parse_args()

    file_list = list(args.files)
    if args.files_json:
        file_list.extend(json.loads(Path(args.files_json).read_text(encoding="utf-8")))
    if not file_list:
        raise SystemExit("No input audio files provided.")

    vad_path = find_silero_vad_path(args.vad)
    workers = max(1, min(args.workers, 2, len(file_list)))
    # Share ONE RMVPE ONNX session across threads (~240 MB RAM instead of 4x ~850 MB) while ffmpeg decodes concurrently
    shared_opts = ort.SessionOptions()
    shared_opts.intra_op_num_threads = max(2, min(4, os.cpu_count() or 4))
    shared_opts.inter_op_num_threads = 1
    shared_opts.log_severity_level = 3
    shared_rmvpe = ort.InferenceSession(args.rmvpe, providers=["CPUExecutionProvider"], sess_options=shared_opts)

    def worker_init_and_run(batch: list[str]) -> list[dict]:
        det = UniversalVocalDetector(args.rmvpe, vad_path=vad_path, shared_rmvpe=shared_rmvpe)
        out = []
        for fp in batch:
            try:
                res = det.analyze_file(fp, args.ffmpeg, early_exit=not args.no_early_exit)
            except Exception as exc:
                res = {"file": fp, "status": "unknown", "complete": False, "reason": str(exc)}
            print(json.dumps(res, ensure_ascii=False), flush=True)
            out.append(res)
        return out

    shards = [file_list[i::workers] for i in range(workers)]
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = [pool.submit(worker_init_and_run, shard) for shard in shards if shard]
        for fut in as_completed(futs):
            fut.result()


if __name__ == "__main__":
    main()

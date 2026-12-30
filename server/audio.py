"""디코딩, 재생용 조각 저장/복원, 파형 요약."""
import base64
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import imageio_ffmpeg
import numpy as np
import soundfile as sf

from .config import SEG, SR, STEMS

FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
NOWIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def decode(path: Path, max_seconds: float) -> np.ndarray:
    """어떤 형식이든 44.1kHz 스테레오 float32 (2, n)으로."""
    p = subprocess.run(
        [FFMPEG, "-v", "error", "-nostdin", "-i", str(path), "-vn", "-t", str(max_seconds),
         "-ac", "2", "-ar", str(SR), "-f", "f32le", "-"],
        capture_output=True, creationflags=NOWIN)
    if p.returncode or len(p.stdout) < SR * 8:
        raise ValueError("오디오를 읽을 수 없는 파일입니다.")
    return np.frombuffer(p.stdout, np.float32).reshape(-1, 2).T.copy()


def write_segments(folder: Path, stems: dict) -> dict:
    """스템을 6초 FLAC 조각으로 저장. 무음 조각은 파일을 만들지 않고 목록에서 뺀다."""
    folder.mkdir(parents=True, exist_ok=True)
    present = {s: [] for s in STEMS}
    jobs = []
    for s in STEMS:
        x = stems[s]
        for i in range((x.shape[1] + SEG - 1) // SEG):
            part = x[:, i * SEG:(i + 1) * SEG]
            if np.abs(part).max() < 10 ** (-60 / 20):
                continue
            present[s].append(i)
            jobs.append((folder / f"{s}_{i}.flac", part))

    def w(job):
        sf.write(job[0], np.clip(job[1].T, -1, 1), SR, format="FLAC", subtype="PCM_16")
    with ThreadPoolExecutor(8) as ex:
        list(ex.map(w, jobs))
    return present


def read_stem(folder: Path, stem: str, present: list, n: int) -> np.ndarray:
    out = np.zeros((2, n), np.float32)

    def r(i):
        x, _ = sf.read(folder / f"{stem}_{i}.flac", dtype="float32")
        out[:, i * SEG:i * SEG + len(x)] = x.T
    with ThreadPoolExecutor(8) as ex:
        list(ex.map(r, present))
    return out


def peaks(x: np.ndarray, per_sec=20) -> str:
    hop = SR // per_sec
    m = np.abs(x).max(0)
    m = np.pad(m, (0, -len(m) % hop)).reshape(-1, hop).max(1)
    return base64.b64encode((np.clip(m, 0, 1) * 255).astype(np.uint8).tobytes()).decode()


def encode(x: np.ndarray, out: Path, codec: list):
    p = subprocess.run(
        [FFMPEG, "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "2", "-i", "-", *codec, str(out)],
        input=x.T.astype(np.float32).tobytes(), capture_output=True, creationflags=NOWIN)
    if p.returncode:
        raise RuntimeError(p.stderr.decode(errors="replace"))

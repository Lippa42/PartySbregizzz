"""Wrapper ffmpeg/ffprobe."""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from .config import find_binary

_NO_WINDOW = 0x08000000 if sys.platform == "win32" else 0  # niente console nera su Windows


class MediaError(RuntimeError):
    pass


def _run(args: list[str]) -> subprocess.CompletedProcess:
    p = subprocess.run(args, capture_output=True, text=True, encoding="utf-8",
                       errors="replace", creationflags=_NO_WINDOW)
    if p.returncode != 0:
        raise MediaError(f"{Path(args[0]).name} fallito: {p.stderr.strip()[-800:]}")
    return p


def ffmpeg() -> str:
    b = find_binary("ffmpeg")
    if not b:
        raise MediaError("ffmpeg non trovato (mettilo in engine/bin o nel PATH)")
    return b


def ffprobe() -> str:
    b = find_binary("ffprobe")
    if not b:
        raise MediaError("ffprobe non trovato (mettilo in engine/bin o nel PATH)")
    return b


def duration(path: Path) -> float:
    if find_binary("ffprobe"):
        p = _run([ffprobe(), "-v", "error", "-show_entries", "format=duration",
                  "-of", "json", str(path)])
        return float(json.loads(p.stdout)["format"]["duration"])
    # senza ffprobe (alcune installazioni Mac): la durata si legge dall'output di ffmpeg
    import re
    import subprocess
    r = subprocess.run([ffmpeg(), "-hide_banner", "-i", str(path)], capture_output=True, text=True,
                       encoding="utf-8", errors="replace")
    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", r.stderr)
    if not m:
        raise MediaError(f"durata non leggibile: {path.name}")
    h, mi, se = m.groups()
    return int(h) * 3600 + int(mi) * 60 + float(se)


def to_wav(src: Path, dst: Path, sr: int = 44100, mono: bool = False) -> Path:
    args = [ffmpeg(), "-y", "-v", "error", "-i", str(src), "-vn", "-ar", str(sr)]
    if mono:
        args += ["-ac", "1"]
    else:
        args += ["-ac", "2"]
    _run(args + ["-c:a", "pcm_s16le", str(dst)])
    return dst


def to_opus(src: Path, dst: Path, kbps: int = 160) -> Path:
    _run([ffmpeg(), "-y", "-v", "error", "-i", str(src), "-vn",
          "-c:a", "libopus", "-b:a", f"{kbps}k", "-vbr", "on", str(dst)])
    return dst


def extract_cover(src: Path, dst: Path) -> Path | None:
    """Copertina incorporata in un mp3/m4a/flac, se presente."""
    try:
        _run([ffmpeg(), "-y", "-v", "error", "-i", str(src), "-an", "-frames:v", "1",
              "-vf", "scale='min(600,iw)':-2", str(dst)])
        return dst if dst.exists() and dst.stat().st_size > 0 else None
    except MediaError:
        return None

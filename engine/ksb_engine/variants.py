"""Varianti di tonalita' e velocita' (pre-calcolate con ffmpeg, poi in cache).

Usa il filtro rubberband se ffmpeg lo include (qualita' migliore), altrimenti
asetrate+atempo, che funziona con qualsiasi ffmpeg.
"""
from __future__ import annotations

import subprocess
import threading
from pathlib import Path

from . import media

_rubberband: bool | None = None
_locks: dict[str, threading.Lock] = {}
_global = threading.Lock()


def has_rubberband() -> bool:
    global _rubberband
    if _rubberband is None:
        try:
            p = subprocess.run([media.ffmpeg(), "-hide_banner", "-filters"], capture_output=True,
                               text=True, creationflags=media._NO_WINDOW)
            _rubberband = " rubberband " in p.stdout
        except Exception:
            _rubberband = False
    return _rubberband


def variant_key(semitones: int, tempo: float) -> str:
    return f"s{int(semitones) + 12:02d}_t{int(round(float(tempo) * 100)):03d}"


def _filter(semitones: int, tempo: float, sr: int = 48000) -> str:
    ratio = 2 ** (semitones / 12.0)
    if has_rubberband():
        return f"rubberband=pitch={ratio:.6f}:tempo={tempo:.4f}:pitchq=quality:transients=crisp"
    # asetrate alza/abbassa il tono cambiando anche la velocita', atempo la riporta dove serve
    at = tempo / ratio
    chain = [f"asetrate={int(sr * ratio)}", f"aresample={sr}"]
    while at > 2.0:      # atempo accetta 0.5..2 per stadio
        chain.append("atempo=2.0")
        at /= 2.0
    while at < 0.5:
        chain.append("atempo=0.5")
        at /= 0.5
    chain.append(f"atempo={at:.6f}")
    return ",".join(chain)


def render(song_dir: Path, cache_dir: Path, semitones: int, tempo: float, kbps: int = 160) -> dict:
    semitones = max(-12, min(12, int(semitones)))
    tempo = max(0.5, min(1.5, float(tempo)))
    key = variant_key(semitones, tempo)
    out = cache_dir / key
    with _global:
        lock = _locks.setdefault(str(out), threading.Lock())
    with lock:
        out.mkdir(parents=True, exist_ok=True)
        flt = _filter(semitones, tempo)
        for stem in ("instrumental", "vocals"):
            dst = out / f"{stem}.ogg"
            src = song_dir / f"{stem}.ogg"
            if dst.exists() or not src.exists():
                continue
            tmp = out / f"{stem}.tmp.ogg"
            media._run([media.ffmpeg(), "-y", "-v", "error", "-i", str(src), "-af", flt,
                        "-c:a", "libopus", "-b:a", f"{kbps}k", str(tmp)])
            tmp.replace(dst)
    return {"key": key, "semitones": semitones, "tempo": tempo, "engine": "rubberband" if has_rubberband() else "asetrate"}

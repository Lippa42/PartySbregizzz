"""Analisi musicale per gli sfondi a ritmo: BPM, beat, battere, curve di energia.

Le curve sono campionate a `fps` fotogrammi al secondo e normalizzate 0..1,
cosi' il player (e l'export video) le leggono con un semplice indice = t * fps.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np


def _norm(x: np.ndarray) -> np.ndarray:
    x = np.asarray(x, dtype=np.float64)
    lo, hi = np.percentile(x, 2), np.percentile(x, 98)
    if hi - lo < 1e-9:
        return np.zeros_like(x)
    return np.clip((x - lo) / (hi - lo), 0, 1)


def _resample(curve: np.ndarray, src_rate: float, fps: int, n_out: int) -> np.ndarray:
    t_src = np.arange(len(curve)) / src_rate
    t_out = np.arange(n_out) / fps
    return np.interp(t_out, t_src, curve)


def _smooth(x: np.ndarray, attack: float, release: float) -> np.ndarray:
    """Inviluppo attacco/rilascio: reazione rapida ai colpi, discesa morbida."""
    out = np.empty_like(x)
    v = 0.0
    for i, s in enumerate(x):
        k = attack if s > v else release
        v = v + (s - v) * k
        out[i] = v
    return out


# profili di Krumhansl-Schmuckler per stimare la tonalita'
_MAJ = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
_MIN = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])


def detect_key(y: np.ndarray, sr: int) -> dict:
    import librosa
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr, hop_length=2048).mean(axis=1)
    best = (-2.0, 0, "major")
    for root in range(12):
        c = np.roll(chroma, -root)
        for mode, prof in (("major", _MAJ), ("minor", _MIN)):
            r = float(np.corrcoef(c, prof)[0, 1])
            if r > best[0]:
                best = (r, root, mode)
    from .dsp import key_name
    return {"root": best[1], "mode": best[2], "name": key_name(best[1], best[2]), "confidence": round(best[0], 3)}


def key_of_file(audio_path: Path, seconds: float = 150.0, vocals_path: Path | None = None) -> dict:
    """Tonalita' del brano. Con la voce originale e' piu' affidabile: la melodia dice quali note si cantano."""
    import librosa
    y, sr = librosa.load(str(audio_path), sr=22050, mono=True, duration=seconds)
    if vocals_path is not None and Path(vocals_path).exists():
        v, _ = librosa.load(str(vocals_path), sr=sr, mono=True, duration=seconds)
        k = min(len(y), len(v))
        y = y[:k] + 1.5 * v[:k]
    return detect_key(y, sr)


def analyze(audio_path: Path, fps: int = 30, sr: int = 22050) -> dict:
    import librosa

    y, sr = librosa.load(str(audio_path), sr=sr, mono=True)
    duration = len(y) / sr
    hop = 512
    frame_rate = sr / hop
    n_out = int(np.ceil(duration * fps))

    onset_env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)
    tempo, beat_frames = librosa.beat.beat_track(onset_envelope=onset_env, sr=sr, hop_length=hop,
                                                 units="frames")
    tempo = float(np.atleast_1d(tempo)[0])
    beats = librosa.frames_to_time(beat_frames, sr=sr, hop_length=hop)

    # Battere: tra le 4 fasi possibili, quella con piu' energia di bassi sui beat
    S = np.abs(librosa.stft(y, n_fft=2048, hop_length=hop))
    freqs = librosa.fft_frequencies(sr=sr, n_fft=2048)
    band = lambda lo, hi: S[(freqs >= lo) & (freqs < hi)].mean(axis=0)
    bass, mid, high = band(20, 250), band(250, 2500), band(2500, 11000)
    downbeats: list[float] = []
    if len(beat_frames) >= 8:
        bf = np.clip(beat_frames, 0, len(bass) - 1)
        phase = int(np.argmax([bass[bf[p::4]].mean() for p in range(4)]))
        downbeats = beats[phase::4].tolist()

    rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=hop)[0]
    curves = {
        "energy": _norm(rms),
        "onset": _norm(onset_env),
        "bass": _norm(bass),
        "mid": _norm(mid),
        "high": _norm(high),
    }
    out_curves = {}
    for name, c in curves.items():
        r = _resample(c, frame_rate, fps, n_out)
        if name in ("onset", "bass"):
            r = _smooth(r, 0.9, 0.15)
        else:
            r = _smooth(r, 0.5, 0.08)
        out_curves[name] = np.round(r, 3).tolist()

    # 12 bande logaritmiche a 15 fps per equalizzatori e sfondi "a barre"
    edges = np.geomspace(40, 11000, 13)
    bfps = 15
    nb = int(np.ceil(duration * bfps))
    bands = []
    for lo, hi in zip(edges[:-1], edges[1:]):
        sel = (freqs >= lo) & (freqs < hi)
        v = S[sel].mean(axis=0) if sel.any() else np.zeros(S.shape[1])
        v = _norm(np.log1p(v * 10))
        bands.append(np.round(_resample(v, frame_rate, bfps, nb), 2))
    bands_t = np.stack(bands, axis=1).tolist()   # [frame][banda]

    # Sezioni ad alta energia (es. ritornelli): media mobile su ~4 s
    win = max(1, fps * 4)
    e = np.convolve(np.asarray(out_curves["energy"]), np.ones(win) / win, mode="same")
    intensity = np.round(_norm(e), 3).tolist()

    try:
        key = detect_key(y, sr)
    except Exception:
        key = None

    return {
        "version": 1,
        "key": key,
        "duration": round(duration, 3),
        "bpm": round(tempo, 2),
        "beats": np.round(beats, 3).tolist(),
        "downbeats": np.round(downbeats, 3).tolist() if downbeats else [],
        "fps": fps,
        "curves": out_curves | {"intensity": intensity},
        "bands_fps": bfps,
        "bands": bands_t,
    }


# ------------------------------------------------------------------ melodia della voce (per l'autotune)
MELODY_HOP = 0.02


def melody_of_file(vocals_path: Path, hop: float = MELODY_HOP) -> dict:
    """Nota cantata nella voce originale, ogni 20 ms (midi x10, 0 = nessuna voce).

    Si calcola una volta durante la preparazione: dal vivo l'autotune sa gia' verso quale nota
    sta andando chi canta, e cerca la voce solo nella zona giusta (meno calcoli, meno errori).
    """
    import librosa

    sr = 16000
    y, _ = librosa.load(str(vocals_path), sr=sr, mono=True)
    if len(y) < sr:
        return {"v": 1, "hop": hop, "m": []}
    hl = int(sr * hop)
    f0 = librosa.yin(y, fmin=70, fmax=1000, sr=sr, frame_length=1024, hop_length=hl, trough_threshold=0.12)
    rms = librosa.feature.rms(y=y, frame_length=1024, hop_length=hl)[0]
    n = min(len(f0), len(rms))
    f0, rms = f0[:n], rms[:n]
    loud = rms[rms > 1e-5]
    thr = max(2e-3, 0.2 * float(np.percentile(loud, 80))) if len(loud) else 1.0
    midi = 69 + 12 * np.log2(np.maximum(f0, 1.0) / 440.0)
    voiced = (rms > thr) & (f0 > 70) & (f0 < 1000)
    # stabilita': la nota deve restare ferma per qualche frame (via vibrati e consonanti)
    from scipy.ndimage import median_filter
    med = median_filter(midi, size=5, mode="nearest")
    voiced &= np.abs(midi - med) < 0.8
    out = np.where(voiced, np.round(med * 10), 0).astype(int)
    # niente note piu' corte di 80 ms
    i = 0
    while i < n:
        if out[i]:
            j = i
            while j < n and out[j]:
                j += 1
            if j - i < 4:
                out[i:j] = 0
            i = j
        else:
            i += 1
    return {"v": 1, "hop": hop, "m": out.tolist()}

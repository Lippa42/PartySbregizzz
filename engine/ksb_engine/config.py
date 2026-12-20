"""Percorsi e impostazioni del motore.

Le impostazioni utente stanno in <data>/settings.json e sovrascrivono i default.
I valori "auto" vengono risolti in base al profilo hardware (vedi hardware.py).
"""
from __future__ import annotations

import json
import os
import shutil
import sys
from copy import deepcopy
from pathlib import Path

from . import APP_NAME

DEFAULTS: dict = {
    # Profilo: "auto" | "qualita" | "veloce" | "cpu"
    "profile": "auto",
    # Lingue ammesse per riconoscimento/allineamento (in ordine di preferenza)
    "languages": ["it", "en"],
    # Modelli di separazione per profilo (nomi file di audio-separator)
    "separation_models": {
        "qualita": "model_bs_roformer_ep_317_sdr_12.9755.ckpt",
        "veloce": "UVR-MDX-NET-Inst_HQ_3.onnx",
        "cpu": "UVR-MDX-NET-Inst_HQ_3.onnx",
        # Mac con chip Apple: Roformer sulla GPU Apple (Metal) se c'e' memoria, altrimenti MDX (CoreML)
        "apple": "model_bs_roformer_ep_317_sdr_12.9755.ckpt",
        "apple_leggero": "UVR-MDX-NET-Inst_HQ_3.onnx",
    },
    # Modelli Whisper per profilo
    "whisper_models": {
        "qualita": "large-v3",
        "veloce": "turbo",
        "cpu": "small",
        "apple": "turbo",
        "apple_leggero": "small",
    },
    # Scarica anche il video (bassa risoluzione, senza audio) per il tema "video sfocato"
    "download_video": True,
    "video_max_height": 480,
    # Qualita' audio salvata in libreria (Opus, kbps)
    "audio_bitrate_kbps": 160,
    # Frame al secondo per le curve di analisi (sfondi a ritmo)
    "analysis_fps": 30,
    # Server
    "host": "127.0.0.1",
    "port": 47823,
    # LRCLIB
    "lrclib_url": "https://lrclib.net",
}


def data_dir() -> Path:
    """Cartella dati dell'app (libreria, modelli, impostazioni)."""
    override = os.environ.get("KSB_DATA_DIR")
    if override:
        p = Path(override)
    elif sys.platform == "win32":
        p = Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming")) / APP_NAME
    elif sys.platform == "darwin":
        p = Path.home() / "Library" / "Application Support" / APP_NAME
    else:
        p = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share")) / APP_NAME
    p.mkdir(parents=True, exist_ok=True)
    return p


def library_dir() -> Path:
    p = Path(load_settings().get("library_dir") or (data_dir() / "library"))
    p.mkdir(parents=True, exist_ok=True)
    return p


def models_dir() -> Path:
    p = data_dir() / "models"
    p.mkdir(parents=True, exist_ok=True)
    return p


def temp_dir() -> Path:
    p = data_dir() / "tmp"
    p.mkdir(parents=True, exist_ok=True)
    return p


def _deep_merge(base: dict, extra: dict) -> dict:
    out = deepcopy(base)
    for k, v in extra.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def settings_path() -> Path:
    return data_dir() / "settings.json"


def load_settings() -> dict:
    p = settings_path()
    user = {}
    if p.exists():
        try:
            user = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            user = {}
    return _deep_merge(DEFAULTS, user)


def save_settings(changes: dict) -> dict:
    p = settings_path()
    current = {}
    if p.exists():
        try:
            current = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            current = {}
    merged = _deep_merge(current, changes)
    p.write_text(json.dumps(merged, indent=2, ensure_ascii=False), encoding="utf-8")
    return load_settings()


def find_binary(name: str) -> str | None:
    """Cerca un eseguibile (ffmpeg, ffprobe) prima nella cartella bin dell'app, poi nel PATH."""
    exe = name + (".exe" if sys.platform == "win32" else "")
    candidates = []
    if getattr(sys, "frozen", False):
        candidates.append(Path(sys.executable).parent / "bin" / exe)
    candidates.append(Path(__file__).resolve().parent.parent / "bin" / exe)
    env_bin = os.environ.get("KSB_BIN_DIR")
    if env_bin:
        candidates.insert(0, Path(env_bin) / exe)
    for c in candidates:
        if c.exists():
            return str(c)
    return shutil.which(name)

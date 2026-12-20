"""Scarica in anticipo i modelli AI (per la versione portatile che deve partire offline)."""
from __future__ import annotations

import logging
import threading
from pathlib import Path

from . import config

log = logging.getLogger("ksb.models")


class ModelPrefetcher:
    def __init__(self, settings: dict):
        self.settings = settings
        self.status = {"running": False, "done": [], "current": None, "error": None}
        self._t: threading.Thread | None = None

    def start(self, profiles: list[str]) -> dict:
        if self.status["running"]:
            return self.status
        self.status = {"running": True, "done": [], "current": None, "error": None, "profiles": profiles}
        self._t = threading.Thread(target=self._run, args=(profiles,), daemon=True)
        self._t.start()
        return self.status

    def _run(self, profiles):
        try:
            sep_models = {self.settings["separation_models"][p] for p in profiles}
            wh_models = {self.settings["whisper_models"][p] for p in profiles}
            sep_dir = config.models_dir() / "separation"
            sep_dir.mkdir(parents=True, exist_ok=True)
            from audio_separator.separator import Separator  # type: ignore
            sep = Separator(model_file_dir=str(sep_dir), output_dir=str(config.temp_dir()))
            for m in sorted(sep_models):
                self.status["current"] = f"separazione: {m}"
                sep.download_model_and_data(m)
                self.status["done"].append(m)
            import whisper  # type: ignore
            root = config.models_dir() / "whisper"
            root.mkdir(parents=True, exist_ok=True)
            for m in sorted(wh_models):
                self.status["current"] = f"whisper: {m}"
                whisper._download(whisper._MODELS[m], str(root), False)
                self.status["done"].append(m)
            self.status["current"] = None
        except Exception as e:
            log.exception("Prefetch modelli fallito")
            self.status["error"] = f"{type(e).__name__}: {e}"
        finally:
            self.status["running"] = False


def models_size(root: Path | None = None) -> int:
    root = root or config.models_dir()
    return sum(p.stat().st_size for p in root.rglob("*") if p.is_file())

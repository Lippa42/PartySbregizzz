"""Separazione voce/base con audio-separator (Roformer, MDX-Net ONNX, Demucs).

Il modello resta caricato in memoria tra un brano e l'altro: la prima separazione
paga il caricamento, le successive no.
"""
from __future__ import annotations

import logging
import threading
from pathlib import Path

log = logging.getLogger("ksb.separation")


class SeparationError(RuntimeError):
    pass


class VocalSeparator:
    def __init__(self, model_name: str, models_dir: Path, use_directml: bool = False):
        self.model_name = model_name
        self.models_dir = Path(models_dir)
        self.use_directml = use_directml
        self._sep = None
        self._loaded_for: Path | None = None
        self._lock = threading.Lock()

    def _ensure(self, out_dir: Path):
        try:
            from audio_separator.separator import Separator  # type: ignore
        except ImportError as e:
            raise SeparationError("audio-separator non installato") from e

        if self._sep is None:
            kwargs = dict(model_file_dir=str(self.models_dir), output_dir=str(out_dir),
                          output_format="WAV")
            if self.use_directml:
                kwargs["use_directml"] = True
            try:
                self._sep = Separator(**kwargs)
            except TypeError:  # versioni senza use_directml
                kwargs.pop("use_directml", None)
                self._sep = Separator(**kwargs)
            log.info("Carico il modello di separazione %s", self.model_name)
            self._sep.load_model(model_filename=self.model_name)
        # la cartella di output cambia per ogni brano
        self._sep.output_dir = str(out_dir)
        if getattr(self._sep, "model_instance", None) is not None:
            self._sep.model_instance.output_dir = str(out_dir)

    def separate(self, wav_path: Path, out_dir: Path) -> tuple[Path, Path]:
        """Ritorna (strumentale, voce) come file WAV in out_dir."""
        out_dir.mkdir(parents=True, exist_ok=True)
        with self._lock:
            self._ensure(out_dir)
            files = self._sep.separate(str(wav_path), custom_output_names={
                "Vocals": "vocals", "Instrumental": "instrumental"})
        named_v, named_i = out_dir / "vocals.wav", out_dir / "instrumental.wav"
        if named_v.exists() and named_i.exists():
            return named_i, named_v
        paths = [Path(p) if Path(p).is_absolute() else out_dir / p for p in files]
        voc = next((p for p in paths if "(vocals)" in p.name.lower()), None)
        ins = next((p for p in paths if "(instrumental)" in p.name.lower()
                    or "(no vocals)" in p.name.lower() or "(other)" in p.name.lower()), None)
        if voc is None or ins is None:
            # alcuni modelli producono un solo stem: fallback per esclusione
            if len(paths) == 2:
                voc = voc or next(p for p in paths if p != ins)
                ins = ins or next(p for p in paths if p != voc)
            else:
                raise SeparationError(f"Output inatteso dal separatore: {[p.name for p in paths]}")
        return ins, voc

    def unload(self):
        with self._lock:
            self._sep = None
            try:
                import torch  # type: ignore
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except Exception:
                pass

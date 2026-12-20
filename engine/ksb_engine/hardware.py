"""Rilevamento hardware e scelta del profilo di elaborazione.

Ordine di preferenza: CUDA (NVIDIA) > DirectML (qualsiasi GPU su Windows) > CPU.
Tutti gli import pesanti sono opzionali: se mancano, si ripiega sul profilo CPU.
"""
from __future__ import annotations

import os
import platform
import sys
from dataclasses import asdict, dataclass, field


@dataclass
class HardwareInfo:
    os: str
    cpu: str
    cpu_cores: int
    ram_gb: float | None
    cuda: bool = False
    gpu_name: str | None = None
    vram_gb: float | None = None
    onnx_providers: list[str] = field(default_factory=list)
    directml: bool = False
    mps: bool = False              # GPU dei Mac con chip Apple (Metal)
    can_prepare: bool = True       # False sull'edizione "per cantare" (es. Mac Intel): niente separazione
    profile: str = "cpu"           # qualita | veloce | cpu
    device: str = "cpu"            # cuda | cpu
    notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return asdict(self)


def _ram_gb() -> float | None:
    try:
        import psutil  # type: ignore
        return round(psutil.virtual_memory().total / 1024**3, 1)
    except Exception:
        pass
    try:
        pages = os.sysconf("SC_PHYS_PAGES")
        size = os.sysconf("SC_PAGE_SIZE")
        return round(pages * size / 1024**3, 1)
    except (ValueError, OSError, AttributeError):
        return None


def detect(forced_profile: str = "auto") -> HardwareInfo:
    info = HardwareInfo(
        os=f"{platform.system()} {platform.release()}",
        cpu=platform.processor() or platform.machine(),
        cpu_cores=os.cpu_count() or 1,
        ram_gb=_ram_gb(),
    )
    if os.environ.get("KSB_SOLO_CANTO") == "1":
        # edizione "per cantare": i brani si preparano su un altro computer e si importano
        info.can_prepare = False
        info.profile = "solo_canto"
        info.notes.append("Edizione per cantare: preparazione dei brani non installata")
        return info

    try:
        import torch  # type: ignore
        if torch.cuda.is_available():
            info.cuda = True
            info.device = "cuda"
            props = torch.cuda.get_device_properties(0)
            info.gpu_name = props.name
            info.vram_gb = round(props.total_memory / 1024**3, 1)
        elif sys.platform == "darwin" and getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
            info.mps = True
            info.gpu_name = f"Apple {platform.machine()} (Metal)"
            # Whisper su Metal non e' affidabile: l'allineamento resta sul processore (veloce sui chip Apple)
            info.device = "cpu"
    except Exception as e:  # torch assente o driver mancante
        info.notes.append(f"torch/CUDA non disponibile: {type(e).__name__}")

    try:
        import onnxruntime as ort  # type: ignore
        info.onnx_providers = list(ort.get_available_providers())
        info.directml = "DmlExecutionProvider" in info.onnx_providers
    except Exception:
        info.notes.append("onnxruntime non disponibile")

    if info.cuda:
        # GPU con poca memoria: modelli piu' leggeri
        info.profile = "qualita" if (info.vram_gb or 0) >= 6 else "veloce"
    elif info.mps:
        info.profile = "apple" if (info.ram_gb or 0) >= 15 else "apple_leggero"
    elif info.directml:
        info.profile = "veloce"
    else:
        info.profile = "cpu"

    if forced_profile and forced_profile != "auto":
        info.notes.append(f"profilo forzato da impostazioni: {forced_profile}")
        info.profile = forced_profile
    return info


_cached: HardwareInfo | None = None


def get(forced_profile: str = "auto", refresh: bool = False) -> HardwareInfo:
    global _cached
    if _cached is None or refresh or (forced_profile != "auto" and _cached.profile != forced_profile):
        _cached = detect(forced_profile)
    return _cached

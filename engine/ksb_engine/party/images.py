"""Immagini caricate dagli ospiti: verifica, conversione (anche HEIC), ridimensionamento,
rimozione dei dati nascosti (GPS, modello del telefono...). Tutto sul PC."""
from __future__ import annotations

import io
import secrets
from pathlib import Path

MAX_BYTES = 30 * 1024 * 1024
MAX_SIDE = 2560

try:
    import pillow_heif  # type: ignore
    pillow_heif.register_heif_opener()
except Exception:  # pragma: no cover
    pillow_heif = None


def process_upload(data: bytes, out_dir: Path) -> str:
    from PIL import Image, ImageOps

    if len(data) > MAX_BYTES:
        raise ValueError("Immagine troppo grande (massimo 30 MB)")
    try:
        im = Image.open(io.BytesIO(data))
        im.load()
    except Exception:
        raise ValueError("Il file non è un'immagine valida")
    if im.format not in ("JPEG", "PNG", "WEBP", "HEIF", "HEIC", "GIF", "MPO", "AVIF"):
        raise ValueError(f"Formato non supportato: {im.format}")
    im = ImageOps.exif_transpose(im)             # foto girate dal telefono
    if getattr(im, "n_frames", 1) > 1:
        im.seek(0)
    im = im.convert("RGB")
    im.thumbnail((MAX_SIDE, MAX_SIDE), Image.LANCZOS)
    img_id = secrets.token_hex(6)
    out_dir.mkdir(parents=True, exist_ok=True)
    im.save(out_dir / f"{img_id}.jpg", "JPEG", quality=88, optimize=True)   # senza EXIF: niente GPS
    return img_id

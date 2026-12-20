"""Archivio della festa: sfondi (immagini), video e suoni, aggiunti dal PC o dal telefono della regia.

Resta tra una festa e l'altra (non si cancella con una stanza nuova). Tutto sul PC.
"""
from __future__ import annotations

import json
import secrets
import shutil
import threading
from pathlib import Path

IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif", ".avif", ".bmp"}
VIDEO_EXT = {".mp4", ".m4v", ".webm", ".mov", ".mkv"}
AUDIO_EXT = {".mp3", ".wav", ".ogg", ".oga", ".m4a", ".aac", ".flac", ".opus"}
MAX_BYTES = {"sfondo": 80 * 1024 ** 2, "video": 4 * 1024 ** 3, "suono": 40 * 1024 ** 2}


def kind_of(name: str) -> str | None:
    ext = Path(name).suffix.lower()
    if ext in IMAGE_EXT:
        return "sfondo"
    if ext in VIDEO_EXT:
        return "video"
    if ext in AUDIO_EXT:
        return "suono"
    return None


class MediaLib:
    def __init__(self, data_dir: Path):
        self.dir = Path(data_dir) / "festa_media"
        self.dir.mkdir(parents=True, exist_ok=True)
        self.index_file = self.dir / "archivio.json"
        self.lock = threading.Lock()
        try:
            self.items: list[dict] = json.loads(self.index_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self.items = []
        self.items = [x for x in self.items if (self.dir / x.get("file", "")).exists()]
        self.on_change = None          # avvisato a ogni aggiunta/rimozione (il collage si aggiorna)

    def _notify(self):
        if self.on_change:
            try:
                self.on_change()
            except Exception:
                pass

    def _save(self):
        tmp = self.index_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.items, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(self.index_file)

    @staticmethod
    def _pub(x: dict) -> dict:
        d = {"id": x["id"], "kind": x["kind"], "name": x["name"], "thumb": bool(x.get("thumb"))}
        for k in ("origin", "by"):
            if x.get(k):
                d[k] = x[k]
        return d

    def list(self) -> list[dict]:
        """Archivio (senza le foto degli ospiti ancora da approvare)."""
        with self.lock:
            return [self._pub(x) for x in self.items if not x.get("pending")]

    def pending(self) -> list[dict]:
        with self.lock:
            return [self._pub(x) for x in self.items if x.get("pending")]

    def items_of(self, kind: str) -> list[dict]:
        with self.lock:
            return [dict(x) for x in self.items if x["kind"] == kind and not x.get("pending")]

    def update(self, mid: str, **fields):
        with self.lock:
            x = self.get(mid)
            if x:
                for k, v in fields.items():
                    if v is None:
                        x.pop(k, None)
                    else:
                        x[k] = v
                self._save()
        self._notify()

    def get(self, mid: str) -> dict | None:
        return next((x for x in self.items if x["id"] == mid), None)

    def path(self, mid: str) -> Path | None:
        x = self.get(mid)
        return self.dir / x["file"] if x else None

    def thumb(self, mid: str) -> Path | None:
        x = self.get(mid)
        return self.dir / x["thumb"] if x and x.get("thumb") else None

    @staticmethod
    def _normalize(src: Path, dst: Path, max_secs=None) -> bool:
        import subprocess
        try:
            from ..media import ffmpeg
            cmd = [ffmpeg(), "-y", "-v", "error", "-i", str(src)]
            if max_secs:
                cmd += ["-t", str(float(max_secs))]
            cmd += ["-vn", "-af", "loudnorm=I=-14:TP=-1.5:LRA=11", "-ar", "48000", "-ac", "2", "-c:a", "libvorbis", "-q:a", "5", str(dst)]
            subprocess.run(cmd, check=True, timeout=120, capture_output=True)
            return dst.exists() and dst.stat().st_size > 0
        except Exception:
            dst.unlink(missing_ok=True)
            return False

    def add_file(self, src: Path, name: str | None = None, move: bool = False, extra: dict | None = None) -> dict:
        """Copia (o sposta) un file nell'archivio. Le foto HEIC/AVIF/BMP diventano JPEG."""
        src = Path(src)
        name = (name or src.name)[:120]
        kind = kind_of(name)
        if not kind:
            raise ValueError("Tipo di file non supportato: usa immagini (jpg, png, gif…), video (mp4, mov, webm) o suoni (mp3, wav…)")
        size = src.stat().st_size
        if size > MAX_BYTES[kind]:
            raise ValueError(f"File troppo grande (massimo {MAX_BYTES[kind] // 1024 ** 2} MB)")
        mid = secrets.token_hex(5)
        ext = Path(name).suffix.lower()
        thumb = None
        if kind == "sfondo":
            from PIL import Image, ImageOps
            from . import images  # noqa: F401  (registra il lettore HEIC)
            try:
                im = Image.open(src)
                im.load()
            except Exception:
                raise ValueError("Il file non è un'immagine valida")
            if ext not in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
                im = ImageOps.exif_transpose(im).convert("RGB")
                im.thumbnail((3840, 3840), Image.LANCZOS)
                ext = ".jpg"
                im.save(self.dir / f"{mid}{ext}", "JPEG", quality=90)
                if move:
                    src.unlink(missing_ok=True)
            else:
                (shutil.move if move else shutil.copyfile)(str(src), str(self.dir / f"{mid}{ext}"))
            t = ImageOps.exif_transpose(im)
            if getattr(t, "n_frames", 1) > 1:
                t.seek(0)
            t = t.convert("RGB")
            t.thumbnail((360, 360))
            thumb = f"{mid}_t.jpg"
            t.save(self.dir / thumb, "JPEG", quality=80)
        elif kind == "suono" and self._normalize(src, self.dir / f"{mid}.ogg", (extra or {}).get("max_secs")):
            # i suoni (anche quelli registrati dagli ospiti) a volume pari: si sentono chiari, nessuno spacca le casse
            ext = ".ogg"
            if move:
                src.unlink(missing_ok=True)
        else:
            (shutil.move if move else shutil.copyfile)(str(src), str(self.dir / f"{mid}{ext}"))
        if extra and "max_secs" in extra:
            extra = {k: v for k, v in extra.items() if k != "max_secs"}
        item = {"id": mid, "kind": kind, "name": Path(name).stem[:80] or kind, "file": f"{mid}{ext}"}
        if thumb:
            item["thumb"] = thumb
        for k, v in (extra or {}).items():
            if v is not None:
                item[k] = v
        with self.lock:
            self.items.append(item)
            self._save()
        self._notify()
        return self._pub(item)

    def rename(self, mid: str, name: str):
        with self.lock:
            x = self.get(mid)
            if x:
                x["name"] = name.strip()[:80] or x["name"]
                self._save()

    def remove(self, mid: str) -> bool:
        with self.lock:
            x = self.get(mid)
            if not x:
                return False
            self.items.remove(x)
            self._save()
        for f in (x.get("file"), x.get("thumb")):
            if f:
                (self.dir / f).unlink(missing_ok=True)
        self._notify()
        return True

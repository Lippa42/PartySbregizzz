"""Libreria locale dei brani elaborati.

Struttura di un brano:
    <library>/<song_id>/
        meta.json          titolo, artista, durata, sorgente, stato
        instrumental.ogg   base (Opus)
        vocals.ogg         voce isolata (per la voce guida)
        lyrics.json        righe e parole con tempi
        analysis.json      bpm, beat, curve di energia (per gli sfondi)
        video.mp4          opzionale, video senza audio a bassa risoluzione
        cover.jpg          opzionale

Pacchetti .ksb = zip della cartella del brano, per spostare brani tra PC.
"""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import threading
import time
import zipfile
from pathlib import Path

LIB_FORMAT = 1
SONG_FILES = ("meta.json", "instrumental.ogg", "vocals.ogg", "lyrics.json",
              "analysis.json", "video.mp4", "cover.jpg")


def youtube_song_id(video_id: str) -> str:
    return "yt-" + re.sub(r"[^A-Za-z0-9_-]", "", video_id)


def local_song_id(path: Path) -> str:
    """ID stabile dal contenuto (primi 4 MB + dimensione), non dal nome del file."""
    h = hashlib.sha1()
    size = path.stat().st_size
    h.update(str(size).encode())
    with open(path, "rb") as f:
        h.update(f.read(4 * 1024 * 1024))
    return "lc-" + h.hexdigest()[:16]


class Library:
    def __init__(self, root: Path):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._list_cache: tuple | None = None    # (chiave, istante, elenco)

    def touch(self):
        """Qualcosa e' cambiato nella libreria: il prossimo elenco si rilegge dal disco."""
        self._list_cache = None

    # ------------------------------------------------------------------ base
    def song_dir(self, song_id: str) -> Path:
        if not re.fullmatch(r"[A-Za-z0-9_-]+", song_id):
            raise ValueError(f"song_id non valido: {song_id!r}")
        return self.root / song_id

    def exists(self, song_id: str) -> bool:
        m = self.get_meta(song_id)
        return bool(m and m.get("status") == "ready")

    def get_meta(self, song_id: str) -> dict | None:
        p = self.song_dir(song_id) / "meta.json"
        if not p.exists():
            return None
        try:
            return json.loads(p.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None

    def write_meta(self, song_id: str, meta: dict) -> dict:
        d = self.song_dir(song_id)
        d.mkdir(parents=True, exist_ok=True)
        with self._lock:
            current = self.get_meta(song_id) or {}
            current.update(meta)
            current["id"] = song_id
            current["format"] = LIB_FORMAT
            current["updated_at"] = time.time()
            current.setdefault("created_at", current["updated_at"])
            tmp = d / "meta.json.tmp"
            tmp.write_text(json.dumps(current, indent=2, ensure_ascii=False), encoding="utf-8")
            tmp.replace(d / "meta.json")
        self.touch()
        return current

    def write_json(self, song_id: str, name: str, data) -> Path:
        p = self.song_dir(song_id) / name
        tmp = p.with_suffix(p.suffix + ".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        tmp.replace(p)
        self.touch()
        return p

    def read_json(self, song_id: str, name: str):
        p = self.song_dir(song_id) / name
        return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None

    def file_path(self, song_id: str, name: str) -> Path | None:
        if name not in SONG_FILES:
            return None
        p = self.song_dir(song_id) / name
        return p if p.exists() else None

    # ------------------------------------------------------------------ elenco
    def list(self) -> list[dict]:
        # con 1000 brani rileggere tutto costa ~0,1-0,5 s (di piu' con l'antivirus): l'elenco si tiene
        # in memoria e si rilegge solo se cambia qualcosa (o dopo 60 s, per sicurezza)
        try:
            key = self.root.stat().st_mtime_ns
        except OSError:
            key = None
        c = self._list_cache
        if c and c[0] == key and time.time() - c[1] < 60:
            return [dict(m) for m in c[2]]
        t0 = time.time()
        out = self._list_disk()
        self._list_cache = (key, t0, out)
        return [dict(m) for m in out]

    def _list_disk(self) -> list[dict]:
        out = []
        for d in sorted(self.root.iterdir()) if self.root.exists() else []:
            if d.is_dir():
                m = self.get_meta(d.name)
                if m:
                    m = dict(m)
                    m["files"] = [f for f in SONG_FILES if (d / f).exists()]
                    out.append(m)
        out.sort(key=lambda m: m.get("updated_at", 0), reverse=True)
        return out

    def delete(self, song_id: str) -> bool:
        self.touch()
        d = self.song_dir(song_id)
        with self._lock:
            data = self._coll_read()
            for c in data["collections"]:
                if song_id in c["songs"]:
                    c["songs"].remove(song_id)
            self._coll_write(data)
        if d.exists():
            shutil.rmtree(d)
            self.touch()
            return True
        return False

    # ------------------------------------------------------------------ collezioni
    @property
    def _coll_file(self) -> Path:
        return self.root / "_collezioni.json"

    def _coll_read(self) -> dict:
        try:
            return json.loads(self._coll_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {"version": 1, "collections": []}

    def _coll_write(self, data: dict):
        tmp = self._coll_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")
        tmp.replace(self._coll_file)

    def collections(self) -> list[dict]:
        existing = {d.name for d in self.root.iterdir() if d.is_dir()}
        out = []
        for c in self._coll_read()["collections"]:
            c = dict(c, songs=[s for s in c["songs"] if s in existing])
            out.append(c)
        return out

    def collection_create(self, name: str, color: str | None = None, songs: list[str] | None = None) -> dict:
        name = name.strip()[:60] or "Senza nome"
        with self._lock:
            data = self._coll_read()
            for c in data["collections"]:
                if c["name"].lower() == name.lower():
                    for sid in songs or []:
                        if sid not in c["songs"]:
                            c["songs"].append(sid)
                    self._coll_write(data)
                    return c
            c = {"id": "c" + hashlib.sha1(f"{name}{time.time()}".encode()).hexdigest()[:10], "name": name,
                 "color": color, "songs": list(dict.fromkeys(songs or [])), "created_at": time.time()}
            data["collections"].append(c)
            self._coll_write(data)
            return c

    def collection_update(self, cid: str, name: str | None = None, color: str | None = None,
                          songs: list[str] | None = None, add: list[str] | None = None,
                          remove: list[str] | None = None) -> dict:
        with self._lock:
            data = self._coll_read()
            c = next((x for x in data["collections"] if x["id"] == cid), None)
            if c is None:
                raise KeyError(cid)
            if name is not None:
                c["name"] = name.strip()[:60] or c["name"]
            if color is not None:
                c["color"] = color
            if songs is not None:
                c["songs"] = list(dict.fromkeys(songs))
            for sid in add or []:
                if sid not in c["songs"]:
                    c["songs"].append(sid)
            for sid in remove or []:
                if sid in c["songs"]:
                    c["songs"].remove(sid)
            self._coll_write(data)
            return c

    def collection_delete(self, cid: str) -> bool:
        with self._lock:
            data = self._coll_read()
            n = len(data["collections"])
            data["collections"] = [c for c in data["collections"] if c["id"] != cid]
            self._coll_write(data)
            return len(data["collections"]) < n

    def export_collection(self, cid: str, dest: Path) -> Path:
        c = next((x for x in self.collections() if x["id"] == cid), None)
        if c is None:
            raise KeyError(cid)
        dest = Path(dest)
        if dest.is_dir():
            safe = re.sub(r"[^\w\- ]", "_", c["name"]).strip() or "collezione"
            dest = dest / f"{safe}.ksbc"
        with zipfile.ZipFile(dest, "w", zipfile.ZIP_STORED) as z:
            z.writestr("collezione.json", json.dumps({"format": 1, "name": c["name"], "color": c.get("color"),
                                                      "songs": c["songs"]}, ensure_ascii=False))
            for sid in c["songs"]:
                d = self.song_dir(sid)
                for name in SONG_FILES:
                    if (d / name).exists():
                        z.write(d / name, arcname=f"{sid}/{name}")
        return dest

    def export_library(self, dest: Path) -> Path:
        """Tutta la libreria in un unico .ksbc, con le raccolte (per portarla su un altro computer)."""
        dest = Path(dest)
        if dest.is_dir():
            dest = dest / f"KaraSbregizz libreria {time.strftime('%Y-%m-%d')}.ksbc"
        songs = [s["id"] for s in self.list()]
        colls = [{"name": c["name"], "color": c.get("color"), "songs": c["songs"]} for c in self.collections()]
        with zipfile.ZipFile(dest, "w", zipfile.ZIP_STORED) as z:
            z.writestr("collezione.json", json.dumps({"format": 1, "name": "Libreria", "library": True,
                                                      "collections": colls, "songs": songs}, ensure_ascii=False))
            for sid in songs:
                d = self.song_dir(sid)
                for name in SONG_FILES:
                    if (d / name).exists():
                        z.write(d / name, arcname=f"{sid}/{name}")
        return dest

    def import_collection(self, src: Path, overwrite: bool = False) -> dict:
        with zipfile.ZipFile(src) as z:
            names = set(z.namelist())
            man = json.loads(z.read("collezione.json").decode("utf-8"))
            imported = []
            for sid in man.get("songs", []):
                d = self.song_dir(sid)  # valida
                if f"{sid}/meta.json" not in names:
                    continue
                if not d.exists() or overwrite:
                    d.mkdir(parents=True, exist_ok=True)
                    for name in SONG_FILES:
                        if f"{sid}/{name}" in names:
                            (d / name).write_bytes(z.read(f"{sid}/{name}"))
                imported.append(sid)
        if man.get("library"):
            ok = set(imported)
            for c in man.get("collections", []):
                self.collection_create(c.get("name") or "Raccolta", c.get("color"), [x for x in c.get("songs", []) if x in ok])
            return {"collection": None, "songs": imported}
        c = self.collection_create(man.get("name") or src.stem, man.get("color"), imported)
        return {"collection": c, "songs": imported}

    # ------------------------------------------------------------------ pacchetti
    def export_package(self, song_id: str, dest: Path) -> Path:
        d = self.song_dir(song_id)
        if not self.exists(song_id):
            raise FileNotFoundError(song_id)
        dest = Path(dest)
        if dest.is_dir():
            dest = dest / f"{song_id}.ksb"
        with zipfile.ZipFile(dest, "w", zipfile.ZIP_STORED) as z:  # audio gia' compresso
            for name in SONG_FILES:
                p = d / name
                if p.exists():
                    z.write(p, arcname=name)
        return dest

    def import_package(self, src: Path, overwrite: bool = False) -> str:
        with zipfile.ZipFile(src) as z:
            names = set(z.namelist())
            if "meta.json" not in names:
                raise ValueError("Pacchetto non valido: manca meta.json")
            meta = json.loads(z.read("meta.json").decode("utf-8"))
            song_id = meta.get("id")
            d = self.song_dir(song_id)  # valida l'id
            if d.exists() and not overwrite:
                return song_id
            d.mkdir(parents=True, exist_ok=True)
            for name in SONG_FILES:  # estrae solo file noti: niente percorsi arbitrari
                if name in names:
                    (d / name).write_bytes(z.read(name))
        return song_id

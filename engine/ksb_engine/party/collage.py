"""Collage di video e di immagini per lo schermo della festa.

Da dove arrivano i pezzi:
  - "cartella": una cartella del PC (sottocartelle comprese), scelta nelle impostazioni;
  - "archivio": i video e gli sfondi caricati dalla regia;
  - "youtube":  i video di YouTube approvati dalla regia (scaricati prima, mai in streaming);
  - "ospiti":   le foto mandate dagli ospiti e approvate dalla regia.

Perche' il video non vada mai a scatti, sullo schermo passano solo file che il programma sa
riprodurre fluidi: H.264/VP8/VP9/AV1 in mp4/webm/mov, al massimo 1080p (720p sul Mac Intel) e
30 fotogrammi al secondo. Tutto il resto (mkv, HEVC dei telefoni, 4K, 60 fps...) viene copiato in
sottofondo in un formato adatto, senza toccare gli originali. Le copie hanno un fotogramma chiave
ogni 2 secondi, cosi' saltare a un punto qualsiasi e' immediato. Lo stesso per le foto enormi o in
formati che il programma non legge (HEIC).
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

from ..config import find_binary

log = logging.getLogger("ksb.collage")

VIDEO_EXT = {".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi", ".wmv", ".mpg", ".mpeg", ".m2ts", ".mts", ".3gp", ".flv", ".ts"}
PLAYABLE_EXT = {".mp4", ".m4v", ".mov", ".webm"}
PLAYABLE_CODECS = {"h264", "vp8", "vp9", "av1"}
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp", ".heic", ".heif"}
IMAGE_OK_EXT = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"}
IMAGE_MAX_PX = 2560                  # piu' grandi di cosi' si rimpiccioliscono (decodifica istantanea)
IMAGE_MAX_BYTES = 8 * 1024 ** 2
MAX_FILES = 3000                     # per cartella: oltre si ignora il resto
YT_MAX_SECONDS = 30 * 60

VSOURCES = ("cartella", "archivio", "youtube")
ISOURCES = ("cartella", "archivio", "ospiti")
MUSIC = ("off", "basi", "voce")
DEFAULT_OPTS = {"every": 20, "vsrc": ["cartella", "archivio", "youtube"], "isrc": ["cartella", "archivio", "ospiti"],
                "music": "off", "mcoll": "", "mvol": 0.7}

_NO_WINDOW = 0x08000000 if sys.platform == "win32" else 0
_LOW_PRIO = 0x00004000 if sys.platform == "win32" else 0      # BELOW_NORMAL_PRIORITY_CLASS


def _nice():
    try:
        os.nice(10)
    except Exception:
        pass


def clean_opts(o: dict, base: dict | None = None) -> dict:
    out = dict(base or DEFAULT_OPTS)
    if "every" in o:
        try:
            out["every"] = int(max(5, min(300, float(o["every"]))))
        except (TypeError, ValueError):
            pass
    if isinstance(o.get("vsrc"), list):
        out["vsrc"] = [s for s in VSOURCES if s in o["vsrc"]]
    if isinstance(o.get("isrc"), list):
        out["isrc"] = [s for s in ISOURCES if s in o["isrc"]]
    if o.get("music") in MUSIC:
        out["music"] = o["music"]
    if "mcoll" in o:
        out["mcoll"] = str(o["mcoll"] or "")[:40]
    if "mvol" in o:
        try:
            out["mvol"] = round(max(0.0, min(1.0, float(o["mvol"]))), 2)
        except (TypeError, ValueError):
            pass
    return out


def probe(path: Path) -> dict:
    """codec, larghezza, altezza, fps, durata del primo flusso video (ffprobe, o ffmpeg se manca)."""
    fp = find_binary("ffprobe")
    if fp:
        p = subprocess.run([fp, "-v", "error", "-select_streams", "v:0", "-show_entries",
                            "stream=codec_name,width,height,avg_frame_rate,r_frame_rate,pix_fmt:format=duration",
                            "-of", "json", str(path)], capture_output=True, text=True, encoding="utf-8",
                           errors="replace", creationflags=_NO_WINDOW, timeout=60)
        d = json.loads(p.stdout or "{}")
        st = (d.get("streams") or [{}])[0]
        if not st.get("codec_name"):
            raise ValueError("nessun video nel file")

        def rate(r):
            try:
                a, b = str(r).split("/")
                return float(a) / float(b) if float(b) else 0.0
            except (ValueError, ZeroDivisionError):
                return 0.0
        fps = rate(st.get("avg_frame_rate")) or rate(st.get("r_frame_rate"))
        return {"codec": st["codec_name"], "w": int(st.get("width") or 0), "h": int(st.get("height") or 0),
                "fps": round(fps, 2), "pix": st.get("pix_fmt") or "", "dur": float((d.get("format") or {}).get("duration") or 0)}
    ff = find_binary("ffmpeg")
    if not ff:
        raise ValueError("ffmpeg non trovato")
    r = subprocess.run([ff, "-hide_banner", "-i", str(path)], capture_output=True, text=True, encoding="utf-8",
                       errors="replace", creationflags=_NO_WINDOW, timeout=60)
    m = re.search(r"Stream #\S+.*?Video: (\w+)[^\n]*?(\d{2,5})x(\d{2,5})[^\n]*?(?:([\d.]+) fps)?", r.stderr)
    if not m:
        raise ValueError("nessun video nel file")
    dm = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", r.stderr)
    dur = int(dm[1]) * 3600 + int(dm[2]) * 60 + float(dm[3]) if dm else 0.0
    pix = "yuv420p" if "yuv420p," in r.stderr or "yuv420p(" in r.stderr else ""
    return {"codec": m[1], "w": int(m[2]), "h": int(m[3]), "fps": float(m[4] or 0), "pix": pix, "dur": dur}


class Collage:
    def __init__(self, data_dir: Path, media, lowpower: bool = False):
        self.media = media
        self.data_dir = Path(data_dir)
        self.dir = Path(data_dir) / "festa_media" / "collage"
        self.cache = self.dir / "copie"
        self.cache.mkdir(parents=True, exist_ok=True)
        self.cfg_file = Path(data_dir) / "party" / "collage.json"
        self.cfg_file.parent.mkdir(parents=True, exist_ok=True)
        self.max_h = 720 if lowpower else 1080
        try:
            cfg = json.loads(self.cfg_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            cfg = {}
        self.cfg = {"video_dir": str(cfg.get("video_dir") or ""), "image_dir": str(cfg.get("image_dir") or ""),
                    "opts": clean_opts(cfg.get("opts") or {}),
                    # tolti dal giro dalla regia (quelli nuovi entrano da soli)
                    "hidden": [str(x) for x in (cfg.get("hidden") or [])][:5000]}
        self.thumbs = self.dir / "miniature"
        self.thumbs.mkdir(parents=True, exist_ok=True)
        self.index_file = self.dir / "indice.json"
        try:
            self.index: dict[str, dict] = json.loads(self.index_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self.index = {}
        self.entries: list[dict] = []          # elenco attuale (dopo l'ultima scansione)
        self.rev = 0                           # cambia quando cambia cosa si puo' mostrare
        self.lock = threading.RLock()
        self.scan_lock = threading.RLock()     # una scansione alla volta (sottofondo e richieste)
        self.wake = threading.Event()
        self.busy: dict | None = None          # copia in corso {"name", "pct"}
        self.downloads: dict[str, dict] = {}   # video YouTube in arrivo
        self.on_change = None                  # chiamata quando cambia qualcosa (per aggiornare i telefoni)
        self._thread = None
        self._pool_cache: dict = {}
        self._working: set[str] = set()

    # ------------------------------------------------------------------ impostazioni
    def save(self):
        tmp = self.cfg_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.cfg, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(self.cfg_file)

    @property
    def opts(self) -> dict:
        return self.cfg["opts"]

    def set_opts(self, o: dict):
        self.cfg["opts"] = clean_opts(o, self.cfg["opts"])
        self.save()

    def set_dirs(self, video_dir: str | None = None, image_dir: str | None = None):
        if video_dir is not None:
            self.cfg["video_dir"] = str(video_dir or "")
        if image_dir is not None:
            self.cfg["image_dir"] = str(image_dir or "")
        self.save()
        self.rescan()

    # ------------------------------------------------------------------ lavoro in sottofondo
    def start(self):
        if self._thread is None:
            self._thread = threading.Thread(target=self._loop, daemon=True, name="ksb-collage")
            self._thread.start()

    def rescan(self):
        self.wake.set()

    def _changed(self):
        with self.lock:
            self.rev += 1
            self._pool_cache.clear()
        if self.on_change:
            try:
                self.on_change()
            except Exception:
                pass

    def _loop(self):
        while True:
            try:
                self.scan()
                while self._work_one():
                    if self.wake.is_set():
                        break
            except Exception:
                log.exception("collage")
            self.wake.wait(120)
            self.wake.clear()

    def _save_index(self):
        with self.scan_lock:
            tmp = self.index_file.with_suffix(f".{threading.get_ident()}.tmp")
            tmp.write_text(json.dumps(self.index, ensure_ascii=False), encoding="utf-8")
            tmp.replace(self.index_file)

    def root_of(self, d: str) -> Path | None:
        """cartella del collage: anche relativa alla cartella dei dati (copie su chiavetta)"""
        if not d:
            return None
        p = Path(d).expanduser()
        return p if p.is_absolute() else self.data_dir / p

    def _walk(self, root: str, exts: set[str]) -> list[Path]:
        out: list[Path] = []
        r = self.root_of(root)
        if not r or not r.is_dir():
            return out
        root = str(r)
        for dp, dns, fns in os.walk(root):
            dns[:] = sorted(d for d in dns if not d.startswith("."))
            for fn in sorted(fns):
                if not fn.startswith(".") and Path(fn).suffix.lower() in exts:
                    out.append(Path(dp) / fn)
                    if len(out) >= MAX_FILES:
                        return out
        return out

    def scan(self):
        """Rilegge cartelle e archivio. Veloce: i file gia' visti non si riesaminano."""
        with self.scan_lock:
            self._scan()

    def _scan(self):
        found: list[tuple[str, str, Path, str, str | None]] = []      # (kind, src, path, name, by)
        vroot, iroot = self.root_of(self.cfg["video_dir"]), self.root_of(self.cfg["image_dir"])
        for p in self._walk(self.cfg["video_dir"], VIDEO_EXT):
            found.append(("video", "cartella", p, p.stem, None))
        for p in self._walk(self.cfg["image_dir"], IMAGE_EXT):
            found.append(("image", "cartella", p, p.stem, None))
        bases = {"video": vroot, "image": iroot}
        mids: dict[str, str] = {}
        for x in self.media.items_of("video"):
            found.append(("video", "youtube" if x.get("origin") == "youtube" else "archivio", self.media.dir / x["file"], x["name"], x.get("by")))
            mids[str(self.media.dir / x["file"])] = x["id"]
        for x in self.media.items_of("sfondo"):
            found.append(("image", "ospiti" if x.get("origin") == "ospite" else "archivio", self.media.dir / x["file"], x["name"], x.get("by")))
            mids[str(self.media.dir / x["file"])] = x["id"]
        entries = []
        seen = set()
        for kind, src, path, name, by in found:
            try:
                st = path.stat()
            except OSError:
                continue
            # chiave "portatile": percorso relativo alla sua cartella (cosi' le copie gia' convertite
            # valgono anche su un altro computer o sulla chiavetta)
            base = bases[kind] if src == "cartella" else self.media.dir
            try:
                rel = path.relative_to(base).as_posix() if base else str(path)
            except ValueError:
                rel = str(path)
            key = f"{src if src == 'cartella' else 'archivio'}:{kind}:{rel}|{st.st_size}|{int(st.st_mtime)}"
            eid = hashlib.sha1(key.encode("utf-8", "surrogatepass")).hexdigest()[:12]
            if eid in seen:
                continue
            seen.add(eid)
            e = self.index.get(eid)
            if not e:
                old = hashlib.sha1(f"{path}|{st.st_size}|{int(st.st_mtime)}".encode("utf-8", "surrogatepass")).hexdigest()[:12]
                if old in self.index:                    # indice delle versioni precedenti: si recupera la copia
                    e = self.index.pop(old)
                    e["id"] = eid
                else:
                    e = {"id": eid, "kind": kind, "path": str(path), "status": "new"}
                self.index[eid] = e
            e["path"] = str(path)
            e.update(src=src, name=name[:80], by=by)
            if str(path) in mids:
                e["mid"] = mids[str(path)]          # elemento dell'archivio della festa: si puo' eliminare
            else:
                e.pop("mid", None)
            entries.append(e)
        # le copie di file che non ci sono piu' si cancellano
        live = {e["id"] for e in entries}
        for eid in [k for k in self.index if k not in live]:
            old = self.index.pop(eid)
            if old.get("copy"):
                (self.cache / old["copy"]).unlink(missing_ok=True)
            (self.thumbs / f"{eid}.jpg").unlink(missing_ok=True)
        with self.lock:
            changed = [(e["id"], e["status"]) for e in entries] != [(e["id"], e["status"]) for e in self.entries]
            self.entries = entries
        # esame rapido di quelli nuovi (senza convertire ancora niente)
        for e in entries:
            if e["status"] == "new":
                self._examine(e)
                changed = True
        if changed:
            self._save_index()
            self._changed()

    def _examine(self, e: dict):
        path = Path(e["path"])
        ext = path.suffix.lower()
        if e["kind"] == "image":
            need = ext not in IMAGE_OK_EXT
            if not need:
                try:
                    from PIL import Image
                    with Image.open(path) as im:
                        w, h = im.size
                        frames = getattr(im, "n_frames", 1)
                    need = frames == 1 and (max(w, h) > IMAGE_MAX_PX or path.stat().st_size > IMAGE_MAX_BYTES)
                except Exception:
                    e["status"], e["err"] = "fail", "immagine non leggibile"
                    return
            e["status"] = "conv" if need else "ready"
            return
        try:
            info = probe(path)
        except Exception as ex:
            e["status"], e["err"] = "fail", str(ex)[:120]
            return
        e["dur"] = round(info["dur"], 2)
        e["fps"] = info["fps"]
        need = (ext not in PLAYABLE_EXT or info["codec"] not in PLAYABLE_CODECS or info["h"] > self.max_h
                or info["fps"] > 31 or (info["pix"] and info["pix"] not in ("yuv420p", "yuvj420p")))
        if e["dur"] < 1:
            e["status"], e["err"] = "fail", "video troppo corto"
        else:
            e["status"] = "conv" if need else "ready"

    def _work_one(self) -> bool:
        """Prepara una copia adatta (un file alla volta, a bassa priorita'). False se non c'e' niente da fare."""
        with self.lock:
            e = next((x for x in self.entries if x["status"] == "conv" and x["id"] not in self._working), None)
            if not e:
                return False
            self._working.add(e["id"])
        src = Path(e["path"])
        try:
            if e["kind"] == "image":
                out = self._convert_image(src, e["id"])
            else:
                out = self._convert_video(src, e)
            e["copy"], e["status"] = out.name, "ready"
            e.pop("err", None)
        except Exception as ex:
            log.warning("Collage: non riesco a preparare %s: %s", src.name, ex)
            e["status"], e["err"] = "fail", str(ex)[-160:]
        finally:
            self.busy = None
            self._working.discard(e["id"])
        self._save_index()
        self._changed()
        return True

    def _convert_image(self, src: Path, eid: str) -> Path:
        from PIL import Image, ImageOps
        from . import images  # noqa: F401  (registra il lettore HEIC)
        dst = self.cache / f"{eid}.jpg"
        with Image.open(src) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            im.thumbnail((IMAGE_MAX_PX, IMAGE_MAX_PX), Image.LANCZOS)
            im.save(dst, "JPEG", quality=88)
        return dst

    def _convert_video(self, src: Path, e: dict) -> Path:
        ff = find_binary("ffmpeg")
        if not ff:
            raise RuntimeError("ffmpeg non trovato")
        dst = self.cache / f"{e['id']}.mp4"
        tmp = self.cache / f"{e['id']}.part.mp4"
        self.busy = {"name": e.get("name") or src.stem, "pct": 0}
        self._changed()
        vf = f"scale=-2:'min({self.max_h},ih)':flags=bicubic" + (",fps=30" if (e.get("fps") or 0) > 31 else "") + ",format=yuv420p"
        args = [ff, "-y", "-v", "error", "-progress", "pipe:1", "-nostats", "-i", str(src), "-map", "0:v:0", "-an", "-sn", "-dn",
                "-vf", vf, "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-g", "60", "-keyint_min", "30",
                "-profile:v", "high", "-threads", "2", "-movflags", "+faststart", str(tmp)]
        p = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
                             creationflags=_NO_WINDOW | _LOW_PRIO, preexec_fn=_nice if os.name == "posix" else None)
        dur = max(1.0, float(e.get("dur") or 1))
        last = 0.0
        for line in p.stdout:
            if line.startswith("out_time_ms="):
                try:
                    pct = min(99, int(int(line.split("=")[1]) / 1e6 / dur * 100))
                except ValueError:
                    continue
                self.busy = {"name": e.get("name") or src.stem, "pct": pct}
                if time.time() - last > 2:
                    last = time.time()
                    if self.on_change:
                        self.on_change()
        err = p.stderr.read()
        if p.wait() != 0 or not tmp.exists():
            tmp.unlink(missing_ok=True)
            raise RuntimeError((err or "conversione non riuscita").strip()[-160:])
        tmp.replace(dst)
        return dst

    # ------------------------------------------------------------------ cosa si puo' mostrare
    def pool(self, kind: str, sources: list[str]) -> list[dict]:
        key = (kind, tuple(sources))
        with self.lock:
            hit = self._pool_cache.get(key)
            if hit is None:
                hidden = set(self.cfg.get("hidden") or [])
                hit = [{"id": e["id"], "d": e.get("dur", 0)} if kind == "video" else {"id": e["id"]}
                       for e in self.entries if e["kind"] == kind and e["status"] == "ready" and e["src"] in sources
                       and e["id"] not in hidden]
                self._pool_cache[key] = hit
            return hit

    # ------------------------------------------------------------------ gestione dalla regia
    def items(self, kind: str) -> list[dict]:
        """quello che c'e' (pronto), con chi l'ha mandato e se e' nel giro; i piu' nuovi prima"""
        hidden = set(self.cfg.get("hidden") or [])
        with self.lock:
            rows = [{"id": e["id"], "name": e.get("name", ""), "src": e["src"], "by": e.get("by"), "on": e["id"] not in hidden,
                     "del": bool(e.get("mid"))}
                    for e in self.entries if e["kind"] == kind and e["status"] == "ready"]
        return rows[::-1]           # l'archivio (foto degli ospiti, caricate) e' in fondo: i piu' nuovi in cima

    def drop(self, ids: list[str]):
        """toglie subito dall'elenco (il file e' stato eliminato); la scansione poi sistema l'indice"""
        ids = set(ids)
        with self.lock:
            self.entries = [e for e in self.entries if e["id"] not in ids]
            self._pool_cache.clear()
            self.rev += 1
        self._changed()

    def set_shown(self, ids: list[str], on: bool):
        with self.lock:
            hidden = set(self.cfg.get("hidden") or [])
            known = {e["id"] for e in self.entries}
            for i in ids:
                if i in known:
                    (hidden.discard if on else hidden.add)(i)
            # si tengono solo quelli che esistono ancora
            self.cfg["hidden"] = [h for h in hidden if h in known or h in self.index]
            self._pool_cache.clear()
            self.rev += 1
        self.save()
        self._changed()

    def media_id(self, eid: str) -> str | None:
        with self.lock:
            e = next((x for x in self.entries if x["id"] == eid), None)
        return e.get("mid") if e else None

    def thumb(self, eid: str) -> Path | None:
        """miniatura piccola (per il telefono della regia), fatta la prima volta che serve"""
        dst = self.thumbs / f"{eid}.jpg"
        if dst.exists():
            return dst
        src = self.file(eid)
        if not src:
            return None
        with self.lock:
            e = next((x for x in self.entries if x["id"] == eid), None)
        try:
            if e and e["kind"] == "video":
                import subprocess
                from ..media import ffmpeg
                subprocess.run([ffmpeg(), "-y", "-v", "error", "-ss", str(min(3.0, max(0.0, (e.get("dur") or 2) / 3))), "-i", str(src),
                                "-frames:v", "1", "-vf", "scale=320:-2", "-q:v", "5", str(dst)], check=True, timeout=30, capture_output=True)
            else:
                from PIL import Image, ImageOps
                from . import images  # noqa: F401
                with Image.open(src) as im:
                    im = ImageOps.exif_transpose(im).convert("RGB")
                    im.thumbnail((320, 320))
                    im.save(dst, "JPEG", quality=75)
            return dst if dst.exists() else None
        except Exception:  # noqa: BLE001
            return None

    def file(self, eid: str) -> Path | None:
        with self.lock:
            e = next((x for x in self.entries if x["id"] == eid), None)
        if not e or e["status"] != "ready":
            return None
        return self.cache / e["copy"] if e.get("copy") else Path(e["path"])

    def status(self) -> dict:
        with self.lock:
            out = {"video_dir": self.cfg["video_dir"], "image_dir": self.cfg["image_dir"], "busy": self.busy,
                   "downloads": [dict(v, vid=k) for k, v in self.downloads.items()]}
            for kind, srcs in (("video", VSOURCES), ("image", ISOURCES)):
                out[kind] = {s: {"ready": 0, "conv": 0, "fail": 0} for s in srcs}
                for e in self.entries:
                    if e["kind"] == kind and e["src"] in out[kind]:
                        st = "conv" if e["status"] == "new" else e["status"]
                        out[kind][e["src"]][st] += 1
            return out

    # ------------------------------------------------------------------ YouTube (solo con internet)
    def download_youtube(self, vid: str, title: str, by: str | None = None, on_fail=None):
        if not re.fullmatch(r"[\w-]{6,20}", vid or ""):
            raise ValueError("video non valido")
        if vid in self.downloads or any(x.get("yt") == vid for x in self.media.items_of("video")):
            return
        self.downloads[vid] = {"title": title[:80] or vid, "by": by, "pct": 0}
        self._changed()
        threading.Thread(target=self._download, args=(vid, title, by, on_fail), daemon=True, name="ksb-yt").start()

    def _download(self, vid, title, by, on_fail):
        work = self.dir / "scaricando" / vid
        try:
            import yt_dlp
            from ..sources import _ydl_base_opts
            work.mkdir(parents=True, exist_ok=True)
            h = 720 if self.max_h >= 720 else self.max_h

            def hook(d):
                if d.get("status") == "downloading":
                    tot = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                    if tot and vid in self.downloads:
                        pct = int(d.get("downloaded_bytes", 0) / tot * 100)
                        if pct >= self.downloads[vid]["pct"] + 5:
                            self.downloads[vid]["pct"] = pct
                            self._changed()
            opts = _ydl_base_opts() | {
                # solo video (il collage e' muto), H.264 se c'e': si riproduce senza conversione
                "format": f"bv*[height<={h}][vcodec^=avc1][ext=mp4]/bv*[height<={h}][ext=mp4]/bv*[height<={h}]/best[height<={h}]",
                "outtmpl": str(work / "video.%(ext)s"), "noplaylist": True, "progress_hooks": [hook],
                "match_filter": lambda info, *a, **k: "video troppo lungo" if (info.get("duration") or 0) > YT_MAX_SECONDS else None,
            }
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(f"https://www.youtube.com/watch?v={vid}", download=True)
                if not info:
                    raise RuntimeError("video non disponibile")
                path = Path(ydl.prepare_filename(info))
            if not path.exists():
                cand = sorted(work.glob("video.*"))
                if not cand:
                    raise RuntimeError("video troppo lungo o non disponibile")
                path = cand[0]
            name = (title or info.get("title") or vid)[:80]
            self.media.add_file(path, name + path.suffix.lower(), move=True, extra={"origin": "youtube", "yt": vid, "by": by})
        except ImportError:
            log.warning("yt-dlp non disponibile")
            if on_fail:
                on_fail(vid, "Su questo computer non si possono scaricare video da YouTube")
        except Exception as ex:
            log.warning("YouTube %s: %s", vid, ex)
            if on_fail:
                on_fail(vid, "Video non scaricato (serve internet, o il video non è disponibile)")
        finally:
            self.downloads.pop(vid, None)
            try:
                import shutil
                shutil.rmtree(work, ignore_errors=True)
            except Exception:
                pass
            self.rescan()
            self._changed()

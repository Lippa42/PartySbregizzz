"""Musica di sottofondo per i giochi (solo la regia la comanda).

Una coda di brani che il PC suona mentre si gioca (mai durante il karaoke), con dissolvenza tra un
brano e l'altro e volume che si abbassa da solo quando parla il gioco (clip, suoni).
I brani arrivano da:
  - la libreria del karaoke (base, o base + voce), anche una raccolta intera;
  - una cartella di mp3 sul computer;
  - YouTube: una ricerca, un video o una playlist (al massimo 50 brani), scaricati come audio.
"""
from __future__ import annotations

import json
import logging
import random
import re
import threading
import time
import uuid
from pathlib import Path

log = logging.getLogger("ksb.gmusic")

AUDIO_EXT = {".mp3", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".flac"}
PLAYLIST_MAX = 50
QUEUE_MAX = 300
YT_MAX_SECONDS = 15 * 60


def yt_error(ex: Exception) -> str:
    """motivo leggibile di un download non riuscito"""
    t = str(ex)
    low = t.lower()
    if "sign in" in low or "confirm you" in low or "bot" in low:
        return "YouTube chiede una verifica: aggiorna il supporto YouTube sul PC (Impostazioni → Manutenzione)"
    if "troppo lungo" in low:
        return "brano troppo lungo (più di 15 minuti)"
    if "private" in low or "unavailable" in low or "not available" in low:
        return "video non disponibile"
    if "network" in low or "resolve" in low or "timed out" in low or "connection" in low:
        return "niente internet"
    if "js" in low and ("runtime" in low or "challenge" in low):
        return "manca il componente JavaScript per YouTube (deno): reinstalla i componenti"
    return re.sub(r"^ERROR:\s*(\[[^]]*\]\s*)?", "", t)[:120] or "errore sconosciuto"


class GameMusic:
    def __init__(self, data_dir: Path):
        self.dir = Path(data_dir) / "festa_media" / "musica"
        self.dir.mkdir(parents=True, exist_ok=True)
        self.cfg_file = Path(data_dir) / "party" / "musica.json"
        self.cfg_file.parent.mkdir(parents=True, exist_ok=True)
        try:
            cfg = json.loads(self.cfg_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            cfg = {}
        self.folder = str(cfg.get("folder") or "")
        self.vol = float(cfg.get("vol", 0.5))
        self.voice = bool(cfg.get("voice", True))       # brani della libreria: con la voce (piu' riconoscibili)
        self.on = False                                  # la regia l'ha accesa
        self.queue: list[dict] = []                      # {tid, kind: song|file, title, sid|path, state}
        self.idx = 0
        self.seq = 0                                     # cambia a ogni salto: il PC sa che deve cambiare brano
        self.lock = threading.RLock()
        self.on_change = None
        self.pending_yt: list[dict] = []                 # da scaricare, uno alla volta
        self._dl_thread: threading.Thread | None = None
        self.note = ""                                   # ultimo messaggio per la regia

    # ------------------------------------------------------------------ stato
    def _save(self):
        try:
            self.cfg_file.write_text(json.dumps({"folder": self.folder, "vol": self.vol, "voice": self.voice}), encoding="utf-8")
        except OSError:
            pass

    def _changed(self):
        if self.on_change:
            try:
                self.on_change()
            except Exception:  # noqa: BLE001
                pass

    def current(self) -> dict | None:
        with self.lock:
            ready = [i for i, t in enumerate(self.queue) if t["state"] == "ready"]
            if not ready:
                return None
            if self.idx >= len(self.queue) or self.queue[self.idx]["state"] != "ready":
                nxt = [i for i in ready if i >= self.idx] or ready
                self.idx = nxt[0]
            return self.queue[self.idx]

    def host_view(self) -> dict:
        """per il PC: cosa suonare adesso"""
        cur = self.current() if self.on else None
        return {"on": self.on and cur is not None, "vol": self.vol, "seq": self.seq,
                "track": {k: cur.get(k) for k in ("tid", "kind", "sid", "title", "voice", "nick")} if cur else None}

    def staff_view(self) -> dict:
        with self.lock:
            cur = self.current()
            q = [{"tid": t["tid"], "title": t["title"], "state": t["state"], "src": t.get("src", ""), "nick": t.get("nick", ""),
                  **({"err": t.get("err", "")} if t["state"] == "err" else {})} for t in self.queue]
            return {"on": self.on, "vol": self.vol, "voice": self.voice, "folder": self.folder, "idx": self.queue.index(cur) if cur else -1,
                    "queue": q[:200], "total": len(q), "note": self.note, "downloading": len(self.pending_yt)}

    # ------------------------------------------------------------------ comandi della regia
    def _add(self, items: list[dict], front=False):
        with self.lock:
            room = QUEUE_MAX - len(self.queue)
            items = items[:max(0, room)]
            for t in items:
                t.setdefault("tid", uuid.uuid4().hex[:10])
                t.setdefault("state", "ready")
            if items and items[0].get("pid") and self.queue:
                # brani degli ospiti: in ordine di arrivo, ma prima del "riempitivo" messo dalla regia
                pos = min(self.idx + 1, len(self.queue))
                while pos < len(self.queue) and self.queue[pos].get("pid"):
                    pos += 1
                self.queue[pos:pos] = items
            elif front and self.queue:
                pos = min(self.idx + 1, len(self.queue))
                self.queue[pos:pos] = items
            else:
                self.queue.extend(items)
        return len(items)

    def waiting_of(self, pid: str) -> int:
        """brani di un ospite ancora da suonare (quello in corso compreso)"""
        with self.lock:
            return sum(1 for i, t in enumerate(self.queue) if i >= self.idx and t.get("pid") == pid)

    def add_songs(self, songs: list[dict], who: dict | None = None) -> int:
        n = self._add([{"kind": "song", "sid": s["id"], "title": f"{s.get('title') or ''}{' – ' + s['artist'] if s.get('artist') else ''}"[:90],
                        "voice": (True if who else self.voice) and "vocals.ogg" in (s.get("files") or []), "src": "libreria", **(who or {})} for s in songs])
        self._changed()
        return n

    def scan_folder(self, folder: str | None = None) -> int:
        if folder is not None:
            self.folder = str(folder).strip()
            self._save()
        p = Path(self.folder).expanduser() if self.folder else None
        if not p or not p.is_dir():
            self.note = "Cartella della musica non trovata: sceglila sul PC (Festa → Musica)"
            self._changed()
            return 0
        files = sorted(f for f in p.rglob("*") if f.is_file() and f.suffix.lower() in AUDIO_EXT and not f.name.startswith("."))
        n = self._add([{"kind": "file", "path": str(f), "title": f.stem[:90], "src": "cartella"} for f in files])
        self.note = f"{n} brani dalla cartella"
        self._changed()
        return n

    def add_youtube(self, items: list[dict], src="youtube", who: dict | None = None) -> int:
        items = [x for x in items if re.fullmatch(r"[\w-]{6,20}", str(x.get("id") or ""))][:PLAYLIST_MAX]
        new = []
        for x in items:
            done = self.dir / f"{x['id']}.m4a"
            t = {"kind": "file", "path": str(done), "title": str(x.get("title") or x["id"])[:90], "src": src, "yt": x["id"],
                 "state": "ready" if done.exists() else "wait", **(who or {})}
            new.append(t)
        n = self._add(new)
        with self.lock:
            self.pending_yt.extend(t for t in new if t["state"] == "wait")
        self._kick()
        self._changed()
        return n

    def playlist(self, url: str) -> int:
        """una playlist di YouTube: si leggono i titoli (max 50) e si scaricano uno alla volta"""
        m = re.search(r"[?&]list=([\w-]+)", url or "")
        if not m:
            v = re.search(r"(?:v=|youtu\.be/|shorts/)([\w-]{6,20})", url or "")
            if v:
                return self.add_youtube([{"id": v.group(1), "title": ""}], "link")
            raise ValueError("Link non valido: incolla il link di una playlist o di un video di YouTube")
        try:
            import yt_dlp
            from ..sources import _ydl_base_opts
            opts = _ydl_base_opts() | {"extract_flat": "in_playlist", "playlistend": PLAYLIST_MAX, "skip_download": True}
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(f"https://www.youtube.com/playlist?list={m.group(1)}", download=False) or {}
        except ImportError:
            raise ValueError("Su questo computer non si può usare YouTube")
        except Exception as ex:  # noqa: BLE001
            log.warning("playlist %s: %s", url, ex)
            raise ValueError("Playlist non trovata (serve internet, o è privata)")
        ents = [{"id": e.get("id"), "title": e.get("title")} for e in (info.get("entries") or []) if e and e.get("id")]
        n = self.add_youtube(ents[:PLAYLIST_MAX], "playlist")
        self.note = f"Playlist: {n} brani in arrivo" + (" (solo i primi 50)" if len(ents) > PLAYLIST_MAX else "")
        self._changed()
        return n

    def control(self, a: str, m: dict) -> None:
        with self.lock:
            if a == "on":
                self.on = bool(m.get("on", True))
                if self.on and not self.queue:
                    self.note = "La coda è vuota: aggiungi dei brani"
            elif a == "skip":
                cur = self.current()
                if cur:
                    ready = [i for i, t in enumerate(self.queue) if t["state"] == "ready"]
                    after = [i for i in ready if i > self.idx]
                    self.idx = after[0] if after else ready[0]
                    self.seq += 1
            elif a == "ended":
                # il PC ha finito il brano: si va avanti solo se e' ancora quello (niente doppi salti)
                if m.get("seq") == self.seq and m.get("tid") == (self.current() or {}).get("tid"):
                    self.control("skip", {})
                return
            elif a == "shuffle":
                cur = self.current()
                rest = [t for t in self.queue if t is not cur]
                random.shuffle(rest)
                self.queue = ([cur] if cur else []) + rest
                self.idx = 0
            elif a == "vol":
                self.vol = max(0.0, min(1.0, float(m.get("vol", self.vol))))
                self._save()
            elif a == "voice":
                self.voice = bool(m.get("on"))
                self._save()
            elif a == "clear":
                self.queue = []
                self.pending_yt = []
                self.idx = 0
                self.seq += 1
                self.note = ""
            elif a == "clear_guests":
                # via le richieste degli ospiti: si riprende con la playlist della regia
                cur = self.current()
                self.queue = [t for t in self.queue if not t.get("pid")]
                self.pending_yt = [t for t in self.pending_yt if not t.get("pid")]
                if cur and cur.get("pid"):
                    self.idx = 0 if not self.queue else min(self.idx, len(self.queue) - 1)
                    self.seq += 1
                elif cur:
                    self.idx = self.queue.index(cur)
            elif a == "remove":
                tid = m.get("tid")
                cur = self.current()
                self.queue = [t for t in self.queue if t["tid"] != tid]
                self.pending_yt = [t for t in self.pending_yt if t["tid"] != tid]
                if cur and cur["tid"] == tid:
                    self.seq += 1
                elif cur:
                    self.idx = self.queue.index(cur)
            elif a == "move":
                # riordino della scaletta: "to" = nuova posizione, oppure "dir" = -1 / +1
                tid = m.get("tid")
                i = next((k for k, t in enumerate(self.queue) if t["tid"] == tid), None)
                if i is not None:
                    cur = self.current()
                    to = int(m["to"]) if m.get("to") is not None else i + int(m.get("dir") or 0)
                    to = max(0, min(len(self.queue) - 1, to))
                    t = self.queue.pop(i)
                    self.queue.insert(to, t)
                    if cur:
                        self.idx = self.queue.index(cur)
            elif a == "next":
                # "suona dopo": subito dopo il brano in corso
                tid = m.get("tid")
                i = next((k for k, t in enumerate(self.queue) if t["tid"] == tid), None)
                cur = self.current()
                if i is not None and self.queue[i] is not cur:
                    t = self.queue.pop(i)
                    pos = (self.queue.index(cur) + 1) if cur else 0
                    self.queue.insert(pos, t)
                    if cur:
                        self.idx = self.queue.index(cur)
            elif a == "retry":
                for t in self.queue:
                    if t["state"] == "err" and t.get("yt") and (not m.get("tid") or t["tid"] == m.get("tid")):
                        t["state"] = "wait"
                        t.pop("err", None)
                        self.pending_yt.append(t)
                self._kick()
            elif a == "play":
                tid = m.get("tid")
                for i, t in enumerate(self.queue):
                    if t["tid"] == tid and t["state"] == "ready":
                        self.idx = i
                        self.seq += 1
        self._changed()

    def file(self, tid: str) -> Path | None:
        with self.lock:
            for t in self.queue:
                if t["tid"] == tid and t["kind"] == "file":
                    return Path(t["path"])
        return None

    # ------------------------------------------------------------------ scaricamento (uno alla volta)
    def _kick(self):
        if self._dl_thread and self._dl_thread.is_alive():
            return
        self._dl_thread = threading.Thread(target=self._dl_loop, daemon=True, name="ksb-gmusic")
        self._dl_thread.start()

    def _dl_loop(self):
        while True:
            with self.lock:
                if not self.pending_yt:
                    return
                t = self.pending_yt.pop(0)
            t["state"] = "dl"
            self._changed()
            ok = self._download(t)
            with self.lock:
                if ok:
                    t["state"] = "ready"
                    t.pop("err", None)
                else:
                    t["state"] = "err"
            self._changed()
            time.sleep(0.2)

    def _download(self, t: dict) -> bool:
        vid = t["yt"]
        out = self.dir / f"{vid}.m4a"
        if out.exists():
            return True
        try:
            import yt_dlp
            from ..sources import _ydl_base_opts
            opts = _ydl_base_opts() | {
                "format": "ba[ext=m4a]/ba/best", "noplaylist": True,
                "outtmpl": str(self.dir / f"{vid}.tmp.%(ext)s"),
                "match_filter": lambda info, *a, **k: "troppo lungo" if (info.get("duration") or 0) > YT_MAX_SECONDS else None,
            }
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(f"https://www.youtube.com/watch?v={vid}", download=True)
            got = sorted(self.dir.glob(f"{vid}.tmp.*"))
            if not got:
                return False
            got[0].replace(out)
            if not t["title"] or t["title"] == vid:
                t["title"] = str((info or {}).get("title") or vid)[:90]
            return True
        except ImportError:
            t["err"] = self.note = "Su questo computer non si può scaricare da YouTube"
        except Exception as ex:  # noqa: BLE001
            log.warning("musica YouTube %s: %s", vid, ex)
            t["err"] = yt_error(ex)
            self.note = f"Non scaricato: {t['err']}"
        return False

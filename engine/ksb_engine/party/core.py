"""Stato della festa e regole: giocatori, approvazioni, scaletta, comandi karaoke, giochi.

Tutte le connessioni (telefoni degli ospiti, telefono della regia, finestre dell'app)
parlano con questo oggetto tramite messaggi {"t": tipo, ...}. Ogni modifica segna lo
stato come "sporco" e un timer manda a ogni connessione la SUA vista (gli ospiti non
vedono mai risposte giuste, immagini in attesa o il PIN).
"""
from __future__ import annotations

import json
import logging
import os
import random
import re
import secrets
import shutil
import threading
import time
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

log = logging.getLogger("ksb.party")

COLORS = ["#ff3d9a", "#a64dff", "#37e2ff", "#3ddc97", "#ffb547", "#ff7a59", "#7c8cff", "#ff5470",
          "#4dffb8", "#ffe14d", "#c77dff", "#4dd2ff", "#ff9f43", "#9be15d", "#f368e0", "#54a0ff"]
MODES = ("karaoke", "quiz", "image", "sfondo", "video", "gioco")
ANIMS = ("nessuna", "neve", "coriandoli", "cuori", "stelle", "bolle", "palloncini", "foglie", "fuochi")
# suoni pronti, generati sul PC (nessun file da scaricare)
SOUNDS = ("applausi", "tamburi", "badumtss", "trombetta", "vittoria", "ding", "sirena", "clacson", "grilli", "boing",
          "suspense", "risata")
ZOOMS = [14.0, 8.0, 5.0, 3.2, 2.0, 1.4, 1.0]      # livelli del gioco immagine (6 scatti prima dell'intera)


def norm_nick(s: str) -> str:
    s = unicodedata.normalize("NFKC", s or "").strip()
    s = re.sub(r"\s+", " ", s)
    return s[:20]


def _fold(t: str) -> str:
    return "".join(ch for ch in unicodedata.normalize("NFD", t.lower()) if unicodedata.category(ch) != "Mn")


@dataclass(eq=False)
class Conn:
    send: Callable[[dict], None]
    role: str = "guest"          # guest | regia | host
    pid: str | None = None
    pin_fail: int = 0
    pin_lock: float = 0.0
    last_search: float = 0.0
    last_action: float = 0.0
    closed: bool = False
    last_view: str = ""          # ultima vista inviata: se non cambia non si rimanda
    last_sent: float = 0.0
    kick: Callable[[], None] | None = None


@dataclass
class Player:
    id: str
    nick: str
    color: str
    key: str
    status: str = "pending"      # pending | approved | kicked
    joined: float = field(default_factory=time.time)
    online: bool = True


class Party:
    def __init__(self, data_dir: Path, engine=None, quizbank=None):
        self.dir = Path(data_dir) / "party"
        self.img_dir = self.dir / "immagini"
        self.img_dir.mkdir(parents=True, exist_ok=True)
        self.engine = engine
        self.bank = quizbank
        from .media import MediaLib
        self.media = MediaLib(data_dir)
        # vmode/bgmode: "singolo" (un video, un'immagine) o "collage" (cambiano da soli)
        self.scene = {"bg": "", "anim": "neve", "caption": "", "video": "", "loop": True,
                      "vstate": "stop", "vseq": 0, "vvol": 0.8, "vanim": "nessuna",
                      "vmode": "singolo", "bgmode": "singolo",
                      "gtheme": "", "ganim": "nessuna", "gvol": 0.7,
                      "frame": "", "frame_text": ""}   # cornice a tema dell'intervallo e la sua frase         # sfondo ed effetto dei giochi (dalla regia)
        from .collage import Collage
        self.collage = Collage(data_dir, self.media, lowpower=os.environ.get("KSB_LOWPOWER") == "1")
        self.collage.on_change = self._touch
        self.media.on_change = self.collage.rescan
        self.collage.start()
        self.video_searcher: Callable[[str], list] | None = None
        self.host_themes: list[dict] = []
        self.tutorial: dict | None = None        # {"game", "i"}: mini tutorial sullo schermo
        from .gmusic import GameMusic
        self.gmusic = GameMusic(data_dir)
        self.gmusic.on_change = self._touch
        self._colls: tuple[float, list] = (0.0, [])
        # riquadro "entra nella festa" sopra a tutto (QR + chi c'e'), deciso dalla regia
        self.joincard = {"on": False, "size": "angolo", "until": 0.0, "show": ["qr"]}
        self.game = None
        self.games_file = self.dir / "giochi.json"
        try:
            self.game_opts: dict = json.loads(self.games_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self.game_opts = {}
        self.lock = threading.RLock()
        self.conns: set[Conn] = set()
        self.dirty = True
        self.settings = {"max_songs": 2, "quiz_timer": 20, "quiz_count": 10, "image_bonus_uploader": 20,
                         "room_name": "Party!", "guest_yt": True, "guest_sounds": False, "guest_music": True,
                         "game_score": True, "score_vol": 0.45,
                         # cosa passa senza la regia (si ricorda da una festa all'altra)
                         "auto": {"players": False, "songs": False, "media": False, "quiz": False}}
        self.settings_file = Path(data_dir) / "party" / "impostazioni.json"
        try:
            saved = json.loads(self.settings_file.read_text(encoding="utf-8"))
            for k, v in saved.items():
                if k == "auto" and isinstance(v, dict):
                    self.settings["auto"].update({a: bool(b) for a, b in v.items() if a in self.settings["auto"]})
                elif k in self.settings and k != "auto":
                    self.settings[k] = v
        except (OSError, ValueError):
            pass
        if self.settings.get("room_name") in ("KaraSbregizz", "PartySbregizz"):     # nomi vecchi dell'app
            self.settings["room_name"] = "Party!"
        self.mreqs: list[dict] = []          # musica proposta dagli ospiti
        self._snd_at: dict[str, float] = {}  # ultimo suono di ogni ospite
        self.setlist_file = Path(data_dir) / "scaletta.json"
        self.setlist: list[dict] = self._load_setlist()
        self.global_pin_fail: list[float] = []
        self.room_file = Path(data_dir) / "party" / "stanza.json"
        self._new_room(resume=True)
        self.searcher: Callable[[str], list] | None = None
        self.on_song_approved: Callable[[dict], None] | None = None
        self._stop = False
        threading.Thread(target=self._ticker, daemon=True, name="ksb-party").start()

    # ================================================================== stanza
    ROOM_HOURS = 12

    def _new_room(self, resume: bool = False):
        """resume: app riavviata durante la serata, il QR (e il PIN) restano gli stessi"""
        old = {}
        if resume:
            try:
                old = json.loads(self.room_file.read_text(encoding="utf-8"))
                if not (0 <= time.time() - float(old["at"]) < self.ROOM_HOURS * 3600 and len(old["token"]) >= 20 and len(old["pin"]) == 6):
                    old = {}
            except (OSError, ValueError, KeyError, TypeError):
                old = {}
        self.token = old.get("token") or secrets.token_urlsafe(18)
        self.pin = old.get("pin") or f"{secrets.randbelow(10 ** 6):06d}"
        if not old:
            try:
                self.room_file.parent.mkdir(parents=True, exist_ok=True)
                self.room_file.write_text(json.dumps({"token": self.token, "pin": self.pin, "at": time.time()}), encoding="utf-8")
                self.room_file.chmod(0o600)
            except OSError:
                pass
        self.players: dict[str, Player] = {}
        self.requests: list[dict] = []
        self.quiz_subs: list[dict] = []
        self.img_subs: list[dict] = []
        self.chi_subs: list[dict] = []
        self.vreqs: list[dict] = []          # video di YouTube proposti per il collage
        self.lavagna_keys: set[str] = set()
        self.game = None
        self.mode = "karaoke"
        self.quiz: dict | None = None
        self.image: dict | None = None
        self.scores = {"quiz": {}, "image": {}, "giochi": {}, "regia": {}}     # "regia": punti dati o tolti a mano
        self.now: dict = {}
        shutil.rmtree(self.img_dir, ignore_errors=True)
        self.img_dir.mkdir(parents=True, exist_ok=True)

    def new_room(self):
        with self.lock:
            old = list(self.conns)
            self._new_room()
            for c in old:
                if c.role != "host":
                    c.closed = True
                    if c.kick:
                        c.kick()
            self.conns = {c for c in self.conns if c.role == "host"}
            self.dirty = True

    def stop(self):
        self._stop = True

    # ================================================================== scaletta (condivisa)
    def _load_setlist(self) -> list[dict]:
        try:
            return json.loads(self.setlist_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return []

    def _save_setlist(self):
        try:
            self.setlist_file.write_text(json.dumps(self.setlist, ensure_ascii=False), encoding="utf-8")
        except OSError:
            pass

    def setlist_set(self, items: list[dict]):
        with self.lock:
            clean = []
            for it in items:
                if isinstance(it, dict) and re.fullmatch(r"[A-Za-z0-9_-]+", str(it.get("id", ""))):
                    clean.append({k: it.get(k) for k in ("id", "title", "artist", "thumb", "by", "by_pid", "played")})
            self.setlist = clean
            self._save_setlist()
            self.dirty = True
            return self.setlist

    def setlist_add(self, item: dict, front: bool = False):
        with self.lock:
            if any(x["id"] == item["id"] and not x.get("played") for x in self.setlist):
                return self.setlist
            (self.setlist.insert(0, item) if front else self.setlist.append(item))
            self._save_setlist()
            self.dirty = True
            return self.setlist

    # ================================================================== connessioni
    def connect(self, conn: Conn):
        with self.lock:
            self.conns.add(conn)
            self.dirty = True

    def disconnect(self, conn: Conn):
        with self.lock:
            self.conns.discard(conn)
            if conn.pid and conn.pid in self.players:
                self.players[conn.pid].online = any(c.pid == conn.pid for c in self.conns)
            self.dirty = True

    def _ticker(self):
        last_full = 0.0
        while not self._stop:
            time.sleep(0.1)
            try:
                with self.lock:
                    self._quiz_tick()
                    self._auto_pass()
                    now = time.time()
                    if self.joincard["on"] and self.joincard["until"] and now >= self.joincard["until"]:
                        self.joincard.update(on=False, until=0.0)
                        self.dirty = True
                    if self.game:
                        try:
                            self.game.tick(now)
                            self.game.auto_tick(now)
                        except Exception:
                            log.exception("gioco")
                    try:
                        self._quiz_auto(now)
                        self._image_auto(now)
                    except Exception:
                        log.exception("avanzamento automatico")
                    if not self.dirty and now - last_full < 1.0:
                        continue
                    self.dirty = False
                    last_full = now
                    conns = list(self.conns)
                    views = [(c, self.view(c)) for c in conns]
                for c, v in views:
                    try:
                        sig = json.dumps(v, sort_keys=True, default=str)
                        if sig == c.last_view:
                            if now - c.last_sent > 10:   # tiene viva la connessione (tunnel)
                                c.last_sent = now
                                c.send({"t": "ping"})
                            continue        # niente di nuovo: non disturbare i telefoni
                        c.last_view = sig
                        c.last_sent = now
                        c.send(v)
                    except Exception:
                        pass
            except Exception:
                log.exception("ticker festa")

    # ================================================================== viste
    def _pub_player(self, p: Player, conn: Conn | None = None) -> dict:
        return {"id": p.id, "nick": p.nick, "color": p.color, "online": p.online}

    def _end_game(self):
        """Chiude il gioco in corso: i suoi punti restano nella classifica della serata."""
        g, self.game = self.game, None
        if g:
            for pid, pts in getattr(g, "scores", {}).items():
                self.scores["giochi"][pid] = self.scores["giochi"].get(pid, 0) + int(pts)

    def _evening_total(self, pid: str) -> int:
        return sum(int(sc.get(pid, 0)) for sc in list(self.scores.values()) + [getattr(self.game, "scores", {}) if self.game else {}])

    def evening_board(self, n: int = 10) -> list[dict]:
        """Classifica della serata: quiz + indovina l'immagine + giochi (anche quello in corso)."""
        tot: dict[str, int] = {}
        for sc in list(self.scores.values()) + [getattr(self.game, "scores", {}) if self.game else {}]:
            for pid, pts in sc.items():
                tot[pid] = tot.get(pid, 0) + int(pts)
        rows = [{"id": pid, "nick": self.players[pid].nick, "color": self.players[pid].color, "points": pts}
                for pid, pts in tot.items() if pid in self.players and self.players[pid].status == "approved"]
        rows.sort(key=lambda r: (-r["points"], r["nick"].lower()))
        return rows[:n]

    def _touch(self):
        self.dirty = True

    # ------------------------------------------------------------------ libreria per categorie
    CATS = (("bimbi", "🧸 Bimbi"), ("italiane", "🇮🇹 Italiane"), ("straniere", "🌍 Straniere"), ("duetti", "👫 Duetti"))

    def _lib_index(self) -> dict:
        """brani pronti, con le categorie (lingua rilevata dal programma, raccolte Bambini/Duetti)"""
        t, idx = getattr(self, "_libidx", (0.0, None))
        if idx is not None and time.time() - t < 20:
            return idx
        songs, colls = [], []
        lib = getattr(self.engine, "library", None)
        if lib is not None:
            try:
                colls = lib.collections()
                items = lib.list()
            except Exception:
                log.exception("libreria")
                items = []
            kid = set(); duo = set()
            for c in colls:
                n = (c.get("name") or "").lower()
                if any(w in n for w in ("bambin", "bimb", "disney", "cartoni")):
                    kid.update(c.get("songs") or [])
                if "duett" in n:
                    duo.update(c.get("songs") or [])
            for x in items:
                if x.get("status") != "ready":
                    continue
                lang = (x.get("language") or "").lower() or self._song_lang(lib, x)
                cats = ["bimbi"] if x["id"] in kid else []
                if x["id"] in duo:
                    cats.append("duetti")
                if lang:
                    cats.append("italiane" if lang == "it" else "straniere")
                songs.append({"id": x["id"], "title": x.get("title") or "", "artist": x.get("artist") or "", "cats": cats})
            songs.sort(key=lambda s: (s["title"].lower(), s["artist"].lower()))
        idx = {"songs": songs, "colls": [{"id": c["id"], "name": c["name"], "songs": set(c.get("songs") or [])} for c in colls]}
        self._libidx = (time.time(), idx)
        return idx

    def _song_lang(self, lib, x: dict) -> str:
        """brani preparati con versioni vecchie: la lingua si ricava dal testo (una volta sola)"""
        cache = self.__dict__.setdefault("_langs", {})
        sid = x["id"]
        if sid not in cache:
            lang = ""
            try:
                from ..textutil import guess_language
                lj = lib.read_json(sid, "lyrics.json") or {}
                lang = lj.get("language") or ""
                if not lang:
                    txt = " ".join(str(ln.get("text") or "") for ln in (lj.get("lines") or [])[:40])
                    lang = guess_language(f"{txt} {x.get('title') or ''}") or ""
            except Exception:
                lang = ""
            cache[sid] = lang
        return cache[sid]

    def _browse(self, m: dict) -> dict:
        idx = self._lib_index()
        cat = str(m.get("cat") or "")
        q = _fold(str(m.get("q") or "").strip())[:60]
        songs = idx["songs"]
        if cat in dict(self.CATS):
            songs = [s for s in songs if cat in s["cats"]]
        elif cat.startswith("c:"):
            c = next((c for c in idx["colls"] if c["id"] == cat[2:]), None)
            songs = [s for s in songs if c and s["id"] in c["songs"]]
        if q:
            songs = [s for s in songs if q in _fold(f"{s['title']} {s['artist']}")]
        off = max(0, int(m.get("off") or 0))
        cats = [{"id": k, "label": v, "n": sum(1 for s in idx["songs"] if k in s["cats"])} for k, v in self.CATS]
        cats = [c for c in cats if c["n"]] + [{"id": "c:" + c["id"], "label": "📁 " + c["name"], "n": len(c["songs"])} for c in idx["colls"]]
        return {"t": "browse", "cat": cat, "q": m.get("q") or "", "total": len(songs), "off": off,
                "songs": [{k: s[k] for k in ("id", "title", "artist")} for s in songs[off:off + 60]], "cats": cats,
                "all": len(idx["songs"])}

    def _music_in(self, r: dict):
        who = {"pid": r["pid"], "nick": r["nick"]}
        if r["src"] == "lib":
            items = [x for x in self.engine.library.list() if x["id"] == r["sid"]] if self.engine else []
            if not items:
                r["status"] = "failed"
                return
            self.gmusic.add_songs(items, who=who)
        else:
            self.gmusic.add_youtube([{"id": r["vid"], "title": r["title"]}], "ospite", who=who)
        with self.gmusic.lock:
            for t in reversed(self.gmusic.queue):
                if t.get("pid") == r["pid"] and (t.get("sid") == r.get("sid") if r["src"] == "lib" else t.get("yt") == r.get("vid")):
                    r["tid"] = t["tid"]
                    break
        # nell'intervallo la musica degli ospiti parte da sola
        if not self.gmusic.on and self.mode in ("sfondo", "video"):
            self.gmusic.on = True

    def _gmusic(self, m: dict):
        """musica di sottofondo dei giochi (regia e PC)"""
        gm = self.gmusic
        a = m.get("a")
        if a in ("on", "skip", "shuffle", "vol", "voice", "clear", "remove", "play", "ended", "clear_guests", "move", "next", "retry"):
            gm.control(a, m)
            return {"t": "ok"} if a != "ended" else None
        if a == "lib":
            if self.engine is None:
                raise ValueError("Libreria non disponibile")
            songs = [x for x in self.engine.library.list() if x.get("status") == "ready" and "instrumental.ogg" in (x.get("files") or [])]
            if m.get("coll"):
                c = next((x for x in self.engine.library.collections() if x["id"] == m["coll"]), None)
                ids = set(c.get("songs") or []) if c else set()
                songs = [x for x in songs if x["id"] in ids]
            if m.get("ids"):
                want = set(m["ids"])
                songs = [x for x in songs if x["id"] in want]
            random.shuffle(songs)
            n = gm.add_songs(songs[:100])
            return {"t": "toast", "msg": f"{n} brani in coda"}
        if a == "folder":
            folder = m.get("folder")
            return {"_bg": lambda: {"t": "toast", "msg": f"{gm.scan_folder(folder)} brani dalla cartella"}}
        if a == "search":
            q = str(m.get("q") or "").strip()[:80]
            if not q or not self.video_searcher:
                return {"t": "gmusic_search", "results": []}
            fn = self.video_searcher

            def search():
                from .gmusic import yt_error
                try:
                    res = fn(q) or []
                except Exception as ex:  # noqa: BLE001
                    raise ValueError(f"Ricerca su YouTube non riuscita: {yt_error(ex)}") from ex
                return {"t": "gmusic_search", "results": [
                    {"id": r.get("id"), "title": r.get("title"), "channel": r.get("channel"), "duration": r.get("duration"), "thumb": r.get("thumb") or r.get("thumbnail")}
                    for r in res][:12]}
            return {"_bg": search}
        if a == "yt":
            n = gm.add_youtube([{"id": m.get("id"), "title": m.get("title")}])
            return {"t": "toast", "msg": "Aggiunto: si scarica" if n else "Coda piena"}
        if a == "playlist":
            url = str(m.get("url") or "")[:300]
            return {"_bg": lambda: {"t": "toast", "msg": f"Playlist: {gm.playlist(url)} brani in arrivo"}}
        raise ValueError("comando musica sconosciuto")

    def _collections(self) -> list[dict]:
        """Raccolte della libreria (per la musica del collage), rilette al massimo ogni 30 s."""
        t, cs = self._colls
        if time.time() - t > 30:
            try:
                cs = [{"id": x["id"], "name": x["name"], "n": len(x.get("songs") or [])}
                      for x in self.engine.library.collections()] if self.engine is not None else []
            except Exception:
                cs = []
            self._colls = (time.time(), cs)
        return cs

    def _collage_on(self) -> str | None:
        if self.mode == "video" and self.scene.get("vmode") == "collage":
            return "video"
        if self.mode == "sfondo" and self.scene.get("bgmode") == "collage":
            return "image"
        return None

    def video_search(self, q: str) -> list:
        if not self.video_searcher:
            return []
        res = self.video_searcher(q)
        return [{"id": r["id"], "title": r.get("title"), "channel": r.get("channel"), "duration": r.get("duration"),
                 "thumb": r.get("thumbnail")} for r in res[:12]]

    def _vreq_failed(self, vid: str, msg: str):
        with self.lock:
            for r in self.vreqs:
                if r["vid"] == vid and r["status"] == "approved":
                    r["status"], r["err"] = "failed", msg
            self.dirty = True

    def _board(self, kind: str) -> list[dict]:
        sc = self.scores[kind]
        rows = [{"id": pid, "nick": self.players[pid].nick, "color": self.players[pid].color, "points": pts}
                for pid, pts in sc.items() if pid in self.players]
        rows.sort(key=lambda r: -r["points"])
        return rows

    def view(self, c: Conn) -> dict:
        staff = c.role in ("regia", "host")
        me = self.players.get(c.pid) if c.pid else None
        v: dict = {
            "t": "state", "role": c.role, "mode": self.mode, "room": self.settings["room_name"],
            "me": ({"id": me.id, "nick": me.nick, "color": me.color, "status": me.status} if me else None),
            # l'elenco completo serve solo a schermo e regia: ai telefoni degli ospiti no (con 60 persone
            # sarebbero ~4 kB in ogni aggiornamento)
            "players": [self._pub_player(p) for p in self.players.values() if p.status == "approved"] if staff else [],
            "now": {k: self.now.get(k) for k in ("title", "artist", "playing", "song_id")} if self.now else None,
            "setlist": [{"title": x.get("title"), "artist": x.get("artist"), "by": x.get("by"), "thumb": x.get("thumb")}
                        for x in self.setlist if not x.get("played")][:30],
            "max_songs": self.settings["max_songs"],
            "guest_yt": self.settings.get("guest_yt", True),
        }
        if me:
            v["my_songs"] = self._songs_of(me.id)
            v["my_requests"] = [{"id": r["id"], "title": r["title"], "status": r["status"]} for r in self.requests if r["pid"] == me.id][-10:]
            v["my_questions"] = [{"id": q["id"], "q": q["q"], "status": q["status"]} for q in self.quiz_subs if q["pid"] == me.id][-10:]
            v["my_images"] = [{"id": s["id"], "answer": s["answer"], "status": s["status"]} for s in self.img_subs if s["pid"] == me.id][-10:]
            v["my_chi"] = [{"id": s["id"], "text": s["text"], "status": s["status"]} for s in self.chi_subs if s["pid"] == me.id][-10:]
            v["my_vreqs"] = [{"id": r["id"], "title": r["title"], "status": r["status"]} for r in self.vreqs if r["pid"] == me.id][-10:]
            pos = {t["tid"]: i - self.gmusic.idx for i, t in enumerate(self.gmusic.queue)}
            mm = []
            for r in self.mreqs:
                if r["pid"] != me.id:
                    continue
                st = r["status"]
                if st == "approved":
                    p_ = pos.get(r.get("tid"))
                    st = "played" if p_ is None or p_ < 0 else "now" if p_ == 0 else "queued"
                    mm.append({"title": r["title"], "status": st, "ahead": max(0, p_ or 0) if p_ is not None else 0})
                else:
                    mm.append({"title": r["title"], "status": st})
            v["my_music"] = mm[-8:]
            v["music_on"] = self.mode in ("sfondo", "video", "gioco", "quiz", "image")
            v["guest_music"] = self.settings.get("guest_music", True)
            if self.settings.get("guest_sounds"):
                v["sounds"] = {"base": list(SOUNDS), "mine": [{"id": x["id"], "name": x["name"], "by": x.get("by", "")}
                               for x in self.media.items_of("suono")][-40:],
                               "wait": max(0.0, 10 - (time.time() - self._snd_at.get(me.id, 0)))}
        if self.game and self.mode == "gioco":
            try:
                v["game"] = self.game.view(c, staff)
            except Exception:        # un errore in un gioco non deve bloccare la festa
                log.exception("vista gioco")
                v["game"] = None
        v["lavagna"] = c.role == "lavagna"
        v["quiz"] = self._quiz_view(c, staff)
        v["image"] = self._image_view(c, staff)
        if staff:
            v["staff"] = {
                "pending_players": [{"id": p.id, "nick": p.nick, "color": p.color} for p in self.players.values() if p.status == "pending"],
                "requests": [dict(r) for r in self.requests if r["status"] == "pending"],
                "quiz_subs": [dict(q) for q in self.quiz_subs if q["status"] == "pending"],
                "quiz_ready": sum(1 for q in self.quiz_subs if q["status"] == "approved"),
                "img_subs": [{"id": s["id"], "nick": s["nick"], "answer": s["answer"]} for s in self.img_subs if s["status"] == "pending"],
                "img_ready": [{"id": s["id"], "nick": s["nick"], "answer": s["answer"]} for s in self.img_subs if s["status"] == "approved"],
                "now": self.now,
                "settings": self.settings,
                "categories": self.bank.categories() if self.bank else [],
                "players_all": [{"id": p.id, "nick": p.nick, "color": p.color, "online": p.online} for p in self.players.values() if p.status == "approved"],
                "media": self.media.list(),
                "games": self._catalog(),
                "chi_subs": [dict(x) for x in self.chi_subs if x["status"] == "pending"],
                "chi_ready": sum(1 for x in self.chi_subs if x["status"] == "approved"),
                "game_sounds": self.settings.get("game_sounds", True),
                "sounds": list(SOUNDS),
                "anims": list(ANIMS),
                "collage": dict(self.collage.opts),
                "cstatus": self.collage.status(),
                "vreqs": [dict(r) for r in self.vreqs if r["status"] == "pending"],
                "mreqs": [dict(r) for r in self.mreqs if r["status"] == "pending"],
                "auto": dict(self.settings["auto"]),
                "guest_sounds": bool(self.settings.get("guest_sounds")),
                "guest_music": bool(self.settings.get("guest_music", True)),
                "photo_subs": self.media.pending(),
                "collections": self._collections(),
                "themes": self.host_themes,
                "gmusic": self.gmusic.staff_view(), "classifica": self.evening_board(200),
            }
            v["scene"] = dict(self.scene)
            if self.tutorial:
                from .tutorial import slide
                v["tutorial"] = slide(self.tutorial["game"], self.tutorial["i"])
            jc = self.joincard
            v["joincard"] = {"on": jc["on"], "size": jc["size"], "show": list(jc["show"]),
                             "left": max(0, int(jc["until"] - time.time())) if jc["on"] and jc["until"] else None}
            if jc["on"] and "classifica" in jc["show"]:
                v["joincard"]["board"] = self.evening_board(12)
        if c.role == "host":
            v["host"] = {"token": self.token, "pin": self.pin}
            # musica dei giochi: solo mentre si gioca, mai sotto al karaoke
            gm = self.gmusic.host_view()
            gm["on"] = gm["on"] and self.mode in ("gioco", "quiz", "image", "sfondo", "video")
            v["gmusic"] = gm
            kind = self._collage_on()
            if kind:
                o = self.collage.opts
                v["collage"] = {"kind": kind, "every": o["every"], "music": o["music"], "mcoll": o["mcoll"], "mvol": o["mvol"],
                                "pool": self.collage.pool(kind, o["vsrc"] if kind == "video" else o["isrc"])}
        return v

    def _songs_of(self, pid: str) -> int:
        n = sum(1 for r in self.requests if r["pid"] == pid and r["status"] == "pending")
        n += sum(1 for x in self.setlist if x.get("by_pid") == pid and not x.get("played"))
        return n

    # ================================================================== azioni
    def handle(self, c: Conn, m: dict):
        t = m.get("t")
        now = time.time()
        with self.lock:
            if c.closed:
                return {"t": "error", "msg": "stanza chiusa"}
            # ---------------------------------------------------------- ingresso
            if t == "hello":
                sid = m.get("sid")
                if sid:
                    p = next((p for p in self.players.values() if secrets.compare_digest(p.key, str(sid))), None)
                    if p and p.status != "kicked":
                        c.pid = p.id
                        p.online = True
                self.dirty = True
                return {"t": "hello", "ok": True, "sid": self.players[c.pid].key if c.pid else None}
            if t == "join":
                if c.pid and c.pid in self.players:
                    return {"t": "joined", "sid": self.players[c.pid].key}
                nick = norm_nick(m.get("nick", ""))
                if len(nick) < 2:
                    return {"t": "error", "msg": "Scegli un nome di almeno 2 lettere"}
                same = next((p for p in self.players.values() if p.nick.lower() == nick.lower() and p.status != "kicked"), None)
                if same and not same.online:
                    # stesso nome di un giocatore scollegato: di solito è la stessa persona che rientra
                    # (telefono cambiato, cronologia cancellata o indirizzo internet cambiato dopo un
                    # riavvio del tunnel). Riprende il suo posto, con punti e stato di approvazione.
                    same.key = secrets.token_urlsafe(16)
                    same.online = True
                    c.pid = same.id
                    self.dirty = True
                    log.info("Rientro di %s", same.nick)
                    return {"t": "joined", "sid": same.key, "back": True}
                if same:
                    return {"t": "error", "msg": "Questo nome è già preso"}
                if len(self.players) >= int(self.settings.get("max_players", 60)):
                    return {"t": "error", "msg": "La stanza è piena"}
                pid = secrets.token_hex(4)
                used = {p.color for p in self.players.values()}
                color = next((x for x in COLORS if x not in used), random.choice(COLORS))
                self.players[pid] = Player(pid, nick, color, secrets.token_urlsafe(16))
                c.pid = pid
                self.dirty = True
                return {"t": "joined", "sid": self.players[pid].key}
            if t == "lavagna_login":
                # un tablet che fa da lavagna per "Disegna e indovina" (si sblocca con il PIN della regia)
                if now < c.pin_lock:
                    return {"t": "error", "msg": "Troppi tentativi: riprova tra un minuto"}
                if secrets.compare_digest(str(m.get("pin", "")), self.pin):
                    c.role = "lavagna"
                    self.dirty = True
                    return {"t": "lavagna", "ok": True}
                c.pin_fail += 1
                if c.pin_fail >= 5:
                    c.pin_lock, c.pin_fail = now + 60, 0
                return {"t": "error", "msg": "PIN sbagliato"}
            if c.role == "lavagna":
                if t == "draw" and self.game and hasattr(self.game, "draw"):
                    return self.game.draw(c, m.get("op") or {})
                if t == "game" and m.get("a") == "act" and self.game:
                    return self.game.act(c, None, m)
                return {"t": "error", "msg": "Questo dispositivo è la lavagna"}
            if t == "regia_login":
                if c.role == "regia":
                    return {"t": "regia", "ok": True}
                if now < c.pin_lock or len([x for x in self.global_pin_fail if now - x < 600]) >= 20:
                    return {"t": "error", "msg": "Troppi tentativi: riprova tra un minuto"}
                if secrets.compare_digest(str(m.get("pin", "")), self.pin):
                    c.role = "regia"
                    self.dirty = True
                    return {"t": "regia", "ok": True}
                c.pin_fail += 1
                self.global_pin_fail.append(now)
                if c.pin_fail >= 5:
                    c.pin_lock, c.pin_fail = now + 60, 0
                return {"t": "error", "msg": "PIN sbagliato"}

            staff = c.role in ("regia", "host")
            me = self.players.get(c.pid) if c.pid else None
            approved = staff or (me is not None and me.status == "approved")
            if not approved:
                return {"t": "error", "msg": "Aspetta che la regia ti faccia entrare"}
            if not staff and t != "draw":
                if now - c.last_action < 0.15:
                    return None
                c.last_action = now

            # ---------------------------------------------------------- ospiti
            if t == "browse":
                return self._browse(m)
            elif t == "request_lib":
                sid = str(m.get("sid", ""))
                song = next((x for x in self._lib_index()["songs"] if x["id"] == sid), None)
                if not song:
                    return {"t": "error", "msg": "Brano non trovato"}
                if me and not staff and self._songs_of(me.id) >= self.settings["max_songs"]:
                    return {"t": "error", "msg": f"Hai già {self.settings['max_songs']} brani in attesa: aspetta che vengano cantati"}
                if any(r.get("sid") == sid and r["status"] == "pending" for r in self.requests) \
                        or any(x["id"] == sid and not x.get("played") for x in self.setlist):
                    return {"t": "error", "msg": "È già in scaletta o richiesto"}
                r = {"id": secrets.token_hex(4), "vid": "", "sid": sid, "title": song["title"], "artist": song["artist"],
                     "thumb": "", "pid": c.pid, "nick": me.nick if me else "Regia", "status": "pending", "at": now}
                self.requests.append(r)
                if staff:
                    self._approve_song(r)
                self.dirty = True
                return {"t": "ok", "msg": "Richiesta inviata alla regia" if not staff else "Aggiunto"}
            elif t == "gsound":
                # suoni dal telefono degli ospiti (se la regia li ha accesi): uno ogni 10 secondi a testa
                if not staff and not self.settings.get("guest_sounds"):
                    return {"t": "error", "msg": "I suoni sono spenti dalla regia"}
                sid = str(m.get("id", ""))
                if sid not in SOUNDS and not ((self.media.get(sid) or {}).get("kind") == "suono" and not (self.media.get(sid) or {}).get("pending")):
                    return {"t": "error", "msg": "Suono non trovato"}
                if not staff:
                    last = self._snd_at.get(c.pid, 0)
                    if now - last < 10:
                        return {"t": "error", "msg": f"Aspetta {int(10 - (now - last)) + 1} secondi", "wait": 10 - (now - last)}
                    self._snd_at[c.pid] = now
                self._broadcast_host({"t": "cmd", "action": "sound", "value": sid})
                return {"t": "ok", "wait": 10}
            elif t == "msearch":
                # ricerca su YouTube per la musica dell'intervallo (ospiti)
                if not staff and not self.settings.get("guest_yt", True):
                    return {"t": "gmusic_search", "results": []}
                if now - c.last_search < 1.5:
                    return {"t": "error", "msg": "Un attimo…"}
                c.last_search = now
                q = str(m.get("q") or "").strip()[:80]
                fn = self.video_searcher
                if not q or not fn:
                    return {"t": "gmusic_search", "results": []}
                return {"_bg": lambda: {"t": "gmusic_search", "results": [
                    {"id": r.get("id"), "title": r.get("title"), "channel": r.get("channel"), "duration": r.get("duration"), "thumb": r.get("thumb")}
                    for r in (fn(q) or []) if (r.get("duration") or 0) <= 15 * 60][:10]}}
            elif t == "music_req":
                # un ospite propone un brano per la musica dell'intervallo (libreria o YouTube)
                pid = c.pid or ""
                if not staff and not self.settings.get("guest_music", True):
                    return {"t": "error", "msg": "La musica degli ospiti è chiusa dalla regia"}
                if not staff and me is None:
                    return {"t": "error", "msg": "Entra prima nella festa"}
                if not staff:
                    mine = sum(1 for r in self.mreqs if r["pid"] == pid and r["status"] == "pending") + self.gmusic.waiting_of(pid)
                    if mine >= 3:
                        return {"t": "error", "msg": "Hai già 3 brani in coda: aspetta che ne passi uno"}
                if m.get("sid"):
                    song = next((x for x in self._lib_index()["songs"] if x["id"] == str(m["sid"])), None)
                    if not song:
                        return {"t": "error", "msg": "Brano non trovato"}
                    r = {"id": secrets.token_hex(4), "src": "lib", "sid": song["id"], "title": f"{song['title']} – {song['artist']}".strip(" –")[:90]}
                else:
                    vid = str(m.get("vid") or "")
                    if not re.fullmatch(r"[\w-]{6,20}", vid):
                        return {"t": "error", "msg": "Brano non valido"}
                    if not staff and not self.settings.get("guest_yt", True):
                        return {"t": "error", "msg": "La ricerca su YouTube è chiusa: scegli dalla libreria"}
                    r = {"id": secrets.token_hex(4), "src": "yt", "vid": vid, "title": str(m.get("title") or vid)[:90]}
                r.update({"pid": pid, "nick": me.nick if me else "Regia", "status": "pending", "at": now})
                self.mreqs.append(r)
                self.mreqs = self.mreqs[-200:]
                self._approve("music", r["id"], True)          # la musica degli ospiti entra diretta (se la regia la lascia aperta)
                self.dirty = True
                return {"t": "ok", "msg": "In coda!" if r["status"] == "approved" else "Proposto alla regia"}
            elif t == "play_lib" and staff:
                # dalla regia: «▶ Ora» (parte subito, sfumando quella in corso) o «Metti dopo»
                sid = str(m.get("sid", ""))
                song = next((x for x in self._lib_index()["songs"] if x["id"] == sid), None)
                if not song:
                    return {"t": "error", "msg": "Brano non trovato"}
                with self.lock:
                    self.setlist = [x for x in self.setlist if x.get("played") or x["id"] != sid]
                item = {"id": sid, "title": song["title"], "artist": song["artist"], "by": "Regia", "by_pid": None}
                self.setlist_add(item, front=True)
                if m.get("when") == "now":
                    if self.mode != "karaoke":
                        self.mode = "karaoke"
                        self._end_game()
                        self.quiz = None
                        self.image = None
                        self._broadcast_host({"t": "cmd", "action": "mode", "value": "karaoke"})
                    self._broadcast_host({"t": "cmd", "action": "next", "value": None})
                self.dirty = True
                return {"t": "ok", "msg": "Parte adesso" if m.get("when") == "now" else "Sarà la prossima"}
            elif t == "search":
                if not staff and not self.settings.get("guest_yt", True):
                    return {"t": "error", "msg": "La ricerca su YouTube è chiusa: scegli dalla libreria"}
                if now - c.last_search < 1.5:
                    return {"t": "error", "msg": "Un attimo…"}
                c.last_search = now
                q = str(m.get("q", ""))[:80].strip()
                if not q or not self.searcher:
                    return {"t": "search", "results": []}
                return {"_search": q}          # la ricerca (lenta) la fa chi chiama, fuori dal lock
            elif t == "request":
                vid = str(m.get("id", ""))
                if not re.fullmatch(r"[A-Za-z0-9_-]{6,20}", vid):
                    return {"t": "error", "msg": "Brano non valido"}
                if me and not staff and self._songs_of(me.id) >= self.settings["max_songs"]:
                    return {"t": "error", "msg": f"Hai già {self.settings['max_songs']} brani in attesa: aspetta che vengano cantati"}
                if any(r["vid"] == vid and r["status"] == "pending" for r in self.requests):
                    return {"t": "error", "msg": "Qualcuno l'ha già chiesto"}
                r = {"id": secrets.token_hex(4), "vid": vid, "title": str(m.get("title", ""))[:120],
                     "artist": str(m.get("artist", "") or "")[:80], "thumb": str(m.get("thumb", ""))[:300],
                     "pid": c.pid, "nick": me.nick if me else "Regia", "status": "pending", "at": now}
                self.requests.append(r)
                if staff:
                    self._approve_song(r)
                self.dirty = True
                return {"t": "ok", "msg": "Richiesta inviata alla regia" if not staff else "Aggiunto"}
            elif t == "vsearch":
                if now - c.last_search < 1.5:
                    return {"t": "error", "msg": "Un attimo…"}
                c.last_search = now
                q = str(m.get("q", ""))[:80].strip()
                if not q or not self.video_searcher:
                    return {"t": "vsearch", "results": []}
                return {"_vsearch": q}
            elif t == "vreq":
                vid = str(m.get("id", ""))
                if not re.fullmatch(r"[A-Za-z0-9_-]{6,20}", vid):
                    return {"t": "error", "msg": "Video non valido"}
                try:
                    dur = float(m.get("duration") or 0)
                except (TypeError, ValueError):
                    dur = 0
                if dur > 30 * 60:
                    return {"t": "error", "msg": "Video troppo lungo (massimo 30 minuti)"}
                if me and not staff and sum(1 for r in self.vreqs if r["pid"] == me.id and r["status"] == "pending") >= 5:
                    return {"t": "error", "msg": "Hai già 5 video in attesa"}
                if any(r["vid"] == vid and r["status"] in ("pending", "approved") for r in self.vreqs) \
                        or vid in self.collage.downloads or any(x.get("yt") == vid for x in self.media.items_of("video")):
                    return {"t": "error", "msg": "Questo video c'è già"}
                r = {"id": secrets.token_hex(4), "vid": vid, "title": str(m.get("title", ""))[:120], "thumb": str(m.get("thumb", ""))[:300],
                     "dur": dur, "pid": c.pid, "nick": me.nick if me else "Regia", "status": "pending"}
                self.vreqs.append(r)
                if staff:
                    self._approve("video", r["id"], True)
                self.dirty = True
                return {"t": "ok", "msg": "Video proposto alla regia" if not staff else "Lo scarico: entra nel collage appena pronto"}
            elif t == "quiz_submit":
                q = str(m.get("q", "")).strip()[:200]
                ans = [str(a).strip()[:80] for a in (m.get("answers") or []) if str(a).strip()][:4]
                correct = int(m.get("correct", 0))
                if len(q) < 5 or len(ans) < 2 or not 0 <= correct < len(ans):
                    return {"t": "error", "msg": "Scrivi la domanda e almeno 2 risposte"}
                if me and sum(1 for x in self.quiz_subs if x["pid"] == me.id and x["status"] == "pending") >= 5:
                    return {"t": "error", "msg": "Hai già 5 domande in attesa"}
                self.quiz_subs.append({"id": secrets.token_hex(4), "q": q, "answers": ans, "correct": correct,
                                       "pid": c.pid, "nick": me.nick if me else "Regia", "status": "pending"})
                self.dirty = True
                return {"t": "ok", "msg": "Domanda inviata alla regia"}
            elif t == "answer":
                return self._quiz_answer(c, m)
            elif t == "buzz":
                return self._image_buzz(c)
            elif t == "game" and m.get("a") == "act":
                return self.game.act(c, c.pid, m) if self.game and self.mode == "gioco" else None
            elif t == "draw":
                return self.game.draw(c, m.get("op") or {}) if self.game and hasattr(self.game, "draw") else None
            elif t == "chi_propose":
                txt = re.sub(r"\s+", " ", str(m.get("text", ""))).strip()[:140]
                txt = re.sub(r"^chi di noi\s*", "", txt, flags=re.I).rstrip(" ?")
                if len(txt) < 5:
                    return {"t": "error", "msg": "Scrivi una frase un po' più lunga"}
                if me and sum(1 for x in self.chi_subs if x["pid"] == me.id and x["status"] == "pending") >= 5:
                    return {"t": "error", "msg": "Hai già 5 frasi in attesa"}
                self.chi_subs.append({"id": secrets.token_hex(4), "text": txt, "pid": c.pid, "nick": me.nick if me else "Regia",
                                      "status": "approved" if staff else "pending"})
                self.dirty = True
                return {"t": "ok", "msg": "Inviata! La regia la approverà"}
            elif t == "flag":
                if self.quiz and self.bank and self.quiz.get("cur") and self.quiz["cur"].get("bank_id"):
                    self.bank.flag(self.quiz["cur"]["bank_id"], me.nick if me else "regia")
                return {"t": "ok", "msg": "Grazie, la controlleremo"}

            # ---------------------------------------------------------- regia / app
            elif not staff:
                return {"t": "error", "msg": "Solo la regia può farlo"}
            elif t == "approve":
                return self._approve(m.get("kind"), m.get("id"), bool(m.get("ok")))
            elif t == "kick":
                p = self.players.get(m.get("id"))
                if p:
                    p.status = "kicked"
                    for x in list(self.conns):
                        if x.pid == p.id:
                            x.closed = True
                            if x.kick:
                                x.kick()
                    self.dirty = True
                return {"t": "ok"}
            elif t == "mode":
                mode = m.get("mode")
                if mode in MODES:
                    if mode != self.mode:
                        self.mode = mode
                        if mode != "quiz":
                            self.quiz = None
                        if mode != "image":
                            self.image = None
                        if mode != "gioco":
                            self._end_game()
                        self._broadcast_host({"t": "cmd", "action": "mode", "value": mode})
                    self.dirty = True
                return {"t": "ok"}
            elif t == "scene":
                return self._scene(m)
            elif t == "gmusic":
                return self._gmusic(m)
            elif t == "tutorial":
                from .tutorial import SLIDES
                a = m.get("a")
                tu = self.tutorial
                if a == "start" and m.get("game") in SLIDES:
                    self.tutorial = {"game": m["game"], "i": 0}
                elif a in ("next", "prev") and tu:
                    tu["i"] += 1 if a == "next" else -1
                    if tu["i"] >= len(SLIDES[tu["game"]]):
                        self.tutorial = None
                    tu["i"] = max(0, tu["i"])
                else:
                    self.tutorial = None
                self.dirty = True
                return {"t": "ok"}
            elif t == "joincard":
                # QR per entrare "al volo": compare sopra a karaoke, giochi o sfondo senza fermare nulla
                on = bool(m.get("on"))
                size = m.get("size") if m.get("size") in ("angolo", "grande") else self.joincard["size"]
                try:
                    mins = max(0.0, min(60.0, float(m.get("minutes") or 0)))
                except (TypeError, ValueError):
                    mins = 0.0
                show = [x for x in (m.get("show") or self.joincard["show"]) if x in ("qr", "scaletta", "classifica")] or ["qr"]
                self.joincard = {"on": on, "size": size, "show": show,
                                 "until": time.time() + mins * 60 if on and mins else 0.0}
                self.dirty = True
                return {"t": "ok"}
            elif t == "sound":
                sid = str(m.get("id", ""))
                if sid != "stop" and sid not in SOUNDS and not (self.media.get(sid) or {}).get("kind") == "suono":
                    return {"t": "error", "msg": "Suono non trovato"}
                self._broadcast_host({"t": "cmd", "action": "sound", "value": sid})
                return {"t": "ok"}
            elif t == "clist":
                # elenco del collage per la regia (foto o video), con chi l'ha mandato e se e' nel giro
                kind = "video" if m.get("kind") == "video" else "image"
                return {"t": "clist", "kind": kind, "items": self.collage.items(kind)}
            elif t == "cshow":
                ids = [str(x) for x in (m.get("ids") or [])][:2000]
                self.collage.set_shown(ids, bool(m.get("on")))
                self.dirty = True
                return {"t": "ok"}
            elif t == "cdel":
                # eliminare davvero: solo le cose dell'archivio della festa (foto degli ospiti, caricate);
                # i file della cartella del PC si possono solo togliere dal giro
                gone, kept = 0, 0
                for eid in [str(x) for x in (m.get("ids") or [])][:2000]:
                    mid = self.collage.media_id(eid)
                    if mid:
                        if self.scene["bg"] == mid:
                            self.scene["bg"] = ""
                        if self.scene["video"] == mid:
                            self.scene.update(video="", vstate="stop")
                        self.media.remove(mid)
                        self.collage.drop([eid])
                        gone += 1
                    else:
                        self.collage.set_shown([eid], False)
                        kept += 1
                self.collage.rescan()
                self.dirty = True
                msg = f"{gone} eliminat{'a' if gone == 1 else 'e'}" if gone else ""
                if kept:
                    msg += (" · " if msg else "") + f"{kept} della cartella del PC tolt{'a' if kept == 1 else 'e'} dal giro"
                return {"t": "ok", "msg": msg}
            elif t == "media_del":
                if self.scene["bg"] == m.get("id"):
                    self.scene["bg"] = ""
                if self.scene["video"] == m.get("id"):
                    self.scene.update(video="", vstate="stop")
                self.media.remove(str(m.get("id", "")))
                self.dirty = True
                return {"t": "ok"}
            elif t == "karaoke":
                self._broadcast_host({"t": "cmd", "action": m.get("action"), "value": m.get("value")})
                return {"t": "ok"}
            elif t == "host_themes" and c.role == "host":
                self.host_themes = [{"id": str(x.get("id"))[:30], "label": str(x.get("label"))[:40]} for x in (m.get("themes") or [])[:60]]
                self.dirty = True
                return None
            elif t == "now" and c.role == "host":
                self.now = {k: m.get(k) for k in ("song_id", "title", "artist", "playing", "guide", "key", "tempo",
                                                  "mic", "fx", "micvol", "position", "duration", "fxp", "keyname", "native")}
                self.dirty = True
                return None
            elif t == "settings":
                for k in ("max_songs", "quiz_timer", "quiz_count", "image_bonus_uploader", "room_name", "guest_yt", "guest_sounds", "guest_music", "game_score"):
                    if k in m:
                        self.settings[k] = m[k] if k == "room_name" else bool(m[k]) if k in ("guest_yt", "guest_sounds", "guest_music", "game_score") else max(0, int(m[k]))
                if "score_vol" in m:
                    self.settings["score_vol"] = max(0.0, min(1.0, float(m["score_vol"])))
                if isinstance(m.get("auto"), dict):
                    for a, v in m["auto"].items():
                        if a in self.settings["auto"]:
                            self.settings["auto"][a] = bool(v)
                self._save_settings()
                self.dirty = True
                return {"t": "ok"}
            elif t == "score":
                # la regia corregge la classifica della serata: +/- punti, punteggio scritto a mano, togli
                pid = str(m.get("pid") or "")
                if pid not in self.players:
                    return {"t": "error", "msg": "Persona non trovata"}
                op = m.get("op")
                tot = self._evening_total(pid)
                if op == "add":
                    d = max(-100000, min(100000, int(m.get("v") or 0)))
                    self.scores["regia"][pid] = self.scores["regia"].get(pid, 0) + d
                elif op == "set":
                    v = max(-100000, min(1000000, int(m.get("v") or 0)))
                    self.scores["regia"][pid] = self.scores["regia"].get(pid, 0) + (v - tot)
                elif op == "remove":
                    for sc in list(self.scores.values()) + ([self.game.scores] if self.game and hasattr(self.game, "scores") else []):
                        sc.pop(pid, None)
                else:
                    return {"t": "error", "msg": "operazione sconosciuta"}
                self.dirty = True
                return {"t": "ok"}
            elif t == "reset_scores":
                kind = m.get("kind", "quiz")
                if kind == "tutto":          # classifica della serata da zero
                    self.scores = {k: {} for k in self.scores}
                    if self.game:
                        self.game.scores = {}
                elif kind in self.scores:
                    self.scores[kind] = {}
                self.dirty = True
                return {"t": "ok"}
            elif t == "game":
                return self._game_control(m)
            elif t == "quiz":
                return self._quiz_control(m)
            elif t == "image":
                return self._image_control(m)
            return {"t": "error", "msg": f"azione sconosciuta: {t}"}

    def _scene(self, m: dict):
        """Sfondo (immagine, animazione, scritta) e video sullo schermo."""
        sc = self.scene
        if "bg" in m:
            bg = str(m["bg"] or "")
            if bg and (self.media.get(bg) or {}).get("kind") != "sfondo":
                return {"t": "error", "msg": "Immagine non trovata"}
            sc["bg"] = bg
            sc["bgmode"] = "singolo"
        if "anim" in m and m["anim"] in ANIMS:
            sc["anim"] = m["anim"]
        if "caption" in m:
            sc["caption"] = re.sub(r"\s+", " ", str(m["caption"] or "")).strip()[:80]
        if "loop" in m:
            sc["loop"] = bool(m["loop"])
        if "vvol" in m:
            sc["vvol"] = max(0.0, min(1.0, float(m["vvol"])))
        if "video" in m:
            vid = str(m["video"] or "")
            if vid and (self.media.get(vid) or {}).get("kind") != "video":
                return {"t": "error", "msg": "Video non trovato"}
            sc["video"] = vid
            if vid:
                sc["vmode"] = "singolo"
                sc["vstate"], sc["vseq"] = "play", sc["vseq"] + 1      # parte dall'inizio
                if self.mode != "video":
                    self.mode = "video"
                    self.quiz = self.image = None
                    self._broadcast_host({"t": "cmd", "action": "mode", "value": "video"})
        if m.get("vmode") in ("singolo", "collage"):
            sc["vmode"] = m["vmode"]
            if self.mode != "video":
                self.mode = "video"
                self.quiz = self.image = None
                self._end_game()
                self._broadcast_host({"t": "cmd", "action": "mode", "value": "video"})
        if m.get("bgmode") in ("singolo", "collage"):
            sc["bgmode"] = m["bgmode"]
        if "vanim" in m and m["vanim"] in ANIMS:
            sc["vanim"] = m["vanim"]
        if "ganim" in m and m["ganim"] in ANIMS:
            sc["ganim"] = m["ganim"]
        if "frame" in m:
            sc["frame"] = str(m["frame"] or "")[:20]
        if "frame_text" in m:
            sc["frame_text"] = str(m["frame_text"] or "").strip()[:60]
        if "gvol" in m:
            sc["gvol"] = max(0.0, min(1.0, float(m["gvol"] or 0)))
        if "gtheme" in m:
            sc["gtheme"] = str(m["gtheme"] or "")[:30]
        if isinstance(m.get("collage"), dict):
            self.collage.set_opts(m["collage"])
        if m.get("rescan"):
            self.collage.rescan()
        if m.get("vstate") in ("play", "pause", "stop"):
            sc["vstate"] = m["vstate"]
            if m["vstate"] == "play" and m.get("restart"):
                sc["vseq"] += 1
        self.dirty = True
        return {"t": "ok"}

    def search(self, q: str) -> list:
        res = self.searcher(q) if self.searcher else []
        return [{"id": r["id"], "title": r.get("title"), "artist": r.get("guess_artist"), "song": r.get("guess_title"),
                 "duration": r.get("duration"), "thumb": r.get("thumbnail"), "ready": r.get("in_library", False)}
                for r in res[:12]]

    def _save_settings(self):
        try:
            self.settings_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.settings_file.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.settings, ensure_ascii=False), encoding="utf-8")
            tmp.replace(self.settings_file)
        except OSError:
            log.warning("impostazioni della festa non salvate")

    # ================================================================== approvazioni
    def _auto_pass(self):
        """approva da solo quello che la regia ha messo in automatico"""
        au = self.settings["auto"]
        if not any(au.values()):
            return
        todo = []
        if au["players"]:
            todo += [("player", p.id) for p in self.players.values() if p.status == "pending"]
        if au["songs"]:
            todo += [("song", r["id"]) for r in self.requests if r["status"] == "pending"]
            todo += [("music", r["id"]) for r in self.mreqs if r["status"] == "pending"]
        if au["media"]:
            todo += [("video", r["id"]) for r in self.vreqs if r["status"] == "pending"]
            todo += [("photo", x["id"]) for x in self.media.pending()]
            todo += [("image", x["id"]) for x in self.img_subs if x["status"] == "pending"]
        if au["quiz"]:
            todo += [("question", x["id"]) for x in self.quiz_subs if x["status"] == "pending"]
            todo += [("chi", x["id"]) for x in self.chi_subs if x["status"] == "pending"]
        for kind, iid in todo:
            try:
                self._approve(kind, iid, True)
            except Exception:
                log.exception("approvazione automatica %s", kind)

    def _approve(self, kind, item_id, ok):
        if kind == "player":
            p = self.players.get(item_id)
            if p and p.status == "pending":
                p.status = "approved" if ok else "kicked"
                if not ok:
                    for x in list(self.conns):
                        if x.pid == p.id:
                            x.closed = True
                            if x.kick:
                                x.kick()
        elif kind == "song":
            r = next((r for r in self.requests if r["id"] == item_id and r["status"] == "pending"), None)
            if r:
                if ok:
                    self._approve_song(r)
                else:
                    r["status"] = "rejected"
        elif kind == "video":
            r = next((r for r in self.vreqs if r["id"] == item_id and r["status"] == "pending"), None)
            if r:
                r["status"] = "approved" if ok else "rejected"
                if ok:
                    try:
                        self.collage.download_youtube(r["vid"], r["title"], r["nick"], on_fail=self._vreq_failed)
                    except ValueError:
                        r["status"] = "failed"
        elif kind == "photo":
            x = self.media.get(item_id)
            if x and x.get("pending"):
                if ok:
                    self.media.update(item_id, pending=None)
                else:
                    self.media.remove(item_id)
                self.collage.rescan()
        elif kind == "music":
            r = next((r for r in self.mreqs if r["id"] == item_id and r["status"] == "pending"), None)
            if r:
                r["status"] = "approved" if ok else "rejected"
                if ok:
                    self._music_in(r)
        elif kind == "chi":
            s = next((s for s in self.chi_subs if s["id"] == item_id and s["status"] == "pending"), None)
            if s:
                s["status"] = "approved" if ok else "rejected"
        elif kind in ("question", "image"):
            lst = self.quiz_subs if kind == "question" else self.img_subs
            s = next((s for s in lst if s["id"] == item_id and s["status"] == "pending"), None)
            if s:
                s["status"] = "approved" if ok else "rejected"
                if not ok and kind == "image":
                    (self.img_dir / f"{s['id']}.jpg").unlink(missing_ok=True)
        self.dirty = True
        return {"t": "ok"}

    def _approve_song(self, r):
        r["status"] = "approved"
        if r.get("sid"):           # gia' in libreria: va dritto in scaletta
            self.setlist_add({"id": r["sid"], "title": r.get("title"), "artist": r.get("artist"), "by": r["nick"], "by_pid": r["pid"]})
            return
        item = {"id": "yt-" + r["vid"], "title": r.get("title"), "artist": r.get("artist"), "thumb": r.get("thumb"),
                "by": r["nick"], "by_pid": r["pid"]}
        self.setlist_add(item)
        if self.on_song_approved:
            try:
                self.on_song_approved(r)
            except Exception:
                log.exception("preparazione brano richiesto")

    # ================================================================== GIOCHI (games.py)
    def has_lavagna(self) -> bool:
        return any(c.role == "lavagna" for c in self.conns)

    def _catalog(self):
        from .games import catalog
        lib = getattr(self.engine, "library", None)
        try:
            colls = [{"id": c["id"], "name": c["name"]} for c in lib.collections()] if lib else []
        except Exception:
            colls = []
        return catalog(self.game_opts, colls)

    def _save_game_opts(self):
        try:
            self.games_file.write_text(json.dumps(self.game_opts, ensure_ascii=False, indent=1), encoding="utf-8")
        except OSError:
            log.warning("opzioni giochi non salvate")

    def _game_control(self, m):
        from .games import GAMES, clean_opts
        a = m.get("a")
        if a in ("setup", "save"):
            gid = m.get("id")
            if gid not in GAMES:
                return {"t": "error", "msg": "Gioco sconosciuto"}
            opts = clean_opts(gid, {**(self.game_opts.get(gid) or {}), **(m.get("opts") or {})})
            self.game_opts[gid] = opts
            self._save_game_opts()
            if a == "save":
                self.dirty = True
                return {"t": "ok", "msg": "Impostazioni salvate"}
            g = GAMES[gid](self, opts)
            err = g.start()
            if err:
                return {"t": "error", "msg": err}
            self._end_game()
            self.game = g
            self.quiz = self.image = None
            if self.mode != "gioco":
                self.mode = "gioco"
                self._broadcast_host({"t": "cmd", "action": "mode", "value": "gioco"})
            self.dirty = True
            return {"t": "ok"}
        if a == "sounds":
            self.settings["game_sounds"] = bool(m.get("on"))
            self.dirty = True
            return {"t": "ok"}
        if a == "strokes":
            g = self.game
            return {"t": "strokes", "r": g.round, "ops": list(getattr(g, "strokes", []))} if g else None
        if not self.game:
            return {"t": "error", "msg": "Nessun gioco in corso"}
        if a == "close":
            self._end_game()
            self.dirty = True
            return {"t": "ok"}
        err = self.game.control(a, m)
        self.dirty = True
        return err or {"t": "ok"}

    def _broadcast_host(self, msg: dict):
        for c in list(self.conns):
            if c.role == "host":
                try:
                    c.send(msg)
                except Exception:
                    pass

    # ================================================================== QUIZ
    def _quiz_eligible(self) -> list[str]:
        cur = self.quiz["cur"] if self.quiz else None
        author = cur.get("author") if cur else None
        return [p.id for p in self.players.values() if p.status == "approved" and p.id != author]

    def _quiz_control(self, m):
        a = m.get("action")
        if a == "setup":
            src = m.get("source", "bank")
            count = max(1, min(100, int(m.get("count") or self.settings["quiz_count"])))
            timer = max(5, min(120, int(m.get("timer") or self.settings["quiz_timer"])))
            if src == "guests":
                pool = [q for q in self.quiz_subs if q["status"] == "approved"]
                qs = [{"q": q["q"], "answers": q["answers"], "correct": q["correct"], "author": q["pid"],
                       "author_nick": q["nick"], "cat": "Domande degli ospiti", "sub_id": q["id"]} for q in pool[:count]]
            else:
                if not self.bank:
                    return {"t": "error", "msg": "Archivio domande non disponibile"}
                qs = self.bank.pick(m.get("categories") or [], m.get("difficulty") or [], count)
            if not qs:
                return {"t": "error", "msg": "Nessuna domanda disponibile con questi filtri"}
            self.mode = "quiz"
            self.quiz = {"phase": "lobby", "questions": qs, "idx": -1, "timer": timer, "source": src,
                         "answers": {}, "cur": None, "dist": None, "gain": {},
                         "auto": bool(m.get("auto", True)), "paused": False, "since": time.time()}
            self.dirty = True
            return {"t": "ok"}
        q = self.quiz
        if not q:
            return {"t": "error", "msg": "Nessuna partita in corso"}
        if a in ("pause", "resume"):
            on = a == "pause"
            if on != q.get("paused"):
                now = time.time()
                if on:
                    q["pause_left"] = q.get("deadline", now) - now if q["phase"] == "question" else None
                    q["paused_at"] = now
                else:
                    if q.get("pause_left") is not None and q["phase"] == "question":
                        q["deadline"] = now + max(1.0, q["pause_left"])
                        q["start"] += now - q.get("paused_at", now)
                    q["since"] = q.get("since", now) + now - q.get("paused_at", now)
                q["paused"] = on
            self.dirty = True
            return {"t": "ok"}
        if a == "next":
            q["paused"] = False
            if q["phase"] in ("lobby", "board"):
                if q["idx"] + 1 >= len(q["questions"]):
                    q["phase"] = "end"
                else:
                    self._quiz_ask(q["idx"] + 1)
            elif q["phase"] == "question":
                self._quiz_reveal()
            elif q["phase"] == "reveal":
                self._quiz_after_reveal()
            q["since"] = time.time()
            self.dirty = True
        elif a == "end":
            q["phase"] = "end"
            self.dirty = True
        elif a == "close":
            self.quiz = None
            self.dirty = True
        return {"t": "ok"}

    def _quiz_ask(self, i):
        q = self.quiz
        src = q["questions"][i]
        order = list(range(len(src["answers"])))
        if not src.get("tf"):
            random.shuffle(order)
        q["cur"] = {**src, "order": order, "shown": [src["answers"][k] for k in order],
                    "correct_shown": order.index(src["correct"])}
        q["idx"] = i
        q["phase"] = "question"
        q["answers"] = {}
        q["start"] = time.time()
        q["deadline"] = q["start"] + q["timer"]
        q["dist"] = None
        q["gain"] = {}
        if src.get("sub_id"):
            for s in self.quiz_subs:
                if s["id"] == src["sub_id"]:
                    s["status"] = "used"

    def _quiz_answer(self, c, m):
        q = self.quiz
        if not q or q["phase"] != "question" or not c.pid:
            return None
        if c.pid not in self._quiz_eligible():
            return {"t": "error", "msg": "Questa domanda l'hai scritta tu: guarda gli altri!"}
        if c.pid in q["answers"]:
            return None
        try:
            choice = int(m.get("choice"))
        except (TypeError, ValueError):
            return None
        if not 0 <= choice < len(q["cur"]["shown"]) or m.get("idx") != q["idx"]:
            return None
        q["answers"][c.pid] = (choice, time.time() - q["start"])
        self.dirty = True
        return {"t": "ok"}

    def _quiz_after_reveal(self):
        q = self.quiz
        nxt = q["idx"] + 1
        if nxt >= len(q["questions"]):
            q["phase"] = "end"
        elif q.get("auto") and nxt % 5:
            self._quiz_ask(nxt)                    # classifica solo ogni 5 domande
        else:
            q["phase"] = "board"

    def _quiz_auto(self, now):
        """quiz che va avanti da solo: regole, domanda, risposta, (classifica ogni 5), domanda..."""
        q = self.quiz
        if not q or not q.get("auto") or q.get("paused") or q["phase"] in ("end", "question"):
            return
        if q.get("_ph") != (q["phase"], q["idx"]):
            q["_ph"], q["since"] = (q["phase"], q["idx"]), now
        el = now - q["since"]
        if (q["phase"] == "lobby" and el >= 8) or (q["phase"] == "board" and el >= 6):
            if q["idx"] + 1 >= len(q["questions"]):
                q["phase"] = "end"
            else:
                self._quiz_ask(q["idx"] + 1)
            self.dirty = True
        elif q["phase"] == "reveal" and el >= 7:
            self._quiz_after_reveal()
            self.dirty = True

    def _image_auto(self, now):
        """indovina l'immagine: lo zoom si allarga da solo (finche' nessuno ha prenotato la risposta)"""
        g = self.image
        if not g or not self.settings.get("image_auto", True) or g.get("paused"):
            return
        key = (g["phase"], g["step"], len(g["queue"]))
        if g.get("_k") != key:
            g["_k"], g["_t"] = key, now
            return
        if g["phase"] == "round" and not g["queue"] and now - g["_t"] >= 7 and g["step"] < len(g["zooms"]) - 1:
            g["step"] += 1
            self.dirty = True
        elif g["phase"] == "reveal" and now - g["_t"] >= 8:
            pool = [s for s in self.img_subs if s["status"] == "approved"]
            if pool:
                self._image_control({"action": "close"})
                self._image_control({"action": "start", "id": pool[0]["id"]})

    def _quiz_tick(self):
        q = self.quiz
        if q and q.get("paused"):
            return
        if q and q["phase"] == "question":
            elig = self._quiz_eligible()
            if time.time() >= q["deadline"] or (elig and all(p in q["answers"] for p in elig)):
                self._quiz_reveal()

    def _quiz_reveal(self):
        q = self.quiz
        cur = q["cur"]
        dist = [0] * len(cur["shown"])
        gain = {}
        for pid, (ch, dt) in q["answers"].items():
            dist[ch] += 1
            if ch == cur["correct_shown"]:
                pts = int(round(500 + 500 * max(0.0, 1 - dt / q["timer"])))
                gain[pid] = pts
                self.scores["quiz"][pid] = self.scores["quiz"].get(pid, 0) + pts
            else:
                self.scores["quiz"].setdefault(pid, 0)
        for pid in self._quiz_eligible():
            self.scores["quiz"].setdefault(pid, 0)
        q["dist"], q["gain"] = dist, gain
        q["phase"] = "reveal"
        self.dirty = True

    def _quiz_view(self, c: Conn, staff: bool):
        q = self.quiz
        if not q:
            return None
        cur = q["cur"]
        v = {"phase": q["phase"], "idx": q["idx"], "total": len(q["questions"]), "timer": q["timer"], "source": q["source"],
             "auto": q.get("auto", False), "paused": q.get("paused", False)}
        if cur and q["phase"] in ("question", "reveal"):
            v.update({"q": cur["q"], "answers": cur["shown"], "cat": cur.get("cat"), "img": cur.get("img"),
                      "tf": bool(cur.get("tf")), "author": cur.get("author_nick"),
                      "left": (max(0.0, q.get("pause_left") or 0) if q.get("paused") else max(0.0, q["deadline"] - time.time())) if q["phase"] == "question" else 0,
                      "answered": len(q["answers"]), "eligible": len(self._quiz_eligible())})
            if c.pid:
                mine = q["answers"].get(c.pid)
                v["my_choice"] = mine[0] if mine else None
                v["can_answer"] = c.pid in self._quiz_eligible()
            if q["phase"] == "reveal":
                v.update({"correct": cur["correct_shown"], "dist": q["dist"],
                          "my_gain": q["gain"].get(c.pid) if c.pid else None, "bank_id": cur.get("bank_id")})
            elif staff:
                v["correct"] = cur["correct_shown"]    # la regia la vede in anteprima
        if q["phase"] in ("board", "end", "reveal"):
            v["board"] = self._board("quiz")[:10]
        return v

    # ================================================================== INDOVINA L'IMMAGINE
    def add_image(self, c: Conn, img_id: str, answer: str):
        with self.lock:
            me = self.players.get(c.pid) if c.pid else None
            staff = c.role in ("regia", "host")
            if not staff and not (me and me.status == "approved"):
                raise PermissionError("non approvato")
            if me and sum(1 for s in self.img_subs if s["pid"] == me.id and s["status"] == "pending") >= 3:
                raise ValueError("Hai già 3 immagini in attesa")
            s = {"id": img_id, "answer": answer[:80], "pid": c.pid, "nick": me.nick if me else "Regia", "status": "approved" if staff else "pending"}
            self.img_subs.append(s)
            self.dirty = True
            return s

    def can_see_image(self, c: Conn) -> bool:
        return c.role in ("regia", "host")

    def _image_control(self, m):
        a = m.get("action")
        g = self.image
        if a == "start":
            sid = m.get("id")
            pool = [s for s in self.img_subs if s["status"] == "approved"]
            s = next((x for x in pool if x["id"] == sid), None) or (pool[0] if pool else None)
            if not s:
                return {"t": "error", "msg": "Nessuna immagine approvata"}
            s["status"] = "used"
            self.mode = "image"
            self.image = {"phase": "round", "sub": s, "step": 0, "zooms": ZOOMS,
                          "focus": [random.uniform(0.2, 0.8), random.uniform(0.2, 0.8)],
                          "queue": [], "locked": [], "winner": None, "points": None}
            self.dirty = True
            return {"t": "ok"}
        if not g:
            return {"t": "error", "msg": "Nessun round in corso"}
        if a == "step" and g["phase"] == "round":
            g["step"] = min(len(g["zooms"]) - 1, g["step"] + 1)
        elif a == "judge" and g["phase"] == "round" and g["queue"]:
            pid = g["queue"][0]
            if m.get("ok"):
                pts = int(m.get("points") or self.default_image_points())
                self.scores["image"][pid] = self.scores["image"].get(pid, 0) + pts
                up = g["sub"].get("pid")
                bonus = int(self.settings.get("image_bonus_uploader", 0))
                if up and up in self.players and bonus:
                    self.scores["image"][up] = self.scores["image"].get(up, 0) + bonus
                g["winner"], g["points"] = pid, pts
                g["phase"], g["step"] = "reveal", len(g["zooms"]) - 1
            else:
                g["queue"].pop(0)
                g["locked"].append(pid)
        elif a == "reveal":
            g["phase"], g["step"] = "reveal", len(g["zooms"]) - 1
        elif a == "close":
            self.image = None
            (self.img_dir / f"{g['sub']['id']}.jpg").unlink(missing_ok=True)
        self.dirty = True
        return {"t": "ok"}

    def default_image_points(self) -> int:
        g = self.image
        if not g:
            return 100
        return max(20, 150 - 25 * g["step"])

    def _image_buzz(self, c):
        g = self.image
        if not g or g["phase"] != "round" or not c.pid:
            return None
        if c.pid == g["sub"].get("pid"):
            return {"t": "error", "msg": "L'immagine è tua: non vale!"}
        if c.pid in g["locked"]:
            return {"t": "error", "msg": "Hai già sbagliato questo round"}
        if c.pid not in g["queue"]:
            g["queue"].append(c.pid)
            self.dirty = True
        return {"t": "ok"}

    def _image_view(self, c: Conn, staff: bool):
        g = self.image
        if not g:
            return {"ready": sum(1 for s in self.img_subs if s["status"] == "approved")} if staff else None
        nick = lambda pid: self.players[pid].nick if pid in self.players else "?"
        v = {"phase": g["phase"], "step": g["step"], "steps": len(g["zooms"]) - 1,
             "queue": [{"id": p, "nick": nick(p), "color": self.players[p].color if p in self.players else "#888"} for p in g["queue"]],
             "locked": g["locked"], "board": self._board("image")[:10],
             "my_pos": (g["queue"].index(c.pid) + 1) if c.pid in g["queue"] else None,
             "locked_me": c.pid in g["locked"], "mine": c.pid == g["sub"].get("pid"),
             "uploader": g["sub"]["nick"] if g["phase"] == "reveal" else None,
             "winner": nick(g["winner"]) if g["winner"] else None, "points": g["points"]}
        if g["phase"] == "reveal" or staff:
            v["answer"] = g["sub"]["answer"]
        if staff:
            v.update({"img": g["sub"]["id"], "zoom": g["zooms"][g["step"]], "focus": g["focus"],
                      "default_points": self.default_image_points(), "uploader_staff": g["sub"]["nick"]})
        return v

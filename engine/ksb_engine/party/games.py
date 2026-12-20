"""Giochi della festa: Indovina la canzone, Completa il testo, Disegna e indovina, L'impostore,
Chi di noi?, Il sondaggio, Più o meno.

Ogni gioco ha opzioni personalizzabili (salvate per la volta dopo), si comanda dalla regia
(o dal PC) con pochi pulsanti e i giocatori rispondono dal telefono. Tutto sul PC.
"""
from __future__ import annotations

import difflib
import random
import re
import time
import unicodedata

from . import giochi_dati as D

# ====================================================================== testo: confronti "a orecchio"
ARTICLES = {"il", "lo", "la", "i", "gli", "le", "un", "uno", "una", "l", "un'", "del", "della", "dei", "delle", "di", "a", "e", "the"}


def norm(s: str) -> str:
    s = unicodedata.normalize("NFD", str(s).lower())
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return " ".join(s.split())


def lev(a: str, b: str, cap: int = 3) -> int:
    if abs(len(a) - len(b)) > cap:
        return cap + 1
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def word_ok(a: str, b: str) -> bool:
    """due parole "uguali" anche con un errore di battitura"""
    if a == b:
        return True
    n = max(len(a), len(b))
    return n >= 4 and lev(a, b, 2) <= (1 if n < 8 else 2)


def same_answer(guess: str, target: str) -> bool:
    g, t = norm(guess), norm(target)
    if not g:
        return False
    if g == t or word_ok(g.replace(" ", ""), t.replace(" ", "")):
        return True
    gw = [w for w in g.split() if w not in ARTICLES]
    tw = [w for w in t.split() if w not in ARTICLES]
    return bool(tw) and len(gw) == len(tw) and all(word_ok(x, y) for x, y in zip(gw, tw))


def close_answer(guess: str, target: str) -> bool:
    g, t = norm(guess).replace(" ", ""), norm(target).replace(" ", "")
    return len(g) >= 3 and difflib.SequenceMatcher(None, g, t).ratio() >= 0.72


def clean_title(t: str) -> str:
    t = re.sub(r"[\(\[].*?[\)\]]", " ", t or "")
    t = re.split(r"\s(?:feat\.?|ft\.?|featuring)\s", t, flags=re.I)[0]
    if " - " in t:
        t = t.split(" - ")[-1]
    return t.strip()


def title_ok(guess: str, title: str) -> bool:
    t = clean_title(title)
    if same_answer(guess, t):
        return True
    g, n = norm(guess), norm(t)
    if len(g) >= 4 and difflib.SequenceMatcher(None, g, n).ratio() >= 0.8:
        return True
    tw = [w for w in n.split() if w not in ARTICLES and len(w) >= 3]
    gw = g.split()
    return len(tw) >= 2 and sum(any(word_ok(w, x) for x in gw) for w in tw) >= max(2, round(len(tw) * 0.75))


def lines_of(text: str) -> list[str]:
    return [x.strip() for x in str(text or "").splitlines() if x.strip()]


def pool(builtin: list, custom: list, source: str) -> list:
    if source == "tue":
        return list(custom)
    if source == "pronte":
        return list(builtin)
    return list(custom) + list(builtin)


SOURCE_OPT = {"k": "fonte", "label": "Contenuti", "type": "choice", "def": "miste",
              "choices": [["miste", "Pronti + i tuoi"], ["pronte", "Solo pronti"], ["tue", "Solo i tuoi"]]}


# ====================================================================== base comune
class Game:
    ID = TITLE = EMOJI = DESC = ""
    OPTIONS: list[dict] = []
    MIN_PLAYERS = 1

    def __init__(self, party, opts: dict):
        self.p = party
        self.o = opts
        self.phase = "lobby"
        self.round = 0
        self.rounds = int(opts.get("rounds") or 5)
        self.scores: dict[str, int] = {}
        self.gain: dict[str, int] = {}
        self.deadline = 0.0
        self.total = 0
        self.seq = 0
        # va avanti da solo (la regia puo' mettere in pausa, saltare o fermare)
        self.auto = bool(opts.get("auto", True))
        self.paused = False
        self._pause_left = None
        self._auto_key = None
        self._auto_since = 0.0

    # ---------------------------------------------------------------- utilità
    def pids(self) -> list[str]:
        return [p.id for p in self.p.players.values() if p.status == "approved"]

    def nick(self, pid) -> str:
        p = self.p.players.get(pid)
        return p.nick if p else "?"

    def color(self, pid) -> str:
        p = self.p.players.get(pid)
        return p.color if p else "#888"

    def pub(self, pid) -> dict:
        return {"id": pid, "nick": self.nick(pid), "color": self.color(pid)}

    def add(self, pid, pts: int):
        if pid in self.p.players:
            self.scores[pid] = self.scores.get(pid, 0) + int(pts)
            self.gain[pid] = self.gain.get(pid, 0) + int(pts)

    def board(self, n: int = 10) -> list[dict]:
        rows = [dict(self.pub(pid), points=pts) for pid, pts in self.scores.items() if pid in self.p.players]
        rows.sort(key=lambda r: -r["points"])
        return rows[:n]

    def sound(self, name: str):
        if self.p.settings.get("game_sounds", True):
            self.p._broadcast_host({"t": "cmd", "action": "sound", "value": name})

    def timer(self, secs: float):
        self.total = secs
        self.deadline = time.time() + secs if secs else 0.0

    def left(self):
        if self.paused:
            return max(0.0, self._pause_left) if self._pause_left is not None else None
        return max(0.0, self.deadline - time.time()) if self.deadline else None

    def expired(self, now) -> bool:
        return bool(self.deadline) and now >= self.deadline

    def dirty(self):
        self.p.dirty = True

    # ---------------------------------------------------------------- ciclo di gioco
    def start(self):
        """prepara la partita; ritorna un messaggio d'errore se non si puo' giocare"""
        if len(self.pids()) < self.MIN_PLAYERS:
            return f"Servono almeno {self.MIN_PLAYERS} giocatori approvati"
        return None

    def next_round(self):
        raise NotImplementedError

    def advance(self):
        """pulsante "Avanti" della regia"""
        if self.phase in ("lobby", "board"):
            if self.round >= self.rounds:
                self.finish()
            else:
                self.gain = {}
                self.round += 1
                self.next_round()
        elif self.phase == "reveal":
            self.phase = "board" if self.round < self.rounds else "end"
            if self.phase == "end":
                self.finish()

    def finish(self):
        self.phase = "end"
        self.deadline = 0
        self.sound("vittoria")

    def control(self, a: str, m: dict):
        if a in ("pause", "resume"):
            self.pause(a == "pause")
        elif a == "next":
            if self.paused:
                self.pause(False)
            if self.auto and self.phase == "reveal":
                self.next_or_board()
            else:
                self.advance()
        elif a == "end":
            self.finish()
        elif a == "clip_started":
            # il PC dice quando il pezzo di canzone si SENTE davvero (scaricato, decodificato, partito)
            try:
                self.clip_started(int(m.get("seq")))
            except (TypeError, ValueError):
                pass
        elif a == "skip" and self.phase not in ("lobby", "board", "end"):
            self.deadline = 0
            self.reveal()
        else:
            return self.extra_control(a, m)
        return None

    def extra_control(self, a, m):
        return None

    def clip_started(self, seq: int):
        pass

    def reveal(self):
        self.phase = "reveal"
        self.deadline = 0

    def act(self, c, pid, m):
        return None

    def tick(self, now):
        pass

    # ---------------------------------------------------------------- avanzamento automatico
    LOBBY_SECS = 8          # regole sullo schermo prima di partire
    REVEAL_SECS = 7         # risposta giusta in vista
    BOARD_SECS = 6          # classifica breve
    BOARD_EVERY = 5         # classifica ogni N round
    AUTO_IDLE: dict = {}    # fasi senza timer proprio: fase -> (secondi, metodo)

    def pause(self, on: bool):
        if on == self.paused:
            return
        now = time.time()
        if on:
            self._pause_left = (self.deadline - now) if self.deadline else None
            self.deadline = 0.0
            self._paused_at = now
        else:
            if self._pause_left is not None:
                self.deadline = now + max(1.0, self._pause_left)
            self._auto_since += now - getattr(self, "_paused_at", now)
        self.paused = on

    def next_or_board(self):
        """dopo la risposta: classifica solo ogni BOARD_EVERY round (e alla fine), altrimenti avanti"""
        if self.round >= self.rounds:
            self.advance()
        elif self.round % self.BOARD_EVERY == 0:
            self.advance()
        else:
            self.gain = {}
            self.round += 1
            self.next_round()

    def auto_tick(self, now):
        if not self.auto or self.paused or self.phase == "end":
            return
        key = (self.phase, self.round)
        if key != self._auto_key:
            self._auto_key, self._auto_since = key, now
        el = now - self._auto_since
        ph = self.phase
        if ph == "lobby" and el >= self.LOBBY_SECS:
            self.advance()
        elif ph == "reveal" and el >= self.REVEAL_SECS:
            self.next_or_board()
        elif ph == "board" and el >= self.BOARD_SECS:
            self.advance()
        elif ph in self.AUTO_IDLE and not self.deadline:
            secs, fn = self.AUTO_IDLE[ph]
            if el >= secs:
                getattr(self, fn)()
        else:
            return
        self.dirty()

    # ---------------------------------------------------------------- viste
    def controls(self) -> list[dict]:
        ph = self.phase
        if self.auto and ph != "end":
            c = [{"a": "resume", "label": "▶ Riprendi", "main": True} if self.paused else {"a": "pause", "label": "⏸ Pausa"}]
            if ph not in ("lobby", "board", "reveal"):
                c.append({"a": "skip", "label": "⏭ Svela subito"})
            elif ph != "lobby" or True:
                c.append({"a": "next", "label": "⏩ Avanti"})
            c.append({"a": "end", "label": "⏹ Ferma"})
            return c
        if ph in ("lobby", "board"):
            return [{"a": "next", "label": "▶ Inizia" if ph == "lobby" else ("▶ Prossimo round" if self.round < self.rounds else "🏆 Classifica finale"), "main": True},
                    {"a": "end", "label": "Termina"}]
        if ph == "reveal":
            return [{"a": "next", "label": "▶ Avanti", "main": True}, {"a": "end", "label": "Termina"}]
        if ph == "end":
            return []
        return [{"a": "skip", "label": "⏭ Svela subito"}, {"a": "end", "label": "Termina"}]

    def base_view(self, c, staff) -> dict:
        v = {"id": self.ID, "title": self.TITLE, "emoji": self.EMOJI, "phase": self.phase, "round": self.round,
             "rounds": self.rounds, "left": self.left(), "total": self.total, "paused": self.paused}
        if self.phase in ("reveal", "board", "end") or staff:
            v["board"] = self.board(10 if self.phase != "end" else 30)
        if c.pid:
            v["my_gain"] = self.gain.get(c.pid)
            v["my_points"] = self.scores.get(c.pid, 0)
        if staff:
            v["controls"] = self.controls()
        return v

    def view(self, c, staff) -> dict:
        return self.base_view(c, staff)


# ====================================================================== musica: brani della libreria
class _SongGame(Game):
    def library(self):
        eng = self.p.engine
        return getattr(eng, "library", None)

    def songs(self, need_lyrics=False) -> list[dict]:
        lib = self.library()
        if not lib:
            return []
        ids = None
        coll = self.o.get("coll") or ""
        if coll:
            c = next((x for x in lib.collections() if x.get("id") == coll), None)
            ids = set(c["songs"]) if c else set()
        out = []
        for m in lib.list():
            sid = m.get("id")
            if not sid or (ids is not None and sid not in ids) or "instrumental.ogg" not in m.get("files", []):
                continue
            if m.get("status", "ready") != "ready":
                continue
            if need_lyrics:
                ly = lib.read_json(sid, "lyrics.json") or {}
                if len(ly.get("lines") or []) < 6:
                    continue
            out.append({"id": sid, "title": m.get("title") or sid, "artist": m.get("artist") or "",
                        "duration": float(m.get("duration") or 0), "voc": "vocals.ogg" in m.get("files", [])})
        return out

    def lyrics(self, sid) -> list[dict]:
        lib = self.library()
        ly = (lib.read_json(sid, "lyrics.json") if lib else None) or {}
        out = []
        for ln in ly.get("lines") or []:
            words = [w for w in ln.get("words") or [] if str(w.get("text", "")).strip()]
            start = ln.get("start", words[0]["start"] if words else None)
            end = ln.get("end", words[-1]["end"] if words else None)
            if start is None or end is None:
                continue
            out.append({"start": float(start), "end": float(end), "text": ln.get("text") or " ".join(w["text"] for w in words),
                        "words": [str(w["text"]).strip() for w in words],
                        "wt": [(float(w.get("start", start)), float(w.get("end", end))) for w in words]})
        return out

    def play(self, sid, start, dur, voice):
        """l'app sul PC suona questo pezzo (cambia "seq" = riparti)"""
        self.seq += 1
        self.clip = {"song": sid, "start": round(max(0.0, start), 2), "dur": round(dur, 2), "voice": bool(voice), "seq": self.seq}

    def base_view(self, c, staff):
        v = super().base_view(c, staff)
        if c.role == "host" and getattr(self, "clip", None):
            v["clip"] = self.clip
        return v


class Canzone(_SongGame):
    ID, TITLE, EMOJI = "canzone", "Indovina la canzone", "🎵"
    DESC = "Parte un pezzo della base: chi riconosce prima la canzone fa più punti."
    OPTIONS = [
        {"k": "rounds", "label": "Canzoni", "type": "int", "min": 1, "max": 30, "def": 8},
        {"k": "clip", "label": "Secondi di ascolto", "type": "int", "min": 5, "max": 40, "def": 15},
        {"k": "voce", "label": "Durante l'ascolto", "type": "choice", "def": "no", "choices": [["no", "Solo la base (difficile)"], ["si", "Con la voce (facile)"]]},
        {"k": "modo", "label": "Come si risponde", "type": "choice", "def": "scelte", "choices": [["scelte", "4 risposte tra cui scegliere"], ["scrivi", "Scrivendo il titolo"]]},
        {"k": "coll", "label": "Brani da", "type": "collection", "def": ""},
    ]

    def start(self):
        err = super().start()
        if err:
            return err
        self.pool = self.songs()
        if not self.pool:
            return "Nella libreria (o nella raccolta scelta) non ci sono brani pronti"
        self.modo = self.o.get("modo", "scelte") if len(self.pool) >= 4 else "scrivi"
        random.shuffle(self.pool)
        self.queue = list(self.pool)
        self.rounds = min(self.rounds, len(self.pool))
        self.clip = None
        return None

    def offset(self, s) -> float:
        lines = self.lyrics(s["id"])
        if len(lines) >= 4:
            a, b = int(len(lines) * 0.25), max(int(len(lines) * 0.6), int(len(lines) * 0.25) + 1)
            return lines[random.randrange(a, b)]["start"] - 0.4
        return (s["duration"] or 180) * 0.33

    def next_round(self):
        s = self.queue.pop(0)
        self.cur = s
        self.answers: dict[str, tuple] = {}
        opts = None
        if self.modo == "scelte":
            others = random.sample([x for x in self.pool if x["id"] != s["id"]], 3)
            opts = [s] + others
            random.shuffle(opts)
            self.correct = opts.index(s)
        self.options = [{"title": clean_title(x["title"]), "artist": x["artist"]} for x in (opts or [])]
        dur = float(self.o.get("clip") or 15)
        self.start_at = self.offset(s)
        self.play(s["id"], self.start_at, dur, self.o.get("voce") == "si" and s["voc"])
        self.phase = "listen"
        self.t0 = time.time()
        self.timer(dur + 3)

    def act(self, c, pid, m):
        if self.phase != "listen" or pid in self.answers:
            return None
        dt = time.time() - self.t0
        if self.modo == "scelte":
            try:
                ch = int(m.get("choice"))
            except (TypeError, ValueError):
                return None
            if not 0 <= ch < len(self.options):
                return None
            self.answers[pid] = (ch, dt, ch == self.correct)
        else:
            txt = str(m.get("text", ""))[:80]
            ok = title_ok(txt, self.cur["title"])
            if not ok:
                if close_answer(txt, clean_title(self.cur["title"])):
                    return {"t": "toast", "msg": "Quasi! Riprova 😉"}
                return {"t": "toast", "msg": "No… riprova!"}
            self.answers[pid] = (txt, dt, True)
        self.dirty()
        return {"t": "ok"}

    def tick(self, now):
        if self.phase == "listen":
            if self.expired(now) or (self.modo == "scelte" and self.answers and all(p in self.answers for p in self.pids())):
                self.reveal()
                self.dirty()

    def reveal(self):
        super().reveal()
        dur = float(self.o.get("clip") or 15)
        first = None
        for pid, (_, dt, ok) in sorted(self.answers.items(), key=lambda kv: kv[1][1]):
            if ok:
                pts = 200 + int(800 * max(0.0, 1 - dt / (dur + 3)))
                if first is None:
                    first, pts = pid, pts + 100
                self.add(pid, pts)
            else:
                self.add(pid, 0)
        self.first = first
        self.play(self.cur["id"], self.start_at, 14, self.cur["voc"])   # ora con la voce

    def view(self, c, staff):
        v = self.base_view(c, staff)
        if self.phase in ("listen", "reveal"):
            v.update({"modo": self.modo, "options": self.options, "answered": len(self.answers), "players": len(self.pids())})
            if c.pid in self.answers:
                v["my_answer"] = self.answers[c.pid][0] if self.modo == "scelte" else True
        if self.phase == "reveal":
            v.update({"song": {"id": self.cur["id"], "title": clean_title(self.cur["title"]), "artist": self.cur["artist"]},
                      "correct": getattr(self, "correct", None), "first": self.pub(self.first) if self.first else None,
                      "right": [self.pub(p) for p, a in self.answers.items() if a[2]]})
        elif staff and self.phase == "listen":
            v["song_staff"] = clean_title(self.cur["title"])
        return v


LEAD_IN = 4.5          # Continua tu!: secondi di base prima della prima frase (conto alla rovescia)


class Continua(_SongGame):
    """Continua tu! Il sistema sceglie una canzone, qualcuno dice "Vado io!" e la canta al microfono
    come al karaoke; a un certo punto (a caso) base e testo si fermano: deve andare avanti da solo.
    Il pubblico vota dal telefono se ce l'ha fatta, poi si sente il pezzo vero per controllare."""
    ID, TITLE, EMOJI = "continua", "Continua tu!", "🎤"
    DESC = "Si canta al microfono: a un certo punto musica e parole spariscono e bisogna andare avanti da soli. Il pubblico decide!"
    OPTIONS = [
        {"k": "rounds", "label": "Canzoni", "type": "int", "min": 1, "max": 20, "def": 6},
        {"k": "ascolto", "label": "Secondi di karaoke prima dello stop", "type": "int", "min": 15, "max": 60, "def": 30},
        {"k": "solo", "label": "Secondi da cantare da soli", "type": "int", "min": 8, "max": 30, "def": 15},
        {"k": "voto", "label": "Secondi per votare", "type": "int", "min": 8, "max": 40, "def": 15},
        {"k": "coll", "label": "Brani da", "type": "collection", "def": ""},
    ]
    REVEAL_SECS = 20         # si riascolta il pezzo vero

    def start(self):
        err = super().start()
        if err:
            return err
        self.pool = self.songs(need_lyrics=True)
        if not self.pool:
            return "Servono brani pronti con il testo sincronizzato"
        random.shuffle(self.pool)
        self.clip = None
        self.pending = None
        self._prepare()
        return None

    def _prepare(self):
        """sceglie la prossima canzone e il punto di stop (cosi' il PC prepara l'audio in anticipo)"""
        ascolto, solo = int(self.o.get("ascolto") or 30), int(self.o.get("solo") or 15)
        for _ in range(len(self.pool)):
            s = self.pool.pop(0)
            self.pool.append(s)
            lines = self.lyrics(s["id"])
            # stop prima di una frase cantata, dopo almeno ~35 s, con abbastanza testo dopo
            cand = [i for i in range(1, len(lines))
                    if lines[i]["start"] >= max(35.0, lines[0]["start"] + ascolto)
                    and any(ln["start"] >= lines[i]["start"] + solo * 0.6 for ln in lines[i:])
                    and len(lines[i]["words"]) >= 3]
            if not cand:
                continue
            i = random.choice(cand)
            stop = lines[i]["start"] - 0.15
            j = max(0, max((k for k in range(i) if lines[k]["start"] <= stop - ascolto), default=0))
            begin = max(0.0, lines[j]["start"] - LEAD_IN)       # qualche secondo di base: si vede il conto alla rovescia
            self.pending = {"song": s, "lines": lines, "i": i, "stop": stop, "begin": begin}
            self.next_clip = {"song": s["id"], "start": round(begin, 2), "dur": round(stop - begin, 2), "voice": False, "seq": -1}
            return
        self.pending = None

    def next_round(self):
        if not self.pending:
            self._prepare()
        if not self.pending:
            self.finish()
            return
        self.cur = self.pending
        self.pending = None
        self.singer = None
        self.volunteers: list[str] = []
        self.votes: dict[str, bool] = {}
        self.won = None
        self.phase = "pick"
        self.timer(20)
        self.sound("tamburi")

    def start_sing(self, pid):
        self.singer = pid
        c = self.cur
        self.play(c["song"]["id"], c["begin"], c["stop"] - c["begin"], False)
        self.phase = "sing"
        self.timer(c["stop"] - c["begin"] + 0.4)
        self._prepare()                       # intanto si prepara la prossima

    def act(self, c, pid, m):
        a = m.get("what")
        if a == "vado" and self.phase == "pick" and pid:
            if pid not in self.volunteers:
                self.volunteers.append(pid)
            if not self.singer:
                self.start_sing(pid)
        elif a == "vote" and self.phase == "vote" and pid and pid != self.singer:
            self.votes[pid] = bool(m.get("ok"))
        else:
            return None
        self.dirty()
        return {"t": "ok"}

    def extra_control(self, a, m):
        if a == "random" and self.phase == "pick":
            pids = self.pids()
            if pids:
                self.start_sing(random.choice(pids))
                self.dirty()
        elif a == "singer" and self.phase == "pick" and m.get("pid") in self.p.players:
            self.start_sing(m["pid"])
            self.dirty()
        return None

    def controls(self):
        c = super().controls()
        if self.phase == "pick":
            c.insert(0, {"a": "random", "label": "🎲 Scegli a caso chi canta", "main": True})
        return c

    def tick(self, now):
        if not self.expired(now) and not (self.phase == "vote" and self._all_voted()):
            return
        if self.phase == "pick":
            pids = self.pids()
            if pids:
                self.start_sing(random.choice(pids))     # nessun volontario: si sceglie a caso
            else:
                self.timer(20)
        elif self.phase == "sing":
            self.clip = None
            self.phase = "solo"
            self.timer(int(self.o.get("solo") or 15))
        elif self.phase == "solo":
            self.phase = "vote"
            self.timer(int(self.o.get("voto") or 15))
            self.sound("suspense")
        elif self.phase == "vote":
            self.reveal()
        self.dirty()

    def _all_voted(self):
        voters = [p for p in self.pids() if p != self.singer]
        return bool(voters) and all(p in self.votes for p in voters)

    def reveal(self):
        super().reveal()
        yes = sum(1 for v in self.votes.values() if v)
        no = len(self.votes) - yes
        self.won = yes > no
        self.yes, self.no = yes, no
        if self.singer and self.won:
            self.add(self.singer, 1000)
        for pid, v in self.votes.items():
            if v == self.won:
                self.add(pid, 100)
        self.sound("applausi" if self.won else "boing")
        c = self.cur
        solo = int(self.o.get("solo") or 15)
        self.play(c["song"]["id"], c["stop"] - 0.3, solo + 1.5, c["song"]["voc"])

    def _lines(self, t0, t1, origin):
        return [{"a": round(ln["start"] - origin, 2), "b": round(ln["end"] - origin, 2), "text": ln["text"],
                 "w": [[w, round(ws - origin, 2), round(we - origin, 2)] for w, (ws, we) in zip(ln["words"], ln.get("wt") or [])]}
                for ln in self.cur["lines"] if ln["start"] >= t0 - 0.05 and ln["start"] < t1]   # solo frasi intere: si parte dalla prima

    def view(self, c, staff):
        v = self.base_view(c, staff)
        if self.phase not in ("pick", "sing", "solo", "vote", "reveal"):
            return v
        cur = self.cur
        v["song"] = {"id": cur["song"]["id"], "title": clean_title(cur["song"]["title"]), "artist": cur["song"]["artist"]}
        v["singer"] = self.pub(self.singer) if self.singer else None
        v["me_singer"] = bool(c.pid and c.pid == self.singer)
        if c.role == "host" or staff:
            if self.phase == "sing":
                v["lines"] = self._lines(cur["begin"], cur["stop"], cur["begin"])
            elif self.phase == "reveal":
                solo = int(self.o.get("solo") or 15)
                v["lines"] = self._lines(cur["stop"] - 0.3, cur["stop"] + solo + 1.5, cur["stop"] - 0.3)
            if getattr(self, "pending", None) and c.role == "host":
                v["next_clip"] = self.next_clip
        if self.phase == "vote":
            v["voted"] = len(self.votes)
            v["voters"] = len([p for p in self.pids() if p != self.singer])
            if c.pid:
                v["my_vote"] = self.votes.get(c.pid)
        if self.phase == "reveal":
            v.update(won=self.won, yes=self.yes, no=self.no)
        return v


class Testo(_SongGame):
    ID, TITLE, EMOJI = "testo", "Completa il testo", "📝"
    DESC = "La musica si ferma sul più bello: scrivi le parole che mancano."
    OPTIONS = [
        {"k": "rounds", "label": "Round", "type": "int", "min": 1, "max": 20, "def": 6},
        {"k": "parole", "label": "Cosa si nasconde", "type": "choice", "def": "fine", "choices": [["fine", "La fine della frase"], ["riga", "Tutta la frase (difficile)"]]},
        {"k": "voce", "label": "Prima dello stop", "type": "choice", "def": "si", "choices": [["si", "Si sente la voce"], ["no", "Solo la base"]]},
        {"k": "tempo", "label": "Secondi per scrivere", "type": "int", "min": 15, "max": 120, "def": 40},
        {"k": "coll", "label": "Brani da", "type": "collection", "def": ""},
    ]

    def start(self):
        err = super().start()
        if err:
            return err
        self.pool = self.songs(need_lyrics=True)
        if not self.pool:
            return "Servono brani pronti con il testo sincronizzato"
        random.shuffle(self.pool)
        self.clip = None
        return None

    def pick(self, rnd: int):
        """brano e riga del round "rnd" (scelti in anticipo: il pezzo si prepara mentre si gioca)"""
        cache = self.__dict__.setdefault("_picks", {})
        if rnd in cache:
            return cache[rnd]
        n = len(self.pool)
        order = self.pool[(rnd - 1) % n:] + self.pool[:(rnd - 1) % n]
        res = None
        for s in order:
            lines = self.lyrics(s["id"])
            cand = [i for i in range(2, len(lines)) if 4 <= len(lines[i]["words"]) <= 12]
            if cand:
                i = random.choice(cand)
                lead = lines[i - 2]["start"] - 0.4
                res = (s, lines, i, lead, lines[i]["start"] - lead + 0.1)
                break
        cache[rnd] = res
        return res

    def next_round(self):
        got = self.pick(self.round)
        if not got:
            self.finish()
            return
        s, lines, i, lead, dur = got
        self.cur, self.lines, self.i = s, lines, i
        words = lines[i]["words"]
        k = len(words) if self.o.get("parole") == "riga" else min(4, max(2, len(words) // 2))
        self.shown, self.hidden = words[:len(words) - k], words[len(words) - k:]
        self.play(s["id"], lead, dur, self.o.get("voce", "si") == "si" and s["voc"])
        self.lead = lead
        self.answers: dict[str, str] = {}
        self.phase = "listen"
        self.heard = False
        # finche' il PC non dice che il pezzo e' partito, si aspetta (al massimo 8 secondi in piu')
        self.timer(self.clip["dur"] + 8)
        nxt = self.pick(self.round + 1) if self.round < self.rounds else None
        self.next_clip = ({"song": nxt[0]["id"], "start": round(max(0.0, nxt[3]), 2), "dur": round(nxt[4], 2),
                           "voice": self.o.get("voce", "si") == "si" and nxt[0]["voc"], "seq": -1} if nxt else None)

    def clip_started(self, seq):
        if self.phase == "listen" and self.clip and seq == self.clip["seq"] and not self.heard:
            self.heard = True
            self.timer(self.clip["dur"] + 0.3)

    def act(self, c, pid, m):
        if self.phase not in ("listen", "write"):
            return None
        self.answers[pid] = str(m.get("text", ""))[:160]
        self.dirty()
        return {"t": "ok"}

    def tick(self, now):
        if self.phase == "listen" and self.expired(now):
            self.phase = "write"
            self.timer(int(self.o.get("tempo") or 40))
            self.dirty()
        elif self.phase == "write" and (self.expired(now) or (self.answers and all(p in self.answers for p in self.pids()))):
            self.reveal()
            self.dirty()

    def score(self, text: str) -> float:
        want = [norm(w) for w in self.hidden if norm(w)]
        got = norm(text).split()
        used = [False] * len(got)
        hit = 0
        for w in want:
            for j, g in enumerate(got):
                if not used[j] and word_ok(g, w):
                    used[j] = True
                    hit += 1
                    break
        return hit / max(1, len(want))

    def reveal(self):
        super().reveal()
        self.results = []
        for pid, txt in self.answers.items():
            f = self.score(txt)
            pts = int(round(1000 * f))
            self.add(pid, pts)
            self.results.append(dict(self.pub(pid), text=txt, pct=int(round(f * 100)), points=pts))
        self.results.sort(key=lambda r: -r["pct"])
        if any(r["pct"] == 100 for r in self.results):
            self.sound("ding")
        ln = self.lines[self.i]
        self.play(self.cur["id"], ln["start"] - 0.2, ln["end"] - ln["start"] + 1.5, self.cur["voc"])

    def view(self, c, staff):
        v = self.base_view(c, staff)
        if self.phase in ("listen", "write", "reveal"):
            ctx = [self.lines[self.i - 2]["text"], self.lines[self.i - 1]["text"]]
            # tempi delle righe dall'inizio del pezzo: lo schermo le accende quando si sentono
            v["ctx_t"] = [round(self.lines[self.i - 2]["start"] - self.lead, 2), round(self.lines[self.i - 1]["start"] - self.lead, 2),
                          round(self.lines[self.i]["start"] - self.lead, 2)]
            if c.role == "host" and getattr(self, "next_clip", None) and self.phase != "listen":
                v["next_clip"] = self.next_clip
            v.update({"song": {"title": clean_title(self.cur["title"]), "artist": self.cur["artist"]}, "context": ctx,
                      "shown": " ".join(self.shown), "blanks": [len(w) for w in self.hidden],
                      "answered": len(self.answers), "players": len(self.pids())})
            if c.pid:
                v["my_text"] = self.answers.get(c.pid)
        if self.phase == "reveal" or (staff and self.phase in ("listen", "write")):
            v["hidden"] = " ".join(self.hidden)
        if self.phase == "reveal":
            v["results"] = self.results[:12]
            mine = next((r for r in self.results if r["id"] == c.pid), None)
            if mine:
                v["my_pct"] = mine["pct"]
        return v


# ====================================================================== Disegna e indovina
class Disegna(Game):
    ID, TITLE, EMOJI = "disegna", "Disegna e indovina", "🎨"
    DESC = "Uno disegna sulla lavagna (un tablet da passare di mano), gli altri indovinano dal telefono."
    MIN_PLAYERS = 2
    OPTIONS = [
        {"k": "rounds", "label": "Disegni", "type": "int", "min": 1, "max": 40, "def": 6},
        {"k": "tempo", "label": "Secondi per disegnare", "type": "int", "min": 30, "max": 240, "def": 80},
        {"k": "livello", "label": "Parole", "type": "choice", "def": "misto", "choices": [["facile", "Facili"], ["medio", "Medie"], ["difficile", "Difficili"], ["misto", "Un po' di tutto"]]},
        {"k": "dispositivo", "label": "Si disegna su", "type": "choice", "def": "lavagna", "choices": [["lavagna", "Una lavagna da passare (tablet)"], ["telefono", "Il telefono di chi disegna"]]},
        SOURCE_OPT,
        {"k": "custom", "label": "Le tue parole (una per riga)", "type": "text", "def": ""},
    ]
    MAX_POINTS = 60000

    def start(self):
        err = super().start()
        if err:
            return err
        lv = self.o.get("livello", "misto")
        builtin = D.words(D.DISEGNA[lv]) if lv in D.DISEGNA else [w for v in D.DISEGNA.values() for w in D.words(v)]
        self.words = pool(builtin, lines_of(self.o.get("custom")), self.o.get("fonte", "miste"))
        if len(self.words) < 3:
            return "Servono almeno 3 parole"
        random.shuffle(self.words)
        self.order = self.pids()
        random.shuffle(self.order)
        self.strokes: list[dict] = []
        self.npoints = 0
        self.drawer = None
        return None

    def next_round(self):
        alive = [p for p in self.order if p in self.p.players and self.p.players[p].status == "approved"]
        self.order = alive + [p for p in self.pids() if p not in alive]
        self.drawer = self.order[(self.round - 1) % len(self.order)]
        self.choices = [self.words.pop() if self.words else "gatto" for _ in range(3)]
        self.word = None
        self.guessed: dict[str, int] = {}
        self.feed: list[dict] = []
        self.hints: list[int] = []
        self.strokes, self.npoints = [], 0
        self.phase = "pass"
        self.deadline = 0
        self.p._broadcast_host({"t": "draw", "r": self.round, "op": {"o": "x"}})

    AUTO_IDLE = {"pass": (25, "auto_ready")}

    def auto_ready(self):
        """nessuno ha premuto "pronto": si passa comunque alla scelta della parola"""
        if self.phase == "pass":
            self.phase = "choose"
            self.timer(20)

    def is_drawer(self, c) -> bool:
        if self.o.get("dispositivo", "lavagna") == "lavagna":
            return c.role == "lavagna" or (c.pid == self.drawer and not self.p.has_lavagna())
        return c.pid == self.drawer

    def act(self, c, pid, m):
        a = m.get("what")
        if self.is_drawer(c):
            if a == "ready" and self.phase == "pass":
                self.phase = "choose"
                self.timer(20)
            elif a == "choose" and self.phase == "choose":
                try:
                    self.begin(self.choices[int(m.get("i"))])
                except (TypeError, ValueError, IndexError):
                    return None
            self.dirty()
            return {"t": "ok"}
        if a != "guess" or self.phase != "draw" or not pid or pid == self.drawer or pid in self.guessed:
            return None
        txt = str(m.get("text", ""))[:60].strip()
        if not txt:
            return None
        if same_answer(txt, self.word):
            left = self.left() or 0
            pts = 50 + int(450 * left / max(1, self.total)) + (50 if not self.guessed else 0)
            self.guessed[pid] = pts
            self.add(pid, pts)
            self.add(self.drawer, 80)
            self.feed.append({"nick": self.nick(pid), "color": self.color(pid), "ok": True})
            self.sound("ding")
            self.dirty()
            return {"t": "toast", "msg": f"Esatto! +{pts} 🎉"}
        self.feed.append({"nick": self.nick(pid), "color": self.color(pid), "text": txt})
        self.feed = self.feed[-8:]
        self.dirty()
        if close_answer(txt, self.word):
            return {"t": "toast", "msg": "Quasi! Ci sei vicino 🔥"}
        return {"t": "ok"}

    def begin(self, word):
        self.word = word
        self.phase = "draw"
        self.timer(int(self.o.get("tempo") or 80))

    def draw(self, c, op: dict):
        """tratti dalla lavagna: si inoltrano subito allo schermo"""
        if self.phase != "draw" or not self.is_drawer(c):
            return None
        o = op.get("o")
        if o in ("s", "p"):
            pts = [round(float(x), 4) for x in (op.get("p") or [])[:400]]
            if len(pts) % 2 or self.npoints + len(pts) > self.MAX_POINTS:
                return None
            self.npoints += len(pts)
            clean = {"o": o, "id": int(op.get("id", 0)), "p": pts}
            if o == "s":
                clean["c"] = str(op.get("c", "#111"))[:9] if re.fullmatch(r"#[0-9a-fA-F]{3,8}", str(op.get("c", ""))) else "#111111"
                clean["w"] = max(1, min(60, int(op.get("w", 6))))
        elif o in ("u", "x"):
            clean = {"o": o}
        else:
            return None
        self.strokes.append(clean)
        self.p._broadcast_host({"t": "draw", "r": self.round, "op": clean})
        return None

    def tick(self, now):
        if self.phase == "choose" and self.expired(now):
            self.begin(self.choices[0])
            self.dirty()
        elif self.phase == "draw":
            frac = 1 - (self.left() or 0) / max(1, self.total)
            letters = [i for i, ch in enumerate(self.word) if ch.isalpha()]
            want = (1 if frac >= 0.5 else 0) + (1 if frac >= 0.75 and len(letters) >= 5 else 0)
            while len(self.hints) < want and len(self.hints) < len(letters) - 1:
                self.hints.append(random.choice([i for i in letters if i not in self.hints]))
                self.dirty()
            others = [p for p in self.pids() if p != self.drawer]
            if self.expired(now) or (others and all(p in self.guessed for p in others)):
                self.reveal()
                self.dirty()

    def reveal(self):
        if self.phase == "pass" or self.phase == "choose":
            self.word = self.word or self.choices[0]
        super().reveal()
        self.sound("ding" if self.guessed else "trombetta")

    def masked(self) -> str:
        return "".join(ch if (not ch.isalpha() or i in self.hints) else "_" for i, ch in enumerate(self.word or ""))

    def extra_control(self, a, m):
        if a == "pass" and self.phase in ("pass", "choose"):      # tocca a un altro
            if self.drawer in self.order:
                self.order.remove(self.drawer)
                self.order.append(self.drawer)
            self.next_round()
        return None

    def controls(self):
        if self.phase in ("pass", "choose"):
            return [{"a": "pass", "label": "⏭ Disegna un altro"}, {"a": "end", "label": "Termina"}]
        return super().controls()

    def view(self, c, staff):
        v = self.base_view(c, staff)
        if self.phase in ("pass", "choose", "draw", "reveal"):
            v.update({"drawer": self.pub(self.drawer), "device": self.o.get("dispositivo", "lavagna"),
                      "feed": self.feed[-8:], "guessed": [self.pub(p) for p in self.guessed], "ops_n": len(self.strokes)})
            if self.word:
                v["mask"] = self.masked() if self.phase == "draw" else self.word
            drawer_side = self.is_drawer(c)
            v["i_draw"] = drawer_side
            if drawer_side and self.phase == "choose":
                v["choices"] = self.choices
            if (drawer_side or staff) and self.word:
                v["word"] = self.word
            if c.pid:
                v["my_ok"] = c.pid in self.guessed
        if self.phase == "reveal":
            v["word"] = self.word
        return v


# ====================================================================== L'impostore
class Impostore(Game):
    ID, TITLE, EMOJI = "impostore", "L'impostore", "🕵️"
    DESC = "Tutti hanno la stessa parola tranne l'impostore. Indizi, sospetti e votazione!"
    MIN_PLAYERS = 3
    OPTIONS = [
        {"k": "rounds", "label": "Partite", "type": "int", "min": 1, "max": 15, "def": 3},
        {"k": "impostori", "label": "Impostori", "type": "int", "min": 1, "max": 3, "def": 1},
        {"k": "variante", "label": "Variante", "type": "choice", "def": "classico", "choices": [["classico", "L'impostore sa solo la categoria"], ["infiltrato", "L'impostore ha una parola simile (non sa di esserlo!)"]]},
        {"k": "categoria", "label": "Categoria", "type": "choice", "def": "tutte", "choices": [["tutte", "Tutte"]] + [[k, k] for k in D.IMPOSTORE]},
        {"k": "discussione", "label": "Minuti di discussione (0 = senza tempo)", "type": "int", "min": 0, "max": 10, "def": 2},
        {"k": "voto", "label": "Secondi per votare", "type": "int", "min": 15, "max": 120, "def": 45},
        SOURCE_OPT,
        {"k": "custom", "label": "Le tue parole (una per riga; per l'infiltrato: parola;simile)", "type": "text", "def": ""},
    ]

    def start(self):
        err = super().start()
        if err:
            return err
        cat = self.o.get("categoria", "tutte")
        cats = D.IMPOSTORE if cat == "tutte" else {cat: D.IMPOSTORE.get(cat, "")}
        custom = []
        for ln in lines_of(self.o.get("custom")):
            a, _, b = ln.partition(";")
            custom.append(("Parole vostre", a.strip(), b.strip() or None))
        built = [(k, w, None) for k, v in cats.items() for w in D.words(v)]
        if self.o.get("variante") == "infiltrato":
            built = [("", a, b) for a, b in D.INFILTRATO]
            custom = [x for x in custom if x[2]]
        self.deck = pool(built, custom, self.o.get("fonte", "miste"))
        if not self.deck:
            return "Nessuna parola disponibile (per l'infiltrato servono coppie parola;simile)"
        random.shuffle(self.deck)
        return None

    def next_round(self):
        cat, word, alt = self.deck[(self.round - 1) % len(self.deck)]
        players = self.pids()
        n = max(1, min(int(self.o.get("impostori") or 1), (len(players) - 1) // 2))
        # impostore nuovo a ogni partita: mai lo stesso di quella prima, e prima chi non l'ha ancora fatto
        prev = set(getattr(self, "imps", []) or [])
        done = getattr(self, "imp_count", {})
        cand = [p for p in players if p not in prev] or list(players)
        random.shuffle(cand)
        cand.sort(key=lambda p: done.get(p, 0))
        low = done.get(cand[0], 0) if cand else 0
        first = [p for p in cand if done.get(p, 0) == low]
        rest = [p for p in cand if done.get(p, 0) != low]
        pick = (random.sample(first, min(n, len(first))) + rest)[:n]
        if len(pick) < n:
            pick += random.sample([p for p in players if p not in pick], n - len(pick))
        self.imps = pick
        self.imp_count = {**done, **{p: done.get(p, 0) + 1 for p in pick}}
        self.word, self.alt, self.cat = word, alt, cat
        self.inf = self.o.get("variante") == "infiltrato"
        self.cards = {}
        for p in players:
            if p in self.imps:
                self.cards[p] = {"word": alt, "impostor": False, "cat": ""} if self.inf else {"word": None, "impostor": True, "cat": cat}
            else:
                self.cards[p] = {"word": word, "impostor": False, "cat": cat if not self.inf else ""}
        self.seen: set[str] = set()
        self.speak = list(players)
        random.shuffle(self.speak)
        self.votes: dict[str, str] = {}
        self.guess = None
        self.phase = "cards"
        self.deadline = 0

    def act(self, c, pid, m):
        a = m.get("what")
        if not pid or pid not in getattr(self, "cards", {}):
            return None
        if a == "seen" and self.phase == "cards":
            self.seen.add(pid)
            if all(p in self.seen for p in self.cards):
                self.to_discuss()
        elif a == "vote" and self.phase == "vote":
            t = str(m.get("target", ""))
            if t in self.cards and t != pid:
                self.votes[pid] = t
        elif a == "guess" and self.phase == "lastchance" and pid in self.imps and not self.guess:
            self.guess = str(m.get("text", ""))[:60]
            self.lastchance_end()
        else:
            return None
        self.dirty()
        return {"t": "ok"}

    AUTO_IDLE = {"cards": (25, "to_discuss"), "discuss": (120, "to_vote")}

    def to_discuss(self):
        self.phase = "discuss"
        mins = float(self.o.get("discussione") or 0)
        self.timer(mins * 60 if mins else 0)

    def to_vote(self):
        self.phase = "vote"
        self.timer(int(self.o.get("voto") or 45))
        self.sound("tamburi")

    def tick(self, now):
        if self.phase == "discuss" and self.expired(now):
            self.to_vote()
            self.dirty()
        elif self.phase == "vote" and (self.expired(now) or all(p in self.votes for p in self.cards if p in self.p.players)):
            self.result()
            self.dirty()
        elif self.phase == "lastchance" and self.expired(now):
            self.lastchance_end()
            self.dirty()

    def result(self):
        self.deadline = 0
        cnt: dict[str, int] = {}
        for t in self.votes.values():
            cnt[t] = cnt.get(t, 0) + 1
        top = max(cnt.values()) if cnt else 0
        leaders = [p for p, n in cnt.items() if n == top]
        self.accused = leaders[0] if len(leaders) == 1 else None
        self.caught = self.accused in self.imps
        self.counts = cnt
        if self.caught and not self.inf:
            self.phase = "lastchance"
            self.timer(30)
            self.sound("suspense")
        else:
            self.score_round()

    def lastchance_end(self):
        self.score_round()

    def score_round(self):
        self.deadline = 0
        self.guess_ok = bool(self.guess) and same_answer(self.guess, self.word)
        for p, t in self.votes.items():
            if t in self.imps and p not in self.imps:
                self.add(p, 100)
        for i in self.imps:
            if not self.caught:
                self.add(i, 300)
            if self.guess_ok:
                self.add(i, 200)
        for p in self.cards:
            self.add(p, 0)
        self.phase = "reveal"
        self.sound("vittoria" if self.caught and not self.guess_ok else "risata")

    def advance(self):
        if self.phase == "cards":
            self.to_discuss()
        elif self.phase == "discuss":
            self.to_vote()
        elif self.phase == "vote":
            self.result()
        elif self.phase == "lastchance":
            self.lastchance_end()
        else:
            super().advance()

    def reveal(self):          # "Svela subito"
        if self.phase in ("cards", "discuss"):
            self.to_vote()
        elif self.phase == "vote":
            self.result()
        elif self.phase == "lastchance":
            self.lastchance_end()

    def controls(self):
        labels = {"cards": "▶ Tutti hanno visto: si parte", "discuss": "🗳️ Si vota!", "vote": "⏭ Chiudi il voto", "lastchance": "⏭ Chiudi"}
        if self.phase in labels:
            return [{"a": "next", "label": labels[self.phase], "main": True}, {"a": "end", "label": "Termina"}]
        return super().controls()

    def view(self, c, staff):
        v = self.base_view(c, staff)
        if self.phase in ("cards", "discuss", "vote", "lastchance", "reveal"):
            v.update({"players": [self.pub(p) for p in self.cards], "seen": len(self.seen), "speak": [self.pub(p) for p in self.speak],
                      "voted": len(self.votes), "variant": "infiltrato" if self.inf else "classico", "n_imps": len(self.imps)})
            if c.pid in self.cards:
                v["card"] = self.cards[c.pid]
                v["my_vote"] = self.votes.get(c.pid)
                v["i_seen"] = c.pid in self.seen
                v["i_imp"] = c.pid in self.imps and not self.inf
            if staff:
                v["staff_word"] = self.word
                v["staff_imps"] = [self.nick(i) for i in self.imps]
        if self.phase in ("lastchance", "reveal"):
            v["accused"] = self.pub(self.accused) if self.accused else None
            v["counts"] = sorted([dict(self.pub(p), n=n) for p, n in self.counts.items()], key=lambda r: -r["n"])
        if self.phase == "reveal":
            v.update({"imps": [self.pub(i) for i in self.imps], "word": self.word, "alt": self.alt, "caught": self.caught,
                      "guess": self.guess, "guess_ok": getattr(self, "guess_ok", False)})
        return v


# ====================================================================== Chi di noi?
class ChiDiNoi(Game):
    ID, TITLE, EMOJI = "chidinoi", "Chi di noi?", "👉"
    DESC = "«Chi di noi… si addormenterebbe al cinema?» Tutti votano, lo schermo svela il verdetto."
    MIN_PLAYERS = 3
    OPTIONS = [
        {"k": "rounds", "label": "Domande", "type": "int", "min": 1, "max": 40, "def": 8},
        {"k": "tempo", "label": "Secondi per votare", "type": "int", "min": 10, "max": 90, "def": 25},
        {"k": "anonimo", "label": "Voto segreto (non si vede chi ha votato chi)", "type": "bool", "def": False},
        {"k": "fonte", "label": "Frasi", "type": "choice", "def": "miste", "choices": [["miste", "Pronte + vostre + degli ospiti"], ["pronte", "Solo pronte"], ["tue", "Solo vostre e degli ospiti"]]},
        {"k": "custom", "label": "Le tue frasi (una per riga, es. «canterebbe sotto la doccia»)", "type": "text", "def": ""},
    ]

    def start(self):
        err = super().start()
        if err:
            return err
        guests = [s["text"] for s in self.p.chi_subs if s["status"] == "approved"]
        mine = lines_of(self.o.get("custom")) + guests
        built = list(D.CHI_DI_NOI)
        random.shuffle(built)
        random.shuffle(mine)
        self.deck = pool(built, mine, self.o.get("fonte", "miste"))
        if not self.deck:
            return "Nessuna frase disponibile"
        return None

    def next_round(self):
        f = self.deck[(self.round - 1) % len(self.deck)]
        f = re.sub(r"^\s*chi di noi\s*", "", f, flags=re.I).rstrip(" ?")
        self.q = f
        for s in self.p.chi_subs:
            if s["text"] == f and s["status"] == "approved":
                s["status"] = "used"
                self.author = s.get("nick")
                break
        else:
            self.author = None
        self.votes: dict[str, str] = {}
        self.phase = "vote"
        self.timer(int(self.o.get("tempo") or 25))

    def act(self, c, pid, m):
        if self.phase != "vote" or not pid:
            return None
        t = str(m.get("target", ""))
        if t not in self.p.players:
            return None
        self.votes[pid] = t
        self.dirty()
        return {"t": "ok"}

    def tick(self, now):
        if self.phase == "vote" and (self.expired(now) or (self.votes and all(p in self.votes for p in self.pids()))):
            self.reveal()
            self.dirty()

    def reveal(self):
        super().reveal()
        cnt: dict[str, list] = {}
        for v, t in self.votes.items():
            cnt.setdefault(t, []).append(v)
        self.res = sorted(cnt.items(), key=lambda kv: -len(kv[1]))
        top = len(self.res[0][1]) if self.res else 0
        self.winners = [t for t, vs in self.res if len(vs) == top]
        for v, t in self.votes.items():
            self.add(v, 100 if t in self.winners else 0)
        self.sound("tamburi" if self.res else "grilli")

    def view(self, c, staff):
        v = self.base_view(c, staff)
        if self.phase in ("vote", "reveal"):
            v.update({"q": self.q, "author": self.author, "voted": len(self.votes), "total_players": len(self.pids()),
                      "players": [self.pub(p) for p in self.pids()]})
            if c.pid:
                v["my_vote"] = self.votes.get(c.pid)
        if self.phase == "reveal":
            anon = bool(self.o.get("anonimo"))
            v["result"] = [dict(self.pub(t), n=len(vs), by=[] if anon else [self.nick(x) for x in vs]) for t, vs in self.res]
            v["winners"] = [self.pub(w) for w in self.winners]
        return v


# ====================================================================== Il sondaggio
class Sondaggio(Game):
    ID, TITLE, EMOJI = "sondaggio", "Il sondaggio", "📊"
    DESC = "«Una cosa che si porta in spiaggia»: vince chi pensa come la maggioranza!"
    MIN_PLAYERS = 2
    OPTIONS = [
        {"k": "rounds", "label": "Domande", "type": "int", "min": 1, "max": 30, "def": 6},
        {"k": "tempo", "label": "Secondi per rispondere", "type": "int", "min": 10, "max": 90, "def": 30},
        SOURCE_OPT,
        {"k": "custom", "label": "Le tue domande (una per riga)", "type": "text", "def": ""},
    ]

    def start(self):
        err = super().start()
        if err:
            return err
        built = list(D.SONDAGGIO)
        random.shuffle(built)
        self.deck = pool(built, lines_of(self.o.get("custom")), self.o.get("fonte", "miste"))
        return None if self.deck else "Nessuna domanda disponibile"

    def next_round(self):
        self.q = self.deck[(self.round - 1) % len(self.deck)]
        self.answers: dict[str, str] = {}
        self.clusters: list[dict] = []
        self.shown = 0
        self.phase = "answer"
        self.timer(int(self.o.get("tempo") or 30))

    def act(self, c, pid, m):
        if self.phase != "answer" or not pid:
            return None
        txt = re.sub(r"\s+", " ", str(m.get("text", ""))).strip()[:40]
        if not txt:
            return None
        self.answers[pid] = txt
        self.dirty()
        return {"t": "ok"}

    def tick(self, now):
        if self.phase == "answer" and (self.expired(now) or (self.answers and all(p in self.answers for p in self.pids()))):
            self.reveal()
            self.dirty()

    @staticmethod
    def key(s: str) -> str:
        w = [x for x in norm(s).split() if x not in ARTICLES]
        w = [x[:-1] if len(x) > 4 and x[-1] in "aeio" else x for x in w]       # singolare/plurale
        return " ".join(w)

    def cluster(self):
        cl: list[dict] = []
        for pid, txt in self.answers.items():
            k = self.key(txt)
            if not k:
                continue
            best = None
            for g in cl:
                if k == g["k"] or word_ok(k.replace(" ", ""), g["k"].replace(" ", "")) \
                        or difflib.SequenceMatcher(None, k, g["k"]).ratio() >= 0.85:
                    best = g
                    break
            if best:
                best["pids"].append(pid)
                best["forms"].append(txt)
            else:
                cl.append({"k": k, "pids": [pid], "forms": [txt]})
        for g in cl:
            g["text"] = max(set(g["forms"]), key=g["forms"].count)
        cl.sort(key=lambda g: -len(g["pids"]))
        self.clusters = cl

    def reveal(self):
        super().reveal()
        self.cluster()
        self.shown = 0
        self.scored = False

    def score(self):
        if self.scored:
            return
        self.scored = True
        for g in self.clusters:
            n = len(g["pids"])
            for p in g["pids"]:
                self.add(p, n * 50 if n >= 2 else 0)

    def top(self):
        return [g for g in self.clusters if len(g["pids"]) >= 2][:8]

    def show_next(self) -> bool:
        """svela la prossima risposta (dalla meno data alla piu' data); False se erano gia' tutte fuori"""
        if self.phase == "reveal" and self.shown < len(self.top()):
            self.shown += 1
            self.sound("ding" if self.shown == len(self.top()) else "boing")
            return True
        return False

    def advance(self):
        if self.show_next():
            return
        if self.phase == "reveal":
            self.score()
        super().advance()

    def next_or_board(self):
        # in automatico (o con «Avanti») prima si svelano tutte le risposte, poi si va avanti
        if self.show_next():
            return
        self.score()
        super().next_or_board()

    SLOT_SECS = 2.5          # in automatico: una risposta ogni 2,5 secondi

    def auto_tick(self, now):
        if self.auto and not self.paused and self.phase == "reveal":
            key = (self.phase, self.round, self.shown)
            if key != self._auto_key:
                self._auto_key, self._auto_since = key, now
            el = now - self._auto_since
            top = len(self.top())
            if self.shown < top and el >= (3.5 if self.shown == 0 else self.SLOT_SECS):
                self.show_next()
                self.dirty()
            elif self.shown >= top and el >= self.REVEAL_SECS + (3 if (self.clusters and top == 0) else 0):
                self.score()
                Game.next_or_board(self)
                self.dirty()
            return
        super().auto_tick(now)

    def extra_control(self, a, m):
        if a == "merge" and self.phase == "reveal" and not self.scored:
            try:
                i, j = int(m.get("i")), int(m.get("j"))
            except (TypeError, ValueError):
                return None
            if i != j and 0 <= i < len(self.clusters) and 0 <= j < len(self.clusters):
                a_, b_ = self.clusters[i], self.clusters[j]
                b_["pids"] += a_["pids"]
                b_["forms"] += a_["forms"]
                self.clusters.pop(i)
                self.clusters.sort(key=lambda g: -len(g["pids"]))
        return None

    def controls(self):
        if self.phase == "reveal":
            n = len(self.top())
            if self.shown < n:
                return [{"a": "next", "label": f"🔍 Svela ({self.shown + 1} di {n})", "main": True}, {"a": "end", "label": "Termina"}]
        return super().controls()

    def view(self, c, staff):
        v = self.base_view(c, staff)
        if self.phase in ("answer", "reveal"):
            v.update({"q": self.q, "answered": len(self.answers), "players": len(self.pids())})
            if c.pid:
                v["my_text"] = self.answers.get(c.pid)
        if self.phase == "reveal":
            top = self.top()
            # dal basso verso l'alto, come in TV: l'ultima svelata e' la piu' data
            show_from = len(top) - self.shown
            v["slots"] = [({"text": g["text"], "n": len(g["pids"]), "who": [self.nick(p) for p in g["pids"]][:6]} if i >= show_from else {"n": None})
                          for i, g in enumerate(top)]
            v["all_shown"] = self.shown >= len(top)
            if v["all_shown"]:
                v["unique"] = [{"text": g["text"], "nick": self.nick(g["pids"][0])} for g in self.clusters if len(g["pids"]) == 1][:12]
            mine = next((g for g in self.clusters if c.pid in g["pids"]), None)
            if mine and v["all_shown"]:
                v["my_group"] = len(mine["pids"])
            if staff and not self.scored:
                v["clusters"] = [{"i": i, "text": g["text"], "n": len(g["pids"])} for i, g in enumerate(self.clusters)]
        return v


# ====================================================================== Più o meno
class PiuOMeno(Game):
    ID, TITLE, EMOJI = "piuomeno", "Più o meno", "⬆️"
    DESC = "Un numero sullo schermo: la risposta giusta è di più o di meno?"
    OPTIONS = [
        {"k": "rounds", "label": "Domande", "type": "int", "min": 1, "max": 40, "def": 10},
        {"k": "tempo", "label": "Secondi per rispondere", "type": "int", "min": 5, "max": 60, "def": 15},
        {"k": "modo", "label": "Regole", "type": "choice", "def": "punti", "choices": [["punti", "A punti"], ["eliminazione", "Eliminazione: chi sbaglia è fuori"]]},
        SOURCE_OPT,
        {"k": "custom", "label": "Le tue domande (una per riga: domanda;numero;unità)", "type": "text", "def": ""},
    ]

    def start(self):
        err = super().start()
        if err:
            return err
        custom = []
        for ln in lines_of(self.o.get("custom")):
            parts = [x.strip() for x in ln.split(";")]
            try:
                val = float(parts[1].replace(".", "").replace(",", ".")) if len(parts) > 1 else None
            except ValueError:
                val = None
            if val is None:
                continue
            custom.append((parts[0], int(val) if val == int(val) else val, parts[2] if len(parts) > 2 else "",
                           "anno" if 1000 <= val <= 2100 and not (len(parts) > 2 and parts[2]) else ""))
        built = list(D.PIU_O_MENO)
        random.shuffle(built)
        random.shuffle(custom)
        self.deck = pool(built, custom, self.o.get("fonte", "miste"))
        if not self.deck:
            return "Nessuna domanda disponibile"
        self.out: set[str] = set()
        return None

    @staticmethod
    def reference(val, kind):
        if kind in ("anno", "somma"):
            d = random.choice([-1, 1]) * random.randint(8, 120 if abs(val) > 500 else 60)
            return val + d
        f = random.choice([random.uniform(0.45, 0.8), random.uniform(1.25, 1.9)])
        r = val * f
        if abs(val) <= 12:
            r = val + random.choice([-1, 1]) * random.randint(1, max(1, abs(val) // 2 + 1))
            if r == val:
                r += 1
            return int(r)
        mag = 10 ** max(0, len(str(int(abs(r)))) - 2)
        r = round(r / mag) * mag
        return int(r) if r != val else int(r + mag)

    def next_round(self):
        q, val, unit, kind = self.deck[(self.round - 1) % len(self.deck)]
        self.q, self.val, self.unit = q, val, unit
        self.ref = self.reference(val, kind)
        self.answers: dict[str, tuple] = {}
        self.t0 = time.time()
        self.phase = "question"
        self.timer(int(self.o.get("tempo") or 15))

    def alive(self):
        return [p for p in self.pids() if p not in self.out]

    def act(self, c, pid, m):
        if self.phase != "question" or not pid or pid in self.out or pid in self.answers:
            return None
        ch = m.get("choice")
        if ch not in ("piu", "meno"):
            return None
        self.answers[pid] = (ch, time.time() - self.t0)
        self.dirty()
        return {"t": "ok"}

    def tick(self, now):
        if self.phase == "question" and (self.expired(now) or (self.answers and all(p in self.answers for p in self.alive()))):
            self.reveal()
            self.dirty()

    def reveal(self):
        super().reveal()
        good = "piu" if self.val > self.ref else "meno"
        self.good = good
        elim = self.o.get("modo") == "eliminazione"
        alive = self.alive()
        wrong = [p for p in alive if self.answers.get(p, (None,))[0] != good]
        self.saved = elim and len(wrong) == len(alive)        # tutti sbagliano: nessuno esce
        for p in alive:
            a = self.answers.get(p)
            if a and a[0] == good:
                self.add(p, 100 + int(50 * max(0.0, 1 - a[1] / max(1, self.total))))
            else:
                self.add(p, 0)
        self.newly_out = [] if (not elim or self.saved) else wrong
        self.out.update(self.newly_out)
        self.sound("trombetta" if self.newly_out else "ding")
        if elim and len(self.alive()) <= 1:
            self.rounds = self.round

    def view(self, c, staff):
        v = self.base_view(c, staff)
        if self.phase in ("question", "reveal"):
            v.update({"q": self.q, "ref": self.ref, "unit": self.unit, "answered": len(self.answers), "alive": len(self.alive()),
                      "elim": self.o.get("modo") == "eliminazione"})
            if c.pid:
                v["my_choice"] = self.answers.get(c.pid, (None,))[0]
                v["i_out"] = c.pid in self.out and c.pid not in getattr(self, "newly_out", [])
            if staff and self.phase == "question":
                v["staff_val"] = self.val
        if self.phase == "reveal":
            v.update({"val": self.val, "good": self.good, "out": [self.pub(p) for p in self.newly_out], "saved": self.saved,
                      "n_ok": sum(1 for a in self.answers.values() if a[0] == self.good)})
        if self.phase == "end" and self.o.get("modo") == "eliminazione":
            v["survivors"] = [self.pub(p) for p in self.alive()]
        return v


# ====================================================================== Tombola
SMORFIA = [
    "", "L'Italia", "'A piccerella · la bambina", "'A jatta · la gatta", "'O puorco · il maiale", "'A mano · la mano",
    "'A terra · la terra", "'O vasetto · il vaso", "'A Maronna · la Madonna", "'A figliata · i figli", "'E fasule · i fagioli",
    "'E suricille · i topolini", "'E surdate · i soldati", "Sant'Antonio", "'O mbriaco · l'ubriaco", "'O guaglione · il ragazzo",
    "'A fortuna · la fortuna!", "'A disgrazia · la disgrazia", "'O sanghe · il sangue", "'A resata · la risata", "'A festa · la festa",
    "'A signora · la signora", "'O pazzo · il matto", "'O scemo · lo scemo", "'E gguardie · le guardie", "Natale! 🎄",
    "Nanninella · la piccola Anna", "'O cantero · il vasino", "'E nonne · le nonne", "'O pate d'e criature · il papà",
    "'E palle d'o tenente · le palle del tenente", "'O padrone 'e casa · il padrone di casa", "'O capitone · il capitone",
    "'Ll'anne 'e Cristo · gli anni di Cristo", "'A capa · la testa", "L'aucielluzzo · l'uccellino", "'E castagnelle · le nacchere",
    "'O monaco · il frate", "'E mazzate · le botte", "'A funa · la corda", "'A noia · la noia", "'O curtiello · il coltello",
    "'O ccafè · il caffè", "'A femmena 'ncopp'o balcone · la donna al balcone", "'E cancelle · la prigione",
    "'O vino bbuono · il vino buono", "'E denare · i soldi", "'O muorto · il morto", "'O muorto che parla · il morto che parla",
    "'O piezzo 'e carne · la bistecca", "'O ppane · il pane", "'O ciardino · il giardino", "'A mamma · la mamma",
    "'O viecchio · il vecchio", "'O cappiello · il cappello", "'A museca · la musica", "'A caruta · la caduta",
    "'O scartellato · il gobbo", "'O paccotto · il regalo 🎁", "'E pile · i peli", "Se lamenta · si lamenta",
    "'O cacciatore · il cacciatore", "'O pistolero · il pistolero", "'A sposa · la sposa", "'A sciammeria · la giacca",
    "'O chianto · il pianto", "'E ddoie zetelle · le due zitelle", "'O totaro int'a chitarra · il totano nella chitarra",
    "'A zuppa cotta · la zuppa", "Sotto e 'ncoppa · sottosopra", "'O palazzo · il palazzo", "L'ommo 'e niente · l'uomo da niente",
    "'A maraviglia · la meraviglia", "'O spitale · l'ospedale", "'A rotta · la grotta", "Pullecenella · Pulcinella",
    "'A funtana · la fontana", "'E diavulille · i diavoletti", "'A bella figliola · la bella ragazza", "'O mariuolo · il ladro",
    "'A vocca · la bocca", "'E sciure · i fiori", "'A tavula 'mbandita · la tavola imbandita", "'O maletiempo · il maltempo",
    "'A chiesa · la chiesa", "Ll'aneme 'o priatorio · le anime del purgatorio", "'A puteca · il negozio",
    "'E perucchie · i pidocchi", "'E casecavalle · i caciocavalli", "'A vecchia · la vecchia", "'A paura · la paura",
]
PRIZES = [("ambo", 2, 50), ("terno", 3, 100), ("quaterna", 4, 150), ("cinquina", 5, 250), ("tombola", 15, 500)]


def tombola_card(rng=random) -> list[list[int]]:
    """cartella vera: 3 righe x 9 colonne, 5 numeri per riga, ogni colonna con almeno un numero (0 = vuoto)"""
    while True:
        rows = [sorted(rng.sample(range(9), 5)) for _ in range(3)]
        if all(any(c in r for r in rows) for c in range(9)):
            break
    grid = [[0] * 9 for _ in range(3)]
    for c in range(9):
        lo, hi = (1, 9) if c == 0 else ((80, 90) if c == 8 else (c * 10, c * 10 + 9))
        who = [r for r in range(3) if c in rows[r]]
        nums = sorted(rng.sample(range(lo, hi + 1), len(who)))
        for r, n in zip(who, nums):
            grid[r][c] = n
    return grid


class Tombola(Game):
    ID, TITLE, EMOJI = "tombola", "Tombola", "🎱"
    DESC = "La regia estrae i numeri, lo schermo mostra il tabellone e la smorfia. Cartelle sul telefono (premi automatici) o di carta."
    OPTIONS = [
        {"k": "cartelle", "label": "Cartelle", "type": "choice", "def": "digitali",
         "choices": [["digitali", "Sul telefono (premi automatici)"], ["carta", "Di carta (solo tabellone)"]]},
        {"k": "per_testa", "label": "Cartelle a testa (sul telefono)", "type": "int", "min": 1, "max": 3, "def": 2},
    ]

    def __init__(self, party, opts):
        super().__init__(party, opts)
        self.auto = False
        self.rounds = 0
        self.drawn: list[int] = []
        self.cards: dict[str, list] = {}
        self.won: list[dict] = []           # premi assegnati: {prize, who:[pub], n}
        self.level = 0
        self.digital = opts.get("cartelle", "digitali") != "carta"
        self.last_prize = None

    def start(self):
        return None

    def advance(self):
        if self.phase == "lobby":
            self.phase = "play"
            self.draw()

    def cards_of(self, pid):
        if pid not in self.cards:
            n = max(1, min(3, int(self.o.get("per_testa") or 2)))
            self.cards[pid] = [tombola_card() for _ in range(n)]
        return self.cards[pid]

    def draw(self):
        left = [n for n in range(1, 91) if n not in self.drawn]
        if not left or self.phase != "play":
            return
        self.drawn.append(random.choice(left))
        self.round = len(self.drawn)
        self.last_prize = None
        self.sound("ding")
        if self.digital:
            self.check()

    def check(self):
        got = set(self.drawn)
        while self.level < len(PRIZES):
            name, need, pts = PRIZES[self.level]
            who = []
            for pid in self.pids():
                for card in self.cards_of(pid):
                    best = 15 if need == 15 else 0
                    if need == 15:
                        ok = all(n in got for r in card for n in r if n)
                    else:
                        best = max(sum(1 for n in r if n and n in got) for r in card)
                        ok = best >= need
                    if ok:
                        who.append(pid)
                        break
            if not who:
                break
            for pid in who:
                self.add(pid, pts)
            self.announce(name, [self.pub(p) for p in who])
            self.level += 1
            if name == "tombola":
                self.finish()
                break

    def announce(self, name, who):
        self.won.append({"prize": name, "who": who, "n": self.drawn[-1] if self.drawn else 0})
        self.last_prize = {"prize": name, "who": who, "k": len(self.won)}
        self.sound("vittoria" if name == "tombola" else "applausi")

    def extra_control(self, a, m):
        if a == "draw":
            self.draw()
        elif a == "prize" and not self.digital and self.level < len(PRIZES):
            name = PRIZES[self.level][0]
            self.level += 1
            self.announce(name, [])
            if name == "tombola":
                self.finish()
        elif a == "undo" and self.drawn and not self.digital:
            self.drawn.pop()
            self.round = len(self.drawn)
        return None

    def controls(self):
        if self.phase == "lobby":
            return [{"a": "next", "label": "▶ Inizia: estrai il primo numero", "main": True}, {"a": "end", "label": "Termina"}]
        if self.phase == "end":
            return []
        c = [{"a": "draw", "label": f"🎱 Estrai ({90 - len(self.drawn)} rimasti)", "main": True}]
        if not self.digital:
            if self.level < len(PRIZES):
                c.append({"a": "prize", "label": f"🏅 Annuncia: {PRIZES[self.level][0].upper()}!"})
            c.append({"a": "undo", "label": "↩ Annulla ultimo"})
        c.append({"a": "end", "label": "⏹ Ferma"})
        return c

    def view(self, c, staff):
        v = self.base_view(c, staff)
        v.update({"drawn": self.drawn, "last": self.drawn[-1] if self.drawn else None,
                  "smorfia": SMORFIA[self.drawn[-1]] if self.drawn else "", "digital": self.digital,
                  "won": self.won, "next_prize": PRIZES[self.level][0] if self.level < len(PRIZES) else None,
                  "last_prize": self.last_prize, "rounds": 0})
        if self.digital and c.pid and self.phase != "lobby":
            v["cards"] = self.cards_of(c.pid)
        elif self.digital and c.pid:
            v["cards"] = self.cards_of(c.pid)
        return v


# ====================================================================== Indovina l'anno
def _anno_file(name):
    from pathlib import Path
    out = []
    p = Path(__file__).with_name("anno") / name
    try:
        for ln in p.read_text(encoding="utf-8").splitlines():
            if not ln.strip() or ln.startswith("#"):
                continue
            parts = [x.strip() for x in ln.split("|")]
            if len(parts) == 3 and parts[2].isdigit():
                out.append((parts[0], parts[1], int(parts[2])))
    except OSError:
        pass
    return out


class Anno(_SongGame):
    ID, TITLE, EMOJI = "anno", "Indovina l'anno", "📅"
    DESC = "Un pezzo di canzone, un evento famoso o una moda: in che anno? Vince chi ci va più vicino."
    OPTIONS = [
        {"k": "rounds", "label": "Domande", "type": "int", "min": 1, "max": 40, "def": 10},
        {"k": "tempo", "label": "Secondi per rispondere", "type": "int", "min": 10, "max": 90, "def": 25},
        {"k": "tipi", "label": "Cosa", "type": "choice", "def": "misto",
         "choices": [["misto", "Un po' di tutto"], ["canzoni", "Pezzi di canzoni"], ["eventi", "Eventi famosi"], ["oggetti", "Oggetti e mode"]]},
        {"k": "coll", "label": "Canzoni da", "type": "collection", "def": ""},
    ]

    def song_items(self):
        known = {}
        for t, a, y in _anno_file("canzoni.txt"):
            known[(norm(t), norm(a))] = y
        out = []
        for s in self.songs():
            y = known.get((norm(clean_title(s["title"])), norm(s["artist"]))) or known.get((norm(s["title"]), norm(s["artist"])))
            if y and s["duration"] > 40:
                out.append({"kind": "canzone", "song": s, "year": y})
        return out

    def start(self):
        err = super().start()
        if err:
            return err
        tipi = self.o.get("tipi", "misto")
        songs = self.song_items() if tipi in ("misto", "canzoni") else []
        ev = [{"kind": "evento", "emoji": e, "text": t, "year": y} for e, t, y in _anno_file("eventi.txt")] if tipi in ("misto", "eventi") else []
        ob = [{"kind": "oggetto", "emoji": e, "text": t, "year": y} for e, t, y in _anno_file("oggetti.txt")] if tipi in ("misto", "oggetti") else []
        for x in (songs, ev, ob):
            random.shuffle(x)
        if tipi == "misto":
            deck, src = [], [songs, ev, ob]
            while any(src):
                for s in src:
                    if s:
                        deck.append(s.pop())
        else:
            deck = songs or ev or ob
        if not deck:
            return "Nessuna canzone della libreria ha l'anno conosciuto: scegli eventi o oggetti" if tipi == "canzoni" else "Niente da indovinare"
        self.deck = deck
        return None

    def next_round(self):
        it = self.deck[(self.round - 1) % len(self.deck)]
        self.item = it
        self.guesses: dict[str, int] = {}
        self.phase = "question"
        self.clip = None
        if it["kind"] == "canzone":
            s = it["song"]
            st = max(20.0, min(s["duration"] * 0.33, s["duration"] - 30))
            self.play(s["id"], st, 20, True)
        self.timer(int(self.o.get("tempo") or 25))

    def act(self, c, pid, m):
        if self.phase != "question" or not pid:
            return None
        try:
            y = int(m.get("year"))
        except (TypeError, ValueError):
            return {"t": "error", "msg": "Scrivi un anno, es. 1985"}
        if not 1 <= y <= 2030:
            return {"t": "error", "msg": "Scrivi un anno valido, es. 1985"}
        self.guesses[pid] = y
        self.dirty()
        if all(p in self.guesses for p in self.pids()):
            self.reveal()
        return {"t": "ok"}

    def tick(self, now):
        if self.phase == "question" and self.expired(now):
            self.reveal()
            self.dirty()

    def reveal(self):
        super().reveal()
        y = self.item["year"]
        best = min((abs(g - y) for g in self.guesses.values()), default=None)
        self.closest = []
        for pid, g in self.guesses.items():
            d = abs(g - y)
            pts = max(0, 250 - int(25 * d / (5 if y < 1900 else 1)))   # eventi antichi: piu' tolleranza
            if d == best:
                pts += 100
                self.closest.append(pid)
            self.add(pid, pts)
        self.sound("ding" if best == 0 else "applausi" if best is not None else "trombetta")

    def view(self, c, staff):
        v = super().view(c, staff)
        if self.phase in ("question", "reveal"):
            it = self.item
            show = {"kind": it["kind"]}
            if it["kind"] == "canzone":
                if self.phase == "reveal":
                    show.update(title=it["song"]["title"], artist=it["song"]["artist"], song=it["song"]["id"])
            else:
                show.update(emoji=it["emoji"], text=it["text"])
            v.update({"item": show, "answered": len(self.guesses), "players": len(self.pids())})
            if c.pid:
                v["my_year"] = self.guesses.get(c.pid)
            if staff and self.phase == "question":
                v["staff_year"] = self.item["year"]
                if self.item["kind"] == "canzone":
                    v["song_staff"] = f'{self.item["song"]["title"]} · {self.item["song"]["artist"]}'
        if self.phase == "reveal":
            y = self.item["year"]
            v["year"] = y
            rows = sorted(({**self.pub(p), "year": g, "diff": abs(g - y)} for p, g in self.guesses.items()), key=lambda r: r["diff"])
            v["guesses"] = rows[:12]
            v["closest"] = [self.pub(p) for p in self.closest]
        return v


GAMES = {g.ID: g for g in (Tombola, Anno, Continua, Testo, Disegna, Impostore, ChiDiNoi, Sondaggio, PiuOMeno)}


def catalog(saved: dict, collections: list) -> list[dict]:
    out = []
    for g in GAMES.values():
        opts = []
        for o in g.OPTIONS:
            o = dict(o)
            if o["type"] == "collection":
                o["type"] = "choice"
                o["choices"] = [["", "Tutta la libreria"]] + [[c["id"], c["name"]] for c in collections]
            o["value"] = (saved.get(g.ID) or {}).get(o["k"], o["def"])
            opts.append(o)
        out.append({"id": g.ID, "title": g.TITLE, "emoji": g.EMOJI, "desc": g.DESC, "min": g.MIN_PLAYERS, "options": opts})
    return out


def clean_opts(gid: str, raw: dict) -> dict:
    g = GAMES[gid]
    out = {}
    for o in g.OPTIONS:
        v = raw.get(o["k"], o["def"])
        t = o["type"]
        try:
            if t == "int":
                v = max(o["min"], min(o["max"], int(v)))
            elif t == "bool":
                v = bool(v)
            elif t == "text":
                v = "\n".join(lines_of(v)[:500])[:20000]
            elif t == "choice":
                v = v if v in [c[0] for c in o["choices"]] else o["def"]
            elif t == "collection":
                v = str(v or "")[:40]
        except (TypeError, ValueError):
            v = o["def"]
        out[o["k"]] = v
    return out

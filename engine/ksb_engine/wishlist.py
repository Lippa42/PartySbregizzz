"""Canzoni consigliate: l'app parte con un elenco di titoli (solo titolo e artista, nessun audio).
Quando l'utente le prepara, ognuna viene cercata su YouTube ed elaborata sul suo computer come una
ricerca fatta a mano, poi finisce nella raccolta giusta ("Da cantare da soli" / "Duetti").
"""
from __future__ import annotations

import json
import re
import threading
from pathlib import Path

from . import config

_BUILTIN = Path(__file__).parent / "data" / "canzoni_iniziali.json"

# parole che indicano versioni da evitare (si cerca la canzone originale da cui togliere la voce)
_BAD = re.compile(r"\b(karaoke|cover|live|concert|concerto|remix|reaction|8d|sped ?up|slowed|nightcore|"
                  r"instrumental|strumentale|base musicale|tutorial|lesson|piano version|acoustic version|"
                  r"medley|mashup|parody|parodia|tiktok|shorts?)\b", re.I)
_GOOD = re.compile(r"(official (music )?(audio|video)|videoclip ufficiale|audio ufficiale|official lyric|- topic$)", re.I)


def _norm(s: str) -> str:
    s = re.sub(r"\(.*?\)|\[.*?\]", " ", s.lower())
    return re.sub(r"[^a-z0-9àèéìòù]+", " ", s).strip()


def score_result(r: dict, title: str, artist: str) -> float:
    """Punteggio di un risultato YouTube rispetto alla canzone cercata."""
    t = (r.get("title") or "")
    ch = (r.get("channel") or "")
    nt, na = _norm(title), _norm(artist.split("&")[0].split(",")[0])
    full = _norm(t + " " + ch)
    sc = 0.0
    words = [w for w in nt.split() if len(w) > 1]
    if words:
        sc += 3.0 * sum(w in full for w in words) / len(words)
    if na and (na in full or any(w in full for w in na.split() if len(w) > 3)):
        sc += 2.0
    if _GOOD.search(t) or _GOOD.search(ch):
        sc += 1.5
    if ch.lower().endswith("- topic") or "vevo" in ch.lower():
        sc += 1.0
    bad_in_query = _BAD.search(title)          # se il titolo stesso contiene "live" ecc. non penalizzare
    if _BAD.search(t) and not bad_in_query:
        sc -= 4.0
    d = r.get("duration") or 0
    if d and (d < 90 or d > 600):
        sc -= 3.0
    return sc


def pick_best(results: list[dict], title: str, artist: str) -> dict | None:
    if not results:
        return None
    ranked = sorted(results, key=lambda r: score_result(r, title, artist), reverse=True)
    best = ranked[0]
    return best if score_result(best, title, artist) >= 2.5 else None


class Wishlist:
    def __init__(self):
        self._lock = threading.Lock()
        self.data = json.loads(_BUILTIN.read_text(encoding="utf-8"))
        self.by_key = {s["key"]: s for s in self.data["songs"]}

    @property
    def _state_file(self) -> Path:
        return config.data_dir() / "canzoni_consigliate.json"

    def _state(self) -> dict:
        try:
            return json.loads(self._state_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {"done": {}, "failed": {}}

    def mark(self, key: str, song_id: str | None = None, error: str | None = None):
        with self._lock:
            st = self._state()
            if song_id:
                st.setdefault("done", {})[key] = song_id
                st.setdefault("failed", {}).pop(key, None)
            elif error:
                st.setdefault("failed", {})[key] = error[:200]
            self._state_file.parent.mkdir(parents=True, exist_ok=True)
            self._state_file.write_text(json.dumps(st, ensure_ascii=False, indent=1), encoding="utf-8")

    def request_for(self, key: str) -> dict:
        s = self.by_key[key]
        return {"source": "search", "query": f"{s['artist']} {s['title']}", "title": s["title"],
                "artist": s["artist"], "wish": key, "collection": self.data["lists"][s["list"]]}

    def listing(self, library, jobs: list[dict]) -> dict:
        st = self._state()
        active = {}
        for j in jobs:
            w = (j.get("request") or {}).get("wish")
            if w and j.get("status") in ("queued", "running"):
                active[w] = j
        out = []
        for s in self.data["songs"]:
            sid = st.get("done", {}).get(s["key"])
            if sid and library.exists(sid):
                status = "ready"
            elif s["key"] in active:
                status = active[s["key"]]["status"]
            elif s["key"] in st.get("failed", {}):
                status = "error"
            else:
                status, sid = "todo", None
            out.append({**s, "status": status, "song_id": sid if status == "ready" else None,
                        "error": st.get("failed", {}).get(s["key"]) if status == "error" else None,
                        "progress": active.get(s["key"], {}).get("progress")})
        return {"lists": self.data["lists"], "songs": out}

"""Ricerca testi su LRCLIB (gratuito, senza chiave, testi spesso sincronizzati)."""
from __future__ import annotations

import logging
from dataclasses import dataclass

import requests

from . import __version__
from .textutil import lyric_lines, normalize, parse_lrc

log = logging.getLogger("ksb.lyrics")
USER_AGENT = f"KaraSbregizz/{__version__} (uso personale)"


@dataclass
class LyricsResult:
    lines: list[str]                        # righe di testo
    synced: list[tuple[float, str]] | None  # [(sec, riga)] se disponibile
    source: str                             # "lrclib-synced" | "lrclib-plain"
    lrclib_id: int | None = None
    matched_artist: str | None = None
    matched_title: str | None = None
    duration: float | None = None


class LrcLib:
    def __init__(self, base_url: str = "https://lrclib.net", timeout: float = 10.0, session=None):
        self.base = base_url.rstrip("/")
        self.timeout = timeout
        self.s = session or requests.Session()
        self.s.headers["User-Agent"] = USER_AGENT

    def _get(self, path: str, params: dict):
        r = self.s.get(self.base + path, params=params, timeout=self.timeout)
        if r.status_code == 404:
            return None
        r.raise_for_status()
        return r.json()

    @staticmethod
    def _score(rec: dict, artist: str | None, title: str, duration: float | None) -> float:
        s = 0.0
        nt, rt = normalize(title), normalize(rec.get("trackName") or "")
        if nt and rt:
            s += 3.0 if nt == rt else (1.5 if (nt in rt or rt in nt) else 0)
        if artist:
            na, ra = normalize(artist), normalize(rec.get("artistName") or "")
            if na and ra:
                s += 2.0 if na == ra else (1.0 if (na in ra or ra in na) else 0)
        if duration and rec.get("duration"):
            diff = abs(float(rec["duration"]) - duration)
            s += 2.0 if diff <= 2 else (1.0 if diff <= 6 else (-2.0 if diff > 20 else 0))
        if rec.get("syncedLyrics"):
            s += 1.0
        if rec.get("instrumental"):
            s -= 5.0
        return s

    @staticmethod
    def _to_result(rec: dict) -> LyricsResult | None:
        synced_raw = rec.get("syncedLyrics")
        plain = rec.get("plainLyrics")
        synced = parse_lrc(synced_raw) if synced_raw else None
        if synced:
            synced = [(t, l) for t, l in synced if l]  # righe vuote = pause
            lines = [l for _, l in synced]
            src = "lrclib-synced"
        elif plain:
            lines = lyric_lines(plain)
            src = "lrclib-plain"
        else:
            return None
        if not lines:
            return None
        return LyricsResult(lines=lines, synced=synced or None, source=src,
                            lrclib_id=rec.get("id"), matched_artist=rec.get("artistName"),
                            matched_title=rec.get("trackName"), duration=rec.get("duration"))

    def find(self, artist: str | None, title: str, duration: float | None = None) -> LyricsResult | None:
        candidates: list[dict] = []
        # 1) corrispondenza esatta (richiede artista)
        if artist:
            params = {"artist_name": artist, "track_name": title}
            if duration:
                params["duration"] = int(round(duration))
            try:
                rec = self._get("/api/get", params)
                if rec:
                    candidates.append(rec)
            except requests.RequestException as e:
                log.warning("LRCLIB get fallito: %s", e)
        # 2) ricerca libera
        q = f"{artist} {title}" if artist else title
        try:
            res = self._get("/api/search", {"q": q}) or []
            candidates.extend(res[:15])
        except requests.RequestException as e:
            log.warning("LRCLIB search fallito: %s", e)
            if not candidates:
                raise

        best, best_score = None, -1e9
        for rec in candidates:
            sc = self._score(rec, artist, title, duration)
            if sc > best_score:
                best, best_score = rec, sc
        if best is None or best_score < 3.0:
            return None
        return self._to_result(best)

"""Utilita' per testi: pulizia titoli, parsing LRC, tokenizzazione, lingua."""
from __future__ import annotations

import re
import unicodedata

# --------------------------------------------------------------------------- titoli

_NOISE = re.compile(
    r"[\(\[](?:[^\)\]]*?)(official|ufficiale|video|audio|lyric|lyrics|testo|hd|hq|4k|"
    r"visualizer|videoclip|remaster(?:ed)?|live|karaoke|mv|clip)(?:[^\)\]]*?)[\)\]]",
    re.IGNORECASE,
)
_FEAT = re.compile(r"\s*[\(\[]?\s*(feat\.?|ft\.?|featuring)\s+[^\)\]\-]+[\)\]]?", re.IGNORECASE)


def clean_title(raw: str) -> str:
    t = _NOISE.sub("", raw)
    t = re.sub(r"\|.*$", "", t)  # "Titolo | Canale"
    t = re.sub(r"\s{2,}", " ", t)
    return t.strip(" -_–—")


def split_artist_title(raw: str, uploader: str | None = None) -> tuple[str | None, str]:
    """'Vasco Rossi - Albachiara (Official Video)' -> ('Vasco Rossi', 'Albachiara')."""
    t = clean_title(raw)
    for sep in (" - ", " – ", " — ", " ~ ", ": "):
        if sep in t:
            a, b = t.split(sep, 1)
            return a.strip(), _FEAT.sub("", b).strip()
    artist = None
    if uploader:
        artist = re.sub(r"(?i)\s*(-\s*topic|vevo|official|ufficiale)$", "", uploader).strip() or None
    return artist, _FEAT.sub("", t).strip()


# --------------------------------------------------------------------------- LRC

_LRC_TIME = re.compile(r"\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]")


def parse_lrc(text: str) -> list[tuple[float, str]]:
    """Restituisce [(secondi, riga)] ordinate. Gestisce piu' timestamp per riga
    e ignora i tag metadati ([ar:], [ti:], [offset:] applicato)."""
    offset = 0.0
    m = re.search(r"\[offset:\s*([+-]?\d+)\]", text, re.IGNORECASE)
    if m:
        offset = int(m.group(1)) / 1000.0
    out: list[tuple[float, str]] = []
    for line in text.splitlines():
        stamps = _LRC_TIME.findall(line)
        if not stamps:
            continue
        lyric = _LRC_TIME.sub("", line).strip()
        # rimuove eventuali tag parola-per-parola <mm:ss.xx> (enhanced LRC)
        lyric = re.sub(r"<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>", "", lyric).strip()
        for mm, ss in stamps:
            secs = int(mm) * 60 + float(ss.replace(":", "."))
            out.append((max(0.0, secs - offset), lyric))
    out.sort(key=lambda x: x[0])
    return out


# --------------------------------------------------------------------------- testo

_SECTION = re.compile(r"^\s*[\[\(]?\s*(intro|verse|verso|strofa|chorus|ritornello|bridge|"
                      r"pre-?chorus|outro|hook|refrain|instrumental|strumentale)\b.*[\]\)]?\s*$",
                      re.IGNORECASE)


def lyric_lines(text: str) -> list[str]:
    """Divide un testo in righe cantabili, togliendo intestazioni di sezione e righe vuote."""
    lines = []
    for raw in text.splitlines():
        s = raw.strip()
        if not s:
            continue
        if _SECTION.match(s) or (s.startswith("[") and s.endswith("]")):
            continue
        if not normalize(s):  # solo simboli (es. "♪")
            continue
        lines.append(re.sub(r"\s+", " ", s))
    return lines


def tokenize(line: str) -> list[str]:
    return [w for w in line.split(" ") if w]


def normalize(s: str) -> str:
    """Minuscolo, senza accenti/punteggiatura: per confrontare parole."""
    s = unicodedata.normalize("NFKD", s.lower())
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    return re.sub(r"[^0-9a-z]", "", s)


_IT = {"il", "lo", "la", "gli", "le", "di", "che", "non", "per", "una", "sono", "mi", "ti",
       "ma", "come", "con", "del", "della", "nel", "piu", "io", "tu", "noi", "se", "anche",
       "questo", "quando", "sei", "cosa", "ancora", "amore", "e", "ho", "hai", "si", "ci"}
_EN = {"the", "and", "you", "i", "to", "a", "of", "my", "me", "in", "it", "is", "that",
       "your", "on", "for", "be", "we", "all", "love", "dont", "no", "so", "with", "just",
       "im", "know", "oh", "what", "this", "like", "when", "can"}


def guess_language(text: str, allowed: list[str] | None = None) -> str | None:
    words = [normalize(w) for w in text.split()]
    it = sum(w in _IT for w in words)
    en = sum(w in _EN for w in words)
    if it == en == 0:
        return None
    lang = "it" if it >= en else "en"
    if allowed and lang not in allowed:
        return allowed[0]
    return lang

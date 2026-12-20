"""Testo parola per parola: allineamento forzato e trascrizione (Whisper via stable-ts).

La parte "pura" (mappatura parole, riconciliazione con i tempi LRC, distribuzione
di ripiego) e' separata dal modello per poterla testare senza GPU.

Formato di uscita (lyrics.json -> "lines"):
    {"start": s, "end": s, "text": "...", "singer": None,
     "words": [{"text": "Ciao,", "start": s, "end": s, "conf": 0..1}, ...]}
"""
from __future__ import annotations

import difflib
import logging
import statistics
import threading
from pathlib import Path

from .textutil import normalize, tokenize

log = logging.getLogger("ksb.align")

MIN_WORD = 0.08     # durata minima di una parola (s)
SEC_PER_CHAR = 0.085


# =========================================================================== parte pura

def _char_index(tokens: list[str]) -> tuple[str, list[tuple[int, int]]]:
    """Stringa normalizzata concatenata + span (inizio, fine) di ogni token."""
    buf, spans = [], []
    pos = 0
    for t in tokens:
        n = normalize(t)
        spans.append((pos, pos + len(n)))
        buf.append(n)
        pos += len(n)
    return "".join(buf), spans


def map_aligned_words(lines: list[str], aligned: list[tuple[str, float, float, float]]) -> list[dict]:
    """Associa le parole restituite dal modello alle parole del testo originale,
    confrontando i caratteri normalizzati (robusto a punteggiatura, apostrofi
    e parole spezzate/unite in modo diverso dal tokenizer)."""
    line_tokens = [tokenize(l) for l in lines]
    flat = [t for toks in line_tokens for t in toks]
    ours, our_spans = _char_index(flat)
    theirs, their_spans = _char_index([w[0] for w in aligned])

    # mappa carattere nostro -> carattere loro
    char_map: list[int | None] = [None] * len(ours)
    sm = difflib.SequenceMatcher(None, ours, theirs, autojunk=False)
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal" or (tag == "replace" and (i2 - i1) == (j2 - j1)):
            for k in range(i2 - i1):
                char_map[i1 + k] = j1 + k
    # carattere loro -> indice parola loro
    their_word_of_char = [0] * len(theirs)
    for wi, (a, b) in enumerate(their_spans):
        for c in range(a, b):
            their_word_of_char[c] = wi

    words_out: list[dict] = []
    for tok, (a, b) in zip(flat, our_spans):
        idx = {their_word_of_char[char_map[c]] for c in range(a, b) if char_map[c] is not None}
        if idx and aligned:
            ws = [aligned[i] for i in sorted(idx)]
            covered = sum(1 for c in range(a, b) if char_map[c] is not None) / max(1, b - a)
            words_out.append({"text": tok, "start": min(w[1] for w in ws),
                              "end": max(w[2] for w in ws),
                              "conf": round(statistics.fmean(w[3] for w in ws) * covered, 3)})
        else:
            words_out.append({"text": tok, "start": None, "end": None, "conf": 0.0})

    _interpolate_missing(words_out)
    out, k = [], 0
    for line, toks in zip(lines, line_tokens):
        ws = words_out[k:k + len(toks)]
        k += len(toks)
        out.append({"text": line, "start": ws[0]["start"] if ws else None,
                    "end": ws[-1]["end"] if ws else None, "singer": None, "words": ws})
    return out


def _interpolate_missing(words: list[dict]) -> None:
    """Parole senza tempo: le distribuisce tra la parola precedente e la successiva."""
    n = len(words)
    i = 0
    while i < n:
        if words[i]["start"] is not None:
            i += 1
            continue
        j = i
        while j < n and words[j]["start"] is None:
            j += 1
        left = words[i - 1]["end"] if i > 0 else None
        right = words[j]["start"] if j < n else None
        if left is None and right is None:
            left, right = 0.0, MIN_WORD * (j - i)
        elif left is None:
            left = max(0.0, right - SEC_PER_CHAR * sum(len(w["text"]) for w in words[i:j]))
        elif right is None:
            right = left + SEC_PER_CHAR * sum(len(w["text"]) for w in words[i:j])
        _spread(words[i:j], left, max(right, left + MIN_WORD * (j - i)))
        i = j


def _spread(words: list[dict], start: float, end: float) -> None:
    weights = [len(normalize(w["text"])) + 1 for w in words]
    total = sum(weights) or 1
    t = start
    for w, wt in zip(words, weights):
        d = (end - start) * wt / total
        w["start"], w["end"] = round(t, 3), round(t + d, 3)
        t += d


def lines_from_lrc(synced: list[tuple[float, str]], song_duration: float | None = None) -> list[dict]:
    """Ripiego: tempi per riga da LRC, parole distribuite in proporzione ai caratteri."""
    out = []
    for i, (t, text) in enumerate(synced):
        nxt = synced[i + 1][0] if i + 1 < len(synced) else (song_duration or t + 6.0)
        est = max(1.5, len(normalize(text)) * SEC_PER_CHAR * 1.6)
        end = max(t + MIN_WORD, min(nxt - 0.05, t + est))
        words = [{"text": tok, "start": None, "end": None, "conf": 0.0} for tok in tokenize(text)]
        _spread(words, t, end)
        out.append({"text": text, "start": round(t, 3), "end": round(end, 3),
                    "singer": None, "words": words})
    return out


def reconcile_with_lrc(aligned: list[dict], synced: list[tuple[float, str]],
                       song_duration: float | None = None,
                       spread_ok: float = 1.0, line_tol: float = 2.5) -> tuple[list[dict], dict]:
    """Confronta l'allineamento con i tempi per riga di LRC.

    - Se l'allineamento ha la stessa "forma" dell'LRC (scarti coerenti, anche con un
      offset globale: l'LRC puo' venire da un'altra versione del brano) -> si tiene.
    - Le singole righe molto fuori posto vengono sostituite con i tempi LRC
      corretti per l'offset.
    """
    assert len(aligned) == len(synced)
    diffs = [a["start"] - s[0] for a, s in zip(aligned, synced) if a["start"] is not None]
    if not diffs:
        return lines_from_lrc(synced, song_duration), {"mode": "lrc", "offset": 0.0, "fixed": len(synced)}
    offset = statistics.median(diffs)
    spread = statistics.median(abs(d - offset) for d in diffs)
    shifted = [(max(0.0, t + offset), l) for t, l in synced]
    if spread > 3.0:
        # allineamento inaffidabile nel complesso
        return lines_from_lrc(shifted, song_duration), {"mode": "lrc", "offset": offset, "fixed": len(synced)}

    fallback = lines_from_lrc(shifted, song_duration)
    out, fixed = [], 0
    for a, f in zip(aligned, fallback):
        if a["start"] is None or abs(a["start"] - f["start"]) > line_tol:
            out.append(f)
            fixed += 1
        else:
            out.append(a)
    mode = "aligned" if spread <= spread_ok and fixed == 0 else "hybrid"
    return out, {"mode": mode, "offset": round(offset, 3), "spread": round(spread, 3), "fixed": fixed}


def finalize(lines: list[dict]) -> list[dict]:
    """Tempi monotoni, durate minime, niente sovrapposizioni tra parole; righe senza parole scartate."""
    prev_end = 0.0
    out = []
    for line in lines:
        ws = [w for w in line["words"] if w.get("start") is not None]
        if not ws:
            continue
        for w in ws:
            s = max(float(w["start"]), prev_end)
            e = max(float(w["end"]), s + MIN_WORD)
            w["start"], w["end"] = round(s, 3), round(e, 3)
            prev_end = s + MIN_WORD * 0.5   # le parole possono toccarsi, non invertirsi
        for a, b in zip(ws, ws[1:]):
            if a["end"] > b["start"]:
                a["end"] = round(max(a["start"] + MIN_WORD * 0.5, b["start"]), 3)
        line = dict(line, words=ws, start=ws[0]["start"], end=ws[-1]["end"])
        prev_end = max(prev_end, line["end"] - 0.0)
        out.append(line)
    return out


def split_long_lines(lines: list[dict], max_chars: int = 42) -> list[dict]:
    """Le righe troppo lunghe per lo schermo vengono divise a meta' (su una pausa, se c'e')."""
    out = []
    for line in lines:
        if len(line["text"]) <= max_chars or len(line["words"]) < 4:
            out.append(line)
            continue
        ws = line["words"]
        mid = len(line["text"]) / 2
        best, best_cost, pos = 1, 1e9, 0
        for i in range(1, len(ws)):
            pos += len(ws[i - 1]["text"]) + 1
            gap = ws[i]["start"] - ws[i - 1]["end"]
            punct = ws[i - 1]["text"][-1:] in ",;:.!?"
            cost = abs(pos - mid) - gap * 40 - (8 if punct else 0)
            if cost < best_cost:
                best, best_cost = i, cost
        for part in (ws[:best], ws[best:]):
            txt = " ".join(w["text"] for w in part)
            out.extend(split_long_lines([{"text": txt, "start": part[0]["start"], "end": part[-1]["end"],
                                          "singer": line.get("singer"), "words": part}], max_chars))
    return out


# =========================================================================== modello

class Aligner:
    """Wrapper di stable-ts. Il modello viene caricato alla prima richiesta e tenuto in memoria."""

    def __init__(self, model_name: str, device: str, models_dir: Path, languages: list[str]):
        self.model_name = model_name
        self.device = device
        self.models_dir = Path(models_dir)
        self.languages = languages or ["it", "en"]
        self._model = None
        self._lock = threading.Lock()

    def _ensure(self):
        if self._model is None:
            import stable_whisper  # type: ignore
            log.info("Carico Whisper %s su %s", self.model_name, self.device)
            self._model = stable_whisper.load_model(self.model_name, device=self.device,
                                                    download_root=str(self.models_dir / "whisper"))
        return self._model

    def detect_language(self, audio_path: Path) -> str:
        import whisper  # type: ignore
        with self._lock:
            model = self._ensure()
            audio = whisper.pad_or_trim(whisper.load_audio(str(audio_path)))
            mel = whisper.log_mel_spectrogram(audio, n_mels=model.dims.n_mels).to(model.device)
            _, probs = model.detect_language(mel)
        best = max(self.languages, key=lambda l: probs.get(l, 0.0))
        log.info("Lingua rilevata: %s (%s)", best, {l: round(probs.get(l, 0), 3) for l in self.languages})
        return best

    @staticmethod
    def _flat_words(result) -> list[tuple[str, float, float, float]]:
        out = []
        for seg in result.segments:
            for w in seg.words or []:
                out.append((w.word.strip(), float(w.start), float(w.end),
                            float(getattr(w, "probability", 1.0) or 0.0)))
        return out

    def align(self, audio_path: Path, lines: list[str], language: str) -> list[dict]:
        text = "\n".join(lines)
        with self._lock:
            model = self._ensure()
            # nel canto le note tenute durano molto piu' del parlato: limiti piu' larghi
            result = model.align(str(audio_path), text, language=language, original_split=True,
                                 fast_mode=False, word_dur_factor=None, max_word_dur=8.0,
                                 nonspeech_skip=6.0, verbose=None)
        if result is None:
            raise RuntimeError("Allineamento fallito")
        return map_aligned_words(lines, self._flat_words(result))

    def transcribe(self, audio_path: Path, language: str) -> list[dict]:
        with self._lock:
            model = self._ensure()
            result = model.transcribe(str(audio_path), language=language, word_timestamps=True,
                                      condition_on_previous_text=False, vad=False,
                                      suppress_silence=True, verbose=None)
        try:
            result.split_by_gap(0.7)
            result.split_by_length(max_chars=42)
        except Exception:
            pass
        lines, prev_norm, repeats = [], None, 0
        for seg in result.segments:
            words = [(w.word.strip(), float(w.start), float(w.end), float(w.probability or 0))
                     for w in seg.words or [] if w.word.strip()]
            if not words:
                continue
            mean_p = statistics.fmean(w[3] for w in words)
            text = " ".join(w[0] for w in words)
            n = normalize(text)
            repeats = repeats + 1 if n == prev_norm else 0
            prev_norm = n
            if mean_p < 0.3 or repeats >= 3:      # probabili allucinazioni
                continue
            lines.append({"text": text, "start": words[0][1], "end": words[-1][2], "singer": None,
                          "words": [{"text": w[0], "start": round(w[1], 3), "end": round(w[2], 3),
                                     "conf": round(w[3], 3)} for w in words]})
        return lines

    def unload(self):
        with self._lock:
            self._model = None

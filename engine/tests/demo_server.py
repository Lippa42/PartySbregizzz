"""Motore dimostrativo per provare l'interfaccia senza GPU, modelli o rete.

Crea un brano finto (audio sintetico + testo originale) e risponde alle ricerche con
risultati di esempio. Uso: python tests/demo_server.py serve --port 47823
"""
from __future__ import annotations

import argparse
import shutil
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from ksb_engine import align, config  # noqa: E402
from ksb_engine.lyrics import LyricsResult  # noqa: E402
from ksb_engine.pipeline import Engine  # noqa: E402
from ksb_engine.sources import SourceResult  # noqa: E402

LRC = [
    (6.0, "Accendi le luci sopra la città"),
    (10.0, "stanotte nessuno ci fermerà"),
    (14.0, "canta più forte, canta con me"),
    (18.0, "il microfono adesso è tutto per te"),
    (26.0, "Oh oh, la voce che vola"),
    (30.0, "sopra la musica, sopra ogni parola"),
    (34.0, "e se stoni non importa stasera"),
    (38.0, "è la festa più bella che ci sia"),
]


def synth(path: Path, secs=46.0, bpm=120, sr=44100):
    t = np.arange(int(secs * sr)) / sr
    beat = 60 / bpm
    y = np.zeros_like(t)
    chords = [[220, 277.2, 329.6], [196, 246.9, 293.7], [174.6, 220, 261.6], [196, 246.9, 293.7]]
    for i in range(int(secs / (beat * 4)) + 1):
        a, b = int(i * beat * 4 * sr), int((i + 1) * beat * 4 * sr)
        seg = t[a:b] if b <= len(t) else t[a:]
        for f in chords[i % 4]:
            y[a:a + len(seg)] += 0.08 * np.sin(2 * np.pi * f * seg)
    k = np.arange(int(0.12 * sr))
    kick = np.sin(2 * np.pi * (50 + 80 * np.exp(-k / (0.02 * sr))) * k / sr) * np.exp(-k / (0.05 * sr))
    for i in range(int(secs / beat)):
        s = int(i * beat * sr)
        if s + len(kick) < len(y):
            y[s:s + len(kick)] += 0.6 * kick
    y /= np.max(np.abs(y)) * 1.1
    sf.write(path, np.stack([y, y], 1), sr)


class DemoSources:
    def __init__(self, wav):
        self.wav = wav
        self._stream_cache = {}

    def youtube_search(self, q, limit=12):
        pal = ["ff3d9a", "a64dff", "37e2ff", "ffcc4d", "3ddc97", "ff7a59"]
        out = []
        for i in range(min(limit, 8)):
            out.append({"id": f"demo{i:07d}", "title": f"{q.title()} – Versione {i + 1} (Official Video)",
                        "guess_artist": q.title(), "guess_title": f"Versione {i + 1}", "channel": f"Canale {i + 1}",
                        "duration": 180 + i * 17,
                        "thumbnail": f"https://dummyimage.com/480x270/{pal[i % 6]}/ffffff&text=Video+{i + 1}"})
        return out

    def youtube_stream(self, vid):
        raise RuntimeError("anteprima non disponibile in modalità demo")

    def youtube_download(self, video_id, workdir, with_video=True, video_max_height=480, progress=None):
        import time
        workdir.mkdir(parents=True, exist_ok=True)
        dst = workdir / "source.wav"
        shutil.copy(self.wav, dst)
        for k in range(10):
            time.sleep(0.3)
            if progress:
                progress(k / 10, "Scarico l'audio")
        return SourceResult(dst, "Luci sulla città", "I Demo", 46.0, source={"type": "youtube", "id": video_id})


class DemoSeparator:
    def separate(self, wav, out_dir):
        import time
        time.sleep(2)
        out_dir.mkdir(parents=True, exist_ok=True)
        ins, voc = out_dir / "instrumental.wav", out_dir / "vocals.wav"
        shutil.copy(wav, ins)
        y, sr = sf.read(wav)
        sf.write(voc, y * 0.2, sr)
        return ins, voc


class DemoLrc:
    def find(self, artist, title, duration):
        return LyricsResult(lines=[l for _, l in LRC], synced=LRC, source="lrclib-synced")


class DemoAligner:
    def align(self, audio, lines, language):
        out = align.lines_from_lrc(LRC, 46)
        for l in out:  # parole un po' irregolari, come nel canto vero
            for i, w in enumerate(l["words"]):
                w["end"] = round(w["end"] + (0.25 if i % 3 == 2 else 0), 3)
        return out

    def transcribe(self, audio, language):
        return self.align(audio, None, language)

    def detect_language(self, audio):
        return "it"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd")
    ap.add_argument("--port", type=int, default=47823)
    a = ap.parse_args()
    import uvicorn
    from ksb_engine.server import create_app
    wav = config.data_dir() / "demo.wav"
    if not wav.exists():
        synth(wav)
    eng = Engine(settings=config.load_settings(), components={
        "sources": DemoSources(wav), "separator": DemoSeparator(), "lrclib": DemoLrc(), "aligner": DemoAligner()})
    if not eng.library.exists("yt-demo0000000"):
        eng.run_job(eng.submit({"source": "youtube", "id": "demo0000000"}))
    uvicorn.run(create_app(eng), host="127.0.0.1", port=a.port, log_level="warning")


if __name__ == "__main__":
    main()

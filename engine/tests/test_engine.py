"""Test del motore senza GPU, rete o modelli: i componenti pesanti sono simulati."""
from __future__ import annotations

import shutil
import time
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from ksb_engine import align, textutil
from ksb_engine.library import Library
from ksb_engine.lyrics import LrcLib, LyricsResult
from ksb_engine.sources import SourceResult


# ----------------------------------------------------------------------------- testo

def test_split_artist_title():
    assert textutil.split_artist_title("Vasco Rossi - Albachiara (Official Video)") == ("Vasco Rossi", "Albachiara")
    a, t = textutil.split_artist_title("Volare [Testo/Lyrics]", "Domenico Modugno - Topic")
    assert (a, t) == ("Domenico Modugno", "Volare")
    assert textutil.split_artist_title("Måneskin - Beggin' ft. Someone (HD)")[1] == "Beggin'"


def test_parse_lrc_and_offset():
    lrc = "[ar:Test]\n[offset:+500]\n[00:10.50]Prima riga\n[00:05.00][00:20.00]Ritornello\n[00:12.00]"
    out = textutil.parse_lrc(lrc)
    assert out[0] == (4.5, "Ritornello")
    assert out[1] == (10.0, "Prima riga")
    assert (19.5, "Ritornello") in out


def test_lyric_lines_and_language():
    txt = "[Verse 1]\nNel blu dipinto di blu\n\n(Chorus)\nfelice di stare lassù\n♪"
    assert textutil.lyric_lines(txt) == ["Nel blu dipinto di blu", "felice di stare lassù"]
    assert textutil.guess_language("e non mi importa di te, amore mio che sei") == "it"
    assert textutil.guess_language("I don't know what you want from me") == "en"


# ----------------------------------------------------------------------------- allineamento

def test_map_aligned_words_with_different_tokenization():
    lines = ["Nel blu, dipinto di blu", "l'amore è qui"]
    # il modello spezza "l'amore" in due e perde la virgola
    aligned = [("Nel", 1.0, 1.2, .9), ("blu", 1.2, 1.5, .9), ("dipinto", 1.6, 2.1, .8),
               ("di", 2.1, 2.2, .9), ("blu", 2.2, 2.8, .9),
               ("l'", 4.0, 4.1, .7), ("amore", 4.1, 4.6, .9), ("e", 4.6, 4.7, .8), ("qui", 4.7, 5.2, .9)]
    out = align.map_aligned_words(lines, aligned)
    assert [w["text"] for w in out[0]["words"]] == ["Nel", "blu,", "dipinto", "di", "blu"]
    w = out[1]["words"][0]
    assert w["text"] == "l'amore" and w["start"] == 4.0 and w["end"] == 4.6
    assert out[1]["words"][1]["text"] == "è" and out[1]["words"][1]["start"] == 4.6
    assert out[0]["start"] == 1.0 and out[1]["end"] == 5.2


def test_map_missing_words_are_interpolated():
    lines = ["uno due tre quattro"]
    aligned = [("uno", 1.0, 1.3, .9), ("quattro", 3.0, 3.5, .9)]
    words = align.map_aligned_words(lines, aligned)[0]["words"]
    assert words[1]["start"] >= 1.3 and words[2]["end"] <= 3.0 + 1e-6
    assert words[1]["start"] < words[2]["start"]


def _aligned_from_lrc(synced, shift=0.0, broken=()):
    lines = align.lines_from_lrc(synced, 60)
    for i, l in enumerate(lines):
        d = shift + (15.0 if i in broken else 0.0)
        for w in l["words"]:
            w["start"] += d
            w["end"] += d
        l["start"] += d
        l["end"] += d
    return lines


SYNCED = [(5.0, "prima riga qui"), (9.0, "seconda riga"), (13.0, "terza riga del brano"),
          (18.0, "quarta"), (22.0, "quinta riga finale")]


def test_reconcile_consistent_offset_keeps_alignment():
    aligned = _aligned_from_lrc(SYNCED, shift=4.0)  # LRC di un'altra versione: 4 s di scarto
    out, info = align.reconcile_with_lrc(aligned, SYNCED, 60)
    assert info["mode"] == "aligned" and info["fixed"] == 0
    assert out[0]["start"] == pytest.approx(9.0)


def test_reconcile_fixes_single_bad_line():
    aligned = _aligned_from_lrc(SYNCED, broken=(2,))
    out, info = align.reconcile_with_lrc(aligned, SYNCED, 60)
    assert info["fixed"] == 1 and info["mode"] == "hybrid"
    assert out[2]["start"] == pytest.approx(13.0)


def test_finalize_and_split():
    lines = [{"text": "a b", "start": 0, "end": 1, "singer": None,
              "words": [{"text": "a", "start": 1.0, "end": 0.9, "conf": 1}, {"text": "b", "start": 0.95, "end": 1.2, "conf": 1}]},
             {"text": "x", "start": None, "end": None, "singer": None, "words": []}]
    out = align.finalize(lines)
    assert len(out) == 1
    a, b = out[0]["words"]
    assert a["end"] > a["start"] and b["start"] >= a["start"] and a["end"] <= b["start"]
    long = align.lines_from_lrc([(0.0, "questa è una riga davvero molto lunga, che va divisa in due parti")], 10)
    parts = align.split_long_lines(long, 42)
    assert len(parts) >= 2 and all(len(p["text"]) <= 42 for p in parts)
    assert parts[0]["text"].endswith(",")


# ----------------------------------------------------------------------------- analisi

def _click_track(path: Path, bpm=120, secs=12, sr=22050):
    y = np.zeros(int(secs * sr), dtype=np.float32)
    period = int(sr * 60 / bpm)
    t = np.arange(int(0.03 * sr))
    click = (np.sin(2 * np.pi * 80 * t / sr) * np.exp(-t / (0.008 * sr))).astype(np.float32)
    for i, start in enumerate(range(0, len(y) - len(click), period)):
        y[start:start + len(click)] += click * (1.0 if i % 4 == 0 else 0.5)
    y += 0.01 * np.random.default_rng(0).standard_normal(len(y)).astype(np.float32)
    sf.write(path, np.stack([y, y], 1), sr)
    return path


def test_analysis_bpm(tmp_path):
    from ksb_engine.analysis import analyze
    res = analyze(_click_track(tmp_path / "c.wav"), fps=30)
    assert abs(res["bpm"] - 120) < 3 or abs(res["bpm"] - 60) < 2
    assert len(res["curves"]["energy"]) == int(np.ceil(12 * 30))
    assert len(res["beats"]) > 10 and len(res["downbeats"]) >= 2


# ----------------------------------------------------------------------------- lrclib (rete finta)

class _Resp:
    def __init__(self, code, data):
        self.status_code, self._d = code, data

    def json(self):
        return self._d

    def raise_for_status(self):
        pass


class _Session:
    def __init__(self, routes):
        self.routes, self.headers = routes, {}

    def get(self, url, params=None, timeout=None):
        for k, v in self.routes.items():
            if url.endswith(k):
                return _Resp(200, v)
        return _Resp(404, None)


def test_lrclib_scoring_prefers_matching_duration():
    recs = [
        {"id": 1, "trackName": "Albachiara", "artistName": "Vasco Rossi", "duration": 400,
         "syncedLyrics": "[00:01.00]live", "plainLyrics": "live", "instrumental": False},
        {"id": 2, "trackName": "Albachiara", "artistName": "Vasco Rossi", "duration": 251,
         "syncedLyrics": "[00:10.00]Respiri piano per non far rumore\n[00:14.00]ti addormenti di sera",
         "plainLyrics": "x", "instrumental": False},
    ]
    lib = LrcLib(session=_Session({"/api/search": recs}))
    res = lib.find("Vasco Rossi", "Albachiara", 250)
    assert res.lrclib_id == 2 and res.source == "lrclib-synced" and res.synced[0] == (10.0, "Respiri piano per non far rumore")
    assert LrcLib(session=_Session({"/api/search": []})).find("X", "Y", 100) is None


# ----------------------------------------------------------------------------- pipeline completa (finta)

class FakeSources:
    def __init__(self, wav):
        self.wav = wav

    def youtube_download(self, video_id, workdir, with_video=True, video_max_height=480, progress=None):
        workdir.mkdir(parents=True, exist_ok=True)
        dst = workdir / "source.wav"
        shutil.copy(self.wav, dst)
        if progress:
            progress(0.5, "Scarico l'audio")
        return SourceResult(dst, "Albachiara", "Vasco Rossi", 12.0, source={"type": "youtube", "id": video_id})

    def youtube_search(self, q, limit=12):
        return [{"id": "abc123", "title": "Vasco Rossi - Albachiara"}]


class FakeSeparator:
    def separate(self, wav, out_dir):
        out_dir.mkdir(parents=True, exist_ok=True)
        ins, voc = out_dir / "mix_(Instrumental).wav", out_dir / "mix_(Vocals).wav"
        shutil.copy(wav, ins)
        shutil.copy(wav, voc)
        return ins, voc


class FakeLrc:
    def __init__(self, result):
        self.result = result

    def find(self, artist, title, duration):
        return self.result


class FakeAligner:
    def __init__(self, fail=False):
        self.fail, self.calls = fail, []

    def align(self, audio, lines, language):
        self.calls.append(("align", language))
        if self.fail:
            raise RuntimeError("boom")
        synced = [(1.0 + 3 * i, l) for i, l in enumerate(lines)]
        return _aligned_from_lrc(synced, shift=0.2)

    def transcribe(self, audio, language):
        self.calls.append(("transcribe", language))
        return align.lines_from_lrc([(1.0, "ciao a tutti"), (4.0, "questa è una prova")], 12)

    def detect_language(self, audio):
        return "it"


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("KSB_DATA_DIR", str(tmp_path / "data"))
    if not shutil.which("ffmpeg"):
        pytest.skip("ffmpeg non disponibile")
    wav = _click_track(tmp_path / "song.wav", secs=12)
    return tmp_path, wav


def _engine(tmp_path, wav, lyrics, aligner):
    from ksb_engine import config
    from ksb_engine.pipeline import Engine
    return Engine(library=Library(tmp_path / "lib"), settings=config.load_settings(), components={
        "sources": FakeSources(wav), "separator": FakeSeparator(),
        "lrclib": FakeLrc(lyrics), "aligner": aligner})


def test_pipeline_synced_lyrics(env):
    tmp_path, wav = env
    lyr = LyricsResult(lines=["Respiri piano per non far rumore", "ti addormenti di sera"],
                       synced=[(1.0, "Respiri piano per non far rumore"), (4.0, "ti addormenti di sera")],
                       source="lrclib-synced", lrclib_id=2)
    al = FakeAligner()
    eng = _engine(tmp_path, wav, lyr, al)
    job = eng.run_job(eng.submit({"source": "youtube", "id": "abc123"}))
    assert job.status == "done", job.error
    d = eng.library.song_dir("yt-abc123")
    for f in ("meta.json", "instrumental.ogg", "vocals.ogg", "lyrics.json", "analysis.json"):
        assert (d / f).exists(), f
    meta = eng.library.get_meta("yt-abc123")
    assert meta["status"] == "ready" and meta["language"] == "it" and meta["lyrics_source"] == "lrclib-synced"
    lyrics = eng.library.read_json("yt-abc123", "lyrics.json")
    assert lyrics["lines"][0]["words"][0]["text"] == "Respiri"
    assert al.calls == [("align", "it")]
    # seconda volta: dalla cache, istantaneo
    j2 = eng.run_job(eng.submit({"source": "youtube", "id": "abc123"}))
    assert j2.cached and j2.status == "done"
    # pacchetto .ksb esporta/importa
    pkg = eng.library.export_package("yt-abc123", tmp_path)
    lib2 = Library(tmp_path / "lib2")
    assert lib2.import_package(pkg) == "yt-abc123" and lib2.exists("yt-abc123")


def test_pipeline_no_lyrics_transcribes(env):
    tmp_path, wav = env
    al = FakeAligner()
    eng = _engine(tmp_path, wav, None, al)
    job = eng.run_job(eng.submit({"source": "youtube", "id": "zzz"}))
    assert job.status == "done", job.error
    assert eng.library.get_meta("yt-zzz")["lyrics_source"] == "transcription"
    assert al.calls == [("transcribe", "it")]


def test_pipeline_align_failure_falls_back_to_lrc(env):
    tmp_path, wav = env
    lyr = LyricsResult(lines=["una riga"], synced=[(2.0, "una riga")], source="lrclib-synced")
    eng = _engine(tmp_path, wav, lyr, FakeAligner(fail=True))
    job = eng.run_job(eng.submit({"source": "youtube", "id": "fff"}))
    assert job.status == "done"
    assert eng.library.read_json("yt-fff", "lyrics.json")["sync"]["mode"] == "lrc"


def test_server_endpoints(env):
    from fastapi.testclient import TestClient
    from ksb_engine.server import create_app
    tmp_path, wav = env
    eng = _engine(tmp_path, wav, None, FakeAligner())
    with TestClient(create_app(eng)) as c:
        assert c.get("/health").json()["ok"]
        assert c.get("/hardware").json()["profile"] in ("qualita", "veloce", "cpu")
        assert c.get("/search", params={"q": "vasco"}).json()[0]["in_library"] is False
        job = c.post("/jobs", json={"source": "youtube", "id": "srv1"}).json()
        for _ in range(100):
            st = c.get(f"/jobs/{job['id']}").json()
            if st["status"] not in ("queued", "running"):
                break
            time.sleep(0.1)
        assert st["status"] == "done", st
        song = c.get("/library/yt-srv1").json()
        assert song["meta"]["status"] == "ready" and song["lyrics"]["lines"]
        r = c.get("/library/yt-srv1/files/instrumental.ogg")
        assert r.status_code == 200 and r.headers["content-type"] == "audio/ogg"
        assert c.get("/library/yt-srv1/files/../../etc").status_code == 404
        assert c.post("/jobs", json={"source": "spotify", "id": "x"}).status_code == 400


def test_variants_render(env):
    from ksb_engine import media, variants
    tmp_path, wav = env
    song = tmp_path / "song"
    song.mkdir()
    media.to_opus(wav, song / "instrumental.ogg")
    media.to_opus(wav, song / "vocals.ogg")
    for rb in (True, False):
        variants._rubberband = rb if (rb is False or variants.has_rubberband()) else False
        res = variants.render(song, tmp_path / f"cache{rb}", 2, 0.9)
        d = tmp_path / f"cache{rb}" / res["key"]
        assert res["key"] == "s14_t090"
        dur = media.duration(d / "instrumental.ogg")
        assert abs(dur - 12 / 0.9) < 0.3, dur
    variants._rubberband = None


def test_collections_and_ksbc(env):
    tmp_path, wav = env
    eng = _engine(tmp_path, wav, None, FakeAligner())
    for vid in ("c1", "c2"):
        assert eng.run_job(eng.submit({"source": "youtube", "id": vid})).status == "done"
    lib = eng.library
    c = lib.collection_create("Natale", songs=["yt-c1"])
    assert lib.collection_create("natale", songs=["yt-c2"])["id"] == c["id"]  # stesso nome = stessa collezione
    lib.collection_update(c["id"], name="Natale 2026", remove=["yt-c1"])
    assert lib.collections()[0]["songs"] == ["yt-c2"] and lib.collections()[0]["name"] == "Natale 2026"
    lib.collection_update(c["id"], add=["yt-c1"])
    pkg = lib.export_collection(c["id"], tmp_path)
    assert pkg.suffix == ".ksbc"
    lib2 = Library(tmp_path / "lib-b")
    r = lib2.import_collection(pkg)
    assert set(r["songs"]) == {"yt-c1", "yt-c2"} and lib2.exists("yt-c1")
    assert lib2.collections()[0]["name"] == "Natale 2026"
    lib.delete("yt-c1")
    assert lib.collections()[0]["songs"] == ["yt-c2"]


def test_export_library_and_solo_canto(env, monkeypatch):
    tmp_path, wav = env
    eng = _engine(tmp_path, wav, None, FakeAligner())
    for vid in ("l1", "l2", "l3"):
        assert eng.run_job(eng.submit({"source": "youtube", "id": vid})).status == "done"
    lib = eng.library
    lib.collection_create("Da cantare da soli", songs=["yt-l1", "yt-l2"])
    lib.collection_create("Duetti", songs=["yt-l3"])
    pkg = lib.export_library(tmp_path)
    assert pkg.suffix == ".ksbc"
    # sul "Mac Intel": edizione per cantare
    monkeypatch.setenv("KSB_SOLO_CANTO", "1")
    from ksb_engine import hardware
    hw = hardware.detect()
    assert hw.can_prepare is False and hw.profile == "solo_canto"
    lib2 = Library(tmp_path / "lib-mac")
    r = lib2.import_collection(pkg)
    assert set(r["songs"]) == {"yt-l1", "yt-l2", "yt-l3"} and r["collection"] is None
    names = {c["name"]: c["songs"] for c in lib2.collections()}
    assert set(names["Da cantare da soli"]) == {"yt-l1", "yt-l2"} and names["Duetti"] == ["yt-l3"]
    # reimportare non duplica le raccolte
    lib2.import_collection(pkg)
    assert len(lib2.collections()) == 2
    # un brano non presente non si puo' preparare, uno gia' pronto si'
    eng.hw = hw
    assert eng.run_job(eng.submit({"source": "youtube", "id": "nuovo"})).status == "error"
    assert eng.run_job(eng.submit({"source": "youtube", "id": "l1"})).status == "done"


def test_dsp_presets():
    from ksb_engine import dsp
    sr = 48000
    t = np.arange(sr) / sr
    x = (0.3 * np.sin(2 * np.pi * 226 * t)).astype(np.float32)
    det = dsp.PitchDetector(sr)
    assert abs(det.detect(x[:2048]) - 226) < 1.5
    at = dsp.AutoTune(sr)
    at.set_scale(9, "minor")
    y = np.concatenate([at.process(x[i:i + 256]) for i in range(0, len(x) - 255, 256)])
    assert abs(dsp.PitchDetector(sr).detect(y[-2048:]) - 220) < 3
    for p in dsp.PRESETS:
        c = dsp.VoiceChain(sr)
        c.configure(preset=p, key_root=9, key_mode="minor")
        o = np.concatenate([c.process(x[i:i + 256]) for i in range(0, 4096, 256)])
        assert np.isfinite(o).all() and np.abs(o).max() <= 4


def test_audio_controller_null_device(tmp_path):
    sd = pytest.importorskip("sounddevice")
    if not any(d["max_output_channels"] for d in sd.query_devices()):
        pytest.skip("nessun dispositivo audio")
    from ksb_engine import media
    from ksb_engine.audio import AudioController
    wav = _click_track(tmp_path / "a.wav", secs=3)
    media.to_opus(wav, tmp_path / "i.ogg")
    media.to_opus(wav, tmp_path / "v.ogg")
    a = AudioController()
    try:
        assert a.call("devices")["outputs"]
        info = a.call("open", {"blocksize": 256})
        assert info["samplerate"] > 0
        assert abs(a.call("load", {"instrumental": str(tmp_path / "i.ogg"), "vocals": str(tmp_path / "v.ogg")})["duration"] - 3) < 0.1
        a.call("mic", {"on": True, "preset": "trap", "key_root": 0, "key_mode": "major"})
        a.call("seek", {"position": 1.5})
        assert abs(a.status()["position"] - 1.5) < 0.05
        with pytest.raises(RuntimeError):
            a.call("bogus")
    finally:
        a.shutdown()



def test_autotune_flattens_vibrato():
    """Con intensita' massima lo scarto dalla nota piu' vicina deve calare molto (effetto trap marcato)."""
    import math
    from ksb_engine import dsp
    sr = 48000
    t = np.arange(int(sr * 3)) / sr
    f = 200 * 2 ** ((t / 3) * 0.45) * 2 ** (0.4 / 12 * np.sin(2 * np.pi * 5.5 * t))
    ph = 2 * np.pi * np.cumsum(f) / sr
    x = (sum((0.5 / k) * np.sin(k * ph) for k in range(1, 12)) * 0.5).astype(np.float32)

    def dev(y):
        d = dsp.PitchDetector(sr, win=1024, fmin=90)
        out = []
        for i in range(4096, len(y), 512):
            f0 = d.detect(y[i - 1024:i])
            if f0 > 0:
                m = 69 + 12 * math.log2(f0 / 440)
                out.append(abs(m - round(m)) * 100)
        return float(np.mean(out))

    c = dsp.VoiceChain(sr)
    c.configure(preset="trap", params={"autotune": 1.0, "scala": "cromatica", "doppia": 0, "saturazione": 0, "aria": 0},
                echo=0, reverb=0)
    y = np.concatenate([c.process(x[i:i + 128]) for i in range(0, len(x) - 127, 128)])
    assert dev(y) < dev(x) * 0.35


def test_click_delay_measure():
    from ksb_engine.audio import find_click_delay
    sr = 48000
    rng = np.random.default_rng(1)
    starts = [int(sr * (0.3 + 0.45 * i)) for i in range(6)]
    rec = (rng.standard_normal(int(sr * 3.2)) * 0.003).astype(np.float32)
    lag = int(0.037 * sr)
    for s0 in starts:
        rec[s0 + lag:s0 + lag + 150] += 0.3 * np.sin(np.arange(150) / 3)
    r = find_click_delay(rec, starts, sr)
    assert abs(r["roundtrip_ms"] - 37) < 2


def test_autotune_trap_low_latency_and_clean():
    """Autotune nuovo: ritardo di circa un periodo (non 10 ms fissi) e niente effetto 'metallico' di serie."""
    from ksb_engine import dsp
    sr = 48000
    t = np.arange(sr) / sr
    x = (sum(np.sin(2 * np.pi * k * 214 * t) / k for k in range(1, 15)) * 0.2).astype(np.float32)   # La un po' calante
    c = dsp.VoiceChain(sr)
    c.configure(preset="trap", echo=0, reverb=0, key_root=9, key_mode="minor")
    y = np.concatenate([c.process(x[i:i + 128]) for i in range(0, len(x) - 127, 128)])
    assert c.latency < 0.007
    assert "metallico" not in dsp.PRESETS["trap"]["params"]
    f = dsp.PitchDetector(sr).detect(y[-4096:])
    assert abs(1200 * np.log2(f / 220)) < 8          # portata sul La (220 Hz)


def test_trap_old_settings_still_work():
    """Le impostazioni salvate con la versione precedente ("intensita") non devono rompere niente."""
    from ksb_engine import dsp
    c = dsp.VoiceChain(48000)
    c.configure(preset="trap", params={"intensita": 0.5, "metallico": 0.8})
    assert c.autotune.amount == 0.5


def test_take_record_and_play_with_fx():
    import threading
    from ksb_engine import audio, dsp
    w = audio._AudioWorker.__new__(audio._AudioWorker)
    w.sr, w.lock, w.VoiceChain, w.g_mic = 48000, threading.Lock(), dsp.VoiceChain, 1.0
    w.rec = w.take = w.take_play = None
    w.in_stream, w.duplex = object(), False
    w.chain_cfg = {"preset": "trap", "echo": 0.2, "reverb": 0.2, "key_root": 0, "key_mode": "major", "direct_monitor": True}
    st = w.take_cmd({"action": "rec", "seconds": 2})
    assert st["recording"]
    t = np.arange(len(w.rec["buf"])) / 48000
    w.rec["buf"][:] = 0.3 * np.sin(2 * np.pi * 250 * t)
    w.take, w.rec = w.rec["buf"], None
    st = w.take_cmd({"action": "play", "fx": True})
    assert st["playing"] and np.isfinite(w.take_play["sig"]).all() and np.abs(w.take_play["sig"]).max() <= 0.91


# ----------------------------------------------------------------------------- canzoni consigliate

def test_wishlist_builtin_list():
    from ksb_engine.wishlist import Wishlist
    w = Wishlist()
    songs = w.data["songs"]
    assert len(songs) == 515
    assert sum(s["list"] == "duetti" for s in songs) == 105
    assert sum(s["list"] == "bambini" for s in songs) == 86
    assert len({s["key"] for s in songs}) == len(songs)
    assert not any("Vasco" in s["artist"] for s in songs)
    assert set(w.data["lists"]) == {"solo", "duetti", "bambini"}


def test_wishlist_pick_best_avoids_covers_and_live():
    from ksb_engine.wishlist import pick_best
    res = [
        {"id": "k", "title": "Albachiara KARAOKE (base musicale)", "channel": "Karaoke Italia", "duration": 250},
        {"id": "l", "title": "Vasco Rossi - Albachiara (Live Modena Park)", "channel": "Vasco Rossi", "duration": 300},
        {"id": "o", "title": "Albachiara (Remastered)", "channel": "Vasco Rossi - Topic", "duration": 215},
        {"id": "x", "title": "Albachiara 1 ora di fila", "channel": "boh", "duration": 3600},
    ]
    assert pick_best(res, "Albachiara", "Vasco Rossi")["id"] == "o"
    assert pick_best([{"id": "z", "title": "Ricetta della pasta", "channel": "Cucina", "duration": 300}],
                     "Albachiara", "Vasco Rossi") is None


def test_pipeline_from_wishlist_goes_into_collection(env):
    tmp_path, wav = env
    lyr = LyricsResult(lines=["Respiri piano per non far rumore"], synced=[(1.0, "Respiri piano per non far rumore")],
                       source="lrclib-synced", lrclib_id=2)

    class Src(FakeSources):
        def youtube_search(self, q, limit=12):
            return [{"id": "kar", "title": "Emozioni karaoke", "channel": "Karaoke", "duration": 250},
                    {"id": "abc123", "title": "Lucio Battisti - Emozioni", "channel": "Lucio Battisti - Topic", "duration": 215}]
    eng = _engine(tmp_path, wav, lyr, FakeAligner())
    eng._components["sources"] = Src(wav)
    key = next(s["key"] for s in eng.wishlist.data["songs"] if s["title"] == "Emozioni")
    job = eng.run_job(eng.submit(eng.wishlist.request_for(key)))
    assert job.status == "done", job.error
    assert job.song_id == "yt-abc123"
    listing = eng.wishlist.listing(eng.library, eng.jobs())
    item = next(s for s in listing["songs"] if s["key"] == key)
    assert item["status"] == "ready" and item["song_id"] == "yt-abc123"
    coll = next(c for c in eng.library.collections() if c["name"] == "Da cantare da soli")
    assert "yt-abc123" in coll["songs"]


def test_melodia_per_autotune(tmp_path):
    """La melodia dell'originale si calcola in preparazione; dal vivo l'autotune porta chi canta
    sulla nota giusta anche quando e' stonato di quasi mezzo tono (la sola scala sbaglierebbe)."""
    import soundfile as sf
    from ksb_engine import dsp
    from ksb_engine.analysis import melody_of_file
    sr = 44100
    notes = [57, 59, 60, 62, 64, 62]
    t = np.arange(int(sr * 0.8 * len(notes))) / sr
    f = np.zeros_like(t)
    for k, n in enumerate(notes):
        m = (t >= k * 0.8) & (t < (k + 1) * 0.8)
        f[m] = 440 * 2 ** ((n - 69) / 12)
    ph = np.cumsum(2 * np.pi * f / sr)
    clean = (0.3 * np.sin(ph) + 0.1 * np.sin(2 * ph)).astype(np.float32)
    sf.write(tmp_path / "voce.wav", clean, sr)
    mel = melody_of_file(tmp_path / "voce.wav")
    m = np.array(mel["m"])
    for k, n in enumerate(notes):
        assert abs(np.median(m[k * 40 + 8:k * 40 + 32]) / 10 - n) < 0.3
    # chi canta: stonato di -0.65 / +0.6 semitoni, alternati
    f2 = np.zeros_like(t)
    for k, n in enumerate(notes):
        mm = (t >= k * 0.8) & (t < (k + 1) * 0.8)
        f2[mm] = 440 * 2 ** ((n + (-0.65 if k % 2 == 0 else 0.6) - 69) / 12)
    x = (0.3 * np.sin(np.cumsum(2 * np.pi * f2 / sr))).astype(np.float32)

    def picks(use):
        at = dsp.AutoTune(sr)
        at.set_scale(9, "minor")
        if use:
            at.set_melody(mel["m"], mel["hop"])
        out = []
        for i in range(0, len(x) - 128, 128):
            at.song_t = i / sr
            at.process(x[i:i + 128])
            out.append(at.note)
        good = 0
        for k, n in enumerate(notes):
            seg = out[int((k * 0.8 + 0.15) * sr / 128):int(((k + 1) * 0.8 - 0.05) * sr / 128)]
            good += sum(1 for p in seg if p == n) / len(seg)
        return good / len(notes)
    assert picks(True) > 0.85 and picks(True) > picks(False) + 0.25


def test_library_list_cache_follows_changes(tmp_path):
    from ksb_engine.library import Library
    lib = Library(tmp_path / "lib")
    lib.write_meta("a1", {"title": "Uno", "status": "ready"})
    assert [m["title"] for m in lib.list()] == ["Uno"]
    lib.list()[0]["title"] = "rovinato"                  # le copie non toccano la cache
    assert lib.list()[0]["title"] == "Uno"
    lib.write_meta("a1", {"title": "Uno bis"})
    assert lib.list()[0]["title"] == "Uno bis"
    lib.write_meta("b2", {"title": "Due", "status": "ready"})
    assert len(lib.list()) == 2
    lib.delete("a1")
    assert [m["id"] for m in lib.list()] == ["b2"]

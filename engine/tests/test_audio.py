import numpy as np


def test_scan_inputs_finds_the_loud_device(monkeypatch):
    """«Trova il microfono»: tra piu' ingressi sceglie quello che riceve suono e il suo canale."""
    import numpy as np
    from ksb_engine import audio

    class FakeStream:
        def __init__(self, device, channels, samplerate, dtype, callback, **kw):
            self.dev, self.ch, self.cb = device, channels, callback
        def start(self):
            data = np.zeros((256, self.ch), dtype=np.float32)
            if self.dev == 2:
                data[:, 1] = 0.3          # il ricevitore sul canale 2
            self.cb(data, 256, None, None)
        def stop(self): pass
        def close(self): pass

    class FakeSD:
        InputStream = FakeStream
        def query_devices(self, i):
            return {"max_input_channels": 2, "default_samplerate": 48000}

    w = audio._AudioWorker.__new__(audio._AudioWorker)
    w.sd, w.out_stream, w.in_stream, w.cfg = FakeSD(), None, None, {}
    r = w.scan_inputs([1, 2], seconds=0.5)
    assert r["levels"][2]["db"] > -12 and r["levels"][2]["channel"] == 2
    assert r["levels"][1]["db"] < -100


def _fake_worker():
    import threading
    from ksb_engine import audio, dsp
    w = audio._AudioWorker.__new__(audio._AudioWorker)
    w.state = [0.0] * audio.STATE_LEN
    w.sr, w.lock, w.ring_lock = 48000, threading.Lock(), threading.Lock()
    w.tone = w.meas = w.meas_music = w.rec = w.take = w.take_play = None
    w.mic_clock, w.mic_on, w.chain = 0, True, dsp.VoiceChain(48000)
    w.g_inst = w.g_voc = w.g_mic = w.g_master = 1.0
    w.playing, w.pos = True, 0
    w.inst = np.full((48000, 2), 0.25, dtype=np.float32)
    w.voc = np.zeros((48000, 2), dtype=np.float32)
    w._throttle = False
    return w


def test_split_outputs_music_and_voice():
    """Con l'uscita musica separata: il brano va solo li', la voce solo sull'uscita principale."""
    w = _fake_worker()
    w.music_stream = object()
    voice_out = w._mix(256, np.full(256, 0.2, dtype=np.float32))
    music = np.zeros((256, 2), dtype=np.float32)
    w._cb_music(music, 256, None, None)
    assert abs(float(music.mean()) - 0.25) < 1e-6          # solo il brano
    assert w.pos == 256                                       # il brano avanza col suo orologio
    w2 = _fake_worker(); w2.music_stream = object(); w2.mic_on = False
    silent = w2._mix(256, np.zeros(256, dtype=np.float32))
    assert float(np.abs(silent).max()) == 0.0                # niente brano sull'uscita della voce


def test_measure_music_timeline():
    """La misura dell'uscita musica usa il conteggio dei campioni del microfono come orologio comune."""
    w = _fake_worker()
    w.music_stream = object(); w.mic_on = False; w.playing = False
    emit = np.zeros(48000, dtype=np.float32); emit[1000:1100] = 0.5
    w.meas_music = {"emit": emit, "rec": np.zeros(60000, dtype=np.float32), "pos": 0, "start": None}
    delay = 9000      # 187.5 ms: soundbar lenta
    played = []
    for _ in range(0, 48000 + 12000, 500):
        out = np.zeros((500, 2), dtype=np.float32)
        w._cb_music(out, 500, None, None)
        played.append(out[:, 0].copy())
        heard = np.concatenate(played)
        start = w.mic_clock
        mic = np.zeros(500, dtype=np.float32)
        idx = np.arange(start, start + 500) - delay
        ok = (idx >= 0) & (idx < len(heard))
        mic[ok] = heard[idx[ok]]
        w._mix(500, mic)
    hit = np.where(np.abs(w.meas_music["rec"]) > 0.25)[0][0]
    assert abs((hit - 1000) - delay) <= 500


def test_auto_channel_follows_the_signal():
    """Microfono del PC con il segnale solo sul canale 1 (o solo sul 2): il canale si sceglie da solo."""
    w = _fake_worker()
    w.mic_auto, w.mic_ch, w.mic_pick = True, 1, 0
    data = np.zeros((256, 2), dtype=np.float32); data[:, 1] = 0.3
    assert np.allclose(w._pick_mic(data), 0.3)
    data2 = np.zeros((256, 2), dtype=np.float32)
    w._pick_mic(data2)
    assert w.state[audio_mod().S_MIC_SIL] == 1         # silenzio esatto: Windows blocca il microfono


def audio_mod():
    from ksb_engine import audio
    return audio


def test_input_fallback_to_other_driver():
    """Se il microfono non si apre con un driver, si prova lo stesso microfono con un altro."""
    from ksb_engine import audio
    w = audio._AudioWorker.__new__(audio._AudioWorker)

    class SD:
        def query_devices(self, i=None):
            devs = [{"name": "Microfono (Realtek(R) Audio)", "max_input_channels": 2, "hostapi": 0},
                    {"name": "Microfono (Realtek(R) Audio)", "max_input_channels": 2, "hostapi": 1},
                    {"name": "Altoparlanti (Realtek(R) Audio)", "max_input_channels": 0, "hostapi": 1}]
            return devs if i is None else devs[i]
        def query_hostapis(self, i=None):
            a = [{"name": "Windows WDM-KS"}, {"name": "Windows WASAPI"}]
            return a if i is None else a[i]
    w.sd = SD()
    assert w._alt_input(0, {0}) == 1
    assert w._alt_input(1, {0, 1}) is None


def test_input_heartbeat_and_heard_flag():
    """Il battito dell'ingresso permette di capire se il driver ha smesso di mandare il microfono."""
    import time
    from ksb_engine import audio
    w = _fake_worker(); w.mic_auto, w.mic_ch, w.mic_pick = True, 0, 0
    data = np.zeros((128, 2), dtype=np.float32); data[:, 0] = 0.2
    w._pick_mic(data)
    assert w.state[audio.S_MIC_HEARD] == 1 and time.monotonic() - w.state[audio.S_IN_BEAT] < 1
    w._pick_mic(np.zeros((128, 2), dtype=np.float32))
    assert w.state[audio.S_MIC_SIL] == 1 and w.state[audio.S_MIC_HEARD] == 1   # ha funzionato e poi si e' fermato


def test_mac_core_audio_separate_streams_native_rate():
    """Mac: ingresso e uscita integrati sono due dispositivi -> due flussi (niente duplex di PortAudio),
    frequenza della scheda (niente conversione) e buffer regolabile; se la scheda rifiuta, si riapre normale."""
    from ksb_engine import audio, dsp
    opened = []

    class St:
        def __init__(self, kind, **kw):
            self.kind, self.kw, self.latency = kind, kw, 0.004
            if kw.get("extra_settings") is not None and SD.refuse:
                raise RuntimeError("buffer rifiutato")
            opened.append(self)
        def start(self): pass
        def stop(self): pass
        def close(self): pass

    class CAS:
        def __init__(self, **kw): self.kw = kw

    class SD:
        refuse = False
        CoreAudioSettings = CAS
        default = type("D", (), {"device": (1, 0)})
        def query_devices(self, i=None):
            d = [{"name": "Ingresso linea", "max_input_channels": 2, "max_output_channels": 0, "hostapi": 0, "default_samplerate": 44100.0},
                 {"name": "Cuffie", "max_input_channels": 0, "max_output_channels": 2, "hostapi": 0, "default_samplerate": 44100.0}]
            return d if i is None else d[i]
        def query_hostapis(self, i=None):
            a = [{"name": "Core Audio"}]
            return a if i is None else a[i]
        def Stream(self, **kw): return St("duplex", **kw)
        def OutputStream(self, **kw): return St("out", **kw)
        def InputStream(self, **kw): return St("in", **kw)

    w = audio._AudioWorker.__new__(audio._AudioWorker)
    w.sd = SD()
    w.state = [0.0] * audio.STATE_LEN
    w.out_stream = w.in_stream = w.music_stream = None
    w.VoiceChain = dsp.VoiceChain
    w.chain_cfg = {}
    try:
        w.open_streams({"output": 1, "input": 0, "blocksize": 128})
    except Exception:
        pass   # basta vedere come sono stati aperti i flussi
    kinds = [s.kind for s in opened]
    assert "duplex" not in kinds and kinds[:2] == ["out", "in"]
    assert opened[0].kw["samplerate"] == 44100
    assert isinstance(opened[0].kw["extra_settings"], CAS) and opened[0].kw["extra_settings"].kw["change_device_parameters"]
    opened.clear(); SD.refuse = True
    try:
        w.open_streams({"output": 1, "input": 0, "blocksize": 128})
    except Exception:
        pass
    assert [s.kind for s in opened][:2] == ["out", "in"] and opened[0].kw["extra_settings"] is None


def test_base_volume_does_not_touch_the_voice():
    """Abbassare la base (volume generale) abbassa solo il brano, non il microfono."""
    mic = np.full(256, 0.2, dtype=np.float32)
    a = _fake_worker(); a.music_stream = None; a.g_master = 1.0
    out_full = a._mix(256, mic.copy())
    b = _fake_worker(); b.music_stream = None; b.g_master = 0.0
    out_zero = b._mix(256, mic.copy())
    c = _fake_worker(); c.music_stream = None; c.g_master = 0.0; c.mic_on = False
    assert float(np.abs(c._mix(256, mic.copy())).max()) == 0.0      # base a zero: brano muto
    voice_only = out_zero
    assert float(np.abs(voice_only).max()) > 0.01                     # ...ma la voce si sente
    assert abs(float((out_full - voice_only).mean()) - 0.25) < 1e-3   # la differenza e' solo il brano


def test_slow_computer_switches_effects_to_light():
    """Se gli effetti si mangiano troppo tempo (computer lento) si passa alla versione leggera."""
    import time as _t
    from ksb_engine import audio
    w = _fake_worker(); w.music_stream = None

    class SlowChain:
        light = False
        latency = 0.0
        def process(self, x):
            _t.sleep(len(x) / 48000 * 0.8)     # 80% del tempo disponibile
            return x
    w.chain = SlowChain()
    for _ in range(120):
        w._mix(256, np.full(256, 0.1, dtype=np.float32))
    assert w.state[audio.S_FX_LIGHT] == 1
    w._mix(256, np.full(256, 0.1, dtype=np.float32))
    assert w.chain.light is True


def test_light_chain_skips_doubler():
    from ksb_engine import dsp
    sr = 44100
    t = np.arange(sr) / sr
    x = (0.3 * np.sin(2 * np.pi * 220 * t)).astype(np.float32)
    ch = dsp.VoiceChain(sr); ch.configure(preset="trap")
    ch.light = True
    called = []
    orig = ch.double.process
    ch.double.process = lambda *a: (called.append(1), orig(*a))[1]
    for i in range(0, sr // 2, 128):
        ch.process(x[i:i + 128])
    assert not called

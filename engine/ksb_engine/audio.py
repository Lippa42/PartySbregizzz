"""Motore audio nativo a bassa latenza, in un processo separato (niente blocchi dal GIL
mentre il motore principale separa o trascrive).

Riproduce base + voce guida e passa il microfono attraverso gli effetti, tutto nello
stesso flusso: ASIO (es. Scarlett, ritardo minimo) oppure WASAPI/MME (casse, TV HDMI...).

Il processo principale parla con questo tramite due code (comandi/risposte) e un
array condiviso con lo stato (posizione, latenze, livello mic).
"""
from __future__ import annotations

import logging
import multiprocessing as mp
import os
import queue
import subprocess
import sys
import threading
import time
import traceback
from collections import deque

import numpy as np

# indici dell'array di stato condiviso
S_POS, S_SR, S_PLAYING, S_OUT_LAT, S_IN_LAT, S_MIC_LVL, S_MIC_ON, S_XRUNS, S_ENDED, S_LOADED, S_BLOCK, S_FX_LAT, S_STAMP, S_DUR, S_MUSIC_LAT, S_MIC_SIL, S_IN_BEAT, S_MIC_HEARD, S_DSP_LOAD, S_FX_LIGHT, S_CLIPS, S_HEADROOM = range(22)
STATE_LEN = 22

log = logging.getLogger("ksb.audio")


def _wasapi(sd, exclusive: bool):
    """In modalita' condivisa Windows accetta solo la frequenza impostata nel Pannello audio (spesso 44100 Hz
    per i microfoni Realtek): con auto_convert ci pensa Windows a convertire, come fanno le altre app."""
    try:
        return sd.WasapiSettings(exclusive=exclusive, auto_convert=not exclusive)
    except TypeError:                     # sounddevice vecchio
        return sd.WasapiSettings(exclusive=exclusive)


def _coreaudio(sd):
    """Mac: lascia che PortAudio regoli il buffer della scheda (altrimenti macOS ne tiene uno grande)
    e, se mai servisse convertire la frequenza, usa il convertitore piu' rapido."""
    try:
        return sd.CoreAudioSettings(change_device_parameters=True, conversion_quality="min")
    except Exception:
        return None


def find_click_delay(rec: np.ndarray, starts: list[int], sr: int, window: float = 0.4) -> dict:
    env = np.abs(rec)
    if env.max() < 0.01:
        raise RuntimeError("il microfono non ha sentito i clic: alza il volume o avvicina il microfono alle casse")
    thr = max(0.3 * env.max(), 4 * float(np.median(env)) + 1e-4)
    delays = []
    for s0 in starts:
        hit = np.where(env[s0:s0 + int(window * sr)] > thr)[0]
        if len(hit):
            delays.append(hit[0] / sr)
    if len(delays) < 3:
        raise RuntimeError("misura non affidabile: troppo rumore o clic non sentiti")
    d = float(np.median(delays))
    return {"roundtrip_ms": round(d * 1000, 1), "samples": len(delays),
            "spread_ms": round((max(delays) - min(delays)) * 1000, 1)}


# =============================================================================== processo figlio
class _AudioWorker:
    def __init__(self, cmd_q, res_q, state):
        self.cmd_q, self.res_q, self.state = cmd_q, res_q, state
        if sys.platform == "win32":
            os.environ.setdefault("SD_ENABLE_ASIO", "1")
        if sys.platform.startswith("linux"):
            # PipeWire (Linux Mint 22): blocchi piccoli per la voce. Vale per i client ALSA "pipewire"/"default"
            os.environ.setdefault("PIPEWIRE_LATENCY", "128/48000")
            os.environ.setdefault("PULSE_LATENCY_MSEC", "5")
        import sounddevice as sd  # importato qui: la variabile ASIO va impostata prima
        self.sd = sd
        from .dsp import VoiceChain
        self.VoiceChain = VoiceChain
        self.ffmpeg = os.environ.get("KSB_FFMPEG", "ffmpeg")
        self.out_stream = None
        self.in_stream = None
        self.duplex = False
        self.cfg = {}
        self.sr = 48000
        self.inst = None
        self.voc = None
        self.pos = 0
        self.playing = False
        self.g_inst, self.g_voc, self.g_master, self.g_mic = 0.9, 0.0, 1.0, 1.0
        self.mic_on = False
        self.mic_ch = 0
        self.chain = None
        self.chain_cfg = {}
        self.music_stream = None    # uscita separata per la musica (es. soundbar), la voce resta sull'uscita principale
        self.mic_clock = 0          # campioni di microfono letti: orologio comune per misurare l'uscita musica
        self.meas_music = None
        self.ring = deque()
        self.ring_lock = threading.Lock()
        self.lock = threading.Lock()
        self._loaded_sr = None
        self._paths = None
        self.meas = None
        self.tone = None
        self.rec = None           # registrazione di prova in corso (voce senza effetti)
        self.take = None          # ultima registrazione di prova
        self.take_play = None     # riascolto in corso

    # ------------------------------------------------------------------ dispositivi
    API_RANK = {"ASIO": 0, "Windows WASAPI": 1, "Windows WDM-KS": 2, "Windows DirectSound": 3, "MME": 4,
                "JACK Audio Connection Kit": 1, "ALSA": 2}
    API_NOTE = {"ASIO": "consigliato, ritardo minimo", "Windows WASAPI": "buono", "Windows WDM-KS": "avanzato",
                "Windows DirectSound": "alta latenza", "MME": "alta latenza, sconsigliato",
                "JACK Audio Connection Kit": "PipeWire (JACK), ritardo minimo", "ALSA": ""}

    @staticmethod
    def _linux_rank(name: str, api: str) -> tuple[int, str]:
        """Linux: PipeWire per primo (gli altri suoni del programma continuano a funzionare);
        le schede "hw:" dirette sono esclusive: bloccano tutto il resto."""
        n = name.lower()
        if api == "ALSA":
            if n.startswith("pipewire"):
                return 0, "PipeWire, consigliato (bassa latenza)"
            if n in ("default", "pulse", "sysdefault"):
                return 1, "predefinito del sistema"
            if "(hw:" in n:
                return 4, "diretto ed esclusivo: blocca gli altri suoni"
            return 5, ""
        return 3, ""


    def devices(self):
        sd = self.sd
        apis = sd.query_hostapis()
        out = {"inputs": [], "outputs": [], "default_output": None, "default_input": None}
        try:
            di, do = sd.default.device
            out["default_input"], out["default_output"] = int(di), int(do)
        except Exception:
            pass
        for i, d in enumerate(sd.query_devices()):
            api = apis[d["hostapi"]]["name"]
            rank, note = (self._linux_rank(d["name"], api) if sys.platform.startswith("linux") and api == "ALSA"
                          else (self.API_RANK.get(api, 5), self.API_NOTE.get(api, "")))
            item = {"id": i, "name": d["name"], "api": api, "sr": d["default_samplerate"],
                    "rank": rank, "note": note,
                    "lat_low": d["default_low_output_latency"] if d["max_output_channels"] else d["default_low_input_latency"]}
            if d["max_output_channels"] >= 1:
                out["outputs"].append(dict(item, channels=d["max_output_channels"]))
            if d["max_input_channels"] >= 1:
                out["inputs"].append(dict(item, channels=d["max_input_channels"]))
        for k in ("inputs", "outputs"):
            out[k].sort(key=lambda d: (d["rank"], d["name"].lower()))
        names = " ".join(d["name"].lower() for d in out["inputs"] + out["outputs"])
        has_asio_focus = any(d["api"] == "ASIO" and ("focusrite" in d["name"].lower() or "scarlett" in d["name"].lower())
                             for d in out["outputs"])
        out["focusrite_no_asio"] = ("focusrite" in names or "scarlett" in names) and not has_asio_focus and sys.platform == "win32"
        out["asio_available"] = any(d["api"] == "ASIO" for d in out["outputs"])
        return out

    # ------------------------------------------------------------------ flussi
    def _alt_input(self, dev, tried):
        """Stesso microfono visto da un altro driver di Windows (WASAPI, MME, DirectSound, WDM-KS)."""
        sd = self.sd
        name = sd.query_devices(dev)["name"].lower()
        apis = sd.query_hostapis()
        order = ["Windows WASAPI", "MME", "Windows DirectSound", "Windows WDM-KS"]
        cands = []
        for i, d in enumerate(sd.query_devices()):
            if i in tried or d["max_input_channels"] < 1:
                continue
            n = d["name"].lower()
            if n[:28] == name[:28] or name.startswith(n[:28]) or n.startswith(name[:28]):
                api = apis[d["hostapi"]]["name"]
                cands.append((order.index(api) if api in order else 9, i))
        return min(cands)[1] if cands else None

    def close_streams(self):
        for s in (self.out_stream, self.in_stream, getattr(self, "music_stream", None)):
            if s is not None:
                try:
                    s.stop(); s.close()
                except Exception:
                    pass
        self.out_stream = self.in_stream = self.music_stream = None

    def open_streams(self, cfg):
        sd = self.sd
        self.close_streams()
        self.cfg = dict(cfg)
        out_dev = cfg.get("output")
        in_dev = cfg.get("input")
        block = int(cfg.get("blocksize") or 256)
        # input_channel 0 = automatico: si usa il canale che riceve davvero il segnale
        self.mic_auto = not cfg.get("input_channel_manual")
        self.mic_ch = max(0, int(cfg.get("input_channel") or 1) - 1)
        self.mic_pick = 0
        apis = sd.query_hostapis()
        dev_out = sd.query_devices(out_dev if out_dev is not None else sd.default.device[1])
        api_name = apis[dev_out["hostapi"]]["name"]
        mac = "Core Audio" in api_name
        # ASIO e Mac: si usa la frequenza della scheda (sul Mac una frequenza diversa = conversione = ritardo)
        sr = int(cfg.get("samplerate") or (dev_out["default_samplerate"] if ("ASIO" in api_name or mac) else 48000) or 48000)
        ex_out = bool(cfg.get("exclusive_out", cfg.get("exclusive")))
        ex_in = bool(cfg.get("exclusive_in", cfg.get("exclusive")))
        in_api = apis[sd.query_devices(in_dev)["hostapi"]]["name"] if in_dev is not None else ""
        extra_out = _wasapi(sd, ex_out) if "WASAPI" in api_name else (_coreaudio(sd) if mac and not cfg.get("_no_ca") else None)
        extra_in = _wasapi(sd, ex_in) if "WASAPI" in in_api else (_coreaudio(sd) if "Core Audio" in in_api and not cfg.get("_no_ca") else None)
        out_ch = min(2, dev_out["max_output_channels"])

        def want_lat(api):
            # MME e DirectSound non scendono comunque: per loro "low" (circa 90 ms, da evitare).
            # ASIO, WDM-KS e WASAPI (anche condiviso) accettano una latenza piccola: si chiede il minimo.
            return "low" if ("MME" in api or "DirectSound" in api) else max(block / sr, 0.003)
        lat = want_lat(api_name)
        lat_in = want_lat(in_api) if in_dev is not None else lat
        same_api = in_dev is not None and in_api == api_name
        # Sul Mac ingresso e uscita integrati sono due dispositivi distinti: il duplex di PortAudio tra due
        # dispositivi aggiunge un grosso buffer di raccordo, meglio due flussi separati
        self.duplex = in_dev is not None and (in_dev == out_dev or (same_api and "ASIO" not in api_name and not mac
                                                                    and cfg.get("duplex", True)))
        try:
            if self.duplex:
                dev_in = sd.query_devices(in_dev)
                in_ch = min(dev_in["max_input_channels"], 2 if self.mic_auto else self.mic_ch + 1)
                self.out_stream = sd.Stream(device=(in_dev, out_dev), samplerate=sr, blocksize=block,
                                            channels=(in_ch, out_ch), dtype="float32", latency=(lat_in, lat),
                                            callback=self._cb_duplex,
                                            extra_settings=(extra_in, extra_out) if extra_out else None)
            else:
                self.out_stream = sd.OutputStream(device=out_dev, samplerate=sr, blocksize=block, channels=out_ch,
                                                  dtype="float32", latency=lat, callback=self._cb_out,
                                                  extra_settings=extra_out)
                if in_dev is not None:
                    dev_in = sd.query_devices(in_dev)
                    in_ch = min(dev_in["max_input_channels"], 2 if self.mic_auto else self.mic_ch + 1)
                    self.in_stream = sd.InputStream(device=in_dev, samplerate=sr, blocksize=block, channels=in_ch,
                                                    dtype="float32", latency=lat_in, callback=self._cb_in,
                                                    extra_settings=extra_in)
            mdev = cfg.get("music_output")
            if mdev is not None and mdev != out_dev:
                dm = sd.query_devices(mdev)
                m_api = apis[dm["hostapi"]]["name"]
                ex_m = bool(cfg.get("exclusive_music", False))
                self.music_stream = sd.OutputStream(device=mdev, samplerate=sr, blocksize=block,
                                                    channels=min(2, dm["max_output_channels"]), dtype="float32",
                                                    latency=want_lat(m_api), callback=self._cb_music,
                                                    extra_settings=_wasapi(sd, ex_m) if "WASAPI" in m_api else None)
        except Exception:
            self.close_streams()
            if (extra_out is not None or extra_in is not None) and ("Core Audio" in api_name or "Core Audio" in in_api) \
                    and not cfg.get("_no_ca"):
                # la scheda non accetta di cambiare buffer: si apre con le impostazioni normali
                return self.open_streams(dict(cfg, _no_ca=True))
            if self.duplex and in_dev != out_dev:
                # duplex tra due dispositivi non supportato: flussi separati
                return self.open_streams(dict(cfg, duplex=False))
            if ex_out or ex_in:
                # modalita' esclusiva rifiutata (dispositivo occupato da un'altra app): si riprova condivisa
                return self.open_streams(dict(cfg, exclusive=False, exclusive_in=False, exclusive_out=False, _fell_back=True))
            if in_dev is not None:
                tried = set(cfg.get("_tried_in", [])) | {in_dev}
                alt = self._alt_input(in_dev, tried)
                if alt is not None:
                    return self.open_streams(dict(cfg, input=alt, duplex=False, _tried_in=list(tried),
                                                  _in_note=cfg.get("_in_note") or "microfono aperto con un altro driver"))
                # nessun driver apre il microfono: si parte almeno con la musica e si spiega il perche'
                err = traceback.format_exc().strip().splitlines()[-1]
                res = self.open_streams(dict(cfg, input=None, _tried_in=[]))
                res["input_error"] = err
                return res
            raise
        self.sr = sr
        self.chain = self.VoiceChain(sr)
        self.chain.configure(**self.chain_cfg)
        self.out_stream.start()
        if self.in_stream:
            self.in_stream.start()
        if self.music_stream:
            self.music_stream.start()
        lat = self.out_stream.latency
        out_lat = lat[1] if isinstance(lat, (tuple, list)) else lat
        in_lat = (lat[0] if isinstance(lat, (tuple, list)) else (self.in_stream.latency if self.in_stream else 0.0))
        st = self.state
        st[S_SR], st[S_OUT_LAT], st[S_IN_LAT], st[S_BLOCK] = sr, out_lat, in_lat, block
        st[S_IN_BEAT] = time.monotonic() if in_dev is not None else 0.0
        st[S_MIC_SIL] = 0
        st[S_DSP_LOAD] = 0
        # computer lento (Mac Intel): effetti sempre in versione leggera, senza voce doppia/armonia
        st[S_FX_LIGHT] = 1 if os.environ.get("KSB_LOWPOWER") == "1" else 0
        music_lat = self.music_stream.latency if self.music_stream else out_lat
        # ritardo misurato dell'uscita musica (soundbar/TV compresi): serve a spostare il testo
        extra = cfg.get("music_latency_ms")
        st[S_MUSIC_LAT] = float(extra) / 1000 if extra else music_lat
        st[S_FX_LAT] = self.chain.latency
        if self.inst is not None and self._loaded_sr != sr:
            self._reload()
        def api_of(stream_dev, excl):
            a = apis[sd.query_devices(stream_dev)["hostapi"]]["name"].replace("Windows ", "")
            return a + (" esclusivo" if excl and a == "WASAPI" else "")
        lat_now = self.out_stream.latency
        ex_used = bool(self.cfg.get("exclusive_out", self.cfg.get("exclusive")))
        return {"samplerate": sr, "output_latency": out_lat, "input_latency": in_lat, "blocksize": block,
                "api": api_name, "duplex": self.duplex,
                "out_api": api_of(out_dev if out_dev is not None else sd.default.device[1], ex_used),
                "in_api": api_of(in_dev, bool(self.cfg.get("exclusive_in", self.cfg.get("exclusive")))) if in_dev is not None else None,
                "music_api": api_of(cfg["music_output"], bool(cfg.get("exclusive_music"))) if self.music_stream else None,
                "music_latency": st[S_MUSIC_LAT], "split": self.music_stream is not None,
                "exclusive_fallback": bool(cfg.get("_fell_back")),
                "input_note": cfg.get("_in_note"), "input_used": in_dev}

    # ------------------------------------------------------------------ callback
    def _mix(self, frames, mic):
        out = np.zeros((frames, 2), dtype=np.float32)
        st = self.state
        tn = self.tone
        if tn is not None:
            p = tn["pos"]
            k = min(frames, len(tn["sig"]) - p)
            if k > 0:
                out[:k] += tn["sig"][p:p + k, None]
                tn["pos"] = p + k
            else:
                self.tone = None
        m = self.meas
        if m is not None and m["pos"] < len(m["emit"]):
            p = m["pos"]
            k = min(frames, len(m["emit"]) - p)
            out[:k] += m["emit"][p:p + k, None]
            if mic is not None:
                m["rec"][p:p + k] = mic[:k]
            m["pos"] = p + k
        if self.playing and self.inst is not None and self.music_stream is None:
            p = self.pos
            n = min(frames, len(self.inst) - p)
            if n > 0:
                # il volume generale riguarda solo il brano: la voce ha il suo volume (g_mic)
                out[:n] = self.inst[p:p + n] * (self.g_inst * self.g_master)
                if self.g_voc > 0.001:
                    out[:n] += self.voc[p:p + n] * (self.g_voc * self.g_master)
                self.pos = p + n
            if self.pos >= len(self.inst):
                self.playing = False
                st[S_ENDED] = 1
            st[S_POS] = self.pos
        tp = self.take_play
        if tp is not None:
            p = tp["pos"]
            k = min(frames, len(tp["sig"]) - p)
            if k > 0:
                out[:k] += tp["sig"][p:p + k, None]
                tp["pos"] = p + k
            else:
                self.take_play = None
        if mic is not None:
            mic = np.clip(np.nan_to_num(mic, nan=0.0, posinf=0.0, neginf=0.0), -1.0, 1.0)
            mm = self.meas_music
            if mm is not None and mm["start"] is not None:
                p = self.mic_clock - mm["start"]
                if 0 <= p < len(mm["rec"]):
                    k = min(len(mic), len(mm["rec"]) - p)
                    mm["rec"][p:p + k] = mic[:k]
            self.mic_clock += len(mic)
            rc = self.rec
            if rc is not None:
                p = rc["pos"]
                k = min(len(mic), len(rc["buf"]) - p)
                rc["buf"][p:p + k] = mic[:k]
                rc["pos"] = p + k
                if rc["pos"] >= len(rc["buf"]):
                    self.take, self.rec = rc["buf"], None
            # il livello si misura sempre (serve al test del microfono), l'audio passa solo se acceso
            st[S_MIC_LVL] = float(min(1.0, np.sqrt(np.mean(mic * mic)) * 4))
            if self.mic_on and self.chain is not None and self.take_play is None:
                t0 = time.perf_counter()
                self.chain.light = bool(st[S_FX_LIGHT])
                self.chain.song_t = (self.pos / self.sr) if (self.playing and self.inst is not None) else None
                v = self.chain.process(mic) * self.g_mic
                out += v[:, None]
                # protezione per i computer lenti: se gli effetti si mangiano troppo del tempo disponibile
                # si passa alla versione leggera (senza voce doppia/armonia) prima che l'audio si rompa
                load = (time.perf_counter() - t0) * self.sr / max(1, len(mic))
                st[S_DSP_LOAD] = st[S_DSP_LOAD] * 0.97 + load * 0.03
                if st[S_DSP_LOAD] > 0.35 and not st[S_FX_LIGHT]:
                    st[S_FX_LIGHT] = 1
        else:
            st[S_MIC_LVL] = 0.0
        if float(np.abs(out).max()) > 1.0:
            st[S_CLIPS] += 1
        np.clip(out, -1.0, 1.0, out=out)
        st[S_PLAYING] = 1 if self.playing else 0
        st[S_STAMP] = time.perf_counter()
        return out

    _throttle = os.environ.get("KSB_AUDIO_THROTTLE") == "1"   # solo test: dispositivi finti senza clock

    def _write(self, outdata, mix):
        if self._throttle:
            time.sleep(len(mix) / self.sr * 0.97)
        ch = outdata.shape[1]
        if ch == 1:
            outdata[:, 0] = mix.mean(axis=1)
        else:
            outdata[:, :2] = mix
            if ch > 2:
                outdata[:, 2:] = 0

    def _pick_mic(self, indata):
        st = self.state
        st[S_IN_BEAT] = time.monotonic()          # battito: il driver sta ancora mandando dati
        if float(np.abs(indata).max()) > 0.003:
            st[S_MIC_HEARD] = 1                   # il microfono ha funzionato almeno una volta
        if not self.mic_auto or indata.shape[1] == 1:
            st[S_MIC_SIL] = 1 if float(np.abs(indata).max()) == 0.0 else 0
            return indata[:, min(self.mic_ch, indata.shape[1] - 1)].copy()
        # automatico: si segue il canale piu' forte (con un po' di inerzia, per non saltare tra i due)
        pk = np.abs(indata).max(axis=0)
        best = int(np.argmax(pk))
        if best != self.mic_pick and pk[best] > 2.5 * pk[self.mic_pick] + 1e-4:
            self.mic_pick = best
        self.state[S_MIC_SIL] = 1 if float(pk.max()) == 0.0 else 0
        return indata[:, self.mic_pick].copy()

    def _cb_music(self, outdata, frames, t, status):
        """Uscita separata della musica: segue il proprio orologio (la voce resta sull'altra uscita)."""
        if status:
            self.state[S_XRUNS] += 1
        out = np.zeros((frames, 2), dtype=np.float32)
        with self.lock:
            st = self.state
            mm = self.meas_music
            if mm is not None and mm["pos"] < len(mm["emit"]):
                if mm["start"] is None:
                    mm["start"] = self.mic_clock
                p = mm["pos"]
                k = min(frames, len(mm["emit"]) - p)
                out[:k] += mm["emit"][p:p + k, None]
                mm["pos"] = p + k
            if self.playing and self.inst is not None:
                p = self.pos
                n = min(frames, len(self.inst) - p)
                if n > 0:
                    out[:n] += self.inst[p:p + n] * self.g_inst
                    if self.g_voc > 0.001:
                        out[:n] += self.voc[p:p + n] * self.g_voc
                    self.pos = p + n
                if self.pos >= len(self.inst):
                    self.playing = False
                    st[S_ENDED] = 1
                st[S_POS] = self.pos
                st[S_PLAYING] = 1 if self.playing else 0
            out *= self.g_master
            if float(np.abs(out).max()) > 1.0:
                st[S_CLIPS] += 1
            np.clip(out, -1.0, 1.0, out=out)
            self._write(outdata, out)

    def _cb_duplex(self, indata, outdata, frames, t, status):
        if status:
            self.state[S_XRUNS] += 1
        mic = self._pick_mic(indata)
        with self.lock:
            self._write(outdata, self._mix(frames, mic))

    def _cb_in(self, indata, frames, t, status):
        if status:
            self.state[S_XRUNS] += 1
        blk = self._pick_mic(indata)
        with self.ring_lock:
            self.ring.append(blk)
            while len(self.ring) > 2:        # deriva tra i due clock: buffer cortissimo
                self.ring.popleft()

    def _cb_out(self, outdata, frames, t, status):
        if status:
            self.state[S_XRUNS] += 1
        mic = None
        if self.in_stream is not None:
            with self.ring_lock:
                if self.ring:
                    blk = self.ring.popleft()
                    mic = blk[:frames] if len(blk) >= frames else np.pad(blk, (0, frames - len(blk)))
            if mic is None:
                mic = np.zeros(frames, dtype=np.float32)
        with self.lock:
            self._write(outdata, self._mix(frames, mic))

    # ------------------------------------------------------------------ brano
    def _decode(self, path):
        p = subprocess.run([self.ffmpeg, "-v", "error", "-i", path, "-f", "f32le", "-ac", "2",
                            "-ar", str(self.sr), "-"], capture_output=True,
                           creationflags=0x08000000 if sys.platform == "win32" else 0)
        if p.returncode != 0:
            raise RuntimeError(p.stderr.decode("utf-8", "replace")[-300:])
        return np.frombuffer(p.stdout, dtype=np.float32).reshape(-1, 2).copy()

    def load(self, inst_path, voc_path, position_sec=0.0, play=False):
        self._paths = (inst_path, voc_path)
        inst = self._decode(inst_path)
        voc = self._decode(voc_path)
        n = min(len(inst), len(voc))
        # le basi separate (e la decodifica Opus) possono superare il massimo: si abbassa tutto il brano
        # quanto basta perche' base + voce guida piena non vengano mai tagliate (guadagno fisso, niente
        # compressione che "pompa")
        pk = float(np.abs(inst[:n] + voc[:n]).max()) if n else 1.0
        g = 0.97 / pk if pk > 0.97 else 1.0
        if g < 1.0:
            inst *= g
            voc *= g
        with self.lock:
            self.inst, self.voc = inst[:n], voc[:n]
            self._loaded_sr = self.sr
            self.pos = int(max(0.0, position_sec) * self.sr)
            self.playing = bool(play)
            st = self.state
            st[S_LOADED], st[S_ENDED], st[S_POS], st[S_DUR] = 1, 0, self.pos, n / self.sr
            st[S_HEADROOM] = 20 * np.log10(g)
        return {"duration": n / self.sr}

    def _reload(self):
        sec = self.pos / (self._loaded_sr or self.sr)
        self.load(*self._paths, position_sec=sec, play=self.playing)

    def measure(self):
        """Latenza reale "dalla bocca all'orecchio": 6 clic in uscita, riascoltati dal microfono."""
        if self.out_stream is None or (self.in_stream is None and not self.duplex):
            raise RuntimeError("serve un microfono selezionato")
        sr = self.sr
        n = int(sr * 3.2)
        emit = np.zeros(n, dtype=np.float32)
        k = np.arange(int(0.004 * sr))
        click = (np.sin(2 * np.pi * 2500 * k / sr) * np.hanning(len(k)) * 0.6).astype(np.float32)
        starts = [int(sr * (0.3 + 0.45 * i)) for i in range(6)]
        for s0 in starts:
            emit[s0:s0 + len(click)] = click
        self.meas = {"emit": emit, "rec": np.zeros(n, dtype=np.float32), "pos": 0}
        t0 = time.time()
        while self.meas["pos"] < n and time.time() - t0 < 6:
            time.sleep(0.05)
        rec = self.meas["rec"]
        self.meas = None
        return find_click_delay(rec, starts, sr)

    def measure_music(self):
        """Ritardo dell'uscita della musica (soundbar/TV compresi): clic sull'uscita musica, riascoltati dal microfono."""
        if self.music_stream is None:
            return self.measure()
        if self.in_stream is None and not self.duplex:
            raise RuntimeError("serve un microfono selezionato")
        sr = self.sr
        n = int(sr * 3.6)
        emit = np.zeros(n, dtype=np.float32)
        k = np.arange(int(0.004 * sr))
        click = (np.sin(2 * np.pi * 2500 * k / sr) * np.hanning(len(k)) * 0.6).astype(np.float32)
        starts = [int(sr * (0.3 + 0.5 * i)) for i in range(6)]
        for s0 in starts:
            emit[s0:s0 + len(click)] = click
        self.meas_music = {"emit": emit, "rec": np.zeros(n + int(sr * 0.6), dtype=np.float32), "pos": 0, "start": None}
        t0 = time.time()
        while self.meas_music["pos"] < n and time.time() - t0 < 6:
            time.sleep(0.05)
        time.sleep(0.6)      # l'ultimo clic deve ancora tornare dalla soundbar
        rec = self.meas_music["rec"]
        self.meas_music = None
        return find_click_delay(rec, starts, sr, window=0.48)

    # ------------------------------------------------------------------ comandi
    def scan_inputs(self, ids, seconds=3.0):
        """Ascolta piu' ingressi insieme e dice dove arriva il suono (e su quale canale).
        Chiude per un attimo i flussi del karaoke: alcuni driver non condividono il microfono."""
        sd = self.sd
        was = dict(self.cfg) if (self.out_stream is not None or self.in_stream is not None) else None
        self.close_streams()
        peaks, errors, streams = {}, {}, []
        for dev in ids:
            try:
                info = sd.query_devices(int(dev))
                ch = max(1, min(2, int(info["max_input_channels"])))
                pk = np.zeros(ch, dtype=np.float64)
                peaks[int(dev)] = pk

                def cb(indata, frames, t, status, pk=pk):
                    np.maximum(pk, np.abs(indata).max(axis=0), out=pk)
                try:
                    api = sd.query_hostapis(info["hostapi"])["name"]
                except Exception:
                    api = ""
                stream = sd.InputStream(device=int(dev), channels=ch, samplerate=info["default_samplerate"] or None,
                                        dtype="float32", callback=cb,
                                        extra_settings=_wasapi(sd, False) if "WASAPI" in api else None)
                stream.start()
                streams.append(stream)
            except Exception as e:  # dispositivo occupato o non apribile insieme agli altri
                errors[int(dev)] = str(e)[:160]
                peaks.pop(int(dev), None)
        time.sleep(max(0.5, min(8.0, float(seconds))))
        for stream in streams:
            try:
                stream.stop(); stream.close()
            except Exception:
                pass
        out = {}
        for dev, pk in peaks.items():
            k = int(np.argmax(pk))
            v = float(pk[k])
            # silenzio "perfetto" (zero esatto): Windows sta bloccando il microfono, non e' solo volume basso
            out[dev] = {"db": round(20 * np.log10(max(v, 1e-6)), 1), "channel": k + 1, "clip": v >= 0.99,
                        "digital_silence": v == 0.0}
        if was:
            try:
                self.open_streams(was)
            except Exception:
                pass
        return {"levels": out, "errors": errors}

    def take_cmd(self, a):
        """Prova effetti: registra qualche secondo di voce e la fa riascoltare pulita o con l'effetto attuale."""
        act = a.get("action", "status")
        if act == "rec":
            if self.in_stream is None and not self.duplex:
                raise RuntimeError("nessun microfono: sceglilo in Impostazioni → Audio")
            secs = float(np.clip(a.get("seconds", 8), 2, 20))
            with self.lock:
                self.take_play = None
                self.rec = {"buf": np.zeros(int(self.sr * secs), dtype=np.float32), "pos": 0}
        elif act == "play":
            if self.take is None:
                raise RuntimeError("registra prima qualche secondo")
            sig = self.take
            if a.get("fx"):
                ch = self.VoiceChain(self.sr)
                cfg = {k: v for k, v in self.chain_cfg.items() if k != "direct_monitor"}
                ch.configure(**cfg)
                blk = 256
                sig = np.concatenate([ch.process(sig[i:i + blk]) for i in range(0, len(sig), blk)])
            peak = float(np.abs(sig).max()) or 1.0
            sig = (sig * min(1.0, 0.9 / peak) * self.g_mic).astype(np.float32)
            with self.lock:
                self.take_play = {"sig": sig, "pos": 0}
        elif act == "stop":
            with self.lock:
                self.take_play = None
                self.rec = None
        rc, tp = self.rec, self.take_play
        return {"recording": rc is not None, "progress": (rc["pos"] / len(rc["buf"])) if rc else 0.0,
                "has_take": self.take is not None, "playing": tp is not None,
                "play_progress": (tp["pos"] / len(tp["sig"])) if tp else 0.0}

    def handle(self, cmd, a):
        st = self.state
        if cmd == "measure":
            return self.measure_music() if a.get("target") == "music" else self.measure()
        if cmd == "take":
            return self.take_cmd(a)
        if cmd == "scan_inputs":
            return self.scan_inputs(a.get("ids", []), a.get("seconds", 3.0))
        if cmd == "devices":
            if a.get("refresh") and self.out_stream is None and self.in_stream is None:
                try:      # rilegge i dispositivi collegati/scollegati
                    self.sd._terminate()
                    self.sd._initialize()
                except Exception:
                    pass
            return self.devices()
        if cmd == "tone":
            sr = self.sr
            t = np.arange(int(sr * 1.2)) / sr
            env = np.minimum(1, np.minimum(t / 0.05, (t[-1] - t) / 0.2))
            sig = (0.25 * env * (np.sin(2 * np.pi * 660 * t) + 0.5 * np.sin(2 * np.pi * 880 * t))).astype(np.float32)
            self.tone = {"sig": sig, "pos": 0}
            return {"ok": self.out_stream is not None}
        if cmd == "open":
            return self.open_streams(a)
        if cmd == "close":
            self.close_streams()
            return {}
        if cmd == "load":
            return self.load(a["instrumental"], a["vocals"], a.get("position", 0.0), a.get("play", False))
        if cmd == "unload":
            with self.lock:
                self.inst = self.voc = None
                self.playing = False
                st[S_LOADED] = 0
            return {}
        if cmd == "play":
            with self.lock:
                if self.inst is not None:
                    if self.pos >= len(self.inst) - 1:
                        self.pos = 0
                    self.playing = True
                    st[S_ENDED] = 0
            return {}
        if cmd == "pause":
            with self.lock:
                self.playing = False
            return {}
        if cmd == "seek":
            with self.lock:
                if self.inst is not None:
                    self.pos = int(np.clip(a["position"] * self.sr, 0, len(self.inst) - 1))
                    st[S_POS] = self.pos
                    st[S_ENDED] = 0
            return {}
        if cmd == "gains":
            for k, attr in (("instrumental", "g_inst"), ("vocals", "g_voc"), ("master", "g_master"), ("mic", "g_mic")):
                if k in a:
                    setattr(self, attr, float(a[k]))
            return {}
        if cmd == "mic":
            if "on" in a:
                self.mic_on = bool(a["on"])
                st[S_MIC_ON] = 1 if self.mic_on else 0
            fx = {k: a[k] for k in ("preset", "volume", "echo", "reverb", "key_root", "key_mode", "transpose",
                                     "params", "direct_monitor", "key_conf", "bpm", "melody", "melody_hop", "tempo") if k in a}
            if "preset" in fx and fx["preset"] != self.chain_cfg.get("preset"):
                keep = {k: v for k, v in (self.chain_cfg.get("params") or {}).items() if k == "pitch"}   # i semitoni restano
                self.chain_cfg.pop("params", None)
                if keep:
                    fx["params"] = {**keep, **(fx.get("params") or {})}
            if "params" in fx:
                fx["params"] = {**self.chain_cfg.get("params", {}), **fx["params"]}
            self.chain_cfg.update(fx)
            if self.chain is not None and fx:
                with self.lock:
                    self.chain.configure(**fx)
                st[S_FX_LAT] = self.chain.latency
            return {"fx_latency": self.chain.latency if self.chain else 0}
        raise ValueError(f"comando sconosciuto: {cmd}")

    def run(self):
        while True:
            try:
                rid, cmd, args = self.cmd_q.get(timeout=0.5)
            except queue.Empty:
                continue
            if cmd == "quit":
                self.close_streams()
                return
            try:
                self.res_q.put((rid, True, self.handle(cmd, args or {})))
            except Exception as e:
                self.res_q.put((rid, False, f"{type(e).__name__}: {e}\n{traceback.format_exc()[-600:]}"))


def _worker_main(cmd_q, res_q, state, env):
    os.environ.update(env)
    # i callback audio aspettano meno il "turno" di Python (con buffer da 3 ms i 5 ms di default sono troppi)
    sys.setswitchinterval(0.0005)
    try:
        w = _AudioWorker(cmd_q, res_q, state)
    except Exception as e:
        # es. PortAudio non trovato: lo segnaliamo a ogni richiesta
        while True:
            rid, cmd, _ = cmd_q.get()
            if cmd == "quit":
                return
            res_q.put((rid, False, f"Audio nativo non disponibile: {e}"))
    w.run()


# =============================================================================== lato server
class AudioController:
    """Usato dal server: avvia il processo audio alla prima richiesta e gli inoltra i comandi."""

    def __init__(self, ffmpeg: str | None = None):
        self.ctx = mp.get_context("spawn")
        self.proc = None
        self.cmd_q = self.res_q = None
        self.state = self.ctx.Array("d", STATE_LEN, lock=False)
        self._rid = 0
        self._lock = threading.Lock()
        self._pending: dict[int, tuple] = {}
        self.ffmpeg = ffmpeg or "ffmpeg"
        self.config: dict = {}

    def _ensure(self):
        if self.proc is not None and self.proc.is_alive():
            return
        self.cmd_q, self.res_q = self.ctx.Queue(), self.ctx.Queue()
        env = {"KSB_FFMPEG": self.ffmpeg}
        self.proc = self.ctx.Process(target=_worker_main, args=(self.cmd_q, self.res_q, self.state, env),
                                     name="ksb-audio", daemon=True)
        self.proc.start()

    def call(self, cmd: str, args: dict | None = None, timeout: float = 20.0):
        with self._lock:
            self._ensure()
            self._rid += 1
            rid = self._rid
            self.cmd_q.put((rid, cmd, args or {}))
            deadline = time.time() + timeout
            while time.time() < deadline:
                try:
                    r_id, ok, payload = self.res_q.get(timeout=max(0.01, deadline - time.time()))
                except queue.Empty:
                    break
                if r_id == rid:
                    if not ok:
                        raise RuntimeError(payload)
                    if cmd == "open":
                        self.config = dict(args or {})
                    return payload
            raise TimeoutError(f"il motore audio non risponde ({cmd})")

    def status(self) -> dict:
        s = self.state
        alive = self.proc is not None and self.proc.is_alive()
        sr = s[S_SR] or 48000
        return {
            "alive": alive, "running": alive and s[S_SR] > 0,
            "position": s[S_POS] / sr, "duration": s[S_DUR], "playing": bool(s[S_PLAYING]),
            "ended": bool(s[S_ENDED]), "loaded": bool(s[S_LOADED]), "samplerate": sr,
            "output_latency": s[S_OUT_LAT], "input_latency": s[S_IN_LAT], "fx_latency": s[S_FX_LAT],
            "music_latency": s[S_MUSIC_LAT] or s[S_OUT_LAT],
            "mic_digital_silence": bool(s[S_MIC_SIL]),
            "mic_heard": bool(s[S_MIC_HEARD]),
            "dsp_load": round(float(s[S_DSP_LOAD]), 3), "fx_light": bool(s[S_FX_LIGHT]),
            "input_age": (time.monotonic() - s[S_IN_BEAT]) if s[S_IN_BEAT] > 0 else None,
            "blocksize": s[S_BLOCK], "mic_level": s[S_MIC_LVL], "mic_on": bool(s[S_MIC_ON]),
            "clips": int(s[S_CLIPS]), "headroom_db": round(float(s[S_HEADROOM]), 1),
            "xruns": int(s[S_XRUNS]), "voice_latency_ms": round((s[S_OUT_LAT] + s[S_IN_LAT] + s[S_FX_LAT]
                                                                 + (s[S_BLOCK] / sr if not self.config.get("input") == self.config.get("output") else 0)) * 1000, 1),
            "config": self.config,
        }

    def shutdown(self):
        if self.proc is not None and self.proc.is_alive():
            try:
                self.cmd_q.put((0, "quit", {}))
                self.proc.join(2)
            except Exception:
                pass
            if self.proc.is_alive():
                self.proc.terminate()

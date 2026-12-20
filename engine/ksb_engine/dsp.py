"""Effetti voce in tempo reale (blocchi da 32-1024 campioni, mono float32).

- GranularShifter: cambio di tono a bassa latenza (~W/2) per elio/orco
- SyncShifter: cambio di tono con finestra sincrona col periodo della voce (autotune, senza effetto metallico)
- PitchDetector: YIN, con tenuta e mediana per non "perdere" la nota tra una sillaba e l'altra
- AutoTune: correzione verso la scala (del brano, cromatica o scelta), intensita' regolabile
- VoiceChain: catena completa con preset e parametri per ogni effetto
I filtri "classici" (passa-alto, compressore, eco, riverbero...) sono di pedalboard (C++).
"""
from __future__ import annotations

import math
from collections import deque

import numpy as np

try:
    import pedalboard as pb  # type: ignore
except Exception:  # pragma: no cover
    pb = None

NOTE_IT = ["Do", "Do#", "Re", "Mib", "Mi", "Fa", "Fa#", "Sol", "Lab", "La", "Sib", "Si"]
SCALES = {"major": (0, 2, 4, 5, 7, 9, 11), "minor": (0, 2, 3, 5, 7, 8, 10),
          "penta": (0, 3, 5, 7, 10), "chromatic": tuple(range(12))}
HARMONY = {"nessuna": None, "ottava_su": 12, "ottava_giu": -12, "terza": 4, "quinta": 7}


# =============================================================================== pitch shift
class GranularShifter:
    """Shifter a linea di ritardo con due testine incrociate. Latenza media ~ window/2."""

    def __init__(self, sr: int, window_ms: float = 32.0, ratio: float = 1.0):
        self.sr = sr
        self.W = max(64, int(sr * window_ms / 1000))
        self.N = 1 << int(math.ceil(math.log2(self.W * 4 + 8192)))
        self.buf = np.zeros(self.N, dtype=np.float32)
        self.w = 0
        self.phase = 0.0
        self.ratio = ratio

    @property
    def latency(self) -> float:
        return self.W / 2 / self.sr

    def process(self, x: np.ndarray, ratio: float | None = None) -> np.ndarray:
        n = len(x)
        r0 = self.ratio
        r1 = self.ratio if ratio is None else float(ratio)
        self.ratio = r1
        idx = (self.w + np.arange(n)) & (self.N - 1)
        self.buf[idx] = x
        r = np.linspace(r0, r1, n, endpoint=False, dtype=np.float64)
        step = (1.0 - r) / self.W
        ph = (self.phase + np.cumsum(step) - step[0]) % 1.0
        self.phase = float((ph[-1] + step[-1]) % 1.0)
        out = np.zeros(n, dtype=np.float32)
        wpos = self.w + np.arange(n, dtype=np.float64)
        for off in (0.0, 0.5):
            p = (ph + off) % 1.0
            d = p * self.W + 2.0
            rp = wpos - d
            i0 = np.floor(rp).astype(np.int64)
            fr = (rp - i0).astype(np.float32)
            a = self.buf[i0 & (self.N - 1)]
            b = self.buf[(i0 + 1) & (self.N - 1)]
            g = np.sin(np.pi * p).astype(np.float32) ** 2
            out += (a + (b - a) * fr) * g
        self.w = (self.w + n) & (self.N - 1)
        return out


# =============================================================================== intonazione
class PitchDetector:
    """YIN su finestra scorrevole. Ritorna la frequenza o 0 se non intonato."""

    def __init__(self, sr: int, win: int = 2048, fmin: float = 70.0, fmax: float = 1000.0, thr: float = 0.2):
        self.sr, self.win, self.thr = sr, win, thr
        self.tmin = max(2, int(sr / fmax))
        self.tmax = min(win // 2, int(sr / fmin))
        self.hist = np.zeros(win, dtype=np.float32)
        self.filled = 0
        # non serve rifare il calcolo a ogni blocco piccolo: basta ogni ~4 ms (meta' del lavoro coi buffer da 128)
        self.hop = int(sr * 0.004)
        self.since = 0

    def push(self, x: np.ndarray, adaptive: bool = False) -> float:
        n = len(x)
        self.filled += n
        if n >= self.win:
            self.hist[:] = x[-self.win:]
        else:
            self.hist[:-n] = self.hist[n:]
            self.hist[-n:] = x
        if self.filled < self.win:
            return 0.0
        self.since += n
        if self.since < self.hop and hasattr(self, "last"):
            return self.last
        self.since = 0
        prev = getattr(self, "last", 0.0)
        expect = getattr(self, "expect", None)
        if adaptive and prev > 0:
            # nota gia' agganciata: si ascoltano solo gli ultimi ~3 periodi -> molto meno ritardo
            tmax = int(min(self.tmax, self.sr / prev * 1.7))
            f = self.detect(self.hist[-2 * tmax:], tmax)
            if f <= 0 and not expect:
                f = self.detect(self.hist)
            elif f <= 0:
                tmax = int(min(self.tmax, self.sr / expect * 2.3))
                f = self.detect(self.hist[-2 * tmax:], tmax)
        elif adaptive and expect:
            # dalla melodia dell'originale si sa che nota aspettarsi (anche un'ottava sotto):
            # si guarda solo una finestra corta invece di quella per tutte le voci possibili
            tmax = int(min(self.tmax, self.sr / expect * 2.3))
            f = self.detect(self.hist[-2 * tmax:], tmax)
        else:
            f = self.detect(self.hist)
        self.last = f
        return f

    def detect(self, x: np.ndarray, tmax: int | None = None) -> float:
        x = x.astype(np.float64)
        if np.sqrt(np.mean(x * x)) < 0.004:
            return 0.0
        W = len(x) // 2
        T = min(tmax or self.tmax, W)
        nfft = 1 << int(math.ceil(math.log2(len(x) + W)))   # potenza di 2: FFT molto piu' rapida
        f = np.fft.rfft(x, nfft)
        acf = np.fft.irfft(f * np.conj(np.fft.rfft(x[:W], nfft)), nfft)[: T + 1]
        e = np.cumsum(x * x)
        tau = np.arange(T + 1)
        e_tau = e[tau + W - 1] - np.concatenate(([0.0], e[tau[1:] - 1]))
        d = e[W - 1] + e_tau - 2 * acf
        d[0] = 0
        cm = np.ones_like(d)
        cs = np.cumsum(d[1:])
        cm[1:] = d[1:] * np.arange(1, T + 1) / np.maximum(cs, 1e-12)
        cand = np.where(cm[self.tmin:T] < self.thr)[0]
        if not len(cand):
            return 0.0
        t = cand[0] + self.tmin
        while t + 1 < T and cm[t + 1] < cm[t]:
            t += 1
        if 1 <= t < T:
            a, b, c = cm[t - 1], cm[t], cm[t + 1]
            den = a - 2 * b + c
            t = t + (0.5 * (a - c) / den if abs(den) > 1e-12 else 0.0)
        return self.sr / t if t > 0 else 0.0


def nearest_in_scale(midi: float, pcs: tuple[int, ...] | None) -> float:
    if not pcs:
        return float(round(midi))
    base = math.floor(midi)
    best, bd = round(midi), 99.0
    for m in range(base - 3, base + 4):
        if m % 12 in pcs and abs(m - midi) < bd:
            best, bd = m, abs(m - midi)
    return float(best)


class SyncShifter:
    """Cambio di tono "sincrono col periodo": linea di ritardo con due testine, ma la finestra segue
    la voce (2 periodi), cosi' le due testine sono sfasate di un periodo e sommano in fase: niente
    effetto flanger/metallico, e il ritardo scende a circa un periodo (3-10 ms).
    Ogni testina tiene il proprio ritardo continuo anche quando la finestra cambia (vibrato),
    altrimenti il cambio di finestra stesso stonerebbe la voce."""

    def __init__(self, sr: int, fmin: float = 70.0, unvoiced_ms: float = 16.0):
        self.sr = sr
        self.Wmax = int(2 * sr / fmin) + 8
        self.Wmin = max(32, int(2 * sr / 1100))
        self.Wu = int(sr * unvoiced_ms / 1000)
        self.N = 1 << int(math.ceil(math.log2(self.Wmax * 2 + 8192)))
        self.buf = np.zeros(self.N, dtype=np.float32)
        self.w = 0
        self.ratio = 1.0
        self.W = float(self.Wu)
        self.d = [0.0, self.W / 2]        # ritardo (oltre i 2 campioni fissi) di ciascuna testina

    @property
    def latency(self) -> float:
        return (self.W / 2 + 2) / self.sr

    def process(self, x: np.ndarray, ratio: float, period: float | None) -> np.ndarray:
        n = len(x)
        target = float(np.clip(2 * period, self.Wmin, self.Wmax)) if period else float(self.Wu)
        W0, W1 = self.W, self.W + (target - self.W) * 0.5
        self.W = W1
        r0, r1 = self.ratio, float(ratio)
        self.ratio = r1
        idx = (self.w + np.arange(n)) & (self.N - 1)
        self.buf[idx] = x
        Wv = np.linspace(W0, W1, n, endpoint=False)
        r = np.linspace(r0, r1, n, endpoint=False)
        grow = np.cumsum(1.0 - r)
        out = np.zeros(n, dtype=np.float32)
        wpos = self.w + np.arange(n, dtype=np.float64)
        for h in (0, 1):
            dd = np.mod(self.d[h] + grow, Wv)
            p = dd / Wv
            rp = wpos - (dd + 2.0)
            i0 = np.floor(rp).astype(np.int64)
            fr = (rp - i0).astype(np.float32)
            a = self.buf[i0 & (self.N - 1)]
            b = self.buf[(i0 + 1) & (self.N - 1)]
            g = (np.sin(np.pi * p) ** 2).astype(np.float32)
            out += (a + (b - a) * fr) * g
            self.d[h] = float(dd[-1])
        # le testine devono restare sfasate di mezza finestra: si riallinea piano la seconda
        off = (self.d[1] - self.d[0]) % W1
        self.d[1] = (self.d[1] + (W1 / 2 - off) * 0.05) % W1
        self.w = (self.w + n) & (self.N - 1)
        return out


class VoiceShift:
    """Elio/orco a bassa latenza: segue il periodo della voce (SyncShifter) invece di una finestra
    fissa di 26-38 ms. Prima la voce sembrava "rallentata" (ritardo che oscillava fino a 30 ms e
    un leggero effetto eco); ora il ritardo e' circa un periodo, 3-8 ms."""

    def __init__(self, sr: int, ratio: float):
        self.sr, self.ratio = sr, ratio
        self.det = PitchDetector(sr, win=int(sr * 0.025) // 2 * 2, fmin=70.0, fmax=1000.0, thr=0.2)
        self.shift = SyncShifter(sr, unvoiced_ms=10.0)

    @property
    def latency(self) -> float:
        return self.shift.latency

    def process(self, x: np.ndarray, ratio: float | None = None) -> np.ndarray:
        if ratio is not None:
            self.ratio = ratio
        f0 = self.det.push(x, adaptive=True)
        return self.shift.process(x, self.ratio, self.sr / f0 if f0 > 0 else None)


class AutoTune:
    """Autotune "trap": porta la voce sulla nota della scala.

    amount  1 = nota piatta e perfetta (effetto robotico marcato), 0 = voce naturale
    speed   1 = cambio nota istantaneo (lo "scatto" tipico), 0 = correzione lenta (~250 ms)
    """

    def __init__(self, sr: int, amount: float = 1.0, speed: float = 1.0):
        self.sr = sr
        self.det = PitchDetector(sr, win=int(sr * 0.025) // 2 * 2, fmin=82.0, fmax=900.0, thr=0.24)
        self.shift = SyncShifter(sr)
        self.amount, self.speed = float(amount), float(speed)
        self.pcs: tuple[int, ...] | None = SCALES["chromatic"]
        self.ratio = 1.0
        self.f0_hist: deque = deque(maxlen=3)
        self.rejects = 0
        self.hold = 0.0
        self.note = None          # nota scelta (midi intero)
        self.out_pitch = None     # altezza in uscita (semitoni)
        self.period = None
        self.last_f0 = 0.0
        # melodia dell'originale (calcolata nella preparazione del brano)
        self.mel = None
        self._exp = None
        self.mel_hop = 0.02
        self.song_t = None
        self.tempo = 1.0
        self.transpose = 0
        self.extra = 0.0          # semitoni in piu'/meno scelti dalla regia (la nota resta "in scala")

    def set_melody(self, m, hop=0.02):
        self.mel = np.asarray(m, dtype=np.int16) if m is not None and len(m) else None
        self.mel_hop = float(hop or 0.02)

    def expected(self) -> float | None:
        """nota della melodia originale in questo istante (o None)"""
        if self.mel is None or self.song_t is None:
            return None
        i = int(self.song_t * self.tempo / self.mel_hop)
        lo, hi = max(0, i - 3), min(len(self.mel), i + 7)       # chi canta e' spesso un filo prima o dopo
        if lo >= hi:
            return None
        w = self.mel[lo:hi]
        if i < len(self.mel) and self.mel[i]:
            v = int(self.mel[i])
        else:
            nz = np.nonzero(w)[0]
            if not len(nz):
                return None
            v = int(w[nz[np.argmin(np.abs(nz + lo - i))]])
        return v / 10.0 + self.transpose

    def set_scale(self, root: int | None, mode: str | None, transpose: int = 0):
        if mode == "chromatic" or root is None or mode not in SCALES:
            self.pcs = SCALES["chromatic"]
            return
        r = (root + transpose) % 12
        self.pcs = tuple((r + s) % 12 for s in SCALES[mode])

    def _note_for(self, midi: float) -> float:
        exp = self._exp
        if exp is not None:
            m = round(exp)
            cand = m + 12 * round((midi - m) / 12)        # la stessa nota, nell'ottava di chi canta
            if abs(midi - cand) <= 2.5:                    # canta "quella" nota: si porta lì (la melodia e' gia' stabile)
                return cand
        cand = nearest_in_scale(midi, self.pcs)
        # isteresi piccola: evita il "tremolio" tra due note quando si canta proprio a meta'
        hyst = 0.02 if self.speed >= 0.95 else 0.08         # scatto netto: si cambia nota esattamente a meta'
        if self.note is not None and cand != self.note and abs(midi - self.note) < 0.5 + hyst:
            return self.note
        return cand

    def process(self, x: np.ndarray) -> np.ndarray:
        self._exp = self.expected()
        self.det.expect = 440.0 * 2 ** ((self._exp - 69) / 12) if self._exp is not None else None
        f0 = self.det.push(x, adaptive=True)
        dt = len(x) / self.sr
        if f0 > 0 and self.f0_hist and abs(12 * math.log2(f0 / self.f0_hist[-1])) > 9 and self.rejects < 2:
            self.rejects += 1            # salto d'ottava isolato: errore del rilevamento
            f0 = self.f0_hist[-1]
        elif f0 > 0:
            self.rejects = 0
            self.f0_hist.append(f0)
        self.last_f0 = f0
        if f0 > 0:
            self.hold = 0.12            # piccoli buchi del rilevamento: si resta sulla nota (niente voce naturale che "spunta")
            midi = 69 + 12 * math.log2(f0 / 440.0)
            heard = midi + self.extra
            self.note = self._note_for(heard)
            want = self.note + (heard - self.note) * (1.0 - self.amount)
            if self.out_pitch is None or self.speed >= 0.999:
                self.out_pitch = want
            else:
                tau = 0.25 * (1.0 - self.speed) ** 2 + 1e-4
                self.out_pitch += (want - self.out_pitch) * (1.0 - math.exp(-dt / tau))
            self.ratio = 2 ** ((self.out_pitch - midi) / 12)
            self.period = self.sr / f0
        else:
            self.hold -= dt
            if self.hold <= 0:           # consonanti e pause: voce com'e', senza scivolate
                self.ratio, self.note, self.out_pitch, self.period = 1.0, None, None, None
                self.f0_hist.clear()
        return self.shift.process(x, self.ratio, self.period)


class Doubler:
    """Due copie della voce corretta, appena stonate (+/- pochi cents) e ritardate: voce "larga"."""

    def __init__(self, sr: int, cents: float = 9.0):
        self.sr = sr
        self.a, self.b = SyncShifter(sr), SyncShifter(sr)
        self.ca, self.cb = 2 ** (cents / 1200), 2 ** (-cents * 0.8 / 1200)
        self.da, self.db = int(sr * 0.011), int(sr * 0.019)
        self.N = 1 << 14
        self.buf = np.zeros((2, self.N), dtype=np.float32)
        self.w = 0

    def process(self, raw: np.ndarray, ratio: float, period: float | None) -> np.ndarray:
        n = len(raw)
        ya = self.a.process(raw, ratio * self.ca, period)
        yb = self.b.process(raw, ratio * self.cb, period)
        idx = (self.w + np.arange(n)) & (self.N - 1)
        self.buf[0, idx], self.buf[1, idx] = ya, yb
        out = self.buf[0, (idx - self.da) & (self.N - 1)] + self.buf[1, (idx - self.db) & (self.N - 1)]
        self.w = (self.w + n) & (self.N - 1)
        return out * 0.5


# =============================================================================== fallback senza pedalboard
class _Echo:
    def __init__(self, sr, delay=0.27, feedback=0.35, mix=0.3):
        self.n = int(sr * delay)
        self.buf = np.zeros(self.n + 8192, dtype=np.float32)
        self.w = 0
        self.fb, self.mix = feedback, mix

    def process(self, x):
        n, N = len(x), len(self.buf)
        idx = (self.w + np.arange(n)) % N
        delayed = self.buf[(idx - self.n) % N]
        self.buf[idx] = x + delayed * self.fb
        self.w = (self.w + n) % N
        return x + delayed * self.mix


# =============================================================================== catena voce
PRESETS = {
    "naturale": {"label": "Naturale", "params": {}},
    "trap": {"label": "Trap (autotune)", "params": {"autotune": 1.0, "velocita": 1.0, "scala": "auto", "doppia": 0.45,
                                                     "armonia": "nessuna", "saturazione": 0.2, "aria": 0.5}},
    "elio": {"label": "Elio", "params": {"semitoni": 8}},
    "orco": {"label": "Orco", "params": {"semitoni": -7}},
    "robot": {"label": "Robot", "params": {"frequenza": 55, "metallico": 0.6}},
    "radio": {"label": "Radio vintage", "params": {"distorsione": 0.5}},
    "stadio": {"label": "Stadio", "params": {}},
}


class VoiceChain:
    def __init__(self, sr: int):
        self.sr = sr
        self.preset = "naturale"
        self.params: dict = {}
        self.volume = 1.0
        self.echo = 0.25
        self.reverb = 0.35
        self.key_root: int | None = None
        self.key_mode: str | None = None
        self.transpose = 0
        self.key_conf = 1.0
        self.light = False        # computer lento: niente voce doppia/armonia (le imposta il motore audio)
        self.bpm = 0.0
        self.direct_monitor = False      # la scheda fa gia' sentire la voce "secca": qui solo gli effetti
        self.melody, self.melody_hop, self.tempo = None, 0.02, 1.0
        self.song_t = None               # secondi nel brano (dal motore audio), per seguire la melodia
        self.t = 0
        self._build()

    # ---------------------------------------------------------------- configurazione
    def configure(self, preset=None, volume=None, echo=None, reverb=None, key_root="keep", key_mode="keep",
                  transpose=None, params=None, direct_monitor=None, key_conf=None, bpm=None,
                  melody="keep", melody_hop=None, tempo=None):
        rebuild = False
        if melody != "keep":
            self.melody, self.melody_hop = melody, float(melody_hop or 0.02)
        if tempo is not None:
            self.tempo = float(tempo) or 1.0
        if key_conf is not None:
            self.key_conf = float(key_conf)
        if bpm is not None and abs(float(bpm) - self.bpm) > 0.5:
            self.bpm, rebuild = float(bpm), self.preset == "trap"
        if preset is not None and preset != self.preset and preset in PRESETS:
            self.preset, rebuild = preset, True
            self.params = {k: v for k, v in self.params.items() if k == "pitch"}
        if params:
            self.params = {**self.params, **params}
            rebuild = True
        if volume is not None:
            self.volume = float(volume)
        if echo is not None and abs(float(echo) - self.echo) > 1e-3:
            self.echo, rebuild = float(echo), True
        if reverb is not None and abs(float(reverb) - self.reverb) > 1e-3:
            self.reverb, rebuild = float(reverb), True
        if direct_monitor is not None and bool(direct_monitor) != self.direct_monitor:
            self.direct_monitor, rebuild = bool(direct_monitor), True
        if key_root != "keep":
            self.key_root = key_root
        if key_mode != "keep":
            self.key_mode = key_mode
        if transpose is not None:
            self.transpose = int(transpose)
        if rebuild:
            self._build()
        self._apply_scale()
        if self.autotune:
            self.autotune.set_melody(self.melody, self.melody_hop)
            self.autotune.tempo = self.tempo
            self.autotune.transpose = self.transpose

    def p(self, name):
        return self.params.get(name, PRESETS[self.preset]["params"].get(name))

    def _apply_scale(self):
        if not self.autotune:
            return
        sc = self.p("scala") or "auto"
        if sc == "auto":
            if self.key_conf < 0.45:         # tonalita' incerta: meglio tutte le note che quelle sbagliate
                self.autotune.set_scale(None, "chromatic")
            else:
                self.autotune.set_scale(self.key_root, self.key_mode, self.transpose)
        elif sc == "cromatica":
            self.autotune.set_scale(None, "chromatic")
        else:  # "9-minor", "0-major", "4-penta"...
            try:
                r, m = sc.split("-")
                self.autotune.set_scale(int(r), m, self.transpose)
            except ValueError:
                self.autotune.set_scale(None, "chromatic")

    def _build(self):
        sr, pr = self.sr, self.preset
        self.shifter = self.autotune = self.double = self.harm = None
        self.ring_hz = 0.0
        self.shift_ratio = 1.0
        extra = max(-12.0, min(12.0, float(self.params.get("pitch") or 0)))   # ± semitoni, per tutti gli effetti
        if pr in ("elio", "orco"):
            semis = float(self.p("semitoni")) + extra
            self.shift_ratio = 2 ** (semis / 12)
            self.shifter = VoiceShift(sr, self.shift_ratio)
        elif abs(extra) > 0.01 and pr != "trap":
            self.shift_ratio = 2 ** (extra / 12)
            self.shifter = VoiceShift(sr, self.shift_ratio)
        if pr == "trap":
            amt = self.params.get("autotune", self.params.get("intensita", PRESETS["trap"]["params"]["autotune"]))
            self.autotune = AutoTune(sr, amount=float(amt), speed=float(self.p("velocita")))
            self.autotune.extra = extra
            if float(self.p("doppia")) > 0.01:
                self.double = Doubler(sr)
            h = HARMONY.get(self.p("armonia") or "nessuna")
            if h:
                self.harm = (SyncShifter(sr), 2 ** (h / 12))
        if pr == "robot":
            self.ring_hz = float(self.p("frequenza"))
        echo, rev = self.echo, self.reverb
        if pr == "stadio":
            echo, rev = max(echo, 0.45), max(rev, 0.7)
        if pr == "trap":
            rev = max(rev, 0.3)
        self.echo_eff, self.rev_eff = echo, rev
        if pb is None:
            self.pre = None
            self.post = _Echo(sr, mix=echo * 0.45) if echo > 0.01 else None
            return
        pre = [pb.HighpassFilter(cutoff_frequency_hz=95), pb.NoiseGate(threshold_db=-55, ratio=4),
               pb.Compressor(threshold_db=-20, ratio=3.5, attack_ms=3, release_ms=120)]
        color = []
        if pr == "radio":
            color += [pb.HighpassFilter(cutoff_frequency_hz=380), pb.LowpassFilter(cutoff_frequency_hz=3200),
                      pb.Distortion(drive_db=6 + 24 * float(self.p("distorsione"))), pb.Gain(gain_db=-9)]
        if pr == "robot" and float(self.p("metallico") or 0) > 0.01:
            m = float(self.p("metallico"))
            color += [pb.Chorus(rate_hz=0.01, depth=0.0, centre_delay_ms=4 + 4 * (1 - m), feedback=0.3 + 0.55 * m, mix=0.25 + 0.4 * m)]
        if pr == "trap":
            s = float(self.p("saturazione"))
            if s > 0.01:
                color += [pb.Distortion(drive_db=2 + 12 * s), pb.Gain(gain_db=-1.5 - 6 * s)]
            aria = float(self.p("aria"))
            color += [pb.PeakFilter(cutoff_frequency_hz=3200, gain_db=2.0, q=0.8),
                      pb.HighShelfFilter(cutoff_frequency_hz=7500, gain_db=6 * aria),
                      pb.Compressor(threshold_db=-24, ratio=5, attack_ms=2, release_ms=90), pb.Gain(gain_db=4)]
        if pr == "elio":
            color += [pb.HighShelfFilter(cutoff_frequency_hz=3000, gain_db=-3)]
        if pr == "orco":
            color += [pb.LowShelfFilter(cutoff_frequency_hz=250, gain_db=4)]
        self.pre = pb.Pedalboard(pre)
        self.color = pb.Pedalboard(color)
        if self.direct_monitor:
            # solo la parte "bagnata": la voce secca arriva gia' dalla scheda con ritardo zero
            self.wet_echo = pb.Pedalboard([pb.Delay(delay_seconds=self._echo_time(), feedback=0.25 + echo * 0.35, mix=1.0)]) if echo > 0.01 else None
            self.wet_rev = pb.Pedalboard([pb.Reverb(room_size=0.5 + rev * 0.45, damping=0.45, wet_level=1.0, dry_level=0.0)]) if rev > 0.01 else None
            self.post = None
        else:
            post = []
            if echo > 0.01:
                post.append(pb.Delay(delay_seconds=self._echo_time(), feedback=0.25 + echo * 0.35, mix=echo * 0.45))
            if rev > 0.01 and pr == "trap":     # riverbero corto e scuro, alla trap
                post.append(pb.Reverb(room_size=0.3 + rev * 0.35, damping=0.65, wet_level=rev * 0.35,
                                      dry_level=1 - rev * 0.15, width=1.0))
            elif rev > 0.01:
                post.append(pb.Reverb(room_size=0.5 + rev * 0.45, damping=0.45, wet_level=rev * 0.45,
                                      dry_level=1 - rev * 0.25, width=1.0))
            self.post = pb.Pedalboard(post)

    def _echo_time(self) -> float:
        if self.preset == "stadio":
            return 0.32
        if self.preset == "trap" and self.bpm > 40:      # eco a tempo: un ottavo della canzone
            t = 30.0 / self.bpm
            while t < 0.12:
                t *= 2
            while t > 0.5:
                t /= 2
            return t
        return 0.27

    @property
    def changes_pitch(self) -> bool:
        return self.preset in ("elio", "orco", "trap", "robot") or self.shifter is not None

    @property
    def latency(self) -> float:
        if self.shifter:
            return self.shifter.latency
        if self.autotune:
            return self.autotune.shift.latency
        return 0.0

    # ---------------------------------------------------------------- elaborazione
    def process(self, x: np.ndarray) -> np.ndarray:
        x = np.ascontiguousarray(x, dtype=np.float32)
        n = len(x)
        if pb is None:
            out = self.post.process(x) if self.post is not None else x
            return self._limit(out * self.volume)
        x = self.pre(x.reshape(1, -1), self.sr, reset=False)[0]
        if self.shifter is not None:
            x = self.shifter.process(x, self.shift_ratio)
        if self.autotune is not None:
            raw = x
            self.autotune.song_t = self.song_t
            x = self.autotune.process(raw)
            r, per = self.autotune.ratio, self.autotune.period
            if self.double is not None and not self.light:
                x = x + self.double.process(raw, r, per) * float(self.p("doppia"))
            elif self.double is not None:
                # versione leggera: al posto delle due copie stonate, una copia ritardata di 18 ms (costa quasi niente)
                d = int(self.sr * 0.018)
                buf = getattr(self, "_dbl", None)
                if buf is None or len(buf) != d:
                    buf = self._dbl = np.zeros(d, dtype=np.float32)
                cat = np.concatenate([buf, x])
                self._dbl = cat[-d:].copy()
                x = x + cat[:n] * (float(self.p("doppia")) * 0.6)
            if self.harm is not None and not self.light:
                sh, hr = self.harm
                x = x + sh.process(raw, r * hr, per) * 0.45
        if self.ring_hz:
            t = (self.t + np.arange(n)) / self.sr
            x = x * (0.3 + 0.7 * np.sin(2 * np.pi * self.ring_hz * t)).astype(np.float32)
        self.t += n
        x = self.color(x.reshape(1, -1), self.sr, reset=False)[0]
        if self.direct_monitor:
            # con il Direct Monitor la voce secca c'e' gia': si mandano solo eco e riverbero
            # (gli effetti che cambiano la voce invece vanno sentiti interi)
            wet = x if self.changes_pitch else np.zeros_like(x)
            src = x.reshape(1, -1)
            if self.wet_echo is not None:
                wet = wet + self.wet_echo(src, self.sr, reset=False)[0] * self.echo_eff * 0.45
            if self.wet_rev is not None:
                wet = wet + self.wet_rev(src, self.sr, reset=False)[0] * self.rev_eff * 0.45
            x = wet
        elif self.post is not None:
            x = self.post(x.reshape(1, -1), self.sr, reset=False)[0]
        return self._limit(x * self.volume)

    def _limit(self, x: np.ndarray) -> np.ndarray:
        """limitatore: chi urla nel microfono non fa distorcere le casse (attacco subito, rilascio ~150 ms)
        e una curva morbida oltre la soglia per i picchi residui"""
        thr = 0.7
        peak = float(np.max(np.abs(x))) if len(x) else 0.0
        g0 = getattr(self, "_lg", 1.0)
        target = min(1.0, thr / peak) if peak > 1e-9 else 1.0
        g1 = target if target < g0 else min(1.0, g0 + len(x) / (self.sr * 0.15))
        self._lg = g1
        y = x * np.linspace(g0, g1, len(x), dtype=np.float32) if g0 != g1 else x * g1
        a = np.abs(y)
        over = a > thr
        if over.any():
            y = np.where(over, np.sign(y) * (thr + (1 - thr) * np.tanh((a - thr) / (1 - thr))), y)
        return y.astype(np.float32)


def key_name(root: int | None, mode: str | None) -> str:
    if root is None:
        return "?"
    return f"{NOTE_IT[root % 12]} {'maggiore' if mode == 'major' else 'minore'}"

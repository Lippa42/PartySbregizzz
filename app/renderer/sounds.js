import { duck } from './musicbed.js';
// Suoni simpatici per la festa, generati qui (nessun file da scaricare, nessun diritto d'autore).
// La regia li fa partire dal telefono; i suoni caricati nell'archivio si suonano come file.

import { followSink, applySink } from './outdev.js';

let ctx = null, master = null, noiseBuf = null;
function ac() {
  if (!ctx) {
    ctx = new AudioContext();
    followSink(ctx);                    // sull'uscita scelta nel programma, non quella del sistema
    master = ctx.createGain(); master.gain.value = 1.0;
    const comp = ctx.createDynamicsCompressor();
    master.connect(comp); comp.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function env(g, t, a, peak, dec, end = 0.0001) {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + a);
  g.gain.exponentialRampToValueAtTime(end, t + a + dec);
}
function noise(t, dur, { type = 'bandpass', f = 1500, q = 1, peak = 0.5, a = 0.002, dec = 0.08, to = master, rate = 1 } = {}) {
  const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.playbackRate.value = rate;
  const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
  const g = ctx.createGain(); env(g, t, a, peak, dec);
  s.connect(fl); fl.connect(g); g.connect(to);
  s.start(t, Math.random()); s.stop(t + Math.max(dur, a + dec) + 0.05);
}
function tone(t, { type = 'sine', f = 440, f2 = null, glide = 0.1, peak = 0.3, a = 0.01, dec = 0.4, to = master, vib = 0, vibHz = 6, lp = 0 } = {}) {
  const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t);
  if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + glide);
  let out = o;
  if (vib) {
    const l = ctx.createOscillator(); l.frequency.value = vibHz;
    const lg = ctx.createGain(); lg.gain.value = vib; l.connect(lg); lg.connect(o.frequency);
    l.start(t); l.stop(t + a + dec + 0.1);
  }
  if (lp) { const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = lp; o.connect(fl); out = fl; }
  const g = ctx.createGain(); env(g, t, a, peak, dec);
  out.connect(g); g.connect(to);
  o.start(t); o.stop(t + a + dec + 0.1);
  return o;
}
// nota "d'ottone": dente di sega filtrato che si apre
function brass(t, f, dur, peak = 0.22, vib = 0) {
  const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
  const o2 = ctx.createOscillator(); o2.type = 'sawtooth'; o2.frequency.value = f * 1.004;
  if (vib) {
    const l = ctx.createOscillator(); l.frequency.value = 5.5;
    const lg = ctx.createGain(); lg.gain.setValueAtTime(0, t); lg.gain.linearRampToValueAtTime(vib, t + dur * 0.6);
    l.connect(lg); lg.connect(o.frequency); lg.connect(o2.frequency); l.start(t); l.stop(t + dur + 0.2);
  }
  const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = 2;
  fl.frequency.setValueAtTime(f * 1.5, t); fl.frequency.linearRampToValueAtTime(f * 6, t + 0.06); fl.frequency.linearRampToValueAtTime(f * 3.5, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + 0.04);
  g.gain.setValueAtTime(peak, t + dur - 0.08); g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.12);
  o.connect(fl); o2.connect(fl); fl.connect(g); g.connect(master);
  o.start(t); o2.start(t); o.stop(t + dur + 0.2); o2.stop(t + dur + 0.2);
}
function cymbal(t, dec = 1.6, peak = 0.35) { noise(t, dec, { type: 'highpass', f: 6000, q: 0.5, peak, a: 0.003, dec }); noise(t, dec * 0.6, { type: 'bandpass', f: 9000, q: 1, peak: peak * 0.6, dec: dec * 0.6 }); }
function kick(t, f = 150, peak = 0.9) { tone(t, { f, f2: 45, glide: 0.12, peak, a: 0.002, dec: 0.25 }); }
function tom(t, f, peak = 0.7) { tone(t, { f, f2: f * 0.7, glide: 0.18, peak, a: 0.002, dec: 0.3 }); noise(t, 0.05, { f: 900, peak: 0.12, dec: 0.04 }); }
function snare(t, peak = 0.35) { noise(t, 0.12, { type: 'highpass', f: 1800, peak, dec: 0.1 }); tone(t, { f: 210, f2: 160, glide: 0.05, peak: peak * 0.6, a: 0.001, dec: 0.07 }); }

const SYNTH = {
  applausi(t) {
    const dur = 3.6;
    for (let i = 0; i < 260; i++) {
      const x = Math.random() * dur;
      const fade = x < 0.4 ? x / 0.4 : x > dur - 1 ? (dur - x) : 1;
      noise(t + x, 0.03, { f: 900 + Math.random() * 1600, q: 1.2 + Math.random(), peak: 0.05 + 0.25 * fade * Math.random(), dec: 0.02 + Math.random() * 0.03 });
    }
    for (let i = 0; i < 6; i++) { const x = 0.4 + Math.random() * 2; noise(t + x, 0.1, { f: 3000, q: 0.7, peak: 0.08, a: 0.01, dec: 0.12 }); }
  },
  tamburi(t) {
    const n = 64, dur = 2.4;
    for (let i = 0; i < n; i++) snare(t + (i / n) * dur, 0.08 + 0.3 * (i / n));
    kick(t + dur + 0.02, 120); cymbal(t + dur + 0.02, 2.2, 0.45);
  },
  badumtss(t) { tom(t, 200); tom(t + 0.18, 150); kick(t + 0.42, 110); cymbal(t + 0.42, 1.1, 0.35); },
  trombetta(t) {
    const f = [233, 220, 208], d = 0.42;
    f.forEach((x, i) => brass(t + i * (d + 0.06), x, d, 0.22));
    brass(t + 3 * (d + 0.06), 196, 1.5, 0.22, 7);
  },
  vittoria(t) {
    const n = [[392, 0.14], [392, 0.14], [392, 0.14], [523, 0.5], [0, 0.08], [466, 0.25], [523, 0.16], [659, 1.0]];
    let x = t;
    for (const [f, d] of n) { if (f) { brass(x, f, d, 0.2); brass(x, f / 2, d, 0.08); } x += d + 0.03; }
    cymbal(x - 1.0, 1.6, 0.25);
  },
  ding(t) { [[1320, 0.3, 2.2], [3630, 0.08, 1.2], [5200, 0.04, 0.6]].forEach(([f, p, d]) => tone(t, { f, peak: p, a: 0.002, dec: d })); },
  sirena(t) {
    const o = ctx.createOscillator(); o.type = 'sawtooth';
    const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = 2500;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.16, t + 0.1);
    g.gain.setValueAtTime(0.16, t + 3.0); g.gain.exponentialRampToValueAtTime(0.0001, t + 3.4);
    for (let i = 0; i < 4; i++) { o.frequency.setValueAtTime(650, t + i * 0.8); o.frequency.linearRampToValueAtTime(1300, t + i * 0.8 + 0.4); o.frequency.linearRampToValueAtTime(650, t + i * 0.8 + 0.8); }
    o.connect(fl); fl.connect(g); g.connect(master); o.start(t); o.stop(t + 3.5);
  },
  clacson(t) {
    for (const [st, d] of [[0, 0.35], [0.45, 0.35], [0.9, 1.1]]) {
      for (const f of [415, 523, 622]) {
        const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
        o.frequency.setValueAtTime(f * 0.94, t + st); o.frequency.linearRampToValueAtTime(f, t + st + 0.05);
        const sh = ctx.createWaveShaper(); const c = new Float32Array(256);
        for (let i = 0; i < 256; i++) { const x = i / 128 - 1; c[i] = Math.tanh(3 * x); } sh.curve = c;
        const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t + st); g.gain.exponentialRampToValueAtTime(0.07, t + st + 0.02);
        g.gain.setValueAtTime(0.07, t + st + d - 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + st + d);
        o.connect(sh); sh.connect(g); g.connect(master); o.start(t + st); o.stop(t + st + d + 0.05);
      }
    }
  },
  grilli(t) {
    for (let k = 0; k < 2; k++) {
      const base = 4300 + k * 450;
      for (let c = 0; c < 9; c++) {
        const s = t + k * 0.17 + c * 0.42;
        for (let p = 0; p < 3; p++) tone(s + p * 0.045, { f: base, peak: 0.05, a: 0.004, dec: 0.03 });
      }
    }
  },
  boing(t) {
    const o = ctx.createOscillator(); o.type = 'triangle';
    o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(420, t + 0.08);
    const l = ctx.createOscillator(); l.frequency.value = 16;
    const lg = ctx.createGain(); lg.gain.setValueAtTime(140, t); lg.gain.exponentialRampToValueAtTime(2, t + 0.9);
    l.connect(lg); lg.connect(o.frequency);
    const g = ctx.createGain(); env(g, t, 0.005, 0.4, 0.9);
    o.connect(g); g.connect(master); o.start(t); l.start(t); o.stop(t + 1); l.stop(t + 1);
  },
  suspense(t) {
    [[98, 0.35], [98, 0.35], [78, 1.8]].forEach(([f, d], i) => {
      const s = t + i * 0.5;
      brass(s, f * 2, d, 0.16, i === 2 ? 3 : 0); brass(s, f, d, 0.2, i === 2 ? 2 : 0); tom(s, 80, 0.5);
    });
    noise(t + 1.0, 2.0, { type: 'lowpass', f: 300, peak: 0.12, a: 0.3, dec: 1.8 });
  },
  risata(t) {
    // "ah-ah-ah" con due formanti della vocale A, sempre piu' bassa e lenta
    const src = ctx.createOscillator(); src.type = 'sawtooth';
    const f1 = ctx.createBiquadFilter(); f1.type = 'bandpass'; f1.frequency.value = 850; f1.Q.value = 6;
    const f2 = ctx.createBiquadFilter(); f2.type = 'bandpass'; f2.frequency.value = 1250; f2.Q.value = 8;
    const g = ctx.createGain(); g.gain.value = 0.0001;
    src.connect(f1); src.connect(f2); f1.connect(g); f2.connect(g); g.connect(master);
    const bursts = 9; let x = t;
    for (let i = 0; i < bursts; i++) {
      const d = 0.11 + i * 0.012, p = 320 - i * 14;
      src.frequency.setValueAtTime(p, x); src.frequency.linearRampToValueAtTime(p * 0.85, x + d);
      g.gain.setValueAtTime(0.0001, x); g.gain.exponentialRampToValueAtTime(0.9 - i * 0.05, x + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, x + d);
      noise(x, 0.04, { f: 1800, q: 1, peak: 0.05, dec: 0.04 });
      x += d + 0.06 + i * 0.008;
    }
    src.start(t); src.stop(x + 0.1);
  },
};

export const SOUND_LABELS = {
  applausi: '👏 Applausi', tamburi: '🥁 Rullo di tamburi', badumtss: '🥁 Ba-dum-tss', trombetta: '🎺 Trombetta triste',
  vittoria: '🎺 Fanfara', ding: '🔔 Ding', sirena: '🚨 Sirena', clacson: '📯 Trombone da stadio', grilli: '🦗 Grilli (silenzio…)',
  boing: '🌀 Boing', suspense: '😱 Suspense', risata: '😂 Risata',
};

const playing = new Set();
/** suona un effetto pronto (nome) o un file dell'archivio (url) */
export function playSound(id, url) {
  duck(2.5);
  if (SYNTH[id]) {
    const c = ac();
    SYNTH[id](c.currentTime + 0.03);
    return;
  }
  if (!url) return;
  const a = new Audio(url);
  a.volume = 1;
  playing.add(a);
  a.onended = () => playing.delete(a);
  applySink(a).finally(() => a.play().catch(() => playing.delete(a)));
}
export function stopSounds() {
  for (const a of playing) a.pause();
  playing.clear();
  if (ctx) { master.disconnect(); master = ctx.createGain(); master.gain.value = 1.0; const comp = ctx.createDynamicsCompressor(); master.connect(comp); comp.connect(ctx.destination); }
}

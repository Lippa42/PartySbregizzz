// Colonna sonora dei giochi, generata al momento (niente file, niente diritti).
// Uno stile per gioco (tensione per i quiz, allegria per la tombola, mistero per l'impostore...),
// un'intensita' che segue le fasi (calma in presentazione e classifica, piena quando si risponde,
// piu' tesa negli ultimi secondi) e si abbassa da sola sotto i pezzi di canzone e gli effetti.
// Tutto con oscillatori e rumore di WebAudio: leggera anche sul Mac mini.

import { followSink } from './outdev.js';

const DUCK = 0.3;            // sotto i pezzi di canzone resta, ma bassa
const LOOK = 0.12;           // secondi programmati in anticipo
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const MAJ = [0, 2, 4, 5, 7, 9, 11], MIN = [0, 2, 3, 5, 7, 8, 10], DOR = [0, 2, 3, 5, 7, 9, 10];

// pattern a 16 passi: x = colpo, o = colpo leggero, . = niente
const STYLES = {
  tensione: { // quiz, indovina l'anno, piu' o meno, immagine, rebus
    bpm: 124, root: 45, scale: MIN, lead: 'square', bassType: 'sawtooth',
    prog: [[0, 5, 3, 4], [0, 3, 5, 4], [0, 6, 5, 4]],
    kick: ['x...x...x...x...', 'x...x...x..xx...'], snare: ['....x.......x...'], hat: ['..x...x...x...x.', 'x.x.x.x.x.x.x.x.'],
    arp: [[0, 2, 4, 2, 0, 2, 4, 7], [0, 4, 2, 4, 7, 4, 2, 4]], bass: ['x..x..x.x..x..x.', 'x.x...x.x.x...x.'], tick: true,
  },
  allegra: { // tombola, sondaggio
    bpm: 112, root: 48, scale: MAJ, lead: 'triangle', bassType: 'triangle', swing: 0.18, bells: true,
    prog: [[0, 3, 4, 0], [0, 5, 3, 4], [3, 4, 0, 5]],
    kick: ['x.......x.......', 'x.....x.x.......'], snare: ['....x.......x...'], hat: ['..x...x...x...x.'],
    arp: [[0, 2, 4, 7, 4, 2], [4, 2, 0, 2, 4, 7]], bass: ['x...x...x...x...', 'x.....x...x.....'], clap: true,
  },
  mistero: { // impostore, chi di noi
    bpm: 92, root: 43, scale: MIN, lead: 'sine', bassType: 'sine', pad: true, sparse: true,
    prog: [[0, 0, 5, 4], [0, 6, 5, 6], [0, 3, 0, 4]],
    kick: ['x.......x..x....', 'x...........x...'], snare: ['............x...'], hat: ['....x.......x...'],
    arp: [[0, 4, 7, 4], [0, 3, 7, 10]], bass: ['x.......x.......'], heart: true,
  },
  creativa: { // disegna e indovina
    bpm: 104, root: 50, scale: DOR, lead: 'triangle', bassType: 'square', swing: 0.12,
    prog: [[0, 3, 0, 3], [0, 4, 3, 1], [0, 2, 3, 4]],
    kick: ['x..x..x...x.....'], snare: ['....x.......x..o'], hat: ['x.x.x.x.x.x.x.x.'],
    arp: [[0, 4, 2, 4, 7, 4], [0, 2, 4, 5, 4, 2]], bass: ['x..x...xx..x....'],
  },
  show: { // giochi con le canzoni: un letto ritmico che non copre la musica vera
    bpm: 118, root: 47, scale: MAJ, lead: 'triangle', bassType: 'sawtooth',
    prog: [[0, 4, 5, 3], [0, 3, 4, 4], [5, 3, 0, 4]],
    kick: ['x...x...x...x...'], snare: ['....x.......x...'], hat: ['..x...x...x...x.'],
    arp: [[0, 2, 4, 2], [4, 2, 0, 2]], bass: ['x..x..x.x.......'], clap: true,
  },
};
const STYLE_OF = { quiz: 'tensione', image: 'tensione', anno: 'tensione', piuomeno: 'tensione', canzone: 'show', continua: 'show', testo: 'show',
  tombola: 'allegra', sondaggio: 'allegra', impostore: 'mistero', chidinoi: 'mistero', disegna: 'creativa' };

export class GameScore {
  constructor() {
    this.on = false; this.style = null; this.level = 1; this.vol = 0.45; this.duckUntil = 0;
    window.addEventListener('ksb-duck', (e) => this.duck(e.detail));
  }
  ac() {
    if (!this.ctx) { this.ctx = new AudioContext({ latencyHint: 'playback' }); followSink(this.ctx); }
    if (!this.master) {
      this.master = this.ctx.createGain(); this.master.gain.value = 0;
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -18; comp.ratio.value = 4; comp.attack.value = 0.005; comp.release.value = 0.2;
      this.bus = this.ctx.createGain(); this.bus.gain.value = 0.9;
      this.bus.connect(comp); comp.connect(this.master); this.master.connect(this.ctx.destination);
      // rumore bianco riusato da batteria e piatti
      const n = this.ctx.sampleRate; const b = this.ctx.createBuffer(1, n, n); const d = b.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
      this.noise = b;
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }
  level01() {
    const master = Math.max(0, Math.min(100, Number(localStorage.getItem('ksb.vol') || 90))) / 100;
    return this.vol * master * (performance.now() < this.duckUntil ? DUCK : 1) * (this.on ? 1 : 0);
  }
  setGain(secs = 0.6) {
    if (!this.master) return;
    const g = this.master.gain, t = this.ctx.currentTime;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(this.level01() * 0.55, t + secs);
  }
  duck(secs) {
    if (!this.on) return;
    const until = performance.now() + Math.max(0.5, +secs || 1.5) * 1000;
    if (until <= this.duckUntil) return;
    this.duckUntil = until; this.setGain(0.25);
    clearTimeout(this.duckT);
    this.duckT = setTimeout(() => this.setGain(1.2), until - performance.now() + 30);
  }

  /** chiamata a ogni stato: {on, game (id), level 0..2, vol, stinger} */
  update({ on, game, level = 1, vol, stinger }) {
    if (vol != null) this.vol = vol;
    const style = STYLE_OF[game] || 'tensione';
    if (on && !this.on) this.start(style);
    else if (!on && this.on) this.stop();
    else if (on && style !== this.style) this.switchTo(style);
    if (on) {
      if (level !== this.level) { this.level = level; }
      if (stinger && stinger !== this.lastStinger) { this.lastStinger = stinger; this.stinger(); }
      this.setGain();
    }
  }
  start(style) {
    this.ac();
    this.on = true; this.switchTo(style);
    this.setGain(1.5);
    if (!this.timer) this.timer = setInterval(() => this.schedule(), 25);
  }
  stop() {
    this.on = false; this.setGain(1.2);
    setTimeout(() => { if (!this.on && this.timer) { clearInterval(this.timer); this.timer = null; } }, 1500);
  }
  switchTo(style) {
    this.style = style; const S = STYLES[style];
    this.S = S; this.step = 0; this.bar = 0; this.next = this.ac().currentTime + 0.1;
    this.variant();
    this.key = S.root + [0, 2, -2, 3, 5][Math.floor(Math.random() * 5)];
  }
  variant() {
    const S = this.S, pick = (a) => a[Math.floor(Math.random() * a.length)];
    this.v = { prog: pick(S.prog), kick: pick(S.kick), snare: pick(S.snare), hat: pick(S.hat), arp: pick(S.arp), bass: pick(S.bass) };
  }

  // ------------------------------------------------------------------ sequencer
  schedule() {
    if (!this.on || !this.S) return;
    const c = this.ctx, S = this.S;
    const sixteenth = 60 / S.bpm / 4;
    while (this.next < c.currentTime + LOOK) {
      const st = this.step % 16;
      const swing = S.swing && st % 2 ? sixteenth * S.swing : 0;
      this.play(st, this.next + swing, sixteenth);
      this.next += sixteenth;
      this.step++;
      if (this.step % 16 === 0) { this.bar++; if (this.bar % 8 === 0) { this.variant(); if (Math.random() < 0.3) this.key += [2, -2, 5, -5][Math.floor(Math.random() * 4)]; } }
    }
  }
  play(st, t, d) {
    const S = this.S, v = this.v, L = this.level;
    const deg = v.prog[this.bar % 4];
    const note = (k, oct = 0) => { const sc = S.scale, n = deg + k; return this.key + sc[((n % 7) + 7) % 7] + 12 * (Math.floor(n / 7) + oct); };
    const hit = (pat) => pat[st] === 'x' ? 1 : pat[st] === 'o' ? 0.5 : 0;
    // batteria
    if (L > 0 && hit(v.kick)) this.kick(t, hit(v.kick));
    if (L > 0 && hit(v.snare)) (S.clap ? this.clap(t) : this.snare(t));
    const hp = L >= 2 ? 'x.x.x.x.x.x.x.x.' : v.hat;
    if (hit(hp)) this.hat(t, L >= 2 && st % 2 ? 0.5 : 0.8);
    if (L >= 2 && st % 4 === 3) this.hat(t + d / 2, 0.35);
    if (S.tick && st % 4 === 0 && L >= 1) this.tick(t);
    if (S.heart && L >= 1 && (st === 0 || st === 3)) this.kick(t, 0.35, 50);
    // basso e accordi
    if (hit(v.bass)) this.bass(t, mtof(note(0, -1)), d * (S.sparse ? 6 : 1.8));
    if (st === 0 && (S.pad || L === 0)) this.pad(t, [note(0), note(2), note(4)].map(mtof), d * 16);
    // arpeggio (non in calma piena: li' solo accordi)
    const every = S.sparse ? 4 : L >= 2 ? 1 : 2;
    if (L >= 1 && st % every === 0) {
      const a = v.arp[(st / every + this.bar * 3) % v.arp.length];
      this.pluck(t, mtof(note(a, 1)), d * (S.sparse ? 3 : 1.4), S.lead);
    }
    if (S.bells && L >= 1 && st === 14 && this.bar % 2 === 1) this.bell(t, mtof(note(4, 2)));
    // riser negli ultimi secondi
    if (L >= 2 && st === 0 && this.bar % 2 === 0) this.riser(t, d * 32);
  }

  // ------------------------------------------------------------------ strumenti
  env(g, t, a, peak, dec, sus = 0.0001) {
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(Math.max(0.0001, sus), t + a + dec);
  }
  osc(type, f, t, dur, peak, dest = this.bus, a = 0.005) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t); this.env(g, t, a, peak, dur);
    o.connect(g); g.connect(dest); o.start(t); o.stop(t + a + dur + 0.05);
    return o;
  }
  noiseHit(t, dur, peak, filt, freq, q = 1) {
    const c = this.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = this.noise; f.type = filt; f.frequency.value = freq; f.Q.value = q;
    this.env(g, t, 0.002, peak, dur);
    s.connect(f); f.connect(g); g.connect(this.bus); s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.05);
  }
  kick(t, vel = 1, f0 = 140) {
    const o = this.osc('sine', f0, t, 0.32, 0.9 * vel);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
  }
  snare(t) { this.noiseHit(t, 0.14, 0.35, 'bandpass', 1800, 0.8); this.osc('triangle', 190, t, 0.08, 0.2); }
  clap(t) { for (const k of [0, 0.012, 0.024]) this.noiseHit(t + k, 0.09, 0.28, 'bandpass', 1400, 1.2); }
  hat(t, vel) { this.noiseHit(t, 0.04, 0.12 * vel, 'highpass', 8000, 0.7); }
  tick(t) { this.osc('square', 2600, t, 0.015, 0.04); }
  bass(t, f, dur) {
    const c = this.ctx, lp = c.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.setValueAtTime(900, t); lp.frequency.exponentialRampToValueAtTime(220, t + dur);
    lp.connect(this.bus);
    this.osc(this.S.bassType, f, t, dur, 0.32, lp);
  }
  pluck(t, f, dur, type) {
    const c = this.ctx, lp = c.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = type === 'square' ? 2400 : 4000; lp.connect(this.bus);
    this.osc(type, f, t, dur, type === 'square' ? 0.07 : 0.12, lp);
  }
  pad(t, fs, dur) {
    const c = this.ctx, lp = c.createBiquadFilter(), g = c.createGain();
    lp.type = 'lowpass'; lp.frequency.value = 1100; lp.connect(g); g.connect(this.bus);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.06, t + dur * 0.3); g.gain.linearRampToValueAtTime(0.0001, t + dur);
    for (const f of fs) for (const det of [-6, 6]) { const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = det; o.connect(lp); o.start(t); o.stop(t + dur + 0.05); }
  }
  bell(t, f) { this.osc('sine', f, t, 1.2, 0.1); this.osc('sine', f * 2.76, t, 0.5, 0.03); }
  riser(t, dur) {
    const c = this.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = this.noise; s.loop = true; f.type = 'bandpass'; f.Q.value = 2;
    f.frequency.setValueAtTime(400, t); f.frequency.exponentialRampToValueAtTime(6000, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.05, t + dur * 0.95); g.gain.linearRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(this.bus); s.start(t); s.stop(t + dur + 0.05);
  }
  /** piccolo "ta-daa" quando arriva la risposta giusta */
  stinger() {
    if (!this.ctx || !this.S) return;
    const t = this.ctx.currentTime + 0.02, k = this.key + 12;
    [0, 4, 7, 12].forEach((s, i) => this.osc('triangle', mtof(k + (this.S.scale === MAJ ? s : [0, 3, 7, 12][i])), t + i * 0.07, 0.6, 0.12));
    this.noiseHit(t, 0.6, 0.08, 'highpass', 5000);
  }
}

/** dallo stato della festa: che musica serve adesso */
export function scoreFor(st, elapsed = 0) {
  const set = st?.staff?.settings || {};
  if (!st || set.game_score === false) return { on: false };
  const gmOn = !!(st.gmusic && st.gmusic.on && st.gmusic.track);       // la playlist della regia ha la precedenza
  const vol = set.score_vol ?? 0.45;
  const left = (x) => (x == null ? 99 : x - elapsed);                  // lo stato arriva ogni tanto: si conta da soli
  if (st.mode === 'quiz' && st.quiz) {
    const q = st.quiz;
    const level = q.phase === 'question' ? (left(q.left) <= 8 ? 2 : 1) : 0;
    return { on: !gmOn && q.phase !== 'end', game: 'quiz', level, vol, stinger: q.phase === 'reveal' ? `q${q.idx}` : null };
  }
  if (st.mode === 'image' && st.image) return { on: !gmOn && st.image.phase !== 'end', game: 'image', level: st.image.phase === 'round' ? 1 : 0, vol };
  if (st.mode === 'gioco' && st.game) {
    const g = st.game;
    if (g.phase === 'end' || g.phase === 'solo' || g.paused) return { on: false };          // a cappella: silenzio
    const calm = ['lobby', 'board', 'reveal', 'pass', 'choose'].includes(g.phase);
    const timed = g.total && g.left != null && g.left > 0;
    const level = calm ? 0 : timed && left(g.left) <= 8 ? 2 : 1;
    return { on: !gmOn, game: g.id, level, vol, stinger: g.phase === 'reveal' ? `${g.id}${g.round}` : null };
  }
  return { on: false };
}

// Sfondi animati per i giochi. Riusa i temi del karaoke, ma il "ritmo" non viene da una canzone:
// c'e' un battito di base che accelera negli ultimi secondi del timer ed esplode sugli eventi
// (domanda nuova, risposta giusta, prenotazione...).
import { Rhythm, THEMES, createTheme } from './themes.js';

export const GAME_THEMES = THEMES.filter((t) => t.id !== 'video');
export const LOOK_DEFAULT = { theme: 'random', change: 'game', intensity: 0.55 };

export function loadLook() {
  try { return { ...LOOK_DEFAULT, ...JSON.parse(localStorage.getItem('ksb.gameLook') || '{}') }; } catch { return { ...LOOK_DEFAULT }; }
}
export function saveLook(look) {
  try { localStorage.setItem('ksb.gameLook', JSON.stringify(look)); } catch { /* */ }
}

class GameRhythm extends Rhythm {
  constructor() {
    super({ fps: 30, curves: {}, beats: [], downbeats: [], bpm: 100 });
    this.level = 0.55;      // intensita' scelta
    this.urgency = 0;       // 0..1 negli ultimi secondi del timer
    this.boost = 0;         // energia degli eventi, decade
    this.boostAt = 0;
    this.next = 0; this.n = 0;
  }
  get bpm() { return 92 + 70 * this.urgency + 20 * this.level; }
  update(t) {
    if (!this.next) this.next = t;
    while (this.next <= t) {
      this.a.beats.push(this.next);
      if (this.n++ % 4 === 0) this.a.downbeats.push(this.next);
      this.next += 60 / this.bpm;
    }
    if (this.a.beats.length > 80) this.a.beats.splice(0, 40);
    if (this.a.downbeats.length > 30) this.a.downbeats.splice(0, 15);
  }
  excite(t, amount = 1) {
    this.boost = Math.min(1.6, this._boost(t) + amount);
    this.boostAt = t;
    this.a.beats.push(t); this.a.downbeats.push(t);   // un "colpo" subito: fuochi, coriandoli, flash
  }
  _boost(t) { return this.boost * Math.exp(-(t - this.boostAt) * 1.4); }
  curve(name, t) {
    const p = this.pulse(t, 0.3), b = this._boost(t);
    const base = this.level * (0.55 + 0.45 * this.urgency);
    const v = {
      bass: base * 0.6 + p * (0.35 + this.level * 0.4) + b * 0.5,
      energy: base + 0.15 * Math.sin(t * 0.7) + b * 0.6,
      intensity: base * 0.9 + 0.1 * Math.sin(t * 0.31) + b * 0.4,
      mid: base * 0.7 + 0.2 * Math.sin(t * 1.3) + b * 0.3,
      high: base * 0.5 + 0.25 * Math.abs(Math.sin(t * 2.1)) + b * 0.3,
    }[name] ?? base;
    return Math.max(0, Math.min(1, v));
  }
  bands(t) {
    const p = this.pulse(t, 0.28), b = this._boost(t), base = this.level * (0.6 + 0.4 * this.urgency);
    return Array.from({ length: 12 }, (_, k) => {
      const w = 0.5 + 0.5 * Math.sin(t * (2.2 + k * 0.37) + k * 1.9);
      return Math.max(0, Math.min(1, base * (0.4 + 0.6 * w) + p * (1 - k / 14) * 0.6 + b * 0.4));
    });
  }
}

export class GameBackground {
  constructor(canvas) {
    this.c = canvas; this.R = new GameRhythm(); this.theme = null; this.id = null;
    this.raf = 0; this.t0 = performance.now(); this.look = loadLook(); this.running = false;
  }
  now() { return (performance.now() - this.t0) / 1000; }
  setLook(look) {
    const prev = this.look;
    this.look = { ...LOOK_DEFAULT, ...look };
    this.R.level = this.look.intensity;
    if (!this.theme || prev.theme !== this.look.theme) this.pick();
  }
  pick() {
    let id = this.look.theme;
    if (id === 'random') {
      const pool = GAME_THEMES.filter((t) => t.id !== this.id);
      id = pool[Math.floor(Math.random() * pool.length)].id;
    }
    if (id === this.id && this.theme) return;
    this.theme?.dispose?.();
    this.id = id;
    this.theme = createTheme(id, this.c, null, false);
  }
  /** cambio tema "a ogni partita" o "a ogni domanda" quando il tema e' a caso */
  newRound(kind) {
    if (this.look.theme !== 'random') return;
    if (this.look.change === kind || (this.look.change === 'question' && kind === 'game')) this.pick();
  }
  excite(amount) { this.R.excite(this.now(), amount); }
  urgency(v) { this.R.urgency = Math.max(0, Math.min(1, v)); }
  start() {
    if (this.running) return;
    this.running = true;
    if (!this.theme) this.pick();
    const loop = () => {
      if (!this.running) return;
      if (!this.c.isConnected || this.c.closest('.hidden')) { this.stop(); return; }   // schermo chiuso: si ferma
      const t = this.now();
      this.R.update(t);
      try { this.theme.draw(t, this.R); } catch (e) { console.error(e); this.pick(); }
      this.raf = requestAnimationFrame(loop);
    };
    loop();
  }
  stop() { this.running = false; cancelAnimationFrame(this.raf); }
}

/** coriandoli in DOM (sopra lo sfondo, sotto i testi) */
export function confetti(host, n = 90, colors = ['#ff3d9a', '#37e2ff', '#ffd36b', '#3ddc97', '#a64dff', '#fff']) {
  const box = document.createElement('div');
  box.className = 'st-confetti';
  for (let i = 0; i < n; i++) {
    const s = document.createElement('i');
    const x = Math.random() * 100, dx = (Math.random() - 0.5) * 40, rot = Math.random() * 720 - 360;
    s.style.cssText = `left:${x}%;background:${colors[i % colors.length]};--dx:${dx}vw;--rot:${rot}deg;animation-delay:${Math.random() * 0.4}s;animation-duration:${2.2 + Math.random() * 1.6}s;width:${0.8 + Math.random() * 0.9}vh;height:${1.2 + Math.random() * 1.2}vh`;
    box.append(s);
  }
  host.append(box);
  setTimeout(() => box.remove(), 4500);
}

import { followSink } from './outdev.js';
import { duck } from './musicbed.js';
// Audio dei giochi musicali (Indovina la canzone, Completa il testo): suona sul PC il pezzo
// che il motore indica (base, e voce se serve), perfettamente a tempo, con dissolvenze.
export class GameAudio {
  constructor(getApi) {
    this.getApi = getApi;
    this.ctx = null; this.cache = new Map(); this.seq = null; this.nodes = [];
  }
  ac() {
    if (!this.ctx) { this.ctx = new AudioContext({ latencyHint: 'interactive' }); followSink(this.ctx); this.out = this.ctx.createGain(); this.out.gain.value = this.level(); this.out.connect(this.ctx.destination); }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }
  /** volume: quello del karaoke (cursore del lettore) per il volume dei giochi scelto dalla regia */
  level() {
    const master = Math.max(0, Math.min(100, Number(localStorage.getItem('ksb.vol') || 90))) / 100;
    return master * (this.gvol ?? 0.7);
  }
  setLevel() {
    if (!this.out) return;
    const v = this.level();
    if (Math.abs(this.out.gain.value - v) > 0.005) this.out.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }
  // solo il pezzo che serve, gia' mixato dal motore (WAV): pronto in pochi millisecondi
  async clipBuffer(clip) {
    const k = `${clip.song}|${clip.start}|${clip.dur}|${clip.voice ? 1 : 0}`;
    if (!this.cache.has(k)) {
      const p = (async () => {
        const r = await fetch(this.getApi().media(`/library/${clip.song}/clip?start=${clip.start}&dur=${clip.dur + 0.3}&voice=${clip.voice ? 1 : 0}`));
        if (!r.ok) throw new Error(`audio ${r.status}`);
        return this.ac().decodeAudioData(await r.arrayBuffer());
      })();
      this.cache.set(k, p);
      p.catch(() => this.cache.delete(k));
      while (this.cache.size > 6) this.cache.delete(this.cache.keys().next().value);
    }
    return this.cache.get(k);
  }
  /** stato del gioco (vista "host"): parte un pezzo nuovo quando cambia "seq"; "next" si prepara prima */
  async update(st) {
    if (st && st.scene && st.scene.gvol != null) this.gvol = st.scene.gvol;
    this.setLevel();
    const g = st && st.mode === 'gioco' ? st.game : null;
    const clip = g ? g.clip : null;
    if (g && g.next_clip) this.clipBuffer(g.next_clip).catch(() => {});
    if (!clip) { if (this.seq !== null) { this.seq = null; this.stop(); } return; }
    if (clip.seq === this.seq) return;
    this.seq = clip.seq;
    const mine = clip.seq;
    try {
      const buf = await this.clipBuffer(clip);
      if (this.seq !== mine) return;
      this.stop(0.25);
      const c = this.ac();
      const t0 = c.currentTime + 0.03, dur = Math.max(0.5, clip.dur);
      const g2 = c.createGain();
      g2.gain.setValueAtTime(0.0001, t0);
      g2.gain.exponentialRampToValueAtTime(1, t0 + 0.12);
      g2.gain.setValueAtTime(1, t0 + Math.max(0.2, dur - 0.5));
      g2.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      g2.connect(this.out);
      const s = c.createBufferSource(); s.buffer = buf; s.connect(g2); s.start(t0, 0, dur + 0.05);
      this.nodes = [g2, s];
      // quando si SENTE davvero: tempo di avvio + ritardo dell'uscita audio (Scarlett, HDMI...)
      const outLat = (c.outputLatency || 0) + (c.baseLatency || 0);
      this.started = { seq: mine, at: performance.now() + (t0 - c.currentTime + outLat) * 1000 };
      duck(dur + 0.4);
      this.onStart?.(clip, this.started.at);
    } catch (e) { console.warn('audio del gioco', e); }
  }
  stop(fade = 0.15) {
    const [g, ...srcs] = this.nodes;
    this.nodes = [];
    if (!g || !this.ctx) return;
    const t = this.ctx.currentTime;
    try { g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value || 0.0001, t); g.gain.exponentialRampToValueAtTime(0.0001, t + fade); } catch { /* */ }
    srcs.forEach((s) => { try { s.stop(t + fade + 0.02); } catch { /* */ } });
  }
}

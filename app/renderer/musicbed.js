// Musica sotto al collage: brani della libreria a caso (solo base, o base + voce), con dissolvenza
// tra un brano e l'altro. Le dissolvenze sono programmate nel motore audio (non dipendono dai
// timer della pagina); base e voce sono due file e la voce viene tenuta a tempo con la base
// correggendo piano la velocita' (nessun salto udibile).

import { followSink } from './outdev.js';

const FADE = 3;            // secondi di dissolvenza tra un brano e l'altro

let ctx = null;
function ac() {
  if (!ctx) { ctx = new AudioContext(); followSink(ctx); }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

class Track {
  /** urls: {inst, voc?} — "inst" e' il file principale (base, o un mp3 intero) */
  constructor(bed, song, urls) {
    this.bed = bed; this.song = song;
    this.inst = new Audio(urls.inst);
    this.voc = urls.voc ? new Audio(urls.voc) : null;
    const c = ac();
    this.gain = c.createGain();
    this.gain.gain.value = 0;
    this.gain.connect(bed.out);
    for (const a of this.parts()) {
      a.preload = 'auto'; a.preservesPitch = true; a.crossOrigin = 'anonymous';
      c.createMediaElementSource(a).connect(this.gain);
    }
    // a ogni avanzamento del brano: voce a tempo, e il prossimo brano qualche secondo prima della fine
    this.inst.addEventListener('timeupdate', () => this.onTime());
    this.inst.addEventListener('ended', () => this.onTime(true));
  }
  parts() { return [this.inst, this.voc].filter(Boolean); }
  async start() {
    await Promise.all(this.parts().map((a) => new Promise((r, j) => {
      if (a.readyState >= 3) return r();
      a.addEventListener('canplay', r, { once: true }); a.addEventListener('error', () => j(new Error('file audio')), { once: true });
    })));
    await Promise.all(this.parts().map((a) => a.play()));
    this.ramp(1, FADE);
  }
  ramp(to, secs) {
    const g = this.gain.gain, t = ac().currentTime;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(to, t + secs);
  }
  onTime(ended) {
    if (this.voc && !this.inst.paused) {
      const diff = this.inst.currentTime - this.voc.currentTime;
      if (Math.abs(diff) > 0.3) { this.voc.currentTime = this.inst.currentTime; this.voc.playbackRate = 1; }
      else this.voc.playbackRate = 1 + Math.max(-0.04, Math.min(0.04, diff * 0.5));
    }
    const left = (this.inst.duration || 0) - this.inst.currentTime;
    if (!this.leaving && (ended || (this.inst.duration && left < FADE + 0.3))) { this.leaving = true; this.bed.next(this); this.fadeOut(); }
  }
  fadeOut() {
    if (this.gone) return;
    this.gone = true; this.leaving = true;
    this.ramp(0, FADE);
    setTimeout(() => this.stop(), FADE * 1000 + 300);
  }
  stop() {
    for (const a of this.parts()) { a.pause(); a.removeAttribute('src'); a.load(); }
    try { this.gain.disconnect(); } catch { /* */ }
    this.bed.tracks = this.bed.tracks.filter((x) => x !== this);
  }
}

export class MusicBed {
  constructor(api) {
    this.api = api; this.cfg = null; this.tracks = []; this.songs = null; this.key = '';
    this.played = new Set(); this.fails = 0;
  }
  /** cfg: {music: 'off'|'basi'|'voce', mcoll, mvol} oppure null per fermare */
  update(cfg) {
    const on = !!(cfg && cfg.music && cfg.music !== 'off');
    if (on) {
      if (!this.out) { this.out = ac().createGain(); this.out.gain.value = 0; this.out.connect(ac().destination); }
      const v = Math.max(0, Math.min(1, cfg.mvol ?? 0.7));
      if (this.vol !== v) { this.vol = v; const t = ac().currentTime; this.out.gain.cancelScheduledValues(t); this.out.gain.setTargetAtTime(v, t, 0.15); }
    }
    const key = on ? `${cfg.music}|${cfg.mcoll || ''}` : '';
    if (key === this.key) return;
    this.key = key; this.cfg = on ? cfg : null; this.songs = null;
    for (const t of [...this.tracks]) t.fadeOut();
    if (on) this.loadSongs();
  }
  async loadSongs() {
    const key = this.key;
    try {
      let songs = (await this.api.get('/library')).filter((s) => s.status === 'ready' && (s.files || []).includes('instrumental.ogg'));
      if (this.cfg?.mcoll) {
        const c = (await this.api.get('/collections')).find((x) => x.id === this.cfg.mcoll);
        if (c) { const ids = new Set(c.songs); songs = songs.filter((s) => ids.has(s.id)); }
      }
      if (key !== this.key) return;
      this.songs = songs; this.played.clear(); this.fails = 0;
      this.next();
    } catch (e) { console.warn('musica del collage', e); }
  }
  pick() {
    if (!this.songs?.length) return null;
    let left = this.songs.filter((s) => !this.played.has(s.id));
    if (!left.length) { this.played.clear(); left = this.songs; }
    const s = left[Math.floor(Math.random() * left.length)];
    this.played.add(s.id);
    return s;
  }
  async next() {
    if (!this.cfg) return;
    const s = this.pick();
    if (!s) return;
    const key = this.key;
    const voc = this.cfg.music === 'voce' && (s.files || []).includes('vocals.ogg');
    const t = new Track(this, s, { inst: this.api.file(s.id, 'instrumental.ogg'), voc: voc ? this.api.file(s.id, 'vocals.ogg') : null });
    this.tracks.push(t);
    try {
      await t.start();
      this.fails = 0;
      if (key !== this.key) t.fadeOut();
    } catch (e) {
      console.warn('brano saltato', s.title, e);
      t.stop();
      if (++this.fails < 5 && key === this.key) setTimeout(() => this.next(), 500);
    }
  }
  dispose() { this.update(null); }
}


// ---------------------------------------------------------------- musica dei giochi
// La coda la decide il motore (regia dal telefono); qui si suona il brano indicato, con dissolvenza,
// e il volume si abbassa da solo quando il gioco "parla" (pezzi di canzone, effetti sonori).
const DUCK = 0.25;
export function duck(secs = 1.5) { window.dispatchEvent(new CustomEvent('ksb-duck', { detail: secs })); }

export class GameMusic {
  constructor(api) {
    this.api = api; this.tracks = []; this.cur = null; this.key = ''; this.vol = 0.5; this.duckUntil = 0;
    window.addEventListener('ksb-duck', (e) => this.duck(e.detail));
  }
  ensure() {
    if (this.out) return;
    this.out = ac().createGain(); this.out.gain.value = 0; this.out.connect(ac().destination);
  }
  level() {
    const master = Math.max(0, Math.min(100, Number(localStorage.getItem('ksb.vol') || 90))) / 100;
    return this.vol * master * (performance.now() < this.duckUntil ? DUCK : 1);
  }
  setLevel(secs = 0.3) {
    if (!this.out) return;
    const g = this.out.gain, t = ac().currentTime;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(this.level(), t + secs);
  }
  duck(secs) {
    if (!this.cur) return;
    const until = performance.now() + Math.max(0.5, +secs || 1.5) * 1000;
    if (until <= this.duckUntil) return;
    this.duckUntil = until;
    this.setLevel(0.25);
    clearTimeout(this.duckT);
    this.duckT = setTimeout(() => this.setLevel(1.2), until - performance.now() + 30);
  }
  /** gm: vista "host" del motore {on, vol, seq, track} */
  update(gm) {
    const tr = gm && gm.on ? gm.track : null;
    if (gm && gm.vol != null && gm.vol !== this.vol) { this.vol = gm.vol; this.setLevel(); }
    const key = tr ? `${tr.tid}|${gm.seq}` : '';
    if (key === this.key) return;
    this.key = key;
    for (const t of [...this.tracks]) t.fadeOut();
    this.cur = null;
    if (!tr) return;
    this.ensure(); this.setLevel();
    const urls = tr.kind === 'song'
      ? { inst: this.api.file(tr.sid, 'instrumental.ogg'), voc: tr.voice ? this.api.file(tr.sid, 'vocals.ogg') : null }
      : { inst: this.api.media(`/party/gmusic/file/${tr.tid}`) };
    const t = new Track(this, tr, urls);
    t.gm = { tid: tr.tid, seq: gm.seq };
    this.tracks.push(t); this.cur = t;
    t.start().catch((e) => { console.warn('musica dei giochi', tr.title, e); t.stop(); this.onEnded?.(t.gm); });
  }
  /** chiamata dal brano qualche secondo prima della fine: si chiede al motore il prossimo */
  next(t) { if (t && t.gm) this.onEnded?.(t.gm); }
  dispose() { this.update(null); }
}

import { EqTheme, DiscoTheme, FireworksTheme, PartyTheme, SpaceTheme, OceanTheme, LavaTheme, BlobsTheme,
  ArcadeTheme, TunnelTheme, LaserTheme, XmasTheme } from './themes-extra.js';

// Sfondi a ritmo. Ogni tema riceve il tempo del brano e l'analisi (curve a N fps, beat).

export class Rhythm {
  constructor(analysis) {
    this.a = analysis || { fps: 30, curves: {}, beats: [], downbeats: [], bpm: 110 };
    this.fps = this.a.fps || 30;
  }
  curve(name, t) {
    const c = this.a.curves?.[name];
    if (!c || !c.length) return 0;
    const x = t * this.fps;
    const i = Math.max(0, Math.min(c.length - 1, Math.floor(x)));
    const j = Math.min(c.length - 1, i + 1);
    const f = x - Math.floor(x);
    return c[i] * (1 - f) + c[j] * f;
  }
  static _last(arr, t) {
    let lo = 0, hi = arr.length - 1, r = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m] <= t) { r = m; lo = m + 1; } else hi = m - 1; }
    return r;
  }
  /** 1 sul colpo, decade a 0 in `decay` secondi */
  pulse(t, decay = 0.25, down = false) {
    const arr = down ? this.a.downbeats : this.a.beats;
    if (!arr || !arr.length) return 0;
    const i = Rhythm._last(arr, t);
    if (i < 0) return 0;
    const dt = t - arr[i];
    return dt < decay ? Math.pow(1 - dt / decay, 2) : 0;
  }
  get bpm() { return this.a.bpm || 110; }
  /** quanti beat (o battere) cadono in (t0, t1] — per far partire effetti "sul colpo" */
  crossed(t0, t1, down = false) {
    const arr = down ? this.a.downbeats : this.a.beats;
    if (!arr || !arr.length || t1 <= t0 || t1 - t0 > 1) return 0;
    return Rhythm._last(arr, t1) - Rhythm._last(arr, t0);
  }
  /** 12 bande 0..1 (dai dati dell'analisi, o ricostruite da bassi/medi/acuti per i brani vecchi) */
  bands(t) {
    const B = this.a.bands;
    if (B && B.length) {
      const x = t * (this.a.bands_fps || 15);
      const i = Math.max(0, Math.min(B.length - 1, Math.floor(x)));
      const j = Math.min(B.length - 1, i + 1);
      const f = x - Math.floor(x);
      return B[i].map((v, k) => v * (1 - f) + B[j][k] * f);
    }
    const lo = this.curve('bass', t), mi = this.curve('mid', t), hi = this.curve('high', t);
    return Array.from({ length: 12 }, (_, k) => {
      const p = k / 11;
      const v = p < 0.5 ? lo * (1 - p * 2) + mi * p * 2 : mi * (1 - (p - 0.5) * 2) + hi * (p - 0.5) * 2;
      return Math.max(0, Math.min(1, v * (0.85 + 0.15 * Math.sin(t * 7 + k * 1.7))));
    });
  }
}

function fitCanvas(canvas, scale) {
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5) * scale * (window.KSB_LOWPOWER ? 0.6 : 1);
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  return [w, h];
}

// ---------------------------------------------------------------------------- Neon synthwave
class NeonTheme {
  constructor(canvas) {
    this.c = canvas; this.ctx = canvas.getContext('2d');
    const rnd = mulberry(7);
    this.stars = Array.from({ length: 140 }, () => ({ x: rnd(), y: rnd() * 0.55, r: rnd() * 1.4 + 0.3, p: rnd() * 6.28 }));
  }
  get colors() {
    return { base: 'rgba(255,255,255,.94)', fill: 'linear-gradient(90deg,#37e2ff,#ff3d9a 60%,#ffcc4d)', glow: '18px', glowc: 'rgba(255,61,154,.85)', cd: '#37e2ff', y: '66%' };
  }
  draw(t, R) {
    const [w, h] = fitCanvas(this.c, 1);
    const g = this.ctx;
    const bass = R.curve('bass', t), energy = R.curve('energy', t), inten = R.curve('intensity', t);
    const beat = R.pulse(t, 0.22), down = R.pulse(t, 0.5, true);
    const hz = h * 0.6;

    // cielo
    const sky = g.createLinearGradient(0, 0, 0, hz);
    sky.addColorStop(0, '#07021a');
    sky.addColorStop(0.55, `hsl(${275 - inten * 20} 70% ${12 + inten * 6}%)`);
    sky.addColorStop(1, `hsl(${325 - inten * 10} 85% ${30 + energy * 10}%)`);
    g.fillStyle = sky; g.fillRect(0, 0, w, hz + 1);

    // stelle
    for (const s of this.stars) {
      const a = 0.35 + 0.35 * Math.sin(t * 1.7 + s.p) + beat * 0.3;
      g.fillStyle = `rgba(255,255,255,${Math.max(0, Math.min(1, a))})`;
      g.fillRect(s.x * w, s.y * h, s.r * (w / 1400), s.r * (w / 1400));
    }

    // sole a strisce
    const r = Math.min(w, h) * (0.2 + bass * 0.018 + down * 0.012);
    const cx = w / 2, cy = hz - r * 0.32;
    g.save();
    g.shadowColor = 'rgba(255,90,170,.9)'; g.shadowBlur = r * (0.35 + beat * 0.25);
    const sun = g.createLinearGradient(0, cy - r, 0, cy + r);
    sun.addColorStop(0, '#ffe66b'); sun.addColorStop(0.5, '#ff8a5c'); sun.addColorStop(1, '#ff2f9a');
    g.fillStyle = sun;
    g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
    g.restore();
    g.fillStyle = sky;
    const off = (t * 0.25) % 1;
    for (let k = 0; k < 9; k++) {
      const yy = cy + r * (0.05 + (k + off) * 0.12);
      const th = r * (0.012 + (k + off) * 0.011);
      if (yy > cy - r && yy < cy + r) {
        const sg = g.createLinearGradient(0, 0, 0, hz);
        sg.addColorStop(0, '#07021a'); sg.addColorStop(1, `hsl(${325 - inten * 10} 85% ${30 + energy * 10}%)`);
        g.fillStyle = sg; g.fillRect(cx - r - 2, yy, 2 * r + 4, th);
      }
    }

    // montagne
    g.fillStyle = '#12052a';
    g.beginPath(); g.moveTo(0, hz);
    for (let x = 0; x <= w; x += w / 40) {
      const n = Math.sin(x * 0.006) * 0.5 + Math.sin(x * 0.017 + 1.3) * 0.3 + Math.sin(x * 0.041) * 0.2;
      const edge = Math.abs(x - cx) / (w / 2);
      g.lineTo(x, hz - (Math.max(0, n) * 0.6 + 0.15) * h * 0.09 * (0.3 + edge));
    }
    g.lineTo(w, hz); g.fill();

    // pavimento a griglia
    const fl = g.createLinearGradient(0, hz, 0, h);
    fl.addColorStop(0, '#1a0633'); fl.addColorStop(1, '#05010d');
    g.fillStyle = fl; g.fillRect(0, hz, w, h - hz);
    g.save();
    g.beginPath(); g.rect(0, hz, w, h - hz); g.clip();
    const glowA = 0.55 + beat * 0.45;
    g.strokeStyle = `rgba(255,61,154,${glowA})`;
    g.shadowColor = '#ff3d9a'; g.shadowBlur = 8 + beat * 14;
    g.lineWidth = Math.max(1, w / 900);
    const speed = (R.bpm / 60) * 0.5;
    const phase = (t * speed) % 1;
    for (let k = 0; k < 18; k++) {
      const z = (k + 1 - phase);
      const y = hz + (h - hz) * (1 / z) * 0.9;
      if (y < hz || y > h) continue;
      g.globalAlpha = Math.min(1, (y - hz) / ((h - hz) * 0.25));
      g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
    }
    g.globalAlpha = 1;
    g.strokeStyle = `rgba(55,226,255,${0.45 + bass * 0.4})`; g.shadowColor = '#37e2ff';
    for (let k = -14; k <= 14; k++) {
      g.beginPath(); g.moveTo(cx + k * w * 0.012, hz); g.lineTo(cx + k * w * 0.16, h); g.stroke();
    }
    g.restore();

    // fascia scura dietro al testo (leggibilita')
    g.save();
    g.translate(w / 2, h * 0.66); g.scale(1, 0.32);
    const band = g.createRadialGradient(0, 0, 0, 0, 0, w * 0.5);
    band.addColorStop(0, 'rgba(5,1,15,.62)'); band.addColorStop(0.7, 'rgba(5,1,15,.35)'); band.addColorStop(1, 'rgba(5,1,15,0)');
    g.fillStyle = band; g.fillRect(-w / 2, -w / 2, w, w);
    g.restore();

    // bagliore all'orizzonte
    const hg = g.createLinearGradient(0, hz - h * 0.04, 0, hz + h * 0.06);
    hg.addColorStop(0, 'rgba(255,61,154,0)'); hg.addColorStop(0.5, `rgba(255,61,154,${0.35 + beat * 0.3})`); hg.addColorStop(1, 'rgba(255,61,154,0)');
    g.fillStyle = hg; g.fillRect(0, hz - h * 0.04, w, h * 0.1);
  }
  dispose() {}
}

// ---------------------------------------------------------------------------- Moderno minimal
class MinimalTheme {
  constructor(canvas) {
    this.c = canvas; this.ctx = canvas.getContext('2d');
    this.blobs = [
      { h: 330, sx: 0.13, sy: 0.17, px: 0, py: 1 },
      { h: 270, sx: 0.09, sy: 0.12, px: 2, py: 0.5 },
      { h: 190, sx: 0.11, sy: 0.08, px: 4, py: 3 },
      { h: 20, sx: 0.07, sy: 0.1, px: 1, py: 5 },
    ];
  }
  get colors() {
    return { base: 'rgba(255,255,255,.55)', fill: 'linear-gradient(90deg,#ffffff,#ffffff)', glow: '10px', glowc: 'rgba(255,255,255,.55)', cd: '#ffffff' };
  }
  draw(t, R) {
    const [w, h] = fitCanvas(this.c, 0.5);   // sfumature: meta' risoluzione basta e avanza
    const g = this.ctx;
    const energy = R.curve('energy', t), bass = R.curve('bass', t), inten = R.curve('intensity', t);
    const beat = R.pulse(t, 0.35);
    const shift = t * 4 + inten * 40;
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = `hsl(${(250 + shift * 0.3) % 360} 45% ${6 + inten * 4}%)`;
    g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = 'lighter';
    const m = Math.max(w, h);
    this.blobs.forEach((b, i) => {
      const x = w * (0.5 + 0.38 * Math.sin(t * b.sx + b.px));
      const y = h * (0.5 + 0.36 * Math.cos(t * b.sy + b.py));
      const r = m * (0.32 + 0.1 * energy + (i === 0 ? 0.06 * bass : 0) + 0.03 * beat);
      const hueV = (b.h + shift) % 360;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, `hsla(${hueV} 85% 58% / ${0.42 + 0.2 * inten})`);
      gr.addColorStop(1, `hsla(${hueV} 85% 50% / 0)`);
      g.fillStyle = gr; g.fillRect(0, 0, w, h);
    });
    g.globalCompositeOperation = 'source-over';
    // velo scuro al centro per leggibilita'
    const v = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, m * 0.5);
    v.addColorStop(0, 'rgba(0,0,0,.35)'); v.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = v; g.fillRect(0, 0, w, h);
  }
  dispose() {}
}

// ---------------------------------------------------------------------------- Video originale sfocato
class VideoTheme {
  constructor(canvas, video) {
    this.c = canvas; this.v = video; this.ctx = canvas.getContext('2d');
    video.classList.remove('hidden');
    this.last = '';
  }
  get colors() {
    return { base: 'rgba(255,255,255,.95)', fill: 'linear-gradient(90deg,#ffcc4d,#ff3d9a)', glow: '16px', glowc: 'rgba(255,170,60,.8)', cd: '#ffcc4d' };
  }
  draw(t, R) {
    const [w, h] = fitCanvas(this.c, 0.25);
    this.ctx.fillStyle = '#000'; this.ctx.fillRect(0, 0, w, h);
    const b = 0.36 + R.curve('bass', t) * 0.1 + R.pulse(t, 0.3, true) * 0.08;
    const f = `blur(22px) brightness(${b.toFixed(2)}) saturate(1.35)`;
    if (f !== this.last) { this.v.style.filter = f; this.last = f; }
  }
  dispose() { this.v.classList.add('hidden'); this.v.style.filter = ''; }
}

export const THEMES = [
  { id: 'neon', label: 'Neon synthwave', group: 'Atmosfera', cls: NeonTheme },
  { id: 'minimal', label: 'Moderno minimal', group: 'Atmosfera', cls: MinimalTheme },
  { id: 'video', label: 'Video originale', group: 'Atmosfera', cls: VideoTheme },
  { id: 'space', label: 'Viaggio spaziale', group: 'Atmosfera', cls: SpaceTheme },
  { id: 'ocean', label: 'Onde al tramonto', group: 'Atmosfera', cls: OceanTheme },
  { id: 'lava', label: 'Lampada lava', group: 'Atmosfera', cls: LavaTheme },
  { id: 'eq', label: 'Equalizzatore', group: 'Festa', cls: EqTheme },
  { id: 'disco', label: 'Discoteca', group: 'Festa', cls: DiscoTheme },
  { id: 'laser', label: 'Laser show', group: 'Festa', cls: LaserTheme },
  { id: 'tunnel', label: 'Tunnel neon', group: 'Festa', cls: TunnelTheme },
  { id: 'fireworks', label: 'Fuochi d\'artificio', group: 'Festa', cls: FireworksTheme },
  { id: 'party', label: 'Coriandoli e palloncini', group: 'Simpatici', cls: PartyTheme },
  { id: 'blobs', label: 'Ballerini', group: 'Simpatici', cls: BlobsTheme },
  { id: 'arcade', label: 'Arcade 8-bit', group: 'Simpatici', cls: ArcadeTheme },
  { id: 'xmas', label: 'Natale', group: 'Simpatici', cls: XmasTheme },
];

export function createTheme(name, canvas, video, hasVideo) {
  if (name === 'video' && !hasVideo) name = 'minimal';
  const g = canvas.getContext('2d');   // il contesto e' condiviso tra i temi: si riparte puliti
  g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
  g.shadowBlur = 0; g.shadowColor = 'transparent'; g.imageSmoothingEnabled = true; g.filter = 'none';
  g.clearRect(0, 0, canvas.width, canvas.height);
  const T = (THEMES.find((x) => x.id === name) || THEMES[0]).cls;
  return T === VideoTheme ? new VideoTheme(canvas, video) : new T(canvas);
}

function mulberry(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// Sfondi aggiuntivi a ritmo. Ogni tema: draw(t, R) con t = tempo del brano, R = Rhythm.
const TAU = Math.PI * 2;
const rnd = (a = 0, b = 1) => a + Math.random() * (b - a);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

class Base {
  constructor(canvas, scale = 1) {
    this.c = canvas; this.g = canvas.getContext('2d'); this.scale = scale;
  }
  fit() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5) * this.scale;
    const w = Math.round(this.c.clientWidth * dpr), h = Math.round(this.c.clientHeight * dpr);
    if (this.c.width !== w || this.c.height !== h) { this.c.width = w; this.c.height = h; this.resized = true; }
    this.w = w; this.h = h;
    return [w, h];
  }
  step(t) {
    const now = performance.now();
    const dt = clamp((now - (this.lw || now)) / 1000, 0, 0.1);
    this.lw = now;
    const t0 = this.lt ?? t;
    this.lt = t;
    return { dt, t0 };
  }
  dispose() {}
}

// ---------------------------------------------------------------------------- Equalizzatore
export class EqTheme extends Base {
  constructor(c) { super(c, 1); this.peaks = new Array(32).fill(0); }
  get colors() { return { base: 'rgba(255,255,255,.95)', fill: 'linear-gradient(90deg,#37e2ff,#a64dff,#ff3d9a)', glow: '14px', glowc: 'rgba(55,226,255,.8)', cd: '#37e2ff', y: '32%' }; }
  draw(t, R) {
    const [w, h] = this.fit(); const g = this.g; const { dt } = this.step(t);
    const bg = g.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#05040d'); bg.addColorStop(1, '#140a26');
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    const B = R.bands(t); const beat = R.pulse(t, 0.2);
    const n = 32, gap = w * 0.006, bw = (w * 0.86 - gap * (n - 1)) / n, x0 = w * 0.07, base = h * 0.92;
    for (let i = 0; i < n; i++) {
      const f = (i / (n - 1)) * 11; const k = Math.floor(f); const fr = f - k;
      let v = B[k] * (1 - fr) + (B[Math.min(11, k + 1)] || 0) * fr;
      v = clamp(v * (0.75 + beat * 0.35), 0, 1);
      const bh = Math.max(4, v * h * 0.5);
      this.peaks[i] = Math.max(this.peaks[i] - dt * 0.6, v);
      const x = x0 + i * (bw + gap);
      const hue = 190 + (i / n) * 140;
      const gr = g.createLinearGradient(0, base - bh, 0, base);
      gr.addColorStop(0, `hsl(${hue} 95% 65%)`); gr.addColorStop(1, `hsl(${hue + 20} 90% 35%)`);
      g.fillStyle = gr;
      g.shadowColor = `hsl(${hue} 95% 60%)`; g.shadowBlur = 12 + beat * 18;
      g.fillRect(x, base - bh, bw, bh);
      g.shadowBlur = 0;
      g.fillStyle = `hsla(${hue} 95% 75% / .95)`;
      g.fillRect(x, base - this.peaks[i] * h * 0.5 - 8, bw, 4);
      // riflesso
      g.fillStyle = `hsla(${hue} 90% 50% / .15)`;
      g.fillRect(x, base + 4, bw, bh * 0.25);
    }
  }
}

// ---------------------------------------------------------------------------- Discoteca
export class DiscoTheme extends Base {
  constructor(c) {
    super(c, 1);
    this.tiles = Array.from({ length: 10 * 6 }, () => rnd(0, 360));
    this.spots = Array.from({ length: window.KSB_LOWPOWER ? 14 : 24 }, () => ({ a: rnd(0, TAU), r: rnd(0.15, 1), s: rnd(2, 6), h: rnd(0, 360) }));
    this.sprites = new Map();
  }
  // luci gia' disegnate una volta per tinta (prima si creava un gradiente per luce a ogni fotogramma)
  sprite(hue) {
    const k = Math.round(hue / 30) % 12;
    let c = this.sprites.get(k);
    if (!c) {
      c = document.createElement('canvas'); c.width = c.height = 128;
      const g = c.getContext('2d'); const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
      gr.addColorStop(0, `hsla(${k * 30} 70% 68% / 1)`); gr.addColorStop(0.45, `hsla(${k * 30} 70% 60% / .35)`); gr.addColorStop(1, 'hsla(0 0% 0% / 0)');
      g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
      this.sprites.set(k, c);
    }
    return c;
  }
  get colors() { return { base: 'rgba(255,255,255,.95)', fill: 'linear-gradient(90deg,#ffe066,#ff3d9a)', glow: '16px', glowc: 'rgba(255,220,80,.8)', cd: '#ffe066', y: '46%' }; }
  draw(t, R) {
    const [w, h] = this.fit(); const g = this.g; const { t0 } = this.step(t);
    const beat = R.pulse(t, 0.25), bass = R.curve('bass', t);
    if (R.crossed(t0, t)) this.tiles = this.tiles.map((x) => (Math.random() < 0.55 ? rnd(0, 360) : x));
    g.fillStyle = '#0a0612'; g.fillRect(0, 0, w, h);
    // pista luminosa in prospettiva
    const top = h * 0.62, cols = 10, rows = 6;
    for (let r = 0; r < rows; r++) {
      const y0 = top + (h - top) * Math.pow(r / rows, 1.6), y1 = top + (h - top) * Math.pow((r + 1) / rows, 1.6);
      const spread0 = 0.35 + 0.65 * (r / rows), spread1 = 0.35 + 0.65 * ((r + 1) / rows);
      for (let c = 0; c < cols; c++) {
        const xa = w / 2 + (c / cols - 0.5) * w * spread0 * 1.4, xb = w / 2 + ((c + 1) / cols - 0.5) * w * spread0 * 1.4;
        const xc = w / 2 + ((c + 1) / cols - 0.5) * w * spread1 * 1.4, xd = w / 2 + (c / cols - 0.5) * w * spread1 * 1.4;
        const hue = this.tiles[r * cols + c];
        const on = (r + c + Math.floor(t * R.bpm / 60)) % 3 === 0;
        // colori meno "sparati": meno saturi, accesi solo a tempo
        g.fillStyle = `hsla(${hue} 62% ${on ? 42 + beat * 10 : 13}% / ${on ? 0.9 : 0.55})`;
        g.beginPath(); g.moveTo(xa + 2, y0 + 1); g.lineTo(xb - 2, y0 + 1); g.lineTo(xc - 2, y1 - 1); g.lineTo(xd + 2, y1 - 1); g.fill();
      }
    }
    // fasci di luce dalla palla
    const bx = w / 2, by = h * 0.12, br = Math.min(w, h) * 0.07;
    g.save(); g.globalCompositeOperation = 'lighter';
    for (const s of this.spots) {
      const a = s.a + t * 0.35;
      const x = bx + Math.cos(a) * w * 0.7 * s.r, y = by + Math.abs(Math.sin(a * 1.3)) * h * 0.9 * s.r + h * 0.1;
      const rr = w * 0.035 * (1 + bass * 0.6);
      g.globalAlpha = 0.28 + beat * 0.22;
      g.drawImage(this.sprite((s.h + t * 30) % 360), x - rr, y - rr, rr * 2, rr * 2);
    }
    g.restore();
    // palla a specchi
    g.fillStyle = '#444'; g.fillRect(bx - 1, 0, 2, by - br);
    const rot = t * 1.2;
    for (let i = -6; i <= 6; i++) {
      for (let j = -6; j <= 6; j++) {
        const u = (i + (rot % 1)) / 6.5, v = j / 6.5;
        if (u * u + v * v > 1) continue;
        const lum = 35 + 50 * Math.abs(Math.sin(i * 1.7 + j * 2.3 + t * 3)) + beat * 15;
        g.fillStyle = `hsl(${(i * 20 + j * 13 + t * 40) % 360} 25% ${lum}%)`;
        g.fillRect(bx + u * br - br / 13, by + v * br - br / 13, br / 7, br / 7);
      }
    }
  }
}

// ---------------------------------------------------------------------------- Fuochi d'artificio
export class FireworksTheme extends Base {
  constructor(c) { super(c, 1); this.parts = []; this.rockets = []; this.sky = null; }
  get colors() { return { base: 'rgba(255,255,255,.95)', fill: 'linear-gradient(90deg,#ffcc4d,#ff5f6d)', glow: '14px', glowc: 'rgba(255,190,80,.8)', cd: '#ffcc4d', y: '42%' }; }
  launch(power = 1) {
    this.rockets.push({ x: rnd(0.15, 0.85) * this.w, y: this.h, vy: -this.h * rnd(0.9, 1.25), tx: rnd(0.25, 0.55) * this.h, hue: rnd(0, 360), p: power });
  }
  draw(t, R) {
    const [w, h] = this.fit(); const g = this.g; const { dt, t0 } = this.step(t);
    if (this.resized || !this.sky) { this.resized = false; g.fillStyle = '#04030c'; g.fillRect(0, 0, w, h); this.sky = 1; }
    g.fillStyle = 'rgba(4,3,12,0.22)'; g.fillRect(0, 0, w, h);
    if (R.crossed(t0, t, true)) this.launch(1.2);
    else if (R.crossed(t0, t) && Math.random() < 0.35 + R.curve('intensity', t) * 0.5) this.launch(0.8);
    for (const r of this.rockets) {
      r.y += r.vy * dt; r.vy *= 0.985;
      g.fillStyle = `hsl(${r.hue} 100% 80%)`; g.fillRect(r.x - 2, r.y, 4, 10);
      if (r.y <= r.tx) {
        r.dead = true;
        const n = Math.round(70 * r.p);
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU, sp = rnd(0.5, 1) * h * 0.32 * r.p;
          this.parts.push({ x: r.x, y: r.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: rnd(1.1, 1.8), hue: r.hue + rnd(-20, 20) });
        }
      }
    }
    this.rockets = this.rockets.filter((r) => !r.dead);
    g.save(); g.globalCompositeOperation = 'lighter';
    for (const p of this.parts) {
      p.vy += h * 0.22 * dt; p.vx *= 0.985; p.vy *= 0.985;
      p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt;
      const a = clamp(p.life, 0, 1);
      g.fillStyle = `hsla(${p.hue} 100% ${60 + a * 25}% / ${a})`;
      g.beginPath(); g.arc(p.x, p.y, 2 + a * 2.2, 0, TAU); g.fill();
    }
    g.restore();
    this.parts = this.parts.filter((p) => p.life > 0).slice(-2500);
    // skyline
    g.fillStyle = '#020108';
    const sk = (x) => (Math.sin(x * 0.013) * 0.5 + Math.sin(x * 0.051 + 2) * 0.3 + 1) * h * 0.06 + h * 0.02;
    for (let x = 0; x < w; x += w / 48) { const bh = sk(x) + ((x * 7919) % 97) / 97 * h * 0.08; g.fillRect(x, h - bh, w / 48 + 1, bh); }
  }
}

// ---------------------------------------------------------------------------- Coriandoli e palloncini
export class PartyTheme extends Base {
  constructor(c) {
    super(c, 1);
    this.balloons = Array.from({ length: 9 }, (_, i) => this.newBalloon(rnd(0, 1.2), i));
    this.conf = [];
  }
  newBalloon(y = 1.15, i = 0) { return { x: rnd(0.04, 0.96), y, s: rnd(0.045, 0.075), v: rnd(0.035, 0.07), h: [330, 50, 190, 280, 140, 15][i % 6] + rnd(-10, 10), ph: rnd(0, TAU) }; }
  burst(n) {
    for (let i = 0; i < n; i++) this.conf.push({ x: rnd(0, 1), y: rnd(-0.2, 0), vx: rnd(-0.05, 0.05), vy: rnd(0.08, 0.22), r: rnd(0, TAU), vr: rnd(-6, 6), h: rnd(0, 360), s: rnd(0.006, 0.012) });
  }
  get colors() { return { base: 'rgba(255,255,255,.97)', fill: 'linear-gradient(90deg,#fff36b,#ffb3e6)', glow: '10px', glowc: 'rgba(80,20,90,.9)', cd: '#fff36b', y: '45%' }; }
  draw(t, R) {
    const [w, h] = this.fit(); const g = this.g; const { dt, t0 } = this.step(t);
    const beat = R.pulse(t, 0.3), inten = R.curve('intensity', t);
    const bg = g.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, `hsl(${280 + inten * 30} 55% 30%)`); bg.addColorStop(1, `hsl(${330 + inten * 20} 60% 34%)`);
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    if (R.crossed(t0, t, true)) this.burst(60 + inten * 80);
    if (Math.random() < dt * 25) this.burst(1);
    const m = Math.min(w, h);
    for (const b of this.balloons) {
      b.y -= b.v * dt;
      if (b.y < -0.25) Object.assign(b, this.newBalloon());
      const x = b.x * w + Math.sin(t * 0.8 + b.ph) * m * 0.02, y = b.y * h, r = b.s * m * (1 + beat * 0.08);
      g.strokeStyle = 'rgba(255,255,255,.5)'; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(x, y + r * 1.2); g.quadraticCurveTo(x + r * 0.4, y + r * 2.2, x - r * 0.2, y + r * 3.4); g.stroke();
      const gr = g.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r * 1.3);
      gr.addColorStop(0, `hsl(${b.h} 90% 80%)`); gr.addColorStop(1, `hsl(${b.h} 85% 45%)`);
      g.fillStyle = gr; g.beginPath(); g.ellipse(x, y, r, r * 1.2, 0, 0, TAU); g.fill();
      g.beginPath(); g.moveTo(x - r * 0.15, y + r * 1.25); g.lineTo(x + r * 0.15, y + r * 1.25); g.lineTo(x, y + r * 1.1); g.fill();
    }
    for (const c of this.conf) {
      c.x += c.vx * dt; c.y += c.vy * dt; c.r += c.vr * dt; c.vx += Math.sin(t * 2 + c.h) * 0.02 * dt;
      g.save(); g.translate(c.x * w, c.y * h); g.rotate(c.r);
      g.fillStyle = `hsl(${c.h} 90% 62%)`; g.fillRect(-c.s * m, -c.s * m * 0.4 * Math.abs(Math.cos(c.r * 2)), c.s * m * 2, c.s * m * 0.8);
      g.restore();
    }
    this.conf = this.conf.filter((c) => c.y < 1.1).slice(-900);
  }
}

// ---------------------------------------------------------------------------- Viaggio spaziale
export class SpaceTheme extends Base {
  constructor(c) { super(c, 1); this.stars = Array.from({ length: 420 }, () => this.star(rnd(0.05, 1))); }
  star(z = 1) { return { x: rnd(-1, 1), y: rnd(-1, 1), z, h: rnd(180, 320) }; }
  get colors() { return { base: 'rgba(255,255,255,.95)', fill: 'linear-gradient(90deg,#9be7ff,#c18bff)', glow: '16px', glowc: 'rgba(120,180,255,.85)', cd: '#9be7ff', y: '50%' }; }
  draw(t, R) {
    const [w, h] = this.fit(); const g = this.g; const { dt } = this.step(t);
    const energy = R.curve('energy', t), beat = R.pulse(t, 0.3), inten = R.curve('intensity', t);
    g.fillStyle = `rgba(3,2,12,${0.35 - energy * 0.2})`; g.fillRect(0, 0, w, h);
    const neb = g.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.6);
    neb.addColorStop(0, `hsla(${260 + inten * 60} 80% 30% / .08)`); neb.addColorStop(1, 'hsla(0 0% 0% / 0)');
    g.fillStyle = neb; g.fillRect(0, 0, w, h);
    const speed = 0.12 + energy * 0.9 + beat * 0.8;
    const cx = w / 2, cy = h / 2, f = Math.min(w, h) * 0.6;
    g.lineCap = 'round';
    for (const s of this.stars) {
      const zp = s.z;
      s.z -= speed * dt;
      if (s.z <= 0.02) { Object.assign(s, this.star(1)); continue; }
      const x0 = cx + (s.x / zp) * f, y0 = cy + (s.y / zp) * f, x1 = cx + (s.x / s.z) * f, y1 = cy + (s.y / s.z) * f;
      if (x1 < -50 || x1 > w + 50 || y1 < -50 || y1 > h + 50) { Object.assign(s, this.star(1)); continue; }
      const b = clamp(1 - s.z, 0, 1);
      g.strokeStyle = `hsla(${s.h} 80% ${70 + b * 25}% / ${b})`; g.lineWidth = 1 + b * 2.5;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
    }
  }
}

// ---------------------------------------------------------------------------- Onde al tramonto
export class OceanTheme extends Base {
  constructor(c) { super(c, 0.75); }
  get colors() { return { base: 'rgba(255,255,255,.96)', fill: 'linear-gradient(90deg,#ffd27a,#ff7a9c)', glow: '12px', glowc: 'rgba(255,150,90,.8)', cd: '#ffd27a', y: '30%' }; }
  draw(t, R) {
    const [w, h] = this.fit(); const g = this.g; this.step(t);
    const bass = R.curve('bass', t), energy = R.curve('energy', t), beat = R.pulse(t, 0.4, true);
    const sky = g.createLinearGradient(0, 0, 0, h * 0.55);
    sky.addColorStop(0, '#1b1440'); sky.addColorStop(0.6, '#a2426b'); sky.addColorStop(1, '#ff9a62');
    g.fillStyle = sky; g.fillRect(0, 0, w, h * 0.56);
    const sr = Math.min(w, h) * (0.12 + beat * 0.01);
    g.save(); g.shadowColor = '#ffb36b'; g.shadowBlur = sr * 0.8;
    g.fillStyle = '#ffd37a'; g.beginPath(); g.arc(w * 0.5, h * 0.53, sr, Math.PI, 0); g.fill(); g.restore();
    const layers = 6;
    for (let k = 0; k < layers; k++) {
      const p = k / (layers - 1);
      const y0 = h * (0.55 + p * 0.38);
      const amp = h * (0.012 + p * 0.03) * (0.6 + bass * 0.9 + energy * 0.3);
      const hue = 205 - p * 25;
      g.fillStyle = `hsl(${hue} ${55 + p * 15}% ${32 - p * 18 + beat * 5}%)`;
      g.beginPath(); g.moveTo(0, h);
      for (let x = 0; x <= w; x += w / 80) {
        const y = y0 + Math.sin(x * (0.006 - p * 0.002) + t * (0.8 + p * 1.3) + k) * amp + Math.sin(x * 0.017 - t * 1.7 + k * 2) * amp * 0.4;
        g.lineTo(x, y);
      }
      g.lineTo(w, h); g.fill();
      if (k < 3) { // riflessi del sole
        g.fillStyle = `rgba(255,200,120,${0.25 - k * 0.07})`;
        for (let i = 0; i < 6; i++) g.fillRect(w * 0.5 - sr * (1 - i * 0.12) + Math.sin(t * 2 + i + k) * 8, y0 + i * 5 + k * 3, sr * 2 * (1 - i * 0.12), 2);
      }
    }
  }
}

// ---------------------------------------------------------------------------- Lampada lava
export class LavaTheme extends Base {
  constructor(c) { super(c, 0.5); this.b = Array.from({ length: 9 }, (_, i) => ({ x: rnd(0.15, 0.85), p: rnd(0, TAU), s: rnd(0.05, 0.12), r: rnd(0.08, 0.16), h: i % 3 })); }
  get colors() { return { base: 'rgba(255,255,255,.95)', fill: 'linear-gradient(90deg,#ffe08a,#ffffff)', glow: '12px', glowc: 'rgba(255,120,60,.9)', cd: '#ffe08a', y: '50%' }; }
  draw(t, R) {
    const [w, h] = this.fit(); const g = this.g; this.step(t);
    const bass = R.curve('bass', t), inten = R.curve('intensity', t);
    const bg = g.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, `hsl(${280 + inten * 40} 70% 12%)`); bg.addColorStop(1, `hsl(${330 + inten * 30} 75% 18%)`);
    g.globalCompositeOperation = 'source-over'; g.fillStyle = bg; g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = 'lighter';
    const pal = [[15, 95], [330, 90], [45, 95]];
    const m = Math.min(w, h);
    for (const b of this.b) {
      const y = h * (0.5 + 0.45 * Math.sin(t * b.s + b.p));
      const x = w * (b.x + 0.06 * Math.sin(t * 0.3 + b.p));
      const r = m * b.r * (1 + bass * 0.35);
      const [hu, sa] = pal[b.h];
      const gr = g.createRadialGradient(x, y, 0, x, y, r * 1.6);
      gr.addColorStop(0, `hsla(${hu} ${sa}% 60% / .95)`); gr.addColorStop(0.45, `hsla(${hu} ${sa}% 50% / .6)`); gr.addColorStop(1, `hsla(${hu} ${sa}% 40% / 0)`);
      g.fillStyle = gr; g.fillRect(x - r * 1.6, y - r * 1.6, r * 3.2, r * 3.2);
    }
    g.globalCompositeOperation = 'source-over';
  }
}

// ---------------------------------------------------------------------------- Ballerini (personaggi simpatici)
export class BlobsTheme extends Base {
  constructor(c) {
    super(c, 1);
    this.dancers = [0, 1, 2, 3, 4].map((i) => ({ hue: [330, 45, 190, 120, 275][i], blink: rnd(1, 4), phase: i % 2, hat: i === 2 }));
  }
  get colors() { return { base: 'rgba(255,255,255,.97)', fill: 'linear-gradient(90deg,#ffe066,#ff7ab8)', glow: '10px', glowc: 'rgba(60,20,80,.9)', cd: '#ffe066', y: '30%' }; }
  draw(t, R) {
    const [w, h] = this.fit(); const g = this.g; const { dt } = this.step(t);
    const beatDur = 60 / R.bpm;
    const inten = R.curve('intensity', t), mid = R.curve('mid', t), beat = R.pulse(t, 0.3);
    const bg = g.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, `hsl(${255 + inten * 25} 55% 28%)`); bg.addColorStop(1, `hsl(${290 + inten * 25} 50% 20%)`);
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    // pois che pulsano
    g.fillStyle = `rgba(255,255,255,${0.04 + beat * 0.05})`;
    const step = Math.min(w, h) * 0.09;
    for (let y = step / 2; y < h * 0.7; y += step) for (let x = ((y / step) % 2) * step / 2; x < w; x += step) { g.beginPath(); g.arc(x, y, step * 0.12, 0, TAU); g.fill(); }
    const ground = h * 0.86;
    g.fillStyle = 'rgba(0,0,0,.25)'; g.fillRect(0, ground, w, h - ground);
    const bi = Math.floor(t / beatDur), bf = (t / beatDur) % 1;
    this.dancers.forEach((d, i) => {
      const x = w * (0.16 + i * 0.17);
      const my = (bi + d.phase) % 2 === 0;              // salti alternati: due gruppi
      const jump = my ? Math.sin(Math.min(1, bf) * Math.PI) : 0;
      const sq = my ? (bf < 0.12 ? 1 - bf / 0.12 : 0) : 0;   // schiacciamento all'atterraggio
      const r = Math.min(w, h) * 0.075;
      const y = ground - r - jump * h * 0.09 * (0.5 + inten);
      const sx = 1 + sq * 0.25 - jump * 0.08, sy = 1 - sq * 0.22 + jump * 0.1;
      g.fillStyle = 'rgba(0,0,0,.28)'; g.beginPath(); g.ellipse(x, ground + 4, r * (1 - jump * 0.4), r * 0.18, 0, 0, TAU); g.fill();
      g.save(); g.translate(x, y); g.rotate(Math.sin(t * 4 + i) * 0.08); g.scale(sx, sy);
      const gr = g.createRadialGradient(-r * 0.3, -r * 0.4, r * 0.2, 0, 0, r * 1.2);
      gr.addColorStop(0, `hsl(${d.hue} 95% 72%)`); gr.addColorStop(1, `hsl(${d.hue} 85% 48%)`);
      g.fillStyle = gr;
      g.beginPath(); g.moveTo(-r, r * 0.6);
      g.bezierCurveTo(-r * 1.15, -r * 0.9, r * 1.15, -r * 0.9, r, r * 0.6);
      g.quadraticCurveTo(0, r * 1.05, -r, r * 0.6); g.fill();
      d.blink -= dt;
      const closed = d.blink < 0.12;
      if (d.blink < 0) d.blink = rnd(1.5, 4.5);
      for (const ex of [-0.33, 0.33]) {
        g.fillStyle = '#fff'; g.beginPath(); g.ellipse(ex * r, -r * 0.15, r * 0.2, closed ? r * 0.03 : r * 0.24, 0, 0, TAU); g.fill();
        if (!closed) { g.fillStyle = '#1b1030'; g.beginPath(); g.arc(ex * r + Math.sin(t * 2) * r * 0.05, -r * 0.1, r * 0.1, 0, TAU); g.fill(); }
      }
      const mo = 0.05 + mid * 0.25 * (0.6 + 0.4 * Math.sin(t * 9 + i));
      g.fillStyle = '#3a0d2e'; g.beginPath(); g.ellipse(0, r * 0.32, r * 0.2, r * mo, 0, 0, TAU); g.fill();
      g.fillStyle = 'rgba(255,120,150,.5)';
      for (const cx of [-0.62, 0.62]) { g.beginPath(); g.ellipse(cx * r, r * 0.18, r * 0.13, r * 0.08, 0, 0, TAU); g.fill(); }
      if (d.hat) {
        g.fillStyle = '#ffe066'; g.beginPath(); g.moveTo(-r * 0.35, -r * 0.62); g.lineTo(0, -r * 1.35); g.lineTo(r * 0.35, -r * 0.62); g.fill();
        g.fillStyle = '#ff3d9a'; g.beginPath(); g.arc(0, -r * 1.38, r * 0.1, 0, TAU); g.fill();
      }
      g.restore();
    });
  }
}

// ---------------------------------------------------------------------------- Arcade 8-bit
export class ArcadeTheme extends Base {
  constructor(c) {
    super(c, 1);
    this.lo = document.createElement('canvas'); this.lo.width = 192; this.lo.height = 108; this.lg = this.lo.getContext('2d');
    this.stars = Array.from({ length: 50 }, () => [Math.floor(rnd(0, 192)), Math.floor(rnd(0, 60))]);
    this.bld = Array.from({ length: 16 }, (_, i) => ({ x: i * 12, w: 10 + Math.floor(rnd(0, 3)), h: 14 + Math.floor(rnd(0, 26)) }));
    this.inv = 0; this.dir = 1;
  }
  get colors() { return { base: 'rgba(255,255,255,.95)', fill: 'linear-gradient(90deg,#7dff6b,#ffe14d)', glow: '8px', glowc: 'rgba(80,255,120,.8)', cd: '#7dff6b', y: '48%' }; }
  draw(t, R) {
    const [w, h] = this.fit(); const { t0 } = this.step(t);
    const g = this.lg, W = 192, H = 108;
    const B = R.bands(t), beat = R.pulse(t, 0.2);
    if (R.crossed(t0, t)) { this.inv += this.dir * 3; if (Math.abs(this.inv) > 24) this.dir *= -1; }
    g.fillStyle = '#0b0820'; g.fillRect(0, 0, W, H);
    for (const [x, y] of this.stars) { g.fillStyle = (x + Math.floor(t * 4)) % 5 ? '#4a4a7a' : '#ffffff'; g.fillRect(x, y, 1, 1); }
    // invasori
    const sprite = ['00100000100', '00010001000', '00111111100', '01101110110', '11111111111', '10111111101', '10100000101', '00011011000'];
    const frame = Math.floor(t * R.bpm / 60) % 2;
    for (let k = 0; k < 6; k++) {
      const ox = 30 + k * 22 + this.inv, oy = 8 + (frame ? 1 : 0);
      g.fillStyle = ['#ff4d6d', '#ffe14d', '#7dff6b', '#4dd2ff', '#c77dff', '#ff9f43'][k];
      sprite.forEach((row, ry) => [...row].forEach((ch, rx) => { if (ch === '1' && !(ry === 7 && frame && rx % 2)) g.fillRect(ox + rx, oy + ry, 1, 1); }));
    }
    // citta' con finestre che si accendono con le bande
    this.bld.forEach((b, i) => {
      const v = B[i % 12];
      g.fillStyle = '#1d1640'; g.fillRect(b.x, H - 10 - b.h, b.w, b.h);
      for (let yy = H - 10 - b.h + 2; yy < H - 12; yy += 3) for (let xx = b.x + 1; xx < b.x + b.w - 1; xx += 2) {
        const lit = ((xx * 13 + yy * 7) % 10) / 10 < v * 0.9 + 0.05;
        g.fillStyle = lit ? (beat > 0.5 ? '#fff6a8' : '#ffd84d') : '#2b2357'; g.fillRect(xx, yy, 1, 1);
      }
    });
    g.fillStyle = '#3cff8a'; g.fillRect(0, H - 10, W, 1);
    g.fillStyle = '#122a1c'; g.fillRect(0, H - 9, W, 9);
    for (let x = (Math.floor(-t * 30) % 8 + 8) % 8; x < W; x += 8) { g.fillStyle = '#1f4a30'; g.fillRect(x, H - 6, 4, 1); }
    const c = this.g;
    c.imageSmoothingEnabled = false;
    c.drawImage(this.lo, 0, 0, w, h);
    c.fillStyle = 'rgba(0,0,0,.18)';
    for (let y = 0; y < h; y += 4) c.fillRect(0, y, w, 2);   // linee di scansione
  }
}

// ---------------------------------------------------------------------------- Tunnel neon
export class TunnelTheme extends Base {
  constructor(c) { super(c, 1); this.rot = 0; }
  get colors() { return { base: 'rgba(255,255,255,.96)', fill: 'linear-gradient(90deg,#37e2ff,#ff3d9a)', glow: '16px', glowc: 'rgba(255,61,154,.85)', cd: '#37e2ff', y: '50%' }; }
  draw(t, R) {
    const [w, h] = this.fit(); const g = this.g; const { dt, t0 } = this.step(t);
    const B = R.bands(t), beat = R.pulse(t, 0.25);
    if (R.crossed(t0, t, true)) this.rotTarget = (this.rotTarget || 0) + Math.PI / 4;
    this.rot += ((this.rotTarget || 0) - this.rot) * Math.min(1, dt * 6);
    g.fillStyle = 'rgba(4,2,12,.5)'; g.fillRect(0, 0, w, h);
    const cx = w / 2 + Math.sin(t * 0.5) * w * 0.04, cy = h / 2 + Math.cos(t * 0.4) * h * 0.04;
    const speed = R.bpm / 60 * 0.5;
    const n = 18;
    for (let i = n; i >= 1; i--) {
      const z = ((i - (t * speed) % 1) / n);
      const s = Math.pow(z, 2.2) * Math.max(w, h) * 1.3;
      const v = B[i % 12];
      g.save(); g.translate(cx, cy); g.rotate(this.rot + z * 0.6);
      g.strokeStyle = `hsla(${(i * 22 + t * 40) % 360} 100% ${50 + v * 25}% / ${clamp(z * 1.4, 0, 1)})`;
      g.lineWidth = 2 + v * 6 + beat * 4;
      g.shadowColor = g.strokeStyle; g.shadowBlur = 14;
      const r = s * 0.12;
      g.beginPath(); g.roundRect(-s / 2, -s / 2 * 0.62, s, s * 0.62, r); g.stroke();
      g.restore();
    }
  }
}

// ---------------------------------------------------------------------------- Laser show
export class LaserTheme extends Base {
  constructor(c) { super(c, 1); this.hue = 300; }
  get colors() { return { base: 'rgba(255,255,255,.96)', fill: 'linear-gradient(90deg,#4dffb8,#4dd2ff)', glow: '14px', glowc: 'rgba(77,255,184,.85)', cd: '#4dffb8', y: '40%' }; }
  draw(t, R) {
    const [w, h] = this.fit(); const g = this.g; const { t0 } = this.step(t);
    const B = R.bands(t), beat = R.pulse(t, 0.2), down = R.pulse(t, 0.6, true);
    if (R.crossed(t0, t, true)) this.hue = (this.hue + rnd(60, 180)) % 360;
    g.fillStyle = 'rgba(2,2,8,.55)'; g.fillRect(0, 0, w, h);
    const haze = g.createRadialGradient(w / 2, h, 0, w / 2, h, h * 1.1);
    haze.addColorStop(0, `hsla(${this.hue} 80% 30% / ${0.15 + down * 0.15})`); haze.addColorStop(1, 'hsla(0 0% 0% / 0)');
    g.fillStyle = haze; g.fillRect(0, 0, w, h);
    g.save(); g.globalCompositeOperation = 'lighter'; g.lineCap = 'round';
    const sources = [[0.5, 1.02], [0.08, 1.02], [0.92, 1.02]];
    sources.forEach(([sx, sy], si) => {
      const n = si === 0 ? 9 : 5;
      for (let i = 0; i < n; i++) {
        const spread = si === 0 ? 1.1 : 0.8;
        const base = si === 0 ? -Math.PI / 2 : si === 1 ? -Math.PI / 3 : -2 * Math.PI / 3;
        const a = base + (i / (n - 1) - 0.5) * spread + Math.sin(t * (0.7 + si * 0.3) + i * 0.4) * 0.35;
        const v = B[(i + si * 3) % 12];
        const len = Math.max(w, h) * 1.3;
        const x2 = sx * w + Math.cos(a) * len, y2 = sy * h + Math.sin(a) * len;
        const hue = (this.hue + i * 12 + si * 90) % 360;
        g.strokeStyle = `hsla(${hue} 100% 60% / ${0.12 + v * 0.35 + beat * 0.2})`; g.lineWidth = 10 + v * 16;
        g.beginPath(); g.moveTo(sx * w, sy * h); g.lineTo(x2, y2); g.stroke();
        g.strokeStyle = `hsla(${hue} 100% 80% / ${0.5 + v * 0.5})`; g.lineWidth = 1.5 + v * 2;
        g.beginPath(); g.moveTo(sx * w, sy * h); g.lineTo(x2, y2); g.stroke();
      }
    });
    g.restore();
  }
}

// ---------------------------------------------------------------------------- Natale
export class XmasTheme extends Base {
  constructor(c) { super(c, 1); this.snow = Array.from({ length: 260 }, () => ({ x: rnd(0, 1), y: rnd(0, 1), r: rnd(0.8, 3), s: rnd(0.03, 0.09), p: rnd(0, TAU) })); this.lightStep = 0; }
  get colors() { return { base: 'rgba(255,255,255,.97)', fill: 'linear-gradient(90deg,#ff4d5a,#ffd36b)', glow: '14px', glowc: 'rgba(255,80,80,.85)', cd: '#ffd36b', y: '48%' }; }
  draw(t, R) {
    const [w, h] = this.fit(); const g = this.g; const { dt, t0 } = this.step(t);
    if (R.crossed(t0, t)) this.lightStep++;
    const beat = R.pulse(t, 0.3);
    const bg = g.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#061028'); bg.addColorStop(1, '#14305a');
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    // colline innevate
    for (const [yy, col, k] of [[0.8, '#c9d8f0', 0.004], [0.86, '#e8f0ff', 0.006]]) {
      g.fillStyle = col; g.beginPath(); g.moveTo(0, h);
      for (let x = 0; x <= w; x += w / 60) g.lineTo(x, h * yy + Math.sin(x * k + yy * 10) * h * 0.03);
      g.lineTo(w, h); g.fill();
    }
    // alberelli
    for (let i = 0; i < 7; i++) {
      const x = w * (0.06 + i * 0.15), base = h * 0.84 + Math.sin(i * 3) * h * 0.02, s = h * (0.12 + (i % 3) * 0.03);
      g.fillStyle = '#0f3b2a';
      for (let k = 0; k < 3; k++) { g.beginPath(); g.moveTo(x, base - s * (0.45 + k * 0.3)); g.lineTo(x - s * (0.32 - k * 0.07), base - s * k * 0.28); g.lineTo(x + s * (0.32 - k * 0.07), base - s * k * 0.28); g.fill(); }
      g.fillStyle = `rgba(255,220,100,${0.6 + beat * 0.4})`; g.beginPath(); g.arc(x, base - s * 1.08, s * 0.05, 0, TAU); g.fill();
    }
    // filo di luci
    const cols = ['#ff4d5a', '#3ddc97', '#ffd36b', '#4dd2ff', '#c77dff'];
    g.strokeStyle = '#1a1a1a'; g.lineWidth = 2; g.beginPath();
    const N = 22, sag = h * 0.07;
    const pt = (i) => { const x = (i / (N - 1)) * w; const u = (i % 11) / 10; return [x, h * 0.05 + Math.sin(u * Math.PI) * sag]; };
    for (let i = 0; i < N; i++) { const [x, y] = pt(i); i ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.stroke();
    for (let i = 0; i < N; i++) {
      const [x, y] = pt(i);
      const on = (i + this.lightStep) % 3 !== 0;
      const c = cols[i % cols.length];
      g.save(); if (on) { g.shadowColor = c; g.shadowBlur = 18 + beat * 14; }
      g.fillStyle = on ? c : '#333'; g.beginPath(); g.ellipse(x, y + 10, 6, 10, 0, 0, TAU); g.fill(); g.restore();
    }
    // neve
    g.fillStyle = 'rgba(255,255,255,.9)';
    for (const f of this.snow) {
      f.y += f.s * dt * (1 + beat * 0.5); f.x += Math.sin(t + f.p) * 0.01 * dt;
      if (f.y > 1) { f.y = -0.02; f.x = rnd(0, 1); }
      g.beginPath(); g.arc(f.x * w, f.y * h, f.r, 0, TAU); g.fill();
    }
  }
}

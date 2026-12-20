// Animazioni sopra lo sfondo: neve, coriandoli, cuori, stelle, bolle, palloncini, foglie, fuochi d'artificio.
const rnd = (a, b) => a + Math.random() * (b - a);
const PALETTE = ['#ff3d9a', '#ffd23f', '#3ddc97', '#37e2ff', '#a64dff', '#ff7a59', '#ffffff'];

export class Particles {
  constructor(canvas) {
    this.cv = canvas; this.g = canvas.getContext('2d');
    this.kind = 'nessuna'; this.items = []; this.raf = 0; this.last = 0;
    this.sparks = []; this.nextRocket = 0;
    this._loop = (t) => this.loop(t);
    this.ro = new ResizeObserver(() => this.fit()); this.ro.observe(canvas);
  }
  fit() {
    const r = this.cv.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5) * (window.KSB_LOWPOWER ? 0.6 : 1);
    this.w = Math.max(1, r.width); this.h = Math.max(1, r.height);
    this.cv.width = Math.round(this.w * dpr); this.cv.height = Math.round(this.h * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  set(kind) {
    if (kind === this.kind) return;
    this.kind = kind || 'nessuna'; this.items = []; this.sparks = []; this._warm = false;
    if (this.kind === 'nessuna') { this.stop(); this.g.clearRect(0, 0, this.w || 0, this.h || 0); return; }
    this.start();
  }
  start() { if (!this.raf) { this.fit(); this.last = performance.now(); this.raf = requestAnimationFrame(this._loop); } }
  stop() { cancelAnimationFrame(this.raf); this.raf = 0; }
  count() {
    const area = (this.w * this.h) / (1280 * 720);
    const base = { neve: 160, coriandoli: 130, cuori: 34, stelle: 90, bolle: 40, palloncini: 16, foglie: 45, fuochi: 0 }[this.kind] || 0;
    return Math.round(base * Math.max(0.4, Math.min(2, area)) * (window.KSB_LOWPOWER ? 0.6 : 1));
  }
  spawn(initial) {
    const k = this.kind, w = this.w, h = this.h;
    const y0 = initial ? rnd(-h, h) : -40;
    const c = PALETTE[(Math.random() * PALETTE.length) | 0];
    switch (k) {
      case 'neve': return { x: rnd(0, w), y: y0, r: rnd(1.2, 4.2), vy: rnd(30, 80), ph: rnd(0, 6), sw: rnd(10, 35) };
      case 'coriandoli': return { x: rnd(0, w), y: y0, s: rnd(5, 10), vy: rnd(70, 160), vx: rnd(-30, 30), a: rnd(0, 6), va: rnd(-6, 6), c };
      case 'cuori': return { x: rnd(0, w), y: initial ? rnd(0, h * 2) : h + 40, s: rnd(12, 30), vy: -rnd(30, 70), ph: rnd(0, 6), c: ['#ff3d6e', '#ff6fa5', '#ff2a55', '#ffa0c0'][(Math.random() * 4) | 0] };
      case 'stelle': return { x: rnd(0, w), y: rnd(0, h), s: rnd(1, 3.2), ph: rnd(0, 6), sp: rnd(1, 3) };
      case 'bolle': return { x: rnd(0, w), y: initial ? rnd(0, h * 1.5) : h + 40, r: rnd(8, 34), vy: -rnd(25, 60), ph: rnd(0, 6) };
      case 'palloncini': return { x: rnd(0, w), y: initial ? rnd(0, h * 2) : h + 80, r: rnd(22, 40), vy: -rnd(35, 70), ph: rnd(0, 6), c };
      case 'foglie': return { x: rnd(0, w), y: y0, s: rnd(10, 20), vy: rnd(35, 70), ph: rnd(0, 6), a: rnd(0, 6), c: ['#e07a1f', '#c9471b', '#f2b134', '#a3591c'][(Math.random() * 4) | 0] };
      default: return null;
    }
  }
  loop(t) {
    this.raf = requestAnimationFrame(this._loop);
    const dt = Math.min(0.05, (t - this.last) / 1000); this.last = t;
    if (window.KSB_LOWPOWER && (this._fr = (this._fr || 0) + 1) % 2) return;
    const g = this.g, w = this.w, h = this.h, k = this.kind, s = t / 1000;
    g.clearRect(0, 0, w, h);
    if (k === 'fuochi') return this.fireworks(dt * (window.KSB_LOWPOWER ? 2 : 1), s);
    const want = this.count();
    while (this.items.length < want) this.items.push(this.spawn(this.items.length < want && !this._warm));
    this._warm = true;
    const step = dt * (window.KSB_LOWPOWER ? 2 : 1);
    for (let i = 0; i < this.items.length; i++) {
      const p = this.items[i];
      switch (k) {
        case 'neve':
          p.y += p.vy * step; p.x += Math.sin(s * 0.8 + p.ph) * p.sw * step;
          g.fillStyle = 'rgba(255,255,255,0.85)'; g.beginPath(); g.arc(p.x, p.y, p.r, 0, 7); g.fill();
          if (p.y > h + 10) this.items[i] = this.spawn(false);
          break;
        case 'coriandoli':
          p.y += p.vy * step; p.x += (p.vx + Math.sin(s * 2 + p.a) * 20) * step; p.a += p.va * step;
          g.save(); g.translate(p.x, p.y); g.rotate(p.a); g.scale(1, Math.abs(Math.cos(p.a * 1.3)) + 0.15);
          g.fillStyle = p.c; g.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); g.restore();
          if (p.y > h + 20) this.items[i] = this.spawn(false);
          break;
        case 'cuori':
          p.y += p.vy * step; p.x += Math.sin(s + p.ph) * 18 * step;
          heart(g, p.x, p.y, p.s, p.c, 0.85);
          if (p.y < -40) this.items[i] = this.spawn(false);
          break;
        case 'stelle': {
          const a = 0.25 + 0.75 * Math.abs(Math.sin(s * p.sp + p.ph));
          star(g, p.x, p.y, p.s * (1 + a), `rgba(255,248,220,${a})`);
          break;
        }
        case 'bolle':
          p.y += p.vy * step; p.x += Math.sin(s * 1.2 + p.ph) * 22 * step;
          g.strokeStyle = 'rgba(200,240,255,0.6)'; g.lineWidth = 1.5; g.beginPath(); g.arc(p.x, p.y, p.r, 0, 7); g.stroke();
          g.fillStyle = 'rgba(255,255,255,0.35)'; g.beginPath(); g.arc(p.x - p.r * 0.35, p.y - p.r * 0.35, p.r * 0.22, 0, 7); g.fill();
          if (p.y < -50) this.items[i] = this.spawn(false);
          break;
        case 'palloncini':
          p.y += p.vy * step; p.x += Math.sin(s * 0.7 + p.ph) * 14 * step;
          g.strokeStyle = 'rgba(255,255,255,0.5)'; g.lineWidth = 1; g.beginPath(); g.moveTo(p.x, p.y + p.r * 1.2);
          g.quadraticCurveTo(p.x + Math.sin(s * 2 + p.ph) * 8, p.y + p.r * 2.2, p.x, p.y + p.r * 3.2); g.stroke();
          g.fillStyle = p.c; g.beginPath(); g.ellipse(p.x, p.y, p.r * 0.85, p.r * 1.1, 0, 0, 7); g.fill();
          g.fillStyle = 'rgba(255,255,255,0.35)'; g.beginPath(); g.ellipse(p.x - p.r * 0.3, p.y - p.r * 0.45, p.r * 0.18, p.r * 0.3, -0.5, 0, 7); g.fill();
          if (p.y < -p.r * 4) this.items[i] = this.spawn(false);
          break;
        case 'foglie':
          p.y += p.vy * step; p.x += Math.sin(s * 1.1 + p.ph) * 40 * step; p.a += Math.sin(s + p.ph) * 2 * step;
          g.save(); g.translate(p.x, p.y); g.rotate(p.a); g.fillStyle = p.c;
          g.beginPath(); g.ellipse(0, 0, p.s, p.s * 0.45, 0, 0, 7); g.fill(); g.restore();
          if (p.y > h + 20) this.items[i] = this.spawn(false);
          break;
        default: break;
      }
    }
  }
  fireworks(dt, s) {
    const g = this.g, w = this.w, h = this.h;
    if (s > this.nextRocket) {
      this.nextRocket = s + rnd(0.5, 1.4);
      const x = rnd(w * 0.15, w * 0.85), y = rnd(h * 0.15, h * 0.5), c = PALETTE[(Math.random() * 6) | 0];
      const n = window.KSB_LOWPOWER ? 40 : 80;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2, v = rnd(80, 260);
        this.sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: rnd(1, 1.8), c });
      }
    }
    g.globalCompositeOperation = 'lighter';
    for (const p of this.sparks) {
      p.vy += 90 * dt; p.vx *= 0.985; p.vy *= 0.985; p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt;
      const al = Math.max(0, Math.min(1, p.life));
      g.globalAlpha = al * 0.35; g.fillStyle = p.c; g.beginPath(); g.arc(p.x, p.y, 9, 0, 7); g.fill();
      g.globalAlpha = al; g.beginPath(); g.arc(p.x, p.y, 3.4, 0, 7); g.fill();
      g.strokeStyle = p.c; g.lineWidth = 2; g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x - p.vx * 0.06, p.y - p.vy * 0.06); g.stroke();
    }
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    this.sparks = this.sparks.filter((p) => p.life > 0);
  }
  dispose() { this.stop(); this.ro.disconnect(); }
}

function heart(g, x, y, s, c, a) {
  g.save(); g.globalAlpha = a; g.fillStyle = c; g.translate(x, y); g.scale(s / 30, s / 30);
  g.beginPath(); g.moveTo(0, 8); g.bezierCurveTo(-15, -4, -12, -18, 0, -9); g.bezierCurveTo(12, -18, 15, -4, 0, 8); g.fill(); g.restore();
}
function star(g, x, y, r, c) {
  g.fillStyle = c; g.beginPath();
  g.moveTo(x, y - r * 2); g.lineTo(x + r * 0.4, y - r * 0.4); g.lineTo(x + r * 2, y); g.lineTo(x + r * 0.4, y + r * 0.4);
  g.lineTo(x, y + r * 2); g.lineTo(x - r * 0.4, y + r * 0.4); g.lineTo(x - r * 2, y); g.lineTo(x - r * 0.4, y - r * 0.4); g.fill();
}

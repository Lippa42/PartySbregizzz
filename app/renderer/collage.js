// Collage per lo schermo della festa: video (o immagini) che cambiano da soli ogni tot secondi,
// scelti a caso e (per i video) da un punto a caso.
//
// Continuita' prima di tutto: ci sono sempre due "strati". Mentre uno e' in onda, l'altro prepara
// il pezzo successivo gia' fermo nel punto giusto e con il primo fotogramma pronto; il cambio e'
// una dissolvenza solo quando il nuovo pezzo sta gia' scorrendo. Se il prossimo non e' pronto in
// tempo, quello in onda continua (i video sono in loop: non si fermano mai, niente nero).

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function once(el, ev, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { el.removeEventListener(ev, ok); el.removeEventListener('error', ko); reject(new Error(`timeout ${ev}`)); }, ms);
    const ok = () => { clearTimeout(t); el.removeEventListener('error', ko); resolve(); };
    const ko = () => { clearTimeout(t); el.removeEventListener(ev, ok); reject(new Error('errore del file')); };
    el.addEventListener(ev, ok, { once: true });
    el.addEventListener('error', ko, { once: true });
  });
}

/** sceglie a caso senza ripetere finche' non sono passati tutti */
class Bag {
  constructor() { this.played = new Set(); this.bad = new Set(); }
  pick(pool, avoid) {
    const ok = pool.filter((x) => !this.bad.has(x.id));
    if (!ok.length) return null;
    let left = ok.filter((x) => !this.played.has(x.id) && x.id !== avoid);
    if (!left.length) { this.played.clear(); left = ok.filter((x) => x.id !== avoid); }
    if (!left.length) left = ok;                         // un solo pezzo: si riusa (da un altro punto)
    const x = left[Math.floor(Math.random() * left.length)];
    this.played.add(x.id);
    return x;
  }
}

class BaseCollage {
  constructor(el, api, cls) {
    this.el = el; this.api = api;
    this.box = document.createElement('div');
    this.box.className = `cl-box ${cls}`;
    this.empty = document.createElement('div');
    this.empty.className = 'sc-empty hidden';
    el.append(this.box, this.empty);
    this.bag = new Bag();
    this.pool = []; this.every = 20;
    this.fade = window.KSB_LOWPOWER ? 0.6 : 1.0;
    this.box.style.setProperty('--fade', `${this.fade}s`);
    this.cur = null; this.nxt = null; this.nextReady = false; this.preparing = null;
    this.switchAt = 0; this.timer = 0; this.alive = true;
  }
  update(cfg) {
    this.every = Math.max(5, cfg.every || 20);
    const ids = (cfg.pool || []).map((x) => x.id).join();
    if (ids !== this.poolKey) { this.poolKey = ids; this.pool = cfg.pool || []; }
    const none = !this.pool.length;
    this.empty.classList.toggle('hidden', !none);
    if (none) return;
    if (!this.started) { this.started = true; this.run(); }
  }
  async run() {
    // primo pezzo: si prepara e si mostra appena pronto
    while (this.alive && !this.cur) {
      const L = this.layers[0];
      if (await this.prepare(L)) { await this.show(L, true); this.cur = L; break; }
      await sleep(1000);
    }
    this.switchAt = performance.now() + this.every * 1000;
    this.prepareNext();
    this.tick();
  }
  tick() {
    clearTimeout(this.timer);
    if (!this.alive) return;
    const wait = this.switchAt - performance.now();
    if (wait > 0) { this.timer = setTimeout(() => this.tick(), Math.min(wait, 1000)); return; }
    if (!this.nextReady) {                // il prossimo non e' pronto: si resta su quello in onda
      if (!this.preparing) this.prepareNext();
      this.timer = setTimeout(() => this.tick(), 250);
      return;
    }
    this.swap();
  }
  async swap() {
    const n = this.nxt, c = this.cur;
    this.nextReady = false;
    await this.show(n, false);
    this.cur = n; this.nxt = c;
    this.switchAt = performance.now() + this.every * 1000;
    setTimeout(() => { if (this.alive && this.nxt === c) this.hide(c); this.prepareNext(); }, this.fade * 1000 + 80);
    this.tick();
  }
  prepareNext() {
    if (!this.alive || this.preparing) return;
    const L = this.cur === this.layers[0] ? this.layers[1] : this.layers[0];
    this.nxt = L;
    this.preparing = (async () => {
      for (let i = 0; i < 6 && this.alive; i++) {
        if (await this.prepare(L)) { this.nextReady = true; break; }
        await sleep(500);
      }
      this.preparing = null;
    })();
  }
  dispose() {
    this.alive = false;
    clearTimeout(this.timer);
    this.layers.forEach((L) => this.hide(L));
    this.box.remove(); this.empty.remove();
  }
}

export class VideoCollage extends BaseCollage {
  constructor(el, api) {
    super(el, api, 'cl-video');
    this.empty.innerHTML = '🎬<br><small>Nessun video pronto per il collage.<br>Scegli una cartella dal PC, carica dei video o proponili da YouTube.</small>';
    this.layers = [0, 1].map(() => {
      const v = document.createElement('video');
      v.className = 'cl-v'; v.muted = true; v.loop = true; v.playsInline = true; v.preload = 'auto';
      v.disablePictureInPicture = true;
      this.box.append(v);
      return v;
    });
  }
  async prepare(v) {
    const it = this.bag.pick(this.pool, this.cur?.dataset.id);
    if (!it) return false;
    try {
      v.pause();
      v.dataset.id = it.id;
      v.src = this.api.media(`/party/collage/file/${it.id}`);
      v.load();
      await once(v, 'loadedmetadata', 12000);
      const d = v.duration || it.d || 0;
      const span = this.every + this.fade + 2;
      const margin = Math.min(8, d * 0.1);
      const max = d - margin - span;
      const start = max > margin ? margin + Math.random() * (max - margin) : 0;
      if (start > 0.05) { v.currentTime = start; await once(v, 'seeked', 10000); }
      if (v.readyState < 3) await once(v, 'canplay', 10000);
      // i video verticali (telefoni) si vedono interi, gli altri riempiono lo schermo
      const ar = v.videoWidth / Math.max(1, v.videoHeight);
      v.style.objectFit = ar < 1.2 ? 'contain' : 'cover';
      return true;
    } catch (e) {
      console.warn('collage: salto un video', it.id, e.message);
      this.bag.bad.add(it.id);
      v.removeAttribute('src'); v.load();
      return false;
    }
  }
  async show(v, first) {
    try { await v.play(); } catch { /* muto: parte sempre */ }
    // aspetta che il primo fotogramma sia davvero a schermo prima della dissolvenza
    if (v.requestVideoFrameCallback) await Promise.race([new Promise((r) => v.requestVideoFrameCallback(() => r())), sleep(500)]);
    const other = this.layers.find((x) => x !== v);
    v.style.zIndex = 2; other.style.zIndex = 1;
    v.classList.add('on');
    if (first) other.classList.remove('on');
  }
  hide(v) {
    v.classList.remove('on');
    v.pause(); v.removeAttribute('src'); v.load();
    delete v.dataset.id;
  }
}

export class ImageCollage extends BaseCollage {
  constructor(el, api) {
    super(el, api, 'cl-image');
    this.empty.innerHTML = '🖼️<br><small>Nessuna immagine per il collage.<br>Scegli una cartella dal PC, carica delle foto o falle mandare agli ospiti.</small>';
    this.layers = [0, 1].map(() => {
      const d = document.createElement('div');
      d.className = 'cl-i';
      d.innerHTML = '<div class="cl-blur"></div><div class="cl-pic"></div>';
      this.box.append(d);
      return d;
    });
  }
  async prepare(L) {
    const it = this.bag.pick(this.pool, this.cur?.dataset.id);
    if (!it) return false;
    try {
      const url = this.api.media(`/party/collage/file/${it.id}`);
      const img = new Image();
      img.src = url;
      await img.decode();                          // decodificata prima: il cambio e' istantaneo
      L.dataset.id = it.id;
      L.querySelector('.cl-blur').style.backgroundImage = `url("${url}")`;
      const pic = L.querySelector('.cl-pic');
      pic.style.backgroundImage = `url("${url}")`;
      // foto orizzontali: riempiono lo schermo; verticali: intere, con lo sfondo sfocato ai lati
      pic.style.backgroundSize = img.naturalWidth / Math.max(1, img.naturalHeight) > 1.25 ? 'cover' : 'contain';
      return true;
    } catch (e) {
      console.warn('collage: salto una foto', it.id, e?.message);
      this.bag.bad.add(it.id);
      return false;
    }
  }
  async show(L, first) {
    // movimento lento (zoom e spostamento) con direzione a caso
    const pic = L.querySelector('.cl-pic');
    const r = (a) => (Math.random() * 2 - 1) * a;
    pic.style.setProperty('--x0', `${r(2.5)}%`); pic.style.setProperty('--y0', `${r(2.5)}%`);
    pic.style.setProperty('--x1', `${r(2.5)}%`); pic.style.setProperty('--y1', `${r(2.5)}%`);
    const zin = Math.random() < 0.5;
    pic.style.setProperty('--s0', zin ? 1.02 : 1.12); pic.style.setProperty('--s1', zin ? 1.12 : 1.02);
    pic.style.animationDuration = `${this.every + this.fade * 2}s`;
    pic.classList.remove('kb'); void pic.offsetWidth; pic.classList.add('kb');
    const other = this.layers.find((x) => x !== L);
    L.style.zIndex = 2; other.style.zIndex = 1;
    L.classList.add('on');
    if (first) other.classList.remove('on');
  }
  hide(L) {
    L.classList.remove('on');
    L.querySelector('.cl-pic').classList.remove('kb');
  }
}

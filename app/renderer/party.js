import { GameBackground, confetti } from './gamebg.js';
import { Particles } from './particles.js';
import { VideoCollage, ImageCollage } from './collage.js';
import { MusicBed } from './musicbed.js';
import { FrameOverlay } from './frames.js';
import { applySink } from './outdev.js';
// Collegamento "host" con la festa (motore) + schermo dei giochi per la TV.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SYM = ['▲', '◆', '●', '■'];

export class PartyHost {
  constructor(api, { onState, onCmd, onDraw }) {
    this.api = api; this.onState = onState; this.onCmd = onCmd; this.onDraw = onDraw;
    this.state = null; this.ref = 0; this.pending = {}; this.retry = 0;
    this.connect();
  }
  connect() {
    const u = new URL(this.api.url);
    this.ws = new WebSocket(`ws://${u.host}/party/ws?token=${this.api.token}`);
    this.ws.onopen = () => { this.retry = 0; };
    this.ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.ref && this.pending[m.ref]) { this.pending[m.ref](m); delete this.pending[m.ref]; }
      if (m.t === 'state') { this.state = m; this.onState(m); }
      else if (m.t === 'cmd') this.onCmd(m);
      else if (m.t === 'draw') this.onDraw?.(m);
    };
    this.ws.onclose = () => { if (!this.closed) setTimeout(() => this.connect(), Math.min(5000, 300 * 2 ** this.retry++)); };
  }
  send(m) {
    if (!this.ws || this.ws.readyState !== 1) return Promise.resolve({ t: 'error', msg: 'motore non collegato' });
    m.ref = ++this.ref;
    this.ws.send(JSON.stringify(m));
    return new Promise((r) => { this.pending[m.ref] = r; setTimeout(() => { if (this.pending[m.ref]) { delete this.pending[m.ref]; r(null); } }, 10000); });
  }
  close() { this.closed = true; this.ws?.close(); }
}

// ---------------------------------------------------------------------------- schermo giochi (TV)
let shapes = null;
async function shapeSvg(code) {
  if (!shapes) { try { shapes = await (await fetch('quiz-img/sagome.json')).json(); } catch { shapes = {}; } }
  const s = shapes[code];
  return s ? `<svg viewBox="${s.vb}" class="shape"><path d="${s.d}"/></svg>` : '';
}

export class Stage {
  constructor(el, api) {
    this.el = el; this.api = api; this.key = '';
    this.timerRaf = 0;
    const cv = document.getElementById('stage-bg');
    this.bg = cv ? new GameBackground(cv) : null;
    this.prev = {};
  }
  setLook(look) { if (this.bg && look) this.bg.setLook(look); }
  /** riconosce cosa e' appena successo e lo fa "sentire" allo sfondo */
  events(st) {
    const bg = this.bg, P = this.prev, q = st.quiz, g = st.image;
    const cur = { mode: st.mode, qi: q?.idx, qp: q?.phase, ii: g?.img, ip: g?.phase, is: g?.step, iq: g?.queue?.length || 0, iqf: g?.queue?.[0]?.id };
    this.prev = cur;
    if (!bg) return;
    // con un'immagine o un video a tutto schermo lo sfondo animato non serve (risparmia il processore)
    const covered = st.mode === 'video' || (st.mode === 'sfondo' && (st.scene?.bg || st.scene?.bgmode === 'collage'));
    if (covered) { bg.stop(); return; }
    bg.start();
    if (P.mode !== cur.mode) { bg.newRound('game'); bg.excite(0.7); }
    if (st.mode === 'quiz' && q) {
      if (cur.qp === 'question' && (P.qi !== cur.qi || P.qp !== 'question')) { bg.newRound('question'); bg.excite(0.8); }
      if (cur.qp === 'reveal' && P.qp !== 'reveal') {
        bg.urgency(0);
        const some = (q.dist || [])[q.correct] > 0;
        bg.excite(some ? 1.3 : 0.5);
        if (some) setTimeout(() => confetti(this.el, 70), 350);
      }
      if (cur.qp === 'end' && P.qp !== 'end') { bg.excite(1.6); confetti(this.el, 160); setTimeout(() => confetti(this.el, 120), 1300); }
      if (cur.qp === 'board' && P.qp !== 'board') bg.excite(0.6);
    }
    if (st.mode === 'image' && g) {
      if (cur.ii && cur.ii !== P.ii) { bg.newRound('question'); bg.excite(0.8); }
      if (cur.ii === P.ii && cur.is > (P.is || 0)) { bg.excite(0.5); this.flash(); }
      if (cur.iq > (P.iq || 0) && cur.iqf) { bg.excite(1.0); this.flash('buzz'); }
      if (cur.ip === 'reveal' && P.ip !== 'reveal') { bg.excite(g.winner ? 1.4 : 0.6); if (g.winner) setTimeout(() => confetti(this.el, 120), 300); }
    }
  }
  flash(kind = '') {
    const f = document.createElement('div');
    f.className = 'st-flash ' + kind;
    this.el.append(f);
    setTimeout(() => f.remove(), 900);
  }
  qr(st) {
    return st?.qr ? `<img class="st-qr" src="${st.qr}" alt="">` : '';
  }
  async render(st, extra = {}) {
    const mode = st.mode;
    this.sleeping = false;
    if (extra.look) this.setLook(extra.look);
    this.events(st);
    const sc = st.scene || {};
    const want = mode === 'video' && sc.vmode === 'collage' ? 'video' : mode === 'sfondo' && sc.bgmode === 'collage' ? 'image' : null;
    if (this.collage && this.collageKind !== want) { this.collage.dispose(); this.collage = null; this.collageKind = null; this.key = ''; }
    // musica sotto al collage (se la regia l'ha scelta)
    // ...ma se suona la coda della musica (regia o ospiti) la musica del collage si fa da parte
    // cornice a tema (solo nell'intervallo), con la frase della regia
    const fr = (mode === 'sfondo' || mode === 'video') ? (sc.frame || '') : '';
    if (fr || this.frame) {
      if (!this.frame) this.frame = new FrameOverlay(this.el.parentElement);
      this.frame.set(fr, sc.frame_text || '');
    }
    const gmOn = !!(st.gmusic && st.gmusic.on);
    // nell'intervallo: cosa sta suonando e chi l'ha scelta
    const tr = gmOn && (mode === 'sfondo' || mode === 'video') ? st.gmusic.track : null;
    const np = tr ? `🎵 ${tr.title}${tr.nick ? ` · scelta da ${tr.nick}` : ''}` : '';
    if (np !== this.npText) {
      this.npText = np;
      if (!this.npEl) { this.npEl = document.createElement('div'); this.npEl.className = 'st-np'; this.el.parentElement.append(this.npEl); }
      this.npEl.textContent = np;
      this.npEl.classList.toggle('on', !!np);
    }
    if (want || this.music) { this.music = this.music || new MusicBed(this.api); this.music.update(want && !gmOn ? st.collage : null); }
    if (mode !== 'sfondo' && mode !== 'video') this._particlesOff();
    // effetto sopra ai giochi (neve, coriandoli...), scelto dalla regia: un velo che resta tra un gioco e l'altro
    const ga = ['gioco', 'quiz', 'image'].includes(mode) ? (sc.ganim || 'nessuna') : 'nessuna';
    if (ga !== 'nessuna') {
      if (!this.gfx) {
        const cv = document.createElement('canvas');
        cv.className = 'st-gfx';
        this.el.parentElement.append(cv);
        this.gfx = new Particles(cv); this.gfxCv = cv;
      }
      this.gfx.set(ga);
    } else if (this.gfx) { this.gfx.dispose(); this.gfxCv.remove(); this.gfx = null; }
    if (mode !== 'video' || want) this._videoOff();
    if (want) return this.collageView(st, want);
    if (mode === 'quiz') return this.quiz(st, extra);
    if (mode === 'image') return this.image(st, extra);
    if (mode === 'sfondo') return this.sfondo(st, extra);
    if (mode === 'video') return this.video(st, extra);
    if (mode === 'gioco') return this.gioco(st, extra);
  }

  // ------------------------------------------------------------ sfondo: immagine + animazione + scritta
  sfondo(st) {
    const sc = st.scene || {};
    const url = sc.bg ? this.api.media(`/party/media/${sc.bg}/file`) : '';
    const key = 'sfondo|' + sc.bg;
    if (this.set(`<div class="sc-bg ${url ? '' : 'none'}"${url ? ` style="background-image:url('${url}')"` : ''}></div>
      ${url ? `<div class="sc-fit" style="background-image:url('${url}')"></div>` : ''}
      <canvas class="sc-fx"></canvas><div class="sc-cap"></div>`, key)) {
      this._particlesOff();
      this.fx = new Particles(this.el.querySelector('.sc-fx'));
    }
    this.fx.set(sc.anim || 'nessuna');
    const cap = this.el.querySelector('.sc-cap');
    if (cap.textContent !== (sc.caption || '')) {
      cap.textContent = sc.caption || '';
      cap.classList.remove('in'); void cap.offsetWidth; if (sc.caption) cap.classList.add('in');
    }
  }
  _particlesOff() { if (this.fx) { this.fx.dispose(); this.fx = null; } }
  /** schermo nascosto (karaoke, TV staccata...): si ferma tutto cio' che consuma o suona */
  sleep() {
    if (this.sleeping) return;
    this.sleeping = true;
    if (this.gfx) { this.gfx.dispose(); this.gfxCv.remove(); this.gfx = null; }
    if (this.collage) { this.collage.dispose(); this.collage = null; this.collageKind = null; }
    if (this.music) this.music.update(null);
    this._videoOff();
    this._particlesOff();
    this.key = '';
  }

  // ------------------------------------------------------------ collage (video o immagini che cambiano da soli)
  collageView(st, kind) {
    const sc = st.scene || {};
    if (this.set('<div class="cl-host"></div><canvas class="sc-fx"></canvas><div class="sc-cap"></div>', `collage|${kind}`)) {
      this._particlesOff();
      this.fx = new Particles(this.el.querySelector('.sc-fx'));
      const host = this.el.querySelector('.cl-host');
      this.collage = kind === 'video' ? new VideoCollage(host, this.api) : new ImageCollage(host, this.api);
      this.collageKind = kind;
    }
    if (st.collage) this.collage.update(st.collage);
    this.fx.set((kind === 'video' ? sc.vanim : sc.anim) || 'nessuna');
    const cap = this.el.querySelector('.sc-cap');
    const text = kind === 'image' ? sc.caption || '' : '';
    if (cap.textContent !== text) {
      cap.textContent = text;
      cap.classList.remove('in'); void cap.offsetWidth; if (text) cap.classList.add('in');
    }
  }

  // ------------------------------------------------------------ video a tutto schermo
  video(st) {
    const sc = st.scene || {};
    if (this.set('<video class="sc-video" playsinline></video><canvas class="sc-fx"></canvas><div class="sc-empty hidden">🎬<br><small>La regia sceglie un video</small></div>', 'video')) {
      this.vseq = -1;
      this._particlesOff();
      this.fx = new Particles(this.el.querySelector('.sc-fx'));
    }
    this.fx.set(sc.vanim || 'nessuna');
    const v = this.el.querySelector('.sc-video');
    this.el.querySelector('.sc-empty').classList.toggle('hidden', !!sc.video);
    v.loop = !!sc.loop;
    v.volume = Math.max(0, Math.min(1, sc.vvol ?? 0.8));
    if (!sc.video) { v.pause(); v.removeAttribute('src'); v.load(); this.vseq = -1; return; }
    if (sc.vseq !== this.vseq) {
      this.vseq = sc.vseq;
      v.src = this.api.media(`/party/media/${sc.video}/file`);
      applySink(v);                          // audio del video sull'uscita scelta nel programma
      v.currentTime = 0;
    }
    if (sc.vstate === 'play' && v.paused) v.play().catch(() => {});
    if (sc.vstate === 'pause' && !v.paused) v.pause();
    if (sc.vstate === 'stop') { v.pause(); if (v.currentTime) v.currentTime = 0; }
    v.classList.toggle('stopped', sc.vstate === 'stop');
  }
  _videoOff() {
    const v = this.el.querySelector('.sc-video');
    if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
    this.vseq = -1;
  }
  // ============================================================ GIOCHI DELLA FESTA (schermo grande)
  clockHtml() {
    return `<div class="st-clock"><svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="16" class="bg"/><circle cx="18" cy="18" r="16" class="fg" id="st-arc"/></svg><span id="st-left"></span></div>`;
  }
  runClock(left, total) {
    cancelAnimationFrame(this.timerRaf);
    const arc = $('#st-arc', this.el);
    if (!arc) return;
    const clk = arc.parentNode.parentNode;
    if (left == null || !total) { clk.style.visibility = 'hidden'; return; }
    clk.style.visibility = '';
    const end = performance.now() + left * 1000;
    const tick = () => {
      const l = Math.max(0, (end - performance.now()) / 1000);
      const a = $('#st-arc', this.el), lbl = $('#st-left', this.el);
      if (!a) return;
      a.style.strokeDashoffset = String(100.5 * (1 - l / total));
      lbl.textContent = Math.ceil(l);
      this.bg?.urgency(l <= 5 && l > 0 ? (5 - l) / 5 : 0);
      a.parentNode.parentNode.classList.toggle('hurry', l <= 5 && l > 0);
      if (l > 0) this.timerRaf = requestAnimationFrame(tick);
    };
    tick();
  }
  gEvents(g) {
    const P = this.gprev || {}, bg = this.bg;
    this.gprev = { id: g?.id, ph: g?.phase, r: g?.round, gl: g?.guessed?.length || 0, sh: (g?.slots || []).filter((x) => x.n != null).length };
    if (!g || !bg) return;
    if (g.phase !== P.ph || g.round !== P.r) {
      if (['listen', 'question', 'vote', 'answer', 'draw', 'cards', 'write'].includes(g.phase)) { bg.newRound('question'); bg.excite(0.8); }
      if (g.phase === 'reveal') { bg.urgency(0); bg.excite(1.2); setTimeout(() => confetti(this.el, 70), 300); }
      if (g.phase === 'end') { bg.excite(1.6); confetti(this.el, 160); setTimeout(() => confetti(this.el, 120), 1300); }
    }
    if (g.phase === 'draw' && this.gprev.gl > (P.gl || 0)) { bg.excite(0.9); this.flash(); }
    if (g.phase === 'reveal' && this.gprev.sh > (P.sh || 0)) { bg.excite(1.0); this.flash(); }
  }
  async gioco(st, extra) {
    const g = st.game;
    this.gEvents(g);
    if (!g) {
      this.set(`<div class="st-wrap center"><div class="st-big">🎲</div><h1 class="st-h">Giochi!</h1><p class="st-sub">La regia sta scegliendo il gioco…</p>
        <div class="st-join">${extra.qr ? `<img class="st-qr" src="${extra.qr}" alt=""><div>Inquadra per giocare<br><small>dal telefono</small></div>` : ''}</div>${this.players(st)}</div>`, 'g0' + st.players.length + (extra.qr || ''));
      return;
    }
    if (g.phase === 'lobby') {
      this.set(`<div class="st-wrap center"><div class="st-big">${g.emoji}</div><h1 class="st-h">${esc(g.title)}</h1><p class="st-sub">${esc(GAME_RULES[g.id] || '')}</p>
        <div class="st-join">${extra.qr ? `<img class="st-qr" src="${extra.qr}" alt=""><div>Inquadra per giocare<br><small>dal telefono</small></div>` : ''}</div>${this.players(st)}</div>`, 'gl' + g.id + st.players.length + (extra.qr || ''));
      return;
    }
    if (g.phase === 'board' || g.phase === 'end') {
      if (this.set(this.board(g.board, g.phase === 'end' ? `${g.title}: classifica finale` : 'Classifica', g.phase === 'end'), `gb${g.id}${g.round}${g.phase}`)) countUp(this.el);
      return;
    }
    const fn = { continua: this.gContinua, canzone: this.gCanzone, testo: this.gTesto, disegna: this.gDisegna, impostore: this.gImpostore, chidinoi: this.gChi, sondaggio: this.gSondaggio, piuomeno: this.gPiu, tombola: this.gTombola, anno: this.gAnno }[g.id];
    if (fn) fn.call(this, g, st);
  }
  gTop(g, extra = '') {
    return `<div class="st-top"><span>${g.emoji} ${esc(g.title)}</span><span>${g.round} / ${g.rounds}</span>${extra}</div>`;
  }

  gCanzone(g) {
    const rev = g.phase === 'reveal';
    const key = `gc${g.round}${g.phase}`;
    const opts = g.modo === 'scelte' ? `<div class="st-answers">${g.options.map((o, i) => `<div style="--d:${i * 90 + 250}ms" class="st-ans c${i} ${rev && i !== g.correct ? 'dim' : ''} ${rev && i === g.correct ? 'right' : ''}"><b>${SYM[i]}</b><span>${esc(o.title)}<small>${esc(o.artist)}</small></span></div>`).join('')}</div>` : '';
    if (!rev) {
      this.set(`<div class="st-quiz">${this.gTop(g)}<div class="st-eq">${'<i></i>'.repeat(9)}</div><h1 class="st-q"><span>🎧 Che canzone è?</span></h1>${opts || '<p class="st-sub" style="text-align:center">Scrivete il titolo sul telefono!</p>'}
        <div class="st-foot">${this.clockHtml()}<div class="st-count" id="st-count"></div></div></div>`, key) && this.runClock(g.left, g.total);
      $('#st-count', this.el).textContent = `${g.answered} / ${g.players} risposte`;
      return;
    }
    const cover = this.api.media(`/library/${g.song.id}/files/cover.jpg`);
    this.set(`<div class="st-quiz">${this.gTop(g)}<div class="st-song"><img src="${cover}" alt="" class="st-cover"><div><h1>${esc(g.song.title)}</h1><p>${esc(g.song.artist)}</p>
      ${g.first ? `<div class="st-firstb" style="--c:${esc(g.first.color)}">⚡ ${esc(g.first.nick)} è stato il più veloce!</div>` : '<div class="st-sub">Nessuno l\'ha riconosciuta… 🙈</div>'}
      <div class="st-players">${(g.right || []).map((p) => `<span style="--c:${esc(p.color)}">${esc(p.nick)}</span>`).join('')}</div></div></div>${opts}</div>`, key)
      && ($('.st-cover', this.el).onerror = (e) => { e.target.style.visibility = 'hidden'; });
  }

  // ---- Continua tu!: karaoke che si ferma, poi si canta da soli e vota il pubblico
  gContinua(g) {
    const key = `gk${g.round}${g.phase}${g.singer?.id || ''}`;
    const cover = this.api.media(`/library/${g.song.id}/files/cover.jpg`);
    const who = g.singer ? `<b style="color:${esc(g.singer.color)}">${esc(g.singer.nick)}</b>` : '';
    const head = `<div class="st-song st-song-sm"><img src="${cover}" alt="" class="st-cover"><div><h1>${esc(g.song.title)}</h1><p>${esc(g.song.artist)}</p></div></div>`;
    let body = '';
    if (g.phase === 'pick') body = `${head}<h1 class="st-q"><span>🙋 Chi la canta?</span></h1><p class="st-sub" style="text-align:center">Premete «Vado io!» sul telefono: il primo va al microfono</p>`;
    else if (g.phase === 'sing') body = `<div class="st-top-who">🎤 Canta ${who}</div><div class="st-karaoke" id="st-kar"></div>${head}`;
    else if (g.phase === 'solo') body = `<div class="st-wrap center"><div class="st-big">🎤</div><h1 class="st-h">Continua tu, ${who}!</h1><p class="st-sub">Niente musica, niente parole: vai avanti da solo!</p></div>`;
    else if (g.phase === 'vote') body = `<div class="st-wrap center"><div class="st-big">🤔</div><h1 class="st-h">Ce l'ha fatta ${who}?</h1><p class="st-sub">Votate dal telefono: 👍 o 👎</p><div class="st-count" id="st-count"></div></div>`;
    else body = `<div class="st-wrap center"><div class="st-big">${g.won ? '🏆' : '🙈'}</div><h1 class="st-h">${g.won ? `Bravo ${who}!` : `Niente da fare, ${who}…`}</h1>
      <p class="st-sub">👍 ${g.yes} · 👎 ${g.no} — ecco come andava davvero:</p><div class="st-karaoke" id="st-kar"></div></div>`;
    const fresh = this.set(`<div class="st-quiz">${this.gTop(g)}${body}<div class="st-foot">${['pick', 'solo', 'vote'].includes(g.phase) ? this.clockHtml() : ''}</div></div>`, key);
    if (fresh) {
      $('.st-cover', this.el)?.addEventListener('error', (e) => { e.target.remove(); });
      if (['pick', 'solo', 'vote'].includes(g.phase)) this.runClock(g.left, g.total);
    }
    if (g.phase === 'vote') $('#st-count', this.el).textContent = `${g.voted} / ${g.voters} voti`;
    // testo a tempo con il pezzo che suona: parte quando l'audio si SENTE (clipAt), parola per parola,
    // con il conto alla rovescia prima della prima frase
    if ((g.phase === 'sing' || g.phase === 'reveal') && g.lines) {
      const seq = g.clip?.seq;
      this.clipT0 = this.clipT0 || {};
      if (this.karSeq !== seq) { this.karSeq = seq; this.karSeen = performance.now(); }
      this.karLines = g.lines; this.karPhase = g.phase;
      if (!this.karRaf) {
        const loop = () => {
          const el = $('#st-kar', this.el);
          if (!el) { this.karRaf = null; return; }
          this.karRaf = requestAnimationFrame(loop);
          const T0 = this.clipT0[this.karSeq] ?? (performance.now() - this.karSeen > 2500 ? this.karSeen + 600 : null);
          const L = this.karLines;
          if (!L || !L.length) return;
          let html;
          if (T0 == null || performance.now() < T0) {
            html = `<div class="k-count">Preparati…</div><div class="k-next">${esc(L[0].text)}</div>`;
          } else {
            const t = (performance.now() - T0) / 1000;
            const first = L[0];
            if (t < first.a - 0.05 && this.karPhase === 'sing') {
              const left = first.a - t;
              html = `<div class="k-count ${left <= 3.2 ? 'n' : ''}">${left <= 3.2 ? Math.ceil(left - 0.2) || '▶' : 'Si parte tra poco…'}</div><div class="k-next">${esc(first.text)}</div>`;
            } else {
              let i = L.findIndex((l) => t < l.b + 0.25);
              if (i < 0) i = L.length - 1;
              const cur = L[i], nxt = L[i + 1];
              // fra una frase e l'altra si mostra gia' la prossima
              const words = cur.w && cur.w.length ? cur.w : [[cur.text, cur.a, cur.b]];
              const line = words.map(([w, a, b]) => {
                if (t >= b) return `<span class="w d">${esc(w)}</span>`;
                if (t >= a) return `<span class="w c" style="--p:${Math.round(Math.min(1, (t - a) / Math.max(0.08, b - a)) * 100)}%">${esc(w)}</span>`;
                return `<span class="w">${esc(w)}</span>`;
              }).join(' ');
              html = `<div class="k-cur">${line}</div><div class="k-next">${esc(nxt ? nxt.text : '')}</div>`;
            }
          }
          if (el._h !== html) { el._h = html; el.innerHTML = html; }
        };
        this.karRaf = requestAnimationFrame(loop);
      }
    }
  }

  /** l'audio del pezzo "seq" si sente da questo istante (performance.now) */
  clipAt(seq, at) { this.clipT0 = this.clipT0 || {}; this.clipT0[seq] = at; }

  gTesto(g) {
    const rev = g.phase === 'reveal';
    const blanks = g.blanks.map((n) => `<i class="blank" style="--n:${Math.min(10, Math.max(3, n))}"></i>`).join(' ');
    const key = `gt${g.round}${g.phase}`;
    this.set(`<div class="st-quiz">${this.gTop(g, `<span>${esc(g.song.title)} · ${esc(g.song.artist)}</span>`)}
      <div class="st-lyr">${g.context.map((l, i) => `<div class="ctx" style="--d:${i * 200}ms">${esc(l)}</div>`).join('')}<div class="tgt">${esc(g.shown)} ${rev ? `<b class="hid">${esc(g.hidden)}</b>` : blanks}</div></div>
      ${rev ? `<div class="st-res">${(g.results || []).slice(0, 8).map((r, i) => `<div class="st-row" style="animation-delay:${i * 80}ms"><span style="--c:${esc(r.color)}">${esc(r.nick)}</span><q>${esc(r.text)}</q><em>${r.pct}%</em></div>`).join('') || '<p class="st-sub">Nessuna risposta</p>'}</div>`
        : `<p class="st-sub" style="text-align:center">${g.phase === 'listen' ? '🎧 Ascoltate… e quando la musica si ferma, scrivete come continua!' : '✍️ Scrivete sul telefono le parole che mancano'}</p>`}
      <div class="st-foot">${rev ? '' : this.clockHtml()}<div class="st-count" id="st-count"></div></div></div>`, key) && !rev && this.runClock(g.phase === 'write' ? g.left : null, g.total);
    if (!rev) $('#st-count', this.el).textContent = g.phase === 'write' ? `${g.answered} / ${g.players} risposte` : '';
    // le righe si accendono quando si sentono (a tempo con l'audio vero, anche se arriva in ritardo)
    const lyr = $('.st-lyr', this.el);
    if (lyr && g.phase === 'listen' && g.clip && g.ctx_t) {
      lyr.classList.add('sync');
      if (this._tSync !== key) {
        this._tSync = key;
        const seq = g.clip.seq, els = [...lyr.querySelectorAll('.ctx'), lyr.querySelector('.tgt')];
        const loop = () => {
          if (this._tSync !== key || !lyr.isConnected) return;
          const t0 = this.clipT0?.[seq];
          if (t0 != null) {
            const t = (performance.now() - t0) / 1000;
            els.forEach((el, i) => { el.classList.toggle('now', t >= g.ctx_t[i] - 0.15 && (i === 2 || t < g.ctx_t[i + 1] - 0.15)); el.classList.toggle('done', i < 2 && t >= g.ctx_t[i + 1] - 0.15); });
          }
          requestAnimationFrame(loop);
        };
        requestAnimationFrame(loop);
      }
    } else if (lyr) { lyr.classList.remove('sync'); this._tSync = null; }
  }

  gDisegna(g) {
    if (g.phase === 'pass' || g.phase === 'choose') {
      this.set(`<div class="st-wrap center"><div class="st-big">${g.phase === 'pass' ? '🫴' : '🤔'}</div><h1 class="st-h">Disegna <span style="color:${esc(g.drawer.color)}">${esc(g.drawer.nick)}</span></h1>
        <p class="st-sub">${g.phase === 'pass' ? (g.device === 'lavagna' ? 'Passate la lavagna!' : 'Prepara il telefono…') : 'Sta scegliendo cosa disegnare…'}</p></div>`, `gdp${g.round}${g.phase}`);
      return;
    }
    const rev = g.phase === 'reveal';
    if (this.set(`<div class="st-draw"><div class="st-canvas"><canvas id="st-cv"></canvas>${rev ? `<div class="st-wordrev">${esc(g.word)}</div>` : ''}</div>
      <div class="st-side">${this.gTop(g)}<div class="st-mask" id="st-mask"></div><div class="st-who">🖍️ <b style="color:${esc(g.drawer.color)}">${esc(g.drawer.nick)}</b></div>
      ${rev ? '' : this.clockHtml()}<div id="st-feed" class="st-feed"></div></div></div>`, `gdd${g.round}${g.phase}`)) {
      this.cv = $('#st-cv', this.el);
      new ResizeObserver(() => this.paintAll()).observe(this.cv.parentElement);
      this.paintAll();
      if (!rev) this.runClock(g.left, g.total);
    }
    if (this.strokesRound !== g.round) { this.strokes = []; this.strokesRound = g.round; this.paintAll(); }
    if ((g.ops_n || 0) > (this.opsSeen || 0) && this.onNeedStrokes) { clearTimeout(this._sync); this._sync = setTimeout(() => this.onNeedStrokes(), 900); }
    const mask = rev ? g.word : (g.mask || '');
    const mk = $('#st-mask', this.el);
    const mh = mask.split('').map((ch) => (ch === ' ' ? '<i class="sp"></i>' : `<i>${ch === '_' ? '' : esc(ch)}</i>`)).join('');
    if (mk.innerHTML !== mh) mk.innerHTML = mh;
    $('#st-feed', this.el).innerHTML = (g.feed || []).slice(-7).map((f) => f.ok ? `<div class="ok" style="--c:${esc(f.color)}">✅ <b>${esc(f.nick)}</b> ha indovinato!</div>` : `<div style="--c:${esc(f.color)}"><b>${esc(f.nick)}</b> ${esc(f.text)}?</div>`).join('');
  }
  // ---- tratti in diretta dalla lavagna
  drawOp(m) {
    if (m.r !== this.strokesRound) { this.strokesRound = m.r; this.strokes = []; this.opsSeen = 0; }
    const op = m.op;
    this.opsSeen = (this.opsSeen || 0) + 1;
    if (op.o === 'x') { this.strokes = []; if (m.reset) this.opsSeen = 0; return this.paintAll(); }
    if (op.o === 'u') { this.strokes.pop(); return this.paintAll(); }
    if (op.o === 's') { this.strokes.push({ id: op.id, c: op.c, w: op.w, p: [...op.p] }); return this.paintLast(); }
    if (op.o === 'p') { const s = this.strokes.find((x) => x.id === op.id) || this.strokes[this.strokes.length - 1]; if (s) { const from = s.p.length - 2; s.p.push(...op.p); this.paintLast(from); } }
  }
  setStrokes(r, ops) {
    this.strokesRound = r; this.strokes = []; this.opsSeen = 0;
    for (const op of ops) this.drawOp({ r, op });
    this.paintAll();
  }
  paintAll() {
    const cv = this.cv && this.cv.isConnected ? this.cv : null;
    if (!cv) return;
    const box = cv.parentElement.getBoundingClientRect();
    let w = box.width, h = w * 3 / 4;
    if (h > box.height) { h = box.height; w = h * 4 / 3; }
    cv.style.width = w + 'px'; cv.style.height = h + 'px';
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
    for (const s of this.strokes || []) strokePaint(g, cv, s, 0);
  }
  paintLast(from = 0) {
    const cv = this.cv && this.cv.isConnected ? this.cv : null;
    const s = (this.strokes || [])[this.strokes.length - 1];
    if (cv && s) strokePaint(cv.getContext('2d'), cv, s, Math.max(0, from));
  }

  gImpostore(g) {
    const ph = g.phase;
    if (ph === 'reveal') {
      const imps = (g.imps || []).map((x) => `<span style="--c:${esc(x.color)}">${esc(x.nick)}</span>`).join(' ');
      const title = g.caught ? (g.guess_ok ? 'Preso… ma ha indovinato la parola! 😈' : 'Impostore smascherato! 🚓') : 'L\'impostore l\'ha fatta franca! 😏';
      this.set(`<div class="st-wrap center">${this.gTop(g)}<div class="st-big">${g.caught && !g.guess_ok ? '🚓' : '🕵️'}</div><h1 class="st-h">${title}</h1>
        <div class="st-players big">${imps}</div><p class="st-sub">La parola era <b>${esc(g.word)}</b>${g.alt ? ` · l'infiltrato aveva <b>${esc(g.alt)}</b>` : ''}${g.guess ? ` · ha provato «${esc(g.guess)}»` : ''}</p>
        <div class="st-votes">${(g.counts || []).map((c) => `<div><span style="--c:${esc(c.color)}">${esc(c.nick)}</span><i style="--w:${c.n * 40}px"></i><b>${c.n}</b></div>`).join('')}</div></div>`, `gir${g.round}`);
      return;
    }
    const big = { cards: '🃏', discuss: '🗣️', vote: '🗳️', lastchance: '😱' }[ph];
    const h = { cards: 'Guardate la vostra carta… di nascosto!', discuss: 'Un indizio a testa, senza dire la parola', vote: 'Chi è l\'impostore?', lastchance: `${g.accused ? esc(g.accused.nick) : 'L\'impostore'} è stato scoperto!` }[ph];
    const sub = { cards: `Pronti: ${g.seen} / ${g.players.length}`, discuss: g.variant === 'infiltrato' ? 'Attenzione: l\'infiltrato non sa di esserlo!' : `${g.n_imps > 1 ? `Ci sono ${g.n_imps} impostori` : 'C\'è un impostore'} tra voi…`, vote: `Votate dal telefono · ${g.voted} / ${g.players.length}`, lastchance: 'Ultima possibilità: se indovina la parola vince lo stesso!' }[ph];
    this.set(`<div class="st-wrap center">${this.gTop(g)}<div class="st-big">${big}</div><h1 class="st-h">${h}</h1><p class="st-sub" id="st-isub"></p>
      ${ph === 'discuss' ? `<div class="st-order">${g.speak.map((p, i) => `<span style="--c:${esc(p.color)};animation-delay:${i * 120}ms"><b>${i + 1}</b>${esc(p.nick)}</span>`).join('')}</div>` : ''}
      <div class="st-foot" style="justify-content:center">${this.clockHtml()}</div></div>`, `gi${g.round}${ph}`) && this.runClock(g.left, g.total);
    $('#st-isub', this.el).textContent = sub;
  }

  gChi(g) {
    const rev = g.phase === 'reveal';
    if (!rev) {
      this.set(`<div class="st-wrap center">${this.gTop(g)}<div class="st-chi"><small>Chi di noi…</small><h1>${esc(g.q)}?</h1>${g.author ? `<p class="st-sub">frase di ${esc(g.author)}</p>` : ''}</div>
        ${this.players({ players: g.players })}<div class="st-foot" style="justify-content:center">${this.clockHtml()}<div class="st-count" id="st-count"></div></div></div>`, `gch${g.round}`) && this.runClock(g.left, g.total);
      $('#st-count', this.el).textContent = `${g.voted} / ${g.total_players} voti`;
      return;
    }
    const max = Math.max(1, ...(g.result || []).map((r) => r.n));
    this.set(`<div class="st-wrap center">${this.gTop(g)}<div class="st-chi"><small>Chi di noi…</small><h1>${esc(g.q)}?</h1></div>
      <div class="st-crown">${(g.winners || []).map((w) => `<span style="--c:${esc(w.color)}">👑 ${esc(w.nick)}</span>`).join('') || '<span>Nessun voto 🦗</span>'}</div>
      <div class="st-bars">${(g.result || []).slice(0, 8).map((r, i) => `<div style="animation-delay:${i * 120}ms"><span style="--c:${esc(r.color)}">${esc(r.nick)}</span><i style="--w:${(r.n / max) * 100}%"></i><b>${r.n}</b>${r.by.length ? `<small>${r.by.map(esc).join(', ')}</small>` : ''}</div>`).join('')}</div></div>`, `gchr${g.round}`);
  }

  gSondaggio(g) {
    if (g.phase === 'answer') {
      this.set(`<div class="st-wrap center">${this.gTop(g)}<div class="st-big">📊</div><div class="st-chi"><h1>${esc(g.q)}</h1></div><p class="st-sub">Rispondete dal telefono: vince chi pensa come la maggioranza!</p>
        <div class="st-foot" style="justify-content:center">${this.clockHtml()}<div class="st-count" id="st-count"></div></div></div>`, `gs${g.round}`) && this.runClock(g.left, g.total);
      $('#st-count', this.el).textContent = `${g.answered} / ${g.players} risposte`;
      return;
    }
    const slots = g.slots || [];
    const key = `gsr${g.round}|${slots.map((s) => s.n ?? '-').join(',')}|${g.all_shown}`;
    this.set(`<div class="st-wrap center">${this.gTop(g)}<div class="st-chi"><h1>${esc(g.q)}</h1></div>
      <div class="st-feud">${slots.map((s, i) => `<div class="slot ${s.n != null ? 'open' : ''}"><b>${i + 1}</b>${s.n != null ? `<span>${esc(s.text)}</span><em>${s.n}</em>` : ''}</div>`).join('') || '<p class="st-sub">Nessuna risposta in comune! 🦄</p>'}</div>
      ${g.all_shown && (g.unique || []).length ? `<div class="st-uniq"><small>🦄 Risposte uniche</small>${g.unique.map((u) => `<span>«${esc(u.text)}» <i>${esc(u.nick)}</i></span>`).join('')}</div>` : ''}</div>`, key);
  }

  gPiu(g) {
    const fmt = (x) => Number(x).toLocaleString('it-IT');
    if (g.phase === 'question') {
      this.set(`<div class="st-wrap center">${this.gTop(g, g.elim ? `<span>In gioco: ${g.alive}</span>` : '')}<div class="st-chi"><h1>${esc(g.q)}</h1></div>
        <div class="st-pm"><span>Più o meno di</span><b>${fmt(g.ref)}</b><span>${esc(g.unit || '')}?</span></div>
        <div class="st-foot" style="justify-content:center">${this.clockHtml()}<div class="st-count" id="st-count"></div></div></div>`, `gp${g.round}`) && this.runClock(g.left, g.total);
      $('#st-count', this.el).textContent = `${g.answered} / ${g.alive} risposte`;
      return;
    }
    if (this.set(`<div class="st-wrap center">${this.gTop(g)}<div class="st-chi"><h1>${esc(g.q)}</h1></div>
      <div class="st-pm rev ${g.good}"><span>${g.good === 'piu' ? '⬆ DI PIÙ' : '⬇ DI MENO'} di ${fmt(g.ref)}</span><b data-n="${g.val}">0</b><span>${esc(g.unit || '')}</span></div>
      <p class="st-sub">${g.n_ok} ${g.n_ok === 1 ? 'ha' : 'hanno'} indovinato${g.saved ? ' · tutti sbagliato: nessuno esce!' : ''}</p>
      ${(g.out || []).length ? `<div class="st-out"><small>😵 Eliminati</small>${g.out.map((p) => `<span style="--c:${esc(p.color)}">${esc(p.nick)}</span>`).join('')}</div>` : ''}</div>`, `gpr${g.round}`)) {
      const b = $('[data-n]', this.el), target = +b.dataset.n, t0 = performance.now();
      const step = () => { const k = Math.min(1, (performance.now() - t0) / 1400), e = 1 - Math.pow(1 - k, 3); b.textContent = fmt(Math.round(target * e)); if (k < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    }
  }

  // ---- Tombola: tabellone 1-90, ultimo numero con la smorfia, premi
  gTombola(g) {
    const got = new Set(g.drawn || []);
    const PL = { ambo: 'AMBO', terno: 'TERNO', quaterna: 'QUATERNA', cinquina: 'CINQUINA', tombola: 'TOMBOLA!' };
    const smo = String(g.smorfia || '').split(' · ');
    const lp = g.last_prize;
    const key = `tb${(g.drawn || []).length}_${lp ? lp.k : 0}`;
    if (!this.set(`<div class="st-tomb">
      <div class="tb-left"><div class="tb-bigball ${g.last ? 'roll' : ''}">${g.last || '🎱'}</div>
        <div class="tb-smo"><b>${esc(smo[0] || '')}</b>${smo[1] ? `<small>${esc(smo[1])}</small>` : ''}</div>
        <div class="tb-prev">${(g.drawn || []).slice(-6, -1).reverse().map((n) => `<span>${n}</span>`).join('')}</div>
        ${g.next_prize ? `<div class="tb-next">Si gioca per: <b>${PL[g.next_prize]}</b></div>` : ''}
        <div class="tb-won">${(g.won || []).map((w) => `<div><b>${PL[w.prize]}</b> ${w.who.map((p) => `<span style="--c:${esc(p.color)}">${esc(p.nick)}</span>`).join('')}</div>`).join('')}</div>
      </div>
      <div class="tb-board">${Array.from({ length: 90 }, (_, i) => `<i class="${got.has(i + 1) ? 'hit' : ''} ${g.last === i + 1 ? 'last' : ''}">${i + 1}</i>`).join('')}</div>
      ${lp ? `<div class="tb-banner ${lp.prize}"><div>${PL[lp.prize]}</div>${lp.who.length ? `<p>${lp.who.map((p) => esc(p.nick)).join(' · ')}</p>` : ''}</div>` : ''}
    </div>`, key)) return;
    if (lp) { this.bg?.excite(1.0); this.flash?.(); setTimeout(() => { const b = $('.tb-banner', this.el); if (b) b.classList.add('go'); }, lp.prize === 'tombola' ? 9000 : 4500); }
  }

  // ---- Indovina l'anno
  gAnno(g) {
    const it = g.item || {};
    const what = it.kind === 'canzone'
      ? (g.phase === 'reveal' ? `<div class="st-song" style="justify-content:center"><img src="${this.api.media(`/library/${it.song}/files/cover.jpg`)}" alt="" class="st-cover" onerror="this.style.visibility='hidden'"><div><h1>${esc(it.title)}</h1><p>${esc(it.artist)}</p></div></div>` : `<div class="st-eq">${'<i></i>'.repeat(9)}</div><div class="st-chi"><h1>🎧 Di che anno è questa canzone?</h1></div>`)
      : `<div class="st-big">${esc(it.emoji || '📅')}</div><div class="st-chi"><h1>${esc(it.text || '')}</h1></div>`;
    if (g.phase === 'question') {
      this.set(`<div class="st-wrap center">${this.gTop(g)}${what}<p class="st-sub">In che anno? Scrivetelo sul telefono!</p>
        <div class="st-foot" style="justify-content:center">${this.clockHtml()}<div class="st-count" id="st-count"></div></div></div>`, `ga${g.round}`) && this.runClock(g.left, g.total);
      $('#st-count', this.el).textContent = `${g.answered} / ${g.players} risposte`;
      return;
    }
    if (this.set(`<div class="st-wrap center">${this.gTop(g)}${what}<div class="st-pm rev piu"><span>Era il</span><b data-y="${g.year}">····</b></div>
      <div class="st-anno">${(g.guesses || []).map((r) => `<span style="--c:${esc(r.color)}" class="${r.diff === 0 ? 'bull' : ''}">${esc(r.nick)} <b>${r.year}</b></span>`).join('') || '<span>Nessuno ha risposto 🙈</span>'}</div>
      ${(g.closest || []).length ? `<p class="st-sub">🎯 Il più vicino: ${g.closest.map((p) => esc(p.nick)).join(', ')}</p>` : ''}</div>`, `gar${g.round}`)) {
      const b = $('[data-y]', this.el), y = +b.dataset.y, t0 = performance.now();
      const step = () => { const k = Math.min(1, (performance.now() - t0) / 1600); b.textContent = k < 1 ? 1950 + Math.floor(Math.random() * 77) : y; if (k < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    }
  }
  set(html, key) {
    if (key === this.key) return false;
    this.key = key;
    this.el.innerHTML = html;
    return true;
  }
  players(st) {
    return `<div class="st-players">${st.players.map((p) => `<span style="--c:${esc(p.color)}">${esc(p.nick)}</span>`).join('')}</div>`;
  }
  board(rows, title, final) {
    const top = rows || [];
    if (final && top.length) {
      const pod = [top[1], top[0], top[2]].map((r, i) => r ? `<div class="pod p${[2, 1, 3][i]}"><div class="who" style="--c:${esc(r.color)}">${esc(r.nick)}</div><div class="pts" data-n="${r.points}">0</div><div class="step">${[2, 1, 3][i]}</div></div>` : '<div class="pod"></div>').join('');
      return `<div class="st-wrap"><h1 class="st-h">🏆 ${title}</h1><div class="podium">${pod}</div>${top.slice(3, 8).map((r, i) => `<div class="st-row"><b>${i + 4}</b><span style="--c:${esc(r.color)}">${esc(r.nick)}</span><em>${r.points}</em></div>`).join('')}</div>`;
    }
    return `<div class="st-wrap"><h1 class="st-h">${title}</h1><div class="st-board">${top.map((r, i) => `<div class="st-row" style="animation-delay:${i * 70}ms"><b>${i + 1}</b><span style="--c:${esc(r.color)}">${esc(r.nick)}</span><em data-n="${r.points}">0</em></div>`).join('') || '<p class="st-sub">Ancora nessun punto</p>'}</div></div>`;
  }

  async quiz(st, extra) {
    const q = st.quiz;
    if (!q || q.phase === 'lobby') {
      const key = 'qlobby' + st.players.map((p) => p.id).join() + (q ? q.total : '') + (extra.qr || '');
      this.set(`<div class="st-wrap center"><div class="st-big">❓</div><h1 class="st-h">Quiz!</h1>
        <p class="st-sub">${q ? `${q.total} domande · ${q.timer} secondi per rispondere` : 'La regia sta preparando la partita'}</p>
        <div class="st-join">${extra.qr ? `<img class="st-qr" src="${extra.qr}" alt=""><div>Inquadra per giocare<br><small>dal telefono</small></div>` : ''}</div>${this.players(st)}</div>`, key);
      return;
    }
    if (q.phase === 'question' || q.phase === 'reveal') {
      const key = `q${q.idx}${q.phase}`;
      let img = '';
      if (q.img?.type === 'flag') img = `<img class="st-flag" src="quiz-img/bandiere/${esc(q.img.code)}.svg" alt="">`;
      else if (q.img?.type === 'shape') img = await shapeSvg(q.img.code);
      else if (q.img?.type === 'emoji') img = `<div class="st-emoji">${esc(q.img.text)}</div>`;
      const rev = q.phase === 'reveal';
      const max = rev ? Math.max(1, ...q.dist) : 1;
      const ans = q.answers.map((a, i) => `<div style="--d:${i * 90 + 250}ms" class="st-ans c${i} ${rev && i !== q.correct ? 'dim' : ''} ${rev && i === q.correct ? 'right' : ''}">
        <b>${SYM[i]}</b><span>${esc(a)}</span>${rev ? `<i class="cnt">${q.dist[i]}</i><div class="bar" style="--w:${(q.dist[i] / max) * 100}%"></div>` : ''}</div>`).join('');
      const changed = this.set(`<div class="st-quiz ${img ? 'has-img' : ''}">
        <div class="st-top"><span>${esc(q.cat || '')}</span><span>Domanda ${q.idx + 1} / ${q.total}</span>${q.author ? `<span>di ${esc(q.author)}</span>` : ''}</div>
        <h1 class="st-q"><span>${esc(q.q)}</span></h1>${img ? `<div class="st-img">${img}</div>` : ''}
        <div class="st-answers ${q.tf ? 'tf' : ''}">${ans}</div>
        <div class="st-foot"><div class="st-clock"><svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="16" class="bg"/><circle cx="18" cy="18" r="16" class="fg" id="st-arc"/></svg><span id="st-left"></span></div>
        <div class="st-count" id="st-count"></div></div></div>`, key);
      $('#st-count', this.el).textContent = rev ? '' : `${q.answered} / ${q.eligible} risposte`;
      cancelAnimationFrame(this.timerRaf);
      if (!rev) {
        const end = performance.now() + q.left * 1000;
        const tick = () => {
          const left = Math.max(0, (end - performance.now()) / 1000);
          const arc = $('#st-arc', this.el), lbl = $('#st-left', this.el);
          if (!arc) return;
          arc.style.strokeDashoffset = String(100.5 * (1 - left / q.timer));
          lbl.textContent = Math.ceil(left);
          const urg = left <= 5 && left > 0 ? (5 - left) / 5 : 0;
          this.bg?.urgency(urg);
          arc.parentNode.parentNode.classList.toggle('hurry', left <= 5 && left > 0);
          if (left > 0) this.timerRaf = requestAnimationFrame(tick);
        };
        tick();
      } else if (changed) { const c = $('.st-clock', this.el); if (c) c.style.visibility = 'hidden'; }
      return;
    }
    if (this.set(this.board(q.board, q.phase === 'end' ? 'Classifica finale' : 'Classifica', q.phase === 'end'), `qb${q.idx}${q.phase}`)) countUp(this.el);
  }

  image(st, extra) {
    const g = st.image;
    if (!g || !g.phase) {
      this.set(`<div class="st-wrap center"><div class="st-big">🖼️</div><h1 class="st-h">Indovina l'immagine</h1>
        <p class="st-sub">Mandate le vostre foto dal telefono: la regia le mostra un pezzetto alla volta.<br>Pensi di sapere cos'è? Prenotati!</p>
        <div class="st-join">${extra.qr ? `<img class="st-qr" src="${extra.qr}" alt=""><div>Inquadra per giocare</div>` : ''}</div>
        ${g && g.board?.length ? this.board(g.board, 'Classifica').replace('st-wrap', 'st-mini') : ''}</div>`, 'iidle' + (g?.board || []).map((r) => r.points).join() + (extra.qr || ''));
      return;
    }
    const url = this.api.media(`/party/img/${g.img}`);
    const key = 'img' + g.img;
    if (this.set(`<div class="st-image"><div class="st-frame"><img id="st-pic" src="${url}" alt=""></div>
      <div class="st-side"><div class="st-steps" id="st-steps"></div><h2>Prenotati</h2><div id="st-queue"></div><div id="st-result"></div></div></div>`, key)) {
      const pic = $('#st-pic', this.el);
      pic.style.transformOrigin = `${g.focus[0] * 100}% ${g.focus[1] * 100}%`;
      pic.style.transition = 'none';
      pic.style.transform = `scale(${g.zoom})`;
      requestAnimationFrame(() => { pic.style.transition = ''; });
    }
    const pic = $('#st-pic', this.el);
    pic.style.transform = `scale(${g.zoom})`;
    $('#st-steps', this.el).innerHTML = Array.from({ length: g.steps + 1 }, (_, i) => `<i class="${i <= g.step ? 'on' : ''}"></i>`).join('');
    const first = g.phase !== 'reveal' && g.queue[0];
    const ban = $('#st-buzz', this.el) || Object.assign(document.createElement('div'), { id: 'st-buzz', className: 'st-buzz' });
    if (!ban.isConnected) this.el.append(ban);
    const bkey = first ? first.id + ':' + g.img : '';
    if (ban.dataset.k !== bkey) {
      ban.dataset.k = bkey;
      ban.className = 'st-buzz' + (first ? ' on' : '');
      ban.innerHTML = first ? `<div style="--c:${esc(first.color)}"><small>Si è prenotato</small>${esc(first.nick)} 🎙️</div>` : '';
    }
    $('#st-queue', this.el).innerHTML = g.queue.map((x, i) => `<div class="st-row ${i === 0 ? 'first' : ''}"><b>${i + 1}</b><span style="--c:${esc(x.color)}">${esc(x.nick)}</span>${i === 0 ? '<em>🎙️</em>' : ''}</div>`).join('') || '<p class="st-sub">Nessuno… ancora</p>';
    $('#st-result', this.el).innerHTML = g.phase === 'reveal'
      ? `<div class="st-answer">${esc(g.answer)}</div><p class="st-sub">${g.winner ? `🎉 ${esc(g.winner)} +${g.points}` : 'Nessuno ha indovinato'}<br>foto di ${esc(g.uploader_staff || '')}</p>` : '';
  }
}

const GAME_RULES = {
  continua: 'Uno va al microfono e canta: a un certo punto musica e parole spariscono e deve continuare da solo. Poi votate voi dal telefono!',
  canzone: 'Parte un pezzo di canzone: rispondete dal telefono. Più siete veloci, più punti fate!',
  testo: 'La musica si ferma sul più bello: scrivete le parole che mancano.',
  disegna: 'Uno disegna sulla lavagna, gli altri indovinano dal telefono. Più siete veloci, più punti!',
  impostore: 'Tutti hanno la stessa parola… tranne l\'impostore. Indizi, sospetti e votazione!',
  chidinoi: 'Una domanda, tutti votano dal telefono: chi di noi…?',
  sondaggio: 'Rispondete con la prima cosa che vi viene in mente: vince chi pensa come la maggioranza!',
  piuomeno: 'Un numero sullo schermo: la risposta giusta è di più o di meno?',
  tombola: 'La regia estrae i numeri: segnateli sulle cartelle! Ambo, terno, quaterna, cinquina… e TOMBOLA!',
  anno: 'Una canzone, un evento o una moda: in che anno? Scrivetelo sul telefono, vince chi ci va più vicino!',
};
function strokePaint(g, cv, s, from) {
  const p = s.p, W = cv.width, H = cv.height;
  g.strokeStyle = s.c; g.fillStyle = s.c; g.lineCap = 'round'; g.lineJoin = 'round';
  g.lineWidth = (s.w / 1000) * W;
  if (p.length <= 2) { g.beginPath(); g.arc(p[0] * W, p[1] * H, g.lineWidth / 2, 0, 7); g.fill(); return; }
  g.beginPath(); g.moveTo(p[from] * W, p[from + 1] * H);
  for (let i = from + 2; i < p.length; i += 2) g.lineTo(p[i] * W, p[i + 1] * H);
  g.stroke();
}

/** i punteggi salgono contando (classifica e podio) */
function countUp(root) {
  const els = [...root.querySelectorAll('[data-n]')];
  const t0 = performance.now(), dur = 1200;
  const step = () => {
    const k = Math.min(1, (performance.now() - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    for (const el of els) el.textContent = Math.round(+el.dataset.n * e);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

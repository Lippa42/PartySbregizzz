// Player karaoke: audio sincronizzato (Web Audio), testo parola per parola su 2 righe,
// sfondi a ritmo, voce guida, tonalita'/velocita', microfono.
import { createTheme, Rhythm, THEMES } from './themes.js';
import { Mic } from './mic.js';
import { audioCfg, ensureNativeOpen } from './audiocfg.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

const HOLD = 0.35;          // la riga resta accesa un attimo dopo l'ultima parola
const LEAD = 7.0;           // si mostra al massimo 7 s prima di essere cantata
const COUNTDOWN = 3.2;      // pallini prima di un attacco dopo una pausa lunga
const TEMPI = [0.75, 0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.25];

const NOTE = ['Do', 'Do#', 'Re', 'Mib', 'Mi', 'Fa', 'Fa#', 'Sol', 'Lab', 'La', 'Sib', 'Si'];
const SCALE_OPTS = [['auto', 'Tonalità del brano'], ['cromatica', 'Cromatica (tutte le note)'],
  ...NOTE.flatMap((n, i) => [[`${i}-major`, `${n} maggiore`], [`${i}-minor`, `${n} minore`]])];
// parametri regolabili per effetto: [id, etichetta, tipo, min, max, passo] oppure select
const FX_PARAMS = {
  trap: [['autotune', 'Autotune', 'range', 0, 1, 0.05, (v) => (v >= 0.95 ? 'pieno' : v < 0.05 ? 'spento' : `${Math.round(v * 100)}%`)],
    ['velocita', 'Velocità', 'range', 0, 1, 0.05, (v) => (v >= 0.95 ? 'netta' : v < 0.3 ? 'morbida' : `${Math.round(v * 100)}%`)],
    ['scala', 'Tonalità', 'select', SCALE_OPTS],
    ['doppia', 'Voce doppia', 'range', 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`],
    ['armonia', 'Armonia', 'select', [['nessuna', 'Nessuna'], ['ottava_su', 'Ottava sopra'], ['ottava_giu', 'Ottava sotto'], ['terza', 'Terza sopra'], ['quinta', 'Quinta sopra']]],
    ['saturazione', 'Grinta', 'range', 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`],
    ['aria', 'Brillantezza', 'range', 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`]],
  elio: [['semitoni', 'Semitoni', 'range', 3, 12, 1, (v) => `+${v}`]],
  orco: [['semitoni', 'Semitoni', 'range', -12, -3, 1, (v) => `${v}`]],
  robot: [['frequenza', 'Frequenza', 'range', 20, 160, 1, (v) => `${v} Hz`], ['metallico', 'Metallico', 'range', 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`]],
  radio: [['distorsione', 'Distorsione', 'range', 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`]],
};
/** semitoni in piu'/meno per tutti gli effetti (dal telefono di regia) */
export function fxPitch() { return Math.max(-12, Math.min(12, Number(localStorage.getItem('ksb.fxpitch')) || 0)); }
export function fxParamsOf(preset) {
  let all = {};
  try { all = JSON.parse(localStorage.getItem('ksb.fxparams2') || '{}'); } catch { /* */ }
  return { ...(FX_DEFAULTS[preset] || {}), ...(all[preset] || {}), pitch: fxPitch() };
}
/** salva un parametro: "pitch" vale per tutti, gli altri per l'effetto indicato */
export function fxParamSave(preset, k, v) {
  if (k === 'pitch') { localStorage.setItem('ksb.fxpitch', String(Math.round(Number(v) || 0))); return; }
  let all = {};
  try { all = JSON.parse(localStorage.getItem('ksb.fxparams2') || '{}'); } catch { /* */ }
  all[preset] = { ...(all[preset] || {}), [k]: v };
  localStorage.setItem('ksb.fxparams2', JSON.stringify(all));
}
export const FX_DEFAULTS = {
  trap: { autotune: 1, velocita: 1, scala: 'auto', doppia: 0.45, armonia: 'nessuna', saturazione: 0.2, aria: 0.5 },
  elio: { semitoni: 8 }, orco: { semitoni: -7 }, robot: { frequenza: 55, metallico: 0.6 }, radio: { distorsione: 0.5 },
};

const FX = [
  { id: 'naturale', e: '🎤', l: 'Naturale' }, { id: 'trap', e: '💎', l: 'Trap' },
  { id: 'elio', e: '🐿️', l: 'Elio' }, { id: 'orco', e: '👹', l: 'Orco' },
  { id: 'robot', e: '🤖', l: 'Robot' }, { id: 'radio', e: '📻', l: 'Radio' },
  { id: 'stadio', e: '🏟️', l: 'Stadio' },
];

// Riproduzione tramite il motore audio nativo (ASIO/WASAPI). Il tempo si stima in locale
// tra un aggiornamento e l'altro, cosi' il testo scorre fluido.
class NativeTransport {
  constructor(api, onEnded) {
    this.api = api;
    this.onEnded = onEnded;
    this.base = { pos: 0, at: performance.now(), playing: false };
    this.latency = 0;
    this.micLevel = 0;
    this.status = {};
    this.timer = setInterval(() => this.poll(), 100);
  }
  dispose() { clearInterval(this.timer); }
  time() { return this.base.playing ? this.base.pos + (performance.now() - this.base.at) / 1000 : this.base.pos; }
  _set(st) {
    const now = performance.now();
    const pred = this.time();
    if (st.playing && this.base.playing && Math.abs(pred - st.position) < 0.08) {
      this.base = { pos: pred + (st.position - pred) * 0.15, at: now, playing: true };
    } else {
      this.base = { pos: st.position, at: now, playing: !!st.playing };
    }
    this.latency = st.music_latency || st.output_latency || 0;   // con soundbar/TV: ritardo misurato, il testo si sposta
    this.micLevel = st.mic_level || 0;
    if (st.fx_light && !this._lightWarned && !window.KSB_LOWPOWER) { this._lightWarned = true; window.dispatchEvent(new CustomEvent('ksb-fx-light')); }
    this.status = st;
  }
  async poll() {
    if (this.busy) return;
    this.busy = true;
    try {
      const st = await this.api.get('/audio/state');
      const wasPlaying = this.base.playing;
      this._set(st);
      if (st.ended && wasPlaying && !st.playing) this.onEnded();
    } catch { /* motore occupato */ }
    this.busy = false;
  }
  async load(songId, variant, position, play) {
    const r = await this.api.post('/audio/load', { song_id: songId, variant, position, play });
    this.base = { pos: position, at: performance.now(), playing: !!play };
    return r;
  }
  async transport(action, position = 0) {
    if (action === 'play') this.base = { pos: this.base.pos, at: performance.now(), playing: true };
    if (action === 'pause') this.base = { pos: this.time(), at: performance.now(), playing: false };
    if (action === 'seek') this.base = { ...this.base, pos: position, at: performance.now() };
    const st = await this.api.post('/audio/transport', { action, position });
    if (action !== 'play') this._set(st);
    return st;
  }
  gains(g) { return this.api.post('/audio/gains', g).catch(() => {}); }
  mic(cfg) { return this.api.post('/audio/mic', cfg); }
}

export class Player {
  constructor(api, { onNext, onClose, onStatus }) {
    window.addEventListener('ksb-fx-light', () => this._toast('Il computer è al limite: effetti in versione leggera (senza voce doppia e armonia), così l\'audio resta fluido.'));
    this.api = api;
    this.onNext = onNext;
    this.onClose = onClose;
    this.onStatus = onStatus;
    this.el = $('#player');
    this.ctx = null;
    this.mic = null;
    this.buffers = {};         // key -> {inst, voc}
    this.sources = null;
    this.playing = false;
    this.t0 = 0;               // ctx time corrispondente ad audioTime 0
    this.pausedAt = 0;         // audioTime quando in pausa
    this.semitones = 0;
    this.tempo = 1;
    this.key = 'original';
    this.themeChoice = localStorage.getItem('ksb.theme') || 'random';
    this.guide = Number(localStorage.getItem('ksb.guide') || 0);
    this.vol = Number(localStorage.getItem('ksb.vol') || 90);
    this.raf = 0;
    this.idleTimer = 0;
    this.slotLine = [-1, -1];
    this.lineEls = new Map();
    this._bind();
  }

  // ------------------------------------------------------------------------- apertura
  async open(songId, { next } = {}) {
    this.close(false);
    this.songId = songId;
    this.next = next;
    this.waitingNext = false;
    this.el.classList.remove('hidden');
    this._msg('Carico il brano…');
    $('#endcard').classList.add('hidden');
    $('#slot0').innerHTML = ''; $('#slot1').innerHTML = '';
    this.slotLine = [-1, -1];
    this.lineEls.clear();

    const data = await this.api.get(`/library/${songId}`);
    this.meta = data.meta;
    this.lines = (data.lyrics?.lines || []).filter((l) => l.words?.length);
    this.rhythm = new Rhythm(data.analysis);
    const files = this.meta.files || [];
    this.hasVideo = files.includes('video.mp4');

    $('#p-title').textContent = this.meta.title || '';
    $('#p-artist').textContent = this.meta.artist || '';
    $('#p-art').style.backgroundImage = files.includes('cover.jpg') ? `url('${this.api.file(songId, 'cover.jpg')}')` : '';
    const sync = { aligned: 'parola per parola', hybrid: 'parola per parola', lrc: 'solo righe', transcribed: 'testo trascritto' }[this.meta.sync_mode] || '';
    $('#p-badges').innerHTML = sync ? `<span class="badge ${this.meta.sync_mode === 'lrc' ? 'warn' : 'ok'}">${esc(sync)}</span>` : '';
    $('#p-next').classList.toggle('hidden', !next);

    this.native?.dispose();
    this.native = null;
    const cfg = audioCfg();
    if (cfg.mode === 'native') {
      try {
        this._msg('Avvio l\'audio a bassa latenza…');
        await ensureNativeOpen(this.api);
        this.native = new NativeTransport(this.api, () => this._ended());
      } catch (e) {
        this._toast(`Audio a bassa latenza non disponibile (${e.message.slice(0, 120)}): uso l'audio standard. Controlla Impostazioni → Audio.`);
      }
    }
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
      this.master = this.ctx.createGain();
      this.instGain = this.ctx.createGain();
      this.vocGain = this.ctx.createGain();
      this.instGain.connect(this.master); this.vocGain.connect(this.master);
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    if (!this.native && cfg.browserSink && this.ctx.setSinkId && this.ctx.sinkId !== cfg.browserSink) {
      try { await this.ctx.setSinkId(cfg.browserSink); } catch { /* dispositivo non piu' presente */ }
    }

    this.semitones = 0; this.tempo = 1; this.playTempo = 1; this.key = 'original';
    this.buffers = {};
    this._updateCtlLabels();
    if (this.native) {
      this._msg('Carico il brano…');
      const r = await this.native.load(songId, 'original', 0, false);
      this.duration = r.duration;
    } else {
      await this._loadBuffers('original');
      this.duration = this.buffers.original.inst.duration;
    }
    this._applyGains();
    this._fxInit();
    $('#p-dur').textContent = fmt(this.duration);
    this._renderMarks();

    // video di sfondo
    const v = $('#bg-video');
    if (this.hasVideo) { v.src = this.api.file(songId, 'video.mp4'); v.load(); } else v.removeAttribute('src');
    this._themeOptions();
    $('#p-theme').value = this.themeChoice;
    this._setTheme(this.themeChoice);

    this._msg(null);
    if (!this.lines.length) this._msg('Testo non disponibile per questo brano', 'Puoi comunque cantare sulla base');
    this.pausedAt = 0;
    this.play();
    this._loop();
    this._poke();
  }

  async _loadBuffers(key) {
    if (this.buffers[key]) return this.buffers[key];
    const path = (stem) => key === 'original' ? `/library/${this.songId}/files/${stem}.ogg` : `/library/${this.songId}/variant/${key}/${stem}.ogg`;
    const [a, b] = await Promise.all([this.api.arrayBuffer(path('instrumental')), this.api.arrayBuffer(path('vocals'))]);
    const [inst, voc] = await Promise.all([this.ctx.decodeAudioData(a), this.ctx.decodeAudioData(b)]);
    // tieni in memoria al massimo originale + una variante
    for (const k of Object.keys(this.buffers)) if (k !== 'original' && k !== key) delete this.buffers[k];
    this.buffers[key] = { inst, voc };
    return this.buffers[key];
  }

  close(notify = true) {
    if (!this.songId) return;
    this.pause();
    if (this.native) {
      // il microfono resta com'e' (lo spegne solo la regia): si toglie solo la melodia del brano all'autotune
      this.native.mic({ melody: null, key_conf: 0, transpose: 0, tempo: 1 }).catch(() => {});
      this.native.transport('unload').catch(() => {});
      this.native.dispose();
      this.native = null;
    }
    cancelAnimationFrame(this.raf);
    if (this.theme) this.theme.dispose();
    this.theme = null;
    const v = $('#bg-video'); v.pause();
    this.el.classList.add('hidden');
    $('#mic-pop').classList.add('hidden');
    clearInterval(this.endTimer);
    if (!this.tvMode) window.ksb.setFullscreen(false);
    this.songId = null;
    this.onStatus?.();
    this.buffers = {};
    if (notify && this.onClose) this.onClose();
  }

  // ------------------------------------------------------------------------- regia (telefono / console)
  nowInfo() {
    return {
      song_id: this.songId, title: this.meta?.title, artist: this.meta?.artist, playing: !!this.playing,
      guide: this.guide, key: this.semitones, tempo: this.tempo,
      mic: this.native ? !!this.native.status?.mic_on : !!this.mic?.on, fx: this._fxState().preset, micvol: this._fxState().volume,
      fxp: this._fxParams(this._fxState().preset), keyname: this.keyName || null, native: !!this.native,
      position: Math.round(this.songTime()), duration: Math.round(this.duration || 0),
    };
  }

  command(action, v) {
    if (!this.songId) return;
    switch (action) {
      case 'toggle': this.toggle(); break;
      case 'play': this.play(); break;
      case 'pause': this.pause(); break;
      case 'rew': this.seekSong(this.songTime() - 10); break;
      case 'guide': this.guide = Math.max(0, Math.min(100, Number(v) || 0)); localStorage.setItem('ksb.guide', this.guide); this._applyGains(); break;
      case 'key': this.changeVariant(Number(v) > 0 ? 1 : -1, 0); break;
      case 'tempo': this.changeVariant(0, Number(v) > 0 ? 1 : -1); break;
      case 'mic': {
        const on = this.native ? !!this.native.status?.mic_on : !!this.mic?.on;
        if (!!v !== on) { if (!this.native && !this.mic) this.mic = new Mic(this.ctx); this._micToggle(); }
        break;
      }
      case 'fx': this._fxSet({ preset: String(v) }); this._fxParamsUI(); break;
      case 'fxparam': {           // dal telefono: {k, v} (semitoni, intensita', velocita', scala)
        if (!v || !v.k) break;
        if (this.native) this.native.mic({ params: { [v.k]: v.k === 'pitch' ? fxPitch() : this._fxParams(this._fxState().preset)[v.k] } }).then(() => this._micInfo()).catch(() => {});
        this._fxParamsUI();
        break;
      }
      case 'micvol': { const x = Math.max(0, Math.min(2, Number(v) || 0)); this._fxSet({ volume: x }); const el = document.querySelector('#mic-vol'); if (el) el.value = x; break; }
      case 'mode': if (v !== 'karaoke' && this.playing) this.pause(); break;
      default: break;
    }
    this.onStatus?.();
  }

  // ------------------------------------------------------------------------- trasporto
  audioTime() {
    if (this.native) return this.native.time();
    return this.playing ? this.ctx.currentTime - this.t0 : this.pausedAt;
  }
  /** tempo del brano originale (quello dei testi), compensando la latenza d'uscita */
  songTime() {
    const lat = !this.playing ? 0 : this.native ? this.native.latency : (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0);
    return Math.max(0, this.audioTime() - lat) * this.playTempo;
  }

  play() {
    if (this.native) {
      if (this.playing) return;
      this.playing = true;
      this.native.transport('play');
      this._playUI();
      return;
    }
    if (this.playing || !this.buffers[this.key]) return;
    const { inst, voc } = this.buffers[this.key];
    if (this.pausedAt >= inst.duration - 0.05) this.pausedAt = 0;
    const when = this.ctx.currentTime + 0.06;
    const mk = (buf, dest) => { const s = this.ctx.createBufferSource(); s.buffer = buf; s.connect(dest); s.start(when, this.pausedAt); return s; };
    this.sources = [mk(inst, this.instGain), mk(voc, this.vocGain)];
    this.sources[0].onended = () => { if (this.playing && this.audioTime() >= inst.duration - 0.2) this._ended(); };
    this.t0 = when - this.pausedAt;
    this.playing = true;
    this._playUI();
  }

  _playUI() {
    $('#endcard').classList.add('hidden');
    $('#p-play').innerHTML = '<svg class="i"><use href="#i-pause"/></svg>';
    const v = $('#bg-video');
    if (this.theme?.v) { v.playbackRate = this.playTempo; v.play().catch(() => {}); }
  }

  pause() {
    if (!this.playing) return;
    if (this.native) {
      this.playing = false;
      this.native.transport('pause');
      $('#p-play').innerHTML = '<svg class="i"><use href="#i-play"/></svg>';
      $('#bg-video').pause();
      this._poke();
      return;
    }
    this.pausedAt = this.audioTime();
    this.playing = false;
    for (const s of this.sources || []) { s.onended = null; try { s.stop(); } catch { /* */ } }
    this.sources = null;
    $('#p-play').innerHTML = '<svg class="i"><use href="#i-play"/></svg>';
    $('#bg-video').pause();
    this._poke();
  }

  toggle() { this.playing ? this.pause() : this.play(); }

  seekSong(songT) {
    if (this.native) {
      const pos = Math.max(0, Math.min(this.duration / this.playTempo - 0.1, songT / this.playTempo));
      this.slotLine = [-1, -1];
      this.native.transport('seek', pos);
      return;
    }
    const was = this.playing;
    this.pause();
    this.pausedAt = Math.max(0, Math.min(this.duration / this.playTempo - 0.1, songT / this.playTempo));
    this.slotLine = [-1, -1];
    if (was) this.play();
  }

  /** la scaletta e' cambiata mentre il brano e' aperto (richieste dai telefoni, «Metti dopo» dalla regia) */
  setNext(next) {
    const had = !!this.next;
    this.next = next || null;
    if (!this.songId) return;
    $('#p-next').classList.toggle('hidden', !this.next);
    // a fine brano con la scaletta vuota: appena arriva una canzone si riparte da soli
    if (this.waitingNext && this.next && !had) { this.waitingNext = false; this._ended(); }
  }
  _ended() {
    this.waitingNext = !this.next;
    this.pause();
    this.pausedAt = 0;
    if (this.native) this.native.transport('seek', 0);
    const card = $('#endcard');
    card.classList.remove('hidden');
    $('#end-s').textContent = this.next ? `Prossimo in scaletta: ${this.next.title}${this.next.artist ? ' — ' + this.next.artist : ''}` : 'Fine della scaletta.';
    const row = $('#end-row');
    row.innerHTML = `${this.next ? '<button class="btn primary" id="end-next">Prossimo <span id="end-cd">(8)</span></button>' : ''}
      <button class="btn" id="end-again">Ricanta</button><button class="btn" id="end-close">Torna indietro</button>`;
    let n = 8;
    clearInterval(this.endTimer);
    if (this.next) {
      this.endTimer = setInterval(() => {
        n--; const cd = $('#end-cd'); if (cd) cd.textContent = `(${n})`;
        if (n <= 0) { clearInterval(this.endTimer); this.onNext(); }
      }, 1000);
      $('#end-next').onclick = () => { clearInterval(this.endTimer); this.onNext(); };
    }
    $('#end-again').onclick = () => { clearInterval(this.endTimer); this.waitingNext = false; card.classList.add('hidden'); this.seekSong(0); this.playing = false; this.play(); };
    $('#end-close').onclick = () => { clearInterval(this.endTimer); this.close(); };
  }

  // ------------------------------------------------------------------------- tonalita' / velocita'
  _updateCtlLabels() {
    $('#p-key').textContent = this.semitones > 0 ? `+${this.semitones}` : String(this.semitones);
    $('#p-tmp').textContent = `${Math.round(this.tempo * 100)}%`;
  }

  changeVariant(dSemi, dTempoStep) {
    this.semitones = Math.max(-6, Math.min(6, this.semitones + dSemi));
    if (dTempoStep) {
      const i = TEMPI.findIndex((x) => Math.abs(x - this.tempo) < 0.001);
      this.tempo = TEMPI[Math.max(0, Math.min(TEMPI.length - 1, (i < 0 ? 5 : i) + dTempoStep))];
    }
    this._updateCtlLabels();
    clearTimeout(this.varTimer);
    this.varTimer = setTimeout(() => this._applyVariant(), 450);   // raggruppa i clic ravvicinati
  }

  async _applyVariant() {
    const semis = this.semitones, tempo = this.tempo;
    const busy = $('#p-busy');
    busy.classList.remove('hidden');
    try {
      const r = await this.api.post(`/library/${this.songId}/variant`, { semitones: semis, tempo });
      if (this.native) {
        if (semis !== this.semitones || tempo !== this.tempo) return;
        const songT = this.songTime();
        await this.native.load(this.songId, r.key, songT / tempo, this.playing);
        this.key = r.key;
        this.playTempo = tempo;
        this.native.mic({ transpose: semis, tempo }).catch(() => {});
        return;
      }
      await this._loadBuffers(r.key);
      if (semis !== this.semitones || tempo !== this.tempo) return; // cambiato nel frattempo
      const songT = this.songTime();
      const was = this.playing;
      this.pause();
      this.key = r.key;
      this.playTempo = tempo;
      this.pausedAt = songT / tempo;
      if (was) this.play();
    } catch (e) {
      this._toast(`Non riesco a cambiare tonalità/velocità: ${e.message}`);
    } finally {
      busy.classList.add('hidden');
    }
  }

  // ------------------------------------------------------------------------- volumi
  _applyGains() {
    $('#p-guide').value = this.guide; $('#p-guide-v').textContent = `${this.guide}%`;
    $('#p-vol').value = this.vol;
    if (this.native) {
      clearTimeout(this._gt);
      // "Base" regola solo il brano, "Microfono" solo la voce
      this._gt = setTimeout(() => this.native?.gains({ instrumental: 1, vocals: Math.pow(this.guide / 100, 1.5), master: this.vol / 100 }), 30);
      return;
    }
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.vol / 100, t, 0.03);
    this.vocGain.gain.setTargetAtTime(Math.pow(this.guide / 100, 1.5), t, 0.03);
    $('#p-guide').value = this.guide; $('#p-guide-v').textContent = `${this.guide}%`;
    $('#p-vol').value = this.vol;
  }

  // ------------------------------------------------------------------------- temi
  _themeOptions() {
    const groups = [...new Set(THEMES.map((x) => x.group))];
    $('#p-theme').innerHTML = '<option value="random">🎲 Casuale (cambia a ogni brano)</option>' +
      groups.map((gname) => `<optgroup label="${gname}">${THEMES.filter((x) => x.group === gname)
        .map((x) => `<option value="${x.id}" ${x.id === 'video' && !this.hasVideo ? 'disabled' : ''}>${x.label}</option>`).join('')}</optgroup>`).join('');
  }

  _cycleTheme() {
    const ids = THEMES.filter((x) => x.id !== 'video' || this.hasVideo).map((x) => x.id);
    const i = ids.indexOf(this.themeName);
    const next = ids[(i + 1) % ids.length];
    $('#p-theme').value = next;
    this._setTheme(next);
  }

  _setTheme(choice) {
    if (this.theme) this.theme.dispose();
    this.themeChoice = choice;
    localStorage.setItem('ksb.theme', choice);
    let name = choice;
    if (choice === 'random') {
      const pool = THEMES.filter((x) => x.id !== 'video' || this.hasVideo).map((x) => x.id).filter((x) => x !== this.themeName);
      name = pool[Math.floor(Math.random() * pool.length)];
    }
    if (name === 'video' && !this.hasVideo) name = 'minimal';
    this.themeName = name;
    this.theme = createTheme(name, $('#bg-canvas'), $('#bg-video'), this.hasVideo);
    const c = this.theme.colors;
    const ly = $('#lyrics');
    ly.style.setProperty('--base', c.base); ly.style.setProperty('--fill', c.fill);
    ly.style.setProperty('--glow', c.glow); ly.style.setProperty('--ly', c.y || '50%'); ly.style.setProperty('--glowc', c.glowc); ly.style.setProperty('--cd', c.cd);
    const v = $('#bg-video');
    if (this.theme.v && this.playing) { v.playbackRate = this.playTempo; v.currentTime = this.songTime(); v.play().catch(() => {}); }
    if (!this.theme.v) v.pause();
  }

  // ------------------------------------------------------------------------- testo
  _lineEl(i) {
    let el = this.lineEls.get(i);
    if (el) return el;
    const line = this.lines[i];
    el = document.createElement('span');
    el.className = 'ltxt';
    el.innerHTML = line.words.map((w, k) => `<span class="w" data-k="${k}">${esc(w.text)}<span class="f"><span class="m">${esc(w.text)}</span></span></span>`).join('');
    el._words = [...el.querySelectorAll('.w')];
    el._last = new Array(line.words.length).fill(-1);
    this.lineEls.set(i, el);
    if (this.lineEls.size > 12) this.lineEls.delete(this.lineEls.keys().next().value);
    return el;
  }

  _fit(slot) {
    slot.style.fontSize = '';
    const max = window.innerWidth * 0.9;
    const w = slot.scrollWidth;
    if (w > max) slot.style.fontSize = `${parseFloat(getComputedStyle(slot).fontSize) * (max / w)}px`;
  }

  _renderLyrics(t) {
    const L = this.lines;
    if (!L.length) return;
    let c = L.findIndex((l) => l.end + HOLD > t);
    if (c < 0) c = L.length;
    for (let s = 0; s < 2; s++) {
      const slot = s === 0 ? $('#slot0') : $('#slot1');
      let li = c % 2 === s ? c : c + 1;
      if (li >= L.length || L[li].start - t > LEAD) li = -1;
      // la riga "successiva" appare solo se quella corrente e' gia' visibile
      if (li === c + 1 && (c >= L.length || L[c].start - t > LEAD)) li = -1;
      if (this.slotLine[s] !== li) {
        this.slotLine[s] = li;
        slot.innerHTML = '';
        slot.classList.remove('enter');
        if (li >= 0) {
          const el = this._lineEl(li);
          el._last.fill(-1);
          slot.append(el);
          void slot.offsetWidth;
          slot.classList.add('enter');
          this._fit(slot);
        }
      }
      if (li < 0) continue;
      const line = L[li];
      const el = this.lineEls.get(li);
      slot.classList.toggle('next', t < line.start - 0.15 && li !== c);
      // riempimento parola per parola
      line.words.forEach((w, k) => {
        const p = t <= w.start ? 0 : t >= w.end ? 1 : (t - w.start) / Math.max(0.05, w.end - w.start);
        const q = Math.round(p * 1000);
        if (el._last[k] !== q) {
          el._last[k] = q;
          const we = el._words[k];
          we.style.setProperty('--p', p <= 0 ? '-10%' : p >= 1 ? '120%' : `${(4 + p * 100).toFixed(1)}%`);
          we.classList.toggle('on', p > 0 && p < 1);
        }
      });
      // conto alla rovescia dopo una pausa lunga
      const prevEnd = li > 0 ? L[li - 1].end : 0;
      const wait = line.start - t;
      let cd = slot.querySelector('.countdown');
      if (li === c && wait > 0 && wait <= COUNTDOWN && line.start - prevEnd > COUNTDOWN + 1) {
        if (!cd) { cd = document.createElement('div'); cd.className = 'countdown'; cd.innerHTML = '<i></i><i></i><i></i>'; slot.append(cd); }
        [...cd.children].forEach((d, k) => d.classList.toggle('gone', wait < (3 - k) * (COUNTDOWN / 3)));
      } else if (cd) cd.remove();
    }
    // pausa strumentale lunga: mostra un messaggio leggero
    const showBreak = c < L.length && L[c].start - t > LEAD && t > 1;
    const first = c === 0 && L[0].start - t > LEAD;
    const msg = $('#p-msg');
    if ((showBreak || first) && !this._noLyricsMsg) {
      const secs = Math.ceil(L[c].start - t);
      msg.innerHTML = `${first ? '🎤 Preparati…' : '♪ ♪ ♪'}<small>si canta tra ${secs} s</small>`;
      msg.classList.remove('hidden');
    } else if (!this._noLyricsMsg) msg.classList.add('hidden');
    if (c >= L.length && !this._noLyricsMsg) msg.classList.add('hidden');
  }

  _renderMarks() {
    const m = $('#p-marks');
    const L = this.lines || [];
    const marks = L.filter((l, i) => i === 0 || l.start - L[i - 1].end > 4).map((l) => l.start);
    m.innerHTML = marks.map((s) => `<i style="left:${(s / this.duration) * 100}%"></i>`).join('');
  }

  // ------------------------------------------------------------------------- ciclo
  _loop() {
    cancelAnimationFrame(this.raf);
    const frame = () => {
      if (!this.songId) return;
      const t = this.songTime();
      const songDur = this.duration;
      // computer lento (es. Mac Intel): sfondo a 30 fotogrammi al secondo, lascia respiro all'audio
      const skip = window.KSB_LOWPOWER && (this._fr = (this._fr || 0) + 1) % 2;
      if (!skip) try { this.theme?.draw(t, this.rhythm); } catch (e) { console.error(e); }
      this._renderLyrics(t);
      $('#p-fill').style.width = `${Math.min(100, (t / songDur) * 100)}%`;
      $('#p-cur').textContent = fmt(t);
      // video sincronizzato
      const v = $('#bg-video');
      if (this.theme?.v && this.playing && v.readyState >= 2) {
        if (Math.abs(v.currentTime - t) > 0.3) v.currentTime = t;
        if (v.playbackRate !== this.playTempo) v.playbackRate = this.playTempo;
        if (v.paused) v.play().catch(() => {});
      }
      if (this.native) $('#mic-meter').style.width = `${(this.native.status.mic_on ? this.native.micLevel : 0) * 100}%`;
      else if (this.mic?.on) $('#mic-meter').style.width = `${this.mic.level() * 100}%`;
      this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
  }

  _msg(text, small) {
    const m = $('#p-msg');
    this._noLyricsMsg = !!text;
    if (!text) { m.classList.add('hidden'); return; }
    m.innerHTML = `${esc(text)}${small ? `<small>${esc(small)}</small>` : ''}`;
    m.classList.remove('hidden');
  }

  _toast(t) {
    const el = document.createElement('div'); el.className = 'toast err'; el.textContent = t;
    $('#toasts').append(el); setTimeout(() => el.remove(), 6000);
  }

  _poke() {
    this.el.classList.remove('idle');
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.playing && $('#mic-pop').classList.contains('hidden')) this.el.classList.add('idle');
    }, 3000);
  }

  // ------------------------------------------------------------------------- microfono
  _fxState() {
    try { return { preset: 'naturale', volume: 1, echo: 0.25, reverb: 0.35, ...JSON.parse(localStorage.getItem('ksb.micfx') || '{}') }; } catch { return { preset: 'naturale', volume: 1, echo: 0.25, reverb: 0.35 }; }
  }

  _fxInit() {
    const fx = this._fxState();
    $('#mic-vol').value = fx.volume * 100; $('#mic-echo').value = fx.echo * 100; $('#mic-rev').value = fx.reverb * 100;
    const grid = $('#mic-fx-grid');
    grid.innerHTML = FX.map((f) => `<button data-fx="${f.id}" class="${f.id === fx.preset ? 'on' : ''}" ${!this.native && f.id !== 'naturale' ? 'disabled' : ''}><b>${f.e}</b>${f.l}</button>`).join('');
    grid.querySelectorAll('button').forEach((b) => (b.onclick = () => { this._fxSet({ preset: b.dataset.fx }); this._fxParamsUI(); }));
    this._fxParamsUI();
    $('#mic-dm').checked = localStorage.getItem('ksb.dm') === '1';
    $('#mic-dm').disabled = !this.native;
    $('#mic-dm').onchange = (e) => { localStorage.setItem('ksb.dm', e.target.checked ? '1' : '0'); this.native?.mic({ direct_monitor: e.target.checked }).catch(() => {}); };
    $('#mic-dev').classList.toggle('hidden', !!this.native);
    this._takeInit();
    this._micInfo();
    if (this.native) {
      // tonalita' per l'autotune + ultime impostazioni; il microfono si riaccende se era acceso
      this.native.mic({ song_id: this.songId, transpose: 0, tempo: 1, preset: fx.preset, volume: fx.volume, echo: fx.echo, reverb: fx.reverb,
                        params: this._fxParams(fx.preset), direct_monitor: localStorage.getItem('ksb.dm') === '1',
                        on: localStorage.getItem('ksb.micon') === '1' })
        .then(() => this._micButtons()).catch(() => {});
      window.dispatchEvent(new CustomEvent('ksb-fx-preset', { detail: fx.preset }));
      this.api.get(`/library/${this.songId}/key`).then((k) => { this.keyName = k.name; this._micInfo(); this._fxParamsUI(); }).catch(() => {});
    }
  }

  // Prova effetti: registra la voce e la riascolta pulita o con l'effetto attuale
  _takeInit() {
    const box = $('#mic-take');
    box.classList.toggle('hidden', !this.native);
    if (!this.native) return;
    const call = (body) => this.api.post('/audio/take', body);
    const show = (st) => {
      $('#take-dry').disabled = $('#take-fx').disabled = !st.has_take || st.recording;
      $('#take-rec').textContent = st.recording ? '⏹ Ferma' : st.has_take ? '⏺ Registra di nuovo' : '⏺ Registra 8 s';
      $('#take-bar').style.width = `${Math.round((st.recording ? st.progress : st.play_progress) * 100)}%`;
      $('#take-bar').classList.toggle('rec', !!st.recording);
    };
    const follow = () => {
      clearInterval(this._takeT);
      this._takeT = setInterval(async () => {
        const st = await call({ action: 'status' }).catch(() => null);
        if (!st) return;
        show(st);
        if (!st.recording && !st.playing) { clearInterval(this._takeT); $('#take-bar').style.width = '0%'; }
      }, 150);
    };
    $('#take-rec').onclick = async () => {
      try {
        const st = await call({ action: 'status' });
        if (st.recording) { await call({ action: 'stop' }); return follow(); }
        if (this.playing) this.pause();
        this._toast('Canta adesso: registro 8 secondi');
        show(await call({ action: 'rec', seconds: 8 })); follow();
      } catch (e) { this._toast(e.message.split('\n')[0]); }
    };
    $('#take-dry').onclick = async () => { show(await call({ action: 'play', fx: false })); follow(); };
    $('#take-fx').onclick = async () => {
      $('#take-fx').textContent = '⏳'; 
      try { show(await call({ action: 'play', fx: true })); follow(); } catch (e) { this._toast(e.message.split('\n')[0]); }
      $('#take-fx').textContent = '▶ Con effetto';
    };
    call({ action: 'status' }).then(show).catch(() => {});
  }

  _fxParams(preset) { return fxParamsOf(preset); }

  _fxParamsUI() {
    const box = $('#mic-fx-params');
    const preset = this._fxState().preset;
    const PITCH = ['pitch', 'Semitoni (tutti gli effetti)', 'range', -12, 12, 1, (v) => (v > 0 ? `+${v}` : `${v}`)];
    const defs = this.native ? [PITCH, ...(FX_PARAMS[preset] || [])] : null;
    if (!defs) { box.innerHTML = ''; return; }
    const cur = this._fxParams(preset);
    box.innerHTML = defs.map(([id, label, type, a, b, step, fmt]) => type === 'select'
      ? `<div class="r"><span>${label}</span><select data-p="${id}">${a.map(([v, l]) => `<option value="${v}" ${String(cur[id]) === v ? 'selected' : ''}>${l}${v === 'auto' && this.keyName ? ` (${this.keyName})` : ''}</option>`).join('')}</select></div>`
      : `<div class="r"><span>${label}</span><input type="range" data-p="${id}" min="${a}" max="${b}" step="${step}" value="${cur[id]}"><span class="v">${fmt(cur[id])}</span></div>`).join('')
      + (preset === 'trap' ? '<div class="r" style="opacity:.75;font-size:12px">Sulla Scarlett spegni il tasto Direct Monitor: se è acceso esce anche la voce naturale e l\'effetto sparisce.</div>' : '');
    box.querySelectorAll('[data-p]').forEach((el) => {
      el.oninput = () => {
        const id = el.dataset.p;
        const def = defs.find((d) => d[0] === id);
        const val = el.tagName === 'SELECT' ? el.value : Number(el.value);
        if (def[2] === 'range') el.nextElementSibling.textContent = def[6](val);
        fxParamSave(preset, id, val);
        clearTimeout(this._pT);
        this._pT = setTimeout(() => this.native?.mic({ params: { [id]: val } }).catch(() => {}), 80);
      };
    });
  }

  _fxSet(change) {
    const fx = { ...this._fxState(), ...change };
    localStorage.setItem('ksb.micfx', JSON.stringify(fx));
    if (change.preset) $('#mic-fx-grid').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.fx === fx.preset));
    if (change.preset) window.dispatchEvent(new CustomEvent('ksb-fx-preset', { detail: fx.preset }));
    if (this.native) {
      clearTimeout(this._fxT);
      const body = change.preset ? { ...change, params: this._fxParams(change.preset) } : change;
      this._fxT = setTimeout(() => this.native?.mic(body).then(() => this._micInfo()).catch(() => {}), 60);
    } else {
      if (change.volume !== undefined) this.mic?.setVolume(change.volume);
      if (change.echo !== undefined) this.mic?.setEcho(change.echo);
      if (change.reverb !== undefined) this.mic?.setReverb(change.reverb);
    }
  }

  _micInfo() {
    const el = $('#mic-info');
    if (!this.native) { el.textContent = 'Modalità audio standard: per gli effetti voce e il ritardo minimo attiva «Bassa latenza» in Impostazioni → Audio.'; return; }
    const st = this.native.status || {};
    const ms = st.voice_latency_ms ? `Ritardo voce stimato: ${Math.round(st.voice_latency_ms)} ms` : '';
    el.textContent = [ms, this.keyName ? `Tonalità brano: ${this.keyName}` : ''].filter(Boolean).join(' · ');
  }

  _micButtons() {
    const on = this.native ? !!this.native.status.mic_on : !!this.mic?.on;
    $('#mic-toggle').textContent = on ? 'Spegni' : 'Accendi';
    $('#p-mic').classList.toggle('on', on);
  }

  async _micPanel() {
    const pop = $('#mic-pop');
    pop.classList.toggle('hidden');
    this._poke();
    if (pop.classList.contains('hidden')) return;
    if (this.native) { await this.native.poll(); this._micInfo(); this._micButtons(); return; }
    if (!this.mic) { this.mic = new Mic(this.ctx); }
    try {
      if (!this._micAsked) { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach((t) => t.stop()); this._micAsked = true; }
      const devs = await this.mic.devices();
      const saved = localStorage.getItem('ksb.micdev');
      $('#mic-dev').innerHTML = devs.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || `Microfono ${i + 1}`)}</option>`).join('');
      if (saved && devs.some((d) => d.deviceId === saved)) $('#mic-dev').value = saved;
    } catch (e) {
      $('#mic-dev').innerHTML = '<option>Nessun microfono disponibile</option>';
    }
  }

  async _micToggle() {
    if (this.native) {
      const on = !this.native.status.mic_on;
      try {
        await this.native.mic({ on });
        localStorage.setItem('ksb.micon', on ? '1' : '0');
        await this.native.poll();
      } catch (e) { this._toast(`Microfono: ${e.message}`); }
      this._micButtons(); this._micInfo();
      return;
    }
    const b = $('#mic-toggle');
    if (this.mic.on) {
      this.mic.stop();
      b.textContent = 'Accendi'; $('#p-mic').classList.remove('on'); $('#mic-meter').style.width = '0';
      return;
    }
    try {
      const dev = $('#mic-dev').value;
      await this.mic.start(dev);
      const fx = this._fxState();
      this.mic.setVolume(fx.volume); this.mic.setEcho(fx.echo); this.mic.setReverb(fx.reverb);
      localStorage.setItem('ksb.micdev', dev);
      b.textContent = 'Spegni'; $('#p-mic').classList.add('on');
    } catch (e) { this._toast(`Microfono non disponibile: ${e.message}`); }
  }

  // ------------------------------------------------------------------------- comandi
  _bind() {
    $('#p-play').onclick = () => this.toggle();
    $('#p-back').onclick = () => this.close();
    $('#p-rew').onclick = () => this.seekSong(this.songTime() - 10);
    $('#p-fwd').onclick = () => this.seekSong(this.songTime() + 10);
    $('#p-next').onclick = () => { if (this.next) this.onNext(); };
    $('#p-full').onclick = () => window.ksb.toggleFullscreen();
    $('#p-key-d').onclick = () => this.changeVariant(-1, 0);
    $('#p-key-u').onclick = () => this.changeVariant(+1, 0);
    $('#p-tmp-d').onclick = () => this.changeVariant(0, -1);
    $('#p-tmp-u').onclick = () => this.changeVariant(0, +1);
    $('#p-guide').oninput = (e) => { this.guide = +e.target.value; localStorage.setItem('ksb.guide', this.guide); this._applyGains(); };
    $('#p-vol').oninput = (e) => { this.vol = +e.target.value; localStorage.setItem('ksb.vol', this.vol); this._applyGains(); };
    $('#p-theme').onchange = (e) => this._setTheme(e.target.value);
    $('#p-theme-next').onclick = () => this._cycleTheme();
    $('#p-mic').onclick = () => this._micPanel();
    $('#mic-toggle').onclick = () => this._micToggle();
    $('#mic-vol').oninput = (e) => this._fxSet({ volume: e.target.value / 100 });
    $('#mic-echo').oninput = (e) => this._fxSet({ echo: e.target.value / 100 });
    $('#mic-rev').oninput = (e) => this._fxSet({ reverb: e.target.value / 100 });
    $('#mic-dev').onchange = async () => { if (this.mic?.on) { this.mic.stop(); await this._micToggle(); } };

    const track = $('#p-track');
    const seekFromEvent = (e) => {
      const r = track.getBoundingClientRect();
      this.seekSong(((e.clientX - r.left) / r.width) * this.duration);
    };
    track.addEventListener('pointerdown', (e) => {
      seekFromEvent(e);
      const mv = (ev) => seekFromEvent(ev);
      window.addEventListener('pointermove', mv);
      window.addEventListener('pointerup', () => window.removeEventListener('pointermove', mv), { once: true });
    });

    this.el.addEventListener('mousemove', () => this._poke());
    this.el.addEventListener('dblclick', (e) => { if (!e.target.closest('.p-ctrl, .p-top, .pop')) window.ksb.toggleFullscreen(); });
    window.addEventListener('resize', () => { for (const s of ['#slot0', '#slot1']) this._fit($(s)); });
    document.addEventListener('keydown', (e) => {
      if (!this.songId || e.target.matches('input, select')) return;
      const k = e.key.toLowerCase();
      if (k === ' ') { e.preventDefault(); this.toggle(); }
      else if (k === 'arrowleft') this.seekSong(this.songTime() - 5);
      else if (k === 'arrowright') this.seekSong(this.songTime() + 5);
      else if (k === 'f') window.ksb.toggleFullscreen();
      else if (k === 'n' && this.next) this.onNext();
      else if (k === 't') this._cycleTheme();
      else if (k === 'escape') {
        if (!$('#mic-pop').classList.contains('hidden')) $('#mic-pop').classList.add('hidden');
        else if (document.fullscreenElement || window.innerHeight === screen.height) window.ksb.setFullscreen(false);
        else this.close();
      } else return;
      this._poke();
    });
  }
}

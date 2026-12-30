import { initUpdates } from './updates.js';
import { Api } from './api.js';
import { Player, fxParamSave } from './player.js';
import { audioCfg, saveAudioCfg, devLabel, nativeConfig } from './audiocfg.js';
import { initFesta } from './festa.js';
import { Stage } from './party.js';
import { playSound, stopSounds } from './sounds.js';
import { MicControl } from './micctl.js';
import { AutoAudio } from './autoaudio.js';
import { JoinCard } from './joincard.js';
import { TutorialCard } from './tutorial.js';
const IS_TV = location.hash === '#tv';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (n, cls = 'i') => `<svg class="${cls}"><use href="#i-${n}"/></svg>`;
export const fmtTime = (s) => {
  s = Math.max(0, Math.floor(s || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const ksb = window.ksb;

// Colore stabile da una stringa (copertine segnaposto)
function hue(str) { let h = 0; for (const c of String(str)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
function placeholderBg(title) {
  const h = hue(title);
  return `linear-gradient(135deg, hsl(${h} 80% 55%), hsl(${(h + 60) % 360} 75% 35%))`;
}
function initials(t) { return String(t || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join(''); }

const SYNC_LABEL = {
  aligned: ['ok', 'Sincronizzato'], hybrid: ['ok', 'Sincronizzato'],
  lrc: ['warn', 'Solo righe'], transcribed: ['cyan', 'Trascritto'],
};

// ============================================================================ toast
export function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = `<div>${esc(msg)}</div>`;
  $('#toasts').append(el);
  setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, kind === 'err' ? 7000 : 3500);
}

// ============================================================================ finestra modale
function modal(title, html, okLabel = 'OK') {
  return new Promise((resolve) => {
    const m = $('#modal');
    $('#m-title').textContent = title;
    $('#m-body').innerHTML = html;
    $('#m-ok').textContent = okLabel;
    m.classList.remove('hidden');
    const first = $('#m-body input[type=text]');
    if (first) setTimeout(() => { first.focus(); first.select(); }, 30);
    const done = (v) => { m.classList.add('hidden'); document.removeEventListener('keydown', key); resolve(v); };
    const key = (e) => { if (e.key === 'Escape') done(null); if (e.key === 'Enter' && e.target.matches('input[type=text]')) done($('#m-body')); };
    document.addEventListener('keydown', key);
    $('#m-ok').onclick = () => done($('#m-body'));
    $('#m-cancel').onclick = () => done(null);
  });
}
const COLORS = ['#ff3d9a', '#a64dff', '#37e2ff', '#3ddc97', '#ffb547', '#ff7a59', '#7c8cff', '#e8e8f0'];
function swatchesHtml(sel) { return `<div class="swatches">${COLORS.map((c) => `<i style="background:${c}" data-c="${c}" class="${c === sel ? 'on' : ''}"></i>`).join('')}</div>`; }
function bindSwatches(body) {
  $$('.swatches i', body).forEach((i) => (i.onclick = () => { $$('.swatches i', body).forEach((x) => x.classList.remove('on')); i.classList.add('on'); }));
  return () => $('.swatches i.on', body)?.dataset.c || null;
}

// ============================================================================ stato
const state = {
  api: null,
  view: 'search',
  results: [],
  library: [],
  collections: [],
  colSel: localStorage.getItem('ksb.colsel') || 'all',
  jobs: [],
  setlist: [],
  hw: null,
  settings: null,
  info: null,
};
// la scaletta sta nel motore: la vedono anche gli ospiti e la regia
let _svT = 0;
const saveSetlist = () => { clearTimeout(_svT); _svT = setTimeout(() => state.api?.req('PUT', '/setlist', state.setlist).catch(() => {}), 150); };
async function loadSetlist() { try { state.setlist = await state.api.get('/setlist'); } catch { /* */ } renderSetlist(); }
let player = null;
let festa = null;
const tv = { active: false };

// ============================================================================ avvio
async function boot() {
  const st = await ksb.setupStatus();
  if (st.status !== 'ready') {
    await runSetupUI(st);
  }
  $('#boot').classList.remove('hidden');
  $('#boot-msg').textContent = 'Avvio del motore…';
  const off = ksb.onSetupProgress((p) => { if (p.message) $('#boot-msg').textContent = p.message + '…'; });
  const r = await ksb.startEngine();
  off();
  if (!r.ok) {
    $('#boot-msg').innerHTML = `<span style="color:var(--err)">Il motore non è partito: ${esc(r.error)}</span><br><br>
      <button class="btn" id="boot-retry">Riprova</button> <button class="btn" id="boot-logs">Apri registro</button> <button class="btn" id="boot-reinst">Reinstalla componenti</button>
      ${(await ksb.appInfo()).updated ? '<br><br><button class="btn primary" id="boot-revert">Torna alla versione installata</button>' : ''}`;
    if ($('#boot-revert')) $('#boot-revert').onclick = async () => { await ksb.updateRevert(); ksb.relaunch(); };
    $('.boot .bar').classList.add('hidden');
    $('#boot-retry').onclick = () => location.reload();
    $('#boot-logs').onclick = () => ksb.openLogs();
    $('#boot-reinst').onclick = async () => { await runSetupUI({ status: 'install', state: {} }, true); location.reload(); };
    return;
  }
  state.api = new Api(r.engine.url, r.engine.token);
  await setupLowFx();                     // prima di disegnare qualsiasi cosa (anche nella finestra TV)
  if (IS_TV) return bootTv();
  initUpdates({ ksb, toast });
  player = new Player(state.api, { onNext: playNextInSetlist, onClose: () => refreshLibrary(), onStatus: () => reportNow() });
  $('#boot').classList.add('hidden');
  $('#shell').classList.remove('hidden');
  festa = initFesta({ api: () => state.api, toast, modal, ksb, onCmd: handleCmd, onPartyState, tvActive: () => tv.active, toTv: (m) => ksb.tvSend(m), playerOpen: () => !!player?.songId });
  festa.start();
  await loadSetlist();
  initTv();
  ksb.onEngineExit(() => toast('Il motore si è fermato inaspettatamente. Riavvia l\'app o vai in Impostazioni.', 'err'));
  await Promise.all([loadHardware(), refreshLibrary(), pollJobs()]);
  autoAudio.boot((await ksb.appInfo()).platform);
  renderSearchEmpty();
  renderSetlist();
  if (soloCanto()) { renderLibrary(); show('library'); } else $('#search-q').focus();
}
// edizione "per cantare" (Mac Intel): i brani si preparano sul PC e si importano
const soloCanto = () => state.hw && state.hw.can_prepare === false;

// ============================================================================ installazione
function runSetupUI(st, full = false) {
  return new Promise((resolve) => {
    $('#boot').classList.add('hidden');
    $('#setup').classList.remove('hidden');
    const isUpdate = st.status === 'update' && !full;
    if (isUpdate) {
      $('#setup-title').textContent = 'Aggiorno i componenti';
      $('#setup-desc').textContent = 'La nuova versione usa librerie aggiornate: ci vorrà poco.';
      $('#setup-note').textContent = '';
    }
    const logEl = $('#setup-log');
    let steps = [];
    const renderSteps = (cur, frac) => {
      $('#setup-steps').innerHTML = steps.map((s, i) => `
        <div class="step ${i < cur ? 'done' : i === cur ? 'run' : ''}"><span class="ic"></span>${esc(s.label)}
        ${i === cur && frac > 0 && frac < 1 ? `<span class="pct">${Math.round(frac * 100)}%</span>` : ''}</div>`).join('');
      const total = steps.length || 1;
      $('#setup-bar i').style.width = `${((cur + (frac || 0)) / total) * 100}%`;
    };
    const off = ksb.onSetupProgress((p) => {
      if (p.steps) steps = p.steps;
      if (p.gpu !== undefined) {
        $('#setup-info').innerHTML = `<dt>Scheda video</dt><dd>${p.gpu ? esc(p.gpu.name) + ' — accelerazione CUDA' : (/Mac/i.test(navigator.platform || '') ? 'Mac: componenti per macOS' : 'nessuna NVIDIA: modalità CPU/DirectML')}</dd>`;
      }
      if (p.stepIndex !== undefined && p.frac !== undefined) renderSteps(p.stepIndex, p.frac);
      if (p.message) $('#setup-msg').textContent = p.message;
      if (p.log) {
        logEl.textContent += p.log + '\n';
        if (logEl.textContent.length > 20000) logEl.textContent = logEl.textContent.slice(-15000);
        logEl.scrollTop = logEl.scrollHeight;
        $('#setup-msg').textContent = p.log.slice(0, 140);
      }
    });
    const go = async () => {
      $('#setup-go').disabled = true;
      $('#setup-go').textContent = 'Installazione in corso…';
      $('#setup-err').classList.add('hidden');
      const r = await ksb.runSetup({ full });
      if (r.ok) {
        off();
        $('#setup').classList.add('hidden');
        resolve();
      } else {
        $('#setup-err').textContent = 'Qualcosa è andato storto:\n' + r.error +
          '\n\nControlla la connessione e riprova. Se si ripete, manda il registro (Dettagli tecnici).';
        $('#setup-err').classList.remove('hidden');
        $('#setup-go').disabled = false;
        $('#setup-go').textContent = 'Riprova';
      }
    };
    $('#setup-go').onclick = go;
    if (isUpdate) go();
  });
}

// ============================================================================ navigazione
function show(view) {
  state.view = view;
  $$('.nav').forEach((n) => n.classList.toggle('active', n.dataset.view === view));
  $$('#main > .view').forEach((v) => v.classList.toggle('hidden', v.id !== `view-${view}`));
  if (view === 'library') refreshLibrary();
  if (view === 'settings') renderSettings();
  if (view === 'queue') renderSetlist();
  if (view === 'festa' || view === 'giochi') festa?.render();
}
$$('.nav').forEach((n) => (n.onclick = () => show(n.dataset.view)));

// ============================================================================ grafica leggera
// Sui computer deboli (Mac mini Intel) niente ombre e sfocature in tempo reale, meno particelle e
// animazioni a 30 fotogrammi: e' cio' che faceva rallentare karaoke e animazioni (e, rubando tempo
// al processore, poteva far gracchiare l'audio). Vale per la finestra principale e per la TV.
function lowFxWanted(hw) {
  const v = localStorage.getItem('ksb.lowfx') || 'auto';
  if (v === 'on') return true;
  if (v === 'off') return false;
  return hw.can_prepare === false || (hw.cpu_cores || 8) <= 4;
}
let lowFxOn = false;
async function setupLowFx() {
  let hw = {};
  try { hw = await state.api.get('/hardware'); } catch { /* si decide piu' tardi */ }
  applyLowFx(lowFxWanted(hw));
}
function applyLowFx(on) {
  window.KSB_LOWPOWER = on;
  document.body.classList.toggle('lowfx', on);
  if (on && !lowFxOn) {
    // le ombre sfocate del canvas sono l'operazione piu' costosa degli sfondi: le si spegne tutte
    const P = CanvasRenderingContext2D.prototype;
    const d = Object.getOwnPropertyDescriptor(P, 'shadowBlur');
    if (d && d.set) Object.defineProperty(P, 'shadowBlur', { configurable: true, get() { return 0; }, set() {} });
    const f = Object.getOwnPropertyDescriptor(P, 'filter');
    if (f && f.set) Object.defineProperty(P, 'filter', { configurable: true, get() { return 'none'; }, set() {} });
  }
  lowFxOn = lowFxOn || on;
}

// ============================================================================ hardware
async function loadHardware() {
  try {
    [state.hw, state.settings, state.info] = await Promise.all([state.api.get('/hardware'), state.api.get('/settings'), state.api.get('/info')]);
    const hw = state.hw;
    document.body.classList.toggle('solo-canto', hw.can_prepare === false);
    applyLowFx(lowFxWanted(hw));
    $('#hw-dot').className = 'dot ok';
    $('#hw-name').textContent = hw.can_prepare === false ? 'Mac' : (hw.gpu_name || (hw.directml ? 'GPU (DirectML)' : 'Solo CPU'));
    const prof = { qualita: 'Profilo qualità', veloce: 'Profilo veloce', cpu: 'Profilo CPU', apple: 'Profilo Mac (chip Apple)', apple_leggero: 'Profilo Mac leggero', solo_canto: 'Edizione per cantare' }[hw.profile] || hw.profile;
    $('#hw-prof').textContent = `${prof}${hw.vram_gb ? ` · ${hw.vram_gb} GB` : ''}`;
  } catch (e) {
    $('#hw-dot').className = 'dot err';
    $('#hw-name').textContent = 'Motore non raggiungibile';
  }
}

// ============================================================================ ricerca
const preview = new Audio();
preview.volume = 0.8;
let previewId = null;
preview.addEventListener('timeupdate', () => {
  const card = previewId && $(`.card[data-vid="${CSS.escape(previewId)}"]`);
  if (card && preview.duration) $('.pv i', card).style.width = `${(preview.currentTime / preview.duration) * 100}%`;
});
preview.addEventListener('playing', () => setPreviewUI(previewId, 'on'));
preview.addEventListener('ended', () => stopPreview());
preview.addEventListener('error', () => { if (previewId) { toast('Anteprima non disponibile per questo video', 'err'); stopPreview(); } });

function setPreviewUI(vid, mode) {
  $$('#search-results .card').forEach((c) => {
    const btn = $('.play', c);
    const active = c.dataset.vid === vid && mode;
    btn.classList.toggle('on', !!active);
    btn.classList.toggle('loading', active === 'loading');
    btn.innerHTML = active === 'loading' ? icon('loader') : active ? icon('stop') : icon('play');
    $('.eq', c).classList.toggle('hidden', active !== 'on');
    if (!active) $('.pv i', c).style.width = '0';
  });
}
function stopPreview() { preview.pause(); preview.removeAttribute('src'); preview.load(); setPreviewUI(previewId, null); previewId = null; }
function togglePreview(vid) {
  if (previewId === vid) return stopPreview();
  stopPreview();
  previewId = vid;
  setPreviewUI(vid, 'loading');
  preview.src = state.api.preview(vid);
  preview.play().then(() => {
    // salta l'intro: l'anteprima parte da circa un terzo del brano
    const seekIn = () => { if (preview.duration > 90 && preview.currentTime < 5) preview.currentTime = Math.min(60, preview.duration / 3); };
    if (preview.readyState >= 1) seekIn(); else preview.addEventListener('loadedmetadata', seekIn, { once: true });
  }).catch(() => {});
}

function renderSearchEmpty() {
  const ideas = ['Renato Zero I migliori anni della nostra vita', 'Måneskin Zitti e buoni', 'Lucio Dalla Caruso', 'Queen Bohemian Rhapsody', 'Laura Pausini La solitudine', 'Adele Someone Like You'];
  $('#search-results').innerHTML = `<div class="empty"><div class="big">${icon('mic')}</div><h3>Cosa cantiamo stasera?</h3>
    <div>Scrivi artista e titolo. L'audio originale si ascolta subito, la versione karaoke si prepara in background.</div>
    <div class="chips">${ideas.map((i) => `<span class="chip">${esc(i)}</span>`).join('')}</div></div>`;
  $$('#search-results .chip').forEach((c) => (c.onclick = () => { $('#search-q').value = c.textContent; doSearch(); }));
}

async function doSearch() {
  const q = $('#search-q').value.trim();
  if (!q) return renderSearchEmpty();
  stopPreview();
  $('#search-results').innerHTML = `<div class="empty"><div class="bar indet" style="width:220px"><i></i></div><div>Cerco «${esc(q)}» su YouTube…</div></div>`;
  try {
    state.results = await state.api.get(`/search?q=${encodeURIComponent(q)}&limit=16`);
    renderResults();
  } catch (e) {
    $('#search-results').innerHTML = `<div class="empty"><h3>Ricerca non riuscita</h3><div>${esc(e.message)}</div>
      <div style="margin-top:10px">Se succede spesso: Impostazioni → «Aggiorna il supporto YouTube».</div></div>`;
  }
}
$('#search-form').onsubmit = (e) => { e.preventDefault(); doSearch(); };

function jobForVideo(vid) {
  return [...state.jobs].reverse().find((j) => j.request.source === 'youtube' && j.request.id === vid);
}

function resultActions(r) {
  const songId = 'yt-' + r.id;
  const ready = r.in_library || state.library.some((s) => s.id === songId);
  const job = jobForVideo(r.id);
  if (ready) {
    return `<div class="row"><button class="btn primary sm" data-act="sing">${icon('mic')}Canta</button>
      <button class="btn sm" data-act="setlist">${icon('plus')}Scaletta</button></div>`;
  }
  if (job && (job.status === 'queued' || job.status === 'running')) {
    return `<div class="job"><div class="msg"><span>${esc(job.message)}</span><span>${Math.round(job.progress)}%</span></div>
      <div class="bar ${job.status === 'queued' ? 'indet' : ''}"><i style="width:${job.progress}%"></i></div></div>`;
  }
  const err = job && job.status === 'error' ? `<div class="sub" style="color:var(--err);white-space:normal" title="${esc(job.error)}">Errore: ${esc(job.error).slice(0, 90)}</div>` : '';
  return `${err}<div class="row"><button class="btn primary sm" data-act="prepare">${icon('wand')}${job && job.status === 'error' ? 'Riprova' : 'Prepara karaoke'}</button></div>`;
}

function renderResults() {
  if (!state.results.length) {
    $('#search-results').innerHTML = '<div class="empty"><h3>Nessun risultato</h3><div>Prova con parole diverse.</div></div>';
    return;
  }
  $('#search-results').innerHTML = `<div class="grid">${state.results.map((r) => `
    <div class="card" data-vid="${esc(r.id)}">
      <div class="thumb" style="background-image:url('${esc(r.thumbnail)}')">
        <button class="play" title="Anteprima">${icon('play')}</button>
        <div class="eq hidden"><i></i><i></i><i></i></div>
        ${r.duration ? `<span class="dur">${fmtTime(r.duration)}</span>` : ''}
        <div class="pv"><i></i></div>
      </div>
      <div class="body">
        <div class="title" title="${esc(r.title)}">${esc(r.title)}</div>
        <div class="sub">${esc(r.channel || '')}</div>
        <div class="acts">${resultActions(r)}</div>
      </div>
    </div>`).join('')}</div>`;
  $$('#search-results .card').forEach((card) => {
    const r = state.results.find((x) => x.id === card.dataset.vid);
    $('.play', card).onclick = () => togglePreview(r.id);
    card.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'prepare') prepareYoutube(r);
      if (act === 'sing') { stopPreview(); openPlayer('yt-' + r.id); }
      if (act === 'setlist') addToSetlist({ id: 'yt-' + r.id, title: r.guess_title || r.title, artist: r.guess_artist || r.channel, thumb: r.thumbnail });
    });
  });
  if (previewId) setPreviewUI(previewId, preview.paused ? 'loading' : 'on');
}

function updateResultActions() {
  $$('#search-results .card').forEach((card) => {
    const r = state.results.find((x) => x.id === card.dataset.vid);
    if (!r) return;
    const html = resultActions(r);
    const acts = $('.acts', card);
    if (acts.dataset.h !== html) { acts.innerHTML = html; acts.dataset.h = html; }
  });
}

async function prepareYoutube(r) {
  try {
    const job = await state.api.post('/jobs', { source: 'youtube', id: r.id, title: r.guess_title || undefined, artist: r.guess_artist || undefined });
    state.jobs.push(job);
    addToSetlist({ id: 'yt-' + r.id, title: r.guess_title || r.title, artist: r.guess_artist || r.channel, thumb: r.thumbnail }, true);
    updateResultActions();
    pollJobs();
    toast(`«${r.guess_title || r.title}» in preparazione: lo trovi anche in scaletta`);
  } catch (e) { toast(`Non riesco ad avviare la preparazione: ${e.message}`, 'err'); }
}

$('#btn-local').onclick = async () => {
  const files = await ksb.openAudio();
  for (const f of files) {
    try {
      const job = await state.api.post('/jobs', { source: 'local', path: f });
      state.jobs.push(job);
      toast(`«${f.split(/[\\/]/).pop()}» in preparazione`);
    } catch (e) { toast(`${f}: ${e.message}`, 'err'); }
  }
  if (files.length) { pollJobs(); show('queue'); }
};

// ============================================================================ lavori (polling)
let pollTimer = null;
let lastDone = new Set();
async function pollJobs() {
  clearTimeout(pollTimer);
  try {
    state.jobs = await state.api.get('/jobs');
  } catch { /* motore occupato */ }
  const active = state.jobs.filter((j) => j.status === 'queued' || j.status === 'running');
  // notifiche di completamento
  for (const j of state.jobs) {
    if ((j.status === 'done' || j.status === 'error') && !lastDone.has(j.id)) {
      lastDone.add(j.id);
      if (j.finished_at && Date.now() / 1000 - j.finished_at < 10 && !j.cached) {
        // le canzoni consigliate preparate in blocco non mandano un avviso per ognuna
        if (j.status === 'done') { if (!j.request.wish) toast('Brano pronto! 🎤', 'ok'); await refreshLibrary(); if (wish.open) loadWish(); }
        else if (!j.request.wish) toast(`Preparazione non riuscita: ${j.error}`, 'err');
        else if (wish.open) loadWish();
      }
    }
  }
  $('#nav-count').textContent = active.length;
  $('#nav-count').classList.toggle('hidden', !active.length);
  const run = active.find((j) => j.status === 'running') || active[0];
  $('#side-job').classList.toggle('hidden', !run);
  if (run) {
    $('#side-job-t').textContent = `${run.message} · ${Math.round(run.progress)}%`;
    $('#side-job-bar').style.width = `${run.progress}%`;
  }
  updateResultActions();
  if (state.view === 'queue') renderJobs(), renderSetlist();
  pollTimer = setTimeout(pollJobs, active.length ? 700 : 3000);
}

function renderJobs() {
  const jobs = [...state.jobs].reverse().slice(0, 30);
  $('#jobs-n').textContent = jobs.filter((j) => j.status === 'queued' || j.status === 'running').length;
  if (!jobs.length) {
    $('#jobs').innerHTML = '<div class="empty" style="padding:30px">Nessun brano in preparazione.</div>';
    return;
  }
  $('#jobs').innerHTML = jobs.map((j) => {
    const meta = state.library.find((s) => s.id === j.song_id);
    const name = meta ? `${meta.title}` : (j.request.title || j.request.id || (j.request.path || '').split(/[\\/]/).pop());
    const t = j.timings && Object.keys(j.timings).length ? Object.values(j.timings).reduce((a, b) => a + b, 0) : 0;
    const sub = j.status === 'done' ? (j.cached ? 'Già in libreria' : `Pronto in ${t.toFixed(0)} s`) :
      j.status === 'error' ? `Errore: ${j.error}` : j.status === 'cancelled' ? 'Annullato' : j.message;
    return `<div class="item ${j.status === 'error' ? 'err' : ''}" data-job="${j.id}">
      <div class="art" style="background:${placeholderBg(name)}">${esc(initials(name))}</div>
      <div class="meta"><div class="t">${esc(name)}</div><div class="s" title="${esc(sub)}">${esc(sub).slice(0, 120)}</div>
        ${j.status === 'running' || j.status === 'queued' ? `<div class="bar ${j.status === 'queued' ? 'indet' : ''}"><i style="width:${j.progress}%"></i></div>` : ''}</div>
      ${j.status === 'running' || j.status === 'queued' ? `<button class="btn sm ghost icon" data-cancel title="Annulla">${icon('x')}</button>` : ''}
      ${j.status === 'done' ? `<button class="btn sm" data-sing>${icon('mic')}Canta</button>` : ''}
    </div>`;
  }).join('');
  $$('#jobs [data-cancel]').forEach((b) => (b.onclick = async () => { await state.api.del(`/jobs/${b.closest('.item').dataset.job}`); pollJobs(); }));
  $$('#jobs [data-sing]').forEach((b) => (b.onclick = () => {
    const j = state.jobs.find((x) => x.id === b.closest('.item').dataset.job);
    if (j) openPlayer(j.song_id);
  }));
}

// ============================================================================ libreria
async function refreshLibrary() {
  if (!state.api) return;
  try { [state.library, state.collections] = await Promise.all([state.api.get('/library'), state.api.get('/collections')]); } catch { return; }
  state.library = state.library.filter((s) => s.status === 'ready');
  renderLibrary();
  updateResultActions();
  pushNext();
}

function coverStyle(s) {
  if (s.files?.includes('cover.jpg')) return `background-image:url('${state.api.file(s.id, 'cover.jpg')}')`;
  return `background:${placeholderBg(s.title)}`;
}

function renderLibrary() {
  const f = ($('#lib-filter').value || '').toLowerCase();
  const sort = $('#lib-sort').value;
  renderColbar();
  let list = state.library.filter((s) => `${s.title} ${s.artist}`.toLowerCase().includes(f) && inSelectedCollection(s));
  if (sort === 'title') list.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
  if (sort === 'artist') list.sort((a, b) => (a.artist || '').localeCompare(b.artist || ''));
  $('#lib-sub').textContent = `${state.library.length} ${state.library.length === 1 ? 'brano pronto' : 'brani pronti'} da cantare, anche offline.`;
  if (!state.library.length && soloCanto()) {
    $('#lib-grid').innerHTML = `<div class="empty"><div class="big">${icon('lib')}</div><h3>Porta qui i brani dal PC</h3>
      <div style="max-width:560px;margin:0 auto;line-height:1.55">Su questo Mac i brani non si preparano (serve la potenza del PC).<br>
      <b>Sul PC</b>: Libreria → «Esporta tutto» (un file <b>.ksbc</b> con tutti i brani e le raccolte), oppure esporta una sola raccolta.<br>
      <b>Qui</b>: premi «Importa» e scegli il file (da chiavetta, AirDrop o cartella condivisa).</div>
      <div style="display:flex;gap:10px;justify-content:center;margin-top:12px"><button class="btn primary" id="lib-imp">${icon('import')}Importa brani</button></div></div>`;
    $('#lib-imp').onclick = () => $('#btn-import').click();
    return;
  }
  if (!state.library.length) {
    $('#lib-grid').innerHTML = `<div class="empty"><div class="big">${icon('lib')}</div><h3>La libreria è vuota</h3><div>Parti dalle oltre 500 canzoni consigliate, oppure cerca un brano e premi «Prepara karaoke».</div>
      <div style="display:flex;gap:10px;justify-content:center;margin-top:12px"><button class="btn primary" id="lib-wish">🎤 Canzoni consigliate</button>
      <button class="btn" id="lib-go">${icon('search')}Cerca un brano</button></div></div>`;
    $('#lib-go').onclick = () => show('search');
    $('#lib-wish').onclick = () => openWish(true);
    // primo avvio: si apre subito l'elenco delle consigliate
    try { if (!localStorage.getItem('ksb.wishShown')) { localStorage.setItem('ksb.wishShown', '1'); openWish(true); } } catch { /* */ }
    return;
  }
  $('#lib-grid').innerHTML = `<div class="grid lib-grid">${list.map((s) => {
    const [cls, lbl] = SYNC_LABEL[s.sync_mode] || ['', s.sync_mode || ''];
    return `<div class="card" data-id="${esc(s.id)}" draggable="true">
      <div class="cover" ${s.files?.includes('cover.jpg') ? `data-cover="${esc(state.api.file(s.id, 'cover.jpg'))}" style="background:${placeholderBg(s.title)}"` : `style="${coverStyle(s)}"`}>${s.files?.includes('cover.jpg') ? '' : `<span class="ph">${esc(initials(s.title))}</span>`}
        <button class="sing" data-act="sing" title="Canta">${icon('mic')}</button></div>
      <div class="body"><div class="title">${esc(s.title)}</div><div class="sub">${esc(s.artist || 'Artista sconosciuto')}</div>
        <div class="row"><span class="badge">${esc((s.language || '?').toUpperCase())}</span>${lbl ? `<span class="badge ${cls}">${esc(lbl)}</span>` : ''}
        <span class="grow"></span><button class="btn sm ghost icon" data-act="setlist" title="Aggiungi alla scaletta">${icon('plus')}</button>
        <button class="btn sm ghost icon" data-act="menu" title="Altro">${icon('dots')}</button></div></div></div>`;
  }).join('')}</div>`;
  if (!list.length) $('#lib-grid').innerHTML = '<div class="empty" style="padding:40px">Nessun brano in questa vista.</div>';
  $$('#lib-grid .card').forEach((card) => card.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/ksb-song', card.dataset.id)));
  // copertine caricate solo quando la scheda entra (quasi) in vista: con 1000 brani non si
  // scaricano e decodificano 1000 immagini tutte insieme
  coverObs?.disconnect();
  coverObs = new IntersectionObserver((ents) => ents.forEach((e) => {
    if (!e.isIntersecting) return;
    const el = e.target;
    el.style.background = '';
    el.style.backgroundImage = `url('${el.dataset.cover}')`;
    coverObs.unobserve(el);
  }), { rootMargin: '600px' });
  $$('#lib-grid .cover[data-cover]').forEach((el) => coverObs.observe(el));
  $$('#lib-grid .card').forEach((card) => card.addEventListener('click', (e) => {
    const s = state.library.find((x) => x.id === card.dataset.id);
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'sing') openPlayer(s.id);
    else if (act === 'setlist') addToSetlist({ id: s.id, title: s.title, artist: s.artist });
    else if (act === 'menu') songMenu(e, s);
    else if (!act && e.target.closest('.cover')) openPlayer(s.id);
  }));
}
let coverObs = null, libFilterT = 0;
// con tanti brani non si ridisegna a ogni lettera: si aspetta una breve pausa nella digitazione
$('#lib-filter').oninput = () => { clearTimeout(libFilterT); libFilterT = setTimeout(renderLibrary, state.library.length > 300 ? 180 : 0); };

// ---------------------------------------------------------------------------- canzoni consigliate
// L'app parte con un elenco di titoli: «Prepara» li cerca su YouTube e li elabora su questo computer.
const wish = { open: false, list: 'solo', data: null, timer: 0 };
const WISH_ST = { ready: ['ok', 'Pronta'], queued: ['', 'In coda'], running: ['run', 'In preparazione'], error: ['err', 'Non trovata'], todo: ['', ''] };
async function loadWish() {
  try { wish.data = await state.api.get('/wishlist'); } catch { return; }
  renderWish();
}
function renderWish() {
  if (!wish.data) return;
  const f = ($('#wish-filter').value || '').toLowerCase();
  const all = wish.data.songs.filter((s) => s.list === wish.list);
  const items = all.filter((s) => `${s.title} ${s.artist}`.toLowerCase().includes(f));
  const ready = all.filter((s) => s.status === 'ready').length;
  const busy = all.filter((s) => s.status === 'queued' || s.status === 'running').length;
  const todo = all.filter((s) => s.status === 'todo' || s.status === 'error').length;
  $('#wish-count').textContent = `${ready} pronte su ${all.length}${busy ? ` · ${busy} in preparazione` : ''}`;
  $('#wish-all').textContent = todo ? `Prepara tutte (${todo})` : 'Tutte pronte ✓';
  $('#wish-all').disabled = !todo;
  $('#wish-note').innerHTML = wish.list === 'duetti'
    ? 'I duetti per ora si cantano come brani normali: la divisione delle parti tra due cantanti arriverà più avanti.'
    : wish.list === 'bambini'
      ? 'Canzoni Disney (con il titolo italiano), Zecchino d\'Oro, sigle dei cartoni e filastrocche. Finiscono nella raccolta «Bambini e Disney».'
      : 'Ogni canzone viene cercata su YouTube ed elaborata su questo computer, come una ricerca fatta a mano.';
  $('#wish-list').innerHTML = items.map((s) => {
    const [cls, lbl] = WISH_ST[s.status] || ['', ''];
    const act = s.status === 'ready' ? `<button class="btn sm" data-w="sing">${icon('mic')}Canta</button>`
      : s.status === 'todo' || s.status === 'error' ? `<button class="btn sm" data-w="prep">Prepara</button>` : '';
    return `<div class="wish-row" data-k="${s.key}"><span class="flag">${s.list === 'bambini' ? '🧸' : s.lang === 'it' ? '🇮🇹' : '🌍'}</span>
      <div class="m"><b>${esc(s.title)}</b><span>${esc(s.artist)}</span></div>
      ${lbl ? `<span class="wbadge ${cls}" title="${esc(s.error || '')}">${lbl}${s.status === 'running' && s.progress ? ` ${Math.round(s.progress)}%` : ''}</span>` : ''}${act}</div>`;
  }).join('') || '<div class="empty" style="padding:24px">Nessuna canzone con questo nome.</div>';
}
function openWish(on = !wish.open) {
  wish.open = on;
  $('#wish').classList.toggle('hidden', !on);
  $('#btn-wish').classList.toggle('on', on);
  clearInterval(wish.timer);
  if (on) { loadWish(); wish.timer = setInterval(() => { if (state.view === 'library') loadWish(); }, 3000); }
}
$('#btn-wish').onclick = () => openWish();
$('#wish-close').onclick = () => openWish(false);
$('#wish-filter').oninput = renderWish;
$$('#wish-tabs button').forEach((b) => (b.onclick = () => {
  wish.list = b.dataset.l; $$('#wish-tabs button').forEach((x) => x.classList.toggle('on', x === b)); renderWish();
}));
$('#wish-list').onclick = async (e) => {
  const b = e.target.closest('[data-w]'); if (!b) return;
  const s = wish.data.songs.find((x) => x.key === b.closest('.wish-row').dataset.k);
  if (b.dataset.w === 'sing') return openPlayer(s.song_id);
  b.disabled = true;
  await state.api.post('/wishlist/prepare', { keys: [s.key] });
  pollJobs(); loadWish();
};
$('#wish-all').onclick = async () => {
  const todo = wish.data.songs.filter((s) => s.list === wish.list && (s.status === 'todo' || s.status === 'error')).length;
  if (todo > 10 && !confirm(`Preparo ${todo} canzoni, una dopo l'altra.\n\nCi vuole tempo (circa 1–3 minuti a canzone, dipende dal computer) e circa 15 MB di spazio per canzone. Puoi continuare a usare l'app e cantare quelle già pronte.\n\nProcedo?`)) return;
  const r = await state.api.post('/wishlist/prepare', { list: wish.list });
  toast(`${r.queued} canzoni messe in coda`, 'ok');
  pollJobs(); loadWish();
};
$('#lib-sort').onchange = renderLibrary;

function songMenu(ev, s) {
  closeMenu();
  const m = document.createElement('div');
  m.className = 'menu';
  m.innerHTML = `<button data-a="sing">${icon('mic')}Canta</button><button data-a="setlist">${icon('plus')}Aggiungi alla scaletta</button>
    <button data-a="cols">${icon('stack')}Collezioni…</button>
    <button data-a="redo">${icon('refresh')}Rielabora</button><button data-a="export">${icon('export')}Esporta .ksb…</button>
    <button data-a="del" class="danger">${icon('trash')}Elimina</button>`;
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.min(ev.clientX, innerWidth - r.width - 10)}px`;
  m.style.top = `${Math.min(ev.clientY, innerHeight - r.height - 10)}px`;
  m.onclick = async (e) => {
    const a = e.target.closest('button')?.dataset.a;
    closeMenu();
    if (a === 'sing') openPlayer(s.id);
    if (a === 'setlist') addToSetlist({ id: s.id, title: s.title, artist: s.artist });
    if (a === 'cols') songCollectionsDialog(s);
    if (a === 'redo') {
      const src = s.source || {};
      const req = src.type === 'youtube' ? { source: 'youtube', id: src.id } : { source: 'local', path: src.file };
      try { await state.api.post('/jobs', { ...req, title: s.title, artist: s.artist, force: true }); pollJobs(); toast('Rielaborazione avviata'); } catch (err) { toast(err.message, 'err'); }
    }
    if (a === 'export') {
      const dir = await ksb.chooseFolder('Dove salvo il pacchetto?');
      if (dir) try { const r2 = await state.api.post(`/library/${s.id}/export`, { path: dir }); toast(`Salvato: ${r2.path}`, 'ok'); } catch (err) { toast(err.message, 'err'); }
    }
    if (a === 'del' && confirm(`Eliminare «${s.title}» dalla libreria?`)) {
      await state.api.del(`/library/${s.id}`);
      state.setlist = state.setlist.filter((x) => x.id !== s.id); saveSetlist();
      refreshLibrary();
    }
  };
  setTimeout(() => document.addEventListener('click', closeMenu, { once: true }), 0);
}
function closeMenu() { $$('.menu').forEach((m) => m.remove()); }

$('#btn-export-all').onclick = async () => {
  if (!state.library.length) return toast('La libreria è vuota', 'err');
  const dir = await ksb.chooseFolder('Dove salvo la libreria? (es. una chiavetta)');
  if (!dir) return;
  toast('Esporto la libreria… può volerci qualche minuto', 'ok');
  try { const r = await state.api.post('/library/export_all', { path: dir }); toast(`Salvata: ${r.path}`, 'ok'); } catch (e) { toast(e.message, 'err'); }
};
$('#btn-import').onclick = async () => {
  const files = await ksb.openPackage();
  if (!files.length) return;
  toast(files.some((f) => /\.ksbc$/i.test(f)) ? 'Importo la raccolta… con tanti brani può volerci qualche minuto' : 'Importo…', 'ok');
  let n = 0;
  for (const f of files) {
    try { const r = await state.api.post('/library/import', { path: f }); n += r.ids.length; if (r.collection) toast(`Collezione «${r.collection.name}» importata`, 'ok'); } catch (e) { toast(`${f}: ${e.message}`, 'err'); }
  }
  if (n) { toast(`${n} ${n === 1 ? 'brano importato' : 'brani importati'}`, 'ok'); refreshLibrary(); }
};

// ============================================================================ collezioni
const AUTO = [
  { id: 'all', label: 'Tutti', test: () => true },
  { id: 'auto:recent', label: 'Ultimi 7 giorni', test: (s) => Date.now() / 1000 - (s.created_at || 0) < 7 * 86400 },
  { id: 'auto:it', label: 'Italiano', test: (s) => s.language === 'it' },
  { id: 'auto:en', label: 'Inglese', test: (s) => s.language === 'en' },
];
function inSelectedCollection(s) {
  const a = AUTO.find((x) => x.id === state.colSel);
  if (a) return a.test(s);
  const c = state.collections.find((x) => x.id === state.colSel);
  return c ? c.songs.includes(s.id) : true;
}
function selectCollection(id) { state.colSel = id; localStorage.setItem('ksb.colsel', id); renderLibrary(); }

function renderColbar() {
  if (state.colSel !== 'all' && !AUTO.some((a) => a.id === state.colSel) && !state.collections.some((c) => c.id === state.colSel)) state.colSel = 'all';
  const auto = AUTO.map((a) => {
    const n = state.library.filter(a.test).length;
    if (a.id !== 'all' && !n) return '';
    return `<span class="colchip ${state.colSel === a.id ? 'on' : ''}" data-col="${a.id}">${esc(a.label)}<span class="n">${n}</span></span>`;
  }).join('');
  const own = state.collections.map((c) => `<span class="colchip ${state.colSel === c.id ? 'on' : ''}" data-col="${c.id}" data-drop="1">
    <span class="sw" style="background:${esc(c.color || '#a64dff')}"></span>${esc(c.name)}<span class="n">${c.songs.length}</span></span>`).join('');
  $('#colbar').innerHTML = `${auto}<span class="colsep"></span>${own}<span class="colchip add" id="col-new">${icon('plus')}Nuova collezione</span>`;
  $$('#colbar [data-col]').forEach((el) => {
    el.onclick = () => selectCollection(el.dataset.col);
    if (el.dataset.drop) {
      el.ondragover = (e) => { e.preventDefault(); el.classList.add('drop-hint'); };
      el.ondragleave = () => el.classList.remove('drop-hint');
      el.ondrop = async (e) => {
        e.preventDefault(); el.classList.remove('drop-hint');
        const sid = e.dataTransfer.getData('text/ksb-song');
        if (!sid) return;
        await state.api.patch(`/collections/${el.dataset.col}`, { add: [sid] });
        toast('Aggiunto alla collezione', 'ok'); refreshLibrary();
      };
    }
  });
  $('#col-new').onclick = () => newCollection();
  // azioni della collezione selezionata
  const c = state.collections.find((x) => x.id === state.colSel);
  const acts = $('#col-actions');
  acts.classList.toggle('hidden', !c && state.colSel === 'all');
  acts.innerHTML = `<button class="btn sm" data-ca="setlist">${icon('list')}Metti in scaletta</button>` + (c ? `
    <button class="btn sm" data-ca="export">${icon('export')}Esporta…</button>
    <button class="btn sm" data-ca="edit">${icon('edit')}Modifica</button>
    <button class="btn sm danger" data-ca="del">${icon('trash')}</button>` : '');
  $$('#col-actions [data-ca]').forEach((b) => (b.onclick = () => collectionAction(b.dataset.ca, c)));
}

async function newCollection(songs = []) {
  const body = await modal('Nuova collezione', `<input type="text" class="input" id="mc-name" placeholder="Es. Natale, Anni '80, Festa…">${swatchesHtml(COLORS[state.collections.length % COLORS.length])}`, 'Crea');
  if (!body) return null;
  const name = $('#mc-name', body).value.trim();
  if (!name) return null;
  const color = $('.swatches i.on', body)?.dataset.c;
  const c = await state.api.post('/collections', { name, color, songs });
  await refreshLibrary();
  selectCollection(c.id);
  return c;
}

async function collectionAction(a, c) {
  if (a === 'setlist') {
    const songs = state.library.filter(inSelectedCollection);
    songs.forEach((s) => addToSetlist({ id: s.id, title: s.title, artist: s.artist }, true));
    toast(`${songs.length} brani messi in scaletta`, 'ok');
  }
  if (a === 'export' && c) {
    const dir = await ksb.chooseFolder(`Dove salvo «${c.name}»?`);
    if (dir) try { const r = await state.api.post(`/collections/${c.id}/export`, { path: dir }); toast(`Salvata: ${r.path}`, 'ok'); } catch (e) { toast(e.message, 'err'); }
  }
  if (a === 'edit' && c) {
    const body = await modal('Modifica collezione', `<input type="text" class="input" id="mc-name" value="${esc(c.name)}">${swatchesHtml(c.color)}`, 'Salva');
    if (!body) return;
    const getC = $('.swatches i.on', body)?.dataset.c;
    await state.api.patch(`/collections/${c.id}`, { name: $('#mc-name', body).value, color: getC || c.color });
    refreshLibrary();
  }
  if (a === 'del' && c && confirm(`Eliminare la collezione «${c.name}»? I brani restano in libreria.`)) {
    await state.api.del(`/collections/${c.id}`);
    selectCollection('all'); refreshLibrary();
  }
}

async function songCollectionsDialog(s) {
  const html = `<div class="checklist">${state.collections.map((c) => `<label><input type="checkbox" value="${c.id}" ${c.songs.includes(s.id) ? 'checked' : ''}>
      <span class="sw" style="width:10px;height:10px;border-radius:50%;background:${esc(c.color || '#a64dff')}"></span>${esc(c.name)}</label>`).join('') ||
    '<div style="color:var(--muted);padding:8px">Nessuna collezione: creane una qui sotto.</div>'}</div>
    <input type="text" class="input" id="mc-new" placeholder="+ Nuova collezione (facoltativo)">`;
  const body = await modal(`Collezioni di «${s.title}»`, html, 'Salva');
  if (!body) return;
  for (const c of state.collections) {
    const on = $(`input[value="${c.id}"]`, body).checked;
    if (on !== c.songs.includes(s.id)) await state.api.patch(`/collections/${c.id}`, on ? { add: [s.id] } : { remove: [s.id] });
  }
  const nn = $('#mc-new', body).value.trim();
  if (nn) await state.api.post('/collections', { name: nn, color: COLORS[state.collections.length % COLORS.length], songs: [s.id] });
  refreshLibrary();
}

// ============================================================================ scaletta
function addToSetlist(item, silent = false) {
  if (state.setlist.some((x) => x.id === item.id)) { if (!silent) toast('È già in scaletta'); return; }
  state.setlist.push(item);
  saveSetlist();
  renderSetlist();
  if (!silent) toast(`«${item.title}» aggiunto alla scaletta`, 'ok');
}

function renderSetlist() {
  $('#setlist-n').textContent = state.setlist.length;
  if (!state.setlist.length) {
    $('#setlist').innerHTML = '<div class="empty" style="padding:30px">Scaletta vuota. Aggiungi brani da Cerca o dalla Libreria.</div>';
    return;
  }
  $('#setlist').innerHTML = state.setlist.map((it, i) => {
    const ready = state.library.find((s) => s.id === it.id);
    const job = [...state.jobs].reverse().find((j) => j.song_id === it.id);
    let sub = ready ? `${ready.artist || ''}` : job?.status === 'error' ? 'Errore nella preparazione' : job ? `${job.message} · ${Math.round(job.progress)}%` : 'Non ancora preparato';
    const art = ready?.files?.includes('cover.jpg') ? `background-image:url('${state.api.file(it.id, 'cover.jpg')}')` : it.thumb ? `background-image:url('${esc(it.thumb)}')` : `background:${placeholderBg(it.title)}`;
    return `<div class="item" draggable="true" data-i="${i}"><span class="num">${i + 1}</span>
      <div class="art" style="${art}"></div>
      <div class="meta"><div class="t">${esc(ready?.title || it.title)}</div><div class="s">${esc(sub)}</div>
        ${!ready && job && (job.status === 'running' || job.status === 'queued') ? `<div class="bar"><i style="width:${job.progress}%"></i></div>` : ''}</div>
      ${ready ? `<button class="btn sm" data-play>${icon('mic')}Canta</button>` : ''}
      <button class="btn sm ghost icon" data-rm title="Togli">${icon('x')}</button></div>`;
  }).join('');
  $$('#setlist .item').forEach((el) => {
    const i = +el.dataset.i;
    $('[data-rm]', el).onclick = () => { state.setlist.splice(i, 1); saveSetlist(); renderSetlist(); };
    const p = $('[data-play]', el);
    if (p) p.onclick = () => openPlayer(state.setlist[i].id, i);
    el.ondragstart = (e) => e.dataTransfer.setData('text/plain', String(i));
    el.ondragover = (e) => { e.preventDefault(); el.classList.add('drag-over'); };
    el.ondragleave = () => el.classList.remove('drag-over');
    el.ondrop = (e) => {
      e.preventDefault();
      const from = +e.dataTransfer.getData('text/plain');
      const [mv] = state.setlist.splice(from, 1);
      state.setlist.splice(i, 0, mv);
      saveSetlist(); renderSetlist();
    };
  });
}

$('#btn-setlist-play').onclick = () => {
  const i = state.setlist.findIndex((it) => state.library.some((s) => s.id === it.id));
  if (i < 0) return toast('Nessun brano della scaletta è ancora pronto');
  openPlayer(state.setlist[i].id, i);
};

function nextReady() { return state.setlist.findIndex((it) => state.library.some((s) => s.id === it.id)); }
function nextReadyAfter() { return nextReady(); }
function playNextInSetlist() {
  const i = nextReady();
  if (i < 0) { toast('La scaletta è finita (o i brani sono ancora in preparazione)'); return null; }
  openPlayer(state.setlist[i].id, i);
  return true;
}

async function openPlayer(songId, setlistIndex) {
  stopPreview();
  if (setlistIndex === undefined) setlistIndex = state.setlist.findIndex((x) => x.id === songId);
  if (setlistIndex >= 0) { state.setlist.splice(setlistIndex, 1); saveSetlist(); renderSetlist(); }   // ora e' "in onda"
  const n = nextReady();
  const nx = n >= 0 ? state.setlist[n] : null;
  const next = nx ? { title: (state.library.find((s) => s.id === nx.id) || nx).title, artist: (state.library.find((s) => s.id === nx.id) || nx).artist, id: nx.id } : null;
  if (festa?.state && festa.state.mode !== 'karaoke') await festa.send({ t: 'mode', mode: 'karaoke' });
  if (tv.active) { ksb.tvSend({ type: 'open', songId, next }); toast('In onda sulla TV 📺', 'ok'); return; }
  try {
    await player.open(songId, { next });
  } catch (e) {
    toast(`Non riesco ad aprire il brano: ${e.message}`, 'err');
  }
}

// ============================================================================ festa: comandi dalla regia e stato
let lastNow = '';
const micCtl = new MicControl(() => state.api);
const songOpenNow = () => (tv.active ? !!(tvNow && tvNow.song_id) : !!(player && player.songId));
const autoAudio = new AutoAudio({ getApi: () => state.api, micCtl, isPlaying: songOpenNow, toast: (m, k) => toast(m, k) });
let tvNow = null;
function reportNow(now) {
  if (!festa) return;
  if (!now && !(player && player.songId)) micCtl.poll();
  const n = now || (player && player.songId ? player.nowInfo() : micCtl.info());
  const key = JSON.stringify(n);
  if (key === lastNow) return;
  lastNow = key;
  festa.send({ t: 'now', ...n });
}
setInterval(() => { if (!tv.active) reportNow(); }, 1000);

function handleCmd(m) {
  // suoni: in qualsiasi modalita', sempre da questa finestra
  if (m.action === 'sound') {
    if (m.value === 'stop') stopSounds();
    else playSound(m.value, state.api.media(`/party/media/${m.value}/file`));
    return;
  }
  // parametri dell'effetto (dal telefono): si salvano qui, poi li applica chi ha il microfono
  if (m.action === 'fxparam' && m.value && m.value.k) {
    const fx = micCtl.fx();
    fxParamSave(fx.preset, String(m.value.k), m.value.v);
  }
  // prova microfono dal telefono: 4 secondi di voce, poi il volume giusto
  if (m.action === 'miccal') {
    toast('Prova microfono: parla o canta per 4 secondi…');
    const setVol = (v) => (songOpenNow() ? Promise.resolve(tv.active ? ksb.tvSend({ type: 'cmd', action: 'micvol', value: v }) : player.command('micvol', v)) : micCtl.set({ volume: v }));
    autoAudio.calibrate(setVol).then((v) => { toast(`Volume voce regolato: ${Math.round(v * 100)}%`, 'ok'); lastNow = ''; reportNow(); }).catch((e) => toast(e.message, 'err'));
    return;
  }
  // microfono senza brano aperto (giochi, sfondo, video): lo comanda la regia direttamente
  const songOpen = tv.active ? !!(tvNow && tvNow.song_id) : !!player.songId;
  if (m.action === 'fxparam' && !songOpen) {
    if (micCtl.usable) micCtl.set({}).then(() => { lastNow = ''; reportNow(); }).catch((e) => toast(e.message, 'err'));
    else { lastNow = ''; reportNow(); }
    return;
  }
  if (['mic', 'fx', 'micvol'].includes(m.action) && !songOpen) {
    const ch = m.action === 'mic' ? { on: !!m.value } : m.action === 'fx' ? { preset: String(m.value) } : { volume: Number(m.value) };
    micCtl.set(ch).then(() => { micCtl.lastPoll = 0; reportNow(); }).catch((e) => toast(e.message, 'err'));
    return;
  }
  // "prossima" la gestisce sempre questa finestra (che ha la scaletta), con o senza TV: prima, con la
  // TV accesa, il comando finiva alla TV che lo ignorava e la scaletta non partiva dalla regia
  if (m.action === 'next') { loadSetlist().then(() => playNextInSetlist()); return; }
  if (tv.active) { ksb.tvSend({ type: 'cmd', action: m.action, value: m.value }); return; }
  player.command(m.action, m.value);
}

let lastSetlistSig = '';
function nextInfo() {
  const n = nextReady();
  if (n < 0) return null;
  const nx = state.setlist[n], s = state.library.find((x) => x.id === nx.id) || nx;
  return { title: s.title, artist: s.artist, id: nx.id };
}
let lastNextSig = '';
function pushNext() {
  const nx = nextInfo();
  const sig = JSON.stringify(nx);
  if (sig === lastNextSig) return;
  lastNextSig = sig;
  if (tv.active) ksb.tvSend({ type: 'next_info', next: nx }); else player?.setNext(nx);
}
function onPartyState(st) {
  const sig = JSON.stringify(st.setlist.map((x) => x.title + x.by));
  if (sig !== lastSetlistSig) {
    lastSetlistSig = sig;
    // il "prossimo" del brano in onda segue la scaletta: cosi' a fine canzone si va avanti da soli
    loadSetlist().then(async () => {
      if (state.setlist.some((it) => !state.library.some((s) => s.id === it.id))) await refreshLibrary();
      pushNext();
    });
  }
}

// ============================================================================ schermo TV separato
async function initTv() {
  const cfg = JSON.parse(localStorage.getItem('ksb.tv') || '{"mode":"off"}');
  const apply = async () => {
    const c = JSON.parse(localStorage.getItem('ksb.tv') || '{"mode":"off"}');
    tv.active = !!(await ksb.tvConfigure(c));
    if (tv.active) { player.close(false); }
  };
  if (cfg.mode === 'on') await apply();
  ksb.onTvClosed(() => { tv.active = false; toast('Finestra TV chiusa: si torna alla finestra unica'); });
  ksb.onDisplaysChanged(async () => { if (JSON.parse(localStorage.getItem('ksb.tv') || '{}').mode === 'on' && !tv.active) await apply(); renderTvSettings(); });
  ksb.onConsoleMsg((m) => {
    if (m.type === 'next') playNextInSetlist();
    if (m.type === 'now') { tvNow = m.now; reportNow(m.now && m.now.song_id ? m.now : null); }
    if (m.type === 'ready' && festa?.state) ksb.tvSend({ type: 'party', state: festa.state, qr: festa.qrSrc(), jcqr: festa.jcQr(), jcwifi: festa.jcWifi() });
    if (m.type === 'closed') refreshLibrary();
    if (m.type === 'need_strokes') festa?.syncStrokes();
  });
  $('#tv-mode').onchange = async (e) => { const c = JSON.parse(localStorage.getItem('ksb.tv') || '{}'); c.mode = e.target.value; localStorage.setItem('ksb.tv', JSON.stringify(c)); await apply(); renderTvSettings(); if (e.target.value === 'on' && !tv.active) toast('Non trovo un secondo schermo: collega la TV e riprova', 'err'); };
  $('#tv-display').onchange = async (e) => { const c = JSON.parse(localStorage.getItem('ksb.tv') || '{}'); c.displayId = Number(e.target.value); localStorage.setItem('ksb.tv', JSON.stringify(c)); if (c.mode === 'on') await apply(); };
}
async function renderTvSettings() {
  const c = JSON.parse(localStorage.getItem('ksb.tv') || '{"mode":"off"}');
  const ds = await ksb.tvDisplays();
  $('#tv-mode').value = c.mode || 'off';
  $('#set-lowfx').value = localStorage.getItem('ksb.lowfx') || 'auto';
  $('#set-lowfx').onchange = (e) => { localStorage.setItem('ksb.lowfx', e.target.value); toast('Riavvia il programma per applicare la grafica leggera anche alla TV', 'ok'); applyLowFx(lowFxWanted(state.hw || {})); };
  const ext = ds.filter((d) => !d.primary);
  $('#tv-display').innerHTML = ext.map((d) => `<option value="${d.id}" ${d.id === c.displayId ? 'selected' : ''}>${esc(d.label)} (${d.w}×${d.h})</option>`).join('') || '<option>Nessun secondo schermo collegato</option>';
  $('#tv-desc').textContent = ext.length ? `${ds.length} schermi collegati.${tv.active ? ' La TV è attiva.' : ''}` : 'Collega la TV in HDMI: comparirà qui da sola.';
}

// ---------------------------------------------------------------------------- avvio della finestra TV
async function bootTv() {
  document.body.classList.add('tv');
  $('#boot').classList.add('hidden');
  const idle = document.createElement('div');
  idle.id = 'tv-idle';
  idle.innerHTML = '<div class="logo" style="justify-content:center"><div class="mark"><svg class="i"><use href="#i-mic"/></svg></div><div class="word" style="font-size:40px">Party<span>!</span></div></div><img id="tv-qr" alt=""><p>Inquadra il QR per chiedere canzoni e giocare</p>';
  document.body.append(idle);
  player = new Player(state.api, {
    onNext: () => ksb.consoleSend({ type: 'next' }),
    onClose: () => ksb.consoleSend({ type: 'closed' }),
    onStatus: () => ksb.consoleSend({ type: 'now', now: player.songId ? player.nowInfo() : {} }),
  });
  player.tvMode = true;
  const stage = new Stage($('#stage-body'), state.api);
  const joinCard = new JoinCard();
  const tutorial = new TutorialCard();
  stage.onNeedStrokes = () => ksb.consoleSend({ type: 'need_strokes' });
  setInterval(() => ksb.consoleSend({ type: 'now', now: player.songId ? player.nowInfo() : {} }), 1000);
  ksb.onTvMsg(async (m) => {
    if (m.type === 'open') { try { await player.open(m.songId, { next: m.next }); } catch (e) { console.error(e); } }
    if (m.type === 'cmd') player.command(m.action, m.value);
    if (m.type === 'next_info') player.setNext(m.next);
    if (m.type === 'qr') { $('#qo-img').src = m.src; const w = $('#qo-wifi'); w.classList.toggle('hidden', !m.wifi); if (m.wifi) { $('#qo-wimg').src = m.wifi.src; $('#qo-ssid').textContent = m.wifi.ssid; } $('#qr-overlay').classList.toggle('hidden', !m.on); }
    if (m.type === 'draw') stage.drawOp(m.m);
    if (m.type === 'strokes') stage.setStrokes(m.r.r, m.r.ops);
    if (m.type === 'clipat') stage.clipAt?.(m.seq, performance.now() + m.delay);
    if (m.type === 'party') {
      if (m.qr) $('#tv-qr').src = m.qr;
      joinCard.render(m.state, m.jcqr || m.qr, m.jcwifi);
      tutorial.render(m.state);
      const gaming = m.state.mode !== 'karaoke';
      $('#stage').classList.toggle('hidden', !gaming);
      if (gaming) { if (player.playing) player.pause(); stage.render(m.state, { qr: m.qr, look: m.look }); } else stage.sleep();
    }
  });
  ksb.consoleSend({ type: 'ready' });
}

// ============================================================================ impostazioni
async function renderSettings() {
  await loadHardware();
  const hw = state.hw || {};
  const info = state.info || {};
  const ai = await ksb.appInfo();
  $('#port-panel')?.classList.toggle('hidden', ai.platform !== 'win32');   // la vecchia versione portatile: solo da Windows
  renderStick(ai);
  $('#set-hw').innerHTML = `
    <dt>Scheda video</dt><dd>${esc(hw.gpu_name || 'nessuna NVIDIA')}${hw.vram_gb ? ` (${hw.vram_gb} GB)` : ''}</dd>
    <dt>Accelerazione</dt><dd>${hw.cuda ? 'CUDA' : hw.mps ? 'Apple Metal' : hw.directml ? 'DirectML' : 'CPU'}</dd>
    <dt>Processore</dt><dd>${esc(hw.cpu || '')} · ${hw.cpu_cores || '?'} core · ${hw.ram_gb || '?'} GB RAM</dd>
    <dt>Profilo in uso</dt><dd>${esc(hw.profile || '')}</dd>`;
  $('#set-lib').innerHTML = `<dt>Cartella</dt><dd style="user-select:text">${esc(info.library_dir || '')}</dd><dt>Brani</dt><dd>${info.song_count ?? '?'}</dd>`;
  $('#set-profile').value = state.settings?.profile || 'auto';
  $('#set-video').value = String(state.settings?.download_video ?? true);
  renderAudioSettings();
  renderTvSettings();
  $('#port-desc').textContent = 'Completa: usa la scheda NVIDIA dove c\'è, funziona anche senza. Leggera: più piccola, solo CPU (preparare brani nuovi è lento, cantare quelli pronti no).';
  $('#set-about').textContent = `Party! ${ai.version}${ai.portable ? ' (portatile)' : ''} · motore ${info.version || '?'} · componenti in ${ai.runtimeDir}`;
}

$('#set-profile').onchange = async (e) => {
  await state.api.patch('/settings', { profile: e.target.value });
  toast('Profilo salvato: riavvio il motore…');
  const r = await ksb.restartEngine();
  if (r.ok) { state.api = new Api(r.engine.url, r.engine.token); player.api = state.api; festa?.start(); renderSettings(); toast('Fatto', 'ok'); }
  else toast(r.error, 'err');
};
$('#set-video').onchange = async (e) => { await state.api.patch('/settings', { download_video: e.target.value === 'true' }); toast('Salvato', 'ok'); };
$('#set-lib-open').onclick = () => state.info && ksb.openPath(state.info.library_dir);
$('#set-lib-change').onclick = async () => {
  const dir = await ksb.chooseFolder('Nuova cartella della libreria');
  if (!dir) return;
  await state.api.patch('/settings', { library_dir: dir });
  const r = await ksb.restartEngine();
  if (r.ok) { state.api = new Api(r.engine.url, r.engine.token); player.api = state.api; festa?.start(); await refreshLibrary(); renderSettings(); toast('Libreria spostata. I brani già presenti nella vecchia cartella puoi copiarli a mano.', 'ok'); }
};
$('#set-ytdlp').onclick = async (e) => {
  e.target.disabled = true; e.target.textContent = 'Aggiorno…';
  const r = await ksb.updateYtdlp();
  e.target.disabled = false; e.target.textContent = 'Aggiorna ora';
  if (r.ok) { state.api = new Api(r.engine.url, r.engine.token); player.api = state.api; festa?.start(); toast(r.updated ? 'Supporto YouTube aggiornato' : 'Aggiornamento non riuscito, vedi registro', r.updated ? 'ok' : 'err'); }
  else toast(r.error, 'err');
};
$('#set-logs').onclick = () => ksb.openLogs();
$('#set-showlog').onclick = async () => {
  const el = $('#set-log');
  el.classList.toggle('hidden');
  if (!el.classList.contains('hidden')) { el.textContent = (await ksb.engineLog()).join('\n'); el.scrollTop = el.scrollHeight; }
};
$('#set-reinstall').onclick = async () => {
  if (!confirm('Reinstallare tutti i componenti? Ci vorranno alcuni minuti. La libreria non viene toccata.')) return;
  $('#shell').classList.add('hidden');
  await runSetupUI({ status: 'install' }, true);
  location.reload();
};

// ---------------------------------------------------------------------------- audio
import('./devices.js').then((m) => { DEV = m; });
let DEV = null;
const aud = { devs: null, inF: [], outF: [] };

// uscita per trombetta, applausi, giochi, musica di sottofondo e video (non passano dal motore audio)
async function renderFxOut(selMusic) {
  const OD = await import('./outdev.js');
  const cur = OD.fxChoice();
  const outs = await OD.browserOutputs();
  const el = $('#aud-fx');
  el.innerHTML = `<option value="voce">la stessa uscita della voce</option>${selMusic ? '<option value="musica">la stessa uscita della musica</option>' : ''}<option value="sistema">l'uscita predefinita del sistema</option>`
    + outs.map((d) => `<option value="${esc(d.deviceId)}">${esc(d.label || 'Uscita')}</option>`).join('');
  el.value = [...el.options].some((o) => o.value === cur) ? cur : 'voce';
  el.onchange = () => { OD.setFxChoice(el.value); OD.fxSinkId().then((id) => toast(id || el.value === 'sistema' ? 'Suoni e giochi: uscita cambiata' : 'Non trovo quell\'uscita: uso quella del sistema', id || el.value === 'sistema' ? 'ok' : 'err')); };
}

async function renderAudioSettings(refresh = false) {
  const cfg = audioCfg();
  $('#aud-mode').value = cfg.mode;
  $('#aud-buf').value = String(cfg.blocksize);
  $('#aud-ch').value = cfg.input_channel_manual ? String(cfg.input_channel) : '0';
  $('#aud-excl').checked = !!cfg.exclusive;
  $$('.aud-native').forEach((el) => el.classList.toggle('hidden', cfg.mode !== 'native'));
  if (cfg.mode !== 'native') {
    const outs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
    $('#aud-out').innerHTML = outs.map((d) => `<option value="${esc(d.deviceId)}" ${d.deviceId === cfg.browserSink ? 'selected' : ''}>${esc(d.label || 'Uscita predefinita')}</option>`).join('') || '<option value="">Uscita predefinita di Windows</option>';
    $('#aud-adv').open = true;
    return;
  }
  if (!DEV) DEV = await import('./devices.js');
  $('#dev-in').innerHTML = $('#dev-out').innerHTML = '<div style="color:var(--muted)">Cerco i dispositivi collegati…</div>';
  try {
    const { devs, body } = await nativeConfig(state.api, cfg, refresh);
    aud.devs = devs;
    aud.inF = DEV.families(devs.inputs); aud.outF = DEV.families(devs.outputs);
    const selIn = DEV.famOf(aud.inF, cfg.input), selOut = DEV.famOf(aud.outF, cfg.output) || aud.outF.find((f) => Object.values(f.alts).some((d) => d.id === devs.default_output));
    // dalla 0.5.7: niente WDM-KS se non scelto a mano (sulle Realtek il microfono si "stacca" dopo un po')
    if (!cfg.exclusive_manual) {
      let moved = false;
      for (const [k, fam] of [['input', selIn], ['output', selOut]]) {
        if (fam && cfg[k] && cfg[k].api === 'Windows WDM-KS' && fam.alts['Windows WASAPI']) {
          const d = fam.alts['Windows WASAPI']; cfg[k] = { name: d.name, api: d.api }; moved = true;
        }
      }
      if (moved) { saveAudioCfg(cfg); applyAudio(); }
    }
    const card = (f, on, side) => `<div class="dev ${on ? 'on' : ''}" data-side="${side}" data-key="${esc(f.key)}"><span class="ic">${f.icon}</span>
      <div class="m"><div class="n" title="${esc(f.key)}">${esc(f.name)}</div><div class="s">${esc(f.label)}${f.alts.ASIO ? ' · ASIO ✓' : ''}${f.type === 'bt' ? ' · ritardo alto' : ''}</div></div>${side === 'in' ? '<div class="lv"><i></i></div>' : ''}</div>`;
    $('#dev-in').innerHTML = '<div class="dev ' + (!cfg.input ? 'on' : '') + '" data-side="in" data-key=""><span class="ic">🚫</span><div class="m"><div class="n">Nessun microfono</div><div class="s">solo musica</div></div></div>' + aud.inF.map((f) => card(f, f === selIn, 'in')).join('');
    $('#dev-out').innerHTML = aud.outF.map((f) => card(f, f === selOut, 'out')).join('') || '<div style="color:var(--muted)">Nessuna uscita trovata</div>';
    $$('.dev-list .dev').forEach((el) => (el.onclick = () => pickDevice(el.dataset.side, el.dataset.key)));
    // uscita separata per la musica (es. soundbar)
    const selMusic = cfg.music_output ? DEV.famOf(aud.outF, cfg.music_output) : null;
    $('#aud-music').innerHTML = '<option value="">la stessa uscita della voce</option>' + aud.outF.filter((f) => f !== selOut).map((f) => `<option value="${esc(f.key)}" ${f === selMusic ? 'selected' : ''}>${f.icon} ${esc(f.name)}</option>`).join('');
    $('#aud-meas-music').classList.toggle('hidden', !selMusic || !cfg.input);
    renderFxOut(selMusic);
    musicLatText();
    // avanzate: tutti i driver
    const opt = (list, sel, def) => [...new Set(list.map((d) => d.api))].map((api) => `<optgroup label="${esc(api.replace('Windows ', ''))}">${list.filter((d) => d.api === api).map((d) => `<option value="${d.id}" ${d.id === (sel ?? def) ? 'selected' : ''}>${esc(devLabel(d))}</option>`).join('')}</optgroup>`).join('');
    $('#aud-out').innerHTML = opt(devs.outputs, body.output, devs.default_output);
    $('#aud-in').innerHTML = '<option value="">Nessuno (solo musica)</option>' + opt(devs.inputs, body.input, null);
    state.audioDevs = devs;
    const warn = $('#aud-warn');
    warn.classList.toggle('hidden', !devs.focusrite_no_asio);
    if (devs.focusrite_no_asio) {
      warn.innerHTML = `<b>La Scarlett è collegata ma manca il driver ASIO di Focusrite.</b> Senza driver il ritardo resta alto. Le Scarlett Solo di 1ª e 2ª generazione su Windows hanno bisogno del driver Focusrite:
        <a id="aud-drv">scaricalo dal sito Focusrite</a>, installalo, riavvia il PC e premi «↻ Rileva».`;
      $('#aud-drv').onclick = () => ksb.openExternal('https://downloads.focusrite.com/focusrite/scarlett-2nd-gen/scarlett-solo-2nd-gen');
    }
    const st = await state.api.get('/audio/state');
    if (st.running) showAudioStatus(st);
    audioHints();
    meterLoop();
  } catch (e) {
    $('#dev-in').innerHTML = $('#dev-out').innerHTML = '';
    $('#aud-status').textContent = `Audio a bassa latenza non disponibile: ${e.message}`;
  }
}

// livello del microfono dal vivo sulla scheda selezionata
let meterT = 0;
function meterLoop() {
  clearInterval(meterT);
  meterT = setInterval(async () => {
    if ($('#view-settings').classList.contains('hidden')) return clearInterval(meterT);
    try {
      const st = await state.api.get('/audio/state');
      const el = $('#dev-in .dev.on .lv i');
      if (el) el.style.width = `${Math.round((st.mic_level || 0) * 100)}%`;
      // silenzio perfetto per 4 secondi di fila sul microfono scelto: e' Windows che lo blocca
      aud.sil = st.mic_digital_silence && !st.mic_heard ? (aud.sil || 0) + 1 : 0;
      if (aud.sil === 34 && audioCfg().input) micProblem(`<b>Dal microfono arriva silenzio perfetto:</b> di solito è Windows che lo blocca per le app desktop. Per sistemarlo ${PRIVACY_HINT}`);
    } catch { /* */ }
  }, 120);
}

function musicLatText() {
  const cfg = audioCfg(); const el = $('#aud-music-lat');
  if (!el) return;
  el.innerHTML = cfg.music_latency_ms ? `Ritardo musica misurato: <b>${Math.round(cfg.music_latency_ms)} ms</b> · il testo è spostato di conseguenza` : (cfg.music_output ? 'Misura il ritardo per allineare il testo alla musica' : '');
}

$('#aud-music').onchange = async (e) => {
  const cfg = audioCfg();
  const f = aud.outF.find((x) => x.key === e.target.value);
  cfg.music_output = f ? { name: DEV.bestAlt(f).name, api: DEV.bestAlt(f).api } : null;
  cfg.music_latency_ms = null;
  saveAudioCfg(cfg);
  await applyAudio();
  await renderAudioSettings();
  if (f && cfg.input) toast('Ora premi «Misura ritardo musica» con il microfono vicino alla soundbar: così il testo resta allineato', 'ok');
};

$('#aud-meas-music').onclick = async () => {
  const btn = $('#aud-meas-music'); btn.disabled = true; btn.textContent = 'Misuro… (microfono vicino alla musica)';
  try {
    await applyAudio();
    const st = await state.api.get('/audio/state');
    const r = await state.api.post('/audio/measure', { target: 'music' });
    const cfg = audioCfg();
    cfg.music_latency_ms = Math.max(0, r.roundtrip_ms - (st.input_latency || 0) * 1000);
    saveAudioCfg(cfg); await applyAudio(); musicLatText();
    toast(`Ritardo della musica: ${Math.round(cfg.music_latency_ms)} ms — testo allineato`, 'ok');
  } catch (e) { toast(`Misura non riuscita: ${e.message.split('\n')[0]}`, 'err'); }
  finally { btn.disabled = false; btn.textContent = 'Misura ritardo musica'; }
};

async function pickDevice(side, key) {
  const cfg = audioCfg();
  if (side === 'in') {
    const f = aud.inF.find((x) => x.key === key);
    cfg.input = f ? { name: DEV.bestAlt(f).name, api: DEV.bestAlt(f).api } : null;
  } else {
    const f = aud.outF.find((x) => x.key === key);
    if (!f) return;
    cfg.output = { name: DEV.bestAlt(f).name, api: DEV.bestAlt(f).api };
    cfg.music_latency_ms = null;
    if (cfg.music_output && DEV.famOf(aud.outF, cfg.music_output) === f) cfg.music_output = null;
    if (f.type === 'tv') toast('Con la TV attiva la «modalità gioco» per ridurre il ritardo');
    if (f.type === 'bt') toast('Il Bluetooth ha molto ritardo: va bene per ascoltare, non per sentirsi cantare', 'err');
  }
  saveAudioCfg(cfg);
  await renderAudioSettings();
  await autoOptimize();
}

async function autoOptimize(silent = false, onText = null) {
  const cfg = audioCfg();
  const outF = DEV.famOf(aud.outF, cfg.output) || aud.outF[0];
  const inF = cfg.input ? DEV.famOf(aud.inF, cfg.input) : null;
  if (!outF) return null;
  const st = $('#aud-status');
  $('#aud-opt').disabled = true;
  const { body } = await nativeConfig(state.api, cfg);
  const extra = { music_output: body.music_output, exclusive_music: body.exclusive_music, music_latency_ms: body.music_latency_ms };
  const best = await DEV.optimize(state.api, outF, inF, Number($('#aud-ch').value), (k, n, c) => {
    const txt = `Ottimizzo ${k}/${n}: ${c.inp ? c.inp.api.replace('Windows ', '') + ' → ' : ''}${c.out.api.replace('Windows ', '')}${c.exclusive_out ? ' esclusivo' : ''}, buffer ${c.blocksize}…`;
    st.textContent = txt; onText?.(txt);
  }, extra, !!cfg.exclusive_manual);
  $('#aud-opt').disabled = false;
  if (!best) { st.textContent = 'Nessuna combinazione stabile: controlla che il dispositivo sia collegato.'; return null; }
  Object.assign(cfg, { output: { name: best.out.name, api: best.out.api }, input: best.inp ? { name: best.inp.name, api: best.inp.api } : null, blocksize: best.blocksize, exclusive: best.exclusive_out, exclusive_out: best.exclusive_out, exclusive_in: best.exclusive_in });
  saveAudioCfg(cfg);
  await applyAudio();
  if (!silent) toast(`Pronto: ${best.inp ? best.inp.api.replace('Windows ', '') + ' → ' : ''}${best.out.api.replace('Windows ', '')}${best.exclusive_out ? ' esclusivo' : ''}, buffer ${best.blocksize} → ${Math.round(best.lat)} ms`, 'ok');
  return best;
}

// Consigli in chiaro su quello che il PC non puo' misurare o sistemare da solo
function audioHints() {
  const cfg = audioCfg(); const el = $('#aud-hint');
  if (!el || !aud.outF) return;
  const outF = DEV.famOf(aud.outF, cfg.output), inF = cfg.input ? DEV.famOf(aud.inF, cfg.input) : null;
  const tips = [];
  if (outF?.type === 'tv') tips.push(`<b>📺 L'audio esce in HDMI (${esc(outF.name)}).</b> Il monitor o la TV aggiungono un ritardo loro, spesso 30–100 ms, che il PC non vede: il numero qui sopra non lo comprende. Per cantare conviene sentire la voce da casse collegate all'<b>uscita verde del PC</b> (o dalla Scarlett); la musica può restare qui con «🎵 La musica esce da».`);
  if (outF?.type === 'digital') tips.push(`<b>💿 Uscita digitale (soundbar/ottica).</b> Le soundbar elaborano il suono e aggiungono ritardo: per la musica si compensa, per la voce no. Soluzione: scegli qui le casse del PC (o le cuffie) per la voce e, sotto, «🎵 La musica esce da» → la soundbar.`);
  if (outF?.type === 'bt') tips.push('<b>🎧 Bluetooth:</b> va bene per ascoltare, non per sentirsi cantare (200 ms o più).');
  if (inF?.type === 'line') tips.push('<b>🔌 Hai scelto l\'ingresso di linea (jack blu).</b> I ricevitori dei microfoni senza fili da karaoke vanno di solito nell\'ingresso <b>microfono (rosa)</b>. Se non senti niente, sposta il jack e premi «🎤 Trova il microfono».');
  if (inF?.type === 'loop') tips.push('<b>🔁 «Missaggio stereo» non è un microfono:</b> registra quello che esce dalle casse. Scegli l\'ingresso del microfono.');
  el.innerHTML = tips.map((t) => `<p>${t}</p>`).join('');
  el.classList.toggle('hidden', !tips.length);
}

function showAudioStatus(st) {
  const ms = (x) => `${Math.round((x || 0) * 1000)} ms`;
  const v = st.voice_latency_ms;
  const [cls, verdict] = v < 25 ? ['ok', 'ottimo'] : v < 45 ? ['warn', 'buono'] : ['err', IS_MAC ? 'si sente: premi «Trova il microfono» o prova una scheda audio USB' : 'si sente: prova la Scarlett con ASIO o le cuffie'];
  $('#aud-lat .dot').className = `dot ${cls}`;
  const outF = aud.outF && DEV ? DEV.famOf(aud.outF, audioCfg().output) : null;
  const extra = outF && ['tv', 'digital'].includes(outF.type) ? ' <span class="muted">+ ritardo del monitor/soundbar, non misurato</span>' : '';
  const o = aud.open || {};
  const apis = o.out_api ? ` · <span class="muted">${o.in_api ? esc(o.in_api) + ' → ' : ''}${esc(o.out_api)}</span>` : '';
  const slow = /MME|DirectSound/.test(o.out_api || '') || (o.out_api === 'WASAPI' && st.output_latency > 0.04) ? ' <span class="muted">· uscita in modalità lenta di Windows: premi «Ottimizza»</span>' : '';
  const music = o.split ? ` · musica: ${o.music_api ? esc(o.music_api) : ''} ${st.music_latency ? Math.round(st.music_latency * 1000) + ' ms' : ''}` : '';
  // diagnostica: buffer, vuoti dell'audio e saturazioni (servono a capire suoni "rotti" o che vanno e vengono)
  const diag = ` · buffer ${Math.round(st.blocksize || 0)} a ${Math.round((st.samplerate || 0) / 100) / 10} kHz · <span class="${st.xruns ? 'warn-t' : ''}">vuoti ${st.xruns || 0}</span> · <span class="${st.clips ? 'warn-t' : ''}">saturazioni ${st.clips || 0}</span>${st.headroom_db ? ` · brano abbassato di ${-st.headroom_db} dB` : ''}`;
  $('#aud-status').innerHTML = `Ritardo voce <b>${Math.round(v)} ms</b> (${verdict}) · uscita ${ms(st.output_latency)} · ingresso ${ms(st.input_latency)}${apis}${o.split ? '' : extra}${slow}${music}${diag}`;
}

const IS_MAC = /Mac/i.test(navigator.platform || navigator.userAgent);
const PRIVACY_HINT = IS_MAC
  ? 'apri <i>Impostazioni di Sistema → Privacy e sicurezza → Microfono</i> e attiva <b>PartySbregizz</b>, poi chiudi e riapri l\'app.'
  : 'apri <i>Impostazioni di Windows → Privacy e sicurezza → Microfono</i> e attiva sia «Accesso al microfono» sia <b>«Consenti alle app desktop di accedere al microfono»</b> (il Registratore di suoni è un\'app dello Store e funziona anche quando questa voce è spenta).';
function micProblem(html) {
  const el = $('#aud-hint'); if (!el) return toast(html.replace(/<[^>]+>/g, ''), 'err');
  el.innerHTML = `<p>${html}</p>`; el.classList.remove('hidden');
}

// «Trova il microfono»: ascolta tutti gli ingressi insieme e sceglie quello dove arriva la voce
$('#aud-find').onclick = async () => {
  await renderAudioSettings(true);           // rilegge i dispositivi: un jack appena inserito compare ora
  if (!aud.inF?.length) return toast('Nessun ingresso audio trovato: controlla che il jack sia nell\'ingresso rosa e premi di nuovo', 'err');
  const btn = $('#aud-find');
  const fams = aud.inF.filter((f) => f.type !== 'loop' && f.type !== 'cam');
  const pickFor = (f) => f.alts['Windows WASAPI'] || f.alts.MME || f.alts['Windows DirectSound'] || DEV.bestAlt(f);
  const ids = fams.map((f) => pickFor(f).id);
  btn.disabled = true;
  let n = 3;
  const tick = setInterval(() => { btn.textContent = `🎤 Parla o canta… ${n > 0 ? n : ''}`; n--; }, 1000);
  btn.textContent = '🎤 Parla o canta… 3';
  try {
    const r = await state.api.post('/audio/scan_inputs', { ids, seconds: 3.2 });
    fams.forEach((f) => {
      const lv = r.levels[pickFor(f).id];
      const card = $(`#dev-in .dev[data-key="${CSS.escape(f.key)}"]`);
      const bar = card?.querySelector('.lv i');
      if (bar && lv) bar.style.width = `${Math.max(0, Math.min(100, (lv.db + 60) * 100 / 60))}%`;
    });
    const ranked = fams.map((f) => ({ f, lv: r.levels[pickFor(f).id] })).filter((x) => x.lv).sort((a, b) => b.lv.db - a.lv.db);
    const best = ranked[0];
    if (ranked.length && ranked.every((x) => x.lv.digital_silence)) {
      toast('Windows non lascia sentire il microfono al programma', 'err');
      micProblem(`<b>Windows sta bloccando il microfono per le app desktop:</b> tutti gli ingressi danno silenzio perfetto. Per sistemarlo ${PRIVACY_HINT} Poi premi di nuovo «🎤 Trova il microfono».`);
      return;
    }
    if (!best || best.lv.db < -50) {
      toast('Non sento niente da nessun ingresso', 'err');
      $('#aud-hint').innerHTML = `<p><b>Nessun ingresso riceve suono.</b> Controlla: microfono e ricevitore accesi e accoppiati (luce fissa); jack del ricevitore nell'ingresso <b>microfono (rosa)</b> del PC o nella Scarlett; volume del ricevitore alzato; in Windows <i>Impostazioni → Privacy → Microfono</i> l'accesso per le app desktop attivo. Poi riprova.</p>`;
      $('#aud-hint').classList.remove('hidden');
      return;
    }
    const cfg = audioCfg();
    const alt = DEV.bestAlt(best.f);
    cfg.input = { name: alt.name, api: alt.api };
    cfg.input_channel_manual = false;     // il canale lo segue il motore da solo
    saveAudioCfg(cfg);
    toast(`Trovato: ${best.f.name}${best.lv.channel > 1 ? ` (canale ${best.lv.channel})` : ''}${best.lv.clip ? ' — troppo forte, abbassa il volume del ricevitore' : ''}`, best.lv.clip ? 'err' : 'ok');
    await renderAudioSettings();
    await autoOptimize(true);
  } catch (e) { toast(`Ricerca non riuscita: ${e.message.split('\n')[0]}`, 'err'); }
  finally { clearInterval(tick); btn.disabled = false; btn.textContent = '🎤 Trova il microfono'; }
};
function saveAudioFromUI() {
  const cfg = audioCfg();
  cfg.mode = $('#aud-mode').value;
  if (cfg.mode === 'native' && state.audioDevs) {
    const o = state.audioDevs.outputs.find((d) => String(d.id) === $('#aud-out').value);
    const i = state.audioDevs.inputs.find((d) => String(d.id) === $('#aud-in').value);
    if (o) cfg.output = { name: o.name, api: o.api };
    cfg.input = i ? { name: i.name, api: i.api } : null;
  } else if (cfg.mode === 'browser') cfg.browserSink = $('#aud-out').value;
  if (Number($('#aud-buf').value) !== Number(cfg.blocksize)) cfg.blocksize_manual = true;   // scelto a mano nelle Avanzate
  cfg.blocksize = Number($('#aud-buf').value);
  cfg.input_channel_manual = $('#aud-ch').value !== '0';
  cfg.input_channel = Number($('#aud-ch').value) || 1;
  cfg.exclusive = cfg.exclusive_in = cfg.exclusive_out = cfg.exclusive_manual = $('#aud-excl').checked;
  saveAudioCfg(cfg);
  return cfg;
}
async function applyAudio() {
  try {
    const { body } = await nativeConfig(state.api, audioCfg());
    aud.open = await state.api.post('/audio/open', body);
    if (aud.open.input_error) {
      micProblem(`<b>Il microfono non si apre</b> (${esc(aud.open.input_error.slice(0, 140))}). Ho provato tutti i driver di Windows per quel microfono. Di solito succede se un'altra app lo tiene in uso esclusivo, o se Windows non lo concede alle app desktop: ${PRIVACY_HINT} Poi premi «↺ Ripristina audio».`);
    } else if (aud.open.input_note) toast('Il microfono si è aperto con un altro driver di Windows: funziona, nessun problema');
    await new Promise((r) => setTimeout(r, 300));
    showAudioStatus(await state.api.get('/audio/state'));
    return true;
  } catch (e) { $('#aud-status').textContent = `Non riesco ad aprirlo: ${e.message.split('\n')[0]}`; return false; }
}
// computer lento (Mac Intel): con gli effetti il buffer sale a 256 (qualche ms in piu', ma niente gracchiare);
// tornando a «Naturale» si rimette il buffer di prima
window.addEventListener('ksb-fx-preset', async (e) => {
  if (!window.KSB_LOWPOWER) return;
  const cfg = audioCfg();
  if (cfg.mode !== 'native') return;
  const heavy = e.detail && e.detail !== 'naturale';
  const cur = Number(cfg.blocksize) || 256;
  if (heavy && cur < 256) { cfg.blocksize_base = cur; cfg.blocksize = 256; }
  else if (!heavy && cfg.blocksize_base && cur === 256) { cfg.blocksize = cfg.blocksize_base; delete cfg.blocksize_base; }
  else return;
  saveAudioCfg(cfg);
  await applyAudio();
});
$('#aud-mode').onchange = () => { saveAudioFromUI(); renderAudioSettings(); };
for (const id of ['#aud-out', '#aud-in', '#aud-buf', '#aud-ch', '#aud-excl']) $(id).onchange = () => saveAudioFromUI();
$('#aud-test').onclick = async () => { saveAudioFromUI(); await applyAudio(); renderAudioSettings(); };
$('#aud-opt').onclick = () => autoOptimize();

// «Ripristina audio»: rilascia tutto e riparte con impostazioni sicure (modalita' condivisa, buffer ampio)
$('#aud-reset').onclick = async () => {
  try { await state.api.post('/audio/close', {}); } catch { /* */ }
  const cfg = audioCfg();
  Object.assign(cfg, { exclusive: false, exclusive_in: false, exclusive_out: false, exclusive_manual: false, exclusive_music: false, blocksize: 512 });
  saveAudioCfg(cfg);
  await new Promise((r) => setTimeout(r, 800));
  await renderAudioSettings(true);
  const ok = await applyAudio();
  toast(ok ? 'Audio ripristinato: scheda e microfono liberati, impostazioni sicure' : 'Non riesco a riaprire l\'audio: stacca e riattacca il ricevitore e premi «↻ Rileva»', ok ? 'ok' : 'err');
};

// Guardiano: se durante l'uso compaiono disturbi (buffer che non ce la fa), si allarga il margine da solo
let audioWatch = { xr: null, t: 0, bumps: 0 };
setInterval(async () => {
  const cfg = audioCfg();
  if (IS_TV || cfg.mode !== 'native' || document.hidden) return;
  let st;
  try { st = await state.api.get('/audio/state'); } catch { return; }
  if (!st.running) { audioWatch.xr = null; return; }
  // microfono "staccato": il driver ha smesso di mandare dati (o manda zeri dopo aver funzionato) -> si riapre da solo
  const stalled = cfg.input && ((st.input_age != null && st.input_age > 1.5) || (st.mic_heard && st.mic_digital_silence));
  audioWatch.stall = stalled ? (audioWatch.stall || 0) + 1 : 0;
  if (audioWatch.stall >= 2 && Date.now() - (audioWatch.reopen || 0) > 10000) {
    audioWatch.reopen = Date.now(); audioWatch.stall = 0;
    // al secondo distacco ravvicinato si passa al driver piu' tollerante (WASAPI condiviso)
    if (audioWatch.reopens > 0 && aud.inF?.length && DEV) {
      const f = DEV.famOf(aud.inF, cfg.input); const d = f?.alts['Windows WASAPI'] || f?.alts.MME;
      if (d) { cfg.input = { name: d.name, api: d.api }; cfg.exclusive_in = false; saveAudioCfg(cfg); }
    }
    audioWatch.reopens = (audioWatch.reopens || 0) + 1;
    if (await applyAudio()) toast('Il microfono si era fermato: l\'ho riaperto');
    return;
  }
  const prev = audioWatch.xr; audioWatch.xr = st.xruns;
  if (typeof autoAudio !== 'undefined' && autoAudio) return;      // i vuoti li gestisce AutoAudio, fra una canzone e l'altra
  if (prev == null || st.xruns - prev < 4) return;
  const now = Date.now();
  if (now - audioWatch.t < 8000) return;             // una correzione alla volta
  const next = { 64: 128, 128: 256, 256: 512, 512: 1024 }[Number(cfg.blocksize)] || null;
  if (!next) return;
  audioWatch.t = now; audioWatch.bumps++;
  cfg.blocksize = next; saveAudioCfg(cfg);
  if (await applyAudio()) toast(`Audio disturbato: aumento il margine (buffer ${next}) — qualche ms di ritardo in più, ma pulito`);
}, 2000);
$('#aud-refresh').onclick = () => renderAudioSettings(true);
$('#aud-meas').onclick = async () => {
  const el = $('#aud-real');
  el.textContent = 'Misuro: tieni il microfono vicino alle casse (con le cuffie non funziona)…';
  try {
    await applyAudio();
    const st = await state.api.get('/audio/state');
    const r = await state.api.post('/audio/measure', {});
    el.innerHTML = `· reale <b>${r.roundtrip_ms} ms</b>`;
    // senza uscita separata la stessa misura dice anche quanto ritarda la musica: il testo si allinea da solo
    const cfg = audioCfg();
    const est = ((st.output_latency || 0) + (st.input_latency || 0)) * 1000;
    if (!cfg.music_output && r.roundtrip_ms - est > 25) {
      cfg.music_latency_ms = Math.max(0, r.roundtrip_ms - (st.input_latency || 0) * 1000);
      saveAudioCfg(cfg); await applyAudio(); musicLatText();
      el.innerHTML += ` <span class="muted">(di cui ~${Math.round(r.roundtrip_ms - est)} ms fuori dal PC: testo spostato di conseguenza)</span>`;
    }
  } catch (e) { el.textContent = `Misura non riuscita: ${e.message.split('\n')[0]}`; }
};

// Test guidato: uscita (tono) -> microfono (livello) -> ottimizzazione -> fatto
$('#aud-wiz').onclick = async () => {
  const cfg = audioCfg();
  if (!cfg.output && aud.outF[0]) { cfg.output = { name: DEV.bestAlt(aud.outF[0]).name, api: DEV.bestAlt(aud.outF[0]).api }; saveAudioCfg(cfg); }
  const outF = DEV.famOf(aud.outF, cfg.output); const inF = cfg.input ? DEV.famOf(aud.inF, cfg.input) : null;
  const m = $('#modal');
  $('#m-title').textContent = 'Test completo dell\'audio';
  $('#m-ok').textContent = 'Chiudi'; $('#m-cancel').classList.add('hidden');
  const step = (n, title, body, cls = '') => `<div class="wiz-step ${cls}" id="ws${n}"><span class="n">${n}</span><div class="b"><b>${title}</b><div class="wb">${body}</div></div></div>`;
  $('#m-body').innerHTML = step(1, `Uscita: ${esc(outF?.name || '?')}`, '<p>Suono un tono: lo senti?</p><button class="btn sm" id="w-tone">🔔 Suona di nuovo</button> <button class="btn sm ok" id="w-yes">✓ Lo sento</button> <button class="btn sm danger" id="w-no">✕ Non sento</button>', 'run')
    + step(2, `Microfono: ${esc(inF?.name || 'nessuno')}`, inF ? '<p>Parla o canta qualcosa nel microfono.</p><div class="bigmeter"><i id="w-meter"></i></div>' : '<p>Nessun microfono scelto: salto questo passo.</p>')
    + step(3, 'Ritardo minimo', '<p id="w-opt">Aspetto i passi precedenti…</p>')
    + step(4, 'Fatto', '<p id="w-done">—</p>');
  m.classList.remove('hidden');
  let closed = false;
  $('#m-ok').onclick = () => { closed = true; m.classList.add('hidden'); $('#m-cancel').classList.remove('hidden'); };
  await applyAudio();
  const tone = () => state.api.post('/audio/tone', {}).catch(() => {});
  tone();
  $('#w-tone').onclick = tone;
  const heard = await new Promise((res) => { $('#w-yes').onclick = () => res(true); $('#w-no').onclick = () => res(false); });
  if (closed) return;
  $('#ws1').className = `wiz-step ${heard ? 'ok' : 'bad'}`;
  if (!heard) { $('#ws1 .wb').innerHTML = '<p>Controlla il volume, che le casse siano accese o scegli un\'altra uscita qui sotto la finestra. Poi rifai il test.</p>'; return; }
  $('#ws1 .wb').innerHTML = '<p>Uscita a posto 👍</p>';
  if (inF) {
    $('#ws2').className = 'wiz-step run';
    const ok = await new Promise((res) => {
      let peak = 0; const t0 = Date.now();
      const it = setInterval(async () => {
        if (closed) { clearInterval(it); return res(false); }
        const st = await state.api.get('/audio/state').catch(() => ({}));
        const v = st.mic_level || 0; peak = Math.max(peak, v);
        const el = $('#w-meter'); if (el) el.style.width = `${Math.round(v * 100)}%`;
        if (peak > 0.18 && Date.now() - t0 > 800) { clearInterval(it); res(true); }
        if (Date.now() - t0 > 15000) { clearInterval(it); res(false); }
      }, 100);
    });
    if (closed) return;
    $('#ws2').className = `wiz-step ${ok ? 'ok' : 'bad'}`;
    $('#ws2 .wb').innerHTML = ok ? '<p>Ti sento forte e chiaro 🎤</p>' : '<p>Non sento niente: controlla il cavo, il guadagno (la manopola «Gain» della Scarlett) e che il microfono scelto sia quello giusto. Se è un microfono a condensatore, accendi la phantom «48V».</p>';
    if (!ok) return;
  }
  $('#ws3').className = 'wiz-step run';
  const best = await autoOptimize(true, (txt) => { const el = $('#w-opt'); if (el) el.textContent = txt; });
  if (closed) return;
  $('#ws3').className = `wiz-step ${best ? 'ok' : 'bad'}`;
  $('#w-opt').textContent = best ? `Scelto ${best.inp ? best.inp.api.replace('Windows ', '') + ' → ' : ''}${best.out.api.replace('Windows ', '')}${best.exclusive_out ? ' esclusivo' : ''}, buffer ${best.blocksize}: ritardo voce ${Math.round(best.lat)} ms` : 'Nessuna combinazione stabile trovata.';
  $('#ws4').className = 'wiz-step ok';
  $('#w-done').innerHTML = best ? (best.lat < 25 ? 'Tutto pronto: ritardo ottimo! 🟢' : best.lat < 45 ? 'Tutto pronto: ritardo buono 🟡' : 'Funziona, ma il ritardo si sente 🔴: con la Scarlett usa le cuffie e il driver ASIO.') : 'Riprova o scegli altri dispositivi.';
  renderAudioSettings();
};

// collegato/scollegato un dispositivo: lo rileviamo da soli
navigator.mediaDevices?.addEventListener?.('devicechange', async () => {
  if (!state.api || audioCfg().mode !== 'native' || player?.playing) return;
  clearTimeout(window.__devT);
  window.__devT = setTimeout(async () => {
    const before = new Set((aud.devs?.inputs || []).concat(aud.devs?.outputs || []).map((d) => d.name));
    try {
      const { devs } = await nativeConfig(state.api, audioCfg(), true);
      const added = devs.inputs.concat(devs.outputs).find((d) => !before.has(d.name) && /focusrite|scarlett|usb|hdmi|tv/i.test(d.name));
      aud.devs = devs;
      if (!$('#view-settings').classList.contains('hidden')) renderAudioSettings();
      if (added && aud.devs) toast(`Collegato: ${added.name}. Vai in Impostazioni → Audio per usarlo`, 'ok');
    } catch { /* */ }
  }, 1500);
});

// ---------------------------------------------------------------------------- versione portatile
// ---------------------------------------------------------------------------- chiavetta
const stickSel = new Set();
async function renderStick(ai) {
  const linux = ai.platform === 'linux';
  $('#stick-make').classList.toggle('hidden', !linux);
  $('#stick-import').classList.toggle('hidden', linux);
  $('#stick-what').textContent = linux ? 'Crea o aggiorna' : 'Copia dalla chiavetta';
  if (!linux) return;
  const colls = await state.api.get('/collections').catch(() => []);
  const list = Array.isArray(colls) ? colls : (colls.collections || []);
  const box = $('#stick-colls');
  box.innerHTML = `<button class="chip ${stickSel.size ? '' : 'on'}" data-sc="">Tutta la libreria (${state.library.length})</button>` +
    list.map((c) => `<button class="chip ${stickSel.has(c.id) ? 'on' : ''}" data-sc="${esc(c.id)}">${esc(c.name)} (${(c.songs || []).length})</button>`).join('');
  box.onclick = (e) => {
    const b = e.target.closest('[data-sc]'); if (!b) return;
    const id = b.dataset.sc;
    if (!id) stickSel.clear(); else if (stickSel.has(id)) stickSel.delete(id); else stickSel.add(id);
    renderStick(ai);
  };
}
$('#stick-go').onclick = async () => {
  const ai = await ksb.appInfo();
  const linux = ai.platform === 'linux';
  const dest = await ksb.chooseFolder(linux ? 'Scegli la chiavetta (o la cartella dove crearla)' : 'Scegli la cartella PartySbregizz della chiavetta');
  if (!dest) return;
  const btn = $('#stick-go'); const bar = $('#stick-bar'); const st = $('#stick-status');
  const set = (f, m) => { if (f !== undefined) bar.querySelector('i').style.width = `${Math.round(f * 100)}%`; if (m) st.textContent = m; };
  const gb = (n) => (n / 1073741824 >= 1 ? `${(n / 1073741824).toFixed(1)} GB` : `${Math.round(n / 1048576)} MB`);
  btn.disabled = true; bar.classList.remove('hidden');
  const off = ksb.onStickProgress((p) => set(p.frac, p.message));
  try {
    if (linux) {
      const targets = [$('#stick-win').checked && 'win', $('#stick-mac').checked && 'mac'].filter(Boolean);
      const old = await ksb.stickRead(dest);
      set(0, old ? `Chiavetta trovata (versione ${old.version}): aggiorno solo le cose nuove…` : 'Creo la chiavetta…');
      const r = await ksb.stickCreate({ dest, targets, colls: stickSel.size ? [...stickSel] : null, models: $('#stick-models').checked });
      if (!r.ok) throw new Error(r.error);
      set(1, `Fatto: ${r.songs} brani, ${r.copied} file nuovi o cambiati (${gb(r.bytes)}). In tutto ${gb(r.size)} in ${r.root}.`);
      toast(old ? 'Chiavetta aggiornata' : 'Chiavetta pronta', 'ok');
    } else {
      set(0, 'Copio dalla chiavetta…');
      const r = await ksb.stickImport(dest);
      if (!r.ok) throw new Error(r.error);
      set(0.98, 'Riavvio il motore…');
      const e = await ksb.restartEngine();
      if (e.ok) { state.api = new Api(e.engine.url, e.engine.token); player.api = state.api; festa?.start(); await refreshLibrary(); }
      set(1, `Fatto: ${r.copied} file nuovi o cambiati (${gb(r.bytes)}), ${r.songs} brani sulla chiavetta.`);
      toast('Copiato dalla chiavetta', 'ok');
    }
  } catch (e) {
    st.textContent = `Errore: ${e.message}`;
    toast(e.message, 'err');
  } finally { off(); btn.disabled = false; }
};

$('#port-go').onclick = async () => {
  const edition = $('#port-ed').value;
  const dest = await ksb.chooseFolder('Dove creo la versione portatile? (es. la chiavetta)');
  if (!dest) return;
  const btn = $('#port-go'); const bar = $('#port-bar'); const st = $('#port-status');
  btn.disabled = true; bar.classList.remove('hidden');
  const set = (f, m) => { if (f !== undefined) bar.querySelector('i').style.width = `${Math.round(f * 100)}%`; if (m) st.textContent = m; };
  try {
    const s = state.settings;
    const profiles = edition === 'leggera' ? ['cpu'] : [...new Set([state.hw?.profile || 'qualita', 'cpu'])];
    set(0.02, 'Scarico i modelli AI che mancano…');
    await state.api.post('/models/prepare', { profiles });
    let ms;
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      ms = await state.api.get('/models/status');
      set(0.05, `Modelli: ${ms.current || 'controllo'} (${(ms.size / 1073741824).toFixed(1)} GB pronti)`);
      if (!ms.running) break;
    }
    if (ms.error) throw new Error(ms.error);
    const wfile = (n) => (n === 'turbo' ? 'large-v3-turbo' : n);
    const keep = edition === 'leggera'
      ? [s.separation_models.cpu.replace(/\.[^.]+$/, ''), wfile(s.whisper_models.cpu) + '.pt']
      : profiles.flatMap((p) => [s.separation_models[p].replace(/\.[^.]+$/, ''), wfile(s.whisper_models[p]) + '.pt']);
    const steps = { app: [0.05, 0.15], runtime: [0.15, 0.8], models: [0.8, 0.9], library: [0.9, 1] };
    const off = ksb.onPortableProgress((p) => { const [a, b] = steps[p.step] || [0, 1]; set(p.frac !== undefined ? a + (b - a) * p.frac : undefined, p.message); });
    const r = await ksb.createPortable({ dest, edition, includeLibrary: $('#port-lib').value === '1',
      libraryDir: state.info?.library_dir, modelsDir: ms.dir, keepModels: keep });
    off();
    if (!r.ok) throw new Error(r.error);
    set(1, `Pronta: ${r.path} (${(r.size / 1073741824).toFixed(1)} GB). Copia tutta la cartella e avvia PartySbregizz.exe.`);
    toast('Versione portatile creata!', 'ok');
  } catch (e) {
    st.textContent = `Errore: ${e.message}`;
    toast(`Versione portatile non riuscita: ${e.message}`, 'err');
  } finally { btn.disabled = false; }
};

// scorciatoia: Ctrl+F = cerca
document.addEventListener('keydown', (e) => {
  if (!$('#player').classList.contains('hidden')) return;
  if (e.ctrlKey && e.key.toLowerCase() === 'f' && !soloCanto()) { e.preventDefault(); show('search'); $('#search-q').focus(); $('#search-q').select(); }
});

boot().catch((e) => { $('#boot-msg').textContent = 'Errore: ' + e.message; });

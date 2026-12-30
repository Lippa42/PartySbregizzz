// Viste "Festa" e "Giochi" della console + schermo giochi.
import { PartyHost, Stage } from './party.js';
import { FRAME_LIST } from './frames.js';
import { GameBackground, GAME_THEMES, loadLook, saveLook } from './gamebg.js';
import { SOUND_LABELS } from './sounds.js';
import { GameMusic } from './musicbed.js';
import { GameScore, scoreFor } from './gamescore.js';
import { GameAudio } from './gameaudio.js';
import { JoinCard } from './joincard.js';
import { TutorialCard } from './tutorial.js';

const ANIM_LABELS = { nessuna: 'Nessuna', neve: '❄️ Neve', coriandoli: '🎊 Coriandoli', cuori: '❤️ Cuori', stelle: '✨ Stelle',
  bolle: '🫧 Bolle', palloncini: '🎈 Palloncini', foglie: '🍂 Foglie', fuochi: '🎆 Fuochi d\'artificio' };

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DIFF = { 1: 'Facile', 2: 'Media', 3: 'Difficile' };

export function initFesta(ctx) {
  const { toast, modal, ksb } = ctx;
  const joinCard = new JoinCard();
  const tutorial = new TutorialCard();
  const api = () => ctx.api();
  let host = null, S = null, info = null, net = 'lan', pinShown = false, infoTimer = 0, shownUrl = null;
  const stage = new Stage($('#stage-body'), api());
  const gameAudio = new GameAudio(api);
  // il testo di «Continua tu!» parte quando l'audio si sente davvero (anche sulla TV)
  gameAudio.onStart = (clip, at) => {
    stage.clipAt?.(clip.seq, at);
    // al motore: il pezzo si sente adesso (i tempi del gioco partono da qui, non da quando e' stato chiesto)
    setTimeout(() => host?.send({ t: 'game', a: 'clip_started', seq: clip.seq }), Math.max(0, at - performance.now()));
    if (ctx.tvActive()) ctx.toTv({ type: 'clipat', seq: clip.seq, delay: at - performance.now() });
  };
  const gameMusic = new GameMusic({ file: (id, n) => api().file(id, n), media: (p) => api().media(p) });
  // colonna sonora dei giochi: si aggiorna con lo stato e ogni mezzo secondo (ultimi secondi piu' tesi)
  const gameScore = new GameScore();
  let stAt = 0;
  setInterval(() => { if (S) gameScore.update(scoreFor(S, (performance.now() - stAt) / 1000)); }, 500);
  gameMusic.onEnded = (x) => send({ t: 'gmusic', a: 'ended', tid: x.tid, seq: x.seq });
  let gSel = null;
  // tratti di "Disegna e indovina": se lo schermo ne ha persi qualcuno li richiede tutti
  async function syncStrokes() {
    const r = await host?.send({ t: 'game', a: 'strokes' });
    if (r?.t !== 'strokes') return;
    stage.setStrokes(r.r, r.ops);
    if (ctx.tvActive()) ctx.toTv({ type: 'strokes', r });
  }
  stage.onNeedStrokes = syncStrokes;
  const qset = { source: 'bank', cats: [], diff: [], count: 10, timer: 20 };
  let lastCtl = '', lastPend = '';

  const send = async (m, ok) => {
    const r = await host.send(m);
    if (r?.t === 'error') toast(r.msg, 'err'); else if (ok) toast(ok, 'ok');
    return r;
  };

  // ---------------------------------------------------------------- connessione
  function start() {
    host?.close();
    stage.api = api();
    host = new PartyHost(api(), {
      onState, onCmd: (m) => ctx.onCmd(m),
      onDraw: (m) => { stage.drawOp(m); if (ctx.tvActive()) ctx.toTv({ type: 'draw', m }); },
    });
    refreshInfo();
  }

  async function refreshInfo() {
    try { info = await api().get('/party/info'); } catch { return; }
    net = info.internet ? 'net' : 'lan';
    renderQr();
  }
  // cosa sta succedendo al collegamento da internet, in parole semplici
  function linkNote(t) {
    if (t.via === 'smistatore') {
      if (t.status === 'configura') return '';
      if (t.status === 'errore') return `🔴 ${t.error}`;
      if (t.health === 'linea') return '🔴 Questo computer è senza internet. I telefoni restano collegati e aspettano: quando torna la linea si riprende da soli, con lo stesso QR.';
      if (t.health === 'giu') return '🟠 Non raggiungo il tuo indirizzo, riprovo da solo. Appena creato può volerci qualche minuto.';
      if (t.status !== 'attivo') return 'Mi collego al tuo indirizzo…';
      return `🟢 Collegato. Gli ospiti entrano dal loro 5G e il QR resta sempre questo. I calcoli restano su questo PC.${t.old ? ' ⚠️ Lo smistatore è di una versione vecchia: ricrealo da «Rifai la configurazione».' : ''}`;
    }
    const fixed = t.via === 'tailscale';
    if (['manca', 'accedi', 'approva'].includes(t.status)) return `${t.error}. Si fa una volta sola: appena hai finito vado avanti da solo.`;
    if (t.status === 'errore') return `${fixed ? '' : 'Collegamento internet caduto, lo riapro da solo… '}${t.error || ''}`;
    if (t.status !== 'attivo') return 'Sto aprendo il collegamento sicuro via internet…';
    if (t.health === 'linea') return `🔴 Questo computer è senza internet. Appena torna la linea i telefoni rientrano da soli${fixed ? ', con lo stesso QR' : ''}.`;
    if (t.health === 'giu') return fixed ? '🟠 L\'indirizzo non risponde ancora. La primissima volta può volerci fino a 10 minuti; altrimenti lo sistemo da solo, il QR resta questo.' : '🟠 L\'indirizzo non risponde: se non torna entro un minuto lo riapro da solo.';
    if (!fixed && t.url_changed_at && Date.now() / 1000 - t.url_changed_at < 1800) return '⚠️ Il collegamento si è riaperto con un indirizzo NUOVO: fate inquadrare di nuovo il QR (compare da solo sullo schermo). Chi rientra con lo stesso nome ritrova i suoi punti.';
    const ok = t.health === 'ok' ? '🟢 Controllato: i telefoni entrano. ' : '';
    return ok + (fixed ? 'Funziona da qualsiasi rete (anche dal 5G) e il QR resta sempre questo, anche se la linea cade. Il traffico passa da Tailscale, i calcoli restano su questo PC.'
      : 'Funziona da qualsiasi rete (anche dal 5G). Se il collegamento si riapre, il QR cambia. Il traffico passa da Cloudflare, i calcoli restano su questo PC.');
  }
  const qrUrl = (w) => api().media(`/party/qr.svg?which=${w}&t=${Date.now()}`);

  function renderQr() {
    if (!info) return;
    $$('#f-net button').forEach((b) => b.classList.toggle('on', b.dataset.n === (net === 'net' ? info.tunnel?.via || 'cloudflare' : 'lan')));
    const url = net === 'net' ? info.net_url : info.lan_url;
    const waiting = net === 'net' && !info.net_url;
    const setup = net === 'net' && info.tunnel?.via === 'smistatore' && (info.tunnel.status === 'configura' || redo);
    $('#f-setup').classList.toggle('hidden', !setup);
    $('#f-qr').parentElement.classList.toggle('hidden', setup);
    $('#f-wifi').classList.toggle('hidden', net !== 'lan');
    if (net === 'lan') renderWifi();
    $('#f-qrwait').classList.toggle('hidden', !waiting);
    if (url && url !== shownUrl) $('#f-qr').src = qrUrl(net);
    $('#f-url').textContent = url ? url.replace(/#k=.*/, '#k=…') : '';
    if (url !== shownUrl) { shownUrl = url; if (S) onState(S); }   // aggiorna anche il QR sullo schermo
    const t = info.tunnel || {};
    $('#f-note').textContent = net === 'lan'
      ? 'Senza internet: gli ospiti entrano nella stessa rete di questo computer. Niente YouTube, le canzoni già pronte sì. Se Windows chiede il permesso per la rete, scegli «Reti private».'
      : linkNote(t);
    const act = $('#f-act');
    const again = net === 'net' && t.via === 'smistatore' && !setup && (t.status === 'errore' || t.old);
    act.classList.toggle('hidden', !again && (net !== 'net' || !t.action));
    act.textContent = again ? 'Rifai la configurazione' : t.status === 'manca' ? 'Scarica Tailscale' : t.status === 'approva' ? 'Apri la pagina e approva' : 'Entra in Tailscale';
    act.onclick = () => { if (again) { redo = true; renderQr(); } else ksb.openExternal(t.action); };
    $('#f-pin').textContent = pinShown ? info.pin : '••••••';
    clearTimeout(infoTimer);
    // in modalità internet ricontrolla il tunnel: se si riapre l'indirizzo cambia e il QR va aggiornato
    if (!setup) infoTimer = setTimeout(refreshInfo, net === 'net' && (waiting || t.status !== 'attivo' || t.health !== 'ok') ? 1500 : 5000);
    if (!$('#qr-overlay').classList.contains('hidden')) $('#qo-img').src = qrUrl(net);
  }

  // ---------------------------------------------------------------- offline: rete degli ospiti
  let redo = false, wifiShown = null;
  function jcWifi() {
    const w = info && net === 'lan' && info.wifi;
    return w && w.ssid ? { src: api().media(`/party/qr.svg?which=wifi&v=${encodeURIComponent(w.ssid + w.pass.length + w.pass.slice(-3))}`), ssid: w.ssid } : null;
  }
  function renderWifi() {
    const key = JSON.stringify([info.wifi, info.lan_ips, info.lan_ip]);
    if (key !== wifiShown) {
      wifiShown = key;
      $('#fw-ssid').value = info.wifi.ssid; $('#fw-pass').value = info.wifi.pass;
      $('#fw-ipw').classList.toggle('hidden', info.lan_ips.length < 2);
      $('#fw-ip').innerHTML = info.lan_ips.map((x) => `<option ${x === info.lan_ip ? 'selected' : ''}>${esc(x)}</option>`).join('');
    }
    $('#fw-test').textContent = info.lan_ip === '127.0.0.1' ? '🔴 Questo computer non è collegato a nessuna rete: collegalo al router, meglio via cavo.'
      : info.lan_seen !== null ? '🟢 Un telefono è entrato da questa rete: funziona.'
        : '🟡 Prova prima della festa: collega un telefono a questa rete e inquadra il QR. Se la pagina non si apre, la rete tiene separati i dispositivi (capita in locali e hotel) e serve un altro router.';
  }
  $('#fw-save').onclick = async () => {
    info = { ...await api().post('/party/wifi', { ssid: $('#fw-ssid').value, pass: $('#fw-pass').value }), internet: false };
    renderQr(); if (S) onState(S);
    toast(info.wifi.ssid ? 'Sulla TV compariranno due QR: Wi-Fi e gioco' : 'Rete tolta', 'ok');
  };
  $('#fw-ip').onchange = async (e) => { info = { ...await api().post('/party/wifi', { ip: e.target.value }), internet: false }; renderQr(); };

  // ---------------------------------------------------------------- smistatore: configurazione guidata
  for (const [id, k] of [['fs-signup', 'signup'], ['fs-token', 'token']]) $('#' + id).onclick = async () => ksb.openExternal((await api().get('/party/relay/links'))[k]);
  $('#fs-go').onclick = async () => {
    const b = $('#fs-go'); b.disabled = true; $('#fs-msg').textContent = 'Creo il tuo indirizzo su Cloudflare…';
    try {
      info = { ...await api().post('/party/relay', { token: $('#fs-in').value }), internet: true };
      redo = false; $('#fs-in').value = ''; $('#fs-msg').textContent = 'Il token serve solo adesso e non viene salvato.';
      renderQr(); toast('Indirizzo fisso creato', 'ok');
    } catch (e) { $('#fs-msg').textContent = `🔴 ${e.message || e}`; }
    b.disabled = false;
  };

  $('#f-net').onclick = async (e) => {
    const n = e.target.dataset.n; if (!n || n === (net === 'net' ? info?.tunnel?.via : 'lan')) return;
    net = n === 'lan' ? 'lan' : 'net'; redo = false;
    info = await api().post('/party/internet', { on: net === 'net', via: n });
    info.internet = net === 'net';
    renderQr();
  };
  $('#f-pin-eye').onclick = () => { pinShown = !pinShown; $('#f-pin-eye').textContent = pinShown ? 'Nascondi' : 'Mostra'; renderQr(); };
  $('#f-new').onclick = async () => {
    if (!confirm('Creare un nuovo QR? Tutti gli ospiti dovranno rientrare e i punteggi si azzerano.')) return;
    info = await api().post('/party/new_room', {});
    renderQr(); toast('Nuova stanza creata', 'ok');
  };
  $('#f-showqr').onclick = () => showQrOverlay(true);
  $('#qr-overlay').onclick = () => showQrOverlay(false);
  function showQrOverlay(on) {
    if (ctx.tvActive()) { ctx.toTv({ type: 'qr', on, src: qrUrl(net), wifi: jcWifi() }); return; }
    $('#qo-img').src = qrUrl(net);
    const w = jcWifi();
    $('#qo-wifi').classList.toggle('hidden', !w);
    if (w) { $('#qo-wimg').src = w.src; $('#qo-ssid').textContent = w.ssid; }
    $('#qr-overlay').classList.toggle('hidden', !on);
  }

  // ---------------------------------------------------------------- stato dalla festa
  let themesSent = false;
  function onState(st) {
    S = st;
    const p = st.staff;
    // la regia dal telefono puo' scegliere lo sfondo dei giochi: le serve l'elenco
    if (!themesSent && host) { themesSent = true; send({ t: 'host_themes', themes: GAME_THEMES.map((t) => ({ id: t.id, label: t.label })) }); }
    const gt = st.scene?.gtheme;
    if (gt && gt !== look.theme && (gt === 'random' || GAME_THEMES.some((t) => t.id === gt))) { look = { ...look, theme: gt }; saveLook(look); prev?.setLook?.(look); stage.setLook(look); if (typeof showLook === 'function') showLook(); }
    const n = p.pending_players.length + p.requests.length + p.quiz_subs.length + p.img_subs.length;
    $('#nav-festa').textContent = n; $('#nav-festa').classList.toggle('hidden', !n);
    if (!$('#view-festa').classList.contains('hidden')) renderFesta();
    if (!$('#view-giochi').classList.contains('hidden')) renderGiochi();
    ctx.onPartyState(st);
    updateStage();
    gameAudio.update(st);
    gameMusic.update(st.gmusic);
    stAt = performance.now();
    gameScore.update(scoreFor(st, 0));
    // QR "entra al volo": sulla TV se c'e' (arriva con lo stato), altrimenti qui sopra a tutto
    joinCard.render(ctx.tvActive() ? { ...st, joincard: null } : st, jcQr(), jcWifi());
    tutorial.render(ctx.tvActive() ? null : st);
  }
  // il QR cambia solo se cambia l'indirizzo (es. tunnel riaperto): niente ricarichi a ogni aggiornamento
  function jcQr() {
    const url = info && (net === 'net' ? info.net_url : info.lan_url);
    return url ? api().media(`/party/qr.svg?which=${net}&v=${encodeURIComponent(url.length + url.slice(-24))}`) : null;
  }

  // Lo schermo dei giochi: nella finestra TV se c'e', altrimenti qui (a tutto schermo)
  let lastMode = null;
  function updateStage() {
    if (!S) return;
    const gaming = S.mode !== 'karaoke';
    // la regia cambia modalita' dal telefono: lo schermo si apre (o si chiude) da solo, senza toccare il PC
    if (S.mode !== lastMode) {
      const first = lastMode === null;
      lastMode = S.mode;
      if (!first && !ctx.tvActive()) {
        if (gaming) { stageOpen = true; ksb.setFullscreen(true); } else if (stageOpen) { stageOpen = false; if (!ctx.playerOpen?.()) ksb.setFullscreen(false); }
      }
    }
    if (ctx.tvActive()) { ctx.toTv({ type: 'party', state: S, qr: info ? qrUrl(net) : null, jcqr: jcQr(), jcwifi: jcWifi(), look }); $('#stage').classList.add('hidden'); stage.sleep(); return; }
    if (!gaming || !stageOpen) { $('#stage').classList.add('hidden'); stage.sleep(); return; }
    $('#stage').classList.remove('hidden');
    stage.render(S, { qr: info ? (net === 'net' ? info.net_url && qrUrl('net') : qrUrl('lan')) : null, look });
    renderStageBar();
  }
  let stageOpen = false;

  // ---------------------------------------------------------------- sfondo dei giochi (scelto qui, vale anche per la TV)
  let look = loadLook();
  const prev = new GameBackground($('#gl-prev'));
  const groups = [...new Set(GAME_THEMES.map((t) => t.group))];
  $('#gl-theme').innerHTML = '<option value="random">🎲 A caso</option>' + groups.map((g) => `<optgroup label="${esc(g)}">${GAME_THEMES.filter((t) => t.group === g).map((t) => `<option value="${t.id}">${esc(t.label)}</option>`).join('')}</optgroup>`).join('');
  const intLabel = (v) => (v < 0.35 ? 'calmo' : v < 0.7 ? 'vivace' : 'scatenato');
  function showLook() {
    $('#gl-theme').value = look.theme; $('#gl-change').value = look.change; $('#gl-int').value = look.intensity;
    $('#gl-int-l').textContent = `· ${intLabel(look.intensity)}`;
    $('#gl-change-w').classList.toggle('hidden', look.theme !== 'random');
    $('#gl-now').textContent = look.theme === 'random' ? 'a caso' : (GAME_THEMES.find((t) => t.id === look.theme)?.label || '');
  }
  function applyLook() {
    saveLook(look); showLook();
    prev.setLook(look);
    stage.setLook(look);
    if (ctx.tvActive() && S) ctx.toTv({ type: 'party', state: S, qr: info ? qrUrl(net) : null, jcqr: jcQr(), jcwifi: jcWifi(), look });
  }
  $('#gl-theme').onchange = (e) => { look = { ...look, theme: e.target.value }; applyLook(); if (look.theme === 'random') prev.pick(); };
  $('#gl-change').onchange = (e) => { look = { ...look, change: e.target.value }; applyLook(); };
  $('#gl-int').oninput = (e) => { look = { ...look, intensity: +e.target.value }; applyLook(); };
  $('#gl-test').onclick = () => { prev.excite(1.4); stage.bg?.excite(1.4); if (look.theme === 'random') prev.pick(); };
  $('#g-look').ontoggle = () => { if ($('#g-look').open) { prev.setLook(look); prev.start(); } else prev.stop(); };
  showLook(); stage.setLook(look);
  $('#g-screen').onclick = () => {
    if (S?.mode === 'karaoke') return toast('Scegli prima Quiz, Immagine, Sfondo o Video');
    if (ctx.tvActive()) return toast('Lo schermo dei giochi è già sulla TV', 'ok');
    stageOpen = true; ksb.setFullscreen(true); updateStage();
  };
  function renderStageBar() {
    const bar = $('#stage-bar');
    const q = S.quiz, g = S.image;
    let b = '<button class="btn" data-sb="close">✕ Chiudi schermo</button>';
    if (S.mode === 'quiz' && q && q.phase !== 'end') b += `<button class="btn primary" data-sb="qnext">${{ lobby: '▶ Prima domanda', question: '⏩ Rivela', reveal: '🏆 Classifica', board: '▶ Prossima' }[q.phase]}</button>`;
    if (S.mode === 'video' && S.scene?.video) b += `<button class="btn primary" data-sb="vtoggle">${S.scene.vstate === 'play' ? '⏸ Pausa' : '▶ Play'}</button><button class="btn" data-sb="vstop">⏹ Stop</button>`;
    if (S.mode === 'image' && g?.phase === 'round') b += `<button class="btn primary" data-sb="step">🔍 Scatto</button>${g.queue[0] ? `<button class="btn ok" data-sb="yes">✓ ${esc(g.queue[0].nick)} giusto</button><button class="btn danger" data-sb="no">✕ Sbagliato</button>` : ''}`;
    if (bar.dataset.h === b) return;
    bar.dataset.h = b; bar.innerHTML = b;
    bar.onclick = (e) => {
      const a = e.target.closest('[data-sb]')?.dataset.sb;
      if (a === 'close') { stageOpen = false; ksb.setFullscreen(false); $('#stage').classList.add('hidden'); }
      if (a === 'qnext') send({ t: 'quiz', action: 'next' });
      if (a === 'step') send({ t: 'image', action: 'step' });
      if (a === 'yes') send({ t: 'image', action: 'judge', ok: true, points: S.image.default_points });
      if (a === 'no') send({ t: 'image', action: 'judge', ok: false });
      if (a === 'vtoggle') send({ t: 'scene', vstate: S.scene.vstate === 'play' ? 'pause' : 'play', restart: S.scene.vstate === 'stop' });
      if (a === 'vstop') send({ t: 'scene', vstate: 'stop' });
    };
  }
  document.addEventListener('keydown', (e) => {
    if ($('#stage').classList.contains('hidden')) return;
    if (e.key === 'Escape') { stageOpen = false; ksb.setFullscreen(false); $('#stage').classList.add('hidden'); }
    if (e.key === ' ' || e.key === 'ArrowRight') {
      e.preventDefault();
      if (S.mode === 'quiz') send({ t: 'quiz', action: 'next' });
      else if (S.mode === 'image') send({ t: 'image', action: 'step' });
      else if (S.mode === 'video' && S.scene?.video) send({ t: 'scene', vstate: S.scene.vstate === 'play' ? 'pause' : 'play', restart: S.scene.vstate === 'stop' });
    }
  });

  // ---------------------------------------------------------------- vista Festa
  function renderFesta() {
    if (!S) return;
    const p = S.staff;
    const yn = (k, id) => `<button class="btn sm ok" data-ap="${k}" data-id="${esc(id)}" data-ok="1">✓</button><button class="btn sm danger" data-ap="${k}" data-id="${esc(id)}" data-ok="0">✕</button>`;
    const html = [
      ...p.pending_players.map((x) => `<div class="appr"><span class="k">🙋</span><div class="m"><div class="t" style="color:${esc(x.color)}">${esc(x.nick)}</div><div class="s">vuole entrare</div></div>${yn('player', x.id)}</div>`),
      ...p.requests.map((r) => `<div class="appr"><img class="th" src="${esc(r.thumb)}" alt=""><div class="m"><div class="t">${esc(r.title)}</div><div class="s">canzone chiesta da ${esc(r.nick)}</div></div>${yn('song', r.id)}</div>`),
      ...p.quiz_subs.map((q) => `<div class="appr"><span class="k">❓</span><div class="m"><div class="t">${esc(q.q)}</div><div class="s">${q.answers.map((a, i) => (i === q.correct ? '✅ ' : '') + esc(a)).join(' · ')} — da ${esc(q.nick)}</div></div>${yn('question', q.id)}</div>`),
      ...p.img_subs.map((s) => `<div class="appr"><img class="pv" src="${api().media('/party/img/' + s.id)}" alt="" data-zoom="${esc(s.id)}"><div class="m"><div class="t">${esc(s.answer)}</div><div class="s">foto da ${esc(s.nick)} per «Indovina l'immagine»</div></div>${yn('image', s.id)}</div>`),
    ].join('');
    const key = html + p.players_all.map((x) => x.id + x.online).join();
    if (key === lastPend) return;
    lastPend = key;
    $('#f-pend-n').textContent = p.pending_players.length + p.requests.length + p.quiz_subs.length + p.img_subs.length;
    $('#f-pending').innerHTML = html || '<div class="empty" style="padding:24px">Niente da approvare 😌</div>';
    $$('#f-pending [data-ap]').forEach((b) => (b.onclick = () => send({ t: 'approve', kind: b.dataset.ap, id: b.dataset.id, ok: b.dataset.ok === '1' })));
    $$('#f-pending [data-zoom]').forEach((im) => (im.onclick = () => modal('Anteprima', `<img src="${im.src}" style="width:100%;border-radius:10px">`, 'Chiudi')));
    $('#f-pl-n').textContent = p.players_all.length;
    $('#f-players').innerHTML = p.players_all.map((x) => `<span class="pchip ${x.online ? '' : 'off'}"><i style="background:${esc(x.color)}"></i>${esc(x.nick)}<button data-kick="${x.id}" title="Espelli">✕</button></span>`).join('') || '<span style="color:var(--muted)">Ancora nessuno: mostra il QR!</span>';
    $$('#f-players [data-kick]').forEach((b) => (b.onclick = () => { if (confirm('Espellere questo giocatore?')) send({ t: 'kick', id: b.dataset.kick }); }));
  }

  // ---------------------------------------------------------------- vista Giochi
  $('#g-mode').onclick = (e) => {
    const m = e.target.dataset.m;
    if (m && S && m !== S.mode) send({ t: 'mode', mode: m });
  };
  let archBuilt = false;
  function renderGiochi() {
    if (!S) return;
    $$('#g-mode button').forEach((b) => b.classList.toggle('on', b.dataset.m === S.mode));
    $('#g-look').classList.toggle('hidden', S.mode === 'karaoke');
    if (!$('#g-cols')) {
      $('#g-body').innerHTML = `<div class="gcols" id="g-cols"><div class="panel" id="g-ctl"></div><div class="panel" id="g-arch"></div></div>`;
      archBuilt = false; lastCtl = '';
    }
    renderControl();
    if (!archBuilt) { archBuilt = true; renderArchive(); }
  }

  function renderControl() {
    const p = S.staff, q = S.quiz, g = S.image;
    let h = '';
    if (S.mode === 'karaoke') {
      h = `<h2>🎤 Si canta</h2><p style="color:var(--muted)">Scegli <b>Quiz</b>, <b>Indovina l'immagine</b>, <b>Sfondo</b> o <b>Video</b> qui sopra (o dal telefono di regia): la musica si mette in pausa e lo schermo cambia da solo. Il microfono resta acceso.</p>
        <p style="color:var(--muted)">Intanto gli ospiti possono già mandare domande e foto dal telefono: le approvi nella sezione <b>Festa</b>.</p>
        <div class="qprev">Domande degli ospiti pronte: <b>${p.quiz_ready}</b><br>Immagini pronte: <b>${p.img_ready.length}</b></div>`;
    } else if (S.mode === 'quiz') {
      if (!q || q.phase === 'end') {
        h = `<h2>❓ Nuova partita</h2>
          <div class="seg" id="q-src"><button data-s="bank" class="${qset.source === 'bank' ? 'on' : ''}">📚 Dall'archivio</button><button data-s="guests" class="${qset.source === 'guests' ? 'on' : ''}">✍️ Degli ospiti (${p.quiz_ready})</button></div>
          ${qset.source === 'bank' ? `<div class="set-row" style="display:block"><b>Categorie</b> <span style="color:var(--muted);font-size:12px">(nessuna = tutte)</span><div class="chipsel" id="q-cats" style="margin-top:8px">${p.categories.map((c) => `<button data-c="${esc(c.id)}" class="${qset.cats.includes(c.id) ? 'on' : ''}">${esc(c.icon)} ${esc(c.name)} <small style="opacity:.6">${c.count}</small></button>`).join('')}</div></div>
          <div class="set-row" style="display:block"><b>Difficoltà</b><div class="chipsel" id="q-diff" style="margin-top:8px">${[1, 2, 3].map((d) => `<button data-d="${d}" class="${qset.diff.includes(d) ? 'on' : ''}">${DIFF[d]}</button>`).join('')}</div></div>` : ''}
          <div class="set-row"><div class="lbl"><b>Domande</b></div><input type="range" id="q-cnt" min="5" max="50" step="5" value="${qset.count}"><span style="width:40px">${qset.count}</span></div>
          <div class="set-row"><div class="lbl"><b>Secondi per risposta</b></div><input type="range" id="q-tmr" min="10" max="60" step="5" value="${qset.timer}"><span style="width:40px">${qset.timer}</span></div>
          <button class="btn primary" id="q-go" style="margin-top:8px">Prepara la partita</button>
          ${q?.phase === 'end' ? '<p style="color:var(--muted)">La partita precedente è finita: la classifica è sullo schermo.</p>' : ''}`;
      } else {
        const lbl = { lobby: '▶ Prima domanda', question: '⏩ Rivela adesso', reveal: '🏆 Mostra la classifica', board: '▶ Prossima domanda' }[q.phase];
        h = `<h2>❓ Partita in corso</h2><div class="qprev"><div style="color:var(--muted);font-size:12px;margin-bottom:6px">${q.phase === 'lobby' ? `${q.total} domande pronte` : `Domanda ${q.idx + 1} di ${q.total}${q.phase === 'question' ? ` · hanno risposto ${q.answered} su ${q.eligible}` : ''}`}</div>
          ${q.q ? `<b>${esc(q.q)}</b>${q.answers.map((a, i) => `<div class="a ${i === q.correct ? 'ok' : ''}">${i === q.correct ? '✅' : '▫️'} ${esc(a)}</div>`).join('')}` : ''}</div>
          <div style="display:flex;gap:10px;margin-top:14px"><button class="btn primary" id="q-pause">${q.paused ? '▶ Riprendi' : '⏸ Pausa'}</button><button class="btn" id="q-next">${q.auto ? (q.phase === 'question' ? '⏭ Svela subito' : '⏩ Avanti') : lbl}</button><button class="btn" id="q-end">⏹ Ferma</button></div>
          ${q.auto ? `<p style="color:var(--muted);font-size:13px">Va avanti da sola: risposta per 5 secondi, classifica ogni 5 domande.${q.paused ? ' <b>In pausa.</b>' : ''}</p>` : ''}
          <p style="color:var(--dim);font-size:12px">Puoi andare avanti anche con la barra spaziatrice sullo schermo dei giochi, o dal telefono di regia.</p>`;
      }
    } else if (S.mode === 'sfondo' || S.mode === 'video') {
      h = sceneControl();
    } else if (S.mode === 'gioco') {
      h = gamesControl();
    } else {
      if (!g || !g.phase) {
        h = `<h2>🖼️ Immagini pronte (${p.img_ready.length})</h2><div class="list">${p.img_ready.map((s) => `<div class="appr"><img class="pv" src="${api().media('/party/img/' + s.id)}" alt=""><div class="m"><div class="t">${esc(s.answer)}</div><div class="s">di ${esc(s.nick)}</div></div><button class="btn sm primary" data-ist="${esc(s.id)}">Gioca</button></div>`).join('') || '<div class="empty" style="padding:20px">Nessuna immagine: chiedi agli ospiti di mandarle dal telefono, oppure caricane una tu.</div>'}</div>
          <button class="btn" id="i-up" style="margin-top:12px">＋ Carica un'immagine dal PC</button>`;
      } else if (g.phase === 'round') {
        const f = g.queue[0];
        h = `<h2>🖼️ Round in corso</h2><div class="qprev">Risposta: <b>${esc(g.answer)}</b> · foto di ${esc(g.uploader_staff)}<br>Scatto ${g.step} di ${g.steps}</div>
          <div style="display:flex;gap:10px;margin-top:12px"><button class="btn primary" id="i-step" ${g.step >= g.steps ? 'disabled' : ''}>🔍 Scatto (allarga)</button><button class="btn" id="i-rev">Mostra intera</button></div>
          <h2 style="margin-top:18px">Prenotati</h2>${f ? `<div class="appr"><span class="k">🎙️</span><div class="m"><div class="t" style="color:${esc(f.color)}">${esc(f.nick)}</div><div class="s">sta dicendo la risposta</div></div>
            <input class="input" type="number" id="i-pts" value="${g.default_points}" style="width:90px"><button class="btn sm ok" id="i-yes">✓ Giusto</button><button class="btn sm danger" id="i-no">✕</button></div>` : '<p style="color:var(--muted)">Nessuno si è ancora prenotato.</p>'}
          ${g.queue.slice(1).map((x, i) => `<div style="padding:4px 10px">${i + 2}. ${esc(x.nick)}</div>`).join('')}`;
      } else {
        h = `<h2>🖼️ ${esc(g.answer)}</h2><p>${g.winner ? `Ha indovinato <b>${esc(g.winner)}</b> (+${g.points})` : 'Nessuno ha indovinato'}</p><button class="btn primary" id="i-next">▶ Prossima immagine</button>`;
      }
    }
    if (S.mode !== 'karaoke' && S.mode !== 'sfondo' && S.mode !== 'video') h += musicBlock();
    h += soundBoard();
    if (h === lastCtl) return;
    const el = $('#g-ctl');
    const a = document.activeElement;
    if (a && el.contains(a) && a.matches('input[type=text], input[type=number], textarea, select')) return;     // non si ridisegna mentre si scrive
    lastCtl = h;
    el.innerHTML = h;
    const on = (id, f) => { const x = $('#' + id, el); if (x) x.onclick = f; };
    if ($('#q-src', el)) $('#q-src', el).onclick = (e) => { if (e.target.dataset.s) { qset.source = e.target.dataset.s; lastCtl = ''; renderControl(); } };
    if ($('#q-cats', el)) $('#q-cats', el).onclick = (e) => { const c = e.target.closest('[data-c]')?.dataset.c; if (!c) return; qset.cats = qset.cats.includes(c) ? qset.cats.filter((x) => x !== c) : [...qset.cats, c]; lastCtl = ''; renderControl(); };
    if ($('#q-diff', el)) $('#q-diff', el).onclick = (e) => { const d = +e.target.dataset.d; if (!d) return; qset.diff = qset.diff.includes(d) ? qset.diff.filter((x) => x !== d) : [...qset.diff, d]; lastCtl = ''; renderControl(); };
    if ($('#q-cnt', el)) $('#q-cnt', el).oninput = (e) => { qset.count = +e.target.value; e.target.nextElementSibling.textContent = qset.count; };
    if ($('#q-tmr', el)) $('#q-tmr', el).oninput = (e) => { qset.timer = +e.target.value; e.target.nextElementSibling.textContent = qset.timer; };
    on('q-go', async () => { const r = await send({ t: 'quiz', action: 'setup', source: qset.source, categories: qset.cats, difficulty: qset.diff, count: qset.count, timer: qset.timer, auto: true }); if (r?.t === 'ok' && !ctx.tvActive()) { stageOpen = true; ksb.setFullscreen(true); updateStage(); } });
    on('q-next', () => send({ t: 'quiz', action: 'next' }));
    on('q-pause', () => send({ t: 'quiz', action: S.quiz?.paused ? 'resume' : 'pause' }));
    on('q-end', () => send({ t: 'quiz', action: 'end' }));
    $$('[data-ist]', el).forEach((b) => (b.onclick = async () => { const r = await send({ t: 'image', action: 'start', id: b.dataset.ist }); if (r?.t === 'ok' && !ctx.tvActive()) { stageOpen = true; ksb.setFullscreen(true); updateStage(); } }));
    on('i-step', () => send({ t: 'image', action: 'step' }));
    on('i-rev', () => send({ t: 'image', action: 'reveal' }));
    on('i-yes', () => send({ t: 'image', action: 'judge', ok: true, points: +$('#i-pts', el).value }));
    on('i-no', () => send({ t: 'image', action: 'judge', ok: false }));
    on('i-next', () => send({ t: 'image', action: 'close' }));
    on('i-up', uploadFromPc);
    bindScene(el);
    bindGames(el);
    bindMusic(el);
  }

  // ---------------------------------------------------------------- musica dei giochi (la coda la riempie la regia)
  function musicBlock() {
    const m = S.staff.gmusic; if (!m) return '';
    const cur = m.queue[m.idx];
    return `<h2 style="margin-top:22px">🎵 Musica dei giochi</h2>
      <div class="set-row"><div class="lbl"><b>${m.on ? (cur ? '▶ ' + esc(cur.title) : 'Accesa, ma la coda è vuota') : 'Spenta'}</b><small>${m.total} brani in coda${m.downloading ? ` · ${m.downloading} da scaricare` : ''} · la riempi dal telefono di regia (Giochi → Per tutti i giochi)</small></div>
        <button class="btn sm ${m.on ? '' : 'primary'}" id="gm-on">${m.on ? '⏸ Spegni' : '▶ Accendi'}</button><button class="btn sm" id="gm-skip" ${cur ? '' : 'disabled'}>⏭</button></div>
      <div class="set-row"><div class="lbl"><b>Volume</b></div><input type="range" id="gm-vol" min="0" max="1" step="0.05" value="${m.vol}"></div>
      <div class="set-row"><div class="lbl"><b>Cartella degli mp3</b><small>${m.folder ? esc(m.folder) : 'Nessuna'}</small></div><button class="btn sm" id="gm-dir">Scegli…</button>${m.folder ? '<button class="btn sm" id="gm-add">＋ In coda</button>' : ''}</div>`;
  }
  function bindMusic(el) {
    const on = (id, f) => { const x = $('#' + id, el); if (x) x.onclick = f; };
    on('gm-on', () => send({ t: 'gmusic', a: 'on', on: !S.staff.gmusic.on }));
    on('gm-skip', () => send({ t: 'gmusic', a: 'skip' }));
    on('gm-add', () => send({ t: 'gmusic', a: 'folder' }));
    on('gm-dir', async () => {
      const dir = await ksb.chooseFolder('Cartella con la musica per i giochi');
      if (!dir) return;
      await send({ t: 'gmusic', a: 'folder', folder: dir }, null);
    });
    if ($('#gm-vol', el)) $('#gm-vol', el).onchange = (e) => send({ t: 'gmusic', a: 'vol', vol: +e.target.value });
  }

  // ---------------------------------------------------------------- giochi della festa (dal PC)
  function gamesControl() {
    const g = S.game, st = S.staff;
    if (!g || g.phase === 'end') {
      return `<h2>🎲 Giochi</h2>${g ? `<div class="qprev">🏆 ${esc(g.title)} finita: vince <b>${esc(g.board?.[0]?.nick || '—')}</b></div>` : ''}
        <label class="set-row" style="cursor:pointer"><div class="lbl"><b>Suoni automatici</b><span>Applausi, trombette e rulli durante i giochi</span></div><input type="checkbox" id="g-snd" ${st.game_sounds ? 'checked' : ''} style="width:20px;height:20px"></label>
        <div class="gcat">${(st.games || []).map((x) => `<div class="gitem ${gSel === x.id ? 'open' : ''}"><button class="ghead" data-gsel="${x.id}"><span class="ge">${x.emoji}</span><span><b>${esc(x.title)}</b><small>${esc(x.desc)}</small></span></button>
          ${gSel === x.id ? `<div class="gopts" data-gid="${x.id}">${x.options.map(optHtml).join('')}<div style="display:flex;gap:10px;margin-top:12px"><button class="btn primary" data-ggo="${x.id}">▶ Avvia</button><button class="btn" data-gsave="${x.id}">Salva impostazioni</button></div></div>` : ''}</div>`).join('')}</div>`;
    }
    let info = '';
    if (g.song_staff) info = `Canzone: <b>${esc(g.song_staff)}</b>`;
    if (g.hidden && g.phase !== 'reveal') info = `Parole nascoste: <b>${esc(g.hidden)}</b>`;
    if (g.word && g.id === 'disegna') info = `Parola: <b>${esc(g.word)}</b>`;
    if (g.staff_word) info = `Parola: <b>${esc(g.staff_word)}</b> · impostore: <b>${esc((g.staff_imps || []).join(', '))}</b>`;
    if (g.staff_val != null) info = `Risposta: <b>${Number(g.staff_val).toLocaleString('it-IT')}</b>`;
    if (g.id === 'disegna' && (g.phase === 'pass' || g.phase === 'choose')) info = `Tocca a <b>${esc(g.drawer.nick)}</b>${g.device === 'lavagna' ? ' · la lavagna si apre dal QR con «Usa come lavagna» e il PIN' : ''}`;
    const merge = (g.clusters || []).length > 1 ? `<h2 style="margin-top:16px">Unisci risposte uguali</h2>${g.clusters.map((c) => `<div class="set-row"><div class="lbl"><b>«${esc(c.text)}»</b><span>${c.n} risposte</span></div><select data-gmerge="${c.i}"><option value="">unisci a…</option>${g.clusters.filter((d) => d.i !== c.i).map((d) => `<option value="${d.i}">${esc(d.text)}</option>`).join('')}</select></div>`).join('')}` : '';
    return `<h2>${g.emoji} ${esc(g.title)}</h2><div class="qprev">Round ${g.round} di ${g.rounds} · ${esc(g.phase)}${info ? `<br>${info}` : ''}</div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin:12px 0">${(g.controls || []).map((c) => `<button class="btn ${c.main ? 'primary' : ''}" data-gact="${c.a}">${esc(c.label)}</button>`).join('')}<button class="btn" data-gact="close">✕ Chiudi gioco</button></div>${merge}`;
  }
  function optHtml(o) {
    if (o.type === 'int') return `<div class="set-row"><div class="lbl"><b>${esc(o.label)}</b></div><input type="number" class="input" style="width:110px" data-k="${o.k}" min="${o.min}" max="${o.max}" value="${esc(o.value)}"></div>`;
    if (o.type === 'bool') return `<label class="set-row" style="cursor:pointer"><div class="lbl"><b>${esc(o.label)}</b></div><input type="checkbox" data-k="${o.k}" ${o.value ? 'checked' : ''} style="width:20px;height:20px"></label>`;
    if (o.type === 'text') return `<div class="set-row" style="display:block"><b>${esc(o.label)}</b><textarea class="input" data-k="${o.k}" rows="4" style="width:100%;margin-top:8px">${esc(o.value)}</textarea></div>`;
    return `<div class="set-row"><div class="lbl"><b>${esc(o.label)}</b></div><select data-k="${o.k}">${o.choices.map(([v, l]) => `<option value="${esc(v)}" ${String(o.value) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
  }
  function readOpts(el, gid) {
    const out = {};
    $$(`.gopts[data-gid="${gid}"] [data-k]`, el).forEach((x) => { out[x.dataset.k] = x.type === 'checkbox' ? x.checked : x.type === 'number' ? +x.value : x.value; });
    return out;
  }
  function bindGames(el) {
    $$('[data-gsel]', el).forEach((b) => (b.onclick = () => { gSel = gSel === b.dataset.gsel ? null : b.dataset.gsel; lastCtl = ''; renderControl(); }));
    $$('[data-ggo]', el).forEach((b) => (b.onclick = () => send({ t: 'game', a: 'setup', id: b.dataset.ggo, opts: readOpts(el, b.dataset.ggo) })));
    $$('[data-gsave]', el).forEach((b) => (b.onclick = () => send({ t: 'game', a: 'save', id: b.dataset.gsave, opts: readOpts(el, b.dataset.gsave) }, 'Impostazioni salvate')));
    $$('[data-gact]', el).forEach((b) => (b.onclick = () => { if ((b.dataset.gact === 'end' || b.dataset.gact === 'close') && !confirm('Sicuro?')) return; send({ t: 'game', a: b.dataset.gact }); }));
    $$('[data-gmerge]', el).forEach((s) => (s.onchange = () => { if (s.value !== '') send({ t: 'game', a: 'merge', i: +s.dataset.gmerge, j: +s.value }); }));
    const snd = $('#g-snd', el);
    if (snd) snd.onchange = () => send({ t: 'game', a: 'sounds', on: snd.checked });
  }

  // ---------------------------------------------------------------- Sfondo e Video (dal PC)
  const mediaOf = (k) => (S.staff.media || []).filter((x) => x.kind === k);
  // ---------------------------------------------------------------- collage (video o immagini che cambiano da soli)
  const SRC_LABELS = { cartella: '📁 Cartella del PC', archivio: '🗂️ Archivio', youtube: '▶️ YouTube approvati', ospiti: '📷 Foto degli ospiti' };
  function collageStatus(kind) {
    const cs = S.staff.cstatus || {};
    const per = cs[kind] || {};
    const conv = Object.values(per).reduce((a, x) => a + x.conv, 0);
    const fail = Object.values(per).reduce((a, x) => a + x.fail, 0);
    const parts = [];
    if (cs.busy) parts.push(`Preparo «${esc(cs.busy.name)}» per lo schermo: ${cs.busy.pct}%`);
    if (conv) parts.push(`${conv} ${kind === 'video' ? 'video' : 'immagini'} da preparare`);
    if (fail) parts.push(`${fail} non utilizzabili`);
    for (const d of cs.downloads || []) parts.push(`Scarico da YouTube «${esc(d.title)}» ${d.pct}%`);
    return parts.join(' · ');
  }
  function collageBlock(kind) {
    const sc = S.scene || {}, o = S.staff.collage || {}, cs = S.staff.cstatus || {};
    const on = kind === 'video' ? sc.vmode === 'collage' : sc.bgmode === 'collage';
    const mode = `<div class="chipsel" id="cl-mode" style="margin-bottom:12px"><button data-cm="singolo" class="${on ? '' : 'on'}">${kind === 'video' ? '🎬 Un video' : '🖼️ Un\'immagine'}</button><button data-cm="collage" class="${on ? 'on' : ''}">🎞️ Collage</button></div>`;
    if (!on) return mode;
    const srcs = kind === 'video' ? ['cartella', 'archivio', 'youtube'] : ['cartella', 'archivio', 'ospiti'];
    const sel = kind === 'video' ? o.vsrc || [] : o.isrc || [];
    const per = cs[kind] || {};
    const dir = kind === 'video' ? cs.video_dir : cs.image_dir;
    const status = collageStatus(kind);
    const colls = S.staff.collections || [];
    return `${mode}
      <div class="set-row"><div class="lbl"><b>Cartella ${kind === 'video' ? 'dei video' : 'delle immagini'}</b><small>${dir ? esc(dir) : 'Nessuna: sceglila per usare i tuoi file (anche con sottocartelle)'}</small></div><button class="btn sm" id="cl-dir">Scegli…</button>${dir ? '<button class="btn sm" id="cl-nodir">Togli</button>' : ''}</div>
      <div class="set-row" style="display:block"><b>Da dove pescare</b><div class="chipsel" id="cl-src" style="margin-top:8px">${srcs.map((x) => `<button data-src="${x}" class="${sel.includes(x) ? 'on' : ''}">${SRC_LABELS[x]} (${per[x]?.ready || 0})</button>`).join('')}</div>
        ${status ? `<small style="display:block;margin-top:8px;color:var(--muted)">${status}</small>` : ''}</div>
      <div class="set-row" style="display:block"><b>Cambia ogni</b><div class="chipsel" id="cl-every" style="margin-top:8px">${[10, 20, 30, 60].map((n) => `<button data-ev="${n}" class="${o.every === n ? 'on' : ''}">${n} secondi</button>`).join('')}</div></div>
      <div class="set-row" style="display:block"><b>Musica</b><div class="chipsel" id="cl-music" style="margin-top:8px">${[['off', '🔇 Muto'], ['basi', '🎹 Basi della libreria'], ['voce', '🎤 Canzoni con la voce']].map(([k, l]) => `<button data-mu="${k}" class="${o.music === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        ${o.music && o.music !== 'off' ? `<div style="display:flex;gap:10px;margin-top:10px;align-items:center"><select class="input" id="cl-coll" style="flex:1"><option value="">Tutta la libreria (a caso)</option>${colls.map((c) => `<option value="${esc(c.id)}" ${o.mcoll === c.id ? 'selected' : ''}>${esc(c.name)} (${c.n})</option>`).join('')}</select><input type="range" id="cl-mvol" min="0" max="1" step="0.05" value="${o.mvol ?? 0.7}" title="Volume" style="flex:1"></div>` : ''}</div>`;
  }
  function bindCollage(el, kind) {
    const mode = $('#cl-mode', el);
    if (mode) mode.onclick = (e) => { const m = e.target.closest('[data-cm]')?.dataset.cm; if (m) send(kind === 'video' ? { t: 'scene', vmode: m } : { t: 'scene', bgmode: m }); };
    const o = S.staff.collage || {};
    const pick = async (clear) => {
      const dir = clear ? '' : await ksb.chooseFolder(kind === 'video' ? 'Cartella dei video per il collage' : 'Cartella delle immagini per il collage');
      if (dir === null || dir === undefined) return;
      try { await api().post('/party/collage/dirs', kind === 'video' ? { video_dir: dir } : { image_dir: dir }); toast(clear ? 'Cartella tolta' : 'Cartella scelta: preparo i file in sottofondo', 'ok'); } catch (x) { toast(x.message, 'err'); }
    };
    if ($('#cl-dir', el)) $('#cl-dir', el).onclick = () => pick(false);
    if ($('#cl-nodir', el)) $('#cl-nodir', el).onclick = () => pick(true);
    const key = kind === 'video' ? 'vsrc' : 'isrc';
    if ($('#cl-src', el)) $('#cl-src', el).onclick = (e) => {
      const x = e.target.closest('[data-src]')?.dataset.src; if (!x) return;
      const cur = new Set(o[key] || []); cur.has(x) ? cur.delete(x) : cur.add(x);
      send({ t: 'scene', collage: { [key]: [...cur] } });
    };
    if ($('#cl-every', el)) $('#cl-every', el).onclick = (e) => { const n = e.target.closest('[data-ev]')?.dataset.ev; if (n) send({ t: 'scene', collage: { every: +n } }); };
    if ($('#cl-music', el)) $('#cl-music', el).onclick = (e) => { const m = e.target.closest('[data-mu]')?.dataset.mu; if (m) send({ t: 'scene', collage: { music: m } }); };
    if ($('#cl-coll', el)) $('#cl-coll', el).onchange = (e) => send({ t: 'scene', collage: { mcoll: e.target.value } });
    if ($('#cl-mvol', el)) $('#cl-mvol', el).onchange = (e) => send({ t: 'scene', collage: { mvol: +e.target.value } });
  }

  function sceneControl() {
    const sc = S.scene || {};
    const del = (x) => `<button class="mdel" data-mdel="${esc(x.id)}" title="Elimina">✕</button>`;
    const frameRow = () => `<div class="set-row" style="display:block"><b>🖼️ Cornice</b> <small style="color:var(--muted)">sopra foto, video e collage</small>
      <div class="chipsel" id="sc-frame" style="margin-top:8px"><button data-fr="" class="${!sc.frame ? 'on' : ''}">Nessuna</button>${FRAME_LIST.map((f) => `<button data-fr="${f.id}" class="${sc.frame === f.id ? 'on' : ''}">${esc(f.label)}</button>`).join('')}</div>
      <div style="display:flex;gap:10px;margin-top:10px"><input type="text" class="input" id="sc-frt" maxlength="60" placeholder="Frase sulla cornice (es. Buon Natale!)" value="${esc(sc.frame_text || '')}" style="flex:1"></div></div>`;
    const animRow = (key) => `<div class="set-row" style="display:block"><b>Effetto sopra</b><div class="chipsel" id="sc-anim" data-key="${key}" style="margin-top:8px">${(S.staff.anims || []).map((a) => `<button data-anim="${a}" class="${sc[key] === a ? 'on' : ''}">${ANIM_LABELS[a] || a}</button>`).join('')}</div></div>`;
    if (S.mode === 'sfondo' && sc.bgmode === 'collage') {
      return `<h2>🌄 Sfondo</h2>${collageBlock('image')}${frameRow()}${animRow('anim')}
        <div class="set-row"><div class="lbl"><b>Scritta</b></div><input type="text" class="input" id="sc-cap" maxlength="80" placeholder="es. Buon compleanno Giulia!" value="${esc(sc.caption || '')}"></div>
        <button class="btn" data-addmedia="image/*">＋ Aggiungi immagini all'archivio</button>`;
    }
    if (S.mode === 'video' && sc.vmode === 'collage') {
      return `<h2>🎬 Video</h2>${collageBlock('video')}${frameRow()}${animRow('vanim')}
        <button class="btn" data-addmedia="video/*">＋ Aggiungi video all'archivio</button>`;
    }
    if (S.mode === 'sfondo') {
      const imgs = mediaOf('sfondo');
      return `<h2>🌄 Sfondo</h2>${collageBlock('image')}
        <div class="mgrid"><button class="mtile ${!sc.bg ? 'on' : ''}" data-bg=""><span class="mnone">✨<br>Sfondo animato</span></button>${imgs.map((x) => `<div class="mtile ${sc.bg === x.id ? 'on' : ''}" data-bg="${esc(x.id)}"><img src="${api().media(`/party/media/${x.id}/thumb`)}" alt=""><span>${esc(x.name)}</span>${del(x)}</div>`).join('')}</div>
        ${frameRow()}${animRow('anim')}
        <div class="set-row"><div class="lbl"><b>Scritta</b></div><input type="text" class="input" id="sc-cap" maxlength="80" placeholder="es. Buon compleanno Giulia!" value="${esc(sc.caption || '')}"></div>
        <button class="btn" data-addmedia="image/*">＋ Aggiungi immagini</button>`;
    }
    const vids = mediaOf('video');
    const playing = vids.find((x) => x.id === sc.video);
    return `<h2>🎬 Video</h2>${collageBlock('video')}
      ${playing ? `<div class="qprev">In onda: <b>${esc(playing.name)}</b> · ${{ play: '▶ in riproduzione', pause: '⏸ in pausa', stop: '⏹ fermo' }[sc.vstate]}</div>
        <div style="display:flex;gap:10px;margin:12px 0"><button class="btn primary" id="v-tog">${sc.vstate === 'play' ? '⏸ Pausa' : '▶ Play'}</button><button class="btn" id="v-stop">⏹ Stop</button><button class="btn" id="v-re">⏮ Da capo</button></div>` : ''}
      <div class="set-row"><div class="lbl"><b>Ripeti in loop</b></div><input type="checkbox" id="v-loop" ${sc.loop ? 'checked' : ''} style="width:20px;height:20px"></div>
      <div class="set-row"><div class="lbl"><b>Volume del video</b></div><input type="range" id="v-vol" min="0" max="1" step="0.05" value="${sc.vvol ?? 0.8}"></div>
      <div class="list">${vids.map((x) => `<div class="appr ${sc.video === x.id ? 'on' : ''}"><span class="k">🎬</span><div class="m"><div class="t">${esc(x.name)}</div></div><button class="btn sm primary" data-vplay="${esc(x.id)}">▶ Manda in onda</button>${del(x)}</div>`).join('') || '<div class="empty" style="padding:20px">Nessun video: aggiungine dal PC o dal telefono di regia.</div>'}</div>
      ${frameRow()}${animRow('vanim')}
      <button class="btn" data-addmedia="video/*" style="margin-top:12px">＋ Aggiungi video</button>`;
  }
  function soundBoard() {
    if (!S.staff.sounds) return '';
    const mine = mediaOf('suono');
    return `<h2 style="margin-top:22px">🔊 Suoni</h2><div class="sboard">${S.staff.sounds.map((id) => `<button data-snd="${id}">${SOUND_LABELS[id] || id}</button>`).join('')}${mine.map((x) => `<button data-snd="${esc(x.id)}" class="own">🎵 ${esc(x.name)}<i data-mdel="${esc(x.id)}" title="Elimina">✕</i></button>`).join('')}<button data-snd="stop" class="stop">⏹ Ferma suoni</button></div>
      <button class="btn sm" data-addmedia="audio/*" style="margin-top:8px">＋ Aggiungi suoni (mp3, wav…)</button>`;
  }
  function bindScene(el) {
    $$('[data-bg]', el).forEach((b) => (b.onclick = (e) => { if (!e.target.closest('[data-mdel]')) send({ t: 'scene', bg: b.dataset.bg }); }));
    if ($('#sc-frame', el)) $('#sc-frame', el).onclick = (e) => { const b = e.target.closest('[data-fr]'); if (b) send({ t: 'scene', frame: b.dataset.fr }); };
    const frt = $('#sc-frt', el);
    if (frt) { frt.onchange = () => send({ t: 'scene', frame_text: frt.value }); frt.onkeydown = (e) => { if (e.key === 'Enter') frt.blur(); }; }
    if ($('#sc-anim', el)) $('#sc-anim', el).onclick = (e) => { const a = e.target.closest('[data-anim]')?.dataset.anim; if (a) send({ t: 'scene', [$('#sc-anim', el).dataset.key || 'anim']: a }); };
    if (S.mode === 'video' || S.mode === 'sfondo') bindCollage(el, S.mode === 'video' ? 'video' : 'image');
    const cap = $('#sc-cap', el);
    if (cap) { cap.onchange = () => send({ t: 'scene', caption: cap.value }); cap.onkeydown = (e) => { if (e.key === 'Enter') cap.blur(); }; }
    $$('[data-vplay]', el).forEach((b) => (b.onclick = () => send({ t: 'scene', video: b.dataset.vplay })));
    const on = (id, f) => { const x = $('#' + id, el); if (x) x.onclick = f; };
    on('v-tog', () => send({ t: 'scene', vstate: S.scene.vstate === 'play' ? 'pause' : 'play', restart: S.scene.vstate === 'stop' }));
    on('v-stop', () => send({ t: 'scene', vstate: 'stop' }));
    on('v-re', () => send({ t: 'scene', vstate: 'play', restart: true }));
    if ($('#v-loop', el)) $('#v-loop', el).onchange = (e) => send({ t: 'scene', loop: e.target.checked });
    if ($('#v-vol', el)) $('#v-vol', el).onchange = (e) => send({ t: 'scene', vvol: +e.target.value });
    $$('[data-snd]', el).forEach((b) => (b.onclick = (e) => { if (!e.target.closest('[data-mdel]')) send({ t: 'sound', id: b.dataset.snd }); }));
    $$('[data-mdel]', el).forEach((b) => (b.onclick = (e) => { e.stopPropagation(); if (confirm('Eliminare questo file dall\'archivio della festa?')) api().del(`/party/media/${b.dataset.mdel}`).catch((x) => toast(x.message, 'err')); }));
    $$('[data-addmedia]', el).forEach((b) => (b.onclick = () => addMedia(b.dataset.addmedia)));
  }
  function addMedia(accept) {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.multiple = true; inp.accept = accept;
    inp.onchange = async () => {
      const files = [...inp.files];
      for (const [i, f] of files.entries()) {
        toast(`Carico ${f.name}${files.length > 1 ? ` (${i + 1} di ${files.length})` : ''}…`, 'ok');
        try {
          const r = await fetch(api().url + '/party/media/upload', { method: 'POST', body: f, headers: { 'X-KSB-Token': api().token, 'X-Name': encodeURIComponent(f.name) } });
          if (!r.ok) { let m = r.status; try { m = (await r.json()).detail; } catch { /* */ } throw new Error(m); }
        } catch (e) { toast(`${f.name}: ${e.message}`, 'err'); }
      }
      if (files.length) toast('Fatto', 'ok');
    };
    inp.click();
  }

  async function uploadFromPc() {
    const body = await modal('Carica un\'immagine', `<input type="file" id="u-file" accept="image/*" class="input" style="padding:8px"><input type="text" class="input" id="u-ans" placeholder="Cosa si vede? (la risposta giusta)" style="margin-top:10px">`, 'Carica');
    if (!body) return;
    const f = $('#u-file', body).files[0]; const ans = $('#u-ans', body).value.trim();
    if (!f || !ans) return toast('Servono la foto e la risposta', 'err');
    const r = await fetch(api().url + '/party/image', { method: 'POST', body: f, headers: { 'X-KSB-Token': api().token, 'X-Answer': encodeURIComponent(ans) } });
    toast(r.ok ? 'Immagine pronta per il gioco' : 'Caricamento non riuscito', r.ok ? 'ok' : 'err');
  }

  // ---------------------------------------------------------------- archivio domande
  const arch = { cat: '', q: '', flagged: false, offset: 0 };
  async function renderArchive() {
    const el = $('#g-arch');
    const cats = await api().get('/quiz/categories');
    const total = cats.reduce((a, c) => a + c.count, 0);
    el.innerHTML = `<h2>📚 Archivio domande <span class="badge">${total}</span></h2>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
        <select class="input" id="a-cat" style="flex:1;min-width:180px"><option value="">Tutte le categorie</option>${cats.map((c) => `<option value="${esc(c.id)}" ${arch.cat === c.id ? 'selected' : ''}>${esc(c.icon)} ${esc(c.name)} (${c.count})</option>`).join('')}</select>
        <input class="input" id="a-q" placeholder="Cerca…" value="${esc(arch.q)}" style="flex:1;min-width:140px">
        <label style="display:flex;align-items:center;gap:6px;font-size:13px;color:var(--muted)"><input type="checkbox" id="a-fl" ${arch.flagged ? 'checked' : ''}>Solo segnalate</label></div>
      <div style="display:flex;gap:8px;margin-bottom:10px"><button class="btn sm primary" id="a-add">＋ Domanda</button><button class="btn sm" id="a-cadd">＋ Categoria</button><button class="btn sm" id="a-cedit">Modifica categoria</button><button class="btn sm" id="a-imp">Importa…</button></div>
      <div id="a-list" style="max-height:52vh;overflow:auto"></div>`;
    $('#a-cat', el).onchange = (e) => { arch.cat = e.target.value; arch.offset = 0; list(); };
    let tq; $('#a-q', el).oninput = (e) => { clearTimeout(tq); tq = setTimeout(() => { arch.q = e.target.value; arch.offset = 0; list(); }, 250); };
    $('#a-fl', el).onchange = (e) => { arch.flagged = e.target.checked; arch.offset = 0; list(); };
    $('#a-add', el).onclick = () => editQuestion(null, cats);
    $('#a-cadd', el).onclick = async () => {
      const b = await modal('Nuova categoria', '<input type="text" class="input" id="c-name" placeholder="Es. La nostra famiglia"><input type="text" class="input" id="c-icon" placeholder="Emoji (es. 👪)" style="margin-top:10px">', 'Crea');
      if (!b) return;
      await api().post('/quiz/category', { name: $('#c-name', b).value, icon: $('#c-icon', b).value || '❓' });
      renderArchive();
    };
    $('#a-cedit', el).onclick = async () => {
      const c = cats.find((x) => x.id === arch.cat);
      if (!c) return toast('Scegli prima una categoria dall\'elenco');
      if (c.builtin) return toast('Le categorie incluse non si rinominano: puoi però modificare le loro domande');
      const b = await modal('Modifica categoria', `<input type="text" class="input" id="c-name" value="${esc(c.name)}"><input type="text" class="input" id="c-icon" value="${esc(c.icon)}" style="margin-top:10px"><label style="display:flex;gap:8px;margin-top:12px;color:var(--err)"><input type="checkbox" id="c-del">Elimina la categoria e le sue domande</label>`, 'Salva');
      if (!b) return;
      if ($('#c-del', b).checked) { await api().del(`/quiz/category/${c.id}`); arch.cat = ''; } else await api().patch(`/quiz/category/${c.id}`, { name: $('#c-name', b).value, icon: $('#c-icon', b).value });
      renderArchive();
    };
    $('#a-imp', el).onclick = async () => {
      const files = await ksb.openJson();
      let n = 0;
      for (const f of files) { try { n += (await api().post('/quiz/import', { path: f })).imported; } catch (e) { toast(e.message, 'err'); } }
      if (files.length) { toast(`${n} domande importate`, 'ok'); renderArchive(); }
    };
    list();

    async function list() {
      const r = await api().get(`/quiz/list?cat=${encodeURIComponent(arch.cat)}&q=${encodeURIComponent(arch.q)}&flagged=${arch.flagged}&offset=${arch.offset}&limit=50`);
      const box = $('#a-list', el);
      box.innerHTML = `<table class="qtable">${r.items.map((it) => `<tr><td>${it.img ? '🖼️ ' : ''}<b>${esc(it.q)}</b><div style="color:var(--muted)">✅ ${esc(it.answers[it.correct])}${it.tf ? '' : ' · ' + it.answers.filter((_, i) => i !== it.correct).map(esc).join(' · ')}</div>
        ${it.flags?.length ? `<div class="flagged">⚠ segnalata da ${it.flags.map(esc).join(', ')}</div>` : ''}</td><td style="color:var(--muted);white-space:nowrap">${esc(it.cat)}<br>${DIFF[it.d] || ''}</td>
        <td class="acts"><button class="btn sm ghost" data-e="${esc(it.bank_id)}">Modifica</button><button class="btn sm ghost danger" data-d="${esc(it.bank_id)}">✕</button></td></tr>`).join('')}</table>
        <div style="display:flex;gap:10px;align-items:center;justify-content:center;padding:10px;color:var(--muted)">${arch.offset > 0 ? '<button class="btn sm" id="a-prev">‹</button>' : ''}<span>${r.total ? `${arch.offset + 1}–${Math.min(r.total, arch.offset + 50)} di ${r.total}` : 'Nessuna domanda'}</span>${arch.offset + 50 < r.total ? '<button class="btn sm" id="a-nextp">›</button>' : ''}</div>`;
      $$('[data-e]', box).forEach((b) => (b.onclick = () => editQuestion(r.items.find((x) => x.bank_id === b.dataset.e), cats)));
      $$('[data-d]', box).forEach((b) => (b.onclick = async () => { if (confirm('Eliminare questa domanda?')) { await api().del(`/quiz/question/${encodeURIComponent(b.dataset.d)}`); list(); } }));
      if ($('#a-prev', box)) $('#a-prev', box).onclick = () => { arch.offset -= 50; list(); };
      if ($('#a-nextp', box)) $('#a-nextp', box).onclick = () => { arch.offset += 50; list(); };
    }
  }

  async function editQuestion(it, cats) {
    const q = it || { q: '', answers: ['', '', '', ''], correct: 0, d: 2, tf: false, cat_id: arch.cat || cats.find((c) => !c.builtin)?.id || cats[0]?.id };
    const ans = q.tf ? ['', '', '', ''] : [...q.answers, '', '', '', ''].slice(0, 4);
    const html = `<select class="input" id="e-cat" ${it ? 'disabled' : ''}>${cats.map((c) => `<option value="${esc(c.id)}" ${c.id === q.cat_id ? 'selected' : ''}>${esc(c.icon)} ${esc(c.name)}</option>`).join('')}</select>
      <textarea class="input" id="e-q" style="margin-top:10px;width:100%;height:70px;padding:10px" placeholder="La domanda">${esc(q.q)}</textarea>
      <label style="display:flex;gap:8px;align-items:center;margin:8px 0"><input type="checkbox" id="e-tf" ${q.tf ? 'checked' : ''}>Vero o falso</label>
      <div id="e-mc" class="${q.tf ? 'hidden' : ''}">${ans.map((a, i) => `<div style="display:flex;gap:8px;align-items:center;margin-bottom:6px"><input type="radio" name="e-ok" value="${i}" ${!q.tf && q.correct === i ? 'checked' : ''}><input class="input" id="e-a${i}" value="${esc(a)}" placeholder="Risposta ${i + 1}${i > 1 ? ' (facoltativa)' : ''}" style="flex:1"></div>`).join('')}</div>
      <div id="e-tfv" class="${q.tf ? '' : 'hidden'}"><label><input type="radio" name="e-tfok" value="0" ${q.tf && q.correct === 0 ? 'checked' : ''}> Vero</label> <label style="margin-left:14px"><input type="radio" name="e-tfok" value="1" ${q.tf && q.correct === 1 ? 'checked' : ''}> Falso</label></div>
      <select class="input" id="e-d" style="margin-top:10px">${[1, 2, 3].map((d) => `<option value="${d}" ${q.d === d ? 'selected' : ''}>${DIFF[d]}</option>`).join('')}</select>`;
    const p = modal(it ? 'Modifica domanda' : 'Nuova domanda', html, 'Salva');
    setTimeout(() => { const tf = $('#e-tf'); if (tf) tf.onchange = () => { $('#e-mc').classList.toggle('hidden', tf.checked); $('#e-tfv').classList.toggle('hidden', !tf.checked); }; }, 50);
    const b = await p;
    if (!b) return;
    const tf = $('#e-tf', b).checked;
    let answers, correct;
    if (tf) { answers = ['Vero', 'Falso']; correct = +($('input[name=e-tfok]:checked', b)?.value || 0); }
    else {
      const raw = [0, 1, 2, 3].map((i) => $('#e-a' + i, b).value.trim());
      const ok = +($('input[name=e-ok]:checked', b)?.value || 0);
      const keep = raw.map((a, i) => [a, i]).filter(([a]) => a);
      answers = keep.map((x) => x[0]); correct = keep.findIndex((x) => x[1] === ok);
    }
    try {
      await api().post('/quiz/question', { bank_id: it?.bank_id, cat_id: $('#e-cat', b).value, q: $('#e-q', b).value, answers, correct, tf, d: +$('#e-d', b).value, img: it?.img || null });
      toast('Domanda salvata', 'ok'); archBuilt = false; renderGiochi();
    } catch (e) { toast(e.message, 'err'); }
  }

  return {
    start,
    send,
    render: () => { lastPend = ''; lastCtl = ''; renderFesta(); renderGiochi(); refreshInfo(); },
    get state() { return S; },
    syncStrokes,
    qrSrc: () => (info ? qrUrl(net) : null),
    jcQr: () => jcQr(), jcWifi: () => jcWifi(),
  };
}

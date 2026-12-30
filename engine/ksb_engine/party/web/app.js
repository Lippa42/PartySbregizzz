// PartySbregizz — pagina per i telefoni degli ospiti e della regia.
(() => {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LETTERS = ['▲', '◆', '●', '■'];
  // Riscrive un pezzo di pagina solo se e' cambiato davvero. Su iPhone ridisegnare la pagina mentre
  // la tastiera e' aperta (o mentre il dito e' su un pulsante) fa perdere testo e tocchi.
  // Aggiorna solo cio' che e' cambiato invece di riscrivere tutto: i pulsanti non spariscono e non
  // ripartono le animazioni di entrata quando cambia solo il timer (il "tremolio" sui telefoni).
  const _tpl = document.createElement('template');
  function morphChildren(cur, next) {
    const a = [...cur.childNodes], b = [...next.childNodes];
    for (let i = 0; i < b.length; i++) {
      const n = b[i], o = a[i];
      if (!o) { cur.appendChild(n); continue; }
      if (o.nodeType !== n.nodeType || o.nodeName !== n.nodeName || (o.id || '') !== (n.id || '')) { cur.replaceChild(n, o); continue; }
      if (o.nodeType === 3 || o.nodeType === 8) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; continue; }
      if (o.nodeType !== 1) continue;
      for (const at of [...o.attributes]) if (!n.hasAttribute(at.name)) o.removeAttribute(at.name);
      for (const at of [...n.attributes]) if (o.getAttribute(at.name) !== at.value) o.setAttribute(at.name, at.value);
      if (o.tagName === 'INPUT' || o.tagName === 'TEXTAREA' || o.tagName === 'SELECT') {
        if (document.activeElement !== o && 'value' in n && o.value !== n.value && n.hasAttribute('value')) o.value = n.value;
        if (o.tagName !== 'SELECT') continue;
      }
      morphChildren(o, n);
    }
    for (let i = a.length - 1; i >= b.length; i--) a[i].remove();
  }
  function morph(el, html) {
    _tpl.innerHTML = html;
    morphChildren(el, _tpl.content);
  }
  function put(el, html) {
    if (!el) return false;
    if (el._h === html && el._f === el.firstChild) return false;
    if (el._h != null && el._f === el.firstChild) morph(el, html); else el.innerHTML = html;
    el._h = html; el._f = el.firstChild; return true;
  }
  function setText(sel, t) { const el = $(sel); if (el && el.textContent !== t) el.textContent = t; }
  const TEXT_TYPES = ['text', 'search', 'number', 'email', 'tel', 'url', 'password', ''];
  function typing() {
    const a = document.activeElement;
    if (!a || a === document.body) return false;
    if (a.tagName === 'TEXTAREA') return true;
    return a.tagName === 'INPUT' && TEXT_TYPES.includes((a.getAttribute('type') || '').toLowerCase());
  }
  let pointerDown = false;
  document.addEventListener('pointerdown', (e) => { if (e.target.matches && e.target.matches('input[type=range]')) pointerDown = true; }, true);
  document.addEventListener('pointerup', () => { if (pointerDown) { pointerDown = false; setTimeout(flush, 50); } }, true);
  document.addEventListener('pointercancel', () => { pointerDown = false; }, true);
  let deferred = false;
  function flush() { if (deferred && !typing() && !pointerDown && S) { deferred = false; render(); } }
  // quando si chiude la tastiera si aggiorna (con un attimo di ritardo, cosi' il tocco su «Manda» arriva prima)
  document.addEventListener('focusout', () => setTimeout(flush, 350), true);
  setInterval(flush, 1000);   // rete di sicurezza: non tutti i browser avvisano quando si chiude la tastiera

  // ---------------------------------------------------------------- chiave della stanza (dal QR)
  // La chiave resta anche in localStorage: se il telefono "butta via" la pagina mentre è in tasca
  // (succede spesso su iPhone), riaprendola si rientra da soli, senza rifare il QR né il nome.
  const hash = new URLSearchParams(location.hash.slice(1));
  const keep = (k, v) => { try { sessionStorage.setItem(k, v); localStorage.setItem(k, v); } catch { /* privata */ } };
  const recall = (k) => { try { return sessionStorage.getItem(k) || localStorage.getItem(k) || ''; } catch { return ''; } };
  if (hash.get('k')) { keep('ksb.k', hash.get('k')); localStorage.setItem('ksb.k.at', String(Date.now())); history.replaceState(null, '', location.pathname); }
  if (!sessionStorage.getItem('ksb.k') && Date.now() - Number(localStorage.getItem('ksb.k.at') || 0) > 24 * 3600e3) localStorage.removeItem('ksb.k');
  const K = recall('ksb.k');
  const SKEY = 'ksb.sid.' + K.slice(0, 10);
  let sid = localStorage.getItem(SKEY) || '';
  let rk = recall('ksb.rk.' + K.slice(0, 10));

  let ws = null, S = null, tab = null, wantRegia = false, wantLav = false, retry = 0, ref = 0;
  let lk = recall('ksb.lk.' + K.slice(0, 10));
  const pending = {};

  function toast(msg, err) {
    const t = $('#toast');
    t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
    clearTimeout(t._h); t._h = setTimeout(() => (t.className = ''), 2800);
  }
  function send(m, wait = 15000) {
    if (!ws || ws.readyState !== 1) { toast('Connessione in corso…', true); return Promise.resolve(null); }
    m.ref = ++ref;
    ws.send(JSON.stringify(m));
    return new Promise((res) => { pending[m.ref] = res; setTimeout(() => { if (pending[m.ref]) { delete pending[m.ref]; res(null); } }, wait); });
  }
  async function act(m, okMsg, wait) {
    const r = await send(m, wait);
    if (r && r.t === 'error') toast(r.msg, true);
    else if (r && r.msg) toast(r.msg);
    else if (okMsg && r) toast(okMsg);
    return r;
  }

  // ---------------------------------------------------------------- connessione
  function connect() {
    if (!K) return screen(`<div class="center"><div class="big-emoji">📷</div><h2>Inquadra il QR code</h2><p class="sub">Lo trovi sulla TV o sul PC della festa.</p></div>`);
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
    ws.onopen = () => {
      retry = 0; hideReconn();
      ws.send(JSON.stringify({ t: 'hello', k: K, sid, rk, lk, ref: ++ref }));
      pending[ref] = (r) => {
        // sessione persa (motore riavviato): si rientra da soli con lo stesso nome, punti compresi
        const nick = localStorage.getItem('ksb.nick.' + K.slice(0, 10));
        if (r && r.t === 'hello' && !r.sid && sid && nick && !rk) send({ t: 'join', nick });
      };
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.ref && pending[m.ref]) { pending[m.ref](m); delete pending[m.ref]; }
      if (m.t === 'state') { const prev = S; S = m; if (mustRender(prev, m)) render(); else deferred = true; }
      else if (m.t === 'badroom') { ws.onclose = null; screen(`<div class="center"><div class="big-emoji">🔒</div><h2>QR non più valido</h2><p class="sub">La regia ha creato una nuova stanza: inquadra il QR nuovo.</p></div>`); sessionStorage.removeItem('ksb.k'); localStorage.removeItem('ksb.k'); }
      else if (m.t === 'kicked') { ws.onclose = null; localStorage.removeItem(SKEY); screen(`<div class="center"><div class="big-emoji">👋</div><h2>Sei uscito dalla stanza</h2></div>`); }
      else if (m.t === 'joined') { sid = m.sid; localStorage.setItem(SKEY, sid); }
      else if (m.t === 'lavagna' && m.lk) { lk = m.lk; keep('ksb.lk.' + K.slice(0, 10), lk); }
      else if (m.t === 'linea') { if (m.up) hideReconn(); else showReconn('La festa ha perso la linea: resta qui, torna da sola…'); }
      else if (m.t === 'toast') toast(m.msg);
      else if (m.t === 'regia' && m.rk) { rk = m.rk; keep('ksb.rk.' + K.slice(0, 10), rk); }
      else if (m.t === 'search') renderResults(m.results || []);
      else if (m.t === 'vsearch') { vres = m.results || []; vbusy = false; if (S.role === 'regia') { lastHtml = ''; render(); } else renderVResults(); }
    };
    ws.onclose = () => { clearTimeout(rtimer); rtimer = setTimeout(connect, document.hidden ? 4000 : Math.min(4000, 300 * 2 ** retry++)); if (S && !document.hidden) showReconn(); };
    lastMsg = Date.now();
    ws.addEventListener('message', () => { lastMsg = Date.now(); });
  }
  // Dal 4G il collegamento cade spesso senza avvisare (schermo bloccato, cambio di cella, passaggio
  // Wi-Fi/rete mobile). Il server scrive almeno ogni 10 s: se tace da più di 25 s, o se si torna
  // sulla pagina, si riapre subito il canale invece di aspettare.
  let rtimer = 0, lastMsg = Date.now();
  function revive(force) {
    if (!K || !ws) return;
    const dead = ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING;
    const silent = ws.readyState === WebSocket.OPEN && Date.now() - lastMsg > 25000;
    if (!dead && !silent && !force) return;
    clearTimeout(rtimer); retry = 0;
    if (!dead) { ws.onclose = null; try { ws.close(); } catch { /* già chiuso */ } }
    connect();
  }
  // Telefono in tasca / schermo spento: il sistema congela la pagina e il collegamento muore senza dirlo.
  // Al ritorno non si aspetta: se si e' stati via piu' di 2 secondi si riapre subito un canale nuovo.
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    revive(hiddenAt && Date.now() - hiddenAt > 2000);
    hiddenAt = 0;
  });
  window.addEventListener('focus', () => revive(false));
  function showReconn(msg = 'Riconnessione…') {
    let b = document.getElementById('reconn');
    if (!b) { b = document.createElement('div'); b.id = 'reconn'; document.body.append(b); }
    b.textContent = msg;
    b.className = 'on';
  }
  function hideReconn() { const b = document.getElementById('reconn'); if (b) b.className = ''; }
  window.addEventListener('online', () => revive(true));
  window.addEventListener('pageshow', (e) => { if (e.persisted) revive(true); });
  setInterval(() => { if (!document.hidden) revive(false); }, 5000);

  // Mentre si scrive (o si trascina uno slider) la pagina resta ferma, salvo cambi importanti.
  function mustRender(prev, m) {
    if (!prev || !(typing() || pointerDown)) return true;
    // anche se si sta scrivendo: quando il gioco cambia fase la pagina si aggiorna (es. finisce il tempo)
    const st = (x) => (x.me ? x.me.status : '') + '|' + x.role + '|' + x.mode + '|' + (x.game ? `${x.game.id}${x.game.phase}${x.game.round}` : '');
    return st(prev) !== st(m);
  }

  let lastHtml = '';
  function setView(html) {               // non ridisegna se non e' cambiato niente (slider, scroll...)
    if (html === lastHtml && built !== null) return false;
    const v = $('#view');
    if (lastHtml && v._own) morph(v, html); else v.innerHTML = html;
    v._own = true; lastHtml = html; return true;
  }
  function screen(html) { $('#view').innerHTML = html; $('#view')._own = false; $('#tabs').classList.add('hidden'); }

  // ---------------------------------------------------------------- render principale
  function tabsFor() {
    if (S.role === 'regia') return [['approva', '✅', 'Approva'], ['karaoke', '🎤', 'Karaoke'], ['giochi', '🎲', 'Giochi'], ['intervallo', '📺', 'Intervallo'], ['mic', '🎙️', 'Microfono'], ['gente', '🏆', 'Punti']];
    const snd = S.sounds ? [['suoni', '🔊', 'Suoni']] : [];
    if (S.mode === 'quiz') return [['quiz', '❓', 'Quiz'], ['invia', '✍️', 'Manda'], ...snd];
    if (S.mode === 'image') return [['immagine', '🖼️', 'Indovina'], ['invia', '✍️', 'Manda'], ...snd];
    if (S.mode === 'gioco') return [['gioco', '🎲', 'Gioco'], ['invia', '✍️', 'Manda'], ...snd];
    if (S.mode === 'video' || S.mode === 'sfondo') return [['schermo', '📺', 'Schermo'], ['canzoni', '🔎', 'Canzoni'], ['scaletta', '📜', 'Scaletta'], ...snd];
    return [['canzoni', '🔎', 'Canzoni'], ['scaletta', '📜', 'Scaletta'], ['invia', '🎮', 'Giochi'], ...snd];
  }

  // ---------------------------------------------------------------- suoni dal telefono degli ospiti
  let sndUntil = 0, rec = null;
  function vSuoni() {
    const sd = S.sounds || { base: [], mine: [] };
    if (sd.wait && !sndUntil) sndUntil = Date.now() + sd.wait * 1000;
    shell('suoni', `<h2>Suoni</h2><p class="sub">Tocca e suona dalle casse! Uno ogni 10 secondi.</p>
      <div id="sbwait" class="sub" style="min-height:20px;font-weight:700"></div>
      <div class="sboard" id="sbg"></div>
      <h3>🎙️ Registra il tuo (5 secondi)</h3>
      <div class="row"><input class="grow" id="rname" maxlength="30" placeholder="Nome del suono (es. Risata di Zio Gigi)"></div>
      <div class="row" style="margin-top:8px"><button class="btn primary grow" id="rgo">⏺ Registra</button><button class="btn hidden" id="rplay">▶ Senti</button><button class="btn ok hidden" id="rsend">✓ Aggiungi</button></div>`, () => {
      $('#sbg').onclick = async (e) => {
        const b = e.target.closest('[data-gs]'); if (!b || Date.now() < sndUntil) return;
        const r = await act({ t: 'gsound', id: b.dataset.gs });
        if (r && r.t === 'ok') { sndUntil = Date.now() + 10000; b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 300); }
        else if (r && r.wait) sndUntil = Date.now() + r.wait * 1000;
        sndTick();
      };
      $('#rgo').onclick = recToggle;
      $('#rplay').onclick = () => { if (rec && rec.url) new Audio(rec.url).play(); };
      $('#rsend').onclick = recSend;
    });
    put($('#sbg'), sd.base.map((id) => `<button data-gs="${id}">${SOUNDS[id] || id}</button>`).join('')
      + sd.mine.map((x) => `<button class="own" data-gs="${esc(x.id)}">🎵 ${esc(x.name)}${x.by ? `<small>${esc(x.by)}</small>` : ''}</button>`).join(''));
    sndTick();
  }
  function sndTick() {
    const left = Math.ceil((sndUntil - Date.now()) / 1000);
    const w = $('#sbwait'); if (!w) return;
    w.textContent = left > 0 ? `⏳ Il prossimo tra ${left} s` : '';
    $('#sbg')?.classList.toggle('dim', left > 0);
    clearTimeout(sndTick.t);
    if (left > 0) sndTick.t = setTimeout(sndTick, 400);
  }
  async function recToggle() {
    const btn = $('#rgo');
    if (rec && rec.mr && rec.mr.state === 'recording') { rec.mr.stop(); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false } }); } catch {
      return toast('Il telefono non mi fa usare il microfono: controlla i permessi del browser', true);
    }
    const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', ''].find((t) => !t || MediaRecorder.isTypeSupported(t));
    const mr = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks = [];
    rec = { mr, chunks };
    mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    mr.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      clearTimeout(rec.t); clearInterval(rec.iv);
      rec.blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
      if (rec.url) URL.revokeObjectURL(rec.url);
      rec.url = URL.createObjectURL(rec.blob);
      btn.textContent = '⏺ Rifai'; btn.classList.remove('no');
      $('#rplay').classList.remove('hidden'); $('#rsend').classList.remove('hidden');
    };
    mr.start();
    let n = 5;
    btn.textContent = `⏹ Stop (${n})`; btn.classList.add('no');
    rec.iv = setInterval(() => { n--; if (n > 0) btn.textContent = `⏹ Stop (${n})`; }, 1000);
    rec.t = setTimeout(() => mr.state === 'recording' && mr.stop(), 5000);
  }
  async function recSend() {
    if (!rec || !rec.blob) return;
    const b = $('#rsend'); b.disabled = true;
    try {
      const r = await fetch('/api/sound', { method: 'POST', body: rec.blob, headers: { 'X-Room': K, ...(sid ? { 'X-Session': sid } : {}), ...(rk ? { 'X-Regia': rk } : {}), 'X-Name': encodeURIComponent($('#rname').value.trim() || 'Il mio suono') } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Non riuscito');
      toast(j.msg || 'Suono aggiunto!');
      rec = null; $('#rname').value = ''; $('#rplay').classList.add('hidden'); b.classList.add('hidden'); $('#rgo').textContent = '⏺ Registra';
    } catch (e) { toast(e.message, true); } finally { b.disabled = false; }
  }

  // barra del microfono: sempre in cima alla regia, qualunque scheda (acceso/spento, volume, effetto, prova)
  function micBar() {
    let bar = $('#micbar');
    if (S.role !== 'regia') { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = document.createElement('div'); bar.id = 'micbar';
      $('#top').after(bar);
      const k = (action, value) => act({ t: 'karaoke', action, value });
      bar.addEventListener('click', (e) => {
        const b = e.target.closest('[data-mb]'); if (!b) return;
        const n = S.staff.now || {};
        const v = n.micvol ?? 1;
        ({ on: () => k('mic', !n.mic), dn: () => k('micvol', Math.max(0, Math.round((v - 0.1) * 10) / 10)), up: () => k('micvol', Math.min(2, Math.round((v + 0.1) * 10) / 10)),
          cal: () => k('miccal', 1), more: () => { tab = 'mic'; built = null; render(); } })[b.dataset.mb]();
      });
      bar.addEventListener('change', (e) => { if (e.target.dataset.mfx) k('fx', e.target.value); });
    }
    const n = S.staff?.now || {};
    put(bar, `<button data-mb="on" class="mb-on ${n.mic ? 'ok' : ''}">${n.mic ? '🎙️ ON' : '🔇 OFF'}</button>
      <button data-mb="dn">−</button><span class="mb-v">${Math.round((n.micvol ?? 1) * 100)}%</span><button data-mb="up">+</button>
      <select data-mfx="1">${FXL.map(([id, l]) => `<option value="${id}" ${n.fx === id ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <button data-mb="cal" title="Prova microfono">🎚️</button><button data-mb="more" title="Tutte le regolazioni">⚙</button>`);
  }

  let lastMode = null, lastRole = null;
  function render() {
    const me = S.me;
    deferred = false;
    put($('#me'), S.role === 'regia' ? '<span class="pill ok">REGIA</span>' : me ? `<i style="background:${esc(me.color)}"></i>${esc(me.nick)}` : '');
    if (S.lavagna) return vLavagna();
    if (S.role !== 'regia') {
      if (wantRegia) return regiaLogin();
      if (!me) return joinScreen();
      if (me.status === 'pending') return screen(`<div class="center"><div class="spin"></div><h2>Ciao ${esc(me.nick)}!</h2><p class="sub">Aspetta un attimo: la regia ti sta facendo entrare.</p></div>`);
    }
    micBar();
    const tabs = tabsFor();
    // la regia resta sulla scheda in cui e' anche quando cambia la modalita' (agli ospiti cambiano le schede)
    if ((S.role !== 'regia' && lastMode !== S.mode) || lastRole !== S.role || !tabs.some((t) => t[0] === tab)) { tab = tabs[0][0]; built = null; }
    if (lastMode !== S.mode && S.role === 'regia') built = null;
    lastMode = S.mode; lastRole = S.role;
    const nav = $('#tabs');
    nav.classList.remove('hidden');
    const badge = (id) => {
      if (S.role !== 'regia' || id !== 'approva') return '';
      const st = S.staff; const n = st.pending_players.length + st.requests.length + st.quiz_subs.length + st.img_subs.length + (st.chi_subs || []).length + (st.vreqs || []).length + (st.photo_subs || []).length;
      return n ? `<span class="badge">${n}</span>` : '';
    };
    if (put(nav, tabs.map(([id, ic, l]) => `<button data-tab="${id}" class="${id === tab ? 'on' : ''}"><b>${ic}</b>${l}${badge(id)}</button>`).join('')))
      nav.querySelectorAll('button').forEach((b) => (b.onclick = () => { tab = b.dataset.tab; built = null; lastHtml = ''; render(); }));
    ({ canzoni: vCanzoni, scaletta: vScaletta, invia: vInvia, quiz: vQuiz, immagine: vImmagine,
       approva: vApprova, karaoke: vKaraoke, giochi: vGiochi, intervallo: vIntervallo, mic: vMic, gente: vGente, gioco: vGioco, schermo: vSchermo, suoni: vSuoni })[tab]();
  }

  // Le viste con campi di testo vengono costruite una volta sola, poi si aggiornano solo le parti vive
  let built = null;
  function shell(id, html, after) {
    if (built !== id) { $('#view').innerHTML = html; lastHtml = ''; built = id; if (after) after(); return true; }
    return false;
  }

  // ---------------------------------------------------------------- ingresso
  function joinScreen() {
    if (built === 'join') return;
    built = 'join';
    screen(`<div class="center" style="min-height:70dvh">
      <div class="big-emoji">🎤</div><h2>Benvenuto a ${esc(S.room)}!</h2><p class="sub">Scegli il nome che vedranno gli altri.</p>
      <input id="nick" maxlength="20" placeholder="Il tuo nome" autocomplete="nickname" style="max-width:320px;text-align:center;font-size:20px">
      <button class="btn primary block" id="go" style="max-width:320px">Entra</button>
      <button class="link" id="toregia">Sono la regia</button><button class="link" id="tolav">Usa come lavagna per disegnare</button></div>`);
    const go = async () => { const n = $('#nick').value.trim(); if (n.length < 2) return toast('Almeno 2 lettere', true); const r = await act({ t: 'join', nick: n }); if (r && r.t === 'joined') { built = null; try { localStorage.setItem('ksb.nick.' + K.slice(0, 10), n); } catch { /* */ } } };
    $('#go').onclick = go;
    $('#nick').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
    $('#toregia').onclick = () => { wantRegia = true; wantLav = false; built = null; render(); };
    $('#tolav').onclick = () => { wantRegia = true; wantLav = true; built = null; render(); };
  }

  let pinBuf = '';
  function regiaLogin() {
    if (built !== 'pin') {
      built = 'pin';
      screen(`<div class="center" style="min-height:70dvh"><div class="big-emoji">${wantLav ? '🖍️' : '🎛️'}</div><h2>${wantLav ? 'Lavagna' : 'Regia'}</h2><p class="sub">${wantLav ? 'Questo dispositivo diventa la lavagna di «Disegna e indovina» (va bene un tablet). ' : ''}Inserisci il PIN che vedi sul PC (non sulla TV).</p>
        <div class="pin-dots" id="dots"></div><div class="pin" id="pad"></div><button class="link" id="back">Torna indietro</button></div>`);
      $('#pad').innerHTML = [1, 2, 3, 4, 5, 6, 7, 8, 9, '⌫', 0, '✓'].map((k) => `<button data-k="${k}">${k}</button>`).join('');
      $('#pad').onclick = async (e) => {
        const k = e.target.dataset.k; if (k === undefined) return;
        if (k === '⌫') pinBuf = pinBuf.slice(0, -1);
        else if (k === '✓' || pinBuf.length === 5) {
          if (k !== '✓') pinBuf += k;
          const r = await act({ t: wantLav ? 'lavagna_login' : 'regia_login', pin: pinBuf });
          pinBuf = '';
          if (r && r.ok) { wantRegia = false; wantLav = false; built = null; }
        } else pinBuf += k;
        dots();
      };
      $('#back').onclick = () => { wantRegia = false; built = null; render(); };
    }
    dots();
    function dots() { if (!$('#dots')) return; $('#dots').innerHTML = Array.from({ length: 6 }, (_, i) => `<i class="${i < pinBuf.length ? 'on' : ''}"></i>`).join(''); }
  }

  // ---------------------------------------------------------------- canzoni
  function vCanzoni() {
    const yt = S.guest_yt !== false;
    if (shell('canzoni' + (yt ? '+yt' : ''), `<h2>Scegli una canzone</h2><p class="sub" id="quota"></p>
      <div class="seg" id="csrc"><button data-cs="lib" class="${csrc === 'lib' || !yt ? 'on' : ''}">🎵 Pronte da cantare</button>${yt ? `<button data-cs="yt" class="${csrc === 'yt' ? 'on' : ''}">🔎 Cerca su YouTube</button>` : ''}</div>
      <div id="lib" class="${csrc === 'lib' || !yt ? '' : 'hidden'}"></div>
      ${yt ? `<div id="ytbox" class="${csrc === 'yt' ? '' : 'hidden'}"><div class="row"><input class="grow" id="q" placeholder="Artista e titolo" enterkeyhint="search"><button class="btn primary" id="s">🔎</button></div>
      <div id="results" style="margin-top:14px"></div></div>` : ''}<h3>Le tue richieste</h3><div id="mine"></div>`, () => {
      $('#csrc').onclick = (e) => { const c = e.target.closest('[data-cs]')?.dataset.cs; if (!c) return; csrc = c; built = null; vCanzoni(); };
      if (yt) {
        const go = () => { const q = $('#q').value.trim(); if (!q) return; $('#results').innerHTML = '<div class="center" style="min-height:120px"><div class="spin"></div></div>'; send({ t: 'search', q }); $('#q').blur(); };
        $('#s').onclick = go; $('#q').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
      }
      libMount();
    })) { /* costruita ora */ }
    const quota = `Puoi avere ${S.max_songs} brani in attesa alla volta (adesso ne hai ${S.my_songs || 0}).`;
    if ($('#quota').textContent !== quota) $('#quota').textContent = quota;
    put($('#mine'), (S.my_requests || []).slice().reverse().map((r) => `<div class="card row"><div class="grow">${esc(r.title)}</div>
      <span class="pill ${r.status === 'approved' ? 'ok' : r.status === 'rejected' ? 'err' : 'warn'}">${{ approved: 'in scaletta', rejected: 'rifiutato', pending: 'in attesa' }[r.status]}</span></div>`).join('') || '<p class="sub">Nessuna richiesta ancora.</p>');
  }
  function renderResults(list) {
    const el = $('#results'); if (!el) return;
    if (!list.length) { el.innerHTML = '<p class="sub">Nessun risultato.</p>'; return; }
    el.innerHTML = list.map((r, i) => `<div class="card res"><img src="${esc(r.thumb || '')}" alt="" loading="lazy">
      <div class="grow" style="flex:1;min-width:0"><div class="t">${esc(r.title)}</div><div class="s">${r.duration ? Math.floor(r.duration / 60) + ':' + String(r.duration % 60).padStart(2, '0') : ''}${r.ready ? ' · già pronto' : ''}</div></div>
      <button class="btn sm primary" data-i="${i}">Chiedi</button></div>`).join('');
    el.querySelectorAll('button[data-i]').forEach((b) => (b.onclick = async () => {
      const r = list[+b.dataset.i];
      b.disabled = true;
      const res = await act({ t: 'request', id: r.id, title: r.song || r.title, artist: r.artist || '', thumb: r.thumb });
      if (!res || res.t === 'error') b.disabled = false; else b.textContent = '✓';
    }));
  }

  // ---------------------------------------------------------------- libreria per categorie (ospiti e regia)
  const lib = { cat: '', q: '', data: null, busy: false, t: 0 };
  let csrc = 'lib';
  async function libLoad(more) {
    lib.busy = true;
    const off = more && lib.data ? lib.data.songs.length : 0;
    const r = await send({ t: 'browse', cat: lib.cat, q: lib.q, off });
    lib.busy = false;
    if (!r || r.t !== 'browse') return;
    if (more && lib.data) r.songs = lib.data.songs.concat(r.songs);
    lib.data = r; libPaint();
  }
  function libPaint() {
    const el = $('#lib'); if (!el) return;
    const d = lib.data;
    if (!d) { el.innerHTML = '<div class="spin"></div>'; return; }
    const regia = S.role === 'regia';
    const chip = (id, label) => `<button class="chip ${lib.cat === id ? 'on' : ''}" data-lc="${esc(id)}">${esc(label)}</button>`;
    el.innerHTML = `<div class="chips hscroll" id="lcats">${chip('', `Tutte (${d.all})`)}${d.cats.map((c) => chip(c.id, c.label)).join('')}</div>
      <input type="search" id="lq" placeholder="Filtra per titolo o artista" value="${esc(lib.q)}" style="margin:8px 0">
      <div id="lsongs">${d.songs.map((x) => `<div class="card row lsong"><div class="grow" style="min-width:0"><div class="t">${esc(x.title)}</div><div class="s" style="color:var(--muted);font-size:13px">${esc(x.artist)}</div></div>
        ${regia ? `<button class="btn sm primary" data-now="${esc(x.id)}">▶ Ora</button><button class="btn sm" data-after="${esc(x.id)}">Dopo</button>` : `<button class="btn sm primary" data-ask="${esc(x.id)}">Chiedi</button>`}</div>`).join('') || '<p class="sub">Nessuna canzone qui.</p>'}
      ${d.total > d.songs.length ? `<button class="btn sm block" id="lmore">Altre (${d.total - d.songs.length})</button>` : ''}</div>`;
    $('#lcats').onclick = (e) => { const c = e.target.closest('[data-lc]'); if (!c) return; lib.cat = c.dataset.lc; lib.data = { ...d, songs: [] }; libLoad(); };
    $('#lq').oninput = (e) => { lib.q = e.target.value; clearTimeout(lib.t); lib.t = setTimeout(() => libLoad(), 350); };
    if ($('#lmore')) $('#lmore').onclick = () => libLoad(true);
    el.querySelectorAll('[data-ask]').forEach((b) => (b.onclick = async () => { b.disabled = true; const r = await act({ t: 'request_lib', sid: b.dataset.ask }); if (!r || r.t === 'error') b.disabled = false; else b.textContent = '✓'; }));
    el.querySelectorAll('[data-now]').forEach((b) => (b.onclick = () => { if (S.staff?.now?.playing && !confirm('Fermare la canzone in corso e far partire questa?')) return; act({ t: 'play_lib', sid: b.dataset.now, when: 'now' }); }));
    el.querySelectorAll('[data-after]').forEach((b) => (b.onclick = () => { b.disabled = true; act({ t: 'play_lib', sid: b.dataset.after, when: 'next' }).then(() => { b.textContent = '✓'; }); }));
  }
  function libMount() { if (!lib.data && !lib.busy) libLoad(); else libPaint(); }

  // ---------------------------------------------------------------- per lo schermo (collage): video da YouTube e foto
  let vres = null, vbusy = false, vq = '';
  const fmtDur = (d) => (d ? `${Math.floor(d / 60)}:${String(Math.round(d % 60)).padStart(2, '0')}` : '');
  function vSearch(q) {
    q = (q || '').trim(); if (!q) return;
    vq = q; vbusy = true; vres = null; send({ t: 'vsearch', q });
  }
  function vResultsHtml(btn) {
    if (vbusy) return '<div class="center" style="min-height:100px"><div class="spin"></div></div>';
    if (!vres) return '';
    if (!vres.length) return '<p class="sub">Nessun risultato (serve internet).</p>';
    return vres.map((r, i) => `<div class="card res"><img src="${esc(r.thumb || '')}" alt="" loading="lazy"><div style="flex:1;min-width:0"><div class="t">${esc(r.title)}</div><div class="s">${esc(r.channel || '')}${r.duration ? ' · ' + fmtDur(r.duration) : ''}</div></div><button class="btn sm primary" data-vr="${i}">${btn}</button></div>`).join('');
  }
  function bindVResults(root) {
    root.querySelectorAll('[data-vr]').forEach((b) => (b.onclick = async () => {
      const r = vres[+b.dataset.vr]; b.disabled = true;
      const res = await act({ t: 'vreq', id: r.id, title: r.title, thumb: r.thumb, duration: r.duration });
      if (!res || res.t === 'error') b.disabled = false; else b.textContent = '✓';
    }));
  }
  function renderVResults() {
    const el = $('#vresults'); if (!el) return;
    el.innerHTML = vResultsHtml('Proponi'); bindVResults(el);
  }
  // una o piu' foto per lo schermo: si mandano una alla volta, con l'avanzamento ("foto 2 di 5")
  const MAX_PHOTOS = 20;
  function sendPhoto() {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*'; inp.multiple = true;
    inp.onchange = async () => {
      let files = [...inp.files];
      if (!files.length) return;
      if (files.length > MAX_PHOTOS) { toast(`Massimo ${MAX_PHOTOS} foto per volta: mando le prime ${MAX_PHOTOS}`); files = files.slice(0, MAX_PHOTOS); }
      const bar = document.createElement('div'); bar.className = 'upbar'; bar.innerHTML = '<i></i><span>Invio…</span>'; document.body.append(bar);
      const label = (i) => (files.length > 1 ? `Invio la foto ${i + 1} di ${files.length}…` : 'Invio la foto…');
      let ok = 0, last = null, stop = null;
      for (let i = 0; i < files.length && !stop; i++) {
        const f = files[i];
        bar.lastChild.textContent = label(i);
        try {
          const body = await shrink(f);
          const once = () => new Promise((res, rej) => {
            const x = new XMLHttpRequest();
            x.open('POST', '/api/photo');
            x.setRequestHeader('X-Room', K);
            if (sid) x.setRequestHeader('X-Session', sid);
            if (rk) x.setRequestHeader('X-Regia', rk);
            x.setRequestHeader('X-Name', encodeURIComponent(body === f ? f.name || 'foto.jpg' : (f.name || 'foto').replace(/\.[^.]+$/, '') + '.jpg'));
            x.upload.onprogress = (e) => { if (e.lengthComputable) bar.firstChild.style.width = ((i + e.loaded / e.total) / files.length * 100) + '%'; };
            x.onload = () => { let r = {}; try { r = JSON.parse(x.responseText); } catch { /* */ } x.status === 200 ? res(r) : rej(Object.assign(new Error(r.error || `Errore ${x.status}`), { status: x.status })); };
            x.onerror = () => rej(new Error('Invio non riuscito'));
            x.send(body);
          });
          // linea che va e viene: si riprova da soli prima di arrendersi
          for (let n = 0; ; n++) {
            try { last = await once(); break; } catch (e) { if ((e.status && e.status < 500) || n >= 3) throw e; await new Promise((r) => setTimeout(r, 2000 * (n + 1))); }
          }
          ok++;
        } catch (e) {
          // troppe in attesa o non ancora ammesso: inutile continuare
          if (e.status === 429 || e.status === 403) stop = e.message;
          else last = { err: e.message || 'Invio non riuscito' };
        }
      }
      bar.remove();
      const failed = files.length - ok;
      if (stop) toast(ok ? `${ok} ${ok === 1 ? 'foto inviata' : 'foto inviate'}. ${stop}` : stop, !ok);
      else if (files.length === 1) toast(ok ? (last && last.msg) || 'Foto inviata' : (last && last.err) || 'Invio non riuscito', !ok);
      else toast(failed ? `${ok} foto inviate, ${failed} non riuscite` : `${ok} foto inviate${last && last.msg && /regia/.test(last.msg) ? ' alla regia' : ''}`, !ok);
    };
    inp.click();
  }
  function vSchermo() {
    shell('schermo', `<h2>Per lo schermo</h2>
      <h3>🎵 Metti una canzone nell'intervallo</h3><p class="sub" style="margin-top:-4px">Fino a 3 a testa, suonano nell'ordine in cui arrivano.</p>
      <div class="row"><input class="grow" id="mq" placeholder="Titolo o artista" enterkeyhint="search"><button class="btn primary" id="ms">🔎</button></div>
      <div id="mresults" style="margin-top:10px"></div><div id="mmine"></div>
      <h3>🎬 Un video da YouTube</h3><p class="sub" style="margin-top:-4px">Video e foto per il collage sullo schermo.</p>
      <div class="row"><input class="grow" id="vq" placeholder="Cosa cerchi? (es. gattini, fuochi d'artificio)" enterkeyhint="search"><button class="btn primary" id="vs">🔎</button></div>
      <div id="vresults" style="margin-top:12px"></div>
      <h3>📷 Le tue foto</h3><button class="btn block" id="vph">📷 Manda foto per lo schermo</button><p class="sub" style="margin-top:6px">Puoi sceglierne anche più di una insieme (fino a 20).</p>
      <h3>Le tue proposte</h3><div id="vmine"></div>`, () => {
      const go = () => { vSearch($('#vq').value); renderVResults(); $('#vq').blur(); };
      $('#vs').onclick = go; $('#vq').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
      $('#vph').onclick = sendPhoto;
      renderVResults();
      const mgo = async () => {
        const q = $('#mq').value.trim(); if (!q) return; $('#mq').blur();
        $('#mresults').innerHTML = '<div class="spin"></div>';
        const yt = S.guest_yt !== false;
        const lb = await send({ t: 'browse', q });
        await new Promise((r) => setTimeout(r, 250));                  // il server accetta un comando ogni tanto
        const ys = yt ? await send({ t: 'msearch', q }, 90000) : null;
        const libs = (lb && lb.songs) || [], ytr = (ys && ys.results) || [];
        $('#mresults').innerHTML = (libs.length ? `<div class="s" style="color:var(--muted);font-size:13px;margin:6px 0">Dalla libreria</div>${libs.slice(0, 8).map((x) => `<div class="card row"><div class="grow" style="min-width:0"><div class="t">${esc(x.title)}</div><div class="s" style="color:var(--muted);font-size:13px">${esc(x.artist)}</div></div><button class="btn sm primary" data-ml="${esc(x.id)}">＋</button></div>`).join('')}` : '')
          + (ytr.length ? `<div class="s" style="color:var(--muted);font-size:13px;margin:6px 0">Da YouTube</div>${ytr.map((r) => `<div class="card res">${r.thumb ? `<img src="${esc(r.thumb)}" alt="">` : ''}<div style="flex:1;min-width:0"><div class="t">${esc(r.title)}</div><div class="s">${esc(r.channel || '')}${r.duration ? ' · ' + fmtDur(r.duration) : ''}</div></div><button class="btn sm primary" data-my="${esc(r.id)}" data-ti="${esc(r.title)}">＋</button></div>`).join('')}` : '')
          || '<p class="sub">Niente trovato.</p>';
      };
      $('#ms').onclick = mgo; $('#mq').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); mgo(); } };
      $('#mresults').onclick = async (e) => {
        const b = e.target.closest('[data-ml],[data-my]'); if (!b) return;
        b.disabled = true;
        const r = await act(b.dataset.ml ? { t: 'music_req', sid: b.dataset.ml } : { t: 'music_req', vid: b.dataset.my, title: b.dataset.ti });
        if (r && r.t !== 'error') b.textContent = '✓'; else b.disabled = false;
      };
    });
    const ML = { pending: ['warn', 'da approvare'], rejected: ['err', 'rifiutata'], failed: ['err', 'non trovata'], played: ['', 'suonata'], now: ['ok', '▶ adesso'] };
    put($('#mmine'), (S.my_music || []).slice().reverse().map((r) => {
      const [cls, lbl] = r.status === 'queued' ? ['ok', r.ahead <= 1 ? 'è la prossima' : `tra ${r.ahead - 1}`] : (ML[r.status] || ['', r.status]);
      return `<div class="card row"><div class="grow">🎵 ${esc(r.title)}</div><span class="pill ${cls}">${lbl}</span></div>`;
    }).join(''));
    put($('#vmine'), (S.my_vreqs || []).slice().reverse().map((r) => `<div class="card row"><div class="grow">🎬 ${esc(r.title)}</div>
      <span class="pill ${r.status === 'approved' ? 'ok' : r.status === 'pending' ? 'warn' : 'err'}">${{ approved: 'approvato', rejected: 'rifiutato', pending: 'in attesa', failed: 'non scaricato' }[r.status] || r.status}</span></div>`).join('') || '<p class="sub">Nessuna proposta ancora.</p>');
  }

  function vScaletta() {
    const now = S.now && S.now.title ? `<div class="card"><span class="pill ok">ORA</span> <b>${esc(S.now.title)}</b> ${S.now.artist ? '· ' + esc(S.now.artist) : ''}</div>` : '';
    if (built !== 'scaletta') $('#view')._h = null;
    put($('#view'), `<h2>Scaletta</h2>${now}` + (S.setlist.length ? S.setlist.map((x, i) => `<div class="card row"><b style="width:24px;color:var(--muted)">${i + 1}</b>
      <div class="grow"><div>${esc(x.title)}</div><div class="s" style="color:var(--muted);font-size:13px">${x.by ? 'scelto da ' + esc(x.by) : ''}</div></div></div>`).join('') : '<p class="sub">La scaletta è vuota: chiedi tu la prima canzone!</p>'));
    built = 'scaletta';
  }

  // ---------------------------------------------------------------- invio domande e immagini
  function vInvia() {
    if (shell('invia', `<h2>Prepara i giochi</h2><p class="sub">Quello che mandi passa dalla regia prima di finire in TV.</p>
      <div class="seg" id="seg"><button data-s="q" class="on">❓ Quiz</button><button data-s="i">🖼️ Immagine</button><button data-s="c">👉 Chi di noi?</button></div>
      <div id="fq" style="margin-top:14px">
        <label class="lbl">La domanda</label><textarea id="qq" maxlength="200" placeholder="Es. In che anno è nato mio fratello?"></textarea>
        <label class="lbl">Le risposte (tocca il pallino di quella giusta)</label>
        ${[0, 1, 2, 3].map((i) => `<div class="ansrow"><input type="radio" name="ok" value="${i}" ${i === 0 ? 'checked' : ''}><input id="a${i}" maxlength="80" placeholder="${i < 2 ? 'Risposta ' + (i + 1) : 'Risposta ' + (i + 1) + ' (facoltativa)'}"></div>`).join('')}
        <button class="btn primary block" id="sendq">Manda la domanda</button></div>
      <div id="fi" class="hidden" style="margin-top:14px">
        <label class="lbl">1. Scegli una foto</label><input type="file" id="file" accept="image/*">
        <img id="ipv" class="prev hidden" alt="">
        <label class="lbl">2. Cosa si vede? (la risposta giusta, la vede solo la regia)</label><input id="ians" maxlength="80" placeholder="Es. Il Colosseo">
        <button class="btn primary block" id="sendi" style="margin-top:12px">Manda l'immagine</button><div class="progress hidden" id="iprog"><i></i></div></div>
      <div id="fc" class="hidden" style="margin-top:14px"><label class="lbl">Completa la frase (la regia la approva prima del gioco)</label>
        <div class="row"><span style="white-space:nowrap;font-weight:700">Chi di noi…</span><input class="grow" id="cq" maxlength="140" placeholder="canterebbe sotto la doccia"></div>
        <button class="btn primary block" id="sendc" style="margin-top:12px">Manda la frase</button></div>
      <h3>Quello che hai mandato</h3><div id="sent"></div>`, bindInvia)) { /* */ }
    const items = [...(S.my_questions || []).map((x) => ['❓', x.q, x.status]), ...(S.my_images || []).map((x) => ['🖼️', x.answer, x.status]), ...(S.my_chi || []).map((x) => ['👉', 'Chi di noi ' + x.text + '?', x.status])];
    put($('#sent'), items.map(([ic, t, st]) => `<div class="card row"><span>${ic}</span><div class="grow">${esc(t)}</div><span class="pill ${st === 'approved' || st === 'used' ? 'ok' : st === 'rejected' ? 'err' : 'warn'}">${{ approved: 'approvata', used: 'giocata', rejected: 'rifiutata', pending: 'in attesa' }[st]}</span></div>`).join('') || '<p class="sub">Ancora niente.</p>');
  }
  function bindInvia() {
    $('#seg').onclick = (e) => {
      const s = e.target.dataset.s; if (!s) return;
      $('#seg').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.s === s));
      $('#fq').classList.toggle('hidden', s !== 'q'); $('#fi').classList.toggle('hidden', s !== 'i'); $('#fc').classList.toggle('hidden', s !== 'c');
    };
    $('#sendc').onclick = async () => { const r = await act({ t: 'chi_propose', text: $('#cq').value }); if (r && r.t === 'ok') $('#cq').value = ''; };
    $('#sendq').onclick = async () => {
      const answers = [0, 1, 2, 3].map((i) => $('#a' + i).value.trim());
      const ok = +document.querySelector('input[name=ok]:checked').value;
      if (!answers[ok]) return toast('La risposta giusta è vuota', true);
      const filled = answers.map((a, i) => [a, i]).filter(([a]) => a);
      const r = await act({ t: 'quiz_submit', q: $('#qq').value, answers: filled.map((x) => x[0]), correct: filled.findIndex((x) => x[1] === ok) });
      if (r && r.t === 'ok') { $('#qq').value = ''; [0, 1, 2, 3].forEach((i) => ($('#a' + i).value = '')); }
    };
    let picked = null;
    $('#file').onchange = () => {
      picked = $('#file').files[0] || null;
      const pv = $('#ipv');
      if (picked) { pv.src = URL.createObjectURL(picked); pv.classList.remove('hidden'); pv.onerror = () => pv.classList.add('hidden'); }
    };
    $('#sendi').onclick = async () => {
      if (!picked) return toast('Scegli prima una foto', true);
      const ans = $('#ians').value.trim();
      if (!ans) return toast('Scrivi cosa si vede', true);
      $('#sendi').disabled = true;
      try {
        const body = await shrink(picked);
        await upload(body, ans);
        toast('Immagine inviata alla regia');
        picked = null; $('#file').value = ''; $('#ians').value = ''; $('#ipv').classList.add('hidden');
      } catch (e) { toast(e.message || 'Invio non riuscito', true); }
      $('#sendi').disabled = false; $('#iprog').classList.add('hidden');
    };
  }
  // Rimpicciolisce la foto sul telefono (piu' veloce da mandare). Se il browser non sa leggerla
  // (es. HEIC), manda l'originale e la converte il PC: per l'utente non cambia nulla.
  async function shrink(file) {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const s = Math.min(1, 1920 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
      if (blob && blob.size > 1000) return blob.size < file.size || !/jpe?g/i.test(file.type) ? blob : file;
    } catch { /* formato non leggibile dal browser */ }
    if (file.size > 30 * 1024 * 1024) throw new Error('Foto troppo grande');
    return file;
  }
  function upload(blob, answer) {
    return new Promise((res, rej) => {
      const x = new XMLHttpRequest();
      x.open('POST', '/api/image');
      x.setRequestHeader('X-Room', K);
      if (sid) x.setRequestHeader('X-Session', sid);
      if (rk) x.setRequestHeader('X-Regia', rk);
      x.setRequestHeader('X-Answer', encodeURIComponent(answer));
      const pr = $('#iprog'); pr.classList.remove('hidden');
      x.upload.onprogress = (e) => { if (e.lengthComputable) pr.firstElementChild.style.width = (e.loaded / e.total * 100) + '%'; };
      x.onload = () => { let d = {}; try { d = JSON.parse(x.responseText); } catch { /* */ } x.status === 200 ? res(d) : rej(new Error(d.error || 'Invio non riuscito')); };
      x.onerror = () => rej(new Error('Connessione persa'));
      x.send(blob);
    });
  }

  // ---------------------------------------------------------------- quiz (giocatore)
  function boardHtml(rows) {
    return `<div class="board">${(rows || []).map((r, i) => `<div class="r ${S.me && r.id === S.me.id ? 'me' : ''}"><span class="n">${i + 1}</span><span class="c" style="background:${esc(r.color)}"></span>${esc(r.nick)}<span class="p">${r.points}</span></div>`).join('') || '<p class="sub">Ancora nessun punto.</p>'}</div>`;
  }
  function vQuiz() {
    const q = S.quiz; built = 'quiz';
    const V = $('#view');
    if (!q || q.phase === 'lobby') { put(V, `<div class="center"><div class="big-emoji">❓</div><h2>Quiz in arrivo!</h2><p class="sub">Guarda la TV: la regia sta per iniziare.</p></div>`); return; }
    if (q.phase === 'question') {
      const ans = q.answers.map((a, i) => `<button class="ans c${i} ${q.my_choice != null && q.my_choice !== i ? 'dim' : ''} ${q.my_choice === i ? 'pick' : ''}" data-i="${i}" ${q.my_choice != null || !q.can_answer ? 'disabled' : ''}><b>${LETTERS[i]}</b>${esc(a)}</button>`).join('');
      const changed = put(V, `<div class="timer"><i></i></div><div class="sub" style="color:var(--muted)">Domanda ${q.idx + 1} di ${q.total}${q.cat ? ' · ' + esc(q.cat) : ''}</div>
        <div class="qtext">${esc(q.q)}</div>${q.img ? '<p class="sub">👀 Guarda l\'immagine sulla TV</p>' : ''}
        ${!q.can_answer ? '<p class="sub">Questa domanda l\'hai scritta tu: goditi lo spettacolo!</p>' : ''}
        <div class="answers ${q.tf ? 'tf' : ''}">${ans}</div>${q.my_choice != null ? '<p class="sub" style="text-align:center;margin-top:14px">Risposta inviata! ⏳</p>' : ''}`);
      $('.timer i', V).style.width = `${(q.left / q.timer) * 100}%`;
      if (changed) V.querySelectorAll('.ans').forEach((b) => (b.onclick = () => { b.classList.add('pick'); act({ t: 'answer', idx: q.idx, choice: +b.dataset.i }); }));
      return;
    }
    if (q.phase === 'reveal') {
      const right = q.my_choice === q.correct;
      if (put(V, `<div class="center" style="min-height:40dvh">${q.my_choice == null ? '<div class="big-emoji">⌛</div><div class="result">Tempo scaduto</div>' : right ? `<div class="big-emoji">🎉</div><div class="result">Giusto! +${q.my_gain}</div>` : '<div class="big-emoji">😬</div><div class="result">Sbagliato</div>'}
        <p>Risposta giusta: <b>${esc(q.answers[q.correct])}</b></p><button class="link" id="flag">Segnala un errore nella domanda</button></div>${boardHtml(q.board)}`)) $('#flag').onclick = () => act({ t: 'flag' });
      return;
    }
    put(V, `<h2>${q.phase === 'end' ? '🏆 Classifica finale' : 'Classifica'}</h2>${boardHtml(q.board)}`);
  }

  // ---------------------------------------------------------------- indovina l'immagine (giocatore)
  function vImmagine() {
    const g = S.image; built = 'immagine';
    const V = $('#view');
    if (!g) { put(V, `<div class="center"><div class="big-emoji">🖼️</div><h2>Indovina l'immagine</h2><p class="sub">Guarda la TV: quando pensi di sapere cos'è, prenotati!</p></div>`); return; }
    if (g.phase === 'reveal') {
      put(V, `<div class="center" style="min-height:40dvh"><div class="big-emoji">${g.winner ? '🎉' : '👀'}</div><h2>${esc(g.answer || '')}</h2>
        <p class="sub">${g.winner ? `Ha indovinato ${esc(g.winner)} (+${g.points})` : 'Nessuno ha indovinato'}${g.uploader ? ' · foto di ' + esc(g.uploader) : ''}</p></div>${boardHtml(g.board)}`);
      return;
    }
    const msg = g.mine ? 'È la tua immagine: non puoi prenotarti' : g.locked_me ? 'Hai sbagliato: aspetta il prossimo round' : g.my_pos ? (g.my_pos === 1 ? '🎙️ Tocca a te: di\' la risposta ad alta voce!' : `Sei in coda: posizione ${g.my_pos}`) : `Scatto ${g.step} di ${g.steps}`;
    if (put(V, `<div class="center" style="min-height:70dvh;gap:24px"><h2>${esc(msg)}</h2>
      <button class="buzz" id="buzz" ${g.mine || g.locked_me || g.my_pos ? 'disabled' : ''}>PRENOTO!</button>
      <p class="sub">In coda: ${g.queue.map((x) => esc(x.nick)).join(', ') || 'nessuno'}</p></div>`)) $('#buzz').onclick = () => { navigator.vibrate && navigator.vibrate(60); act({ t: 'buzz' }); };
  }

  // ================================================================ GIOCHI DELLA FESTA (telefono)
  const GCOL = ['c0', 'c1', 'c2', 'c3'];
  const timerBar = (g) => (g.left != null && g.total ? `<div class="timer"><i style="width:${(g.left / g.total) * 100}%"></i></div>` : '');
  function gHead(g) { return `<div class="sub" style="color:var(--muted)">${g.emoji} ${esc(g.title)}${g.rounds ? ` · ${g.round} di ${g.rounds}` : ''}</div>`; }
  function vGioco() {
    const g = S.game; built = 'gioco';
    const V = $('#view');
    if (!g) return put(V, `<div class="center"><div class="big-emoji">🎲</div><h2>Un gioco sta per iniziare</h2><p class="sub">Guarda lo schermo grande!</p></div>`);
    if (g.phase === 'lobby') return put(V, `<div class="center"><div class="big-emoji">${g.emoji}</div><h2>${esc(g.title)}</h2><p class="sub">Si gioca dal telefono: guarda lo schermo, la regia sta per iniziare.</p>${g.my_points ? `<p>Hai ${g.my_points} punti</p>` : ''}</div>`);
    if (g.phase === 'board' || g.phase === 'end') {
      const pos = (g.board || []).findIndex((r) => S.me && r.id === S.me.id);
      return put(V, `<h2>${g.phase === 'end' ? '🏆 Classifica finale' : 'Classifica'}</h2>${g.phase === 'end' && pos >= 0 && pos < 3 ? `<div class="center" style="min-height:0;margin:10px 0"><div class="big-emoji">${['🥇', '🥈', '🥉'][pos]}</div></div>` : ''}${g.survivors ? `<p class="sub">Sopravvissuti: ${g.survivors.map((x) => esc(x.nick)).join(', ') || 'nessuno'}</p>` : ''}${boardHtml(g.board)}`);
    }
    const fn = { continua: gContinua, canzone: gCanzone, testo: gTesto, disegna: gDisegna, impostore: gImpostore, chidinoi: gChi, sondaggio: gSondaggio, piuomeno: gPiu, tombola: gTombola, anno: gAnno }[g.id];
    if (fn) fn(g, V);
    const bar = $('.timer i', V);
    if (bar && g.left != null && g.total) bar.style.width = `${(g.left / g.total) * 100}%`;
  }
  // campo di testo che resta in piedi mentre arrivano aggiornamenti
  function textBox(V, key, label, ph, btn, onSend, max = 60) {
    if (V._tb !== key || !$('#gt', V)) {
      V._h = null;
      V.innerHTML = `<div id="gtop"></div><div class="row" style="margin-top:12px"><input class="grow" id="gt" maxlength="${max}" placeholder="${esc(ph)}" autocomplete="off" autocapitalize="off" enterkeyhint="send"><button class="btn primary" id="gs">${btn}</button></div><div id="gbot"></div>`;
      V._tb = key;
      const go = () => { const v = $('#gt').value.trim(); if (!v) return; onSend(v); };
      $('#gs').onclick = go;
      $('#gt').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
    }
  }
  function resultBig(ok, gain, extra = '') {
    return `<div class="center" style="min-height:30dvh"><div class="big-emoji">${ok ? '🎉' : '😬'}</div><div class="result">${ok ? `Bravo! +${gain || 0}` : 'Niente punti stavolta'}</div>${extra}</div>`;
  }

  function gContinua(g, V) {
    V._tb = null;
    const who = g.singer ? `<b style="color:${esc(g.singer.color)}">${esc(g.singer.nick)}</b>` : '';
    const song = `<div class="center" style="min-height:0;margin:10px 0"><h2 style="margin:0">${esc(g.song.title)}</h2><p class="sub" style="margin:4px 0 0">${esc(g.song.artist)}</p></div>`;
    let h = '';
    if (g.phase === 'pick') {
      h = g.singer ? `${song}<div class="center" style="min-height:30dvh"><div class="big-emoji">🎤</div><h2>Canta ${who}!</h2></div>`
        : `${timerBar(g)}${song}<button class="btn primary block" id="vado" style="font-size:26px;padding:28px 10px;margin-top:20px">🙋 Vado io!</button><p class="sub" style="text-align:center">Il primo che preme va al microfono</p>`;
    } else if (g.phase === 'sing' || g.phase === 'solo') {
      h = g.me_singer
        ? `<div class="center" style="min-height:45dvh"><div class="big-emoji">${g.phase === 'sing' ? '🎤' : '🔥'}</div><h2>${g.phase === 'sing' ? 'Tocca a te! Canta guardando lo schermo' : 'Ora vai avanti da solo!'}</h2></div>`
        : `<div class="center" style="min-height:45dvh"><div class="big-emoji">👂</div><h2>${g.phase === 'sing' ? 'Sta cantando' : 'Ora continua da solo'} ${who}</h2><p class="sub">Ascolta bene: tra poco si vota!</p></div>`;
    } else if (g.phase === 'vote') {
      if (g.me_singer) h = `<div class="center" style="min-height:45dvh"><div class="big-emoji">🤞</div><h2>Il pubblico sta votando…</h2></div>`;
      else if (g.my_vote != null) h = `<div class="center" style="min-height:45dvh"><div class="big-emoji">${g.my_vote ? '👍' : '👎'}</div><h2>Voto inviato</h2><p class="sub">${g.voted} / ${g.voters} hanno votato</p></div>`;
      else h = `${timerBar(g)}<h2 style="text-align:center">Ce l'ha fatta ${who}?</h2><div class="answers"><button class="ans c3" data-ok="1" style="min-height:22dvh;font-size:30px">👍<small style="display:block;font-size:16px">Sì, bravo!</small></button><button class="ans c0" data-ok="0" style="min-height:22dvh;font-size:30px">👎<small style="display:block;font-size:16px">No…</small></button></div>`;
    } else if (g.phase === 'reveal') {
      h = `<div class="center" style="min-height:45dvh"><div class="big-emoji">${g.won ? '🏆' : '🙈'}</div><h2>${g.won ? `${who} ce l'ha fatta!` : `${who} non ce l'ha fatta`}</h2><p class="sub">👍 ${g.yes} · 👎 ${g.no}</p>${g.my_gain ? `<p class="pill ok">+${g.my_gain} punti</p>` : ''}</div>`;
    }
    if (put(V, `${gHead(g)}${h}`)) {
      const b = $('#vado'); if (b) b.onclick = () => { b.disabled = true; act({ t: 'game', a: 'act', what: 'vado' }); };
      V.querySelectorAll('[data-ok]').forEach((x) => (x.onclick = () => act({ t: 'game', a: 'act', what: 'vote', ok: x.dataset.ok === '1' })));
    }
  }

  function gCanzone(g, V) {
    if (g.phase === 'listen') {
      if (g.modo === 'scelte') {
        V._tb = null;
        const mine = g.my_answer;
        if (put(V, `${timerBar(g)}${gHead(g)}<div class="qtext">🎧 Che canzone è?</div><div class="answers">${g.options.map((o, i) => `<button class="ans ${GCOL[i]} ${mine != null && mine !== i ? 'dim' : ''} ${mine === i ? 'pick' : ''}" data-i="${i}" ${mine != null ? 'disabled' : ''}><b>${LETTERS[i]}</b>${esc(o.title)}<small style="display:block;opacity:.75;font-weight:500">${esc(o.artist)}</small></button>`).join('')}</div>${mine != null ? '<p class="sub" style="text-align:center">Risposta inviata ⏳</p>' : ''}`))
          V.querySelectorAll('.ans').forEach((b) => (b.onclick = () => { b.classList.add('pick'); act({ t: 'game', a: 'act', choice: +b.dataset.i }); }));
        return;
      }
      if (g.my_answer) { V._tb = null; return put(V, `${gHead(g)}<div class="center" style="min-height:40dvh"><div class="big-emoji">✅</div><h2>Indovinata!</h2><p class="sub">Aspetta gli altri…</p></div>`); }
      textBox(V, 'canzone' + g.round, '', 'Titolo della canzone', 'Invia', (v) => act({ t: 'game', a: 'act', text: v }).then((r) => { if (r && r.t === 'ok') $('#gt').value = ''; }));
      put($('#gtop'), `${timerBar(g)}${gHead(g)}<div class="qtext">🎧 Scrivi il titolo appena lo riconosci!</div>`);
      return;
    }
    V._tb = null;
    const ok = !!g.my_gain;
    put(V, `${resultBig(ok, g.my_gain, `<h2 style="margin:8px 0 0">${esc(g.song.title)}</h2><p class="sub">${esc(g.song.artist)}${g.first ? ` · primo: ${esc(g.first.nick)}` : ''}</p>`)}${boardHtml(g.board)}`);
  }

  function gTesto(g, V) {
    const blanks = g.blanks.map((n) => '_'.repeat(Math.min(12, n))).join(' ');
    if (g.phase === 'reveal') {
      V._tb = null;
      return put(V, `${gHead(g)}<div class="card"><div class="s" style="color:var(--muted)">${esc(g.song.title)} · ${esc(g.song.artist)}</div><div style="font-size:19px;margin-top:6px">${esc(g.shown)} <b style="color:#ffd23f">${esc(g.hidden)}</b></div></div>
        ${g.my_pct != null ? `<div class="center" style="min-height:0;margin:14px 0"><div class="big-emoji">${g.my_pct === 100 ? '🎯' : g.my_pct ? '👍' : '🙈'}</div><div class="result">${g.my_pct}% · +${g.my_gain || 0}</div></div>` : ''}${boardHtml(g.board)}`);
    }
    textBox(V, 'testo' + g.round, '', 'Le parole che mancano', g.my_text ? 'Correggi' : 'Invia', (v) => act({ t: 'game', a: 'act', text: v }, 'Inviata: puoi ancora correggere'), 160);
    put($('#gtop'), `${timerBar(g)}${gHead(g)}<div class="card lyr"><div class="s">${esc(g.song.title)} · ${esc(g.song.artist)}</div>${g.context.map((l) => `<div class="ctx">${esc(l)}</div>`).join('')}<div class="tgt">${esc(g.shown)} <b>${blanks}</b></div></div>
      <p class="sub">${g.phase === 'listen' ? '🎧 Ascolta… quando la musica si ferma, scrivi come continua!' : `✍️ Mancano ${g.blanks.length} parole`}</p>`);
    put($('#gbot'), g.my_text ? `<p class="sub">La tua risposta: <b>${esc(g.my_text)}</b></p>` : '');
  }

  function gDisegna(g, V) {
    if (g.i_draw) return vDraw(g, V);
    V._tb = g.phase === 'draw' && !g.my_ok ? V._tb : null;
    if (g.phase === 'pass' || g.phase === 'choose') {
      const meDraw = S.me && g.drawer.id === S.me.id;
      return put(V, `${gHead(g)}<div class="center" style="min-height:60dvh"><div class="big-emoji">🎨</div><h2>${meDraw ? (g.device === 'lavagna' ? 'Tocca a te! Prendi la lavagna' : 'Tocca a te!') : `Disegna ${esc(g.drawer.nick)}`}</h2><p class="sub">${meDraw ? 'Scegli la parola e disegna: niente lettere o numeri!' : 'Preparati a indovinare…'}</p></div>`);
    }
    if (g.phase === 'draw') {
      if (S.me && g.drawer.id === S.me.id) return put(V, `${gHead(g)}<div class="center" style="min-height:60dvh"><div class="big-emoji">🖍️</div><h2>Stai disegnando sulla lavagna</h2></div>`);
      if (g.my_ok) return put(V, `${timerBar(g)}${gHead(g)}<div class="center" style="min-height:50dvh"><div class="big-emoji">✅</div><h2>Indovinato!</h2><p class="sub">Era <b>${esc(g.word || g.mask)}</b>… shhh! +${g.my_gain || 0}</p></div>`);
      textBox(V, 'dis' + g.round, '', 'Cosa sta disegnando?', 'Prova', (v) => act({ t: 'game', a: 'act', what: 'guess', text: v }).then(() => { $('#gt').value = ''; $('#gt').focus(); }));
      put($('#gtop'), `${timerBar(g)}${gHead(g)}<div class="mask">${esc(g.mask || '').split('').map((ch) => (ch === ' ' ? '<i class="sp"></i>' : `<i>${ch === '_' ? '' : esc(ch)}</i>`)).join('')}</div><p class="sub" style="text-align:center">Disegna ${esc(g.drawer.nick)} · guarda lo schermo</p>`);
      put($('#gbot'), g.guessed.length ? `<p class="sub">Già indovinato: ${g.guessed.map((x) => esc(x.nick)).join(', ')}</p>` : '');
      return;
    }
    put(V, `${gHead(g)}${resultBig(!!g.my_gain, g.my_gain, `<p>Era: <b>${esc(g.word)}</b></p>`)}${boardHtml(g.board)}`);
  }

  function gImpostore(g, V) {
    V._tb = g.phase === 'lastchance' && g.i_imp ? V._tb : null;
    const card = g.card;
    const cardHtml = card ? `<div class="icard" id="icard"><div class="cover">👆 Tieni premuto per vedere<br><small>(non farla vedere a nessuno!)</small></div><div class="face">${card.impostor ? `<div class="big-emoji">🕵️</div><h2>Sei l'impostore!</h2><p>${card.cat ? `Categoria: <b>${esc(card.cat)}</b>` : ''}</p><p class="sub">Ascolta gli altri e bluffa…</p>` : `<div class="s">La parola è</div><h1>${esc(card.word)}</h1>${card.cat ? `<p class="sub">Categoria: ${esc(card.cat)}</p>` : ''}`}</div></div>` : '<p class="sub">Questa partita la guardi da fuori 👀</p>';
    const bindCard = () => { const c = $('#icard'); if (!c) return; const on = (e) => { e.preventDefault(); c.classList.add('open'); }; const off = () => c.classList.remove('open'); c.onpointerdown = on; c.onpointerup = off; c.onpointerleave = off; c.onpointercancel = off; c.oncontextmenu = (e) => e.preventDefault(); };
    if (g.phase === 'cards') {
      if (put(V, `${gHead(g)}<h2>La tua carta</h2>${cardHtml}${card ? `<button class="btn ${g.i_seen ? '' : 'primary'} block" id="seen" ${g.i_seen ? 'disabled' : ''}>${g.i_seen ? `Fatto ✓ (${g.seen}/${g.players.length})` : 'Ho visto ✓'}</button>` : ''}`)) {
        bindCard(); if ($('#seen')) $('#seen').onclick = () => act({ t: 'game', a: 'act', what: 'seen' });
      }
      return;
    }
    if (g.phase === 'discuss') {
      if (put(V, `${timerBar(g)}${gHead(g)}<h2>🗣️ Un indizio a testa</h2><p class="sub">Una parola o una frase sulla tua parola, senza dirla! In quest'ordine:</p><div class="chips">${g.speak.map((p, i) => `<span class="chip">${i + 1}. ${esc(p.nick)}</span>`).join('')}</div><h3>La tua carta</h3>${cardHtml}`)) bindCard();
      return;
    }
    if (g.phase === 'vote') {
      if (!card) return put(V, `${timerBar(g)}${gHead(g)}<div class="center"><h2>Si vota…</h2></div>`);
      if (put(V, `${timerBar(g)}${gHead(g)}<h2>🗳️ Chi è l'impostore?</h2><div class="pgrid">${g.players.filter((p) => !S.me || p.id !== S.me.id).map((p) => `<button class="pbtn ${g.my_vote === p.id ? 'on' : ''}" data-p="${esc(p.id)}"><i style="background:${esc(p.color)}"></i>${esc(p.nick)}</button>`).join('')}</div><p class="sub">Voti: ${g.voted}/${g.players.length}${g.my_vote ? ' · puoi cambiare idea finché il tempo non scade' : ''}</p>`))
        V.querySelectorAll('[data-p]').forEach((b) => (b.onclick = () => act({ t: 'game', a: 'act', what: 'vote', target: b.dataset.p })));
      return;
    }
    if (g.phase === 'lastchance') {
      if (g.i_imp) {
        textBox(V, 'imp' + g.round, '', 'Qual era la parola?', 'Indovina', (v) => act({ t: 'game', a: 'act', what: 'guess', text: v }), 60);
        put($('#gtop'), `${timerBar(g)}${gHead(g)}<div class="center" style="min-height:0"><div class="big-emoji">😱</div><h2>Ti hanno scoperto!</h2><p class="sub">Ultima possibilità: indovina la parola degli altri e vinci lo stesso.</p></div>`);
        return;
      }
      return put(V, `${timerBar(g)}${gHead(g)}<div class="center"><div class="big-emoji">🫣</div><h2>${g.accused ? esc(g.accused.nick) : 'L\'impostore'} prova a indovinare la parola…</h2></div>`);
    }
    const imps = (g.imps || []).map((x) => esc(x.nick)).join(' e ');
    const meImp = S.me && (g.imps || []).some((x) => x.id === S.me.id);
    put(V, `${gHead(g)}<div class="center" style="min-height:30dvh"><div class="big-emoji">${g.caught && !g.guess_ok ? '🚓' : '🕵️'}</div><h2>${g.caught ? (g.guess_ok ? `${imps} scoperto, ma ha indovinato la parola!` : `Preso! Era ${imps}`) : `L'impostore era ${imps}: l'ha fatta franca!`}</h2>
      <p>Parola: <b>${esc(g.word)}</b>${g.alt ? ` · quella dell'infiltrato: <b>${esc(g.alt)}</b>` : ''}</p>${meImp ? '<p class="sub">(eri tu 😏)</p>' : ''}${g.my_gain ? `<div class="result">+${g.my_gain}</div>` : ''}</div>${boardHtml(g.board)}`);
  }

  function gChi(g, V) {
    if (g.phase === 'vote') {
      if (put(V, `${timerBar(g)}${gHead(g)}<div class="qtext">Chi di noi ${esc(g.q)}?</div><div class="pgrid">${g.players.map((p) => `<button class="pbtn ${g.my_vote === p.id ? 'on' : ''}" data-p="${esc(p.id)}"><i style="background:${esc(p.color)}"></i>${esc(p.nick)}${S.me && p.id === S.me.id ? ' (io)' : ''}</button>`).join('')}</div><p class="sub">Voti: ${g.voted}/${g.total_players}${g.author ? ` · frase di ${esc(g.author)}` : ''}</p>`))
        V.querySelectorAll('[data-p]').forEach((b) => (b.onclick = () => act({ t: 'game', a: 'act', target: b.dataset.p })));
      return;
    }
    const w = (g.winners || []).map((x) => esc(x.nick)).join(' e ');
    const me = S.me && (g.result || []).find((r) => r.id === S.me.id);
    put(V, `${gHead(g)}<div class="qtext">Chi di noi ${esc(g.q)}?</div><div class="center" style="min-height:0;margin:10px 0"><div class="big-emoji">👑</div><h2>${w || 'Nessun voto'}</h2>${me ? `<p class="sub">Tu hai preso ${me.n} vot${me.n === 1 ? 'o' : 'i'}</p>` : ''}${g.my_gain ? `<div class="result">+${g.my_gain}: hai pensato come il gruppo!</div>` : ''}</div>${boardHtml(g.board)}`);
  }

  function gSondaggio(g, V) {
    if (g.phase === 'answer') {
      if (g.my_text) { V._tb = null; return put(V, `${timerBar(g)}${gHead(g)}<div class="qtext">${esc(g.q)}</div><div class="center" style="min-height:30dvh"><div class="big-emoji">📨</div><h2>«${esc(g.my_text)}»</h2><p class="sub">Risposte ${g.answered}/${g.players}: guarda lo schermo!</p></div>`); }
      textBox(V, 'son' + g.round, '', 'La prima cosa che ti viene in mente', 'Invia', (v) => act({ t: 'game', a: 'act', text: v }), 40);
      put($('#gtop'), `${timerBar(g)}${gHead(g)}<div class="qtext">${esc(g.q)}</div><p class="sub">Vince chi risponde come la maggioranza!</p>`);
      return;
    }
    V._tb = null;
    put(V, `${gHead(g)}<div class="qtext">${esc(g.q)}</div>${g.all_shown ? `<div class="center" style="min-height:0;margin:10px 0">${g.my_group ? `<div class="big-emoji">${g.my_group >= 2 ? '🤝' : '🦄'}</div><h2>${g.my_group >= 2 ? `Come te altre ${g.my_group - 1} persone!` : 'Risposta unica: sei un originale!'}</h2>` : ''}</div>` : '<div class="center" style="min-height:30dvh"><div class="big-emoji">👀</div><h2>Guarda lo schermo!</h2></div>'}${g.board ? boardHtml(g.board) : ''}`);
  }

  function gPiu(g, V) {
    const n = (x) => Number(x).toLocaleString('it-IT');
    if (g.phase === 'question') {
      if (g.i_out) return put(V, `${gHead(g)}<div class="center"><div class="big-emoji">😵</div><h2>Sei fuori</h2><p class="sub">Fai il tifo per gli altri!</p></div>`);
      if (put(V, `${timerBar(g)}${gHead(g)}<div class="qtext">${esc(g.q)}</div><div class="pm-ref">Più o meno di <b>${n(g.ref)}</b> ${esc(g.unit || '')}?</div>
        <div class="pm"><button class="up ${g.my_choice === 'piu' ? 'pick' : g.my_choice ? 'dim' : ''}" data-c="piu" ${g.my_choice ? 'disabled' : ''}>⬆<br>DI PIÙ</button><button class="down ${g.my_choice === 'meno' ? 'pick' : g.my_choice ? 'dim' : ''}" data-c="meno" ${g.my_choice ? 'disabled' : ''}>⬇<br>DI MENO</button></div>`))
        V.querySelectorAll('[data-c]').forEach((b) => (b.onclick = () => { navigator.vibrate && navigator.vibrate(40); act({ t: 'game', a: 'act', choice: b.dataset.c }); }));
      return;
    }
    const right = g.my_choice === g.good;
    const outMe = S.me && (g.out || []).some((x) => x.id === S.me.id);
    put(V, `${gHead(g)}<div class="qtext">${esc(g.q)}</div><div class="pm-ref">Risposta: <b>${n(g.val)}</b> ${esc(g.unit || '')}</div>${g.i_out ? '' : resultBig(right, g.my_gain, outMe ? '<p class="sub">Sei eliminato 😵</p>' : g.saved ? '<p class="sub">Tutti sbagliato: nessuno esce!</p>' : '')}${boardHtml(g.board)}`);
  }

  // ---------------------------------------------------------------- Tombola
  const PRIZE_L = { ambo: 'Ambo', terno: 'Terno', quaterna: 'Quaterna', cinquina: 'Cinquina', tombola: 'TOMBOLA' };
  function gTombola(g, V) {
    V._tb = null;
    const got = new Set(g.drawn || []);
    const lp = g.last_prize;
    const banner = lp ? `<div class="tb-prize">🏅 ${PRIZE_L[lp.prize]}! ${lp.who.length ? lp.who.map((p) => `<b style="color:${esc(p.color)}">${esc(p.nick)}</b>`).join(', ') : ''}</div>` : '';
    const head = `${banner}<div class="tb-last"><div class="tb-ball">${g.last || '–'}</div><div class="tb-smo">${esc(g.smorfia || 'Si parte!')}</div></div>
      ${g.next_prize ? `<p class="sub" style="text-align:center">Si gioca per: <b>${PRIZE_L[g.next_prize]}</b> · estratti ${got.size} / 90</p>` : ''}`;
    let body = '';
    if (g.digital && g.cards) {
      body = g.cards.map((cd) => `<div class="tb-card">${cd.map((r) => r.map((n) => `<i class="${n ? (got.has(n) ? 'hit' : 'n') : 'e'}">${n || ''}</i>`).join('')).join('')}</div>`).join('');
      if (g.my_points) body += `<p class="sub" style="text-align:center">I tuoi punti: <b>${g.my_points}</b></p>`;
    } else {
      body = `<div class="tb-mini">${Array.from({ length: 90 }, (_, i) => `<i class="${got.has(i + 1) ? 'hit' : ''}">${i + 1}</i>`).join('')}</div>`;
    }
    put(V, `${gHead(g)}${head}${body}`);
  }

  // ---------------------------------------------------------------- Indovina l'anno
  function gAnno(g, V) {
    const it = g.item || {};
    const what = it.kind === 'canzone'
      ? (g.phase === 'reveal' ? `<div class="card"><b>${esc(it.title)}</b><div class="s" style="color:var(--muted)">${esc(it.artist)}</div></div>` : '<div class="center" style="min-height:0;margin:10px 0"><div class="big-emoji">🎧</div><h2>Di che anno è questa canzone?</h2></div>')
      : `<div class="center" style="min-height:0;margin:10px 0"><div class="big-emoji">${esc(it.emoji || '📅')}</div><h2>${esc(it.text || '')}</h2></div>`;
    if (g.phase === 'reveal') {
      V._tb = null;
      const me = (g.guesses || []).find((r) => S.me && r.id === S.me.id);
      return put(V, `${gHead(g)}${what}<div class="center" style="min-height:0"><div class="result" style="font-size:44px">${g.year}</div>
        ${me ? `<p class="sub">Tu: <b>${me.year}</b> · ${me.diff === 0 ? 'preciso! 🎯' : `${me.diff} anni di differenza`} · +${g.my_gain || 0}</p>` : ''}</div>${boardHtml(g.board)}`);
    }
    textBox(V, 'anno' + g.round, '', 'Es. 1985', g.my_year ? 'Cambia' : 'Invia', (v) => act({ t: 'game', a: 'act', year: v.replace(/\D/g, '') }, 'Inviato: puoi ancora cambiarlo'), 4);
    const gt = $('#gt'); if (gt && gt.inputMode !== 'numeric') { gt.inputMode = 'numeric'; gt.type = 'tel'; }
    put($('#gtop'), `${timerBar(g)}${gHead(g)}${what}<p class="sub">Scrivi l'anno: più ti avvicini, più punti!</p>`);
    put($('#gbot'), g.my_year ? `<p class="sub">Hai detto: <b>${g.my_year}</b> · ${g.answered} / ${g.players} hanno risposto</p>` : '');
  }

  // ---------------------------------------------------------------- lavagna da disegno (tablet o telefono di chi disegna)
  const PENS = ['#111111', '#e63946', '#f4a261', '#ffd60a', '#2a9d8f', '#1d4ed8', '#8b5cf6', '#ec4899', '#8d5524', '#ffffff'];
  const draw = { c: '#111111', w: 8, id: 0, strokes: [], buf: [], cur: null, round: -1 };
  function vLavagna() {
    const g = S.game;
    $('#tabs').classList.add('hidden');
    const V = $('#view');
    if (!g || g.id !== 'disegna' || ['lobby', 'board', 'end'].includes(g.phase)) {
      V._dr = null;
      return put(V, `<div class="center" style="min-height:80dvh"><div class="big-emoji">🖍️</div><h2>Questa è la lavagna</h2><p class="sub">Quando la regia avvia «Disegna e indovina» qui comparirà chi deve disegnare.</p>${g && g.board && g.phase !== 'lobby' ? boardHtml(g.board) : ''}</div>`);
    }
    vDraw(g, V);
  }
  function vDraw(g, V) {
    if (g.phase === 'pass') {
      V._dr = null;
      if (put(V, `<div class="center" style="min-height:80dvh"><div class="big-emoji">🫴</div><h2>${S.lavagna ? `Passa la lavagna a<br><span style="color:${esc(g.drawer.color)};font-size:40px">${esc(g.drawer.nick)}</span>` : 'Tocca a te disegnare!'}</h2><button class="btn primary block" id="dready" style="max-width:360px">${S.lavagna ? `Sono ${esc(g.drawer.nick)}: si parte!` : 'Sono pronto!'}</button></div>`))
        $('#dready').onclick = () => act({ t: 'game', a: 'act', what: 'ready' });
      return;
    }
    if (g.phase === 'choose') {
      V._dr = null;
      if (put(V, `${timerBar(g)}<div class="center" style="min-height:70dvh"><h2>Scegli cosa disegnare</h2><div class="wchoice">${(g.choices || []).map((w, i) => `<button class="btn block" data-i="${i}">${esc(w)}</button>`).join('')}</div><p class="sub">Gli altri non la vedono 🤫</p></div>`))
        V.querySelectorAll('[data-i]').forEach((b) => (b.onclick = () => act({ t: 'game', a: 'act', what: 'choose', i: +b.dataset.i })));
      return;
    }
    if (g.phase === 'reveal') {
      V._dr = null;
      return put(V, `<div class="center" style="min-height:80dvh"><div class="big-emoji">${g.guessed.length ? '🎉' : '🤷'}</div><h2>Era: ${esc(g.word)}</h2><p class="sub">${g.guessed.length ? `Hanno indovinato in ${g.guessed.length}` : 'Nessuno ha indovinato!'}</p><p class="sub">Aspetta la regia per il prossimo disegno.</p></div>`);
    }
    // ---- si disegna
    if (V._dr !== g.round) {
      V._dr = g.round; V._h = null;
      if (draw.round !== g.round) { draw.strokes = []; draw.round = g.round; }
      V.innerHTML = `<div class="dtop"><div><b id="dword"></b></div><div id="dtime"></div><div id="dguess"></div></div>
        <div class="dwrap"><canvas id="dcv"></canvas></div>
        <div class="dtools"><div class="pens">${PENS.map((c) => `<button data-c="${c}" style="background:${c}" class="${c === draw.c ? 'on' : ''}"></button>`).join('')}</div>
        <div class="sizes">${[4, 8, 16, 32].map((w) => `<button data-w="${w}" class="${w === draw.w ? 'on' : ''}"><i style="width:${Math.max(4, w / 1.4)}px;height:${Math.max(4, w / 1.4)}px"></i></button>`).join('')}<button data-u="1">↶</button><button data-x="1">🗑️</button></div></div>`;
      setupCanvas();
    }
    setText('#dword', `✏️ ${g.word || ''}`);
    setText('#dtime', g.left != null ? `⏱ ${Math.ceil(g.left)}s` : '');
    setText('#dguess', `✅ ${g.guessed.length}`);
  }
  function setupCanvas() {
    const cv = $('#dcv'), wrap = cv.parentElement, ctx = cv.getContext('2d');
    const fit = () => {
      const r = wrap.getBoundingClientRect();
      let w = r.width, h = w * 3 / 4;
      if (h > r.height) { h = r.height; w = h * 4 / 3; }
      const dpr = window.devicePixelRatio || 1;
      cv.style.width = w + 'px'; cv.style.height = h + 'px';
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      redraw();
    };
    const redraw = () => {
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
      for (const s of draw.strokes) paint(ctx, cv, s);
    };
    draw.redraw = redraw;
    new ResizeObserver(fit).observe(wrap);
    fit();
    const pos = (e) => { const r = cv.getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))]; };
    cv.onpointerdown = (e) => {
      e.preventDefault(); cv.setPointerCapture(e.pointerId);
      const [x, y] = pos(e);
      draw.cur = { id: ++draw.id, c: draw.c, w: draw.w, p: [x, y], done: 0 };
      draw.strokes.push(draw.cur);
      paint(ctx, cv, draw.cur);
      sendOp({ o: 's', id: draw.cur.id, c: draw.c, w: draw.w, p: [round4(x), round4(y)] });
    };
    cv.onpointermove = (e) => {
      if (!draw.cur) return;
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of evs) {
        const [x, y] = pos(ev);
        const p = draw.cur.p;
        if (Math.hypot(x - p[p.length - 2], y - p[p.length - 1]) < 0.002) continue;
        p.push(x, y); draw.buf.push(round4(x), round4(y));
      }
      paint(ctx, cv, draw.cur, true);
    };
    const up = () => { if (draw.cur) { flushDraw(); draw.cur = null; } };
    cv.onpointerup = up; cv.onpointercancel = up;
    $('.dtools').onclick = (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.c) { draw.c = b.dataset.c; if (draw.c === '#ffffff' && draw.w < 16) draw.w = 32; }
      if (b.dataset.w) draw.w = +b.dataset.w;
      if (b.dataset.u) { draw.strokes.pop(); redraw(); sendOp({ o: 'u' }); }
      if (b.dataset.x && confirm('Cancellare tutto il disegno?')) { draw.strokes = []; redraw(); sendOp({ o: 'x' }); }
      $('.dtools').querySelectorAll('[data-c]').forEach((x) => x.classList.toggle('on', x.dataset.c === draw.c));
      $('.dtools').querySelectorAll('[data-w]').forEach((x) => x.classList.toggle('on', +x.dataset.w === draw.w));
    };
  }
  const round4 = (v) => Math.round(v * 10000) / 10000;
  function paint(ctx, cv, s, lastOnly) {
    const p = s.p, W = cv.width, H = cv.height;
    ctx.strokeStyle = s.c; ctx.fillStyle = s.c; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.lineWidth = (s.w / 1000) * W;
    if (p.length === 2) { ctx.beginPath(); ctx.arc(p[0] * W, p[1] * H, ctx.lineWidth / 2, 0, 7); ctx.fill(); return; }
    ctx.beginPath();
    const from = lastOnly ? Math.max(0, (s.done || 0) - 2) : 0;     // solo il pezzo nuovo
    ctx.moveTo(p[from] * W, p[from + 1] * H);
    for (let i = from + 2; i < p.length; i += 2) ctx.lineTo(p[i] * W, p[i + 1] * H);
    ctx.stroke();
    s.done = p.length;
  }
  function sendOp(op) { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ t: 'draw', op })); }
  function flushDraw() {
    if (draw.cur && draw.buf.length) { sendOp({ o: 'p', id: draw.cur.id, p: draw.buf.splice(0, 400) }); }
  }
  setInterval(flushDraw, 50);

  // ---------------------------------------------------------------- REGIA: giochi della festa
  let gSel = null;
  function gamesRegia() {
    const P = $('#gpanel'); if (!P) return;
    const g = S.game, st = S.staff;
    if (!g || g.phase === 'end') {
      const cat = st.games || [];
      const html = `${g && g.phase === 'end' ? `<div class="card"><b>🏆 ${esc(g.title)}: finita!</b>${boardHtml((g.board || []).slice(0, 5))}</div>` : ''}
        <label class="row" style="margin:8px 0"><input type="checkbox" id="gsnd" ${st.game_sounds ? 'checked' : ''} style="width:22px;height:22px"> Suoni automatici (applausi, trombette…)</label>
        <p class="sub">Tocca un gioco per vedere le opzioni.</p>
        ${cat.map((x) => `<div class="card gcard ${gSel === x.id ? 'open' : ''}"><button class="ghead" data-g="${x.id}"><span class="ge">${x.emoji}</span><span><b>${esc(x.title)}</b><small>${esc(x.desc)}</small></span></button>
          ${gSel === x.id ? `<div class="gopts" data-gid="${x.id}">${x.options.map(optHtml).join('')}<div class="row" style="margin-top:12px"><button class="btn primary grow" data-go="${x.id}">▶ Avvia</button><button class="btn" data-save="${x.id}">💾 Salva</button></div></div>` : ''}</div>`).join('')}`;
      if (put(P, html)) {
        P.querySelectorAll('[data-g]').forEach((b) => (b.onclick = () => { gSel = gSel === b.dataset.g ? null : b.dataset.g; P._h = null; gamesRegia(); }));
        P.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => act({ t: 'game', a: 'setup', id: b.dataset.go, opts: readOpts(b.dataset.go) })));
        P.querySelectorAll('[data-save]').forEach((b) => (b.onclick = () => act({ t: 'game', a: 'save', id: b.dataset.save, opts: readOpts(b.dataset.save) })));
        $('#gsnd').onchange = (e) => act({ t: 'game', a: 'sounds', on: e.target.checked });
      }
      return;
    }
    let info = '';
    if (g.song_staff) info = `Canzone: <b>${esc(g.song_staff)}</b>`;
    if (g.hidden && g.phase !== 'reveal') info = `Parole nascoste: <b>${esc(g.hidden)}</b>`;
    if (g.word && g.id === 'disegna') info = `Parola: <b>${esc(g.word)}</b>`;
    if (g.staff_word) info = `Parola: <b>${esc(g.staff_word)}</b> · impostore: <b>${esc((g.staff_imps || []).join(', '))}</b>`;
    if (g.staff_val != null) info = `Risposta: <b>${Number(g.staff_val).toLocaleString('it-IT')}</b>`;
    if (g.id === 'tombola' && g.last) info = `Ultimo: <b style="font-size:22px">${g.last}</b> · ${esc(g.smorfia)}<br><small>Estratti ${g.drawn.length} / 90${g.next_prize ? ` · si gioca per ${esc(g.next_prize)}` : ''}</small>`;
    if (g.id === 'anno' && g.staff_year) info = `Anno giusto: <b>${g.staff_year}</b>`;
    if (g.id === 'disegna' && g.phase === 'pass') info += `${info ? '<br>' : ''}${g.device === 'lavagna' && !st.players_all ? '' : ''}Tocca a <b>${esc(g.drawer.nick)}</b>`;
    const ph = { listen: '🎧 Ascolto', write: '✍️ Si scrive', pass: '🫴 Passa la lavagna', choose: '🤔 Sceglie la parola', draw: '🖍️ Si disegna', cards: '🃏 Carte', discuss: '🗣️ Indizi', vote: '🗳️ Votazione', lastchance: '😱 Ultima possibilità', answer: '✍️ Risposte', question: '❓ Domanda', reveal: '🎉 Risultato', board: '📊 Classifica', lobby: '⏳ Pronti', pick: '🙋 Chi canta?', sing: '🎤 Si canta', solo: '🤫 A cappella', play: '🎱 Estrazione' }[g.phase] || g.phase;
    const merge = (g.clusters || []).length > 1 ? `<h3>Unisci risposte uguali</h3><p class="sub">Se due risposte sono la stessa cosa, uniscile prima di svelarle.</p>${g.clusters.map((c) => `<div class="card row"><div class="grow">«${esc(c.text)}» <small>(${c.n})</small></div><select data-merge="${c.i}"><option value="">unisci a…</option>${g.clusters.filter((d) => d.i !== c.i).map((d) => `<option value="${d.i}">${esc(d.text)}</option>`).join('')}</select></div>`).join('')}` : '';
    const html = `<div class="card"><div class="row"><span class="ge">${g.emoji}</span><div class="grow"><b>${esc(g.title)}</b><div class="s" style="color:var(--muted);font-size:13px">${ph}${g.rounds ? ` · round ${g.round} di ${g.rounds}` : ''} <span id="gleft"></span></div></div></div>${info ? `<div style="margin-top:8px">${info}</div>` : ''}</div>
      <div class="gctl">${(g.controls || []).map((c) => `<button class="btn ${c.main ? 'primary' : ''} ${c.a === 'end' ? 'sm' : ''}" data-ga="${c.a}">${esc(c.label)}</button>`).join('')}</div>
      ${merge}<button class="btn sm block" id="gclose" style="margin-top:14px">✕ Chiudi gioco</button>${g.board && g.board.length ? `<h3>Classifica</h3>${boardHtml(g.board.slice(0, 8))}` : ''}`;
    if (put(P, html)) {
      P.querySelectorAll('[data-ga]').forEach((b) => (b.onclick = () => { if (b.dataset.ga === 'end' && !confirm('Terminare la partita?')) return; act({ t: 'game', a: b.dataset.ga }); }));
      P.querySelectorAll('[data-merge]').forEach((s) => (s.onchange = () => { if (s.value !== '') act({ t: 'game', a: 'merge', i: +s.dataset.merge, j: +s.value }); }));
      $('#gclose').onclick = () => { if (confirm('Chiudere il gioco?')) act({ t: 'game', a: 'close' }); };
    }
    setText('#gleft', g.left != null && g.total ? `· ⏱ ${Math.ceil(g.left)}s` : '');
  }
  function optHtml(o) {
    const id = `o_${o.k}`;
    if (o.type === 'int') return `<label class="lbl">${esc(o.label)}</label><input type="number" inputmode="numeric" data-k="${o.k}" min="${o.min}" max="${o.max}" value="${esc(o.value)}">`;
    if (o.type === 'bool') return `<label class="row" style="margin-top:10px"><input type="checkbox" data-k="${o.k}" ${o.value ? 'checked' : ''} style="width:22px;height:22px"> ${esc(o.label)}</label>`;
    if (o.type === 'text') return `<label class="lbl">${esc(o.label)}</label><textarea data-k="${o.k}" rows="4" placeholder="Una per riga">${esc(o.value)}</textarea>`;
    return `<label class="lbl">${esc(o.label)}</label><select data-k="${o.k}" id="${id}">${o.choices.map(([v, l]) => `<option value="${esc(v)}" ${String(o.value) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  }
  function readOpts(gid) {
    const box = $(`.gopts[data-gid="${gid}"]`); const out = {};
    box.querySelectorAll('[data-k]').forEach((el) => { out[el.dataset.k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? +el.value : el.value; });
    return out;
  }

  // ---------------------------------------------------------------- REGIA
  function vApprova() {
    const st = S.staff; built = 'approva';
    const sec = (title, items, fn) => items.length ? `<h3>${title} (${items.length})</h3>${items.map(fn).join('')}` : '';
    const yn = (kind, id) => `<div class="row" style="margin-top:8px"><button class="btn ok sm grow" data-a="${kind}" data-id="${id}" data-ok="1">✓ Sì</button><button class="btn no sm grow" data-a="${kind}" data-id="${id}" data-ok="0">✕ No</button></div>`;
    const html = sec('Nuovi giocatori', st.pending_players, (p) => `<div class="card"><b style="color:${esc(p.color)}">●</b> <b>${esc(p.nick)}</b> vuole entrare${yn('player', p.id)}</div>`)
      + sec('Canzoni richieste', st.requests, (r) => `<div class="card res"><img src="${esc(r.thumb)}" alt=""><div style="flex:1;min-width:0"><div class="t">${esc(r.title)}</div><div class="s">da ${esc(r.nick)}</div>${yn('song', r.id)}</div></div>`)
      + sec('Musica per l\'intervallo', st.mreqs || [], (r) => `<div class="card"><div class="s" style="color:var(--muted);font-size:13px">da ${esc(r.nick)} · ${r.src === 'yt' ? 'YouTube' : 'libreria'}</div><b>🎵 ${esc(r.title)}</b>${yn('music', r.id)}</div>`)
      + sec('Domande per il quiz', st.quiz_subs, (q) => `<div class="card"><div class="s" style="color:var(--muted);font-size:13px">da ${esc(q.nick)}</div><b>${esc(q.q)}</b><div style="margin-top:6px">${q.answers.map((a, i) => `<div>${i === q.correct ? '✅' : '▫️'} ${esc(a)}</div>`).join('')}</div>${yn('question', q.id)}</div>`)
      + sec('Frasi per «Chi di noi?»', st.chi_subs || [], (s) => `<div class="card"><div class="s" style="color:var(--muted);font-size:13px">da ${esc(s.nick)}</div><b>Chi di noi ${esc(s.text)}?</b>${yn('chi', s.id)}</div>`)
      + sec('Video per il collage', st.vreqs || [], (r) => `<div class="card res"><img src="${esc(r.thumb)}" alt=""><div style="flex:1;min-width:0"><div class="t">${esc(r.title)}</div><div class="s">da ${esc(r.nick)}${r.dur ? ' · ' + fmtDur(r.dur) : ''}</div>${yn('video', r.id)}</div></div>`)
      + sec('Foto per lo schermo', st.photo_subs || [], (x) => `<div class="card"><div class="s" style="color:var(--muted);font-size:13px">da ${esc(x.by || '')}</div><img class="prev" src="${thumb(x.id)}" alt="">${yn('photo', x.id)}</div>`)
      + sec('Immagini', st.img_subs, (s) => `<div class="card"><div class="s" style="color:var(--muted);font-size:13px">da ${esc(s.nick)} · risposta: <b style="color:#fff">${esc(s.answer)}</b></div><img class="prev" src="/img/${esc(s.id)}?rk=${encodeURIComponent(rk)}" alt="">${yn('image', s.id)}</div>`);
    const au = st.auto || {};
    const sw = (k, label) => `<label class="aut"><input type="checkbox" data-auto="${k}" ${au[k] ? 'checked' : ''}><span>${label}</span></label>`;
    const autoHtml = `<div class="card"><b>Passa da solo, senza approvare</b><div class="auts">${sw('players', '👥 Nuovi ospiti')}${sw('songs', '🎤 Canzoni e musica')}${sw('media', '🖼️ Foto e video')}${sw('quiz', '❓ Domande del quiz')}</div>
      <div class="row" style="margin-top:8px"><button class="btn sm grow" data-allauto="1">Tutto automatico</button><button class="btn sm grow" data-allauto="0">Approvo tutto io</button></div></div>`;
    if (!setView(`<h2>Da approvare</h2>${autoHtml}${html || '<div class="center" style="min-height:30dvh"><div class="big-emoji">😌</div><p class="sub">Niente da approvare.</p></div>'}`)) return;
    $('#view').querySelectorAll('[data-a]').forEach((b) => (b.onclick = () => act({ t: 'approve', kind: b.dataset.a, id: b.dataset.id, ok: b.dataset.ok === '1' })));
    $('#view').querySelectorAll('[data-auto]').forEach((b) => (b.onchange = () => act({ t: 'settings', auto: { [b.dataset.auto]: b.checked } })));
    $('#view').querySelectorAll('[data-allauto]').forEach((b) => (b.onclick = () => { const on = b.dataset.allauto === '1'; act({ t: 'settings', auto: { players: on, songs: on, media: on, quiz: on } }); }));
  }

  function vKaraoke() {
    const n = S.staff.now || {};
    const k = (action, value) => act({ t: 'karaoke', action, value });
    shell('karaoke', `<h2>Karaoke</h2><div id="k-warn" class="hidden card"><p class="sub" style="margin:0 0 8px">Sullo schermo adesso c'è altro.</p><button class="btn primary block" id="k-back">🎤 Torna al karaoke</button></div>
      <div class="card"><div class="s" id="k-st" style="color:var(--muted);font-size:13px"></div><b id="k-t"></b></div>
      <div class="ctrl"><button class="btn" id="k-prev">⏪ 10 s</button><button class="btn primary" id="k-play"></button><button class="btn" id="k-next">⏭ Prossimo</button></div>
      <label class="lbl" id="k-gl"></label><input type="range" id="k-guide" min="0" max="100">
      <label class="lbl">Tonalità</label><div class="stepper"><button class="btn" id="k-kd">−</button><span class="v" id="k-kv"></span><button class="btn" id="k-ku">+</button></div>
      <label class="lbl">Velocità</label><div class="stepper"><button class="btn" id="k-td">−</button><span class="v" id="k-tv"></span><button class="btn" id="k-tu">+</button></div>
      <h3>Microfono</h3><div id="k-micbox"></div>
      <h3>Scaletta</h3><div id="k-list"></div>
      <h3>Dalla libreria</h3><div id="lib"></div>
      <h3>Cerca su YouTube</h3><div class="row"><input class="grow" id="q" placeholder="Artista e titolo"><button class="btn primary" id="s">🔎</button></div><div id="results" style="margin-top:12px"></div>
      <label class="row" style="margin:14px 0"><input type="checkbox" id="k-gyt" style="width:22px;height:22px"> Gli ospiti possono cercare su YouTube</label>`, () => {
      libMount();
      $('#k-gyt').onchange = (e) => act({ t: 'settings', guest_yt: e.target.checked });
      $('#k-back').onclick = () => act({ t: 'mode', mode: 'karaoke' });
      $('#k-play').onclick = () => k('toggle'); $('#k-prev').onclick = () => k('rew'); $('#k-next').onclick = () => k('next');
      $('#k-guide').onchange = (e) => k('guide', +e.target.value);
      $('#k-kd').onclick = () => k('key', -1); $('#k-ku').onclick = () => k('key', 1);
      $('#k-td').onclick = () => k('tempo', -1); $('#k-tu').onclick = () => k('tempo', 1);
      const go = () => { const q = $('#q').value.trim(); if (q) { $('#results').innerHTML = '<div class="spin"></div>'; send({ t: 'search', q }); $('#q').blur(); } };
      $('#s').onclick = go; $('#q').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
    });
    $('#k-warn').classList.toggle('hidden', S.mode === 'karaoke');
    put($('#k-micbox'), micCore(n)); bindMicCore($('#k-micbox'));
    if ($('#k-gyt').checked !== (S.guest_yt !== false)) $('#k-gyt').checked = S.guest_yt !== false;
    setText('#k-st', n.title ? (n.playing ? 'In onda' : 'In pausa') : 'Niente in riproduzione');
    setText('#k-t', n.title ? `${n.title}${n.artist ? ' · ' + n.artist : ''}` : '—');
    setText('#k-play', n.playing ? '⏸ Pausa' : '▶ Play');
    setText('#k-gl', `Voce guida: ${Math.round(n.guide ?? 0)}%`);
    if (document.activeElement !== $('#k-guide') && !pointerDown) $('#k-guide').value = n.guide ?? 0;
    setText('#k-kv', `${(n.key ?? 0) > 0 ? '+' : ''}${n.key ?? 0}`);
    setText('#k-tv', `${Math.round((n.tempo ?? 1) * 100)}%`);
    put($('#k-list'), S.setlist.map((x, i) => `<div class="card row"><b style="width:22px;color:var(--muted)">${i + 1}</b><div class="grow">${esc(x.title)} ${x.by ? '<span style="color:var(--muted);font-size:13px">· ' + esc(x.by) + '</span>' : ''}</div></div>`).join('') || '<p class="sub">Vuota.</p>');
  }

  const qsetup = { source: 'bank', cats: [], diff: [], count: 10, timer: 20 };
  // ---------------------------------------------------------------- GIOCHI (elenco verticale)
  // Tutti i giochi insieme: quiz, indovina l'immagine e gli altri. Si sceglie dall'elenco, si avvia
  // e va avanti da solo; la regia puo' mettere in pausa, andare avanti o fermare.
  function quizRunning() { return S.mode === 'quiz' && S.quiz && S.quiz.phase && S.quiz.phase !== 'end'; }
  function imageRunning() { return S.mode === 'image' && S.image && S.image.phase; }
  function gameRunning() { return S.mode === 'gioco' && S.game && S.game.phase !== 'end'; }
  function vGiochi() {
    const st = S.staff; const q = S.quiz; const g = S.image;
    let body = '';
    if (quizRunning()) {
      const ph = { lobby: '⏳ Si parte tra poco', question: '❓ Domanda', reveal: '🎉 Risposta', board: '📊 Classifica' }[q.phase] || q.phase;
      body = `<div class="card"><div class="row"><span class="ge">❓</span><div class="grow"><b>Quiz</b><div class="s" style="color:var(--muted);font-size:13px">${ph} · ${q.idx + 1 > 0 ? `domanda ${q.idx + 1} di ${q.total}` : `${q.total} domande`}${q.answered != null && q.phase === 'question' ? ` · risposte ${q.answered}/${q.eligible}` : ''}${q.paused ? ' · ⏸ in pausa' : ''}</div></div></div>
          ${q.q ? `<div style="margin-top:8px"><b>${esc(q.q)}</b>${q.answers.map((a, i) => `<div>${i === q.correct ? '✅' : '▫️'} ${esc(a)}</div>`).join('')}</div>` : ''}</div>
        <div class="gctl"><button class="btn primary" id="qpause">${q.paused ? '▶ Riprendi' : '⏸ Pausa'}</button><button class="btn" id="qnext">${q.phase === 'question' ? '⏭ Svela subito' : '⏩ Avanti'}</button><button class="btn sm" id="qend">⏹ Ferma</button></div>`;
    } else if (imageRunning()) {
      if (g.phase === 'round') {
        const first = g.queue[0];
        body = `<div class="card"><div class="s" style="color:var(--muted);font-size:13px">🖼️ Indovina l'immagine · risposta: <b style="color:#fff">${esc(g.answer)}</b> · di ${esc(g.uploader_staff)}</div>
          <img class="prev" src="/img/${esc(g.img)}?rk=${encodeURIComponent(rk)}" alt=""><div>Zoom ${g.step} di ${g.steps} <small style="color:var(--muted)">(si allarga da solo)</small></div></div>
          ${first ? `<div class="card"><div style="font-size:20px"><b style="color:${esc(first.color)}">●</b> <b>${esc(first.nick)}</b> sta rispondendo</div>
            <label class="lbl">Punti</label><input type="number" id="ipts" value="${g.default_points}" min="0" max="1000">
            <div class="row" style="margin-top:10px"><button class="btn ok grow" id="iyes">✓ Giusto</button><button class="btn no grow" id="ino">✕ Sbagliato</button></div></div>` : '<p class="sub">Nessuno si è ancora prenotato.</p>'}
          ${g.queue.slice(1).map((x, i) => `<div class="card">${i + 2}. ${esc(x.nick)}</div>`).join('')}
          <div class="gctl"><button class="btn" id="istep" ${g.step >= g.steps ? 'disabled' : ''}>🔍 Allarga ora</button><button class="btn" id="ireveal">Mostra tutta</button><button class="btn sm" id="iclose">⏹ Ferma</button></div>`;
      } else {
        body = `<div class="card"><h2 style="margin:0">${esc(g.answer)}</h2><p class="sub" style="margin:4px 0 0">${g.winner ? `Ha indovinato ${esc(g.winner)} (+${g.points})` : 'Nessuno ha indovinato'}</p></div>
          <div class="gctl"><button class="btn primary" id="inext">▶ Prossima immagine</button><button class="btn sm" id="iclose">⏹ Ferma</button></div>`;
      }
    } else if (gameRunning()) {
      body = '<div id="gpanel"></div>';
    } else {
      body = gamesList();
    }
    const settings = `<details class="card gset" ${gsetOpen ? 'open' : ''} id="gset"><summary><b>⚙️ Per tutti i giochi</b> <small style="color:var(--muted)">sfondo, effetti, musica, suoni</small></summary>
      <label class="lbl">Sfondo dei giochi</label><select id="gtheme"><option value="">come sul PC</option><option value="random" ${S.scene?.gtheme === 'random' ? 'selected' : ''}>🎲 A caso</option>${(st.themes || []).map((t) => `<option value="${esc(t.id)}" ${S.scene?.gtheme === t.id ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}</select>
      <label class="lbl">Effetto sopra</label><div class="chips" id="ganim">${(st.anims || []).map((a) => `<button class="chip ${(S.scene?.ganim || 'nessuna') === a ? 'on' : ''}" data-anim="${a}">${ANIMS[a] || a}</button>`).join('')}</div>
      <label class="lbl">Volume dei pezzi di canzone nei giochi: <span class="v">${Math.round((S.scene?.gvol ?? 0.7) * 100)}%</span> <small style="color:var(--muted)">(rispetto al volume del karaoke)</small></label><input type="range" id="gvol" min="0" max="1" step="0.05" value="${S.scene?.gvol ?? 0.7}">
      <label class="row" style="margin:12px 0 4px"><input type="checkbox" id="gsnd" ${st.game_sounds ? 'checked' : ''} style="width:22px;height:22px"> Suoni automatici (applausi, trombette…)</label>
      <label class="row" style="margin:12px 0 4px"><input type="checkbox" id="gscore" ${st.settings.game_score !== false ? 'checked' : ''} style="width:22px;height:22px"> 🎼 Colonna sonora dei giochi <small style="color:var(--muted)">(uno stile per gioco; si abbassa sotto le canzoni)</small></label>
      <label class="lbl">Volume della colonna sonora: <span class="v">${Math.round((st.settings.score_vol ?? 0.45) * 100)}%</span></label><input type="range" id="gscvol" min="0" max="1" step="0.05" value="${st.settings.score_vol ?? 0.45}">
      <p class="sub" style="margin:4px 0 0">Se accendi la musica qui sotto (la tua playlist), suona quella al posto della colonna sonora.</p>
      ${musicHtml()}</details>`;
    const tu = S.tutorial;
    const tuHtml = tu ? `<div class="card tucard"><div class="s" style="color:var(--muted);font-size:13px">🎓 Spiegazione sullo schermo · ${esc(tu.title)} · ${tu.i + 1} di ${tu.n}</div><b>${esc(tu.emoji)} ${esc(tu.head)}</b>
        <div class="row" style="margin-top:10px"><button class="btn" id="tuprev" ${tu.i ? '' : 'disabled'}>◀</button><button class="btn primary grow" id="tunext">${tu.i + 1 < tu.n ? 'Avanti ▶' : '✓ Fine'}</button><button class="btn" id="tuclose">✕</button></div></div>` : '';
    const changed = setView(`<h2>Giochi</h2>${tuHtml}${body}${settings}${joinCardHtml()}`);
    built = 'giochi';
    if (gameRunning()) { if (changed) $('#gpanel')._h = null; gamesRegia(); }
    if (!changed) return;
    const on = (id, fn) => { const el = $('#' + id); if (el) el.onclick = fn; };
    bindGamesList();
    on('qpause', () => act({ t: 'quiz', action: S.quiz?.paused ? 'resume' : 'pause' }));
    on('qnext', () => act({ t: 'quiz', action: 'next' }));
    on('qend', () => { if (confirm('Fermare il quiz?')) act({ t: 'quiz', action: 'end' }); });
    on('istep', () => act({ t: 'image', action: 'step' }));
    on('iyes', () => act({ t: 'image', action: 'judge', ok: true, points: +$('#ipts').value }));
    on('ino', () => act({ t: 'image', action: 'judge', ok: false }));
    on('ireveal', () => act({ t: 'image', action: 'reveal' }));
    on('inext', () => act({ t: 'image', action: 'close' }).then(() => { const r = (S.staff.img_ready || [])[0]; if (r) act({ t: 'image', action: 'start', id: r.id }); }));
    on('iclose', () => { if (confirm('Fermare il gioco?')) act({ t: 'image', action: 'close' }); });
    $('#gset').ontoggle = (e) => { gsetOpen = e.target.open; };
    if ($('#gtheme')) $('#gtheme').onchange = (e) => act({ t: 'scene', gtheme: e.target.value });
    if ($('#ganim')) $('#ganim').onclick = (e) => { const a = e.target.closest('[data-anim]')?.dataset.anim; if (a) act({ t: 'scene', ganim: a }); };
    if ($('#gvol')) { $('#gvol').oninput = (e) => { e.target.previousElementSibling.querySelector('.v').textContent = `${Math.round(e.target.value * 100)}%`; }; $('#gvol').onchange = (e) => act({ t: 'scene', gvol: +e.target.value }); }
    if ($('#gsnd')) $('#gsnd').onchange = (e) => act({ t: 'game', a: 'sounds', on: e.target.checked });
    if ($('#gscore')) $('#gscore').onchange = (e) => act({ t: 'settings', game_score: e.target.checked });
    if ($('#gscvol')) { $('#gscvol').oninput = (e) => { e.target.previousElementSibling.querySelector('.v').textContent = `${Math.round(e.target.value * 100)}%`; }; $('#gscvol').onchange = (e) => act({ t: 'settings', score_vol: +e.target.value }); }
    on('tuprev', () => act({ t: 'tutorial', a: 'prev' }));
    on('tunext', () => act({ t: 'tutorial', a: 'next' }));
    on('tuclose', () => act({ t: 'tutorial', a: 'close' }));
    $('#view').querySelectorAll('[data-tu]').forEach((b) => (b.onclick = () => act({ t: 'tutorial', a: 'start', game: b.dataset.tu })));
    bindMusic();
    bindJoinCard();
  }
  let gsetOpen = false;

  // ---------------------------------------------------------------- musica dei giochi (solo regia)
  const gm = { q: '', url: '', res: null, coll: '', busy: false };
  function musicHtml() {
    const m = S.staff.gmusic; if (!m) return '';
    const cur = m.queue[m.idx];
    const colls = S.staff.collections || [];
    const stl = { wait: '⏳', dl: '⬇️', err: '⚠️' };
    return `<label class="lbl">🎵 Musica di sottofondo <small style="color:var(--muted)">(mai durante il karaoke)</small></label>
      <div class="card"><div class="row"><div class="grow"><b>${m.on ? (cur ? '▶ ' + esc(cur.title) : 'Accesa: coda vuota') : 'Spenta'}</b><div class="s" style="color:var(--muted);font-size:13px">${m.total} in coda${m.downloading ? ` · ${m.downloading} da scaricare` : ''}</div></div>
        <button class="btn sm ${m.on ? '' : 'primary'}" id="gmon">${m.on ? '⏸' : '▶'}</button><button class="btn sm" id="gmskip" ${cur ? '' : 'disabled'}>⏭</button><button class="btn sm" id="gmshuf" ${m.total > 1 ? '' : 'disabled'}>🔀</button></div>
        <label class="lbl">Volume</label><input type="range" id="gmvol" min="0" max="1" step="0.05" value="${m.vol}">
        ${m.note ? `<p class="sub" style="margin:6px 0 0">${esc(m.note)}</p>` : ''}</div>
      <label class="aut" style="margin-top:10px"><input type="checkbox" id="gmguest" ${S.staff.guest_music !== false ? 'checked' : ''}><span>🎵 Gli ospiti mettono canzoni (entrano dirette, prima delle tue)</span></label>
      ${m.queue.some((t) => t.nick) ? '<button class="btn sm block" id="gmcg" style="margin-top:8px">Togli le richieste degli ospiti e riprendi la mia playlist</button>' : ''}
      <label class="lbl">Aggiungi dalla libreria</label><div class="row"><select id="gmcoll" class="grow"><option value="">Tutta la libreria (a caso)</option>${colls.map((c) => `<option value="${esc(c.id)}" ${gm.coll === c.id ? 'selected' : ''}>${esc(c.name)} (${c.n})</option>`).join('')}</select><button class="btn sm" id="gmlib">＋</button></div>
      <label class="row" style="margin:8px 0"><input type="checkbox" id="gmvoice" ${m.voice ? 'checked' : ''} style="width:22px;height:22px"> Con la voce (se no solo la base)</label>
      <button class="btn sm block" id="gmdir">📁 Aggiungi la cartella mp3 del PC${m.folder ? '' : ' (sceglila prima sul PC)'}</button>
      <label class="lbl">Cerca su YouTube</label><div class="row"><input type="search" id="gmq" class="grow" placeholder="es. musica anni 80" value="${esc(gm.q)}"><button class="btn sm" id="gmsearch" ${gm.busy ? 'disabled' : ''}>${gm.busy ? '⏳' : '🔍'}</button></div>${gm.busy ? '<p class="sub">Cerco su YouTube… può volerci qualche secondo.</p>' : ''}
      ${gm.res ? `<div style="margin-top:6px">${gm.res.map((r) => `<div class="card res">${r.thumb ? `<img src="${esc(r.thumb)}" alt="">` : ''}<div style="flex:1;min-width:0"><div class="t">${esc(r.title)}</div><div class="s">${esc(r.channel || '')}${r.duration ? ' · ' + fmtDur(r.duration) : ''}</div></div><button class="btn sm primary" data-gmyt="${esc(r.id)}" data-ti="${esc(r.title)}">＋</button></div>`).join('') || '<p class="sub">Niente trovato.</p>'}</div>` : ''}
      <label class="lbl">Link di una playlist YouTube <small style="color:var(--muted)">(max 50 brani)</small></label><div class="row"><input type="url" id="gmurl" class="grow" placeholder="https://youtube.com/playlist?list=…" value="${esc(gm.url)}"><button class="btn sm" id="gmpl" ${gm.busy ? 'disabled' : ''}>＋</button></div>
      ${m.total ? `<label class="lbl">Scaletta <small style="color:var(--muted)">· tocca un brano per suonarlo subito</small></label>
        <div id="gmlist">${m.queue.map((t, i) => `<div class="gmq ${i === m.idx ? 'on' : ''} ${t.state === 'err' ? 'bad' : ''} ${i < m.idx ? 'past' : ''}">
          <div class="gmt" data-gmplay="${t.tid}"><span class="gmn">${i === m.idx ? '▶' : i + 1}</span><span class="grow">${stl[t.state] || ''} ${esc(t.title)}${t.nick ? ` <small>· ${esc(t.nick)}</small>` : ''}${t.err ? `<small class="gme">${esc(t.err)}</small>` : ''}</span></div>
          <div class="gmb">${t.state === 'err' ? `<button class="btn sm" data-gmretry="${t.tid}" title="Riprova">↻</button>` : i !== m.idx && i !== m.idx + 1 ? `<button class="btn sm" data-gmnext="${t.tid}" title="Suona dopo">⏭︎ dopo</button>` : ''}<button class="btn sm" data-gmmv="${t.tid}" data-d="-1" ${i ? '' : 'disabled'}>▲</button><button class="btn sm" data-gmmv="${t.tid}" data-d="1" ${i < m.queue.length - 1 ? '' : 'disabled'}>▼</button><button class="btn sm" data-gmdel="${t.tid}">✕</button></div></div>`).join('')}</div>
        ${m.total > m.queue.length ? `<p class="sub">…e altri ${m.total - m.queue.length}</p>` : ''}
        <div class="row" style="margin-top:8px">${m.queue.some((t) => t.state === 'err') ? '<button class="btn sm grow" id="gmretryall">↻ Riprova i non scaricati</button>' : ''}<button class="btn sm grow" id="gmclear">Svuota la coda</button></div>` : ''}`;
  }
  function bindMusic() {
    const on = (id, fn) => { const el = $('#' + id); if (el) el.onclick = fn; };
    const re = () => { lastHtml = ''; render(); };
    on('gmon', () => act({ t: 'gmusic', a: 'on', on: !S.staff.gmusic.on }));
    on('gmskip', () => act({ t: 'gmusic', a: 'skip' }));
    on('gmshuf', () => act({ t: 'gmusic', a: 'shuffle' }, 'Mescolata'));
    on('gmlib', () => act({ t: 'gmusic', a: 'lib', coll: gm.coll }));
    on('gmdir', () => act({ t: 'gmusic', a: 'folder' }));
    if ($('#gmguest')) $('#gmguest').onchange = (e) => act({ t: 'settings', guest_music: e.target.checked });
    on('gmcg', () => act({ t: 'gmusic', a: 'clear_guests' }, 'Si riprende con la tua playlist'));
    on('gmclear', () => { if (confirm('Svuotare la coda della musica?')) act({ t: 'gmusic', a: 'clear' }); });
    if ($('#gmvol')) $('#gmvol').onchange = (e) => act({ t: 'gmusic', a: 'vol', vol: +e.target.value });
    if ($('#gmvoice')) $('#gmvoice').onchange = (e) => act({ t: 'gmusic', a: 'voice', on: e.target.checked });
    if ($('#gmcoll')) $('#gmcoll').onchange = (e) => { gm.coll = e.target.value; };
    if ($('#gmq')) { $('#gmq').oninput = (e) => { gm.q = e.target.value; }; $('#gmq').onkeydown = (e) => { if (e.key === 'Enter') $('#gmsearch').click(); }; }
    if ($('#gmurl')) $('#gmurl').oninput = (e) => { gm.url = e.target.value; };
    on('gmsearch', async () => {
      if (!gm.q.trim()) return;
      gm.busy = true; document.activeElement?.blur?.(); re();
      const r = await act({ t: 'gmusic', a: 'search', q: gm.q }, null, 90000);
      gm.busy = false;
      if (!r) toast('YouTube non ha risposto: riprova tra poco', true);
      gm.res = r && r.results ? r.results : (r ? [] : gm.res); re();
    });
    on('gmpl', async () => {
      if (!gm.url.trim()) return;
      gm.busy = true; re();
      const r = await act({ t: 'gmusic', a: 'playlist', url: gm.url });
      gm.busy = false; if (r && r.t !== 'error') gm.url = ''; re();
    });
    const V = $('#view');
    V.querySelectorAll('[data-gmyt]').forEach((b) => (b.onclick = () => { b.disabled = true; b.textContent = '✓'; act({ t: 'gmusic', a: 'yt', id: b.dataset.gmyt, title: b.dataset.ti }); }));
    V.querySelectorAll('[data-gmplay]').forEach((b) => (b.onclick = () => act({ t: 'gmusic', a: 'play', tid: b.dataset.gmplay })));
    V.querySelectorAll('[data-gmdel]').forEach((b) => (b.onclick = () => act({ t: 'gmusic', a: 'remove', tid: b.dataset.gmdel })));
    V.querySelectorAll('[data-gmmv]').forEach((b) => (b.onclick = () => act({ t: 'gmusic', a: 'move', tid: b.dataset.gmmv, dir: +b.dataset.d })));
    V.querySelectorAll('[data-gmnext]').forEach((b) => (b.onclick = () => act({ t: 'gmusic', a: 'next', tid: b.dataset.gmnext }, 'Suona dopo questo')));
    V.querySelectorAll('[data-gmretry]').forEach((b) => (b.onclick = () => act({ t: 'gmusic', a: 'retry', tid: b.dataset.gmretry })));
    on('gmretryall', () => act({ t: 'gmusic', a: 'retry' }));
  }

  /** elenco verticale: quiz, indovina l'immagine e i giochi del catalogo; tocca per le opzioni */
  function gamesList() {
    const st = S.staff;
    const cat = st.games || [];
    const end = S.mode === 'gioco' && S.game && S.game.phase === 'end' ? `<div class="card"><b>🏆 ${esc(S.game.title)}: finita!</b>${boardHtml((S.game.board || []).slice(0, 5))}</div>` : '';
    const card = (id, emoji, title, desc, inner) => `<div class="card gcard ${gSel === id ? 'open' : ''}"><button class="ghead" data-g="${id}"><span class="ge">${emoji}</span><span><b>${esc(title)}</b><small>${esc(desc)}</small></span></button>${gSel === id ? `<div class="gopts" data-gid="${id}"><button class="btn sm" data-tu="${id}" style="margin-bottom:8px">🎓 Spiegalo sullo schermo</button>${inner}</div>` : ''}</div>`;
    const quiz = card('quiz', '❓', 'Quiz', 'Domande a tempo: si risponde dal telefono, più veloci più punti.',
      `<div class="seg" id="src"><button data-s="bank" class="${qsetup.source === 'bank' ? 'on' : ''}">📚 Archivio</button><button data-s="guests" class="${qsetup.source === 'guests' ? 'on' : ''}">✍️ Degli ospiti (${st.quiz_ready})</button></div>
      ${qsetup.source === 'bank' ? `<label class="lbl">Categorie (nessuna = tutte)</label><div class="chips" id="cats">${st.categories.map((c) => `<button class="chip ${qsetup.cats.includes(c.id) ? 'on' : ''}" data-c="${esc(c.id)}">${esc(c.icon)} ${esc(c.name)}</button>`).join('')}</div>
      <label class="lbl">Difficoltà (nessuna = tutte)</label><div class="chips" id="diff">${[[1, 'Facile'], [2, 'Media'], [3, 'Difficile']].map(([d, l]) => `<button class="chip ${qsetup.diff.includes(d) ? 'on' : ''}" data-d="${d}">${l}</button>`).join('')}</div>` : ''}
      <label class="lbl">Domande: ${qsetup.count}</label><input type="range" id="cnt" min="5" max="50" step="5" value="${qsetup.count}">
      <label class="lbl">Secondi per risposta: ${qsetup.timer}</label><input type="range" id="tmr" min="10" max="60" step="5" value="${qsetup.timer}">
      <button class="btn primary block" id="qgo" style="margin-top:12px">▶ Avvia</button>`);
    const ready = st.img_ready || [];
    const img = card('image', '🖼️', 'Indovina l\'immagine', 'Una foto degli ospiti, zoomata: si allarga piano piano. Chi la riconosce si prenota dal telefono.',
      ready.length ? `${ready.map((s) => `<div class="row" style="margin:6px 0"><div class="grow"><b>${esc(s.answer)}</b> <small style="color:var(--muted)">di ${esc(s.nick)}</small></div><button class="btn sm primary" data-start="${esc(s.id)}">▶ Avvia</button></div>`).join('')}`
        : '<p class="sub">Nessuna immagine approvata: gli ospiti le mandano dalla scheda «Manda».</p>');
    const has = (id) => (st.categories || []).some((c) => c.id === id);
    const pre = (id, emoji, title, desc, cats) => cats.some(has) ? card(id, emoji, title, desc, `<label class="lbl">Domande: ${qsetup.count}</label><input type="range" class="qpc" min="5" max="50" step="5" value="${qsetup.count}">
      <button class="btn primary block" data-qp="${cats.filter(has).join(',')}" style="margin-top:12px">▶ Avvia</button>`) : '';
    const rebus = pre('q_rebus', '🧩', 'Emoji-rebus', 'Canzoni, film e cartoni scritti con le emoji: indovina dal telefono!', ['rebus_canzoni', 'rebus_film']);
    const anno = pre('q_anno', '🗓️', 'L\'anno che se ne va', 'Quiz sul 2026: fatti, sport, spettacolo e musica dell\'anno.', ['anno2026']);
    return `${end}<button class="btn sm block" data-tu="festa" style="margin-bottom:10px">🎓 Come funziona la festa (sullo schermo)</button>${quiz}${anno}${rebus}${img}${cat.map((x) => card(x.id, x.emoji, x.title, x.desc, `${x.options.map(optHtml).join('')}<div class="row" style="margin-top:12px"><button class="btn primary grow" data-go="${x.id}">▶ Avvia</button><button class="btn" data-save="${x.id}">💾 Salva</button></div>`)).join('')}`;
  }
  function bindGamesList() {
    const V = $('#view');
    V.querySelectorAll('[data-g]').forEach((b) => (b.onclick = () => { gSel = gSel === b.dataset.g ? null : b.dataset.g; lastHtml = ''; vGiochi(); }));
    V.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => act({ t: 'game', a: 'setup', id: b.dataset.go, opts: readOpts(b.dataset.go) })));
    V.querySelectorAll('[data-save]').forEach((b) => (b.onclick = () => act({ t: 'game', a: 'save', id: b.dataset.save, opts: readOpts(b.dataset.save) }, 'Salvato')));
    V.querySelectorAll('[data-start]').forEach((b) => (b.onclick = () => act({ t: 'image', action: 'start', id: b.dataset.start })));
    if ($('#src')) $('#src').onclick = (e) => { if (e.target.dataset.s) { qsetup.source = e.target.dataset.s; lastHtml = ''; vGiochi(); } };
    if ($('#cats')) $('#cats').onclick = (e) => { const c = e.target.closest('[data-c]')?.dataset.c; if (!c) return; qsetup.cats = qsetup.cats.includes(c) ? qsetup.cats.filter((x) => x !== c) : [...qsetup.cats, c]; lastHtml = ''; vGiochi(); };
    if ($('#diff')) $('#diff').onclick = (e) => { const d = +e.target.dataset.d; if (!d) return; qsetup.diff = qsetup.diff.includes(d) ? qsetup.diff.filter((x) => x !== d) : [...qsetup.diff, d]; lastHtml = ''; vGiochi(); };
    if ($('#cnt')) $('#cnt').oninput = (e) => { qsetup.count = +e.target.value; e.target.previousElementSibling.textContent = `Domande: ${qsetup.count}`; };
    if ($('#tmr')) $('#tmr').oninput = (e) => { qsetup.timer = +e.target.value; e.target.previousElementSibling.textContent = `Secondi per risposta: ${qsetup.timer}`; };
    V.querySelectorAll('.qpc').forEach((r) => (r.oninput = (e) => { qsetup.count = +e.target.value; e.target.previousElementSibling.textContent = `Domande: ${qsetup.count}`; }));
    V.querySelectorAll('[data-qp]').forEach((b) => (b.onclick = () => act({ t: 'quiz', action: 'setup', source: 'bank', categories: b.dataset.qp.split(','), difficulty: [], count: qsetup.count, timer: Math.max(qsetup.timer, b.dataset.qp.includes('rebus') ? 25 : 20), auto: true })));
    if ($('#qgo')) $('#qgo').onclick = () => act({ t: 'quiz', action: 'setup', source: qsetup.source, categories: qsetup.cats, difficulty: qsetup.diff, count: qsetup.count, timer: qsetup.timer, auto: true });
  }

  // ---------------------------------------------------------------- INTERVALLO: sfondo, video, collage
  function vIntervallo() {
    const inter = S.mode === 'sfondo' || S.mode === 'video';
    const seg = `<div class="seg" id="imode"><button data-m="sfondo" class="${S.mode === 'sfondo' ? 'on' : ''}">🌄 Sfondo</button><button data-m="video" class="${S.mode === 'video' ? 'on' : ''}">🎬 Video</button></div>`;
    const body = inter ? sceneBody() : '<p class="sub" style="margin-top:12px">Una pausa tra karaoke e giochi: uno sfondo (anche a collage) o dei video, con gli effetti sopra. Il microfono resta acceso. Tocca «Sfondo» o «Video» per mandarlo sullo schermo.</p>';
    const sc = S.scene || {};
    const frameHtml = `<div class="card" style="margin-top:12px"><b>🖼️ Cornice</b> <small style="color:var(--muted)">sopra foto, video e collage</small>
      <div class="chips" id="frl" style="margin-top:8px">${[['', 'Nessuna'], ...FRAMES].map(([id, l]) => `<button class="chip ${(sc.frame || '') === id ? 'on' : ''}" data-fr="${id}">${l}</button>`).join('')}</div>
      <label class="lbl">Frase nella cornice (facoltativa)</label><div class="row"><input class="grow" id="frt" maxlength="60" placeholder="es. Buon Natale! · Auguri Giulia" value="${esc(sc.frame_text || '')}"><button class="btn sm primary" id="frok">OK</button></div></div>`;
    const changed = setView(`<h2>Intervallo</h2>${joinCardHtml()}${seg}${frameHtml}${body}<div class="card" style="margin-top:14px">${musicHtml()}</div>`);
    built = 'intervallo';
    if (!changed) return;
    bindMusic();
    $('#frl').onclick = (e) => { const b = e.target.closest('[data-fr]'); if (b) act({ t: 'scene', frame: b.dataset.fr }); };
    $('#frok').onclick = () => { act({ t: 'scene', frame_text: $('#frt').value }, 'Frase aggiornata'); $('#frt').blur(); };
    $('#frt').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#frok').click(); } };
    $('#imode').onclick = (e) => { const m = e.target.dataset.m; if (m && m !== S.mode) act({ t: 'mode', mode: m }); };
    bindJoinCard();
    if (inter) bindScene();
  }

  // ---------------------------------------------------------------- QR per entrare al volo
  // Compare sopra a quello che c'e' sullo schermo (karaoke, giochi, sfondo): niente si ferma.
  let jcMin = 0, jcShow = null;
  const JC_ITEMS = [['qr', '📲 QR e collegati'], ['scaletta', '🎵 Prossime canzoni'], ['classifica', '🏆 Classifica']];
  function joinCardHtml() {
    const jc = S.joincard || {};
    if (!jcShow) jcShow = (jc.show || ['qr']).slice();
    const online = (S.players || []).filter((p) => p.online).length;
    const waiting = (S.staff?.pending_players || []).length;
    const what = (jc.show || []).map((k) => JC_ITEMS.find((x) => x[0] === k)?.[1].split(' ').slice(1).join(' ')).join(', ');
    const state = jc.on ? `Sullo schermo (${what}), ${jc.size === 'grande' ? 'grande' : 'in un angolo'}${jc.left ? ` · si toglie tra ${Math.ceil(jc.left / 60)} min` : ''}` : 'Non mostrato';
    return `<div class="card jc"><div class="row"><div class="grow"><b>🪧 Riquadro sullo schermo</b>
      <div class="s" style="color:var(--muted);font-size:13px">${state} · ${online} collegat${online === 1 ? 'o' : 'i'}${waiting ? ` · ${waiting} da approvare` : ''}</div></div>
      ${jc.on ? '<button class="btn sm no" id="jc-off">Togli</button>' : ''}</div>
      <p class="sub" style="margin:6px 0">Compare sopra a karaoke, giochi o sfondo senza fermare niente.</p>
      <div class="chips" id="jc-show">${JC_ITEMS.map(([k, l]) => `<button class="chip ${jcShow.includes(k) ? 'on' : ''}" data-k="${k}">${l}</button>`).join('')}</div>
      <div class="row" style="margin-top:8px;gap:6px"><button class="btn sm grow ${jc.on && jc.size === 'angolo' ? 'primary' : ''}" data-jc="angolo">↗️ Nell'angolo</button>
      <button class="btn sm grow ${jc.on && jc.size === 'grande' ? 'primary' : ''}" data-jc="grande">🔳 Grande</button></div>
      <div class="row" style="margin-top:8px;gap:8px;align-items:center"><span class="s" style="color:var(--muted);font-size:13px">Resta</span><select id="jc-min" class="input grow">${[[0, 'finché lo tolgo'], [1, '1 minuto'], [2, '2 minuti'], [5, '5 minuti']].map(([v, l]) => `<option value="${v}" ${v === jcMin ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      ${jcShow.includes('classifica') ? '<button class="link" id="jc-reset" style="margin-top:6px">Azzera la classifica della serata</button>' : ''}</div>`;
  }
  function bindJoinCard() {
    const send = (size) => act({ t: 'joincard', on: true, size, minutes: jcMin, show: jcShow });
    $('#view').querySelectorAll('[data-jc]').forEach((b) => (b.onclick = () => send(b.dataset.jc)));
    const chips = $('#jc-show');
    if (chips) chips.onclick = (e) => {
      const k = e.target.closest('[data-k]')?.dataset.k; if (!k) return;
      jcShow = jcShow.includes(k) ? jcShow.filter((x) => x !== k) : [...jcShow, k];
      if (!jcShow.length) jcShow = [k];
      // se il riquadro e' gia' acceso, cambia subito; altrimenti si ridisegna solo la scelta
      if (S.joincard?.on) send(S.joincard.size); else { lastHtml = ''; vGiochi(); }
    };
    const off = $('#jc-off'); if (off) off.onclick = () => act({ t: 'joincard', on: false });
    const rs = $('#jc-reset'); if (rs) rs.onclick = () => { if (confirm('Azzerare tutti i punti della serata (quiz, immagini e giochi)?')) act({ t: 'reset_scores', kind: 'tutto' }, 'Classifica azzerata'); };
    const sel = $('#jc-min');
    if (sel) sel.onchange = () => { jcMin = +sel.value; if (S.joincard?.on) send(S.joincard.size); };
  }

  // ---------------------------------------------------------------- sfondo e video
  const ANIMS = { nessuna: 'Nessuna', neve: '❄️ Neve', coriandoli: '🎊 Coriandoli', cuori: '❤️ Cuori', stelle: '✨ Stelle', bolle: '🫧 Bolle',
    palloncini: '🎈 Palloncini', foglie: '🍂 Foglie', fuochi: '🎆 Fuochi' };
  const media = (k) => (S.staff.media || []).filter((x) => x.kind === k);
  const thumb = (id) => `/m/${encodeURIComponent(id)}/thumb?rk=${encodeURIComponent(rk)}`;
  // ---------------------------------------------------------------- collage (regia)
  const SRC = { cartella: '📁 Cartella PC', archivio: '🗂️ Archivio', youtube: '▶️ YouTube', ospiti: '📷 Foto ospiti' };
  function collageSeg(kind) {
    const sc = S.scene || {};
    const on = kind === 'video' ? sc.vmode === 'collage' : sc.bgmode === 'collage';
    return `<div class="seg" id="clmode" style="margin-top:12px"><button data-cm="singolo" class="${on ? '' : 'on'}">${kind === 'video' ? '🎬 Un video' : '🖼️ Un\'immagine'}</button><button data-cm="collage" class="${on ? 'on' : ''}">🎞️ Collage</button></div>`;
  }
  function collageBody(kind) {
    const o = S.staff.collage || {}, cs = S.staff.cstatus || {}, sc = S.scene || {};
    const srcs = kind === 'video' ? ['cartella', 'archivio', 'youtube'] : ['cartella', 'archivio', 'ospiti'];
    const key = kind === 'video' ? 'vsrc' : 'isrc';
    const per = cs[kind] || {};
    const conv = Object.values(per).reduce((a, x) => a + x.conv, 0);
    const total = srcs.filter((x) => (o[key] || []).includes(x)).reduce((a, x) => a + (per[x]?.ready || 0), 0);
    const notes = [];
    if (cs.busy) notes.push(`Preparo «${esc(cs.busy.name)}»: ${cs.busy.pct}%`);
    if (conv) notes.push(`${conv} da preparare`);
    for (const d of cs.downloads || []) notes.push(`Scarico «${esc(d.title)}» ${d.pct}%`);
    const animKey = kind === 'video' ? 'vanim' : 'anim';
    const colls = S.staff.collections || [];
    return `<p class="sub" style="margin:8px 0">${total ? `${total} ${kind === 'video' ? 'video' : 'immagini'} nel giro` : 'Ancora niente da mostrare: scegli una cartella sul PC o aggiungi file.'}${notes.length ? '<br>' + notes.join(' · ') : ''}</p>
      <label class="lbl">Da dove pescare</label><div class="chips" id="clsrc">${srcs.map((x) => `<button class="chip ${(o[key] || []).includes(x) ? 'on' : ''}" data-src="${x}">${SRC[x]} (${per[x]?.ready || 0})</button>`).join('')}</div>
      ${(kind === 'video' ? cs.video_dir : cs.image_dir) ? '' : '<p class="sub" style="font-size:12px">La cartella del PC si sceglie dal computer, nella pagina Festa.</p>'}
      <label class="lbl">Cambia ogni</label><div class="chips" id="clev">${[10, 20, 30, 60].map((n) => `<button class="chip ${o.every === n ? 'on' : ''}" data-ev="${n}">${n} s</button>`).join('')}</div>
      <label class="lbl">Effetto sopra</label><div class="chips" id="anim" data-key="${animKey}">${(S.staff.anims || []).map((a) => `<button class="chip ${sc[animKey] === a ? 'on' : ''}" data-anim="${a}">${ANIMS[a] || a}</button>`).join('')}</div>
      <label class="lbl">Musica</label><div class="chips" id="clmu">${[['off', '🔇 Muto'], ['basi', '🎹 Basi'], ['voce', '🎤 Con la voce']].map(([k, l]) => `<button class="chip ${o.music === k ? 'on' : ''}" data-mu="${k}">${l}</button>`).join('')}</div>
      ${o.music && o.music !== 'off' ? `<select id="clcoll" style="margin-top:8px"><option value="">Tutta la libreria, a caso</option>${colls.map((c) => `<option value="${esc(c.id)}" ${o.mcoll === c.id ? 'selected' : ''}>${esc(c.name)} (${c.n})</option>`).join('')}</select>
        <label class="lbl">Volume musica: ${Math.round((o.mvol ?? 0.7) * 100)}%</label><input type="range" id="clvol" min="0" max="1" step="0.05" value="${o.mvol ?? 0.7}">` : ''}
      ${kind === 'video' ? `<h3>▶️ Aggiungi da YouTube</h3><div class="row"><input class="grow" id="vq" placeholder="Cerca un video" value="${esc(vq)}" enterkeyhint="search"><button class="btn primary" id="vs">🔎</button></div><div id="vresults" style="margin-top:10px">${vResultsHtml('Aggiungi')}</div>`
        : '<button class="btn block" data-up="image/*" style="margin-top:12px">📷 Aggiungi foto dal telefono</button>'}
      ${cmanHtml(kind, total)}`;
  }

  // ---------------------------------------------------------------- quali foto/video girano nel collage
  // le nuove entrano da sole; qui la regia le toglie dal giro (o le rimette) ed elimina quelle che non vanno
  const cman = { open: { image: false, video: false }, items: { image: null, video: null }, sig: {}, f: 'tutte', del: false, sel: new Set(), busy: false };
  const re = () => { lastHtml = ''; render(); };
  const CM_F = [['tutte', 'Tutte'], ['ospiti', '🙋 Ospiti'], ['archivio', '📁 Caricate'], ['cartella', '💻 Cartella PC'], ['youtube', '▶️ YouTube']];
  async function cmanLoad(kind) {
    if (cman.busy) return;
    cman.busy = true;
    const r = await act({ t: 'clist', kind });
    cman.busy = false;
    if (r && r.items) { cman.items[kind] = r.items; re(); }
  }
  function cmanHtml(kind, total) {
    const word = kind === 'video' ? 'video' : 'foto';
    if (!cman.open[kind]) return `<button class="btn block" data-cmopen="${kind}" style="margin-top:10px">🗂️ Scegli quali ${word} mostrare · elimina</button>`;
    // ricarica l'elenco quando cambia quello che c'e' (nuove foto, copie pronte)
    const sig = JSON.stringify((S.staff.cstatus || {})[kind] || {});
    if (cman.sig[kind] !== sig) { cman.sig[kind] = sig; setTimeout(() => cmanLoad(kind), 0); }
    const all = cman.items[kind];
    if (!all) return '<div class="center" style="min-height:80px"><div class="spin"></div></div>';
    const items = cman.f === 'tutte' ? all : all.filter((x) => x.src === cman.f);
    const nOn = all.filter((x) => x.on).length;
    const srcs = CM_F.filter(([k]) => k === 'tutte' || all.some((x) => x.src === k));
    return `<div class="card cman" style="margin-top:12px">
      <div class="row"><b class="grow">🗂️ ${nOn} di ${all.length} ${word} nel giro</b><button class="btn sm" data-cmclose="${kind}">Chiudi</button></div>
      <p class="sub" style="margin:4px 0 8px">${cman.del ? 'Tocca quelle da eliminare, poi «Elimina».' : `Tocca una ${word} per toglierla o rimetterla nel giro. Le nuove entrano da sole.`}</p>
      ${srcs.length > 2 ? `<div class="chips" id="cmf">${srcs.map(([k, l]) => `<button class="chip ${cman.f === k ? 'on' : ''}" data-cmf="${k}">${l}</button>`).join('')}</div>` : ''}
      <div class="row" style="margin:8px 0;flex-wrap:wrap">${cman.del
        ? `<button class="btn sm no grow" id="cmdo" ${cman.sel.size ? '' : 'disabled'}>🗑️ Elimina ${cman.sel.size || ''}</button><button class="btn sm" id="cmall">Seleziona tutte</button><button class="btn sm" id="cmdel">Annulla</button>`
        : `<button class="btn sm grow" id="cmon">✓ Tutte nel giro</button><button class="btn sm grow" id="cmoff">✕ Nessuna</button><button class="btn sm no" id="cmdel">🗑️ Elimina…</button>`}</div>
      <div class="cmgrid">${items.map((x) => `<button class="cmt ${x.on ? '' : 'off'} ${cman.sel.has(x.id) ? 'sel' : ''}" data-ci="${x.id}" title="${esc(x.name)}">
        <img src="/cl/${x.id}/thumb?rk=${encodeURIComponent(rk)}" alt="" loading="lazy">${kind === 'video' ? '<i class="cmv">▶</i>' : ''}
        <span class="cmk">${cman.del ? (cman.sel.has(x.id) ? '🗑️' : '') : x.on ? '✓' : '✕'}</span>${x.by ? `<span class="cmb">${esc(x.by)}</span>` : ''}</button>`).join('') || `<p class="sub">Nessuna ${word} qui.</p>`}</div>
    </div>`;
  }
  function bindCman(kind) {
    const v = $('#view');
    v.querySelectorAll('[data-cmopen]').forEach((b) => (b.onclick = () => { cman.open[b.dataset.cmopen] = true; cman.items[b.dataset.cmopen] = null; cman.sig = {}; cman.del = false; cman.sel.clear(); re(); }));
    v.querySelectorAll('[data-cmclose]').forEach((b) => (b.onclick = () => { cman.open[b.dataset.cmclose] = false; cman.del = false; cman.sel.clear(); re(); }));
    const f = $('#cmf'); if (f) f.onclick = (e) => { const k = e.target.closest('[data-cmf]')?.dataset.cmf; if (k) { cman.f = k; re(); } };
    const list = () => (cman.items[kind] || []).filter((x) => cman.f === 'tutte' || x.src === cman.f);
    const show = (ids, on) => { for (const x of cman.items[kind] || []) if (ids.includes(x.id)) x.on = on; re(); act({ t: 'cshow', ids, on }); };
    v.querySelectorAll('[data-ci]').forEach((b) => (b.onclick = () => {
      const id = b.dataset.ci, it = (cman.items[kind] || []).find((x) => x.id === id); if (!it) return;
      if (cman.del) { cman.sel.has(id) ? cman.sel.delete(id) : cman.sel.add(id); re(); } else show([id], !it.on);
    }));
    const on = (id, fn) => { const el = $('#' + id); if (el) el.onclick = fn; };
    on('cmon', () => show(list().map((x) => x.id), true));
    on('cmoff', () => { if (confirm('Togliere dal giro tutte quelle mostrate qui? (Le nuove entreranno comunque da sole)')) show(list().map((x) => x.id), false); });
    on('cmdel', () => { cman.del = !cman.del; cman.sel.clear(); re(); });
    on('cmall', () => { list().forEach((x) => cman.sel.add(x.id)); re(); });
    on('cmdo', async () => {
      const ids = [...cman.sel];
      const fromPc = (cman.items[kind] || []).filter((x) => cman.sel.has(x.id) && !x.del).length;
      if (!confirm(`Eliminare ${ids.length} ${kind === 'video' ? 'video' : 'foto'}?${fromPc ? `\n(${fromPc} sono nella cartella del PC: quelle non si cancellano, si tolgono solo dal giro)` : ''}`)) return;
      const r = await act({ t: 'cdel', ids });
      cman.items[kind] = (cman.items[kind] || []).filter((x) => !(cman.sel.has(x.id) && x.del)).map((x) => (cman.sel.has(x.id) ? { ...x, on: false } : x));
      cman.sel.clear(); cman.del = false; re();
    });
  }
  function bindCollage(kind) {
    const v = $('#view');
    const m = $('#clmode'); if (m) m.onclick = (e) => { const x = e.target.closest('[data-cm]')?.dataset.cm; if (x) act(kind === 'video' ? { t: 'scene', vmode: x } : { t: 'scene', bgmode: x }); };
    const o = S.staff.collage || {};
    const key = kind === 'video' ? 'vsrc' : 'isrc';
    const on = (id, fn) => { const el = $('#' + id); if (el) el.onclick = (e) => fn(e); };
    on('clsrc', (e) => { const x = e.target.closest('[data-src]')?.dataset.src; if (!x) return; const cur = new Set(o[key] || []); cur.has(x) ? cur.delete(x) : cur.add(x); act({ t: 'scene', collage: { [key]: [...cur] } }); });
    on('clev', (e) => { const n = e.target.closest('[data-ev]')?.dataset.ev; if (n) act({ t: 'scene', collage: { every: +n } }); });
    on('clmu', (e) => { const x = e.target.closest('[data-mu]')?.dataset.mu; if (x) act({ t: 'scene', collage: { music: x } }); });
    if ($('#clcoll')) $('#clcoll').onchange = (e) => act({ t: 'scene', collage: { mcoll: e.target.value } });
    bindCman(kind);
    if ($('#clvol')) { $('#clvol').onchange = (e) => act({ t: 'scene', collage: { mvol: +e.target.value } }); $('#clvol').oninput = (e) => { e.target.previousElementSibling.textContent = `Volume musica: ${Math.round(e.target.value * 100)}%`; }; }
    const q = $('#vq');
    if (q) {
      q.oninput = () => { vq = q.value; };
      const go = () => { vSearch(q.value); lastHtml = ''; render(); };
      $('#vs').onclick = go; q.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
      bindVResults(v);
    }
  }

  function sceneBody() {
    const sc = S.scene || {};
    if (S.mode === 'sfondo' && sc.bgmode === 'collage') return collageSeg('image') + collageBody('image') + `<label class="lbl">Scritta sullo schermo</label><div class="row"><input class="grow" id="cap" maxlength="80" placeholder="es. Auguri Giulia!" value="${esc(sc.caption || '')}"><button class="btn primary" id="capok">OK</button></div>`;
    if (S.mode === 'video' && sc.vmode === 'collage') return collageSeg('video') + collageBody('video');
    if (S.mode === 'sfondo') {
      return collageSeg('image') + sfondoBody();
    }
    return collageSeg('video') + videoBody();
  }
  function sfondoBody() {
    const sc = S.scene || {};
    {
      return `<h3>Immagine</h3><div class="mgrid"><button class="mtile ${!sc.bg ? 'on' : ''}" data-bg=""><span class="mnone">✨<br>Animato</span></button>${media('sfondo').map((x) => `<button class="mtile ${sc.bg === x.id ? 'on' : ''}" data-bg="${esc(x.id)}"><img src="${thumb(x.id)}" alt="" loading="lazy"><span>${esc(x.name)}</span></button>`).join('')}</div>
        <button class="btn block" data-up="image/*">📷 Carica foto dal telefono</button>
        <label class="lbl">Animazione</label><div class="chips" id="anim">${(S.staff.anims || []).map((a) => `<button class="chip ${sc.anim === a ? 'on' : ''}" data-anim="${a}">${ANIMS[a] || a}</button>`).join('')}</div>
        <label class="lbl">Scritta sullo schermo</label><div class="row"><input class="grow" id="cap" maxlength="80" placeholder="es. Auguri Giulia!" value="${esc(sc.caption || '')}"><button class="btn primary" id="capok">OK</button></div>
        ${sc.bg ? '<div class="row" style="margin-top:10px"><button class="btn no sm grow" id="bgdel">Elimina questa immagine dall\'archivio</button></div>' : ''}`;
    }
  }
  function videoBody() {
    const sc = S.scene || {};
    const vids = media('video');
    const cur = vids.find((x) => x.id === sc.video);
    return `${cur ? `<div class="card" style="margin-top:14px"><div class="s" style="color:var(--muted);font-size:13px">${{ play: '▶ In onda', pause: '⏸ In pausa', stop: '⏹ Fermo' }[sc.vstate]}</div><b>${esc(cur.name)}</b></div>
        <div class="ctrl"><button class="btn" id="vre">⏮ Da capo</button><button class="btn primary" id="vtog">${sc.vstate === 'play' ? '⏸ Pausa' : '▶ Play'}</button><button class="btn" id="vstop">⏹ Stop</button></div>` : '<p class="sub" style="margin-top:14px">Tocca un video per mandarlo in onda.</p>'}
      <div class="row" style="margin-top:10px"><button class="btn grow ${sc.loop ? 'ok' : ''}" id="vloop">🔁 Loop ${sc.loop ? 'attivo' : 'spento'}</button></div>
      <label class="lbl">Volume del video: ${Math.round((sc.vvol ?? 0.8) * 100)}%</label><input type="range" id="vvol" min="0" max="1" step="0.05" value="${sc.vvol ?? 0.8}">
      <label class="lbl">Effetto sopra</label><div class="chips" id="anim" data-key="vanim">${(S.staff.anims || []).map((a) => `<button class="chip ${sc.vanim === a ? 'on' : ''}" data-anim="${a}">${ANIMS[a] || a}</button>`).join('')}</div>
      <h3>Video (${vids.length})</h3>${vids.map((x) => `<div class="card row ${sc.video === x.id ? 'sel' : ''}"><div class="grow"><b>🎬 ${esc(x.name)}</b></div><button class="btn sm primary" data-vid="${esc(x.id)}">▶</button><button class="btn sm no" data-del="${esc(x.id)}">✕</button></div>`).join('') || '<p class="sub">Nessun video: caricane uno dal telefono o aggiungili dal PC.</p>'}
      <button class="btn block" data-up="video/*" style="margin-top:8px">🎬 Carica video dal telefono</button>`;
  }
  function bindScene() {
    const v = $('#view');
    v.querySelectorAll('[data-bg]').forEach((b) => (b.onclick = () => act({ t: 'scene', bg: b.dataset.bg })));
    if ($('#anim')) $('#anim').onclick = (e) => { const a = e.target.closest('[data-anim]')?.dataset.anim; if (a) act({ t: 'scene', [$('#anim').dataset.key || 'anim']: a }); };
    if (S.mode === 'video' || S.mode === 'sfondo') bindCollage(S.mode === 'video' ? 'video' : 'image');
    const cap = $('#cap');
    if (cap) { const go = () => { act({ t: 'scene', caption: cap.value }, 'Scritta aggiornata'); cap.blur(); }; $('#capok').onclick = go; cap.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } }; }
    if ($('#bgdel')) $('#bgdel').onclick = () => { if (confirm('Eliminare l\'immagine dall\'archivio?')) act({ t: 'media_del', id: S.scene.bg }); };
    v.querySelectorAll('[data-vid]').forEach((b) => (b.onclick = () => act({ t: 'scene', video: b.dataset.vid })));
    v.querySelectorAll('[data-del]').forEach((b) => (b.onclick = () => { if (confirm('Eliminare il video dall\'archivio?')) act({ t: 'media_del', id: b.dataset.del }); }));
    const on = (id, fn) => { const el = $('#' + id); if (el) el.onclick = fn; };
    on('vtog', () => act({ t: 'scene', vstate: S.scene.vstate === 'play' ? 'pause' : 'play', restart: S.scene.vstate === 'stop' }));
    on('vstop', () => act({ t: 'scene', vstate: 'stop' }));
    on('vre', () => act({ t: 'scene', vstate: 'play', restart: true }));
    on('vloop', () => act({ t: 'scene', loop: !S.scene.loop }));
    if ($('#vvol')) $('#vvol').onchange = (e) => act({ t: 'scene', vvol: +e.target.value });
    v.querySelectorAll('[data-up]').forEach((b) => (b.onclick = () => pickUpload(b.dataset.up)));
  }
  // foto dalla regia: piu' leggere prima di partire (le gif animate e i png piccoli restano come sono)
  async function light(f) {
    if (!/^image\//.test(f.type) || /gif|webp|svg/.test(f.type) || (/png/.test(f.type) && f.size < 2e6)) return f;
    try { const b = await shrink(f); return b === f ? f : new File([b], (f.name || 'foto').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' }); } catch { return f; }
  }
  function pickUpload(accept) {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = accept; inp.multiple = true;
    inp.onchange = async () => {
      const files = [...inp.files];
      for (let i = 0; i < files.length; i++) await uploadMedia(await light(files[i]), files.length > 1 ? ` (${i + 1} di ${files.length})` : '');
    };
    inp.click();
  }
  function uploadMedia(file, nth = '') {
    return new Promise((done) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/media');
    x.setRequestHeader('x-room', K); x.setRequestHeader('x-regia', rk);
    x.setRequestHeader('x-name', encodeURIComponent(file.name || (file.type.startsWith('video') ? 'video.mp4' : 'foto.jpg')));
    const bar = document.createElement('div'); bar.className = 'upbar'; bar.innerHTML = `<i></i><span>Carico${nth}…</span>`; document.body.append(bar);
    x.upload.onprogress = (e) => { if (e.lengthComputable) { const p = Math.round((e.loaded / e.total) * 100); bar.firstChild.style.width = p + '%'; bar.lastChild.textContent = `Carico${nth}… ${p}%`; } };
    x.onload = () => { bar.remove(); let r = {}; try { r = JSON.parse(x.responseText); } catch { /* */ } if (x.status === 200) toast(`Caricato${nth}`); else toast(r.error || `Errore ${x.status}`, true); done(); };
    x.onerror = () => { bar.remove(); toast('Caricamento non riuscito', true); done(); };
    x.send(file);
    });
  }

  // ---------------------------------------------------------------- microfono e suoni (in qualsiasi modalita')
  const SOUNDS = { applausi: '👏 Applausi', tamburi: '🥁 Rullo', badumtss: '🥁 Ba-dum-tss', trombetta: '🎺 Trombetta triste', vittoria: '🎺 Fanfara',
    ding: '🔔 Ding', sirena: '🚨 Sirena', clacson: '📯 Trombone', grilli: '🦗 Grilli', boing: '🌀 Boing', suspense: '😱 Suspense', risata: '😂 Risata' };
  // regolazioni dell'effetto: semitoni per tutti, e per il Trap intensita', velocita' e tonalita'
  const NOTE = ['Do', 'Do#', 'Re', 'Mib', 'Mi', 'Fa', 'Fa#', 'Sol', 'Lab', 'La', 'Sib', 'Si'];
  const SCALES = [['auto', 'Del brano (automatica)'], ['cromatica', 'Tutte le note'], ...NOTE.flatMap((x, i) => [[`${i}-major`, `${x} maggiore`], [`${i}-minor`, `${x} minore`]])];
  const MP_FMT = { autotune: (v) => (v >= 0.95 ? 'pieno' : v < 0.05 ? 'spento' : `${Math.round(v * 100)}%`), velocita: (v) => (v >= 0.95 ? 'netta (trap)' : v < 0.3 ? 'morbida' : `${Math.round(v * 100)}%`) };
  function micParams(n) {
    const p = n.fxp || {};
    if (n.native === false) return '<p class="sub">Semitoni e autotune funzionano con l\'audio a bassa latenza (sul PC: Impostazioni → Audio).</p>';
    const pitch = +(p.pitch || 0);
    let h = `<label class="lbl">Tono della voce (semitoni)</label>
      <div class="stepper"><button class="btn" data-pitch="-1">−</button><span class="v">${pitch > 0 ? '+' : ''}${pitch}</span><button class="btn" data-pitch="1">+</button>${pitch ? '<button class="btn sm" data-pitch="0">azzera</button>' : ''}</div>`;
    if (n.fx === 'trap') {
      const rng = (key, label) => `<label class="lbl">${label}: <span class="v">${MP_FMT[key](+(p[key] ?? 1))}</span></label><input type="range" data-mp="${key}" min="0" max="1" step="0.05" value="${p[key] ?? 1}">`;
      h += `<div class="card" style="margin-top:10px"><b>💎 Trap</b> <small style="color:var(--muted)">latenza minima: la voce esce subito</small>
        ${rng('autotune', 'Intensità')}${rng('velocita', 'Velocità')}
        <label class="lbl">Tonalità${n.keyname ? ` <small style="color:var(--muted)">(brano: ${esc(n.keyname)})</small>` : ''}</label><select data-mp="scala">${SCALES.map(([v, l]) => `<option value="${v}" ${String(p.scala || 'auto') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
        ${!n.song_id && (p.scala || 'auto') === 'auto' ? '<p class="sub" style="margin:6px 0 0">Senza canzone, «automatica» corregge su tutte le note.</p>' : ''}
        <p class="sub" style="margin:8px 0 0">⚠️ Sulla Scarlett il tasto <b>Direct Monitor</b> deve essere spento: se è acceso dalle casse esce anche la voce naturale e l'effetto sparisce.</p></div>`;
    }
    return h;
  }
  // microfono: lo stesso blocco nella scheda Microfono e nella scheda Karaoke (eventi "delegati": sopravvive agli aggiornamenti)
  const FRAMES = [['natale', '🎄 Natale'], ['capodanno', '🥂 Capodanno'], ['compleanno', '🎂 Compleanno'], ['halloween', '🎃 Halloween'], ['carnevale', '🎭 Carnevale'],
    ['sanvalentino', '💘 San Valentino'], ['pasqua', '🐣 Pasqua'], ['laurea', '🎓 Laurea'], ['matrimonio', '💍 Matrimonio'], ['bimbi', '🧸 Bimbi'], ['estate', '🏖️ Estate'],
    ['neon', '💡 Neon \'80'], ['polaroid', '📷 Polaroid'], ['cinema', '🎬 Cinema']];
  const FXL = [['naturale', '🎤 Naturale'], ['trap', '💎 Trap'], ['elio', '🐿️ Elio'], ['orco', '👹 Orco'], ['robot', '🤖 Robot'], ['radio', '📻 Radio'], ['stadio', '🏟️ Stadio']];
  function micCore(n) {
    const vol = n.micvol ?? 1;
    return `<div class="row"><button class="btn grow ${n.mic ? 'ok' : ''}" data-mon="1">${n.mic ? '🎙️ Acceso (tocca per spegnere)' : '🎙️ Spento (tocca per accendere)'}</button></div>
      <label class="lbl">Volume voce: <span class="vv">${Math.round(vol * 100)}%</span></label><input type="range" data-mvol="1" min="0" max="2" step="0.05" value="${vol}">
      <label class="lbl">Effetto voce</label><div class="chips">${FXL.map(([id, l]) => `<button class="chip ${n.fx === id ? 'on' : ''}" data-fx="${id}">${l}</button>`).join('')}</div>
      ${micParams(n)}`;
  }
  function bindMicCore(root) {
    if (!root || root._mic) return;
    root._mic = true;
    const k = (action, value) => act({ t: 'karaoke', action, value });
    const par = (key, v) => k('fxparam', { k: key, v });
    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-mon],[data-fx],[data-pitch]');
      if (!b || !root.contains(b)) return;
      const n = S.staff.now || {};
      if (b.dataset.mon) k('mic', !n.mic);
      else if (b.dataset.fx) k('fx', b.dataset.fx);
      else par('pitch', Math.max(-12, Math.min(12, b.dataset.pitch === '0' ? 0 : +(n.fxp?.pitch || 0) + +b.dataset.pitch)));
    });
    root.addEventListener('input', (e) => {
      const el = e.target;
      if (el.dataset.mvol) { const o = el.previousElementSibling?.querySelector('.vv'); if (o) o.textContent = `${Math.round(el.value * 100)}%`; }
      else if (el.dataset.mp && el.tagName !== 'SELECT') { const o = el.previousElementSibling?.querySelector('.v'); if (o) o.textContent = MP_FMT[el.dataset.mp](+el.value); }
    });
    root.addEventListener('change', (e) => {
      const el = e.target;
      if (el.dataset.mvol) k('micvol', +el.value);
      else if (el.dataset.mp) par(el.dataset.mp, el.tagName === 'SELECT' ? el.value : +el.value);
    });
  }
  function vMic() {
    const n = S.staff.now || {};
    const mine = media('suono');
    const changed = setView(`<h2>Microfono</h2><div id="micbox">${micCore(n)}</div>
      <label class="aut" style="margin-top:14px"><input type="checkbox" id="gsnd2" ${S.staff.guest_sounds ? 'checked' : ''}><span>🔊 Gli ospiti possono far partire suoni e registrarne di loro (uno ogni 10 secondi)</span></label>
      <h2 style="margin-top:22px">Suoni</h2><div class="sboard">${(S.staff.sounds || []).map((id) => `<button data-snd="${id}">${SOUNDS[id] || id}</button>`).join('')}${mine.map((x) => `<button class="own" data-snd="${esc(x.id)}">🎵 ${esc(x.name)}</button>`).join('')}</div>
      <div class="row" style="margin-top:10px"><button class="btn grow no" data-snd="stop">⏹ Ferma i suoni</button></div>
      <button class="btn block" data-up="audio/*" style="margin-top:10px">🎵 Aggiungi un suono dal telefono</button>`);
    built = 'mic';
    bindMicCore($('#micbox'));
    if (!changed) return;
    if ($('#gsnd2')) $('#gsnd2').onchange = (e) => act({ t: 'settings', guest_sounds: e.target.checked });
    $('#view').querySelectorAll('[data-snd]').forEach((b) => (b.onclick = () => { send({ t: 'sound', id: b.dataset.snd }); b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 300); }));
    $('#view').querySelectorAll('[data-up]').forEach((b) => (b.onclick = () => pickUpload(b.dataset.up)));
  }

  function vGente() {
    const st = S.staff; built = 'gente';
    const pts = new Map((st.classifica || []).map((r) => [r.id, r.points]));
    const rows = st.players_all.map((p) => ({ ...p, points: pts.get(p.id) || 0 })).sort((x, y) => y.points - x.points || x.nick.localeCompare(y.nick));
    const board = `<h2>🏆 Classifica della serata</h2><p class="sub" style="margin-top:-4px">Tocca i punti per scriverli a mano.</p>
      ${rows.map((p, i) => `<div class="card sc-row"><span class="sc-pos">${i + 1}</span><b style="color:${esc(p.color)}">●</b><div class="grow sc-nick">${esc(p.nick)}</div>
        <button class="btn sm" data-sc="${p.id}" data-v="-10">−10</button><button class="sc-pts" data-set="${p.id}" data-n="${esc(p.nick)}">${p.points}</button><button class="btn sm" data-sc="${p.id}" data-v="10">+10</button>
        <button class="btn sm" data-scdel="${p.id}" data-n="${esc(p.nick)}" title="Togli dalla classifica" ${p.points ? '' : 'disabled'}>✕</button></div>`).join('') || '<p class="sub">Ancora nessuno.</p>'}
      ${rows.length ? '<button class="btn sm block no" id="sc-reset" style="margin-top:8px">Azzera tutta la classifica</button>' : ''}`;
    if (!setView(`${board}<h2>Giocatori (${st.players_all.length})</h2>${st.players_all.map((p) => `<div class="card row"><b style="color:${esc(p.color)}">●</b><div class="grow">${esc(p.nick)} ${p.online ? '' : '<span class="pill">offline</span>'}</div><button class="btn sm no" data-k="${p.id}">Espelli</button></div>`).join('') || '<p class="sub">Ancora nessuno.</p>'}
      <h3>Impostazioni</h3><label class="lbl">Brani in attesa per ospite: ${st.settings.max_songs}</label><input type="range" id="ms" min="1" max="5" value="${st.settings.max_songs}">
      <label class="lbl">Punti bonus a chi carica l'immagine indovinata: ${st.settings.image_bonus_uploader}</label><input type="range" id="ib" min="0" max="100" step="10" value="${st.settings.image_bonus_uploader}">`)) return;
    $('#view').querySelectorAll('[data-k]').forEach((b) => (b.onclick = () => { if (confirm('Espellere questo giocatore?')) act({ t: 'kick', id: b.dataset.k }); }));
    const V = $('#view');
    V.querySelectorAll('[data-sc]').forEach((b) => (b.onclick = () => act({ t: 'score', op: 'add', pid: b.dataset.sc, v: +b.dataset.v })));
    V.querySelectorAll('[data-set]').forEach((b) => (b.onclick = () => {
      const v = prompt(`Punti di ${b.dataset.n}:`, b.textContent);
      if (v != null && v.trim() !== '' && !Number.isNaN(+v)) act({ t: 'score', op: 'set', pid: b.dataset.set, v: Math.round(+v) }, 'Punteggio aggiornato');
    }));
    V.querySelectorAll('[data-scdel]').forEach((b) => (b.onclick = () => { if (confirm(`Togliere ${b.dataset.n} dalla classifica (punti a zero)?`)) act({ t: 'score', op: 'remove', pid: b.dataset.scdel }); }));
    const rs = $('#sc-reset'); if (rs) rs.onclick = () => { if (confirm('Azzerare tutti i punti della serata (quiz, immagini e giochi)?')) act({ t: 'reset_scores', kind: 'tutto' }, 'Classifica azzerata'); };
    $('#ms').onchange = (e) => act({ t: 'settings', max_songs: +e.target.value });
    $('#ib').onchange = (e) => act({ t: 'settings', image_bonus_uploader: +e.target.value });
  }

  // le viste "vive" non vanno ridisegnate mentre si scrive in un campo
  const _render = render;
  render = function () {
    const a = document.activeElement;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && ['gente', 'giochi'].includes(built) && S && S.role === 'regia') return;
    _render();
  };
  connect();
})();

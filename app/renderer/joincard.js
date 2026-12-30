// Riquadro "Entra nella festa": QR e chi è collegato, sopra a tutto quello che c'è sullo schermo
// (karaoke, giochi, sfondo, video). Lo accende la regia dal telefono; non ferma niente e non
// intercetta clic, così sul PC si continua a lavorare.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sameQr = (a, b) => String(a || '').replace(/[?&]t=\d+/, '') === String(b || '').replace(/[?&]t=\d+/, '');

export class JoinCard {
  constructor(parent = document.body) {
    this.el = document.createElement('div');
    this.el.id = 'joincard';
    this.el.className = 'hidden';
    parent.append(this.el);
    this.seen = null;          // giocatori già visti: i nuovi arrivati si salutano
    this.hello = [];           // [{nick, color, until}]
    this.qr = '';
    this.key = '';
    setInterval(() => { if (this.hello.length && this.hello.some((h) => h.until < Date.now())) this.paint(); }, 1000);
  }

  render(st, qrSrc, wifi) {
    this.wifi = wifi || null;       // {src, ssid}: offline si entra in due passi, prima il Wi-Fi e poi il gioco
    this.st = st;
    const players = (st?.players || []).filter((p) => p.online);
    // nuovi arrivati (anche a riquadro spento, così quando lo si accende non saluta tutti insieme)
    const ids = new Set((st?.players || []).map((p) => p.id));
    if (this.seen) {
      for (const p of st?.players || []) {
        if (!this.seen.has(p.id)) this.hello.push({ nick: p.nick, color: p.color, until: Date.now() + 6000 });
      }
    }
    this.seen = ids;
    if (qrSrc && !sameQr(qrSrc, this.qr)) this.qr = qrSrc;
    this.players = players;
    this.paint();
  }

  paint() {
    const jc = this.st?.joincard;
    const show = jc?.show || ['qr'];
    const wantQr = show.includes('qr');
    const on = !!(jc && jc.on && (this.qr || !wantQr));
    this.hello = this.hello.filter((h) => h.until > Date.now());
    if (!on) { this.el.className = 'hidden'; this.key = ''; return; }
    const big = jc.size === 'grande';
    const ps = this.players || [];
    const waiting = (this.st.staff?.pending_players || []).length;
    const hello = this.hello.at(-1);
    const songs = (this.st.setlist || []).slice(0, big ? 8 : 4);
    const board = (jc.board || []).slice(0, big ? 10 : 5);
    const key = JSON.stringify([big, show, this.qr.replace(/[?&]t=\d+/, ''), this.wifi, ps.map((p) => p.id + p.nick), waiting, hello?.nick || '',
      songs.map((x) => [x.title, x.by]), board.map((r) => [r.id, r.points])]);
    if (key === this.key) return;
    const first = !this.key || this.el.className === 'hidden';
    this.key = key;
    this.el.className = big ? 'big' : 'corner';

    const parts = [];
    if (wantQr && this.qr) {
      const max = big ? 40 : 8;
      const shown = big ? ps.slice(0, max) : ps.slice(-max).reverse();          // nell'angolo: gli ultimi arrivati
      const names = shown.map((p) => `<span class="jc-p" style="--c:${esc(p.color)}">${esc(p.nick)}</span>`).join('')
        + (ps.length > shown.length ? `<span class="jc-more">+${ps.length - shown.length}</span>` : '');
      parts.push(`<div class="jc-sec jc-join${this.wifi ? ' jc-two' : ''}">${this.wifi
        ? `<div class="jc-steps"><div class="jc-step"><div class="jc-n"><b>1</b> Entra nel Wi-Fi</div><div class="jc-qr"><img src="${esc(this.wifi.src)}" alt=""></div><div class="jc-sub">${esc(this.wifi.ssid)}</div></div>
           <div class="jc-step"><div class="jc-n"><b>2</b> Apri il gioco</div><div class="jc-qr"><img src="${esc(this.qr)}" alt=""></div><div class="jc-sub">Se dice «senza internet», resta connesso</div></div></div>`
        : `<div class="jc-qr"><img src="${esc(this.qr)}" alt=""></div>`}
        <div class="jc-info">
          <div class="jc-title">${big ? 'Entra nella festa! 🎤' : 'Entra anche tu! 🎤'}</div>
          <div class="jc-sub">${this.wifi ? 'Inquadra il QR 1, poi il QR 2' : 'Inquadra con la fotocamera del telefono'}</div>
          <div class="jc-count"><b>${ps.length}</b> ${ps.length === 1 ? 'collegato' : 'collegati'}${waiting ? `<small> · ${waiting} in arrivo</small>` : ''}</div>
          ${hello ? `<div class="jc-hello" style="--c:${esc(hello.color)}">👋 Ecco <b>${esc(hello.nick)}</b>!</div>` : ''}
          ${ps.length ? `<div class="jc-names">${names}</div>` : '<div class="jc-sub">Ancora nessuno: sii il primo!</div>'}
        </div></div>`);
    }
    if (show.includes('scaletta')) {
      parts.push(`<div class="jc-sec jc-list"><div class="jc-h">🎵 Prossime canzoni</div>${songs.length
        ? `<ol>${songs.map((x) => `<li><b>${esc(x.title)}</b>${x.artist ? `<span class="jc-a"> · ${esc(x.artist)}</span>` : ''}${x.by ? `<div class="jc-by">scelta da ${esc(x.by)}</div>` : ''}</li>`).join('')}</ol>`
        : '<div class="jc-sub">La scaletta è vuota: chiedi una canzone dal telefono!</div>'}</div>`);
    }
    if (show.includes('classifica')) {
      const medal = ['🥇', '🥈', '🥉'];
      parts.push(`<div class="jc-sec jc-list"><div class="jc-h">🏆 Classifica della serata</div>${board.length
        ? `<div class="jc-board">${board.map((r, i) => `<div class="jc-row"><span class="jc-pos">${medal[i] || i + 1}</span><span class="jc-p" style="--c:${esc(r.color)}">${esc(r.nick)}</span><b>${r.points}</b></div>`).join('')}</div>`
        : '<div class="jc-sub">Ancora nessun punto: si parte al primo gioco!</div>'}</div>`);
    }
    this.el.innerHTML = `<div class="jc-box${first ? ' jc-in' : ''}">${parts.join('')}</div>`;
  }
}

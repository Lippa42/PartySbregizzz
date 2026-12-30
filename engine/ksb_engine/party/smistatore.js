// Smistatore di Party!: gira su Cloudflare (Worker + un Durable Object, piano gratuito) con un indirizzo fisso.
// I telefoni si collegano qui e ci restano; il computer della festa apre verso qui UN solo collegamento in uscita.
// Se la linea del computer cade, i telefoni aspettano collegati e tutto riprende da dov'era. Qui non si calcola
// e non si salva niente: passa solo il traffico.
//
// Pacchetti numerati in tutti e due i versi, tenuti finche' l'altro non conferma: dopo una caduta si rimandano.
//   testo   {n, a, m: [[op, id, …], …]}     binario  [n u32][a u32][id u32][fine u8] dati
//   op dal computer:  d id testo | c id | s id stato intestazioni
//   op verso il computer:  o id | d id testo | c id | r id metodo percorso intestazioni haCorpo | x id
const VERSION = 1;
const DOWN_AFTER = 12000;      // il computer scrive almeno ogni 4 s
const MAX_OUT = 8 * 1024 * 1024;
const WINDOW = 1024 * 1024;
const CHUNK = 128 * 1024;
const MAX_PHONES = 200;
const PASS = ['content-type', 'range', 'if-none-match', 'if-modified-since', 'user-agent'];

export default {
  fetch(req, env) {
    return env.STANZA.get(env.STANZA.idFromName('festa')).fetch(req);
  },
};

const waitPage = () => new Response(`<!doctype html><html lang="it"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Party!</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0714;color:#fff;font-family:system-ui;text-align:center}p{color:#bbb}</style>
<div><div style="font-size:64px">🎉</div><h2>Un attimo…</h2><p>La festa si sta collegando.<br>Questa pagina riprova da sola.</p></div>
<script>setTimeout(()=>location.reload(),4000)</script></html>`,
{ status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '4' } });

async function sameKey(a, b) {
  const h = (s) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s || '')));
  const [x, y] = (await Promise.all([h(a), h(b)])).map((v) => new Uint8Array(v));
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0 && !!b;
}

export class Stanza {
  constructor(state, env) {
    this.env = env;
    this.inst = crypto.randomUUID();
    this.phones = new Map();     // id -> ws
    this.reqs = new Map();       // id -> richiesta in corso
    this.cache = new Map();      // /s/app.js?v=… : il computer lo manda una volta sola
    this.cacheSize = 0;
    this.nextId = 1;
    this.mac = null;
    this.sess = null;
    this.up = false;
    this.seen = 0;               // ultimo segno di vita del computer
    this.downAt = 0;
    this.timer = null;
    this.reset();
  }

  reset() {
    this.out = []; this.outSize = 0; this.outN = 0; this.inN = 0; this.waiters = [];
    this.batch = []; this.flushing = false; this.acksent = -1;
  }

  // ------------------------------------------------------------ verso il computer
  op(...m) {
    this.batch.push(m);
    if (!this.flushing) { this.flushing = true; queueMicrotask(() => this.flush()); }
  }
  flush() {
    this.flushing = false;
    if (!this.batch.length) return;
    const m = this.batch; this.batch = [];
    const n = ++this.outN;
    this.push(n, JSON.stringify({ n, a: this.inN, m }));
  }
  bytes(id, data, end) {
    this.flush();
    const n = ++this.outN;
    const b = new Uint8Array(13 + data.byteLength), v = new DataView(b.buffer);
    v.setUint32(0, n); v.setUint32(4, this.inN); v.setUint32(8, id); v.setUint8(12, end ? 1 : 0);
    b.set(data, 13);
    this.push(n, b);
  }
  push(n, data) {
    const size = data.length;
    this.out.push([n, data, size]); this.outSize += size;
    if (this.outSize > MAX_OUT) { this.restart(); return; }
    if (this.mac) try { this.mac.send(data); } catch { this.lost(this.mac); }
  }
  acked(a) {
    while (this.out.length && this.out[0][0] <= a) this.outSize -= this.out.shift()[2];
    if (this.outSize < WINDOW) this.waiters.splice(0).forEach((f) => f());
  }
  room() { return this.outSize < WINDOW ? null : new Promise((r) => this.waiters.push(r)); }

  // il filo si e' spezzato troppo a lungo o il programma e' stato riavviato: i telefoni rientrano da soli
  restart() {
    for (const ws of this.phones.values()) try { ws.close(1012, 'riavvio'); } catch { /* gia' chiuso */ }
    for (const r of this.reqs.values()) r.fail();
    this.phones.clear(); this.reqs.clear();
    const w = this.waiters; this.reset(); w.forEach((f) => f());
    const m = this.mac; this.mac = null; this.sess = null;
    if (m) try { m.close(1012, 'riavvio'); } catch { /* gia' chiuso */ }
  }

  // ------------------------------------------------------------ il computer della festa
  async macSocket(ws) {
    ws.accept();
    ws.binaryType = 'arraybuffer';
    let ok = false;
    const late = setTimeout(() => { if (!ok) ws.close(4401, 'chiave'); }, 8000);
    ws.addEventListener('message', async (e) => {
      if (this.mac === ws) { this.fromMac(e.data); return; }
      if (ok || typeof e.data !== 'string') return;          // un collegamento vecchio, gia' sostituito
      ok = true; clearTimeout(late);
      let h; try { h = JSON.parse(e.data); } catch { h = {}; }
      if (!(await sameKey(h.key, this.env.CHIAVE))) { ws.close(4401, 'chiave'); return; }
      const old = this.mac; this.mac = null;
      if (old) try { old.close(4409, 'sostituito'); } catch { /* gia' chiuso */ }
      const low = this.out.length ? this.out[0][0] : this.outN + 1;
      const resume = h.sess === this.sess && h.inst === this.inst && h.low <= this.inN + 1 && low <= h.last + 1;
      if (!resume) { this.restart(); this.sess = h.sess; }
      this.mac = ws; this.seen = Date.now();
      ws.send(JSON.stringify({ inst: this.inst, resume, last: this.inN, ver: VERSION }));
      if (resume) { this.acked(h.last); for (const x of this.out) ws.send(x[1]); }
      this.setUp(true);
    });
    const gone = () => { clearTimeout(late); this.lost(ws); };
    ws.addEventListener('close', gone);
    ws.addEventListener('error', gone);
  }
  lost(ws) {
    if (this.mac !== ws) return;
    this.mac = null;
    this.setUp(false);
  }
  setUp(up) {
    if (up !== this.up) {
      this.up = up;
      if (!up) this.downAt = Date.now();
      this.tell();
    }
    if (!this.timer) this.timer = setInterval(() => this.tick(), 3000);
  }
  tell() {
    const s = JSON.stringify({ t: 'linea', up: this.up });
    for (const ws of this.phones.values()) try { ws.send(s); } catch { /* sta chiudendo */ }
  }
  tick() {
    const now = Date.now();
    if (this.mac && now - this.seen > DOWN_AFTER) { const m = this.mac; this.lost(m); try { m.close(4408, 'muto'); } catch { /* gia' chiuso */ } }
    if (!this.up && now - (this.told || 0) > 8500) { this.told = now; this.tell(); }     // i telefoni non pensino di essere soli
    for (const r of [...this.reqs.values()]) if (now - r.at > (r.page ? 12000 : 45000)) { this.op('x', r.id); r.fail(); }
    if (!this.mac && !this.phones.size && !this.reqs.size) { clearInterval(this.timer); this.timer = null; }
  }
  fromMac(data) {
    this.seen = Date.now();
    if (!this.up) this.setUp(true);
    if (typeof data === 'string') {
      const f = JSON.parse(data);
      this.acked(f.a || 0);
      if (!f.n) { if (f.hb) this.acksent = -1; this.ack(); return; }     // a ogni battito si risponde sempre
      if (f.n !== this.inN + 1) return;                       // gia' visto
      this.inN = f.n;
      for (const m of f.m) {
        if (m[0] === 'd') { const ws = this.phones.get(m[1]); if (ws) try { ws.send(m[2]); } catch { /* sta chiudendo */ } }
        else if (m[0] === 'c') { const ws = this.phones.get(m[1]); this.phones.delete(m[1]); if (ws) try { ws.close(1000); } catch { /* gia' chiuso */ } }
        else if (m[0] === 's') this.reqs.get(m[1])?.head(m[2], m[3]);
      }
    } else {
      const v = new DataView(data);
      this.acked(v.getUint32(4));
      const n = v.getUint32(0);
      if (n !== this.inN + 1) return;
      this.inN = n;
      this.reqs.get(v.getUint32(8))?.body(new Uint8Array(data, 13), v.getUint8(12) === 1);
    }
    this.ack();
  }
  ack() { if (this.mac && this.inN !== this.acksent) { this.acksent = this.inN; try { this.mac.send(`{"a":${this.inN}}`); } catch { /* sta chiudendo */ } } }

  // ------------------------------------------------------------ i telefoni
  phoneSocket(ws) {
    ws.accept();
    const id = this.nextId++;
    this.phones.set(id, ws);
    this.op('o', id);
    ws.addEventListener('message', (e) => {
      if (this.phones.get(id) !== ws || typeof e.data !== 'string' || e.data.length > 60000) return;
      // a linea caduta da un pezzo non si accumulano tocchi vecchi (l'ingresso pero' si')
      if (!this.up && Date.now() - this.downAt > 20000 && !e.data.includes('"hello"')) return;
      this.op('d', id, e.data);
    });
    const gone = () => { if (this.phones.get(id) === ws) { this.phones.delete(id); this.op('c', id); } };
    ws.addEventListener('close', () => { gone(); try { ws.close(); } catch { /* gia' chiuso */ } });
    ws.addEventListener('error', gone);
    if (!this.up) ws.send('{"t":"linea","up":false}');
    this.setUp(this.up);
  }

  async http(req, url) {
    const path = url.pathname + url.search;
    const keep = req.method === 'GET' && url.pathname.startsWith('/s/') && url.search.includes('v=');
    const hit = keep && this.cache.get(path);
    if (hit) return new Response(hit.body, { headers: hit.headers });
    if (!this.up && Date.now() - this.downAt > 15000) return url.pathname === '/' ? waitPage() : new Response('non collegato', { status: 503 });
    const headers = {};
    for (const [k, v] of req.headers) if (PASS.includes(k) || (k.startsWith('x-') && !k.startsWith('x-forwarded') && k !== 'x-real-ip')) headers[k] = v;
    const id = this.nextId++;
    const has = !!req.body;
    let head, fail;
    const answer = new Promise((a, b) => { head = a; fail = b; });
    const { readable, writable } = new TransformStream();
    const w = writable.getWriter();
    const saved = keep ? [] : null;
    let hdr = null, started = false;
    const r = {
      id, at: Date.now(), page: url.pathname === '/',
      head: (status, h) => { r.at = Date.now(); hdr = h; started = true; head(new Response([204, 304].includes(status) ? null : readable, { status, headers: h })); if (keep && status !== 200) saved.off = true; },
      body: (b, end) => {
        r.at = Date.now();
        if (b.length) { const c = b.slice(); w.write(c).catch(() => {}); saved?.push(c); }
        if (!end) return;
        w.close().catch(() => {});
        this.reqs.delete(id);
        if (saved && !saved.off) this.keep(path, saved, hdr);
      },
      fail: () => { this.reqs.delete(id); if (started) w.abort('linea').catch(() => {}); else fail(new Error('linea')); },
    };
    this.reqs.set(id, r);
    this.setUp(this.up);
    this.op('r', id, req.method, path, headers, has);
    if (has) this.upload(req, r);
    try { return await answer; } catch { return url.pathname === '/' ? waitPage() : new Response('non collegato', { status: 503 }); }
  }
  async upload(req, r) {
    try {
      for await (const part of req.body) {
        for (let i = 0; i < part.byteLength; i += CHUNK) {
          await this.room();
          if (!this.reqs.has(r.id)) return;
          r.at = Date.now();
          this.bytes(r.id, part.subarray(i, i + CHUNK), false);
        }
      }
      if (this.reqs.has(r.id)) this.bytes(r.id, new Uint8Array(0), true);
    } catch { this.op('x', r.id); r.fail(); }
  }
  keep(path, parts, headers) {
    const size = parts.reduce((a, b) => a + b.length, 0);
    if (size > 2e6) return;
    if (this.cacheSize + size > 8e6) { this.cache.clear(); this.cacheSize = 0; }
    const body = new Uint8Array(size);
    let o = 0; for (const p of parts) { body.set(p, o); o += p.length; }
    this.cache.set(path, { body, headers }); this.cacheSize += size;
  }

  async fetch(req) {
    const url = new URL(req.url);
    if (req.headers.get('upgrade') === 'websocket') {
      const [client, server] = Object.values(new WebSocketPair());
      if (url.pathname === '/_mac') this.macSocket(server);
      else if (url.pathname === '/ws' && this.phones.size < MAX_PHONES) this.phoneSocket(server);
      else return new Response('no', { status: 404 });
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === '/_mac') return Response.json({ party: VERSION, up: this.up });
    return this.http(req, url);
  }
}

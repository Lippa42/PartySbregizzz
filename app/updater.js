'use strict';
// Aggiornamenti senza reinstallare: il codice nuovo (app + motore) si scarica dalla repo GitHub
// pubblica e finisce nella cartella dei dati; al riavvio "launcher.js" fa partire quello.
// Electron, Python e i componenti restano quelli installati (il motore reinstalla da solo le
// librerie Python se la nuova versione ne chiede di diverse).
const { net } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { newer } = require('./updver');

const REPO = 'Lippa42/PartySbregizzz';
const isWin = process.platform === 'win32';

class Updater {
  constructor(dir, builtin, current) {
    this.dir = dir; this.builtin = builtin; this.current = current;
  }
  get enabled() { return !!this.dir; }
  stateFile() { return path.join(this.dir, 'attuale.json'); }
  state() { try { return JSON.parse(fs.readFileSync(this.stateFile(), 'utf8')); } catch { return null; } }
  writeState(s) { fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(this.stateFile(), JSON.stringify(s, null, 2)); }

  /** l'aggiornamento in uso e' partito bene: azzera i tentativi */
  confirmBoot() {
    const s = this.state();
    if (s && process.env.KSB_CODE_VERSION === s.version && s.tries) { s.tries = 0; this.writeState(s); }
  }

  info() {
    const s = this.state();
    return { enabled: this.enabled, builtin: this.builtin, current: this.current, running_update: !!process.env.KSB_CODE_ROOT,
      failed: s && s.bad ? s.version : null, repo: REPO };
  }

  async check() {
    if (!this.enabled) return { ...this.info(), error: 'La versione portatile si aggiorna con la chiavetta' };
    const r = await net.fetch(`https://raw.githubusercontent.com/${REPO}/main/versione.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status === 404 ? 'Non trovo la repo degli aggiornamenti (è privata?)' : `GitHub ha risposto ${r.status}`);
    const v = await r.json();
    const s = this.state();
    // "ref": il commit (o tag, o ramo) da scaricare
    return { ...this.info(), latest: v.version, tag: v.ref || v.tag || `v${v.version}`, note: v.note || '',
      available: newer(v.version, this.current) && !(s && s.bad && s.version === v.version),
      reinstall: !!(v.min_shell && newer(v.min_shell, this.builtin)) };
  }

  async download(url, dest, onProgress) {
    const res = await net.fetch(url);
    if (!res.ok) throw new Error(`Download fallito (${res.status})`);
    const total = Number(res.headers.get('content-length')) || 0;
    const out = fs.createWriteStream(dest);
    const reader = res.body.getReader();
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (!out.write(Buffer.from(value))) await new Promise((ok) => out.once('drain', ok));
      onProgress?.(total ? got / total : 0, got);
    }
    await new Promise((ok, ko) => out.end((e) => (e ? ko(e) : ok())));
  }

  extract(zip, dest) {
    fs.mkdirSync(dest, { recursive: true });
    const tar = isWin ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'unzip';
    let cmd = tar, args = isWin ? ['-xf', zip, '-C', dest] : ['-oq', zip, '-d', dest];
    if (!isWin && !fs.existsSync('/usr/bin/unzip')) { cmd = 'python3'; args = ['-m', 'zipfile', '-e', zip, dest]; }
    return new Promise((ok, ko) => execFile(cmd, args, { windowsHide: true, maxBuffer: 1 << 24 }, (e, _o, err) => (e ? ko(new Error(`Estrazione fallita: ${err || e.message}`)) : ok())));
  }

  /** cerca app/ ed engine/ dentro lo zip estratto (lo zip di GitHub ha una cartella in piu') */
  findRoot(dir, depth = 0) {
    if (fs.existsSync(path.join(dir, 'app', 'main.js')) && fs.existsSync(path.join(dir, 'engine', 'ksb_engine'))) return dir;
    if (depth > 2) return null;
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (d.isDirectory()) { const r = this.findRoot(path.join(dir, d.name), depth + 1); if (r) return r; }
    }
    return null;
  }

  /** installa da uno zip gia' sul disco (scaricato o scelto dall'utente) */
  async install(zip, prog) {
    const tmp = path.join(this.dir, `_estrai-${Date.now()}`);
    try {
      prog?.(0.85, 'Estraggo');
      await this.extract(zip, tmp);
      const root = this.findRoot(tmp);
      if (!root) throw new Error('Questo file non è un aggiornamento di PartySbregizz');
      const version = JSON.parse(fs.readFileSync(path.join(root, 'app', 'package.json'), 'utf8')).version;
      const dest = path.join(this.dir, version);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.mkdirSync(dest, { recursive: true });
      for (const d of ['app', 'engine']) fs.renameSync(path.join(root, d), path.join(dest, d));
      this.writeState({ version, tries: 0, at: new Date().toISOString() });
      // si tengono solo questa versione e quella prima
      const keep = new Set([version, this.current, 'attuale.json']);
      for (const d of fs.readdirSync(this.dir)) if (!keep.has(d) && !d.startsWith('_scarica')) fs.rmSync(path.join(this.dir, d), { recursive: true, force: true });
      prog?.(1, `Pronta la versione ${version}`);
      return { ok: true, version };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  async apply(tag, prog) {
    fs.mkdirSync(this.dir, { recursive: true });
    const zip = path.join(this.dir, '_scarica.zip');
    try {
      await this.download(`https://codeload.github.com/${REPO}/zip/${encodeURIComponent(tag)}`, zip,
        (f, got) => prog?.(0.8 * f, `Scarico… ${(got / 1048576).toFixed(1)} MB`));
      return await this.install(zip, prog);
    } finally {
      fs.rmSync(zip, { force: true });
    }
  }

  /** torna alla versione installata */
  revert() {
    const s = this.state();
    if (s) { s.bad = true; this.writeState(s); }
  }
}

module.exports = { Updater, REPO };

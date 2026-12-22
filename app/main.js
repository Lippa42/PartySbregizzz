'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, Menu, session, screen, systemPreferences } = require('electron');
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { Runtime, soloCanto } = require('./bootstrap');
// Mac Intel (edizione per cantare): si disegna a 1080p anche su una TV 4K. La TV ingrandisce da
// sola, e la scheda video integrata fa un quarto della fatica (scatti e rallentamenti del karaoke).
if (soloCanto && process.platform === 'darwin' && process.env.KSB_FULLRES !== '1') app.commandLine.appendSwitch('force-device-scale-factor', '1');

const APP = 'KaraSbregizz';        // nome delle cartelle dei dati: resta questo anche col nuovo nome dell'app
const TITLE = 'PartySbregizz';
const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

// ----------------------------------------------------------------------------- percorsi
// Versione portatile: se accanto all'eseguibile c'e' "portatile.txt", tutto (componenti,
// modelli, libreria, impostazioni) sta nella cartella dell'app: si copia su chiavetta e parte.
// La chiavetta creata dalla versione Linux scrive "dati=..\dati" e "runtime=locale": i dati stanno accanto
// (condivisi), i componenti Python sul computer (piu' veloce, e non si riempie la chiavetta).
const exeDir = path.dirname(process.execPath);
const portable = !isMac && app.isPackaged && fs.existsSync(path.join(exeDir, 'portatile.txt'));   // su Mac non serve
const portCfg = {};
if (portable) {
  for (const ln of fs.readFileSync(path.join(exeDir, 'portatile.txt'), 'utf8').split(/\r?\n/)) {
    const m = ln.match(/^\s*(dati|runtime)\s*=\s*(.+?)\s*$/);
    if (m) portCfg[m[1]] = m[2];
  }
}
const portData = portable ? path.resolve(exeDir, (portCfg.dati || 'dati').replace(/\\/g, path.sep)) : null;
// l'app si chiama PartySbregizz, ma impostazioni, componenti e dati restano nella cartella di sempre
// (va fatto PRIMA di calcolare le cartelle: altrimenti su Mac e Linux i componenti finiscono in una cartella nuova)
if (!portable) app.setPath('userData', path.join(app.getPath('appData'), APP));
const defaultLocal = isWin ? path.join(process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local'), APP)
  : path.join(app.getPath('userData'), 'local');
const localData = portable && portCfg.runtime !== 'locale' ? portData : defaultLocal;
if (portable) {
  app.setPath('userData', path.join(portData, 'app'));
  process.env.KSB_DATA_DIR = portData;
}
const runtimeDir = process.env.KSB_RUNTIME_DIR || (portable && portCfg.runtime !== 'locale' ? path.join(exeDir, 'runtime') : path.join(defaultLocal, 'runtime'));
const logDir = path.join(localData, 'logs');
// con un aggiornamento scaricato, il motore e' quello accanto al codice nuovo (vedi launcher.js)
const engineDir = process.env.KSB_CODE_ROOT ? path.join(process.env.KSB_CODE_ROOT, 'engine')
  : app.isPackaged ? path.join(process.resourcesPath, 'engine')
  : path.join(__dirname, '..', 'engine');
const codeVersion = process.env.KSB_CODE_VERSION || require('./package.json').version;
const { Updater } = require('./updater');
const updater = new Updater(require('./updver').updatesDir(app, exeDir), process.env.KSB_BUILTIN_VERSION || app.getVersion(), codeVersion);
fs.mkdirSync(logDir, { recursive: true });

const runtime = new Runtime(runtimeDir, engineDir);

let win = null;
let tvWin = null;          // finestra "palco" sulla TV (schermo separato)
let engine = null;           // { proc, port, token, url }
let engineLog = [];
let quitting = false;

function send(ch, data) {
  if (win && !win.isDestroyed()) win.webContents.send(ch, data);
}

function log(line) {
  engineLog.push(line);
  if (engineLog.length > 400) engineLog = engineLog.slice(-400);
  fs.appendFile(path.join(logDir, 'engine.log'), line + '\n', () => {});
  send('engine:log', line);
}

// ----------------------------------------------------------------------------- motore
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function waitHealth(url, token, proc, timeoutMs = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (proc.exitCode !== null) throw new Error('Il motore si e\' chiuso durante l\'avvio');
    try {
      const r = await fetch(`${url}/health`, { headers: { 'X-KSB-Token': token } });
      if (r.ok) return true;
    } catch { /* non ancora pronto */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error('Il motore non risponde');
}

// Motori rimasti appesi da una sessione precedente (chiusura forzata, crash) tengono aperta la scheda audio:
// Windows poi da' «errore di rendering audio» e il microfono non risponde. L'app e' a istanza singola,
// quindi qualsiasi Python del nostro runtime ancora vivo all'avvio e' un avanzo da chiudere.
let staleCleaned = false;
function killStaleEngines() {
  if (staleCleaned) return Promise.resolve();
  staleCleaned = true;
  if (!isWin) return killStalePosix();
  const dir = (path.dirname(runtime.venvDir) + path.sep).replace(/'/g, "''");   // tutto il runtime: venv e Python base di uv
  const ps = `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${dir}', 'OrdinalIgnoreCase') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; $_.ProcessId }`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 15000 }, (err, out) => {
      const ids = String(out || '').trim().split(/\s+/).filter(Boolean);
      if (ids.length) log(`--- chiusi ${ids.length} motori audio rimasti appesi: ${ids.join(', ')}`);
      setTimeout(resolve, ids.length ? 800 : 0);   // il driver ha bisogno di un attimo per liberare la scheda
    });
  });
}

function killStalePosix() {
  // Mac/Linux: processi il cui eseguibile sta nel nostro runtime (motore e lavoratore audio rimasti appesi)
  const dir = path.dirname(runtime.venvDir) + path.sep;
  return new Promise((resolve) => {
    execFile('ps', ['-axo', 'pid=,command='], { timeout: 8000 }, (err, out) => {
      const ids = [];
      for (const line of String(out || '').split('\n')) {
        const m = line.trim().match(/^(\d+)\s+(.*)$/);
        if (!m || Number(m[1]) === process.pid) continue;
        if (m[2].startsWith(dir) || m[2].includes(` ${dir}`)) {
          try { process.kill(Number(m[1]), 'SIGKILL'); ids.push(m[1]); } catch { /* */ }
        }
      }
      if (ids.length) log(`--- chiusi ${ids.length} motori audio rimasti appesi: ${ids.join(', ')}`);
      setTimeout(resolve, ids.length ? 500 : 0);
    });
  });
}

async function startEngine() {
  if (engine && engine.proc.exitCode === null) return publicEngine();
  await killStaleEngines();
  const port = await freePort();
  const token = crypto.randomBytes(16).toString('hex');
  const url = `http://127.0.0.1:${port}`;
  const env = runtime.env({ KSB_TOKEN: token, KSB_BIN_DIR: runtime.binDir, ...(soloCanto ? { KSB_SOLO_CANTO: '1', KSB_LOWPOWER: '1', OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1', VECLIB_MAXIMUM_THREADS: '1' } : {}) });
  if (process.platform === 'linux') {
    // PortAudio: se il sistema non ce l'ha (pacchetto libportaudio2) si usa quella inclusa nell'app
    const sys = ['/usr/lib/x86_64-linux-gnu/libportaudio.so.2', '/lib/x86_64-linux-gnu/libportaudio.so.2', '/usr/lib64/libportaudio.so.2'];
    const own = path.join(process.resourcesPath || '', 'linux-lib');
    if (!sys.some((f) => fs.existsSync(f)) && fs.existsSync(own)) env.LD_LIBRARY_PATH = own + (env.LD_LIBRARY_PATH ? ':' + env.LD_LIBRARY_PATH : '');
    env.PIPEWIRE_LATENCY = env.PIPEWIRE_LATENCY || '128/48000';
  }
  // Node dentro l'app come motore JavaScript di riserva per yt-dlp (YouTube): l'eseguibile di
  // Electron con ELECTRON_RUN_AS_NODE si comporta da "node"
  if (app.isPackaged) { env.KSB_NODE_BIN = process.execPath; env.ELECTRON_RUN_AS_NODE = '1'; }
  log(`--- avvio motore su ${url}`);
  const proc = spawn(runtime.python, ['-m', 'ksb_engine', 'serve', '--port', String(port)],
    { cwd: engineDir, env, windowsHide: true });
  const feed = (b) => b.toString('utf8').split(/\r?\n/).filter(Boolean).forEach(log);
  proc.stdout.on('data', feed);
  proc.stderr.on('data', feed);
  proc.on('exit', (code) => {
    log(`--- motore terminato (codice ${code})`);
    if (!quitting) send('engine:exit', { code });
  });
  engine = { proc, port, token, url };
  await waitHealth(url, token, proc);
  return publicEngine();
}

function publicEngine() {
  return engine ? { url: engine.url, token: engine.token } : null;
}

function stopEngine() {
  if (!engine || engine.proc.exitCode !== null) return;
  if (isWin) execFile('taskkill', ['/pid', String(engine.proc.pid), '/T', '/F'], { windowsHide: true }, () => {});
  else engine.proc.kill('SIGTERM');
}

// ----------------------------------------------------------------------------- finestra
function createWindow() {
  // Su Mac il menu dell'app serve: senza, Cmd+C/Cmd+V nei campi di testo e Cmd+Q non funzionano
  Menu.setApplicationMenu(isMac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' },
    { label: 'Vista', submenu: [{ role: 'togglefullscreen', label: 'Schermo intero' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] },
    { role: 'windowMenu' }]) : null);
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    backgroundColor: '#0b0814',
    title: TITLE,
    icon: path.join(__dirname, 'renderer', 'img', 'icon.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,      // il karaoke non deve rallentare se la finestra perde il fuoco
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => { closeTv(); });
  win.on('enter-full-screen', () => send('win:fullscreen', true));
  win.on('leave-full-screen', () => send('win:fullscreen', false));
  if (process.env.KSB_DEVTOOLS) win.webContents.openDevTools({ mode: 'detach' });
  if (process.env.KSB_SHOTS) {
    win.webContents.on('console-message', (e) => console.log('[renderer]', e.message || ''));
    win.webContents.once('did-finish-load', () =>
      require(path.resolve(process.env.KSB_SHOTS_SCRIPT || path.join(__dirname, 'build', 'shots.js')))(win, process.env.KSB_SHOTS).catch((e) => console.log('SHOTS ERR', e.stack)).finally(() => { quitting = true; stopEngine(); app.exit(0); }));
  }
}

// ----------------------------------------------------------------------------- IPC
ipcMain.handle('setup:status', () => {
  try { if (runtime.fixVenv()) log('Percorso di Python aggiornato (cartella spostata)'); } catch (e) { log(`fixVenv: ${e.message}`); }
  return { status: runtime.status(), state: runtime.state(), runtimeDir, platform: process.platform, portable };
});

ipcMain.handle('setup:run', async (_e, opts = {}) => {
  const onlyRequirements = runtime.status() === 'update' && !opts.full;
  try {
    await runtime.install((p) => send('setup:progress', p), { onlyRequirements });
    return { ok: true };
  } catch (e) {
    log(`Installazione fallita: ${e.stack || e.message}`);
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('engine:start', async () => {
  try {
    setTimeout(() => { try { updater.confirmBoot(); } catch { /* */ } }, 15000);
    await runtime.maybeUpdateYtdlp((l) => send('setup:progress', { log: l, message: 'Aggiorno yt-dlp' }));
    return { ok: true, engine: await startEngine() };
  } catch (e) {
    return { ok: false, error: e.message, log: engineLog.slice(-40) };
  }
});

ipcMain.handle('engine:restart', async () => {
  stopEngine();
  await new Promise((r) => setTimeout(r, 1200));
  engine = null;
  try { return { ok: true, engine: await startEngine() }; } catch (e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('engine:update-ytdlp', async () => {
  stopEngine();
  await new Promise((r) => setTimeout(r, 1200));
  engine = null;
  const updated = await runtime.maybeUpdateYtdlp(log, true);
  try { return { ok: true, updated, engine: await startEngine() }; } catch (e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('engine:log', () => engineLog.slice(-200));

// ----------------------------------------------------------------------------- aggiornamenti
ipcMain.handle('update:info', () => updater.info());
ipcMain.handle('update:check', async () => {
  try { return { ok: true, ...(await updater.check()) }; } catch (e) { return { ok: false, error: e.message, ...updater.info() }; }
});
ipcMain.handle('update:apply', async (_e, tag) => {
  try { return await updater.apply(tag, (f, msg) => send('update:progress', { f, msg })); } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('update:file', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Aggiornamento di PartySbregizz (.zip)', properties: ['openFile'], filters: [{ name: 'Aggiornamento (.zip)', extensions: ['zip'] }] });
  if (r.canceled || !r.filePaths.length) return { ok: false };
  try { return await updater.install(r.filePaths[0], (f, msg) => send('update:progress', { f, msg })); } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('update:revert', () => { updater.revert(); return { ok: true }; });
ipcMain.handle('app:relaunch', () => { quitting = true; stopEngine(); app.relaunch(); setTimeout(() => app.exit(0), 600); });

ipcMain.handle('dialog:open-audio', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Scegli uno o piu\' brani',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Audio', extensions: ['mp3', 'm4a', 'flac', 'wav', 'ogg', 'opus', 'aac', 'wma', 'webm', 'mp4', 'mkv'] }],
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('dialog:open-package', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: `Importa brani ${TITLE}`, properties: ['openFile', 'multiSelections'],
    filters: [{ name: `Brani e raccolte ${TITLE} (.ksb, .ksbc)`, extensions: ['ksb', 'ksbc', 'KSB', 'KSBC'] }],
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('dialog:choose-folder', async (_e, title) => {
  const r = await dialog.showOpenDialog(win, { title: title || 'Scegli una cartella', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('shell:open-path', (_e, p) => shell.openPath(p));
ipcMain.handle('dialog:open-json', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Importa domande', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Domande (JSON)', extensions: ['json'] }] });
  return r.canceled ? [] : r.filePaths;
});

// ----------------------------------------------------------------------------- schermo TV separato
function displaysInfo() {
  const prim = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d) => ({ id: d.id, label: d.label || `Schermo ${d.id}`, w: d.size.width, h: d.size.height, primary: d.id === prim }));
}
function openTv(displayId) {
  const ds = screen.getAllDisplays();
  const d = ds.find((x) => x.id === displayId) || ds.find((x) => x.id !== screen.getPrimaryDisplay().id);
  if (!d) return false;
  if (tvWin && !tvWin.isDestroyed()) { tvWin.setBounds(d.bounds); tvWin.setFullScreen(true); return true; }
  tvWin = new BrowserWindow({
    x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height, frame: false, fullscreen: true,
    backgroundColor: '#000000', title: `${TITLE} TV`, show: false, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  tvWin.loadFile(path.join(__dirname, 'renderer', 'index.html'), { hash: 'tv' });
  tvWin.once('ready-to-show', () => { tvWin.showInactive(); tvWin.setFullScreen(true); });
  tvWin.on('closed', () => { tvWin = null; send('tv:closed', true); });
  return true;
}
function closeTv() { if (tvWin && !tvWin.isDestroyed()) tvWin.close(); tvWin = null; }
ipcMain.handle('tv:displays', () => displaysInfo());
ipcMain.handle('tv:configure', (_e, cfg) => { if (cfg && cfg.mode === 'on') return openTv(cfg.displayId); closeTv(); return false; });
ipcMain.handle('tv:active', () => !!(tvWin && !tvWin.isDestroyed()));
ipcMain.on('tv:send', (_e, m) => { if (tvWin && !tvWin.isDestroyed()) tvWin.webContents.send('tv:msg', m); });
ipcMain.on('console:send', (_e, m) => send('console:msg', m));
ipcMain.handle('shell:open-logs', () => shell.openPath(logDir));
ipcMain.handle('shell:open-external', (_e, url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });
ipcMain.handle('win:toggle-fullscreen', () => { win.setFullScreen(!win.isFullScreen()); return win.isFullScreen(); });
ipcMain.handle('win:set-fullscreen', (_e, v) => { win.setFullScreen(!!v); return win.isFullScreen(); });
ipcMain.handle('app:info', () => ({ version: codeVersion, builtin: app.getVersion(), updated: !!process.env.KSB_CODE_ROOT, runtimeDir, logDir, engineDir, portable, exeDir, platform: process.platform,
  micAccess: isMac ? systemPreferences.getMediaAccessStatus('microphone') : 'granted' }));

// ----------------------------------------------------------------------------- versione portatile
const dirSize = async (d) => {
  let n = 0;
  const walk = async (p) => {
    for (const e of await fs.promises.readdir(p, { withFileTypes: true }).catch(() => [])) {
      const q = path.join(p, e.name);
      if (e.isDirectory()) await walk(q); else n += (await fs.promises.stat(q).catch(() => ({ size: 0 }))).size;
    }
  };
  await walk(d);
  return n;
};

ipcMain.handle('portable:create', async (_e, opts) => {
  const { dest, edition, includeLibrary, libraryDir, modelsDir } = opts;
  const prog = (step, frac, message) => send('portable:progress', { step, frac, message });
  try {
    if (!app.isPackaged) throw new Error('Disponibile solo dall\'app installata (non in sviluppo)');
    const target = path.join(dest, edition === 'leggera' ? `${TITLE} Leggera` : TITLE);
    if (fs.existsSync(target) && fs.readdirSync(target).length) throw new Error(`La cartella esiste gia': ${target}`);
    fs.mkdirSync(target, { recursive: true });

    // 1) programma
    prog('app', 0, 'Copio il programma');
    for (const e of fs.readdirSync(exeDir)) {
      if (['runtime', 'dati', 'portatile.txt'].includes(e)) continue;
      await fs.promises.cp(path.join(exeDir, e), path.join(target, e), { recursive: true });
    }
    fs.writeFileSync(path.join(target, 'portatile.txt'),
      `${TITLE} versione portatile (${edition}).\r\nComponenti, modelli e libreria sono in questa cartella.\r\n`);
    prog('app', 1);

    // 2) componenti Python
    const tRuntime = path.join(target, 'runtime');
    if (edition === 'completa') {
      prog('runtime', 0, 'Copio i componenti (qualche minuto)');
      for (const e of ['python', 'venv', 'bin', 'state.json']) {
        const src = path.join(runtimeDir, e);
        if (fs.existsSync(src)) await fs.promises.cp(src, path.join(tRuntime, e), { recursive: true });
        prog('runtime', ['python', 'venv', 'bin', 'state.json'].indexOf(e) / 4 + 0.25);
      }
    } else {
      const rt = new Runtime(tRuntime, engineDir);
      await rt.install((p) => prog('runtime', p.stepIndex !== undefined && p.frac !== undefined ? (p.stepIndex + p.frac) / p.steps.length : undefined,
        p.log ? p.log.slice(0, 120) : p.message), { cpuOnly: true, reuseBinFrom: runtime.binDir });
    }
    prog('runtime', 1);

    // 3) modelli (gia' scaricati dal motore) e impostazioni
    prog('models', 0, 'Copio i modelli AI');
    const tData = path.join(target, 'dati');
    fs.mkdirSync(tData, { recursive: true });
    if (modelsDir && fs.existsSync(modelsDir)) {
      const keep = opts.keepModels;   // null = tutti; altrimenti solo i file che contengono questi nomi (+ i .json di servizio)
      await fs.promises.cp(modelsDir, path.join(tData, 'models'), {
        recursive: true,
        filter: (src) => {
          if (!keep || fs.statSync(src).isDirectory()) return true;
          const b = path.basename(src);
          return b.endsWith('.json') || keep.some((k) => b.startsWith(k));
        },
      });
    }
    fs.writeFileSync(path.join(tData, 'settings.json'), JSON.stringify(edition === 'leggera' ? { profile: 'cpu' } : {}, null, 2));
    prog('models', 1);

    // 4) libreria
    if (includeLibrary && libraryDir && fs.existsSync(libraryDir)) {
      prog('library', 0, 'Copio la libreria');
      await fs.promises.cp(libraryDir, path.join(tData, 'library'), { recursive: true });
      prog('library', 1);
    }
    const size = await dirSize(target);
    return { ok: true, path: target, size };
  } catch (e) {
    log(`Versione portatile fallita: ${e.stack || e.message}`);
    return { ok: false, error: e.message };
  }
});

// ----------------------------------------------------------------------------- chiavetta (dalla versione Linux)
const stick = require('./stick');
const resDir = () => (app.isPackaged ? process.resourcesPath : path.join(__dirname, 'dist', 'dev-res'));
async function engineDirs() {
  if (!engine) throw new Error('Il motore non è avviato');
  const r = await fetch(`${engine.url}/info`, { headers: { 'X-KSB-Token': engine.token } });
  const i = await r.json();
  return { dataDir: i.data_dir, libDir: i.library_dir };
}
ipcMain.handle('stick:read', (_e, dir) => stick.readStick(dir));
ipcMain.handle('stick:create', async (_e, opts) => {
  const prog = (frac, message) => send('stick:progress', { frac, message });
  try {
    const d = await engineDirs();
    const r = await stick.createOrUpdate({ ...opts, ...d, resDir: resDir(), workDir: runtimeDir, version: app.getVersion(),
      fetchFn: (u) => require('electron').net.fetch(u), prog });
    return { ok: true, ...r };
  } catch (e) {
    log(`Chiavetta non riuscita: ${e.stack || e.message}`);
    return { ok: false, error: e.message };
  }
});
ipcMain.handle('stick:import', async (_e, src) => {
  const prog = (frac, message) => send('stick:progress', { frac, message });
  try {
    const d = await engineDirs();
    const r = await stick.importData({ src, ...d, prog });
    return { ok: true, ...r };
  } catch (e) {
    log(`Copia dalla chiavetta non riuscita: ${e.stack || e.message}`);
    return { ok: false, error: e.message };
  }
});

// ----------------------------------------------------------------------------- ciclo di vita
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    // microfono consentito solo alla nostra finestra
    session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media'));
    session.defaultSession.setPermissionCheckHandler((_wc, perm) => perm === 'media');
    // macOS: il permesso del microfono vale per l'app e per il motore che avvia; lo si chiede subito
    if (isMac && systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
      systemPreferences.askForMediaAccess('microphone').then((ok) => log(`--- permesso microfono macOS: ${ok ? 'concesso' : 'negato'}`)).catch(() => {});
    }
    createWindow();
    screen.on('display-removed', () => { if (tvWin && !screen.getAllDisplays().some((d) => d.id !== screen.getPrimaryDisplay().id)) closeTv(); send('tv:displays-changed', displaysInfo()); });
    screen.on('display-added', () => send('tv:displays-changed', displaysInfo()));
  });
  // Prima si chiude l'audio con calma (rilascia scheda e microfono), poi si spegne il motore.
  // Terminare di forza un processo che tiene aperta la scheda puo' lasciare il driver bloccato.
  let gentleDone = false;
  app.on('before-quit', (e) => {
    quitting = true; closeTv();
    if (gentleDone || !engine || engine.proc.exitCode !== null) { stopEngine(); return; }
    e.preventDefault();
    gentleDone = true;
    const done = () => { stopEngine(); setTimeout(() => app.quit(), 300); };
    const t = setTimeout(done, 2500);
    fetch(`${engine.url}/audio/close`, { method: 'POST', headers: { 'X-KSB-Token': engine.token } })
      .catch(() => {}).finally(() => { clearTimeout(t); done(); });
  });
  app.on('window-all-closed', () => app.quit());
}

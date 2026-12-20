'use strict';
// Chiavetta: dalla versione Linux si creano (e si aggiornano) le versioni per Windows e Mac,
// con dentro libreria, archivio della festa e cartelle del collage. Sugli altri computer si
// importa dalla chiavetta solo quello che manca.
//
//   <chiavetta>/KaraSbregizz/
//       Windows/            programma pronto (parte dalla chiavetta, usa ../dati)
//       Mac/                PartySbregizz-Mac.zip (si apre sul Mac e si trascina in Applicazioni)
//       dati/               libreria, festa_media, party, cartelle_collage, impostazioni
//       ksb-chiavetta.json  cosa c'e' e di che versione
//
// Si usa "original-fs": i file .asar vanno copiati come file, non aperti come archivi.
const fs = process.versions.electron ? require('original-fs') : require('fs');
const fsp = fs.promises;
const path = require('path');
const { execFile } = require('child_process');

const WIN_ELECTRON = process.versions.electron || '45.4.1';       // stessa versione dell'app (45)
const MAC_ELECTRON = '43.8.13';                         // l'ultima che parte su macOS 12 (Mac mini 2014)
const MARKER = 'ksb-chiavetta.json';

const run = (cmd, args, opts = {}) => new Promise((res, rej) =>
  execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, ...opts }, (e, out, err) => (e ? rej(new Error(`${path.basename(cmd)}: ${(err || e.message).toString().slice(-400)}`)) : res(out))));

// ------------------------------------------------------------------ copia "solo il nuovo"
/** copia src -> dst se manca o se e' cambiato (dimensione o data); conserva la data */
async function syncFile(src, dst, st) {
  st = st || await fsp.stat(src);
  try {
    const d = await fsp.stat(dst);
    if (d.size === st.size && Math.abs(d.mtimeMs - st.mtimeMs) < 2000) return false;   // FAT: 2 secondi di precisione
  } catch { /* manca */ }
  await fsp.mkdir(path.dirname(dst), { recursive: true });
  const tmp = dst + '.ksbtmp';
  await fsp.copyFile(src, tmp);
  await fsp.rename(tmp, dst);
  await fsp.utimes(dst, st.atime, st.mtime).catch(() => {});
  return true;
}

/** copia ricorsiva incrementale. stats: {files, copied, bytes}; filter(rel, dirent) -> bool */
async function syncTree(src, dst, { filter = null, stats = { files: 0, copied: 0, bytes: 0 }, onFile = null, rel = '' } = {}) {
  let ents;
  try { ents = await fsp.readdir(src, { withFileTypes: true }); } catch { return stats; }
  for (const e of ents) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.name.endsWith('.ksbtmp') || e.name === '__pycache__') continue;
    if (filter && !filter(r, e)) continue;
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) await syncTree(s, d, { filter, stats, onFile, rel: r });
    else if (e.isFile()) {
      const st = await fsp.stat(s);
      stats.files++;
      if (await syncFile(s, d, st)) { stats.copied++; stats.bytes += st.size; }
      onFile?.(r, stats);
    }
  }
  return stats;
}

async function dirSize(d) {
  let n = 0;
  for (const e of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(d, e.name);
    n += e.isDirectory() ? await dirSize(p) : (await fsp.stat(p).catch(() => ({ size: 0 }))).size;
  }
  return n;
}

const readJson = (f, def) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return def; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.ksbtmp', JSON.stringify(v, null, 1)); fs.renameSync(f + '.ksbtmp', f); };

/** unione di due elenchi di oggetti con "id" (vince quello locale) */
function mergeById(local = [], other = []) {
  const have = new Set(local.map((x) => x && x.id));
  return [...local, ...other.filter((x) => x && !have.has(x.id))];
}

// ------------------------------------------------------------------ basi Windows / Mac (scaricate quando servono)
async function electronZip(platform, version, cacheDir, fetchFn, onProg) {
  const name = `electron-v${version}-${platform}-x64.zip`;
  const dst = path.join(cacheDir, name);
  if (fs.existsSync(dst)) return dst;
  // in sviluppo: quella gia' scaricata da electron-packager
  try {
    const base = path.join(process.env.HOME || process.env.USERPROFILE || '', '.cache', 'electron');
    for (const d of fs.readdirSync(base)) if (fs.existsSync(path.join(base, d, name))) return path.join(base, d, name);
  } catch { /* niente cache */ }
  await fsp.mkdir(cacheDir, { recursive: true });
  const url = `https://github.com/electron/electron/releases/download/v${version}/${name}`;
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`Non riesco a scaricare la base (${res.status}). Serve internet.`);
  const total = Number(res.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(dst + '.part');
  const reader = res.body.getReader();
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.length;
    if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
    onProg?.(total ? got / total : 0);
  }
  await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
  fs.renameSync(dst + '.part', dst);
  return dst;
}
const electronZipSafe = electronZip;

const zipTool = (resDir) => path.join(resDir, 'tools', 'ziptool.py');
async function unzip(resDir, zip, dest) {
  await fsp.rm(dest, { recursive: true, force: true });
  await fsp.mkdir(dest, { recursive: true });
  if (fs.existsSync('/usr/bin/unzip')) await run('/usr/bin/unzip', ['-oq', zip, '-d', dest]);       // conserva i collegamenti
  else await run('python3', [zipTool(resDir), 'x', zip, dest]);
}
async function zipDir(resDir, cwd, items, out) {
  await fsp.rm(out, { force: true });
  await run('python3', [zipTool(resDir), 'c', out, cwd, ...items]);
}

async function copyProgram(resDir, resourcesDst) {
  await fsp.mkdir(resourcesDst, { recursive: true });
  await fsp.rm(path.join(resourcesDst, 'default_app.asar'), { force: true });
  await syncFile(path.join(resDir, 'app.asar'), path.join(resourcesDst, 'app.asar'));
  await syncTree(path.join(resDir, 'engine'), path.join(resourcesDst, 'engine'), { filter: (r) => !r.startsWith('tests') });
}

async function setWinIcon(resDir, exePath, version) {
  const load = async (m) => { const x = await import(require('url').pathToFileURL(path.join(resDir, 'tools', 'node_modules', m, 'dist', 'index.js')).href); return x.default || x; };
  const R = await load('resedit'), P = await load('pe-library');
  const exe = P.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = P.NtExecutableResource.from(exe);
  const ico = R.Data.IconFile.from(fs.readFileSync(path.join(resDir, 'tools', 'icon.ico')));
  const groups = R.Resource.IconGroupEntry.fromEntries(res.entries);
  R.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groups.length ? groups[0].id : 1, 1033, ico.icons.map((i) => i.data));
  const vi = R.Resource.VersionInfo.fromEntries(res.entries)[0];
  if (vi) {
    const [ma, mi, pa] = version.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
    vi.setStringValues({ lang: 1033, codepage: 1200 }, { ProductName: 'PartySbregizz', FileDescription: 'PartySbregizz - karaoke e giochi per feste', CompanyName: 'Marco', OriginalFilename: 'PartySbregizz.exe', InternalName: 'PartySbregizz' });
    vi.setFileVersion(ma, mi, pa, 0, 1033); vi.setProductVersion(ma, mi, pa, 0, 1033);
    vi.outputToResourceEntries(res.entries);
  }
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
}

/** Windows: programma completo (prepara anche brani nuovi con la sua scheda NVIDIA) */
async function buildWindows({ resDir, work, version, fetchFn, prog }) {
  const zip = await electronZipSafe('win32', WIN_ELECTRON, path.join(work, '..', 'basi'), fetchFn, (f) => prog(f * 0.6, 'Scarico la base per Windows'));
  const dir = path.join(work, 'win');
  prog(0.6, 'Preparo la versione Windows');
  await unzip(resDir, zip, dir);
  await fsp.rename(path.join(dir, 'electron.exe'), path.join(dir, 'PartySbregizz.exe'));
  await copyProgram(resDir, path.join(dir, 'resources'));
  const loc = path.join(dir, 'locales');
  for (const f of await fsp.readdir(loc).catch(() => [])) if (!/^(it|en-US)\.pak$/.test(f)) await fsp.rm(path.join(loc, f));
  try { await setWinIcon(resDir, path.join(dir, 'PartySbregizz.exe'), version); } catch (e) { console.warn('icona Windows', e.message); }
  fs.writeFileSync(path.join(dir, 'portatile.txt'), 'dati=..\\dati\r\nruntime=locale\r\n');
  fs.writeFileSync(path.join(dir, 'LEGGIMI.txt'),
    `PartySbregizz ${version} per Windows (dalla chiavetta)\r\n\r\n` +
    '1. Avvia PartySbregizz.exe (anche direttamente dalla chiavetta).\r\n' +
    '2. Al primo avvio su un PC premi "Installa": scarica i componenti sul PC (una volta sola).\r\n' +
    '   Con una scheda NVIDIA si possono preparare anche brani nuovi.\r\n' +
    '3. Libreria, archivio della festa e collage sono nella cartella "dati" della chiavetta.\r\n' +
    '   Per averli sul PC (piu\' veloce): Impostazioni -> Chiavetta -> Copia dalla chiavetta.\r\n\r\n' +
    'Se Windows mostra "PC protetto da Windows": Ulteriori informazioni -> Esegui comunque.\r\n');
  return dir;
}

function plistSet(xml, key, valueXml) {
  const re = new RegExp(`\\s*<key>${key}</key>\\s*<(string|true|false)[^>]*?(/>|>[^<]*</string>)`, 'g');
  xml = xml.replace(re, '');
  const end = xml.lastIndexOf('</dict>');
  return `${xml.slice(0, end)}\t<key>${key}</key>\n\t${valueXml}\n${xml.slice(end)}`;
}

/** Mac Intel (edizione per cantare): PartySbregizz.app, firmata "ad-hoc", in uno zip */
async function buildMac({ resDir, work, version, fetchFn, prog }) {
  const zip = await electronZipSafe('darwin', MAC_ELECTRON, path.join(work, '..', 'basi'), fetchFn, (f) => prog(f * 0.6, 'Scarico la base per Mac'));
  const dir = path.join(work, 'mac');
  prog(0.6, 'Preparo la versione Mac');
  await unzip(resDir, zip, dir);
  const appPath = path.join(dir, 'PartySbregizz.app');
  await fsp.rename(path.join(dir, 'Electron.app'), appPath);
  const C = path.join(appPath, 'Contents');
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  let pl = fs.readFileSync(path.join(C, 'Info.plist'), 'utf8');
  const str = (v) => `<string>${esc(v)}</string>`;
  for (const [k, v] of [['CFBundleName', 'PartySbregizz'], ['CFBundleDisplayName', 'PartySbregizz'], ['CFBundleIdentifier', 'it.marco.karasbregizz'],
    ['CFBundleShortVersionString', version.split('-')[0]], ['CFBundleVersion', version], ['LSMinimumSystemVersion', '12.0'],
    ['LSApplicationCategoryType', 'public.app-category.music'],
    ['NSMicrophoneUsageDescription', 'PartySbregizz usa il microfono per farti sentire mentre canti, con gli effetti voce.'],
    ['NSLocalNetworkUsageDescription', 'Serve per la festa: gli amici si collegano col telefono dalla stessa rete Wi-Fi.']]) pl = plistSet(pl, k, str(v));
  fs.writeFileSync(path.join(C, 'Info.plist'), pl);
  await fsp.copyFile(path.join(resDir, 'tools', 'icon.icns'), path.join(C, 'Resources', 'electron.icns'));
  await copyProgram(resDir, path.join(C, 'Resources'));
  await fsp.mkdir(path.join(C, 'Resources', 'mac-bin'), { recursive: true });
  await fsp.copyFile(path.join(resDir, 'mac-bin-x64', 'cloudflared'), path.join(C, 'Resources', 'mac-bin', 'cloudflared'));
  await fsp.chmod(path.join(C, 'Resources', 'mac-bin', 'cloudflared'), 0o755);
  const rc = path.join(resDir, 'tools', 'rcodesign');
  if (fs.existsSync(rc)) {
    prog(0.8, 'Firmo la versione Mac');
    await run(rc, ['sign', appPath]);
  }
  fs.writeFileSync(path.join(dir, 'LEGGIMI.txt'),
    `PartySbregizz ${version} per Mac Intel (edizione per cantare)\n\n` +
    '1. Fai doppio clic su PartySbregizz-Mac.zip: compare PartySbregizz.app.\n' +
    '2. Trascinala in Applicazioni (sostituisci quella vecchia: i brani restano).\n' +
    '3. La prima volta: tasto destro -> Apri -> Apri. Se dice "danneggiata", nel Terminale:\n' +
    '      xattr -cr /Applications/PartySbregizz.app\n' +
    '4. Per avere i brani nuovi: Impostazioni -> Chiavetta -> "Copia dalla chiavetta"\n' +
    '   e scegli la cartella PartySbregizz (o KaraSbregizz) della chiavetta. Copia solo quello che manca.\n');
  prog(0.9, 'Comprimo la versione Mac');
  const out = path.join(work, 'PartySbregizz-Mac.zip');
  await zipDir(resDir, dir, ['PartySbregizz.app'], out);
  return { zip: out, readme: path.join(dir, 'LEGGIMI.txt') };
}

// ------------------------------------------------------------------ dati
function songsOf(libDir, colls) {
  const all = fs.readdirSync(libDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('_') && fs.existsSync(path.join(libDir, e.name, 'meta.json')))
    .map((e) => e.name)
    .filter((id) => (readJson(path.join(libDir, id, 'meta.json'), {}).status || 'ready') === 'ready');
  if (!colls) return all;
  const cf = readJson(path.join(libDir, '_collezioni.json'), { collections: [] });
  const want = new Set();
  for (const c of cf.collections || []) if (colls.includes(c.id)) (c.songs || []).forEach((s) => want.add(s));
  return all.filter((id) => want.has(id));
}

/** dal computer alla chiavetta (dati/) */
async function exportData({ dataDir, libDir, dst, colls = null, models = false, prog }) {
  const st = { files: 0, copied: 0, bytes: 0 };
  const songs = songsOf(libDir, colls);
  const libDst = path.join(dst, 'library');
  for (let i = 0; i < songs.length; i++) {
    prog(i / Math.max(1, songs.length) * 0.6, `Brani: ${i + 1} di ${songs.length}`);
    await syncTree(path.join(libDir, songs[i]), path.join(libDst, songs[i]), { stats: st, filter: (r) => !/\.(part|tmp)$/.test(r) });
  }
  // raccolte: quelle scelte (o tutte), unite a quelle gia' sulla chiavetta
  const cf = readJson(path.join(libDir, '_collezioni.json'), { version: 1, collections: [] });
  const mine = (cf.collections || []).filter((c) => !colls || colls.includes(c.id))
    .map((c) => ({ ...c, songs: (c.songs || []).filter((s) => fs.existsSync(path.join(libDst, s))) }));
  const old = readJson(path.join(libDst, '_collezioni.json'), { version: 1, collections: [] });
  const merged = mergeById(mine, old.collections || []);
  writeJson(path.join(libDst, '_collezioni.json'), { version: 1, collections: merged });

  prog(0.62, 'Archivio della festa (sfondi, suoni, video, foto)');
  await syncTree(path.join(dataDir, 'festa_media'), path.join(dst, 'festa_media'), { stats: st });
  await syncTree(path.join(dataDir, 'party'), path.join(dst, 'party'), { stats: st, filter: (r) => r !== 'collage.json' });
  for (const f of ['quiz_utente.json', 'canzoni_consigliate.json']) {
    if (fs.existsSync(path.join(dataDir, f))) if (await syncFile(path.join(dataDir, f), path.join(dst, f))) st.copied++;
  }
  // cartelle del collage: copiate dentro, e la chiavetta le cerca li' (percorso relativo)
  prog(0.75, 'Cartelle del collage');
  const cc = readJson(path.join(dataDir, 'party', 'collage.json'), null);
  if (cc) {
    const out = { ...cc };
    for (const [k, sub] of [['video_dir', 'video'], ['image_dir', 'immagini']]) {
      const d = cc[k] && (path.isAbsolute(cc[k]) ? cc[k] : path.join(dataDir, cc[k]));
      if (d && fs.existsSync(d)) {
        await syncTree(d, path.join(dst, 'cartelle_collage', sub), { stats: st });
        out[k] = `cartelle_collage/${sub}`;
      } else out[k] = '';
    }
    writeJson(path.join(dst, 'party', 'collage.json'), out);
  }
  // impostazioni del motore, senza percorsi e dispositivi di questo computer
  const set = readJson(path.join(dataDir, 'settings.json'), {});
  delete set.library_dir;
  for (const k of Object.keys(set)) if (/device|audio_dev|path/i.test(k)) delete set[k];
  writeJson(path.join(dst, 'settings.json'), set);
  if (models) {
    prog(0.85, 'Modelli AI (per preparare i brani su Windows)');
    await syncTree(path.join(dataDir, 'models'), path.join(dst, 'models'), { stats: st });
  }
  return { ...st, songs: songs.length };
}

/** dalla chiavetta al computer: solo quello che manca, senza perdere niente di locale */
async function importData({ src, dataDir, libDir, prog }) {
  const dati = fs.existsSync(path.join(src, 'dati')) ? path.join(src, 'dati') : src;
  if (!fs.existsSync(path.join(dati, 'library'))) throw new Error('Qui non c\'è una chiavetta di KaraSbregizz (manca la cartella dati/library)');
  const st = { files: 0, copied: 0, bytes: 0 };
  const lib = path.join(dati, 'library');
  const ids = fs.readdirSync(lib, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  for (let i = 0; i < ids.length; i++) {
    prog(i / Math.max(1, ids.length) * 0.7, `Brani: ${i + 1} di ${ids.length}`);
    await syncTree(path.join(lib, ids[i]), path.join(libDir, ids[i]), { stats: st });
  }
  const mine = readJson(path.join(libDir, '_collezioni.json'), { version: 1, collections: [] });
  const theirs = readJson(path.join(lib, '_collezioni.json'), { collections: [] });
  const cols = [...(mine.collections || [])];
  for (const c of theirs.collections || []) {
    const m = cols.find((x) => x.id === c.id);
    if (m) m.songs = [...new Set([...(m.songs || []), ...(c.songs || [])])];
    else cols.push(c);
  }
  writeJson(path.join(libDir, '_collezioni.json'), { ...mine, collections: cols });

  prog(0.72, 'Archivio della festa');
  const fm = path.join(dati, 'festa_media');
  await syncTree(fm, path.join(dataDir, 'festa_media'), { stats: st, filter: (r) => r !== 'archivio.json' && r !== 'collage/indice.json' });
  const arch = path.join(dataDir, 'festa_media', 'archivio.json');
  writeJson(arch, mergeById(readJson(arch, []), readJson(path.join(fm, 'archivio.json'), [])));
  const idx = path.join(dataDir, 'festa_media', 'collage', 'indice.json');
  writeJson(idx, { ...readJson(path.join(fm, 'collage', 'indice.json'), {}), ...readJson(idx, {}) });
  await syncTree(path.join(dati, 'party'), path.join(dataDir, 'party'), {
    stats: st, filter: (r) => !['collage.json', 'giochi.json', 'musica.json'].includes(r) || !fs.existsSync(path.join(dataDir, 'party', r)),
  });
  prog(0.85, 'Cartelle del collage');
  await syncTree(path.join(dati, 'cartelle_collage'), path.join(dataDir, 'cartelle_collage'), { stats: st });
  const cfgF = path.join(dataDir, 'party', 'collage.json');
  const cfg = readJson(cfgF, {});
  const theirsCfg = readJson(path.join(dati, 'party', 'collage.json'), {});
  for (const k of ['video_dir', 'image_dir']) if (!cfg[k] && theirsCfg[k]) cfg[k] = theirsCfg[k];      // relativo: vale anche qui
  if (!cfg.opts && theirsCfg.opts) cfg.opts = theirsCfg.opts;
  writeJson(cfgF, cfg);
  // domande del quiz aggiunte a mano
  const qf = path.join(dataDir, 'quiz_utente.json');
  const qa = readJson(qf, null), qb = readJson(path.join(dati, 'quiz_utente.json'), null);
  if (qb) {
    const out = qa || {};
    for (const [k, v] of Object.entries(qb)) {
      if (Array.isArray(v)) out[k] = v.length && typeof v[0] === 'object' ? mergeById(out[k] || [], v) : [...new Set([...(out[k] || []), ...v])];
      else if (v && typeof v === 'object') out[k] = { ...v, ...(out[k] || {}) };
      else if (!(k in out)) out[k] = v;
    }
    writeJson(qf, out);
  }
  return { ...st, songs: ids.length };
}

// ------------------------------------------------------------------ tutto insieme
async function createOrUpdate({ dest, targets, colls, models, resDir, dataDir, libDir, workDir, version, fetchFn, prog }) {
  // le chiavette fatte prima del cambio di nome hanno la cartella "KaraSbregizz": si continua a usare quella
  const root = ['PartySbregizz', 'KaraSbregizz'].includes(path.basename(dest)) ? dest
    : fs.existsSync(path.join(dest, 'KaraSbregizz', MARKER)) ? path.join(dest, 'KaraSbregizz') : path.join(dest, 'PartySbregizz');
  await fsp.mkdir(root, { recursive: true });
  const mark = readJson(path.join(root, MARKER), { programs: {} });
  const P = (a, b) => (f, m) => prog(a + (b - a) * (f || 0), m);
  const work = path.join(workDir, 'chiavetta');
  await fsp.mkdir(work, { recursive: true });
  const parts = [];
  const span = 0.45 / Math.max(1, targets.length);
  let at = 0;
  for (const t of targets) {
    const p = P(at, at + span); at += span;
    if (mark.programs[t] === version && fs.existsSync(path.join(root, t === 'win' ? 'Windows' : 'Mac'))) { p(1, `${t === 'win' ? 'Windows' : 'Mac'}: già aggiornato`); continue; }
    if (t === 'win') {
      const dir = await buildWindows({ resDir, work, version, fetchFn, prog: p });
      p(0.9, 'Copio la versione Windows sulla chiavetta');
      await syncTree(dir, path.join(root, 'Windows'));
    } else {
      const m = await buildMac({ resDir, work, version, fetchFn, prog: p });
      p(0.97, 'Copio la versione Mac sulla chiavetta');
      await syncFile(m.zip, path.join(root, 'Mac', 'PartySbregizz-Mac.zip'));
      await syncFile(m.readme, path.join(root, 'Mac', 'LEGGIMI.txt'));
    }
    mark.programs[t] = version;
    parts.push(t);
    writeJson(path.join(root, MARKER), mark);
  }
  const ds = await exportData({ dataDir, libDir, dst: path.join(root, 'dati'), colls, models, prog: P(0.45, 0.98) });
  fs.writeFileSync(path.join(root, 'LEGGIMI.txt'),
    'PartySbregizz sulla chiavetta\r\n\r\n' +
    'Windows: apri la cartella Windows e avvia PartySbregizz.exe.\r\n' +
    'Mac: apri la cartella Mac e leggi LEGGIMI.txt.\r\n' +
    'I brani e l\'archivio della festa sono in "dati". Per aggiornare la chiavetta: sul PC Linux,\r\n' +
    'Impostazioni -> Chiavetta -> Aggiorna (copia solo le cose nuove).\r\n');
  Object.assign(mark, { version, updated: new Date().toISOString(), songs: (await fsp.readdir(path.join(root, 'dati', 'library')).catch(() => [])).filter((x) => !x.startsWith('_')).length });
  writeJson(path.join(root, MARKER), mark);
  await fsp.rm(path.join(work, 'win'), { recursive: true, force: true }).catch(() => {});
  await fsp.rm(path.join(work, 'mac'), { recursive: true, force: true }).catch(() => {});
  prog(1, 'Fatto');
  return { root, programs: parts, ...ds, size: await dirSize(root) };
}

function readStick(dir) {
  for (const d of [dir, path.join(dir, 'PartySbregizz'), path.join(dir, 'KaraSbregizz')]) {
    const m = readJson(path.join(d, MARKER), null);
    if (m) return { root: d, ...m };
  }
  return null;
}

module.exports = { createOrUpdate, importData, exportData, readStick, syncTree, syncFile, songsOf, MARKER };

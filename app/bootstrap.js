// Installazione automatica del "runtime" al primo avvio:
//   uv (gestore Python) -> Python 3.12 -> PyTorch (CUDA se c'e' NVIDIA) -> librerie del motore
//   -> ffmpeg -> deno (serve a yt-dlp per YouTube)
// Tutto finisce in %LOCALAPPDATA%\KaraSbregizz\runtime: niente installazioni di sistema.
'use strict';

const { net } = require('electron');
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SETUP_VERSION = 2;          // aumentare per forzare la reinstallazione completa
const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const isLinux = process.platform === 'linux';
const macArm = process.arch === 'arm64';
// Mac Intel: PyTorch recente non esiste piu' -> "edizione per cantare" (brani preparati altrove)
const soloCanto = (isMac && !macArm) || process.env.KSB_SOLO_CANTO === '1';
const REQ = soloCanto ? 'requirements-canto.txt' : 'requirements.txt';
const GH = 'https://github.com';
const URLS = isMac ? {
  // macOS: versioni per chip Apple (arm64) o Intel (x64)
  uv: `${GH}/astral-sh/uv/releases/latest/download/uv-${macArm ? 'aarch64' : 'x86_64'}-apple-darwin.tar.gz`,
  ffmpeg: `${GH}/descriptinc/ffmpeg-ffprobe-static/releases/download/b6.1.2-rc.1/ffmpeg-darwin-${macArm ? 'arm64' : 'x64'}`,
  ffprobe: `${GH}/descriptinc/ffmpeg-ffprobe-static/releases/download/b6.1.2-rc.1/ffprobe-darwin-${macArm ? 'arm64' : 'x64'}`,
  ffmpegAlt: `${GH}/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-${macArm ? 'arm64' : 'x64'}.gz`,
  deno: `${GH}/denoland/deno/releases/latest/download/deno-${macArm ? 'aarch64' : 'x86_64'}-apple-darwin.zip`,
  cloudflared: `${GH}/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-${macArm ? 'arm64' : 'amd64'}.tgz`,
  torchCuda: null,
  torchCpu: null,            // su Mac PyTorch standard (PyPI) include gia' l'accelerazione Metal
} : isLinux ? {
  // Linux (Mint 22 / Ubuntu 24.04, x86_64)
  uv: `${GH}/astral-sh/uv/releases/latest/download/uv-x86_64-unknown-linux-gnu.tar.gz`,
  ffmpeg: `${GH}/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz`,
  deno: `${GH}/denoland/deno/releases/latest/download/deno-x86_64-unknown-linux-gnu.zip`,
  cloudflared: `${GH}/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64`,
  torchCuda: 'https://download.pytorch.org/whl/cu128',
  torchCpu: 'https://download.pytorch.org/whl/cpu',
} : {
  uv: `${GH}/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip`,
  ffmpeg: `${GH}/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip`,
  deno: `${GH}/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip`,
  cloudflared: `${GH}/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe`,
  torchCuda: 'https://download.pytorch.org/whl/cu128',
  torchCpu: 'https://download.pytorch.org/whl/cpu',
};
const exe = (n) => (isWin ? `${n}.exe` : n);

class Runtime {
  constructor(runtimeDir, engineDir) {
    this.dir = runtimeDir;
    this.engineDir = engineDir;
    this.binDir = path.join(runtimeDir, 'bin');
    this.venvDir = path.join(runtimeDir, 'venv');
    this.stateFile = path.join(runtimeDir, 'state.json');
    fs.mkdirSync(this.binDir, { recursive: true });
  }

  get python() {
    return isWin ? path.join(this.venvDir, 'Scripts', 'python.exe') : path.join(this.venvDir, 'bin', 'python');
  }
  get uv() { return path.join(this.binDir, exe('uv')); }

  state() {
    try { return JSON.parse(fs.readFileSync(this.stateFile, 'utf8')); } catch { return {}; }
  }
  saveState(patch) {
    const s = { ...this.state(), ...patch };
    fs.writeFileSync(this.stateFile, JSON.stringify(s, null, 2));
    return s;
  }
  reqHash() {
    const txt = fs.readFileSync(path.join(this.engineDir, REQ), 'utf8');
    return crypto.createHash('sha1').update(txt).digest('hex').slice(0, 12);
  }

  /** Il venv punta al Python con un percorso assoluto: se la cartella e' stata spostata
   *  (versione portatile su chiavetta, altro PC, altra lettera di unita') lo si riallinea. */
  fixVenv() {
    const cfg = path.join(this.venvDir, 'pyvenv.cfg');
    if (!fs.existsSync(cfg)) return false;
    const pyRoot = path.join(this.dir, 'python');
    if (!fs.existsSync(pyRoot)) return false;
    const inst = fs.readdirSync(pyRoot).filter((d) => d.startsWith('cpython-3.12') &&
      (fs.existsSync(path.join(pyRoot, d, exe('python'))) || fs.existsSync(path.join(pyRoot, d, 'bin', 'python3'))));
    if (!inst.length) return false;
    const home = isWin ? path.join(pyRoot, inst[0]) : path.join(pyRoot, inst[0], 'bin');
    let txt = fs.readFileSync(cfg, 'utf8');
    const m = txt.match(/^home\s*=\s*(.*)$/m);
    if (m && path.resolve(m[1].trim()) === path.resolve(home)) return false;
    txt = txt.replace(/^home\s*=.*$/m, `home = ${home}`);
    fs.writeFileSync(cfg, txt);
    return true;
  }

  /** "ready" | "update" (solo librerie cambiate) | "install" */
  status() {
    const s = this.state();
    if (s.setupVersion !== SETUP_VERSION || !s.completed || !fs.existsSync(this.python)) return 'install';
    if (s.reqHash !== this.reqHash()) return 'update';
    return 'ready';
  }

  env(extra = {}) {
    const env = { ...process.env, ...extra };
    env.PATH = this.binDir + path.delimiter + (env.PATH || env.Path || '');
    env.UV_PYTHON_INSTALL_DIR = path.join(this.dir, 'python');
    env.UV_PYTHON_PREFERENCE = 'only-managed';
    env.UV_CACHE_DIR = path.join(this.dir, 'uv-cache');
    env.UV_LINK_MODE = 'copy';
    env.PYTHONUTF8 = '1';
    env.PYTHONUNBUFFERED = '1';
    return env;
  }

  // ------------------------------------------------------------------ utilita'
  async download(url, dest, onProgress) {
    const res = await net.fetch(url);
    if (!res.ok) throw new Error(`Download fallito (${res.status}): ${url}`);
    const total = Number(res.headers.get('content-length')) || 0;
    const tmp = dest + '.part';
    const out = fs.createWriteStream(tmp);
    const reader = res.body.getReader();
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
      if (onProgress) onProgress(total ? got / total : 0, got, total);
    }
    await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
    fs.renameSync(tmp, dest);
    return dest;
  }

  extract(zipPath, destDir) {
    fs.mkdirSync(destDir, { recursive: true });
    // tar.exe di Windows (10 1803+) estrae anche gli zip; percorso esplicito per non usare quello di Git
    const gz = /\.(tar\.gz|tgz|tar\.xz)$/i.test(zipPath);
    let tar = isWin ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : (gz ? 'tar' : 'unzip');
    let args = isWin || gz ? ['-xf', zipPath, '-C', destDir] : ['-oq', zipPath, '-d', destDir];
    if (isLinux && !gz && !fs.existsSync('/usr/bin/unzip')) { tar = 'python3'; args = ['-m', 'zipfile', '-e', zipPath, destDir]; }
    return new Promise((resolve, reject) => {
      execFile(tar, args, { windowsHide: true }, (err, _o, stderr) =>
        err ? reject(new Error(`Estrazione fallita: ${stderr || err.message}`)) : resolve(destDir));
    });
  }

  /** Copia un eseguibile nella cartella bin e lo rende eseguibile (su Mac/Linux serve il permesso). */
  installBin(src, name) {
    const dst = path.join(this.binDir, exe(name));
    fs.copyFileSync(src, dst);
    if (!isWin) fs.chmodSync(dst, 0o755);
    return dst;
  }

  findFile(dir, name) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isFile() && e.name.toLowerCase() === name.toLowerCase()) return p;
      if (e.isDirectory()) {
        const r = this.findFile(p, name);
        if (r) return r;
      }
    }
    return null;
  }

  run(cmd, args, onLine, opts = {}) {
    return new Promise((resolve, reject) => {
      const p = spawn(cmd, args, { env: this.env(), windowsHide: true, cwd: opts.cwd || this.dir });
      let tail = [];
      const feed = (buf) => {
        for (const raw of buf.toString('utf8').split(/\r?\n|\r/)) {
          const line = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim();
          if (!line) continue;
          tail.push(line);
          if (tail.length > 30) tail = tail.slice(-30);
          if (onLine) onLine(line);
        }
      };
      p.stdout.on('data', feed);
      p.stderr.on('data', feed);
      p.on('error', reject);
      p.on('close', (code) =>
        code === 0 ? resolve(tail) : reject(new Error(`${path.basename(cmd)} terminato con codice ${code}:\n${tail.slice(-8).join('\n')}`)));
    });
  }

  detectNvidia() {
    return new Promise((resolve) => {
      execFile('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader'], { windowsHide: true },
        (err, out) => {
          if (err || !out.trim()) return resolve(null);
          const [name, mem] = out.trim().split('\n')[0].split(',').map((s) => s.trim());
          resolve({ name, memory: mem });
        });
    });
  }

  // ------------------------------------------------------------------ installazione
  /**
   * progress({step, stepIndex, steps, frac, message, log})
   */
  async install(progress, { onlyRequirements = false, cpuOnly = false, reuseBinFrom = null } = {}) {
    const gpu = cpuOnly || isMac ? null : await this.detectNvidia();
    const steps = onlyRequirements
      ? ['deps', 'cloudflared']
      : (soloCanto ? ['uv', 'python', 'deps', 'ffmpeg', 'deno', 'cloudflared', 'verify']
        : ['uv', 'python', 'torch', 'deps', 'ffmpeg', 'deno', 'cloudflared', 'verify']);
    const labels = {
      uv: 'Scarico il gestore Python (uv)',
      python: 'Installo Python 3.12',
      torch: gpu ? `Installo PyTorch per ${gpu.name} (CUDA, ~3 GB)` : (isMac ? 'Installo PyTorch (accelerazione Apple)' : 'Installo PyTorch (CPU)'),
      deps: 'Installo le librerie del motore',
      ffmpeg: 'Scarico ffmpeg',
      deno: 'Scarico deno (per YouTube)',
      cloudflared: 'Scarico il collegamento sicuro per la festa (Cloudflare)',
      verify: 'Verifico l\'installazione',
    };
    const tmp = path.join(this.dir, 'downloads');
    fs.mkdirSync(tmp, { recursive: true });
    let i = 0;
    const emit = (frac, message, log) =>
      progress({ step: steps[i], stepIndex: i, steps: steps.map((s) => ({ id: s, label: labels[s] })),
                 frac, message: message || labels[steps[i]], log, gpu });
    const logLine = (l) => emit(undefined, undefined, l);

    for (i = 0; i < steps.length; i++) {
      const step = steps[i];
      emit(0);
      if (reuseBinFrom && ['uv', 'ffmpeg', 'deno', 'cloudflared'].includes(step)) {
        // copia dal runtime gia' installato invece di riscaricare
        const n = { uv: ['uv'], ffmpeg: ['ffmpeg', 'ffprobe'], deno: ['deno'], cloudflared: ['cloudflared'] }[step];
        let ok = true;
        for (const b of n) {
          const src = path.join(reuseBinFrom, exe(b));
          if (fs.existsSync(src)) fs.copyFileSync(src, path.join(this.binDir, exe(b))); else ok = false;
        }
        if (ok) { emit(1); continue; }
      }
      if (step === 'uv') {
        const zip = await this.download(URLS.uv, path.join(tmp, isWin ? 'uv.zip' : 'uv.tar.gz'), (f) => emit(f));
        const d = await this.extract(zip, path.join(tmp, 'uv'));
        this.installBin(this.findFile(d, exe('uv')), 'uv');
      } else if (step === 'python') {
        if (fs.existsSync(this.venvDir)) fs.rmSync(this.venvDir, { recursive: true, force: true });
        await this.run(this.uv, ['venv', '--python', '3.12', '--seed', this.venvDir], logLine);
      } else if (step === 'torch') {
        const args = ['pip', 'install', '--python', this.python, 'torch', 'torchaudio'];
        const idx = gpu ? URLS.torchCuda : URLS.torchCpu;
        if (idx) args.push('--index-url', idx);
        await this.run(this.uv, args, logLine);
      } else if (step === 'deps') {
        if (soloCanto) {
          // solo pacchetti gia' compilati: sul Mac non serve Xcode
          await this.run(this.uv, ['pip', 'install', '--python', this.python, '--only-binary', ':all:',
            '-r', path.join(this.engineDir, REQ)], logLine);
        } else {
          const ort = gpu ? 'onnxruntime-gpu' : (isWin ? 'onnxruntime-directml' : 'onnxruntime');
          await this.run(this.uv, ['pip', 'install', '--python', this.python,
            '-r', path.join(this.engineDir, REQ), ort], logLine);
        }
      } else if (step === 'ffmpeg' && isMac) {
        // Mac: eseguibili singoli gia' pronti (ffprobe facoltativo: il motore ne fa a meno)
        if (!fs.existsSync(path.join(this.binDir, 'ffmpeg'))) {
          try {
            const f = await this.download(URLS.ffmpeg, path.join(tmp, 'ffmpeg'), (x) => emit(x * 0.7));
            this.installBin(f, 'ffmpeg');
          } catch (e) {
            logLine(`ffmpeg (prima fonte) non riuscito: ${e.message}; provo la seconda`);
            const gzf = await this.download(URLS.ffmpegAlt, path.join(tmp, 'ffmpeg.gz'), (x) => emit(x * 0.7));
            const zlib = require('zlib');
            fs.writeFileSync(path.join(tmp, 'ffmpeg-bin'), zlib.gunzipSync(fs.readFileSync(gzf)));
            this.installBin(path.join(tmp, 'ffmpeg-bin'), 'ffmpeg');
          }
          try {
            const f = await this.download(URLS.ffprobe, path.join(tmp, 'ffprobe'), (x) => emit(0.7 + x * 0.3));
            this.installBin(f, 'ffprobe');
          } catch (e) { logLine(`ffprobe non scaricato (${e.message}): non indispensabile`); }
        }
      } else if (step === 'ffmpeg') {
        if (!fs.existsSync(path.join(this.binDir, exe('ffmpeg')))) {
          const zip = await this.download(URLS.ffmpeg, path.join(tmp, isLinux ? 'ffmpeg.tar.xz' : 'ffmpeg.zip'), (f) => emit(f));
          emit(1, 'Estraggo ffmpeg');
          const d = await this.extract(zip, path.join(tmp, 'ffmpeg'));
          for (const n of ['ffmpeg', 'ffprobe']) this.installBin(this.findFile(d, exe(n)), n);
        }
      } else if (step === 'deno') {
        if (!fs.existsSync(path.join(this.binDir, exe('deno')))) {
          try {
            const zip = await this.download(URLS.deno, path.join(tmp, 'deno.zip'), (f) => emit(f));
            const d = await this.extract(zip, path.join(tmp, 'deno'));
            this.installBin(this.findFile(d, exe('deno')), 'deno');
          } catch (e) {
            logLine(`deno non installato (${e.message}): YouTube potrebbe funzionare in modo limitato`);
          }
        }
      } else if (step === 'cloudflared') {
        const dst = path.join(this.binDir, exe('cloudflared'));
        if (!fs.existsSync(dst)) {
          try {
            if (isWin) await this.download(URLS.cloudflared, dst, (f) => emit(f));
            else if (isLinux) { await this.download(URLS.cloudflared, dst, (f) => emit(f)); fs.chmodSync(dst, 0o755); }
            else if (isMac && fs.existsSync(path.join(process.resourcesPath || '', 'mac-bin', 'cloudflared'))) {
              // incluso nell'app: funziona anche su macOS 12 (quello ufficiale recente no)
              this.installBin(path.join(process.resourcesPath, 'mac-bin', 'cloudflared'), 'cloudflared');
            } else if (isMac) {
              const t = await this.download(URLS.cloudflared, path.join(tmp, 'cloudflared.tgz'), (f) => emit(f));
              const d = await this.extract(t, path.join(tmp, 'cloudflared'));
              this.installBin(this.findFile(d, 'cloudflared'), 'cloudflared');
            }
          } catch (e) {
            logLine(`cloudflared non installato (${e.message}): la festa funzionera' solo sul Wi-Fi di casa`);
          }
        }
      } else if (step === 'verify') {
        const lines = soloCanto ? await this.run(this.python, ['-c',
          'import librosa, yt_dlp, sounddevice, pedalboard, fastapi; print("Edizione per cantare pronta")'], logLine)
          : await this.run(this.python, ['-c',
          'import torch, onnxruntime, stable_whisper, librosa, yt_dlp, sounddevice, pedalboard;' +
          'from audio_separator.separator import Separator;' +
          'print("CUDA:", torch.cuda.is_available(), "| Metal:", bool(getattr(torch.backends, "mps", None) and torch.backends.mps.is_available()), "| ORT:", onnxruntime.get_available_providers())'], logLine);
        logLine(lines.join(' '));
      }
      emit(1);
    }
    fs.rmSync(tmp, { recursive: true, force: true });
    return this.saveState({ setupVersion: SETUP_VERSION, completed: true, reqHash: this.reqHash(),
                            gpu, cpuOnly, installedAt: new Date().toISOString(), lastYtdlpUpdate: Date.now() });
  }

  /** YouTube cambia spesso: aggiorna yt-dlp al massimo una volta al giorno. */
  async maybeUpdateYtdlp(onLine, force = false) {
    const s = this.state();
    if (!force && s.lastYtdlpUpdate && Date.now() - s.lastYtdlpUpdate < 24 * 3600 * 1000) return false;
    try {
      await Promise.race([
        this.run(this.uv, ['pip', 'install', '--python', this.python, '-U', 'yt-dlp[default]'], onLine),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 90000)),
      ]);
      this.saveState({ lastYtdlpUpdate: Date.now() });
      return true;
    } catch (e) {
      if (onLine) onLine(`Aggiornamento yt-dlp non riuscito: ${e.message}`);
      return false;
    }
  }
}

module.exports = { soloCanto, Runtime };

// Audio automatico: niente da regolare a mano per la festa.
//  - all'avvio sceglie la scheda audio (Scarlett & co., su Linux PipeWire) se quella salvata non c'e';
//  - apre subito l'audio e, se il microfono era acceso, lo riaccende (resta acceso finche' non lo spegni);
//  - durante la festa guarda i "vuoti" dell'audio (scricchiolii): se ce ne sono troppi allarga il margine
//    (blocco piu' grande), al primo momento senza canzone in onda, e se lo ricorda per questo computer;
//  - "prova microfono": ascolta 4 secondi e regola il volume della voce.
import { audioCfg, saveAudioCfg, ensureNativeOpen } from './audiocfg.js';

const IFACE = /scarlett|focusrite|clarett|audient|evo |motu|presonus|steinberg|behringer|u-phoria|umc\d|zoom|tascam|yamaha ag|rode|shure|usb audio|usb-audio|audiobox|komplete|arturia|ssl \d|universal audio|volt/i;
const STEPS = [128, 256, 384, 512, 768, 1024];

function score(d, isLinux) {
  let s = 0;
  const n = d.name.toLowerCase();
  if (isLinux) {
    if (n.startsWith('pipewire')) s += 200;            // su Linux: PipeWire (gli altri suoni continuano a funzionare)
    else if (n.includes('(hw:')) s -= 300;             // esclusivo: blocca tutto il resto
  }
  if (IFACE.test(d.name)) s += 100;
  s += Math.max(0, 5 - (d.rank ?? 5)) * 10;
  if (/hdmi|displayport|nvidia|monitor/i.test(d.name)) s -= 40;
  return s;
}
const best = (list, isLinux) => [...list].sort((a, b) => score(b, isLinux) - score(a, isLinux))[0];

export class AutoAudio {
  constructor({ getApi, micCtl, isPlaying, toast, onMic }) {
    Object.assign(this, { getApi, micCtl, isPlaying, toast, onMic });
    this.hist = [];            // [tempo, xruns] degli ultimi 30 secondi
    this.pending = 0;          // blocco nuovo da applicare appena si puo'
    this.platform = '';
  }

  /** sceglie la scheda se manca (prima volta, o quella salvata e' scollegata) */
  async pickDevices() {
    const api = this.getApi();
    const cfg = audioCfg();
    if (cfg.mode !== 'native') return null;
    const devs = await api.get('/audio/devices');
    const isLinux = this.platform === 'linux';
    const has = (list, s) => s && list.some((x) => x.name === s.name);
    const changes = [];
    if (!has(devs.outputs, cfg.output)) {
      const o = best(devs.outputs, isLinux);
      if (o) { cfg.output = { name: o.name, api: o.api }; changes.push(o.name); }
    }
    if (!has(devs.inputs, cfg.input)) {
      // il microfono sulla stessa scheda dell'uscita, se c'e'
      const same = devs.inputs.filter((x) => cfg.output && x.name === cfg.output.name);
      const i = same.length ? same.sort((a, b) => (a.rank ?? 5) - (b.rank ?? 5))[0] : best(devs.inputs, isLinux);
      if (i) { cfg.input = { name: i.name, api: i.api }; if (!changes.includes(i.name)) changes.push(i.name); }
    }
    if (changes.length) { cfg.auto_picked = true; saveAudioCfg(cfg); }
    return changes.length ? changes : null;
  }

  async boot(platform) {
    this.platform = platform || '';
    try {
      const ch = await this.pickDevices();
      if (ch) this.toast(`Audio: uso ${ch.join(' / ')}`, 'ok');
      if (audioCfg().mode !== 'native') return;
      await ensureNativeOpen(this.getApi());
      // microfono: sempre acceso finche' non lo spegni tu (anche dopo un riavvio)
      if (localStorage.getItem('ksb.micon') === '1') await this.micCtl.set({ on: true });
    } catch (e) {
      console.warn('audio automatico', e);
    }
    clearInterval(this.t);
    this.t = setInterval(() => this.watch().catch(() => {}), 3000);
  }

  async watch() {
    const cfg = audioCfg();
    if (cfg.mode !== 'native' || cfg.blocksize_manual) return;
    const st = await this.getApi().get('/audio/state');
    if (!st.running) return;
    const now = Date.now();
    this.hist.push([now, st.xruns]);
    this.hist = this.hist.filter(([t]) => now - t < 30000);
    const burst = st.xruns - this.hist[0][1];
    const cur = Number(st.blocksize) || Number(cfg.blocksize) || 256;
    if (burst >= 4 && !this.pending) {
      const next = STEPS.find((b) => b > cur);
      if (next) this.pending = next;
    }
    // si cambia solo quando non c'e' una canzone in onda (riaprire l'audio interrompe un attimo),
    // tranne se scricchiola tantissimo
    if (this.pending && (!this.isPlaying() || burst >= 15)) {
      const b = this.pending;
      this.pending = 0;
      const c = audioCfg();
      c.blocksize = b; c.blocksize_auto = true;
      saveAudioCfg(c);
      await ensureNativeOpen(this.getApi(), true);
      if (localStorage.getItem('ksb.micon') === '1') await this.micCtl.set({ on: true });
      this.hist = [];
      this.toast(`Audio: c'erano dei vuoti, ho allargato il margine (${b} campioni)`, 'ok');
    }
  }

  /** prova microfono: 4 secondi di voce, poi il volume giusto */
  async calibrate(setVolume) {
    const api = this.getApi();
    const wasOn = localStorage.getItem('ksb.micon') === '1';
    if (!wasOn) await this.micCtl.set({ on: true });
    const lv = [];
    const t0 = Date.now();
    while (Date.now() - t0 < 4500) {
      const st = await api.get('/audio/state').catch(() => null);
      if (st && st.mic_level > 0.02) lv.push(st.mic_level);
      await new Promise((r) => setTimeout(r, 100));
    }
    if (lv.length < 8) throw new Error('Non ho sentito niente: controlla il microfono e riprova');
    lv.sort((a, b) => a - b);
    const p90 = lv[Math.floor(lv.length * 0.9)];
    const rms = p90 / 4;                                   // il livello del motore e' RMS x 4
    const vol = Math.max(0.4, Math.min(2, 0.12 / Math.max(rms, 1e-3)));
    await setVolume(Math.round(vol * 20) / 20);
    return vol;
  }
}

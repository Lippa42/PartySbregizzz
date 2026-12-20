// Microfono "sempre disponibile": quando non c'e' un brano aperto (giochi, sfondo, video)
// la regia lo accende, lo spegne, cambia effetto e volume da qui. Con un brano aperto
// se ne occupa il player, con le stesse impostazioni salvate.
import { audioCfg, ensureNativeOpen } from './audiocfg.js';
import { fxParamsOf } from './player.js';

export class MicControl {
  constructor(getApi) { this.getApi = getApi; this.on = false; this.lastPoll = 0; }
  fx() {
    try { return { preset: 'naturale', volume: 1, echo: 0.25, reverb: 0.35, ...JSON.parse(localStorage.getItem('ksb.micfx') || '{}') }; } catch { return { preset: 'naturale', volume: 1, echo: 0.25, reverb: 0.35 }; }
  }
  params(preset) { return fxParamsOf(preset); }
  get usable() { return audioCfg().mode === 'native'; }
  async set({ on, preset, volume } = {}) {
    if (!this.usable) throw new Error('Il microfono senza brano funziona con l\'audio a bassa latenza (Impostazioni → Audio)');
    const api = this.getApi();
    await ensureNativeOpen(api);
    const fx = this.fx();
    if (preset) fx.preset = preset;
    if (volume != null) fx.volume = Math.max(0, Math.min(2, Number(volume)));
    localStorage.setItem('ksb.micfx', JSON.stringify(fx));
    const body = { preset: fx.preset, volume: fx.volume, echo: fx.echo, reverb: fx.reverb, params: this.params(fx.preset), key_conf: 0 };   // senza brano: autotune su tutte le note
    if (on !== undefined) { body.on = !!on; localStorage.setItem('ksb.micon', on ? '1' : '0'); }
    await api.post('/audio/mic', body);
    if (on !== undefined) this.on = !!on;
  }
  /** stato reale (il microfono puo' essere stato cambiato dal player o dalle impostazioni) */
  async poll() {
    if (!this.usable || Date.now() - this.lastPoll < 2000) return;
    this.lastPoll = Date.now();
    try { this.on = !!(await this.getApi().get('/audio/state')).mic_on; } catch { /* motore non pronto */ }
  }
  info() { const fx = this.fx(); return { mic: this.on, fx: fx.preset, micvol: fx.volume, fxp: this.params(fx.preset), keyname: null, native: this.usable }; }
}

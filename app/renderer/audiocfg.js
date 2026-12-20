// Impostazioni audio (salvate nel PC) e apertura del motore audio nativo.
const KEY = 'ksb.audio';

export function audioCfg() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* */ }
  const c = { mode: 'native', blocksize: 256, input_channel: 1, exclusive: false, output: null, input: null, browserSink: '', ...saved };
  // dalla 0.5.4: l'esclusivo resta solo se scelto a mano nelle Avanzate (tiene la scheda bloccata per le altre app)
  if (!c.exclusive_manual) c.exclusive = c.exclusive_in = c.exclusive_out = false;
  if (c.mode === 'native' && Number(c.blocksize) < 256 && !(c.output && (c.output.api === 'ASIO' || c.output.api === 'Core Audio'))) c.blocksize = 256;
  // dalla 0.6.7: sul Mac il buffer da 64 fa gracchiare (processore al limite): minimo 128
  if (c.mode === 'native' && Number(c.blocksize) < 128 && c.output && c.output.api === 'Core Audio') c.blocksize = 128;
  // dalla 0.9.1: sul Mac Intel (grafica leggera) 256 campioni: ~5 ms in piu' sulla voce, ma niente
  // gracchiate quando lo schermo lavora (karaoke a tutto schermo, giochi, video)
  if (c.mode === 'native' && window.KSB_LOWPOWER && !c.blocksize_manual && Number(c.blocksize) < 256 && c.output && c.output.api === 'Core Audio') c.blocksize = 256;
  return c;
}
export function saveAudioCfg(c) { localStorage.setItem(KEY, JSON.stringify(c)); }

export const devLabel = (d) => `${d.rank === 0 ? '★ ' : ''}${d.name} · ${d.api.replace('Windows ', '')}${d.note ? ` (${d.note})` : ''}`;

// I numeri dei dispositivi cambiano se si collega/scollega qualcosa: si salvano nome + API.
function find(list, saved) {
  if (!saved) return null;
  const d = list.find((x) => x.name === saved.name && x.api === saved.api) || list.find((x) => x.name === saved.name);
  return d ? d.id : null;
}

export async function nativeConfig(api, cfg = audioCfg(), refresh = false) {
  const devs = await api.get(`/audio/devices${refresh ? '?refresh=true' : ''}`);
  return {
    devs,
    body: {
      output: find(devs.outputs, cfg.output),
      input: find(devs.inputs, cfg.input),
      input_channel: Number(cfg.input_channel) || 1,
      input_channel_manual: !!cfg.input_channel_manual,
      blocksize: Number(cfg.blocksize) || 256,
      exclusive: !!cfg.exclusive,
      exclusive_in: cfg.exclusive_in ?? !!cfg.exclusive,
      exclusive_out: cfg.exclusive_out ?? !!cfg.exclusive,
      music_output: cfg.music_output ? find(devs.outputs, cfg.music_output) : null,
      exclusive_music: !!cfg.exclusive_music,
      music_latency_ms: Number(cfg.music_latency_ms) || null,
    },
  };
}

let openedKey = '';
export async function ensureNativeOpen(api, force = false) {
  const st = await api.get('/audio/state');
  const { body } = await nativeConfig(api);
  const key = JSON.stringify(body);
  if (!force && st.running && key === openedKey) return st;
  const r = await api.post('/audio/open', body);
  openedKey = key;
  return r;
}

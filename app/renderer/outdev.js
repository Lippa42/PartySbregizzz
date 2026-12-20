// Uscita audio per tutto cio' che suona la pagina e non il motore del karaoke: effetti sonori della
// regia (trombetta, applausi...), audio dei giochi, musica di sottofondo, video e collage.
// Si sceglie nelle impostazioni del programma; di base e' la stessa uscita della voce (es. la
// Scarlett), non l'uscita predefinita del sistema.
import { audioCfg } from './audiocfg.js';

const KEY = 'ksb.fxout';           // 'voce' | 'musica' | 'sistema' | deviceId del browser
let cache = { at: 0, id: '' };

export function fxChoice() { return localStorage.getItem(KEY) || 'voce'; }
export function setFxChoice(v) { localStorage.setItem(KEY, v || 'voce'); cache.at = 0; window.dispatchEvent(new Event('ksb-sink')); }

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');

export async function browserOutputs() {
  try {
    return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
  } catch { return []; }
}

/** il deviceId del browser che corrisponde al nome di un dispositivo del motore audio */
export async function matchDevice(name) {
  const w = norm(name);
  if (!w) return '';
  const outs = await browserOutputs();
  const hit = outs.find((d) => norm(d.label) === w) || outs.find((d) => { const l = norm(d.label); return l && (l.includes(w) || w.includes(l)); });
  return hit ? hit.deviceId : '';
}

export async function fxSinkId() {
  if (Date.now() - cache.at < 5000) return cache.id;
  const cfg = audioCfg();
  const c = fxChoice();
  let id = '';
  if (c === 'sistema') id = '';
  else if (c !== 'voce' && c !== 'musica') id = c;
  else if (cfg.mode !== 'native') id = cfg.browserSink || '';
  else id = await matchDevice(c === 'musica' && cfg.music_output ? cfg.music_output.name : cfg.output?.name);
  cache = { at: Date.now(), id };
  return id;
}

/** porta un AudioContext o un elemento <audio>/<video> sull'uscita scelta */
export async function applySink(target) {
  if (!target || !target.setSinkId) return;
  const id = await fxSinkId();
  try { if ((target.sinkId || '') !== id) await target.setSinkId(id); } catch (e) { console.warn('uscita audio non disponibile', e?.message); }
}

/** tiene aggiornato un AudioContext anche quando si cambia l'impostazione */
export function followSink(ctx) {
  applySink(ctx);
  window.addEventListener('ksb-sink', () => applySink(ctx));
  window.addEventListener('storage', (e) => { if (e.key === KEY || e.key === 'ksb.audio') { cache.at = 0; applySink(ctx); } });
}

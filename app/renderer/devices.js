// Dispositivi audio "fisici": raggruppa le varianti di driver (ASIO, WASAPI, WDM-KS, MME…)
// dello stesso apparecchio, sceglie da solo la migliore e prova le combinazioni per il ritardo minimo.
const STOP = new Set(['audio', 'device', 'output', 'input', 'line', 'high', 'definition', 'microsoft', 'sound', 'mapper',
  'driver', 'primary', 'capture', 'windows', 'speakers', 'altoparlanti', 'microfono', 'microphone', 'headphones',
  'cuffie', 'digital', 'interface', 'wave', 'stereo', 'with', 'from', 'for', 'and']);
const RANK = { ASIO: 0, 'Windows WASAPI': 1, 'Windows WDM-KS': 2, 'Windows DirectSound': 3, MME: 4 };

export const tokens = (n) => n.toLowerCase().replace(/\(r\)|\(tm\)/g, '').split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w));

export function kindOf(name) {
  const n = name.toLowerCase();
  if (/focusrite|scarlett|behringer|umc|presonus|steinberg|motu|audient|usb audio codec|asio/.test(n)) return ['interface', '🎚️', 'Scheda audio'];
  if (/hdmi|nvidia|display|tv|samsung|lg |sony|amd high definition|intel\(r\) display/.test(n)) return ['tv', '📺', 'TV / HDMI'];
  if (/bluetooth|hands-free|headset|airpods|buds|bt /.test(n)) return ['bt', '🎧', 'Bluetooth'];
  if (/headphone|cuffie/.test(n)) return ['phones', '🎧', 'Cuffie'];
  if (/stereo mix|missaggio stereo|what u hear|loopback|blackhole|soundflower|zoomaudio|teams audio|aggregat/.test(n)) return ['loop', '🔁', 'Dispositivo virtuale: non è un microfono'];
  // Mac
  if (/macbook|imac|mac mini|mac studio|mac pro/.test(n) && /microf|microphone/.test(n)) return ['mic', '💻', 'Microfono del Mac'];
  if (/macbook|imac|mac mini|mac studio|mac pro/.test(n) && /altoparl|speaker/.test(n)) return ['pc', '💻', 'Altoparlanti del Mac'];
  if (/cuffie esterne|external headphones|uscita cuffie|headphones/.test(n)) return ['pc', '🎧', 'Cuffie / jack del Mac'];
  if (/airpods|beats/.test(n)) return ['bt', '🎧', 'Bluetooth'];
  if (/iphone/.test(n)) return ['mic', '📱', 'Microfono dell\'iPhone (Continuità)'];
  if (/line in|linea in|line input|ingresso linea/.test(n)) return ['line', '🔌', 'Ingresso di linea (jack blu)'];
  if (/digital output|spdif|s\/pdif|optical|ottic/.test(n)) return ['digital', '💿', 'Uscita digitale (ottica / soundbar)'];
  if (/mic|microfono/.test(n)) return ['mic', '🎙️', 'Microfono (jack rosa)'];
  if (/realtek|speaker|altoparlanti|casse/.test(n)) return ['speakers', '🔊', 'Casse del PC'];
  if (/webcam|camera|c9\d\d|brio/.test(n)) return ['cam', '📷', 'Webcam'];
  return ['other', '🔈', 'Audio'];
}

/** list = devs.inputs o devs.outputs dal motore. Ritorna i dispositivi fisici con le varianti di driver. */
export function families(list) {
  const fams = [];
  const sorted = [...list].sort((a, b) => (RANK[a.api] ?? 5) - (RANK[b.api] ?? 5));
  // gli "apparecchi" sono quelli WASAPI (nome completo, uno per dispositivo); senza WASAPI (es. Linux) tutti
  const hasWasapi = list.some((d) => d.api === 'Windows WASAPI');
  for (const d of sorted.filter((x) => (hasWasapi ? x.api === 'Windows WASAPI' : true))) {
    if (!hasWasapi && fams.some((f) => f.name === d.name)) continue;
    const [type, icon, label] = kindOf(d.name);
    fams.push({ key: d.name, name: d.name.replace(/\s*\((.*)\)\s*$/, ' — $1'), type, icon, label, alts: { [d.api]: d }, tk: tokens(d.name) });
  }
  for (const d of sorted) {
    if (fams.some((f) => f.alts[d.api] === d)) continue;
    const tk = tokens(d.name);
    let best = null, score = 0;
    for (const f of fams) {
      const sameStart = d.name.slice(0, 22).toLowerCase() === f.key.slice(0, 22).toLowerCase() ? 3 : 0;
      const ov = tk.filter((w) => f.tk.includes(w)).length + sameStart;
      if (ov > score) { score = ov; best = f; }
    }
    if (best && score >= 1 && !best.alts[d.api]) best.alts[d.api] = d;
    else if (!best && !hasWasapi) { const [type, icon, label] = kindOf(d.name); fams.push({ key: d.name, name: d.name, type, icon, label, alts: { [d.api]: d }, tk }); }
  }
  // l'ASIO della Focusrite va con la Scarlett anche se i nomi non si somigliano
  for (const d of list.filter((x) => x.api === 'ASIO')) {
    const f = fams.find((x) => x.type === 'interface' && !x.alts.ASIO && (/focusrite|scarlett/i.test(x.key) === /focusrite|scarlett/i.test(d.name)));
    if (f) f.alts.ASIO = d;
  }
  return fams.filter((f) => f.type !== 'cam' || list.length < 4);
}

export const bestAlt = (f) => Object.values(f.alts).sort((a, b) => (RANK[a.api] ?? 5) - (RANK[b.api] ?? 5))[0];
export const famOf = (fams, saved) => saved && fams.find((f) => Object.values(f.alts).some((d) => d.name === saved.name && d.api === saved.api));

/** Prova le combinazioni (ASIO, WASAPI esclusivo/condiviso, WDM-KS) e tiene la piu' veloce senza scatti. */
export async function optimize(api, outF, inF, channel, onStep, extra = null, allowExclusive = false) {
  const cands = [];
  const seen = new Set();
  const add = (o, i, b, exOut, exIn) => {
    if (!o || (inF && !i)) return;
    const k = `${o.id}|${i?.id}|${b}|${exOut}|${exIn}`;
    if (!seen.has(k)) { seen.add(k); cands.push({ out: o, inp: i || null, blocksize: b, exclusive_out: exOut, exclusive_in: exIn }); }
  };
  const W = 'Windows WASAPI', K = 'Windows WDM-KS';
  const sameDev = inF && inF === outF;
  // 1) stessa scheda in ASIO (la piu' veloce)
  // buffer: con ASIO si puo' scendere, con i driver di Windows si tiene un margine (sotto i 256 campioni le Realtek "gracchiano")
  if (outF.alts.ASIO && (!inF || inF.alts.ASIO) && (sameDev || !inF)) for (const b of [128, 256]) add(outF.alts.ASIO, inF?.alts.ASIO, b, false, false);
  // 2) microfono e uscita su schede diverse: il microfono col suo driver migliore, l'uscita in WASAPI esclusivo/WDM-KS
  if (inF && !sameDev) {
    // WDM-KS solo se si accetta l'uso esclusivo: sulle Realtek dopo un po' smette di mandare il microfono
    const ins = [inF.alts.ASIO, inF.alts[W], allowExclusive ? inF.alts[K] : null].filter(Boolean);
    for (const i of ins) {
      for (const b of [256, 512]) {
        if (allowExclusive) add(outF.alts[W], i, b, true, false);   // esclusivo solo sull'uscita e solo se richiesto
        add(outF.alts[W], i, b, false, false);
        if (allowExclusive) add(outF.alts[K], i, b, false, false);
      }
    }
  }
  // 3) stessa API per entrambi
  for (const apiName of [W, ...(allowExclusive ? [K] : []), 'ALSA', 'Core Audio', 'Windows DirectSound', 'MME']) {
    const o = outF.alts[apiName]; const i = inF ? inF.alts[apiName] : null;
    const blocks = apiName === 'Core Audio' ? [128, 256] : [256, 512];   // Core Audio del Mac regge buffer piccoli
    const ex = apiName === W && allowExclusive ? [true, false] : [false];
    for (const e of ex) for (const b of blocks) add(o, i, b, e, e);
  }
  cands.splice(16);
  let best = null;
  for (let k = 0; k < cands.length; k++) {
    const c = cands[k];
    onStep?.(k + 1, cands.length, c);
    try {
      const r = await api.post('/audio/open', { ...(extra || {}), output: c.out.id, input: c.inp ? c.inp.id : null, blocksize: c.blocksize, exclusive_out: c.exclusive_out, exclusive_in: c.exclusive_in, input_channel: channel });
      if (r.exclusive_fallback) continue;          // l'esclusivo e' stato rifiutato: la combinazione condivisa e' gia' in lista
      await new Promise((r) => setTimeout(r, 350));
      const a = await api.get('/audio/state');
      await new Promise((r) => setTimeout(r, 3000));   // prova piu' lunga: i disturbi a volte arrivano dopo
      const b2 = await api.get('/audio/state');
      if (b2.xruns - a.xruns === 0 && (!best || b2.voice_latency_ms < best.lat)) best = { ...c, lat: b2.voice_latency_ms };
      if (best && best.lat < 20) break;            // gia' buono: inutile stressare la scheda con altre prove
    } catch { /* combinazione non supportata */ }
  }
  return best;
}

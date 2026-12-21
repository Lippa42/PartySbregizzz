// Cornici a tema per l'intervallo (sopra sfondo, foto, video e collage), con una frase scelta dalla regia.
// Disegnate qui in SVG: leggere, nessun file da scaricare. Pensate per 16:9 (1920x1080).
const W = 1920, H = 1080;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// generatore pseudo-casuale fisso: la cornice e' sempre uguale (niente "ballo" a ogni aggiornamento)
function rnd(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

const star = (cx, cy, r, fill, rot = 0, pts = 5, inner = 0.45) => {
  let d = '';
  for (let i = 0; i < pts * 2; i++) {
    const a = rot + (Math.PI * i) / pts - Math.PI / 2;
    const rr = i % 2 ? r * inner : r;
    d += `${i ? 'L' : 'M'}${(cx + Math.cos(a) * rr).toFixed(1)},${(cy + Math.sin(a) * rr).toFixed(1)}`;
  }
  return `<path d="${d}Z" fill="${fill}"/>`;
};
const heart = (cx, cy, s, fill) => `<path transform="translate(${cx} ${cy}) scale(${s})" d="M0,6 C-9,-2 -6,-10 0,-5 C6,-10 9,-2 0,6Z" fill="${fill}"/>`;
const balloon = (cx, cy, r, fill) => `<g class="fr-bob" style="animation-delay:-${(cx % 5) * 0.7}s"><path d="M${cx},${cy + r * 1.25} q${-r * 0.3},${r * 0.9} ${r * 0.1},${r * 1.9}" stroke="#ddd" stroke-width="2" fill="none"/>
  <ellipse cx="${cx}" cy="${cy}" rx="${r}" ry="${r * 1.22}" fill="${fill}"/><path d="M${cx - 6},${cy + r * 1.2} h12 l-6,10z" fill="${fill}"/>
  <ellipse cx="${cx - r * 0.35}" cy="${cy - r * 0.45}" rx="${r * 0.18}" ry="${r * 0.3}" fill="#fff" opacity=".35"/></g>`;
const confetti = (r, n, colors, area) => Array.from({ length: n }, () => {
  const [x0, y0, w, h] = area[Math.floor(r() * area.length)];
  const x = x0 + r() * w, y = y0 + r() * h, c = colors[Math.floor(r() * colors.length)], a = Math.round(r() * 180);
  return `<rect x="${x.toFixed(0)}" y="${y.toFixed(0)}" width="${(8 + r() * 10).toFixed(0)}" height="${(4 + r() * 6).toFixed(0)}" fill="${c}" transform="rotate(${a} ${x.toFixed(0)} ${y.toFixed(0)})"/>`;
}).join('');
const EDGES = [[0, 0, W, 90], [0, H - 90, W, 90], [0, 0, 90, H], [W - 90, 0, 90, H]];
const vignette = (c, op = 0.55) => `<defs><radialGradient id="vg" cx="50%" cy="50%" r="75%"><stop offset="62%" stop-color="${c}" stop-opacity="0"/><stop offset="100%" stop-color="${c}" stop-opacity="${op}"/></radialGradient></defs><rect width="${W}" height="${H}" fill="url(#vg)"/>`;

// ghirlanda: arco con foglie e palline
function garland(r, y0, sag, from, to, leaf, balls) {
  let s = '';
  const N = 110;
  for (let i = 0; i <= N; i++) {
    const t = i / N, x = from + (to - from) * t, y = y0 + Math.sin(Math.PI * ((t * 3) % 1)) * sag;
    for (let k = 0; k < 3; k++) {
      const a = r() * Math.PI * 2, l = 18 + r() * 14;
      s += `<path d="M${x.toFixed(0)},${y.toFixed(0)} l${(Math.cos(a) * l).toFixed(0)},${(Math.sin(a) * l).toFixed(0)}" stroke="${leaf[k % leaf.length]}" stroke-width="7" stroke-linecap="round"/>`;
    }
    if (i % 9 === 4) {
      const c = balls[Math.floor(r() * balls.length)];
      s += `<circle cx="${x.toFixed(0)}" cy="${(y + 26).toFixed(0)}" r="15" fill="${c}"/><circle cx="${(x - 5).toFixed(0)}" cy="${(y + 21).toFixed(0)}" r="4" fill="#fff" opacity=".5"/>`;
    }
  }
  return s;
}
// lucine: filo con lampadine (si accendono a turno, tranne nella grafica leggera)
function lights(r, y0, sag, from, to, colors) {
  let wire = '', bulbs = '';
  const N = 26;
  const pts = Array.from({ length: N + 1 }, (_, i) => { const t = i / N; return [from + (to - from) * t, y0 + Math.sin(Math.PI * ((t * 4) % 1)) * sag]; });
  wire = `<polyline points="${pts.map((p) => p.map((v) => v.toFixed(0)).join(',')).join(' ')}" fill="none" stroke="#2a3a2a" stroke-width="3"/>`;
  pts.forEach(([x, y], i) => { bulbs += `<ellipse class="fr-bulb b${i % 3}" cx="${x.toFixed(0)}" cy="${(y + 16).toFixed(0)}" rx="8" ry="12" fill="${colors[i % colors.length]}"/>`; });
  return wire + bulbs;
}
function holly(x, y, s = 1, flip = false) {
  const sx = flip ? -s : s;
  return `<g transform="translate(${x} ${y}) scale(${sx} ${s})">
    <path d="M0,0 c30,-10 60,-5 90,-30 c-5,15 5,25 -5,35 c10,5 0,20 -10,25 c5,10 -10,20 -20,15 c-5,10 -25,10 -30,0 c-10,5 -25,-5 -25,-45z" fill="#1f6b3a"/>
    <path d="M0,0 c-10,-30 -5,-60 -30,-90 c15,5 25,-5 35,5 c5,-10 20,0 25,10 c10,-5 20,10 15,20 c10,5 10,25 0,30 c5,10 -5,25 -45,25z" fill="#2a8048"/>
    <circle cx="-6" cy="-6" r="13" fill="#c62828"/><circle cx="14" cy="-2" r="12" fill="#d32f2f"/><circle cx="2" cy="14" r="12" fill="#b71c1c"/></g>`;
}

const THEMES = {
  natale: {
    safe: [21, 11, 9, 11],          // zona libera per le foto: alto, destra, basso, sinistra (% dello schermo)
    fx: 'snow',
    label: '🎄 Natale', font: '#fff', band: '#b3202a', ribbon: true,
    draw(r) {
      const snow = `<path d="M0,${H - 70} ${Array.from({ length: 25 }, (_, i) => `Q${i * 80 + 40},${H - 70 - 20 - r() * 25} ${i * 80 + 80},${H - 70}`).join(' ')} L${W},${H} L0,${H}Z" fill="#f4f7fb"/>`;
      const bauble = (x, len, R, c) => `<g class="fr-swing" style="animation-delay:-${(x % 7) * 0.4}s"><line x1="${x}" y1="20" x2="${x}" y2="${len}" stroke="#d4af37" stroke-width="2"/><rect x="${x - 7}" y="${len - 4}" width="14" height="10" rx="2" fill="#d4af37"/>
        <circle cx="${x}" cy="${len + R + 4}" r="${R}" fill="${c}"/><ellipse cx="${x - R * 0.35}" cy="${len + R * 0.6}" rx="${R * 0.25}" ry="${R * 0.4}" fill="#fff" opacity=".45"/></g>`;
      const gift = (x, y, w, h, c, rib) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${c}"/><rect x="${x + w / 2 - 8}" y="${y}" width="16" height="${h}" fill="${rib}"/><rect x="${x}" y="${y + h * 0.35}" width="${w}" height="14" fill="${rib}"/>
        <path d="M${x + w / 2},${y} c-30,-34 -50,-4 0,0 c50,-4 30,-34 0,0" stroke="${rib}" stroke-width="9" fill="none"/>`;
      const tree = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><rect x="-12" y="-10" width="24" height="40" fill="#5d4037"/><path d="M0,-260 L90,-120 H50 L120,-10 H-120 L-50,-120 H-90Z" fill="#1f6b3a"/>
        <g class="fr-glow">${star(0, -262, 26, '#ffd54f')}</g><circle cx="-40" cy="-60" r="9" fill="#c62828"/><circle cx="30" cy="-110" r="9" fill="#ffd54f"/><circle cx="55" cy="-40" r="9" fill="#42a5f5"/><circle cx="-20" cy="-150" r="8" fill="#c62828"/></g>`;
      return vignette('#0b1f12', 0.6)
        + [[230, 150, 34, '#c62828'], [520, 110, 26, '#d4af37'], [W - 230, 160, 34, '#c62828'], [W - 520, 105, 26, '#1565c0'], [380, 90, 20, '#1565c0'], [W - 380, 95, 22, '#d4af37']].map(([x, l, R, c]) => bauble(x, l, R, c)).join('')
        + garland(r, 18, 30, -40, W + 40, ['#1f6b3a', '#2a8048', '#174f2b'], ['#c62828', '#e0b040', '#c62828', '#1565c0'])
        + garland(r, 30, 24, -40, W + 40, ['#2a8048', '#1f6b3a'], ['#e0b040'])
        + lights(r, 75, 32, 60, W - 60, ['#ffd54f', '#ef5350', '#66bb6a', '#42a5f5']) + snow
        + tree(150, H - 90, 1) + gift(250, H - 175, 110, 90, '#c62828', '#ffd54f') + gift(W - 360, H - 165, 120, 80, '#1565c0', '#e0e0e0') + tree(W - 150, H - 90, 0.85)
        ;
    },
  },
  capodanno: {
    safe: [8, 8, 8, 8],          // zona libera per le foto: alto, destra, basso, sinistra (% dello schermo)
    fx: 'fireworks',
    label: '🥂 Capodanno', font: '#ffe082', band: '#111318',
    draw(r) {
      const gold = ['#ffd54f', '#ffca28', '#fff3c4', '#c9a227'];
      const burst = (cx, cy, R, c) => `<g class="fr-burst" style="animation-delay:-${(cx % 3)}s">` + Array.from({ length: 18 }, (_, i) => { const a = (i / 18) * Math.PI * 2; return `<path d="M${cx + Math.cos(a) * R * 0.3},${cy + Math.sin(a) * R * 0.3} L${(cx + Math.cos(a) * R).toFixed(0)},${(cy + Math.sin(a) * R).toFixed(0)}" stroke="${c}" stroke-width="4" stroke-linecap="round"/><circle cx="${(cx + Math.cos(a) * R).toFixed(0)}" cy="${(cy + Math.sin(a) * R).toFixed(0)}" r="5" fill="${c}"/>`; }).join('') + '</g>';
      const streamer = (x, c) => `<path d="M${x},0 q40,60 0,120 q-40,60 0,120 q40,60 0,120" stroke="${c}" stroke-width="10" fill="none" stroke-linecap="round"/>`;
      return vignette('#000', 0.7) + `<rect x="28" y="28" width="${W - 56}" height="${H - 56}" fill="none" stroke="#c9a227" stroke-width="5" rx="18"/><rect x="44" y="44" width="${W - 88}" height="${H - 88}" fill="none" stroke="#c9a227" stroke-width="1.5" rx="12" opacity=".7"/>`
        + burst(200, 190, 140, '#ffd54f') + burst(W - 210, 170, 120, '#ef9a9a') + burst(W - 120, 380, 70, '#90caf9')
        + streamer(110, '#c9a227') + streamer(W - 330, '#e57373')
        + confetti(r, 140, gold.concat(['#e57373', '#90caf9']), EDGES)
        + Array.from({ length: 22 }, (_, i) => `<g class="fr-twinkle" style="animation-delay:-${(i * 0.37).toFixed(2)}s">${star(r() * W, r() < 0.5 ? r() * 140 : H - r() * 140, 6 + r() * 10, gold[Math.floor(r() * 4)], r() * 3)}</g>`).join('');
    },
  },
  compleanno: {
    safe: [12, 11, 6, 11],          // zona libera per le foto: alto, destra, basso, sinistra (% dello schermo)
    fx: 'confetti',
    label: '🎂 Compleanno', font: '#fff', band: '#7b3fa0',
    draw(r) {
      const cols = ['#ef5350', '#ffca28', '#66bb6a', '#42a5f5', '#ab47bc', '#ff7043'];
      let flags = '';
      for (let row = 0; row < 2; row++) {
        const y0 = 10 + row * 8, sag = 40 + row * 20;
        for (let i = 0; i < 22; i++) {
          const t = (i + 0.5) / 22, x = t * W, y = y0 + Math.sin(Math.PI * ((t * 2) % 1)) * sag;
          flags += `<path d="M${(x - 36).toFixed(0)},${y.toFixed(0)} L${(x + 36).toFixed(0)},${y.toFixed(0)} L${x.toFixed(0)},${(y + 70).toFixed(0)}Z" fill="${cols[(i + row * 3) % cols.length]}"/>`;
        }
        if (row === 1) break;
      }
      return vignette('#1a0f24', 0.45) + flags + balloon(110, 330, 55, '#ef5350') + balloon(190, 440, 48, '#42a5f5') + balloon(80, 520, 42, '#ffca28')
        + balloon(W - 110, 330, 55, '#66bb6a') + balloon(W - 200, 450, 48, '#ab47bc') + balloon(W - 80, 540, 42, '#ff7043')
        + confetti(r, 120, cols, EDGES);
    },
  },
  halloween: {
    safe: [12, 8, 8, 8],          // zona libera per le foto: alto, destra, basso, sinistra (% dello schermo)
    fx: 'embers',
    label: '🎃 Halloween', font: '#ffb74d', band: '#2b1638',
    draw(r) {
      const web = (x, y, sx, sy) => `<g transform="translate(${x} ${y}) scale(${sx} ${sy})" stroke="#ddd" stroke-width="2" fill="none" opacity=".75">${Array.from({ length: 7 }, (_, i) => { const a = (i / 6) * Math.PI / 2; return `<line x1="0" y1="0" x2="${(Math.cos(a) * 260).toFixed(0)}" y2="${(Math.sin(a) * 260).toFixed(0)}"/>`; }).join('')}${[60, 120, 180, 240].map((R) => `<path d="${Array.from({ length: 7 }, (_, i) => { const a = (i / 6) * Math.PI / 2; return `${i ? 'L' : 'M'}${(Math.cos(a) * R).toFixed(0)},${(Math.sin(a) * R).toFixed(0)}`; }).join('')}"/>`).join('')}</g>`;
      const bat = (x, y, s) => `<g class="fr-fly" style="animation-delay:-${(x % 4)}s"><path transform="translate(${x} ${y}) scale(${s})" d="M0,0 c-10,-12 -30,-14 -42,-4 c8,2 10,8 8,14 c-6,-6 -14,-6 -20,0 c10,0 22,6 30,14 c6,-6 12,-8 18,-6 c6,-2 12,0 18,6 c8,-8 20,-14 30,-14 c-6,-6 -14,-6 -20,0 c-2,-6 0,-12 8,-14 c-12,-10 -32,-8 -42,4 c-2,-4 -6,-4 -8,0z" fill="#1a1020"/></g>`;
      const pumpkin = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><ellipse cx="-22" cy="0" rx="30" ry="38" fill="#e65100"/><ellipse cx="22" cy="0" rx="30" ry="38" fill="#e65100"/><ellipse cx="0" cy="0" rx="30" ry="40" fill="#f57c00"/><rect x="-5" y="-50" width="10" height="16" fill="#33691e"/><path class="fr-flick" d="M-22,-8 l10,-12 l10,12z M2,-8 l10,-12 l10,12z" fill="#ffd54f"/><path class="fr-flick" d="M-24,12 q24,22 48,0 l-8,6 l-8,-6 l-8,6 l-8,-6 l-8,6z" fill="#ffd54f"/></g>`;
      return vignette('#12061c', 0.7) + web(0, 0, 1, 1) + web(W, 0, -1, 1) + bat(400, 90, 1.4) + bat(1500, 120, 1.1) + bat(1650, 60, 0.8) + bat(260, 200, 0.7)
        + pumpkin(120, H - 80, 1.4) + pumpkin(260, H - 60, 1) + pumpkin(W - 130, H - 80, 1.4);
    },
  },
  carnevale: {
    safe: [17, 4, 17, 4],          // zona libera per le foto: alto, destra, basso, sinistra (% dello schermo)
    fx: 'confetti',
    label: '🎭 Carnevale', font: '#fff', band: '#1a237e',
    draw(r) {
      const cols = ['#e53935', '#fdd835', '#43a047', '#1e88e5', '#8e24aa', '#fb8c00'];
      let diam = '';
      for (let i = 0; i < 40; i++) {
        const c = cols[i % cols.length];
        diam += `<path d="M${i * 48},0 l24,30 l-24,30 l-24,-30z" fill="${c}"/><path d="M${i * 48 + 24},${H} l24,-30 l-24,-30 l-24,30z" fill="${cols[(i + 2) % cols.length]}"/>`;
      }
      const serp = (x0, y0, c) => `<path d="M${x0},${y0} ${Array.from({ length: 8 }, (_, i) => `q${30},${i % 2 ? -40 : 40} ${60},0`).join(' ')}" stroke="${c}" stroke-width="7" fill="none" stroke-linecap="round"/>`;
      return vignette('#0b0f2a', 0.5) + diam + serp(40, 160, '#fdd835') + serp(W - 520, 180, '#e53935') + serp(60, H - 170, '#1e88e5') + serp(W - 520, H - 160, '#8e24aa') + confetti(r, 170, cols, EDGES);
    },
  },
  sanvalentino: {
    safe: [9, 7, 7, 7],          // zona libera per le foto: alto, destra, basso, sinistra (% dello schermo)
    fx: 'hearts',
    label: '💘 San Valentino', font: '#fff', band: '#ad1457',
    draw(r) {
      return vignette('#3b0a1e', 0.55) + Array.from({ length: 70 }, () => {
        const [x0, y0, w, h] = EDGES[Math.floor(r() * 4)];
        return heart(x0 + r() * w, y0 + r() * h, 2 + r() * 4, ['#e91e63', '#f06292', '#ff8a80', '#c2185b'][Math.floor(r() * 4)]);
      }).join('') + `<g class="fr-beat">${heart(150, 160, 11, '#e91e63')}</g><g class="fr-beat" style="animation-delay:-.4s">${heart(W - 150, 160, 11, '#f06292')}</g>`;
    },
  },
  pasqua: {
    safe: [4, 10, 13, 10],          // zona libera per le foto: alto, destra, basso, sinistra (% dello schermo)
    fx: 'petals',
    label: '🐣 Pasqua', font: '#5d4037', band: '#fff3e0',
    draw(r) {
      const egg = (x, y, s, c, c2) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M0,-40 c22,0 32,30 32,48 c0,20 -14,32 -32,32 c-18,0 -32,-12 -32,-32 c0,-18 10,-48 32,-48z" fill="${c}"/><path d="M-30,4 q15,-10 30,0 q15,10 30,0" stroke="${c2}" stroke-width="6" fill="none"/><path d="M-26,20 q13,-8 26,0 q13,8 26,0" stroke="#fff" stroke-width="4" fill="none" opacity=".7"/></g>`;
      const flower = (x, y, c) => `<g transform="translate(${x} ${y})"><g class="fr-spin" style="animation-duration:${14 + (x % 9)}s">${Array.from({ length: 6 }, (_, i) => `<ellipse rx="10" ry="20" fill="${c}" transform="rotate(${i * 60}) translate(0 -16)"/>`).join('')}<circle r="9" fill="#ffd54f"/></g></g>`;
      const pal = ['#f8bbd0', '#b3e5fc', '#c8e6c9', '#fff9c4', '#d1c4e9'];
      return vignette('#fff8e1', 0.35) + `<path d="M0,${H - 60} q${W / 4},-40 ${W / 2},0 t${W / 2},0 V${H} H0z" fill="#aed581"/>`
        + [180, 280, 380, W - 380, W - 280, W - 180].map((x, i) => egg(x, H - 80 - (i % 2) * 10, 1.1, pal[i % 5], pal[(i + 2) % 5])).join('')
        + Array.from({ length: 14 }, (_, i) => flower(i < 7 ? 40 + r() * 140 : W - 40 - r() * 140, 60 + r() * 400, pal[i % 5])).join('');
    },
  },
  laurea: {
    safe: [8, 4, 4, 4],          // zona libera per le foto: alto, destra, basso, sinistra (% dello schermo)
    fx: 'confetti',
    label: '🎓 Laurea', font: '#fff', band: '#b71c1c',
    draw(r) {
      const laurel = (x, y, flip) => `<g transform="translate(${x} ${y}) scale(${flip ? -1 : 1} 1)">${Array.from({ length: 12 }, (_, i) => { const a = -0.3 + i * 0.13; const px = Math.cos(a) * 160 - 160, py = Math.sin(a) * 160; return `<ellipse cx="${px.toFixed(0)}" cy="${py.toFixed(0)}" rx="10" ry="22" fill="${i % 2 ? '#558b2f' : '#689f38'}" transform="rotate(${(a * 57 + 30).toFixed(0)} ${px.toFixed(0)} ${py.toFixed(0)})"/>`; }).join('')}</g>`;
      const cap = (x, y) => `<g transform="translate(${x} ${y})"><g class="fr-swing2"><path d="M-70,0 L0,-30 L70,0 L0,30Z" fill="#212121"/><path d="M-40,14 v26 q40,22 80,0 v-26 L0,30z" fill="#333"/><path d="M50,8 v40" stroke="#c62828" stroke-width="5"/><circle cx="50" cy="52" r="7" fill="#c62828"/></g></g>`;
      return vignette('#1a0000', 0.55) + `<rect x="22" y="22" width="${W - 44}" height="${H - 44}" fill="none" stroke="#c62828" stroke-width="14" rx="10"/>` + laurel(260, 180, false) + laurel(W - 260, 180, true) + cap(W / 2, 110)
        + confetti(r, 60, ['#c62828', '#fff', '#ffd54f'], EDGES);
    },
  },
  matrimonio: {
    safe: [7, 4, 4, 4],          // zona libera per le foto: alto, destra, basso, sinistra (% dello schermo)
    fx: 'petals',
    label: '💍 Matrimonio', font: '#5d4a1f', band: '#fffaf0',
    draw() {
      const flour = (x, y, sx, sy) => `<g transform="translate(${x} ${y}) scale(${sx} ${sy})" stroke="#c9a227" stroke-width="3" fill="none"><path d="M0,0 c60,0 90,30 90,70 c0,30 -30,40 -45,25 c-12,-12 0,-30 15,-22"/><path d="M0,0 c0,60 30,90 70,90 c30,0 40,-30 25,-45 c-12,-12 -30,0 -22,15"/><circle cx="0" cy="0" r="6" fill="#c9a227"/></g>`;
      const rings = `<g transform="translate(${W / 2} 90)" stroke="#c9a227" stroke-width="7" fill="none"><g class="fr-glow"><circle cx="-22" cy="0" r="34"/><circle cx="22" cy="0" r="34"/></g></g>`;
      return vignette('#fff8e7', 0.55) + `<rect x="30" y="30" width="${W - 60}" height="${H - 60}" fill="none" stroke="#c9a227" stroke-width="3" rx="20"/>` + flour(30, 30, 1, 1) + flour(W - 30, 30, -1, 1) + flour(30, H - 30, 1, -1) + flour(W - 30, H - 30, -1, -1) + rings;
    },
  },
  bimbi: {
    safe: [10, 10, 4, 10],          // zona libera per le foto: alto, destra, basso, sinistra (% dello schermo)
    fx: 'bubbles',
    label: '🧸 Bimbi', font: '#3949ab', band: '#e3f2fd',
    draw(r) {
      const cloud = (x, y, s) => `<g class="fr-drift" style="animation-delay:-${(x % 6)}s"><g transform="translate(${x} ${y}) scale(${s})" fill="#fff"><circle cx="0" cy="0" r="40"/><circle cx="45" cy="-15" r="50"/><circle cx="95" cy="0" r="40"/><rect x="0" y="0" width="95" height="40"/></g></g>`;
      const pal = ['#ffcc80', '#a5d6a7', '#90caf9', '#f48fb1', '#fff59d', '#ce93d8'];
      return vignette('#bbdefb', 0.45) + cloud(60, 90, 1) + cloud(W - 260, 80, 1.1) + cloud(W / 2 - 60, 50, 0.7)
        + balloon(120, H - 300, 45, '#f48fb1') + balloon(W - 120, H - 310, 45, '#90caf9')
        + Array.from({ length: 40 }, (_, i) => { const [x0, y0, w, h] = EDGES[Math.floor(r() * 4)]; return `<g class="fr-twinkle" style="animation-delay:-${(i * 0.29).toFixed(2)}s">${star(x0 + r() * w, y0 + r() * h, 8 + r() * 12, pal[Math.floor(r() * 6)], r() * 2)}</g>`; }).join('');
    },
  },
  estate: {
    safe: [4, 18, 7, 18],          // zona libera per le foto: alto, destra, basso, sinistra (% dello schermo)
    fx: 'bubbles',
    label: '🏖️ Estate', font: '#fff', band: '#0277bd',
    draw() {
      const sun = `<g transform="translate(${W - 160} 150)"><g class="fr-spin" style="animation-duration:40s"><circle r="70" fill="#ffca28"/>${Array.from({ length: 12 }, (_, i) => `<path d="M0,-90 l8,-30 l8,30z" fill="#ffb300" transform="rotate(${i * 30}) translate(-8 0)"/>`).join('')}</g></g>`;
      const palm = (x, flip) => `<g transform="translate(${x} ${H}) scale(${flip ? -1 : 1} 1)"><g class="fr-sway"><path d="M0,0 q20,-200 70,-380" stroke="#6d4c41" stroke-width="22" fill="none"/>${[-160, -110, -60, -20, 30].map((a) => `<path d="M70,-380 q${Math.cos(a / 57) * 120},${Math.sin(a / 57) * 60 - 40} ${Math.cos(a / 57) * 220},${Math.sin(a / 57) * 160}" stroke="#2e7d32" stroke-width="18" fill="none" stroke-linecap="round"/>`).join('')}</g></g>`;
      const waves = `<g class="fr-wave"><path d="M0,${H - 50} ${Array.from({ length: 16 }, (_, i) => `q60,-30 120,0`).join(' ')} V${H} H0z" fill="#4fc3f7" opacity=".85"/><path d="M0,${H - 25} ${Array.from({ length: 16 }, () => `q60,-24 120,0`).join(' ')} V${H} H0z" fill="#0288d1"/></g>`;
      return vignette('#01579b', 0.35) + sun + palm(40, false) + palm(W - 40, true) + waves;
    },
  },
  neon: {
    safe: [5, 4, 5, 4],          // zona libera per le foto: alto, destra, basso, sinistra (% dello schermo)
    fx: 'sparkle',
    label: '💡 Neon anni \'80', font: '#ff4fd8', band: '#0a0614', neon: true,
    draw() {
      return vignette('#05010f', 0.65) + `<rect class="fr-neon" x="34" y="34" width="${W - 68}" height="${H - 68}" rx="26" fill="none" stroke="#ff4fd8" stroke-width="9"/>
        <rect class="fr-neon c" x="60" y="60" width="${W - 120}" height="${H - 120}" rx="18" fill="none" stroke="#3ff2ff" stroke-width="5"/>
        <path d="M0,${H - 150} L${W},${H - 150}" stroke="#ff4fd8" stroke-width="2" opacity=".4"/>${Array.from({ length: 9 }, (_, i) => `<path d="M${W / 2},${H - 150} L${(i - 4) * 520 + W / 2},${H}" stroke="#ff4fd8" stroke-width="2" opacity=".35"/>`).join('')}`;
    },
  },
  polaroid: {
    safe: [3.5, 4, 22, 4],          // zona libera per le foto: alto, destra, basso, sinistra (% dello schermo)
    fx: '',
    label: '📷 Polaroid', font: '#333', band: 'transparent', polaroid: true,
    draw() {
      return `<path fill-rule="evenodd" d="M0,0 H${W} V${H} H0Z M70,60 H${W - 70} V${H - 190} H70Z" fill="#f6f4ef"/><path d="M70,60 H${W - 70} V${H - 190} H70Z" fill="none" stroke="#ddd" stroke-width="3"/>`;
    },
  },
  cinema: {
    safe: [10, 2, 10, 2],          // zona libera per le foto: alto, destra, basso, sinistra (% dello schermo)
    fx: 'sparkle',
    label: '🎬 Cinema', font: '#ffd54f', band: '#000',
    draw() {
      const strip = (y) => `<rect x="0" y="${y}" width="${W}" height="90" fill="#111"/><g class="fr-film">${Array.from({ length: 42 }, (_, i) => `<rect x="${i * 50 + 12}" y="${y + 14}" width="26" height="18" rx="4" fill="#eee"/><rect x="${i * 50 + 12}" y="${y + 58}" width="26" height="18" rx="4" fill="#eee"/>`).join('')}</g>`;
      return strip(0) + strip(H - 90) + vignette('#000', 0.4);
    },
  },
};

export const FRAME_LIST = Object.entries(THEMES).map(([id, t]) => ({ id, label: t.label }));

// ---------------------------------------------------------------- effetti animati (particelle leggere su canvas)
// Pochi elementi, disegnati a bassa risoluzione: girano bene anche sul Mac mini. Con la grafica leggera si spengono.
const FX_COLORS = {
  confetti: ['#ef5350', '#ffca28', '#66bb6a', '#42a5f5', '#ab47bc', '#ff7043', '#fff'],
  hearts: ['#e91e63', '#f06292', '#ff8a80', '#ffffff'],
  petals: ['#f8bbd0', '#fce4ec', '#fff3e0', '#f48fb1'],
  bubbles: ['#ffffff'], embers: ['#ffb74d', '#ff7043', '#ffd54f'], sparkle: ['#fff8e1', '#ffe082', '#ffffff'],
  fireworks: ['#ffd54f', '#ef5350', '#90caf9', '#a5d6a7', '#f48fb1', '#fff'],
};
class FrameFx {
  constructor(parent, kind, colors) {
    this.kind = kind;
    this.cols = colors || FX_COLORS[kind] || ['#fff'];
    this.cv = document.createElement('canvas');
    this.cv.className = 'fr-fx';
    parent.append(this.cv);
    this.ctx = this.cv.getContext('2d');
    this.p = []; this.boom = []; this.nextBoom = 0;
    this.resize();
    this._rs = () => this.resize();
    addEventListener('resize', this._rs);
    const n = { snow: 70, confetti: 45, hearts: 18, petals: 26, bubbles: 22, embers: 30, sparkle: 26, fireworks: 22 }[kind] || 30;
    for (let i = 0; i < n; i++) this.p.push(this.spawn(true));
    this.last = performance.now();
    const loop = (t) => { this.raf = requestAnimationFrame(loop); if (document.body.classList.contains('lowfx')) { this.ctx.clearRect(0, 0, this.w, this.h); return; } this.step(Math.min(0.05, (t - this.last) / 1000), t); this.last = t; };
    this.raf = requestAnimationFrame(loop);
  }
  resize() {
    // mezza risoluzione: sono puntini sfumati, non serve di piu'
    this.w = this.cv.width = Math.max(320, Math.round(innerWidth / 2));
    this.h = this.cv.height = Math.max(180, Math.round(innerHeight / 2));
    this.k = this.h / 540;
  }
  spawn(init) {
    const { w, h, k } = this, R = Math.random, c = this.cols[Math.floor(R() * this.cols.length)];
    const up = ['hearts', 'bubbles', 'embers'].includes(this.kind);
    const p = { x: R() * w, y: init ? R() * h : (up ? h + 20 : -20), c, ph: R() * 6.28, a: R() * 6.28, life: 0 };
    switch (this.kind) {
      case 'snow': Object.assign(p, { r: (1.1 + R() * 2.8) * k, vy: (14 + R() * 26) * k, sw: (6 + R() * 14) * k, o: 0.5 + R() * 0.5 }); break;
      case 'confetti': Object.assign(p, { r: (3 + R() * 3) * k, vy: (30 + R() * 40) * k, sw: (10 + R() * 20) * k, va: (R() - 0.5) * 8, o: 0.9 }); break;
      case 'petals': Object.assign(p, { r: (3 + R() * 3) * k, vy: (18 + R() * 22) * k, sw: (20 + R() * 30) * k, va: (R() - 0.5) * 3, o: 0.85 }); break;
      case 'hearts': Object.assign(p, { r: (4 + R() * 6) * k, vy: -(18 + R() * 22) * k, sw: (10 + R() * 18) * k, o: 0.75 }); break;
      case 'bubbles': Object.assign(p, { r: (3 + R() * 9) * k, vy: -(14 + R() * 20) * k, sw: (6 + R() * 12) * k, o: 0.5 }); break;
      case 'embers': Object.assign(p, { r: (0.8 + R() * 1.6) * k, vy: -(16 + R() * 26) * k, sw: (8 + R() * 16) * k, o: 0.9 }); break;
      default: { // scintille ferme che si accendono e si spengono, soprattutto vicino ai bordi
        const edge = R() < 0.8;
        if (edge) { const side = Math.floor(R() * 4); p.x = side === 2 ? R() * w * 0.12 : side === 3 ? w - R() * w * 0.12 : R() * w; p.y = side === 0 ? R() * h * 0.15 : side === 1 ? h - R() * h * 0.15 : R() * h; }
        Object.assign(p, { r: (2 + R() * 4) * k, vy: 0, sw: 0, o: 1, tw: 0.6 + R() * 1.4 });
      }
    }
    return p;
  }
  burst() {
    const { w, h, k } = this, R = Math.random;
    const x = w * (R() < 0.5 ? 0.08 + R() * 0.25 : 0.67 + R() * 0.25), y = h * (0.1 + R() * 0.3);
    const c = this.cols[Math.floor(R() * this.cols.length)], n = 36;
    for (let i = 0; i < n; i++) { const a = (i / n) * 6.28 + R() * 0.2, v = (60 + R() * 50) * k; this.boom.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, c, life: 0, max: 1.2 + R() * 0.6 }); }
  }
  step(dt, t) {
    const { ctx, w, h } = this;
    ctx.clearRect(0, 0, w, h);
    for (let i = 0; i < this.p.length; i++) {
      let p = this.p[i];
      p.life += dt;
      p.y += p.vy * dt;
      p.ph += dt * 1.3;
      const x = p.x + Math.sin(p.ph) * p.sw;
      if (p.y > h + 30 || p.y < -30) { this.p[i] = p = this.spawn(false); continue; }
      ctx.globalAlpha = p.o;
      ctx.fillStyle = p.c;
      switch (this.kind) {
        case 'snow': ctx.beginPath(); ctx.arc(x, p.y, p.r, 0, 6.28); ctx.fill(); break;
        case 'confetti': case 'petals': {
          p.a += (p.va || 0) * dt;
          ctx.save(); ctx.translate(x, p.y); ctx.rotate(p.a); ctx.scale(1, Math.abs(Math.sin(p.ph * 1.7)) * 0.8 + 0.2);
          if (this.kind === 'confetti') ctx.fillRect(-p.r, -p.r * 0.5, p.r * 2, p.r); else { ctx.beginPath(); ctx.ellipse(0, 0, p.r * 1.3, p.r * 0.7, 0, 0, 6.28); ctx.fill(); }
          ctx.restore(); break;
        }
        case 'hearts': {
          const s = p.r / 6; ctx.globalAlpha = p.o * Math.min(1, p.y / (h * 0.4));
          ctx.save(); ctx.translate(x, p.y); ctx.scale(s, s); ctx.beginPath(); ctx.moveTo(0, 6); ctx.bezierCurveTo(-9, -2, -6, -10, 0, -5); ctx.bezierCurveTo(6, -10, 9, -2, 0, 6); ctx.fill(); ctx.restore(); break;
        }
        case 'bubbles': {
          ctx.globalAlpha = p.o * Math.min(1, p.y / (h * 0.3)); ctx.strokeStyle = p.c; ctx.lineWidth = Math.max(1, p.r * 0.15);
          ctx.beginPath(); ctx.arc(x, p.y, p.r, 0, 6.28); ctx.stroke(); ctx.globalAlpha *= 0.6; ctx.beginPath(); ctx.arc(x - p.r * 0.35, p.y - p.r * 0.35, p.r * 0.22, 0, 6.28); ctx.fill(); break;
        }
        case 'embers': ctx.globalAlpha = p.o * (0.5 + 0.5 * Math.sin(p.ph * 4)) * Math.min(1, p.y / (h * 0.5)); ctx.beginPath(); ctx.arc(x, p.y, p.r, 0, 6.28); ctx.fill(); break;
        default: { // scintilla a croce
          const v = Math.max(0, Math.sin(p.life * p.tw * 2.2 + p.a)); if (v < 0.02) break;
          ctx.globalAlpha = v; const r = p.r * (0.5 + v * 0.7);
          ctx.beginPath(); ctx.moveTo(p.x, p.y - r * 2); ctx.lineTo(p.x + r * 0.35, p.y - r * 0.35); ctx.lineTo(p.x + r * 2, p.y); ctx.lineTo(p.x + r * 0.35, p.y + r * 0.35);
          ctx.lineTo(p.x, p.y + r * 2); ctx.lineTo(p.x - r * 0.35, p.y + r * 0.35); ctx.lineTo(p.x - r * 2, p.y); ctx.lineTo(p.x - r * 0.35, p.y - r * 0.35); ctx.closePath(); ctx.fill();
        }
      }
    }
    if (this.kind === 'fireworks') {
      if (t > this.nextBoom) { this.burst(); this.nextBoom = t + 1600 + Math.random() * 2200; }
      for (const b of this.boom) {
        b.life += dt; b.vx *= 0.985; b.vy = b.vy * 0.985 + 40 * this.k * dt; b.x += b.vx * dt; b.y += b.vy * dt;
        ctx.globalAlpha = Math.max(0, 1 - b.life / b.max); ctx.fillStyle = b.c; ctx.beginPath(); ctx.arc(b.x, b.y, 1.6 * this.k, 0, 6.28); ctx.fill();
      }
      this.boom = this.boom.filter((b) => b.life < b.max);
    }
    ctx.globalAlpha = 1;
  }
  dispose() { cancelAnimationFrame(this.raf); removeEventListener('resize', this._rs); this.cv.remove(); }
}

export class FrameOverlay {
  constructor(parent) {
    this.el = document.createElement('div');
    this.el.className = 'st-cornice';
    parent.append(this.el);
    this.key = '';
  }
  set(theme, text) {
    const t = THEMES[theme];
    const key = t ? `${theme}|${text || ''}` : '';
    if (key === this.key) return;
    this.key = key;
    if (this.fx) { this.fx.dispose(); this.fx = null; }
    this.fit(t, text);
    if (!t) { this.el.innerHTML = ''; this.el.classList.remove('on'); return; }
    const r = rnd(theme.length * 7919 + 13);
    let caption = '';
    const txt = String(text || '').trim().slice(0, 60);
    if (txt) {
      const fs = txt.length > 34 ? 52 : txt.length > 22 ? 64 : 78;
      const y = t.polaroid ? H - 85 : H - 135;
      const w = Math.min(W - 300, txt.length * fs * 0.56 + 140);
      caption = t.polaroid
        ? `<text x="${W / 2}" y="${y}" text-anchor="middle" font-family="'Caveat','Comic Sans MS',cursive" font-size="${fs + 10}" fill="#333">${esc(txt)}</text>`
        : `${t.ribbon ? `<path d="M${W / 2 - w / 2 - 50},${y - fs * 0.85} l50,${fs * 0.55} l-50,${fs * 0.55} h50 V${y + fs * 0.45} h-50z M${W / 2 + w / 2 + 50},${y - fs * 0.85} l-50,${fs * 0.55} l50,${fs * 0.55} h-50 V${y + fs * 0.45} h50z" fill="#7f1018"/>` : ''}
          <rect x="${W / 2 - w / 2}" y="${y - fs * 1.05}" width="${w}" height="${fs * 1.55}" rx="${t.ribbon ? 4 : fs * 0.4}" fill="${t.band}" opacity="${t.band === 'transparent' ? 0 : 0.92}"/>
          <text x="${W / 2}" y="${y}" text-anchor="middle" font-family="'Fredoka','Poppins',sans-serif" font-weight="700" font-size="${fs}" fill="${t.font}" ${t.neon ? 'class="fr-neon-t"' : ''}>${esc(txt)}</text>`;
    }
    this.el.innerHTML = `<svg class="fr-art" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">${t.draw(r)}${caption ? `<g class="fr-cap">${caption}</g>` : ''}</svg>`;
    if (t.fx) this.fx = new FrameFx(this.el, t.fx);
    // la cornice entra con una piccola animazione, ogni volta che si cambia tema o frase
    this.el.classList.remove('on', 'in'); void this.el.offsetWidth; this.el.classList.add('on', 'in');
  }
  /** foto e video si rimpiccioliscono dentro la cornice: si vedono sempre per intero */
  fit(t, text) {
    const host = this.el.parentElement;
    if (!host) return;
    host.classList.toggle('framed', !!t);
    if (!t) return;
    const [top, right, bottom, left] = t.safe || [8, 6, 8, 6];
    // con la frase, sotto resta lo spazio per la fascia (la polaroid ce l'ha gia')
    const b = String(text || '').trim() && !t.polaroid ? Math.max(bottom, 19) : bottom;
    host.style.setProperty('--fr-t', `${top}%`); host.style.setProperty('--fr-r', `${right}%`);
    host.style.setProperty('--fr-b', `${b}%`); host.style.setProperty('--fr-l', `${left}%`);
  }
  dispose() { if (this.fx) this.fx.dispose(); this.el.parentElement?.classList.remove('framed'); this.el.remove(); }
}

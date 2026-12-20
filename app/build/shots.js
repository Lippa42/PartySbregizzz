// Prova a schermo (sviluppo): avvia la festa, apre telefoni simulati (regia + ospiti) e salva
// schermate in KSB_SHOTS. Uso:
//   KSB_RUNTIME_DIR=... KSB_DATA_DIR=... KSB_SHOTS=/tmp/shots xvfb-run electron . --no-sandbox
'use strict';
const { BrowserWindow, session } = require('electron');
const fs = require('fs');
const path = require('path');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function shots(win, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const errs = [];
  const snap = async (w, name) => { const img = await w.webContents.capturePage(); fs.writeFileSync(path.join(dir, `${name}.png`), img.toPNG()); };
  const js = (w, code) => w.webContents.executeJavaScript(code, true);
  for (let i = 0; i < 240 && !(await js(win, "!!document.querySelector('#shell:not(.hidden)')")); i++) await wait(500);
  await wait(2500);
  const eng = await js(win, 'ksb.startEngine()');
  const H = { 'X-KSB-Token': eng.engine.token };
  const info = await (await fetch(`${eng.engine.url}/party/info`, { headers: H })).json();
  const url = info.lan_url.replace(/^http:\/\/[^/:]+/, 'http://127.0.0.1');
  console.log('festa', url, 'pin', info.pin);

  const phone = async (name) => {
    for (const k of Object.keys(session.fromPartition(`tel-${name}`).cookies)) void k;
    const w = new BrowserWindow({ width: 400, height: 860, show: true, webPreferences: { partition: `tel-${name}` } });
    w.webContents.on('console-message', (e) => { if ((e.level === 'error' || e.level === 3) && !/favicon/.test(e.message)) errs.push(`${name}: ${e.message}`); });
    await w.loadURL(url);
    await wait(1500);
    await js(w, 'window.confirm = () => true; window.prompt = () => "500"; 1');
    return w;
  };
  win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 3) errs.push(`pc: ${e.message}`); });

  // regia
  const rg = await phone('regia');
  await js(rg, "document.querySelector('#toregia').click()"); await wait(400);
  for (const d of String(info.pin)) { await js(rg, `document.querySelector('#pad [data-k="${d}"]').click()`); await wait(80); }
  await wait(1200);
  // ospiti
  const guests = [];
  for (const n of ['Anna', 'Bruno', 'Carla', 'Dario']) {
    const g = await phone(n);
    await js(g, `document.querySelector('#nick').value='${n}'; document.querySelector('#go').click()`);
    guests.push(g); await wait(300);
  }
  await wait(1000);
  const tab = (t) => js(rg, `document.querySelector('[data-tab="${t}"]')?.click()`);
  // approva tutti
  await tab('approva'); await wait(600);
  for (let i = 0; i < 6; i++) { await js(rg, "document.querySelector('[data-a=player][data-ok=\"1\"]')?.click()"); await wait(500); }
  await wait(800);
  await snap(rg, 'r01-approva');

  const send = (m) => js(rg, `new Promise((res) => { const ws = new WebSocket(location.origin.replace('http','ws') + '/ws'); ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', k: '${url.split('#k=')[1]}', rk: localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('ksb.rk')) || '') })); setTimeout(() => res(1), 50); })`);
  void send;
  const scr = path.resolve(process.env.KSB_SHOTS_STEPS || path.join(__dirname, 'shots-steps.js'));
  if (fs.existsSync(scr)) await require(scr)({ win, rg, guests, js, snap, wait, tab, eng, H, url, info });
  console.log('ERRORI', errs.length, errs.slice(0, 15).join('\n'));
};

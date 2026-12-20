// passi della prova RC5: classifica, sondaggio, impostore, tombola, scaletta della musica
module.exports = async ({ win, rg, guests, js, snap, wait, tab }) => {
  const regia = (m) => js(rg, `window.__act ? window.__act(${JSON.stringify(m)}) : null`);
  void regia;
  // impostazioni del PC: pannello aggiornamenti
  await js(win, "document.querySelector('[data-view=settings],#nav-settings,[data-nav=settings]')?.click()"); await wait(1200);
  await js(win, "document.querySelector('#upd-panel')?.scrollIntoView()"); await wait(400);
  await snap(win, 'p01-impostazioni-aggiornamenti');
  // giochi: sondaggio in automatico
  await tab('giochi'); await wait(700);
  await js(rg, "document.querySelector('[data-g=sondaggio]').click()"); await wait(500);
  await js(rg, "document.querySelector('[data-go=sondaggio]').click()"); await wait(1500);
  await js(rg, "document.querySelector('#gpanel [data-ga=next], #gpanel .btn.primary')?.click()"); await wait(1500);
  const ans = ['Ombrellone', 'ombrellone', 'Crema', 'crema'];
  for (const [i, g] of guests.entries()) { await js(g, `(()=>{const t=document.querySelector('#gt');if(t){t.value='${ans[i]}';document.querySelector('#gs').click()}})()`); await wait(300); }
  await wait(5000);
  await snap(win, 'g01-sondaggio-svela1');
  await wait(3000);
  await snap(win, 'g02-sondaggio-svela2'); await snap(guests[0], 'g03-tel-sondaggio');
  await js(rg, "[...document.querySelectorAll('#gpanel button')].find((b)=>/Ferma|Termina/.test(b.textContent))?.click()"); await wait(500);
  await wait(1500);
  // tombola: un premio
  await tab('giochi'); await wait(600);
  await js(rg, "document.querySelector('[data-g=tombola]')?.click()"); await wait(500);
  await js(rg, "document.querySelector('[data-go=tombola]')?.click()"); await wait(1200);
  await js(rg, "document.querySelector('[data-ga=next]')?.click()"); await wait(800);
  for (let i = 0; i < 40; i++) { await js(rg, "document.querySelector('[data-ga=draw]')?.click()"); await wait(120); }
  await wait(600);
  await snap(win, 'g04-tombola'); await snap(guests[1], 'g05-tel-tombola');
  // classifica in regia
  await tab('gente'); await wait(900);
  await js(rg, "document.querySelector('[data-sc][data-v=\"10\"]')?.click()"); await wait(700);
  await js(rg, "document.querySelector('[data-set]')?.click()"); await wait(900);
  await snap(rg, 'r02-classifica');
  // musica dell'intervallo
  await tab('intervallo'); await wait(900);
  await js(rg, "document.querySelector('#gmdir')?.click()"); await wait(2000);
  await js(rg, "document.querySelector('#gmlist')?.scrollIntoView()"); await wait(300);
  await snap(rg, 'r03-scaletta');
  await js(win, "document.querySelector('[data-view=festa],#nav-festa')?.click()");
};

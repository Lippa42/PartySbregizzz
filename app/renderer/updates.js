// Aggiornamenti dell'app senza reinstallare (pannello in Impostazioni + avviso all'avvio).
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function initUpdates({ ksb, toast }) {
  const $ = (s) => document.querySelector(s);
  let last = null, busy = false;

  const status = (html) => { const el = $('#upd-status'); if (el) el.innerHTML = html; };
  const bar = (f) => { const b = $('#upd-bar'); if (!b) return; b.classList.toggle('hidden', f == null); if (f != null) b.firstElementChild.style.width = `${Math.round(f * 100)}%`; };
  ksb.onUpdateProgress((p) => { bar(p.f); status(esc(p.msg || '')); });

  function render(r) {
    last = r;
    const go = $('#upd-go'), rev = $('#upd-revert');
    rev?.classList.toggle('hidden', !r?.running_update);
    if (!r) return;
    const cur = `In uso: <strong>${esc(r.current)}</strong>${r.running_update ? ` (installata: ${esc(r.builtin)})` : ''}`;
    if (r.error) { status(`${cur}<br><span style="color:var(--err)">${esc(r.error)}</span>`); go.classList.add('hidden'); return; }
    if (r.reinstall) { status(`${cur}<br>C'è la versione <strong>${esc(r.latest)}</strong>, ma richiede di reinstallare l'app (scaricala da GitHub).`); go.classList.add('hidden'); return; }
    if (r.available) {
      status(`${cur}<br>Nuova versione: <strong>${esc(r.latest)}</strong>${r.note ? ` · ${esc(r.note)}` : ''}`);
      go.classList.remove('hidden'); go.textContent = `Aggiorna a ${r.latest}`;
    } else {
      status(`${cur}${r.latest ? ' · è la più recente' : ''}${r.failed ? `<br><span style="color:var(--warn)">La ${esc(r.failed)} non partiva: si usa la versione installata.</span>` : ''}`);
      go.classList.add('hidden');
    }
  }

  async function check(quiet) {
    if (busy) return last;
    if (!quiet) status('Controllo…');
    const r = await ksb.updateCheck();
    render(r);
    return r;
  }

  async function apply() {
    if (!last?.tag || busy) return;
    busy = true; $('#upd-go').disabled = true;
    const r = await ksb.updateApply(last.tag);
    busy = false; $('#upd-go').disabled = false; bar(null);
    done(r);
  }

  function done(r) {
    if (!r || !r.ok) { if (r?.error) { status(`<span style="color:var(--err)">${esc(r.error)}</span>`); toast(r.error, 'err'); } return; }
    status(`Versione <strong>${esc(r.version)}</strong> pronta: si attiva al riavvio.`);
    const go = $('#upd-go');
    go.classList.remove('hidden'); go.textContent = 'Riavvia ora';
    go.onclick = () => ksb.relaunch();
    banner(`PartySbregizz ${r.version} è pronta`, 'Riavvia ora', () => ksb.relaunch());
  }

  function banner(text, label, fn) {
    $('#upd-banner')?.remove();
    const el = document.createElement('div');
    el.id = 'upd-banner';
    el.className = 'upd-banner';
    el.innerHTML = `<span>⬆️ ${esc(text)}</span><button class="btn primary sm">${esc(label)}</button><button class="btn ghost sm" title="Più tardi">✕</button>`;
    el.children[1].onclick = () => { el.remove(); fn(); };
    el.children[2].onclick = () => el.remove();
    document.body.append(el);
  }

  $('#upd-check').onclick = () => check(false);
  $('#upd-go').onclick = () => apply();
  $('#upd-file').onclick = async () => done(await ksb.updateFile());
  $('#upd-revert').onclick = async () => { await ksb.updateRevert(); toast('Al prossimo avvio torna la versione installata'); banner('Torna la versione installata', 'Riavvia ora', () => ksb.relaunch()); };

  ksb.updateInfo().then((i) => { render({ ...i, latest: null }); if (!i.enabled) { $('#upd-panel')?.classList.add('hidden'); } });
  // all'avvio: un controllo discreto, solo un avviso (mai riavvii da soli: potrebbe esserci una festa)
  setTimeout(async () => {
    try {
      const r = await check(true);
      if (r && r.available && !r.reinstall) banner(`Nuova versione ${r.latest}`, 'Aggiorna', async () => { await apply(); });
    } catch { /* senza rete */ }
  }, 8000);
  return { check };
}

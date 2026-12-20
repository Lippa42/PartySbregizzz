// Mini tutorial sullo schermo: una schermata alla volta, la regia va avanti dal telefono.
// Sta sopra a tutto (karaoke, giochi, sfondo), non intercetta clic.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export class TutorialCard {
  constructor(parent = document.body) {
    this.el = document.createElement('div');
    this.el.id = 'tutorial';
    this.el.className = 'hidden';
    parent.append(this.el);
    this.key = '';
  }
  render(st) {
    const t = st?.tutorial;
    const key = t ? `${t.game}|${t.i}` : '';
    if (key === this.key) return;
    this.key = key;
    if (!t) { this.el.classList.add('hidden'); this.el.innerHTML = ''; return; }
    this.el.innerHTML = `<div class="tu-card tu-in">
      <div class="tu-top">${esc(t.title)}</div>
      <div class="tu-emoji">${esc(t.emoji)}</div>
      <h1>${esc(t.head)}</h1>
      <p>${esc(t.text)}</p>
      <div class="tu-dots">${Array.from({ length: t.n }, (_, i) => `<i class="${i === t.i ? 'on' : ''}"></i>`).join('')}</div>
    </div>`;
    this.el.classList.remove('hidden');
  }
}

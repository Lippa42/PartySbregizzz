'use strict';
// Piccole funzioni condivise da avvio e aggiornamenti (devono restare compatibili tra versioni).
const fs = require('fs');
const path = require('path');

/** "1.0.0-rc5" -> [1,0,0,-1,5]; una versione senza "-rcN" e' piu' nuova di tutte le sue rc */
function parts(v) {
  const m = String(v || '').trim().replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)(?:-([a-z]+)\.?(\d+))?/i);
  if (!m) return null;
  return [+m[1], +m[2], +m[3], m[4] ? -1 : 0, m[5] ? +m[5] : 0];
}
/** true se a e' piu' nuova di b */
function newer(a, b) {
  const x = parts(a), y = parts(b);
  if (!x || !y) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
/** cartella degli aggiornamenti: accanto ai dati (le versioni portatili si aggiornano con la chiavetta) */
function updatesDir(app, exeDir) {
  if (app.isPackaged && process.platform !== 'darwin' && fs.existsSync(path.join(exeDir, 'portatile.txt'))) return null;
  return path.join(app.getPath('appData'), 'KaraSbregizz', 'aggiornamenti');
}
module.exports = { newer, parts, updatesDir };

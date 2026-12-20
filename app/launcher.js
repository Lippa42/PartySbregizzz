'use strict';
// Avvio di PartySbregizz.
// Se nella cartella dei dati c'e' un aggiornamento scaricato (codice di app + motore piu' nuovo di
// quello installato), parte quello; altrimenti la versione installata. Se un aggiornamento non riesce
// ad avviarsi due volte di fila, si torna da soli alla versione installata.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const { newer, updatesDir } = require('./updver');

const builtin = require('./package.json').version;
process.env.KSB_BUILTIN_VERSION = builtin;
let root = null;
try {
  const dir = updatesDir(app, path.dirname(process.execPath));
  const cur = dir && JSON.parse(fs.readFileSync(path.join(dir, 'attuale.json'), 'utf8'));
  const p = cur && path.join(dir, cur.version);
  if (cur && !cur.bad && newer(cur.version, builtin) && fs.existsSync(path.join(p, 'app', 'main.js')) && fs.existsSync(path.join(p, 'engine', 'ksb_engine'))) {
    cur.tries = (cur.tries || 0) + 1;
    if (cur.tries > 2) {
      cur.bad = true;           // non parte: si torna alla versione installata
      fs.writeFileSync(path.join(dir, 'attuale.json'), JSON.stringify(cur, null, 2));
    } else {
      fs.writeFileSync(path.join(dir, 'attuale.json'), JSON.stringify(cur, null, 2));
      root = p;
      process.env.KSB_CODE_ROOT = p;
      process.env.KSB_CODE_VERSION = cur.version;
    }
  }
} catch { /* nessun aggiornamento */ }

if (root) require(path.join(root, 'app', 'main.js'));
else require('./main.js');

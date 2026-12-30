// per test_relay.py: in una cartella con "npm i miniflare@4" copiare questo file come run.mjs e indicarla in KSB_MINIFLARE
import { Miniflare } from 'miniflare';
import { readFileSync } from 'node:fs';
const mf = new Miniflare({ port: +process.argv[3], modules: [{ type: 'ESModule', path: 'smistatore.js', contents: readFileSync(process.argv[2], 'utf8') }], compatibilityDate: '2026-01-01',
  bindings: { CHIAVE: 'segreta' }, durableObjects: { STANZA: { className: 'Stanza', useSQLite: true } } });
await mf.ready; console.log('PRONTO');

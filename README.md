# Party! (PartySbregizz)

Karaoke automatico per feste in casa (uso personale): separa voce e base, sincronizza il testo parola per parola, sfondi a ritmo, modalità festa con telefoni degli ospiti, regia dal telefono, TV e giochi.

Versione attuale: **1.0.0-rc11**

## Struttura

```
app/                interfaccia Electron (launcher.js -> main.js, updater.js, preload.js, renderer/)
  renderer/         schermo, regia desktop, player, giochi sullo schermo, cornici (frames.js)
engine/             motore Python (FastAPI)
  ksb_engine/       separazione, testi, allineamento, ritmo, libreria, audio/DSP, server
    party/          festa: core, giochi (games.py), quiz, musica, media, web app dei telefoni
  tests/            test senza GPU né rete
build/              repack.py, icone, AppRun, .desktop, ziptool, LEGGIMI
app/build/          prova a schermo con telefoni simulati (shots.js)
```

## Avvio in sviluppo

```bash
# motore
cd engine && python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
python -m pytest -q tests

# interfaccia
cd app && npm install && npm start
```

## Aggiornamenti senza reinstallare

Dalla 1.0.0-rc5 l'app si aggiorna da sola: legge `versione.json` (in questa repo, ramo `main`),
scarica lo zip del tag indicato e lo mette nella cartella dei dati (`…/KaraSbregizz/aggiornamenti`);
al riavvio `app/launcher.js` fa partire il codice nuovo. Se non parte due volte di fila torna da solo
alla versione installata. Electron e i componenti Python restano quelli installati.

Per pubblicare un aggiornamento:
1. alza la versione in `app/package.json`, `engine/ksb_engine/__init__.py` e nell'etichetta di `app/renderer/index.html`;
2. fai il commit e il push del codice;
3. aggiorna `versione.json`: `version`, `ref` (l'hash di quel commit, oppure un tag), `note`; `min_shell` solo se serve reinstallare l'app. Poi commit e push.

La repo deve restare pubblica: l'app la legge senza password.

## Pacchetti

Pacchetti: AppImage per Linux, zip per Mac Intel (x64), zip per Windows 64 bit.

Gli script completi `build/pack-*.js` sono andati persi. Per ora `build/repack.py` rifà i pacchetti partendo da pacchetti già fatti (stessa versione di Electron) e ci mette dentro `app/` ed `engine/` di questa cartella:

```bash
python3 build/repack.py --base CARTELLA_CON_I_PACCHETTI --out dist \
  --rcodesign PERCORSO/rcodesign --appimagetool PERCORSO/appimagetool --runtime PERCORSO/runtime-x86_64
```

Lo script fa anche queste cose:
- **Mac:** aggiorna l'hash `ElectronAsarIntegrity` in `Info.plist` e firma di nuovo l'app con `rcodesign` (firma ad-hoc).
- **Windows:** aggiorna l'hash dell'asar anche dentro l'eseguibile.

Binari esterni che non sono nella repo e vanno aggiunti al momento del pacchetto:
- `linux-lib/` (libportaudio, libjack, libdb) per l'AppImage
- `mac-bin/cloudflared`
- `rcodesign`, `appimagetool` + runtime type2

## Regole del progetto

- Solo uso personale: nessun audio o testo protetto nella repo.
- Niente clonazione di voci né caricature di persone reali.
- Tutti i calcoli avvengono sui propri computer.

## Come entrano gli ospiti

- **🛰️ Internet** (consigliato): uno "smistatore" gratuito nel tuo account Cloudflare (`engine/ksb_engine/party/smistatore.js`), con indirizzo fisso `party.<nome>.workers.dev` e senza dominio. Si prepara una volta sola da Party! → Festa → Internet: account gratuito, token, incolla. Il token non viene salvato. Se cade la linea del computer i telefoni restano collegati e si riprende da soli.
- **📶 Offline**: computer e telefoni sulla stessa rete (router o Wi-Fi, anche senza internet). Con nome e password della rete salvati, sulla TV compaiono due QR: 1 Wi-Fi, 2 gioco.
- **📌 Tailscale**: Tailscale Funnel, indirizzo fisso. Tailscale va installato sul computer della festa; gli ospiti non installano niente.
- **☁️ Tunnel**: Cloudflare Quick Tunnel, senza account. Se si riapre l'indirizzo cambia e il QR nuovo compare sullo schermo.

Il QR resta valido per 12 ore anche se riavvii l'app («Nuovo QR» lo cambia subito).

# KaraSbregizz

Karaoke automatico per feste in casa (uso personale): separa voce e base, sincronizza il testo parola per parola, sfondi a ritmo, modalità festa con telefoni degli ospiti, regia dal telefono, TV e giochi.

Versione attuale: **1.0.0-rc4**

## Struttura

```
app/                interfaccia Electron (main.js, preload.js, renderer/)
  renderer/         schermo, regia desktop, player, giochi sullo schermo, cornici (frames.js)
engine/             motore Python (FastAPI)
  ksb_engine/       separazione, testi, allineamento, ritmo, libreria, audio/DSP, server
    party/          festa: core, giochi (games.py), quiz, musica, media, web app dei telefoni
  tests/            test senza GPU né rete
build/              file per i pacchetti (icone, AppRun, .desktop, ziptool, LEGGIMI)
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

## Pacchetti

Pacchetti: AppImage per Linux, zip per Mac Intel (x64), zip per Windows 64 bit.

Gli script `build/pack-*.js` vanno riscritti: sono andati persi e la RC4 è stata ottenuta aggiornando l'`app.asar` dei pacchetti RC3.
- **Mac:** l'hash `ElectronAsarIntegrity` in `Info.plist` va aggiornato e l'app va firmata di nuovo con `rcodesign` (firma ad-hoc).
- **Windows:** l'hash dell'asar è anche nelle risorse di `KaraSbregizz.exe`.

Binari esterni che non sono nella repo e vanno aggiunti al momento del pacchetto:
- `linux-lib/` (libportaudio, libjack, libdb) per l'AppImage
- `mac-bin/cloudflared`
- `rcodesign`, `appimagetool` + runtime type2

## Regole del progetto

- Solo uso personale: nessun audio o testo protetto nella repo.
- Niente clonazione di voci né caricature di persone reali.
- Tutti i calcoli avvengono sui propri computer.

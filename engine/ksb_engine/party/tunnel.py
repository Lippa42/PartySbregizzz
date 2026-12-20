"""Tunnel Cloudflare (Quick Tunnel, senza account): il PC fa tutti i calcoli, Cloudflare
inoltra soltanto il traffico verso un indirizzo https casuale *.trycloudflare.com."""
from __future__ import annotations

import logging
import re
import subprocess
import sys
import threading
import time

from ..config import find_binary

log = logging.getLogger("ksb.tunnel")
_URL = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")


class Tunnel:
    def __init__(self):
        self.proc: subprocess.Popen | None = None
        self.url: str | None = None
        self.status = "spento"        # spento | avvio | attivo | errore
        self.error: str | None = None
        self.port: int | None = None
        self.restarts = 0             # riavvii automatici (l'indirizzo cambia a ogni riavvio)
        self.url_changed_at = 0.0

    def start(self, port: int):
        self.stop()
        self.port, self.restarts = port, 0
        self._spawn()

    def _spawn(self):
        port = self.port
        exe = find_binary("cloudflared")
        if not exe:
            self.status, self.error = "errore", "cloudflared non trovato: reinstalla i componenti da Impostazioni"
            return
        self.status, self.url, self.error = "avvio", None, None
        self.proc = subprocess.Popen(
            [exe, "tunnel", "--no-autoupdate", "--url", f"http://127.0.0.1:{port}"],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
            creationflags=0x08000000 if sys.platform == "win32" else 0)
        threading.Thread(target=self._read, args=(self.proc,), daemon=True).start()

    def _read(self, proc):
        t0 = time.time()
        for line in proc.stdout:
            m = _URL.search(line)
            if m and not self.url:
                self.url, self.status = m.group(0), "attivo"
                log.info("Tunnel attivo: %s", self.url)
            if "ERR" in line and not self.url and time.time() - t0 > 20:
                self.error = line.strip()[-200:]
        if proc is self.proc:
            had_url = bool(self.url)
            self.status = "errore" if self.status != "spento" else "spento"
            self.error = self.error or "il tunnel si è chiuso"
            self.url = None
            if self.status == "errore" and self.port:
                # cloudflared si è chiuso (rete caduta, processo terminato…): lo riapro da solo.
                # Finché il processo resta vivo Cloudflare ricollega da sé senza cambiare indirizzo.
                wait = min(30, 2 * 2 ** min(self.restarts, 4))
                self.restarts += 1
                log.warning("Tunnel chiuso, lo riapro tra %d s", wait)
                threading.Timer(wait, self._respawn, args=(proc, had_url)).start()

    def _respawn(self, old, had_url):
        if self.proc is not old or not self.port:
            return                    # nel frattempo è stato spento o riavviato a mano
        self._spawn()
        if had_url:
            self.url_changed_at = time.time()

    def stop(self):
        self.port = None
        p, self.proc = self.proc, None
        self.url, self.status = None, "spento"
        if p and p.poll() is None:
            p.terminate()
            try:
                p.wait(3)
            except subprocess.TimeoutExpired:
                p.kill()

    def info(self) -> dict:
        return {"status": self.status, "url": self.url, "error": self.error, "restarts": self.restarts,
                "url_changed_at": self.url_changed_at}

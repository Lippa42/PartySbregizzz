"""Collegamento da internet: il PC fa tutti i calcoli, fuori si inoltra soltanto il traffico.

- Funnel: Tailscale Funnel, indirizzo https fisso (*.ts.net): se cade la linea il QR resta valido.
- Tunnel: Cloudflare Quick Tunnel, senza account, indirizzo casuale *.trycloudflare.com (riserva).

Tutti e due sono sorvegliati (Watched): si prova davvero l'indirizzo pubblico, come farebbe un
telefono. Se manca la linea del PC si aspetta; se la linea c'e' ma l'indirizzo non risponde, si riavvia."""
from __future__ import annotations

import http.client
import ipaddress
import json
import logging
import os
import re
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import time

from urllib.parse import urlsplit

from ..config import find_binary

log = logging.getLogger("ksb.tunnel")
_URL = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")

_TS_URL = re.compile(r"https://login\.tailscale\.com/\S+")
PING = "/ping"
PONG = b"party-ok"
NOWIN = 0x08000000 if sys.platform == "win32" else 0


# ---------------------------------------------------------------- prova dell'indirizzo pubblico
def _ctx() -> ssl.SSLContext:
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except Exception:  # noqa: BLE001
        return ssl.create_default_context()


def _get(ip: str, host: str, port: int, path: str, timeout: float = 6, headers: dict | None = None) -> tuple[int, bytes]:
    """GET https verso un IP preciso, con il nome giusto nel certificato"""
    raw = socket.create_connection((ip, port), timeout)
    try:
        sock = _ctx().wrap_socket(raw, server_hostname=host)
    except BaseException:
        raw.close()
        raise
    c = http.client.HTTPSConnection(host, port, timeout=timeout)
    c.sock = sock
    try:
        c.request("GET", path, headers={"User-Agent": "Party", "Connection": "close", **(headers or {})})
        res = c.getresponse()
        return res.status, res.read(4096)
    finally:
        c.close()


def public_ips(host: str) -> list[str] | None:
    """Indirizzi visti da internet. Non si chiede al sistema: sul PC che pubblica, Tailscale risponde con
    l'indirizzo interno, e un nome appena nato resterebbe "inesistente" nella memoria del sistema.
    None = non si e' potuto chiedere; [] = il nome non c'e' (ancora)."""
    for ip, path in (("1.1.1.1", "/dns-query"), ("8.8.8.8", "/resolve")):
        try:
            code, body = _get(ip, ip, 443, f"{path}?name={host}&type=A", headers={"Accept": "application/dns-json"})
            if code == 200:
                return [a["data"] for a in json.loads(body).get("Answer", []) if a.get("type") == 1]
        except (OSError, ValueError, http.client.HTTPException):
            continue
    return None


def line_up() -> bool:
    for ip in ("1.1.1.1", "8.8.8.8", "9.9.9.9"):
        try:
            socket.create_connection((ip, 443), 3).close()
            return True
        except OSError:
            continue
    return False


def probe(url: str) -> bool | None:
    """True = i telefoni entrano; False = non risponde; None = non si puo' dire"""
    u = urlsplit(url)
    ips = public_ips(u.hostname)
    if ips is None:
        return None if line_up() else False
    ips = [i for i in ips if ipaddress.ip_address(i).is_global]
    for ip in ips[:2]:
        try:
            code, body = _get(ip, u.hostname, u.port or 443, PING)
            if code == 200 and PONG in body:
                return True
        except (OSError, http.client.HTTPException):
            continue
    return False


class Watched:
    """sorveglianza comune: self.url, self.status, self.heal()"""
    EVERY = 8.0
    GRACE = 25.0            # quanto si aspetta che si ricolleghi da solo (a linea tornata)
    GRACE_NEW = 90.0        # lo stesso, per un indirizzo che non ha ancora mai risposto

    def _watch_init(self):
        self.health = ""              # "" non si sa | ok | linea (manca internet al PC) | giu
        self.ever_ok = False
        self.heals = 0                # riavvii di fila senza successo
        self.bad_since: float | None = None
        self._watch_gen = 0

    def _watch_start(self):
        self._watch_gen += 1
        self.health, self.ever_ok, self.heals, self.bad_since = "", False, 0, None
        threading.Thread(target=self._watch, args=(self._watch_gen,), daemon=True, name="ksb-link-watch").start()

    def _watch_stop(self):
        self._watch_gen += 1

    def _watch(self, gen: int):
        while gen == self._watch_gen:
            try:
                self.check()
            except Exception:  # noqa: BLE001
                log.exception("controllo del collegamento")
            time.sleep(self.EVERY if self.health in ("", "ok") else 4)

    def check(self, now: float | None = None):
        url = self.url
        if self.status != "attivo" or not url:
            return
        ok = probe(url)
        if url != self.url:
            return                    # cambiato nel frattempo
        now = time.time() if now is None else now
        if ok is None:
            self.health = ""
            return
        if ok:
            if self.health in ("linea", "giu"):
                log.info("Collegamento tornato")
            self.health, self.ever_ok, self.heals, self.bad_since = "ok", True, 0, None
            return
        if not line_up():
            self.health, self.bad_since = "linea", None      # riavviare non serve: si aspetta la linea
            return
        self.health = "giu"
        if self.bad_since is None:
            self.bad_since = now
        grace = (self.GRACE if self.ever_ok else self.GRACE_NEW) * 2 ** min(self.heals, 3)
        if now - self.bad_since >= grace:
            self.heals += 1
            self.bad_since = now
            log.warning("L'indirizzo non risponde da %d s: riavvio il collegamento", grace)
            self.heal()


class Tunnel(Watched):
    via = "cloudflare"
    GRACE = 40.0            # riavviare cambia indirizzo: prima si lascia riprovare cloudflared

    def __init__(self):
        self._watch_init()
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
        self._watch_start()

    def _spawn(self):
        port = self.port
        exe = find_binary("cloudflared")
        if not exe:
            self.status, self.error = "errore", "cloudflared non trovato: reinstalla i componenti da Impostazioni"
            return
        self.status, self.url, self.error = "avvio", None, None
        self.proc = subprocess.Popen(
            [exe, "tunnel", "--no-autoupdate", "--protocol", "http2", "--url", f"http://127.0.0.1:{port}"],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
            creationflags=NOWIN)
        threading.Thread(target=self._read, args=(self.proc,), daemon=True).start()

    def _read(self, proc):
        t0 = time.time()
        for line in proc.stdout:
            m = _URL.search(line)
            if m and not self.url and proc is self.proc:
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

    def heal(self):
        """cloudflared e' vivo ma scollegato (errore 1033): se ne apre uno nuovo, con un altro indirizzo"""
        old = self.proc
        self.restarts += 1
        self.ever_ok = False
        self._spawn()                 # prima il nuovo: cosi' la chiusura del vecchio non fa ripartire niente
        self.url_changed_at = time.time()
        if old and old is not self.proc and old.poll() is None:
            old.terminate()

    def stop(self):
        self._watch_stop()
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
                "url_changed_at": self.url_changed_at, "via": self.via, "health": self.health, "action": None}


def find_tailscale() -> str | None:
    for c in ("/Applications/Tailscale.app/Contents/MacOS/Tailscale", os.path.expanduser("~/Applications/Tailscale.app/Contents/MacOS/Tailscale"),
              r"C:\Program Files\Tailscale\tailscale.exe"):
        if os.path.exists(c):
            return c
    return shutil.which("tailscale") or next((c for c in ("/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale") if os.path.exists(c)), None)


class Funnel(Watched):
    """Tailscale Funnel: pubblica SOLO la porta dei telefoni su https://<pc>.<rete>.ts.net"""
    via = "tailscale"
    PORTS = (443, 8443, 10000)        # le sole ammesse da Funnel
    GRACE_NEW = 660.0                 # la prima volta il nome puo' metterci fino a 10 minuti ad arrivare ovunque
    RETRY = 5.0

    def __init__(self):
        self._watch_init()
        self.url: str | None = None
        self.status = "spento"        # spento | avvio | manca | accedi | approva | attivo | errore
        self.error: str | None = None
        self.action: str | None = None   # pagina da aprire per andare avanti
        self.port: int | None = None
        self.restarts = 0
        self.out_port: int | None = None
        self._gen = 0
        self._proc: subprocess.Popen | None = None
        self._opened = False

    # -------------------------------------------------------------- comandi
    def _env(self):
        return {**os.environ, "TAILSCALE_BE_CLI": "1"}      # sul Mac l'app fa anche da comando

    def _ts(self, *args, timeout=15) -> tuple[int, str]:
        exe = find_tailscale()
        if not exe:
            return 127, ""
        try:
            p = subprocess.run([exe, *args], capture_output=True, text=True, encoding="utf-8", errors="replace",
                               timeout=timeout, env=self._env(), stdin=subprocess.DEVNULL, creationflags=NOWIN)
            return p.returncode, p.stdout if p.returncode == 0 else (p.stderr or p.stdout)
        except (OSError, subprocess.TimeoutExpired) as e:
            return 1, str(e)

    def _json(self, *args) -> dict | None:
        code, out = self._ts(*args)
        try:
            return (json.loads(out) or {}) if code == 0 else None
        except ValueError:
            return None

    def _set(self, status, error=None, action=None):
        self.status, self.error, self.action = status, error, action
        if status != "attivo":
            self.url = None

    # -------------------------------------------------------------- avvio
    def start(self, port: int):
        self.stop()
        self.port, self.restarts = port, 0
        self._gen += 1
        self._opened = False
        self._set("avvio")
        threading.Thread(target=self._run, args=(self._gen,), daemon=True, name="ksb-funnel").start()
        self._watch_start()

    def _run(self, gen: int):
        while gen == self._gen and self.port:
            try:
                if self._try(gen):
                    return
            except Exception as e:  # noqa: BLE001
                log.exception("funnel")
                if gen == self._gen:
                    self._set("errore", str(e)[:200])
            time.sleep(self.RETRY)      # si riprova: appena l'utente ha fatto il passo che manca si va avanti

    def _try(self, gen: int) -> bool:
        if not find_tailscale():
            self._set("manca", "Tailscale non è installato su questo computer", "https://tailscale.com/download")
            return False
        st = self._json("status", "--json", "--peers=false")
        if st is None:
            if sys.platform == "darwin" and not self._opened:
                self._opened = True
                subprocess.run(["open", "-g", "-a", "Tailscale"], check=False, capture_output=True, timeout=15)
            self._set("errore", "Tailscale non risponde: apri l'app Tailscale su questo computer")
            return False
        state = st.get("BackendState")
        if state in ("NeedsLogin", "NeedsMachineAuth"):
            self._set("accedi", "Apri Tailscale su questo computer ed entra con il tuo account", st.get("AuthURL") or None)
            return False
        if state == "Stopped":
            self._ts("up", timeout=25)
            return False
        host = str((st.get("Self") or {}).get("DNSName") or "").rstrip(".")
        if state != "Running" or not host:
            self._set("avvio")
            return False
        out_port = self._pick_port(host)
        if not out_port:
            self._set("errore", "Le porte di Tailscale Funnel sono già usate da altri servizi di questo computer")
            return False
        code, out = self._publish(gen, out_port)
        if gen != self._gen:
            return True
        if not self._published(host, out_port):
            m = _TS_URL.search(out)
            if m:
                self._set("approva", "Approva Funnel nella pagina di Tailscale", m.group(0))
            elif "denied" in out.lower() and sys.platform.startswith("linux"):
                self._set("errore", "Su Linux serve una volta sola: sudo tailscale set --operator=$USER")
            else:
                self._set("errore", (out.strip()[-200:] or f"Tailscale ha risposto con errore {code}"))
            return False
        self.out_port = out_port
        self.error = self.action = None
        self.url = f"https://{host}" + ("" if out_port == 443 else f":{out_port}")
        self.status = "attivo"
        log.info("Funnel attivo: %s", self.url)
        return True

    def _pick_port(self, host: str) -> int | None:
        """la prima porta libera, senza toccare quello che l'utente pubblica gia' con Tailscale"""
        conf = self._json("funnel", "status", "--json") or {}
        for p in self.PORTS:
            web = (conf.get("Web") or {}).get(f"{host}:{p}")
            if web is None and str(p) not in (conf.get("TCP") or {}):
                return p
            handlers = (web or {}).get("Handlers") or {}
            proxy = str((handlers.get("/") or {}).get("Proxy") or "")
            if len(handlers) == 1 and re.fullmatch(r"http://127\.0\.0\.1:479[01]\d/?", proxy):
                return p              # e' nostra, rimasta da una festa precedente
        return None

    def _published(self, host: str, p: int) -> bool:
        conf = self._json("funnel", "status", "--json") or {}
        key = f"{host}:{p}"
        proxy = str((((conf.get("Web") or {}).get(key) or {}).get("Handlers") or {}).get("/", {}).get("Proxy") or "")
        return bool((conf.get("AllowFunnel") or {}).get(key)) and proxy.rstrip("/").endswith(f":{self.port}")

    def _publish(self, gen: int, out_port: int) -> tuple[int, str]:
        """se Funnel non e' ancora approvato il comando stampa la pagina da aprire e resta in attesa"""
        p = subprocess.Popen([find_tailscale(), "funnel", "--bg", "--yes", f"--https={out_port}", f"http://127.0.0.1:{self.port}"],
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, text=True,
                             encoding="utf-8", errors="replace", env=self._env(), creationflags=NOWIN)
        self._proc = p
        out = ""
        for line in p.stdout:
            out += line
            m = _TS_URL.search(line)
            if m and gen == self._gen:
                self._set("approva", "Approva Funnel nella pagina di Tailscale", m.group(0))
        return p.wait(), out

    def heal(self):
        """l'indirizzo non cambia: si ripubblica e, se non basta, si ricollega Tailscale"""
        self.restarts += 1
        if self.heals > 1:
            self._ts("down")
            self._ts("up", timeout=25)
        if self.out_port and self.port:
            self._ts("funnel", "--bg", "--yes", f"--https={self.out_port}", f"http://127.0.0.1:{self.port}", timeout=30)

    def stop(self):
        self._watch_stop()
        self._gen += 1
        p, self._proc = self._proc, None
        if p and p.poll() is None:
            p.kill()
        if self.out_port:
            self._ts("funnel", f"--https={self.out_port}", "off", timeout=5)
        self.port = self.out_port = None
        self._set("spento")

    def info(self) -> dict:
        return {"status": self.status, "url": self.url, "error": self.error, "restarts": self.restarts, "url_changed_at": 0,
                "via": self.via, "health": self.health, "action": self.action}

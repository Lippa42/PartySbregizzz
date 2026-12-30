"""Server per i telefoni (ospiti e regia), raggiungibile dalla rete di casa e, se attivo,
dal tunnel Cloudflare. Espone SOLO la pagina web, il canale in tempo reale e il caricamento
immagini: niente motore, file o impostazioni del PC."""
from __future__ import annotations

import asyncio
import io
import json
import logging
import secrets
import socket
import threading
import time
from pathlib import Path

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from starlette.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response

from .. import config
from .core import Conn, Party
from .images import MAX_BYTES, process_upload
from .quizbank import QuizBank
from .relay import Relay
from .tunnel import PING, PONG, Funnel, Tunnel

log = logging.getLogger("ksb.guest")
WEB = Path(__file__).resolve().parent / "web"


def _ver(name: str) -> str:
    st = (WEB / name).stat()
    return f"{int(st.st_mtime)}-{st.st_size}"
SEC_HEADERS = {
    "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob: https://i.ytimg.com; "
                               "style-src 'self' 'unsafe-inline'; connect-src 'self' wss: ws:; script-src 'self'",
    "Cache-Control": "no-store",
}


async def ws_session(ws: WebSocket, party: Party, role: str, regia_keys: set | None = None):
    """Un telefono o una finestra dell'app collegati in tempo reale."""
    await ws.accept()
    loop = asyncio.get_running_loop()
    q: asyncio.Queue = asyncio.Queue(maxsize=200)

    def send(msg: dict):
        def put():
            if q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            q.put_nowait(msg)
        loop.call_soon_threadsafe(put)

    conn = Conn(send=send, role=role)
    conn.kick = lambda: send({"t": "kicked"})

    async def writer():
        while True:
            msg = await q.get()
            await ws.send_text(json.dumps(msg, ensure_ascii=False))
            if msg.get("t") == "kicked":
                await ws.close()
                return

    wtask = asyncio.create_task(writer())
    authed = role == "host"
    if authed:
        party.connect(conn)
    try:
        while True:
            raw = await ws.receive_text()
            if len(raw) > 60000:
                continue
            try:
                m = json.loads(raw)
            except json.JSONDecodeError:
                continue
            if not authed:
                # il primo messaggio deve contenere la chiave della stanza (dal QR)
                if m.get("t") != "hello" or not secrets.compare_digest(str(m.get("k", "")), party.token):
                    send({"t": "badroom"})
                    await asyncio.sleep(0.2)
                    break
                authed = True
                if m.get("rk") and regia_keys is not None and m["rk"] in regia_keys:
                    conn.role = "regia"
                elif m.get("lk") and m["lk"] in party.lavagna_keys:
                    conn.role = "lavagna"
                party.connect(conn)
            res = await asyncio.to_thread(party.handle, conn, m)
            if res and "_search" in res:
                try:
                    results = await asyncio.to_thread(party.search, res["_search"])
                    res = {"t": "search", "results": results}
                except Exception as e:
                    res = {"t": "error", "msg": f"Ricerca non riuscita: {e}"}
            if res and "_vsearch" in res:
                try:
                    results = await asyncio.to_thread(party.video_search, res["_vsearch"])
                    res = {"t": "vsearch", "results": results}
                except Exception:
                    res = {"t": "error", "msg": "Ricerca non riuscita: serve internet"}
            if res and "_bg" in res:
                # lavoro lento (internet, cartelle): fuori dal giro principale
                try:
                    res = await asyncio.to_thread(res["_bg"])
                except ValueError as ex:
                    res = {"t": "error", "msg": str(ex)}
                except Exception:
                    log.exception("comando lento")
                    res = {"t": "error", "msg": "Non riuscito"}
            if res and res.get("t") == "lavagna" and res.get("ok"):
                lk = secrets.token_urlsafe(16)
                party.lavagna_keys.add(lk)
                res["lk"] = lk
            if res and res.get("t") == "regia" and res.get("ok") and regia_keys is not None:
                rk = secrets.token_urlsafe(16)
                regia_keys.add(rk)
                res["rk"] = rk
            if res:
                if "ref" in m:
                    res["ref"] = m["ref"]
                send(res)
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        party.disconnect(conn)
        wtask.cancel()


def create_guest_app(service: "PartyService") -> FastAPI:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    # pagina e script compressi: con 30 telefoni dal 4G il primo caricamento passa tutto
    # dall'upload di casa (95 kB → ~27 kB a telefono)
    app.add_middleware(GZipMiddleware, minimum_size=1024)
    party = service.party

    @app.middleware("http")
    async def headers(request: Request, call_next):
        ip = request.client.host if request.client else ""
        if ip and ip not in ("127.0.0.1", "::1") and ip != service.lan_ip():
            service.lan_seen = time.time()          # un telefono e' arrivato davvero dalla rete locale
        resp = await call_next(request)
        for k, v in SEC_HEADERS.items():
            resp.headers.setdefault(k, v)
        return resp

    @app.get("/")
    def index():
        html = (WEB / "index.html").read_text(encoding="utf-8")
        for name in ("app.css", "app.js"):
            html = html.replace(f"/s/{name}", f"/s/{name}?v={_ver(name)}")
        return HTMLResponse(html)

    @app.get(PING)
    def ping():
        return Response(PONG, media_type="text/plain")          # per controllare che l'indirizzo pubblico risponda

    @app.get("/s/{name}")
    def static(name: str):
        p = WEB / name
        if name not in ("app.js", "app.css", "icon.png", "manifest.json") or not p.exists():
            return Response(status_code=404)
        # nome con ?v=…: si può tenere in cache (anche nei server Cloudflare), così riaprire la
        # pagina o rientrare dopo il blocco schermo non riscarica nulla da casa
        return FileResponse(p, headers={"Cache-Control": "public, max-age=604800, immutable"})

    @app.websocket("/ws")
    async def ws(websocket: WebSocket):
        await ws_session(websocket, party, "guest", service.regia_keys)

    def _who(request: Request) -> Conn | None:
        if not secrets.compare_digest(request.headers.get("x-room", ""), party.token):
            return None
        rk = request.headers.get("x-regia")
        if rk and rk in service.regia_keys:
            return Conn(send=lambda m: None, role="regia")
        sid = request.headers.get("x-session", "")
        p = next((p for p in party.players.values() if sid and secrets.compare_digest(p.key, sid)), None)
        return Conn(send=lambda m: None, pid=p.id) if p else None

    @app.post("/api/image")
    async def upload(request: Request):
        c = _who(request)
        if not c:
            return JSONResponse({"error": "non autorizzato"}, status_code=403)
        answer = (request.headers.get("x-answer") or "").strip()
        try:
            from urllib.parse import unquote
            answer = unquote(answer)[:80]
        except Exception:
            pass
        if len(answer) < 1:
            return JSONResponse({"error": "Scrivi la risposta giusta"}, status_code=400)
        buf = io.BytesIO()
        async for chunk in request.stream():
            buf.write(chunk)
            if buf.tell() > MAX_BYTES:
                return JSONResponse({"error": "Immagine troppo grande (massimo 30 MB)"}, status_code=413)
        try:
            img_id = await asyncio.to_thread(process_upload, buf.getvalue(), party.img_dir)
            await asyncio.to_thread(party.add_image, c, img_id, answer)
        except PermissionError:
            return JSONResponse({"error": "Aspetta che la regia ti faccia entrare"}, status_code=403)
        except ValueError as e:
            return JSONResponse({"error": str(e)}, status_code=400)
        return {"ok": True, "msg": "Immagine inviata alla regia"}

    @app.post("/api/media")
    async def upload_media(request: Request):
        """La regia carica dal telefono uno sfondo, un video o un suono nell'archivio della festa."""
        c = _who(request)
        if not c or c.role != "regia":
            return JSONResponse({"error": "Solo la regia può caricare file"}, status_code=403)
        from urllib.parse import unquote
        from .media import MAX_BYTES as MB, kind_of
        name = unquote(request.headers.get("x-name") or "")[:120] or "file"
        kind = kind_of(name)
        if not kind:
            return JSONResponse({"error": "Tipo di file non supportato"}, status_code=400)
        tmp = party.media.dir / f".upload-{secrets.token_hex(4)}"
        size = 0
        try:
            with open(tmp, "wb") as f:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > MB[kind]:
                        return JSONResponse({"error": f"File troppo grande (massimo {MB[kind] // 1024 ** 2} MB)"}, status_code=413)
                    f.write(chunk)
            item = await asyncio.to_thread(party.media.add_file, tmp, name, True)
        except ValueError as e:
            return JSONResponse({"error": str(e)}, status_code=400)
        finally:
            tmp.unlink(missing_ok=True)
        party.dirty = True
        return {"ok": True, "item": item, "msg": "Caricato"}

    @app.post("/api/photo")
    async def upload_photo(request: Request):
        """Un ospite manda una foto per il collage dello schermo: entra solo se la regia la approva."""
        c = _who(request)
        if not c:
            return JSONResponse({"error": "Aspetta che la regia ti faccia entrare"}, status_code=403)
        me = party.players.get(c.pid) if c.pid else None
        if c.role != "regia" and not (me and me.status == "approved"):
            return JSONResponse({"error": "Aspetta che la regia ti faccia entrare"}, status_code=403)
        if me and sum(1 for x in party.media.pending() if x.get("by") == me.nick) >= 20:
            return JSONResponse({"error": "Hai già 20 foto in attesa: aspetta che la regia le guardi"}, status_code=429)
        from urllib.parse import unquote
        from .media import MAX_BYTES as MB, kind_of
        name = unquote(request.headers.get("x-name") or "")[:120] or "foto.jpg"
        if kind_of(name) != "sfondo":
            return JSONResponse({"error": "Manda una foto (jpg, png, heic…)"}, status_code=400)
        tmp = party.media.dir / f".upload-{secrets.token_hex(4)}"
        size = 0
        try:
            with open(tmp, "wb") as f:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > MB["sfondo"]:
                        return JSONResponse({"error": "Foto troppo grande"}, status_code=413)
                    f.write(chunk)
            extra = {"origin": "ospite", "by": me.nick if me else "Regia", "pending": None if c.role == "regia" else True}
            await asyncio.to_thread(party.media.add_file, tmp, name, True, extra)
        except ValueError as e:
            return JSONResponse({"error": str(e)}, status_code=400)
        finally:
            tmp.unlink(missing_ok=True)
        party.dirty = True
        return {"ok": True, "msg": "Foto inviata alla regia" if c.role != "regia" else "Foto aggiunta"}

    @app.post("/api/sound")
    async def upload_sound(request: Request):
        """Un ospite registra un suono dal telefono (max 5 secondi): entra subito tra i suoni della festa."""
        c = _who(request)
        me = party.players.get(c.pid) if c and c.pid else None
        if not c or (c.role != "regia" and not (me and me.status == "approved")):
            return JSONResponse({"error": "Aspetta che la regia ti faccia entrare"}, status_code=403)
        if c.role != "regia" and not party.settings.get("guest_sounds"):
            return JSONResponse({"error": "I suoni sono spenti dalla regia"}, status_code=403)
        from urllib.parse import unquote
        label = unquote(request.headers.get("x-name") or "")[:30].strip() or "Il mio suono"
        nick = me.nick if me else "Regia"
        tmp = party.media.dir / f".snd-{secrets.token_hex(4)}"
        size = 0
        try:
            with open(tmp, "wb") as f:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > 3 * 1024 ** 2:
                        return JSONResponse({"error": "Registrazione troppo lunga"}, status_code=413)
                    f.write(chunk)
            # al massimo 3 suoni a testa: il piu' vecchio lascia il posto
            mine = [x for x in party.media.items_of("suono") if x.get("by") == nick and x.get("origin") == "registrato"]
            for x in mine[:-2]:
                party.media.remove(x["id"])
            await asyncio.to_thread(party.media.add_file, tmp, f"{label}.m4a", True,
                                    {"origin": "registrato", "by": nick, "max_secs": 5})
        except ValueError as e:
            return JSONResponse({"error": str(e)}, status_code=400)
        finally:
            tmp.unlink(missing_ok=True)
        party.dirty = True
        return {"ok": True, "msg": "Suono aggiunto!"}

    @app.get("/m/{mid}/thumb")
    def media_thumb(mid: str, rk: str = ""):
        if rk not in service.regia_keys:
            return Response(status_code=403)
        p = party.media.thumb(mid)
        return FileResponse(p, headers={"Cache-Control": "private, max-age=3600"}) if p and p.exists() else Response(status_code=404)

    @app.get("/cl/{eid}/thumb")
    def collage_thumb(eid: str, rk: str = ""):
        if rk not in service.regia_keys or not all(ch in "0123456789abcdef" for ch in eid):
            return Response(status_code=403)
        p = party.collage.thumb(eid)
        return FileResponse(p, headers={"Cache-Control": "private, max-age=86400"}) if p else Response(status_code=404)

    @app.get("/img/{img_id}")
    def image(img_id: str, request: Request, rk: str = ""):
        if rk not in service.regia_keys or not all(ch in "0123456789abcdef" for ch in img_id):
            return Response(status_code=403)
        p = party.img_dir / f"{img_id}.jpg"
        return FileResponse(p) if p.exists() else Response(status_code=404)

    return app


def lan_ip() -> str:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))        # nessun pacchetto viene inviato
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def lan_ips() -> list[str]:
    """indirizzi del PC sulle reti di casa (cavo e Wi-Fi): il primo e' quello che usa il sistema"""
    import ipaddress
    out = []
    first = lan_ip()
    if first != "127.0.0.1":
        out.append(first)
    try:
        import psutil
        st = psutil.net_if_stats()
        for name, addrs in psutil.net_if_addrs().items():
            if name in st and not st[name].isup or name.startswith(("lo", "docker", "br-", "veth", "utun", "tun", "tailscale", "bridge")):
                continue
            for a in addrs:
                if a.family == socket.AF_INET and ipaddress.ip_address(a.address).is_private and not a.address.startswith(("127.", "169.254.")) \
                        and a.address not in out:
                    out.append(a.address)
    except Exception:  # noqa: BLE001
        pass
    return out or ["127.0.0.1"]


def wifi_qr(ssid: str, password: str) -> str:
    """testo del QR che fa entrare il telefono nel Wi-Fi"""
    e = lambda s: "".join("\\" + c if c in '\\;,":' else c for c in s)  # noqa: E731
    return f"WIFI:T:{'WPA' if password else 'nopass'};S:{e(ssid)};" + (f"P:{e(password)};" if password else "") + ";"


class PartyService:
    def __init__(self, engine, base_port: int = 47900):
        self.bank = QuizBank(config.data_dir())
        self.party = Party(config.data_dir(), engine, self.bank)
        self.regia_keys: set[str] = set()
        self.tunnel = Tunnel()
        self.links = {"cloudflare": self.tunnel, "tailscale": Funnel(),
                      "smistatore": Relay(lambda: config.load_settings().get("party_relay") or {})}
        self._last_url = None
        self.wifi: dict = {}                  # rete degli ospiti per l'offline: {"ssid", "pass"}
        self.lan_choice = ""                  # indirizzo scelto a mano se il PC e' su piu' reti
        self.lan_seen = 0.0
        self._ips: tuple[float, list[str]] = (0.0, [])
        self.base_port = base_port
        self.port: int | None = None
        self._server = None
        eng = engine

        def searcher(q):
            if not getattr(getattr(eng, "hw", None), "can_prepare", True):
                # edizione per cantare: gli ospiti scelgono tra i brani gia' pronti
                ql = q.lower()
                out = []
                for s in eng.library.list():
                    if s.get("id", "").startswith("yt-") and ql in f"{s.get('title', '')} {s.get('artist', '')}".lower():
                        out.append({"id": s["id"][3:], "title": s.get("title"), "channel": s.get("artist"),
                                    "duration": s.get("duration"), "in_library": True})
                return out[:20]
            res = eng.sources.youtube_search(q, limit=12)
            for r in res:
                r["in_library"] = eng.library.exists("yt-" + r["id"])
            return res

        def approved(r):
            eng.submit({"source": "youtube", "id": r["vid"], "title": r.get("title") or None, "artist": r.get("artist") or None})

        self.party.searcher = searcher
        self.party.on_song_approved = approved

        def video_searcher(q):
            return eng.sources.youtube_search(q, limit=12)
        self.party.video_searcher = video_searcher

    def start(self):
        import uvicorn
        # yt-dlp si carica in anticipo: la prima ricerca su YouTube dal telefono e' molto piu' veloce
        threading.Thread(target=lambda: __import__("yt_dlp"), daemon=True, name="ksb-ytdlp-warm").start()
        for port in range(self.base_port, self.base_port + 20):
            s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            try:
                s.bind(("0.0.0.0", port))
            except OSError:
                continue
            finally:
                s.close()
            self.port = port
            break
        if not self.port:
            log.error("Nessuna porta libera per il server ospiti")
            return
        cfg = uvicorn.Config(create_guest_app(self), host="0.0.0.0", port=self.port, log_level="warning",
                             ws_max_size=65536, proxy_headers=True)
        self._server = uvicorn.Server(cfg)
        threading.Thread(target=self._server.run, daemon=True, name="ksb-guest").start()

    def new_room(self):
        self.regia_keys.clear()
        self.party.new_room()

    def set_internet(self, on: bool, via: str = "cloudflare"):
        self.tunnel.stop()
        self._last_url = None
        self.tunnel = self.links.get(via) or self.links["cloudflare"]
        if on and self.port:
            self.tunnel.start(self.port)
            threading.Thread(target=self._announce, args=(self.tunnel,), daemon=True, name="ksb-link-qr").start()

    def _announce(self, link):
        """indirizzo cambiato a festa in corso: il QR nuovo compare da solo sullo schermo per 3 minuti"""
        while self.tunnel is link and link.status != "spento":
            self._check_url(link)
            time.sleep(2)

    def _check_url(self, link):
        if not link.url or link.url == self._last_url:
            return
        changed, self._last_url = self._last_url is not None, link.url
        if changed:
            self._show_qr()

    def _show_qr(self, big: bool = False):
        """il QR nuovo sullo schermo per 3 minuti (o finche' la regia lo toglie, se era gia' acceso)"""
        jc = self.party.joincard
        self.party.joincard = {**jc, "on": True, "until": max(jc["until"], time.time() + 180) if jc["until"] or not jc["on"] else 0.0,
                               "show": ["qr"] + [x for x in jc["show"] if x != "qr"], **({"size": "grande"} if big else {})}
        self.party.dirty = True

    def go_offline(self):
        """festa in corso e niente internet: compaiono i due QR (Wi-Fi e gioco)"""
        self.set_internet(False)
        self.lan_seen = 0.0
        if self.party.players:
            self._show_qr(big=True)

    def ips(self) -> list[str]:
        if time.time() - self._ips[0] > 5:
            self._ips = (time.time(), lan_ips())
        return self._ips[1]

    def lan_ip(self) -> str:
        ips = self.ips()
        return self.lan_choice if self.lan_choice in ips else ips[0]

    def info(self) -> dict:
        lan = f"http://{self.lan_ip()}:{self.port}/#k={self.party.token}" if self.port else None
        t = self.tunnel.info()
        net = f"{t['url']}/#k={self.party.token}" if t.get("url") else None
        return {"port": self.port, "lan_url": lan, "net_url": net, "tunnel": t, "lan_ips": self.ips(), "lan_ip": self.lan_ip(),
                "lan_seen": round(time.time() - self.lan_seen) if self.lan_seen else None,
                "wifi": {"ssid": self.wifi.get("ssid") or "", "pass": self.wifi.get("pass") or ""}, "pin": self.party.pin,
                "players": sum(1 for p in self.party.players.values() if p.status == "approved")}

    def shutdown(self):
        self.tunnel.stop()
        self.party.stop()
        if self._server:
            self._server.should_exit = True

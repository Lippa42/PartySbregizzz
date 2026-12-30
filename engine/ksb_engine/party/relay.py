"""Collegamento allo smistatore su Cloudflare (smistatore.js): indirizzo fisso, senza dominio e senza tunnel.

Il PC apre UN collegamento in uscita e da li' passa tutto: i canali in tempo reale dei telefoni, le pagine, le foto.
I telefoni restano collegati allo smistatore anche quando la linea del PC cade; qui dentro ogni telefono continua ad
avere il suo canale verso il server locale, quindi al ritorno si riprende senza rientrare. Mentre la linea manca (o e'
lenta) degli stati si tiene solo l'ultimo: niente code che arrivano in ritardo."""
from __future__ import annotations

import asyncio
import collections
import http.client
import json
import logging
import secrets
import struct
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from .tunnel import _ctx, line_up

log = logging.getLogger("ksb.relay")
NEED = 1                      # versione minima dello smistatore
WINDOW = 384 * 1024           # byte in viaggio senza conferma: oltre, si aspetta (e gli stati vecchi si buttano)
CHUNK = 64 * 1024
SKIP = {"connection", "transfer-encoding", "content-length", "server", "date", "keep-alive"}


class Phone:
    def __init__(self):
        self.inbox: asyncio.Queue = asyncio.Queue()
        self.wait: collections.deque = collections.deque()        # messaggi per il telefono non ancora partiti
        self.task: asyncio.Task | None = None

    def add(self, text: str):
        if text.startswith('{"t": "state"'):
            for i, x in enumerate(self.wait):
                if x.startswith('{"t": "state"'):
                    del self.wait[i]
                    break
        elif text.startswith('{"t": "ping"') and self.wait:
            return
        self.wait.append(text)
        if len(self.wait) > 200:
            self.wait.popleft()


class Relay:
    via = "smistatore"

    def __init__(self, conf=lambda: {}):
        self.conf = conf              # -> {"url": "https://party.xxx.workers.dev", "key": "…"}
        self.status = "spento"        # spento | configura | avvio | attivo | errore
        self.error: str | None = None
        self.health = ""              # ok | linea (il PC non ha internet) | giu
        self.url: str | None = None
        self.port: int | None = None
        self.restarts = 0
        self.old = False
        self._run: Run | None = None

    # ---------------------------------------------------------------- comandi
    def start(self, port: int):
        self.stop()
        c = self.conf() or {}
        self.port = port
        if not (c.get("url") and c.get("key")):
            self.status = "configura"
            return
        self.status, self.health, self.error, self.restarts, self.url = "avvio", "", None, 0, c["url"].rstrip("/")
        run = self._run = Run(self, self.url, c["key"], port)
        threading.Thread(target=lambda: asyncio.run(run.main()), daemon=True, name="ksb-relay").start()

    def stop(self):
        run, self._run = self._run, None
        self.status, self.health, self.url, self.error = "spento", "", None, None
        if run:
            run.stop()

    def info(self) -> dict:
        return {"status": self.status, "url": self.url, "error": self.error, "restarts": self.restarts, "url_changed_at": 0,
                "via": self.via, "health": self.health, "action": None, "old": self.old}


class Run:
    """un collegamento, dall'accensione allo spegnimento: riaccendendo se ne fa uno nuovo, senza niente in comune"""
    HB = 4.0
    DEAD = 12.0

    def __init__(self, owner: Relay, url: str, key: str, port: int):
        self.owner, self.url, self.key, self.port = owner, url, key, port
        self.off = False
        self.loop: asyncio.AbstractEventLoop | None = None
        self.ws, self.inst, self.sess, self.close_code = None, "", secrets.token_hex(8), None
        self.pool = ThreadPoolExecutor(12, thread_name_prefix="ksb-relay")
        self._reset()

    def tell(self, **kw):
        """stato a schermo: conta solo il collegamento attuale"""
        if self.owner._run is self:
            for k, v in kw.items():
                setattr(self.owner, k, v)

    def stop(self):
        self.off = True
        try:
            if self.loop:
                self.loop.call_soon_threadsafe(self._bye)
        except RuntimeError:
            pass

    def _bye(self):
        self._ended.set()
        if self.ws is not None:
            self._closing = asyncio.ensure_future(self.ws.close())

    def _reset(self):
        """si riparte da zero: i telefoni rientrano da soli"""
        for p in getattr(self, "phones", {}).values():
            if p.task:
                p.task.cancel()
        for r in getattr(self, "reqs", {}).values():
            r.cancel()
        self.phones: dict[int, Phone] = {}
        self.reqs: dict[int, Upload] = {}
        self.dead: set[int] = set()
        self.ops: list = []
        self.out: collections.deque = collections.deque()
        self.out_size = self.out_n = self.in_n = self.ack_sent = 0

    async def main(self):
        from websockets import connect
        self._ended = asyncio.Event()
        self._work = asyncio.Event()
        self.loop = asyncio.get_running_loop()
        pump = asyncio.create_task(self._pump())
        self.delay, first = 0.3, True
        target = self.url.replace("https://", "wss://").replace("http://", "ws://") + "/_mac"
        while not self.off:
            try:
                ssl = {"ssl": _ctx()} if target.startswith("wss") else {}
                async with connect(target, open_timeout=10, close_timeout=1, ping_interval=None, max_size=8 * 1024 ** 2, **ssl) as ws:
                    if self.off:
                        break
                    if not first:
                        self.tell(restarts=self.owner.restarts + 1)
                    first = False
                    await self._session(ws)
            except asyncio.CancelledError:
                break
            except Exception as e:  # noqa: BLE001
                log.info("smistatore: %s", e)
            finally:
                self.ws = None
            if self.off:
                break
            code, self.close_code = self.close_code, None
            if code == 4401:
                self.tell(status="errore", error="Lo smistatore non riconosce questo computer: rifai la configurazione", health="giu")
                self.delay = 15
            else:
                if self.owner.health == "ok":
                    self.tell(health="linea")
                why = asyncio.create_task(self._why())  # noqa: F841
            try:
                await asyncio.wait_for(self._ended.wait(), self.delay)
                break
            except asyncio.TimeoutError:
                self.delay = min(self.delay * 2, 5)
        pump.cancel()
        self._reset()
        self.pool.shutdown(wait=False)

    async def _why(self):
        """manca internet al PC o e' lo smistatore che non risponde? (solo per dirlo a schermo)"""
        up = await asyncio.to_thread(line_up)
        if self.ws is None and self.owner.status in ("avvio", "attivo"):
            self.tell(health="giu" if up else "linea")

    async def _session(self, ws):
        low = self.out[0][0] if self.out else self.out_n + 1
        await ws.send(json.dumps({"key": self.key, "sess": self.sess, "inst": self.inst, "last": self.in_n, "low": low}))
        try:
            h = json.loads(await asyncio.wait_for(ws.recv(), 10))
        except Exception:
            self.close_code = getattr(ws, "close_code", None)
            raise
        if h["resume"]:
            self._acked(h["last"])
            for _, data in self.out:
                await ws.send(data)
        else:
            self._reset()
        self.inst = h["inst"]
        self.ws = ws
        self.delay = 0.3
        self.tell(status="attivo", health="ok", error=None, old=int(h.get("ver") or 0) < NEED)
        self._work.set()
        hb = asyncio.create_task(self._heartbeat(ws))
        self.last = time.monotonic()
        try:
            while True:
                data = await asyncio.wait_for(ws.recv(), self.DEAD)     # lo smistatore conferma ogni battito
                self.last = time.monotonic()
                self._frame(data)
        finally:
            hb.cancel()
            self.close_code = getattr(ws, "close_code", None)
            # linea morta: chiudere bene non si puo', non si aspetta
            tr = getattr(ws, "transport", None)
            if tr:
                tr.abort()

    async def _heartbeat(self, ws):
        while True:
            self.ack_sent = self.in_n
            await ws.send(json.dumps({"a": self.in_n, "hb": 1}))
            await asyncio.sleep(self.HB)

    # ---------------------------------------------------------------- pacchetti
    def _acked(self, a: int):
        while self.out and self.out[0][0] <= a:
            self.out_size -= len(self.out.popleft()[1])
        if self.out_size < WINDOW:
            self._work.set()

    async def _emit(self, make):
        self.out_n += 1
        self.ack_sent = self.in_n
        data = make(self.out_n, self.in_n)
        self.out.append((self.out_n, data))
        self.out_size += len(data)
        if self.ws is not None:
            try:
                await self.ws.send(data)
            except Exception:  # noqa: BLE001 - si rimanda da solo al prossimo collegamento
                pass

    async def _pump(self):
        """un solo spedizioniere: raccoglie quello che c'e' e parte in un pacchetto solo (30 telefoni = 1 messaggio)"""
        while True:
            await self._work.wait()
            self._work.clear()
            await asyncio.sleep(0.02)
            while self.ws is not None and self.out_size < WINDOW:
                ops, self.ops = self.ops, []
                chunks = [o for o in ops if o[0] == "b"]
                ops = [o for o in ops if o[0] != "b"]
                size = 0
                for pid, p in list(self.phones.items()):
                    while p.wait and size < WINDOW:
                        t = p.wait.popleft()
                        size += len(t)
                        ops.append(["d", pid, t])
                for pid in list(self.dead):
                    if pid not in self.phones or not self.phones[pid].wait:
                        self.dead.discard(pid)
                        self.phones.pop(pid, None)
                        ops.append(["c", pid])
                if not ops and not chunks:
                    if self.ack_sent != self.in_n:
                        self.ack_sent = self.in_n
                        try:
                            await self.ws.send(json.dumps({"a": self.in_n}))
                        except Exception:  # noqa: BLE001
                            pass
                    break
                if ops:
                    await self._emit(lambda n, a, ops=ops: json.dumps({"n": n, "a": a, "m": ops}, ensure_ascii=False))
                for _, rid, body, end in chunks:
                    await self._emit(lambda n, a, rid=rid, body=body, end=end: struct.pack(">IIIB", n, a, rid, end) + body)

    def _put(self, op: list):
        self.ops.append(op)
        self._work.set()

    def _frame(self, data):
        if isinstance(data, str):
            f = json.loads(data)
            self._acked(f.get("a", 0))
            if not f.get("n") or f["n"] != self.in_n + 1:
                return
            self.in_n = f["n"]
            for m in f["m"]:
                self._op(m)
        else:
            n, a, rid, end = struct.unpack(">IIIB", data[:13])
            self._acked(a)
            if n != self.in_n + 1:
                return
            self.in_n = n
            r = self.reqs.get(rid)
            if r:
                r.feed(data[13:], bool(end))
        self._work.set()

    def _op(self, m: list):
        op, rid = m[0], m[1]
        if op == "o":
            p = self.phones[rid] = Phone()
            p.task = asyncio.create_task(self._phone(rid, p))
        elif op == "d" and rid in self.phones:
            self.phones[rid].inbox.put_nowait(m[2])
        elif op == "c" and rid in self.phones:
            self.phones.pop(rid).task.cancel()
        elif op == "r":
            r = self.reqs[rid] = Upload(self, rid, m[2], m[3], m[4])
            if not m[5]:
                r.feed(b"", True)
        elif op == "x" and rid in self.reqs:
            self.reqs.pop(rid).cancel()

    # ---------------------------------------------------------------- verso il server locale
    async def _phone(self, pid: int, p: Phone):
        from websockets import connect
        try:
            async with connect(f"ws://127.0.0.1:{self.port}/ws", max_size=16 * 1024 ** 2, compression=None, ping_interval=None) as ws:
                async def up():
                    while True:
                        await ws.send(await p.inbox.get())
                t = asyncio.create_task(up())
                try:
                    async for msg in ws:
                        p.add(msg)
                        self._work.set()
                finally:
                    t.cancel()
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001
            log.info("telefono %s: %s", pid, e)
        if self.phones.get(pid) is p:
            self.dead.add(pid)
            self._work.set()


class Upload:
    """una richiesta http di un telefono: il corpo (foto, video) va su un file temporaneo, poi si passa al server locale"""

    def __init__(self, relay: Run, rid: int, method: str, path: str, headers: dict):
        self.r, self.rid, self.method, self.path, self.headers = relay, rid, method, path, headers
        self.body = tempfile.SpooledTemporaryFile(max_size=2 * 1024 ** 2)
        self.size, self.off = 0, False

    def feed(self, data: bytes, end: bool):
        self.size += len(data)
        self.body.write(data)
        if end:
            self.r.pool.submit(self._go, asyncio.get_running_loop())

    def cancel(self):
        self.off = True

    def _send(self, loop, op):
        while not self.off and len(self.r.ops) > 40:         # linea lenta: si aspetta che il resto parta
            time.sleep(0.02)
        if not self.off:
            loop.call_soon_threadsafe(self.r._put, op)

    def _go(self, loop):
        c = http.client.HTTPConnection("127.0.0.1", self.r.port, timeout=120)
        try:
            self.body.seek(0)
            h = {**self.headers, "Host": "party", "Accept-Encoding": "identity"}
            if self.size:
                h["Content-Length"] = str(self.size)
            c.request(self.method, self.path, body=self.body if self.size else None, headers=h)
            res = c.getresponse()
            self._send(loop, ["s", self.rid, res.status, {k.lower(): v for k, v in res.getheaders() if k.lower() not in SKIP}])
            while not self.off:
                b = res.read(CHUNK)
                self._send(loop, ["b", self.rid, b, 0 if b else 1])
                if not b:
                    break
        except RuntimeError:
            pass                                             # collegamento spento nel frattempo
        except Exception as e:  # noqa: BLE001
            log.info("richiesta %s: %s", self.path.split("?")[0], e)
            try:
                self._send(loop, ["s", self.rid, 502, {"content-type": "application/json"}])
                self._send(loop, ["b", self.rid, b'{"error": "Riprova tra un attimo"}', 1])
            except RuntimeError:
                pass
        finally:
            c.close()
            self.body.close()
            try:
                loop.call_soon_threadsafe(self.r.reqs.pop, self.rid, None)
            except RuntimeError:
                pass

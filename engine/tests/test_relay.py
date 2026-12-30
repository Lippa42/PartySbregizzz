"""Smistatore: motore vero dei Worker (workerd, tramite miniflare) + server dei telefoni vero, con la linea del PC
che cade. Serve una cartella con miniflare installato e run.mjs (KSB_MINIFLARE): altrimenti si salta."""
from __future__ import annotations

import asyncio
import json
import os
import socket
import subprocess
import threading
import time

import pytest
import requests

from ksb_engine.party import relay as rm
from ksb_engine.party import relay_setup as rs

MF = os.environ.get("KSB_MINIFLARE")
need = pytest.mark.skipif(not MF, reason="miniflare non installato")


def free():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


class Line:
    """la "linea" del PC: un passaparola tcp che si puo' tagliare, o rendere muto come un hotspot che perde campo"""

    def __init__(self, dst):
        self.dst, self.port, self.mode, self.pairs = dst, free(), "ok", []
        self.bytes = 0
        s = self.s = socket.socket()
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind(("127.0.0.1", self.port))
        s.listen(20)
        threading.Thread(target=self.loop, daemon=True).start()

    def loop(self):
        while True:
            a, _ = self.s.accept()
            if self.mode != "ok":
                a.close()
                continue
            b = socket.create_connection(("127.0.0.1", self.dst))
            self.pairs.append((a, b))
            for x, y in ((a, b), (b, a)):
                threading.Thread(target=self.pipe, args=(x, y), daemon=True).start()

    def pipe(self, x, y):
        try:
            while d := x.recv(65536):
                if self.mode == "muta":
                    continue
                self.bytes += len(d)
                y.sendall(d)
        except OSError:
            pass
        for z in (x, y):
            z.close()

    def cut(self):
        self.mode = "tagliata"
        for a, b in self.pairs:
            for z in (a, b):
                try:
                    z.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
        self.pairs.clear()


class Tel:
    """un telefono: resta collegato e segna quello che riceve"""

    def __init__(self, base, token, nick):
        from websockets.sync.client import connect
        self.ws = connect(base.replace("http", "ws") + "/ws", proxy=None)
        self.got, self.closed, self.state = [], False, None
        threading.Thread(target=self.read, daemon=True).start()
        self.send(t="hello", k=token)
        self.send(t="join", nick=nick)

    def read(self):
        try:
            for m in self.ws:
                m = json.loads(m)
                if m["t"] == "state":
                    self.state = m
                else:
                    self.got.append(m)
        except Exception:
            pass
        self.closed = True

    def send(self, **m):
        self.ws.send(json.dumps(m))

    def has(self, t):
        return any(m["t"] == t for m in self.got)


def until(fn, secs=20):
    end = time.time() + secs
    while time.time() < end:
        if fn():
            return
        time.sleep(0.05)
    raise AssertionError("tempo scaduto")


@pytest.fixture
def world(tmp_path, monkeypatch):
    monkeypatch.setenv("KSB_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(rm, "line_up", lambda: False)
    from types import SimpleNamespace

    from ksb_engine import config
    from ksb_engine.party.guest import PartyService
    monkeypatch.setattr(config, "data_dir", lambda: tmp_path)
    port = free()
    js = os.path.join(os.path.dirname(rm.__file__), "smistatore.js")
    node = subprocess.Popen(["node", os.path.join(MF, "run.mjs"), js, str(port)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, cwd=MF)
    for ln in node.stdout:
        if "PRONTO" in ln:
            break
    threading.Thread(target=lambda: [print("mf:", x, end="") for x in node.stdout], daemon=True).start()
    svc = PartyService(SimpleNamespace(hw=None, library=SimpleNamespace(list=lambda: []), settings={}), free())
    svc.start()
    line = Line(port)
    svc.links["smistatore"] = link = rm.Relay(lambda: {"url": f"http://127.0.0.1:{line.port}", "key": "segreta"})
    svc.set_internet(True, "smistatore")
    until(lambda: link.health == "ok")
    yield SimpleNamespace(svc=svc, link=link, line=line, base=f"http://127.0.0.1:{port}", party=svc.party)
    svc.shutdown()
    node.terminate()


@need
def test_page_files_upload_and_phones(world):
    w = world
    r = requests.get(w.base + "/")
    assert r.status_code == 200 and "/s/app.js?v=" in r.text and r.headers["x-frame-options"] == "DENY"
    js = r.text.split('src="')[-1].split('"')[0]
    a = requests.get(w.base + js)
    assert len(a.content) > 100000
    before = w.line.bytes
    assert requests.get(w.base + js).content == a.content and w.line.bytes - before < 5000      # non ripassa dalla linea
    assert requests.get(w.base + "/img/zz").status_code == 403
    t = Tel(w.base, w.party.token, "Anna")
    until(lambda: t.has("joined") and t.state)
    p = next(iter(w.party.players.values()))
    p.status = "approved"
    from io import BytesIO

    from PIL import Image
    b = BytesIO()
    Image.effect_noise((1800, 1400), 90).convert("RGB").save(b, "JPEG", quality=95)
    assert b.tell() > 1500000
    sid = next(m["sid"] for m in t.got if m["t"] == "joined")
    up = requests.post(w.base + "/api/photo", data=b.getvalue(), headers={"x-room": w.party.token, "x-session": sid, "x-name": "a.jpg"})
    assert up.json().get("ok"), up.text
    assert len(w.party.media.pending()) == 1
    t2 = Tel(w.base, "chiave-sbagliata", "Eva")
    until(lambda: t2.has("badroom") and t2.closed)


@need
@pytest.mark.parametrize("how", ["tagliata", "muta"])
def test_line_drops_phones_stay_and_resume(world, how):
    w = world
    tels = [Tel(w.base, w.party.token, f"Tel{i}") for i in range(8)]
    until(lambda: all(t.has("joined") for t in tels))
    if how == "muta":
        w.line.mode = "muta"                                       # nessuno avvisa: se ne accorgono da soli
        time.sleep(0.5)
    else:
        w.line.cut()
    until(lambda: all(any(m["t"] == "linea" and not m["up"] for m in t.got) for t in tels), 20)
    for pl in w.party.players.values():
        pl.status = "approved"
    w.party.settings["room_name"] = "Dopo la caduta"
    w.party.dirty = True
    time.sleep(2)
    tels[0].send(t="hello", k=w.party.token, ref=77)                # toccato a linea caduta: arriva al ritorno
    if how == "muta":
        w.line.cut()
    t0 = time.time()
    w.line.mode = "ok"
    until(lambda: all(any(m["t"] == "linea" and m["up"] for m in t.got) for t in tels), 15)
    assert time.time() - t0 < 8
    until(lambda: all(t.state and t.state["room"] == "Dopo la caduta" for t in tels), 5)
    until(lambda: any(m.get("ref") == 77 for m in tels[0].got), 5)
    assert not any(t.closed for t in tels)                          # nessun telefono e' uscito
    assert len(w.party.players) == 8 and all(p.online for p in w.party.players.values())
    assert w.link.url == f"http://127.0.0.1:{w.line.port}"


@need
def test_wrong_key_and_wait_page(world):
    w = world
    w.svc.set_internet(False)
    time.sleep(0.5)
    r = rm.Relay(lambda: {"url": w.base, "key": "altra"})
    r.start(w.svc.port)
    until(lambda: r.status == "errore")
    assert "configurazione" in r.error
    r.stop()
    until(lambda: requests.get(w.base + "/", timeout=60).status_code == 503, 40)
    assert "Un attimo" in requests.get(w.base + "/").text


@need
def test_program_restart_phones_come_back(world):
    w = world
    t = Tel(w.base, w.party.token, "Anna")
    until(lambda: t.has("joined"))
    w.svc.set_internet(True, "smistatore")                          # nuova sessione: i vecchi canali non valgono
    until(lambda: t.closed and not any(p.online for p in w.party.players.values()))
    t2 = Tel(w.base, w.party.token, "Anna")
    until(lambda: t2.has("joined"))
    assert next(m for m in t2.got if m["t"] == "joined").get("back")


def test_slow_line_keeps_only_last_state():
    p = rm.Phone()
    for i in range(50):
        p.add(json.dumps({"t": "state", "n": i}))
        if i % 10 == 0:
            p.add(json.dumps({"t": "toast", "n": i}))
    st = [json.loads(x) for x in p.wait]
    assert [x["n"] for x in st if x["t"] == "state"] == [49] and sum(x["t"] == "toast" for x in st) == 5


def test_not_configured():
    r = rm.Relay(lambda: {})
    r.start(1)
    assert r.info()["status"] == "configura" and r.url is None


@pytest.mark.parametrize("fresh", [True, False])
def test_setup_on_cloudflare(monkeypatch, fresh):
    calls = []

    class R:
        status_code = 200

        def __init__(self, result=None, err=None):
            self.j = {"success": not err, "result": result, "errors": [err] if err else []}

        def json(self):
            return self.j

    def req(method, url, headers=None, **kw):
        p = url.replace(rs.API, "")
        calls.append((method, p, kw))
        assert headers["Authorization"] == "Bearer " + "t" * 40
        if p == "/accounts":
            return R([{"id": "acc"}])
        if p.endswith("/scripts"):
            return R([] if fresh else [{"id": "party", "migration_tag": "v1"}])
        if method == "GET" and p.endswith("/subdomain"):
            return R(err={"code": 10007, "message": "no"}) if fresh else R({"subdomain": "marco"})
        if method == "PUT" and p.endswith("/workers/subdomain"):
            return R(kw["json"])
        return R({})
    monkeypatch.setattr(rs.requests, "request", req)
    c = rs.deploy(" " + "t" * 40 + "\n")
    assert c["url"].startswith("https://party.festa-" if fresh else "https://party.marco.") and len(c["key"]) > 30
    meta = json.loads(next(k["files"]["metadata"][1] for m, p, k in calls if "files" in k))
    assert ("migrations" in meta) == fresh
    assert calls[-1][1].endswith("/scripts/party/subdomain")


@need
def test_quick_off_and_on(world):
    w = world
    for _ in range(6):
        w.svc.set_internet(False)
        w.svc.set_internet(True, "smistatore")
    until(lambda: w.link.health == "ok", 6)
    time.sleep(1.5)
    assert w.link.health == "ok" and w.link.status == "attivo"
    assert requests.get(w.base + "/").status_code == 200

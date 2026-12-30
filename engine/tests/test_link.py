"""Collegamento da internet: sorveglianza, riavvio, Tailscale Funnel (con un finto comando tailscale)."""
from __future__ import annotations

import json
import os
import stat
import sys
import time

import pytest

from ksb_engine.party import tunnel as tm

HOST = "macmini.prova.ts.net"

FAKE = r'''#!%s
import json, os, sys, time
D = os.environ["FAKE_TS"]
f = os.path.join(D, "conf.json")
a = sys.argv[1:]
open(os.path.join(D, "log"), "a").write(" ".join(a) + "\n")
state = open(os.path.join(D, "state")).read().strip()
conf = json.load(open(f)) if os.path.exists(f) else {}
H = "macmini.prova.ts.net"
if a[0] == "status":
    print(json.dumps({"BackendState": state, "AuthURL": "https://login.tailscale.com/a/xyz" if state == "NeedsLogin" else "", "Self": {"DNSName": H + "."}}))
elif a[0] == "up":
    open(os.path.join(D, "state"), "w").write("Running")
elif a[:3] == ["funnel", "status", "--json"]:
    print(json.dumps(conf or None))
elif a[0] == "funnel":
    port = next(x.split("=")[1] for x in a if x.startswith("--https="))
    k = f"{H}:{port}"
    if a[-1] == "off":
        for s in ("Web", "AllowFunnel"): conf.get(s, {}).pop(k, None)
        conf.get("TCP", {}).pop(port, None)
    else:
        if not os.path.exists(os.path.join(D, "ok")):
            print("\nFunnel is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/funnel?node=abc\n", flush=True)
            while not os.path.exists(os.path.join(D, "ok")): time.sleep(0.05)
            print("Success.")
        conf.setdefault("TCP", {})[port] = {"HTTPS": True}
        conf.setdefault("Web", {})[k] = {"Handlers": {"/": {"Proxy": a[-1]}}}
        conf.setdefault("AllowFunnel", {})[k] = True
    json.dump(conf, open(f, "w"))
'''


@pytest.fixture
def ts(tmp_path, monkeypatch):
    if sys.platform == "win32":
        pytest.skip("comando finto solo su Linux/Mac")
    exe = tmp_path / "tailscale"
    exe.write_text(FAKE % sys.executable)
    exe.chmod(exe.stat().st_mode | stat.S_IEXEC)
    (tmp_path / "state").write_text("Running")
    monkeypatch.setenv("FAKE_TS", str(tmp_path))
    monkeypatch.setattr(tm, "find_tailscale", lambda: str(exe))
    monkeypatch.setattr(tm, "probe", lambda u: True)
    monkeypatch.setattr(tm.Funnel, "RETRY", 0.1)
    return tmp_path


def until(fn, secs=8):
    end = time.time() + secs
    while time.time() < end:
        if fn():
            return
        time.sleep(0.03)
    raise AssertionError("tempo scaduto")


def test_funnel_guides_then_publishes_fixed_address(ts):
    (ts / "state").write_text("NeedsLogin")
    f = tm.Funnel()
    f.start(47900)
    until(lambda: f.status == "accedi")
    assert "login.tailscale.com" in f.info()["action"] and f.url is None
    (ts / "state").write_text("Stopped")                       # entrato, ma Tailscale spento: lo accende lui
    until(lambda: f.status == "approva")
    assert f.info()["action"] == "https://login.tailscale.com/f/funnel?node=abc"
    (ts / "ok").write_text("1")
    until(lambda: f.status == "attivo")
    assert f.url == f"https://{HOST}" and f.info()["action"] is None
    f.stop()
    assert f.info()["status"] == "spento" and not json.loads((ts / "conf.json").read_text())["Web"]


def test_funnel_leaves_other_services_alone(ts):
    (ts / "ok").write_text("1")
    mine = {"TCP": {"443": {"HTTPS": True}}, "Web": {f"{HOST}:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8123"}}}}}
    (ts / "conf.json").write_text(json.dumps(mine))
    f = tm.Funnel()
    f.start(47901)
    until(lambda: f.status == "attivo")
    assert f.url == f"https://{HOST}:8443"
    f.stop()
    assert json.loads((ts / "conf.json").read_text())["Web"] == mine["Web"]


def test_funnel_missing(monkeypatch):
    monkeypatch.setattr(tm, "find_tailscale", lambda: None)
    f = tm.Funnel()
    f.start(47900)
    until(lambda: f.status == "manca")
    f.stop()


def test_watch_waits_for_line_and_heals_when_dead(monkeypatch):
    res = {"probe": True, "line": True}
    monkeypatch.setattr(tm, "probe", lambda u: res["probe"])
    monkeypatch.setattr(tm, "line_up", lambda: res["line"])
    t = tm.Tunnel()
    healed = []
    t.heal = lambda: healed.append(1)
    t.status, t.url = "attivo", "https://a.trycloudflare.com"
    t.check(0)
    assert t.health == "ok"
    res.update(probe=False, line=False)                        # hotspot senza linea: non si riavvia mai
    for n in range(0, 600, 10):
        t.check(n)
    assert t.health == "linea" and not healed
    res["line"] = True                                         # linea tornata ma tunnel morto (1033)
    t.check(1000)
    t.check(1030)
    assert t.health == "giu" and not healed                    # prima gli si da' il tempo di ricollegarsi
    t.check(1041)
    assert healed == [1]
    t.check(1090)
    assert healed == [1]                                       # i riavvii si diradano
    res["probe"] = None                                        # non si puo' sapere: non si tocca niente
    t.check(5000)
    assert healed == [1]


def test_cloudflare_heal_opens_new_address_and_kills_old(monkeypatch):
    procs = []

    class P:
        def __init__(self, cmd):
            self.cmd, self.dead, n = cmd, False, len(procs) + 1
            procs.append(self)

            def out():
                yield f"https://prova{n}.trycloudflare.com\n"
                while not self.dead:
                    time.sleep(0.01)
            self.stdout = out()

        def poll(self):
            return 0 if self.dead else None

        def terminate(self):
            self.dead = True

        def wait(self, t=None):
            return 0

    monkeypatch.setattr(tm, "find_binary", lambda n: "cloudflared")
    monkeypatch.setattr(tm, "probe", lambda u: True)
    monkeypatch.setattr(tm.subprocess, "Popen", lambda cmd, **k: P(cmd))
    t = tm.Tunnel()
    t.start(1234)
    until(lambda: t.url == "https://prova1.trycloudflare.com")
    assert "http2" in procs[0].cmd
    t.heal()
    until(lambda: t.url == "https://prova2.trycloudflare.com")
    time.sleep(0.1)
    assert procs[0].dead and not procs[1].dead and len(procs) == 2 and t.status == "attivo"
    t.stop()


def test_new_address_shows_qr_on_screen(tmp_path, monkeypatch):
    from types import SimpleNamespace

    from ksb_engine.party.guest import PartyService
    svc = SimpleNamespace(_last_url=None, party=SimpleNamespace(joincard={"on": False, "size": "angolo", "until": 0.0, "show": ["scaletta"]}, dirty=False))
    svc._show_qr = lambda big=False: PartyService._show_qr(svc, big)
    link = SimpleNamespace(url="https://a")
    PartyService._check_url(svc, link)
    assert not svc.party.joincard["on"]                        # il primo indirizzo non disturba
    link.url = "https://b"
    PartyService._check_url(svc, link)
    assert svc.party.joincard["on"] and svc.party.joincard["show"][0] == "qr" and svc.party.joincard["until"] > time.time() + 170


def test_qr_survives_app_restart_same_evening(tmp_path):
    from ksb_engine.party.core import Party

    def make():
        p = Party(tmp_path, None, None)
        p.stop()
        return p
    a = make()
    b = make()
    assert (a.token, a.pin) == (b.token, b.pin)
    b.new_room()                                               # "Nuovo QR": il vecchio non vale piu'
    c = make()
    assert c.token == b.token != a.token
    d = json.loads(c.room_file.read_text())
    c.room_file.write_text(json.dumps({**d, "at": time.time() - 13 * 3600}))
    assert make().token != c.token                             # un'altra serata: stanza nuova


def test_wifi_qr_and_offline_switch(tmp_path, monkeypatch):
    from types import SimpleNamespace

    from ksb_engine import config
    from ksb_engine.party import guest as g
    assert g.wifi_qr("Casa; mia", 'a"b\\c') == 'WIFI:T:WPA;S:Casa\\; mia;P:a\\"b\\\\c;;'
    assert g.wifi_qr("Libera", "") == "WIFI:T:nopass;S:Libera;;"
    monkeypatch.setattr(config, "data_dir", lambda: tmp_path)
    monkeypatch.setattr(g, "lan_ips", lambda: ["192.168.1.5", "10.0.0.7"])
    s = g.PartyService(SimpleNamespace(settings={}))
    s.port = 47900
    s.lan_choice = "10.0.0.7"
    assert "10.0.0.7" in s.info()["lan_url"]
    s.lan_choice = "172.16.0.1"                                # rete che non c'e' piu'
    assert "192.168.1.5" in s.info()["lan_url"]
    s.go_offline()
    assert not s.party.joincard["on"]                          # nessuno in festa: non si disturba
    s.party.players["a"] = SimpleNamespace(status="approved", online=False)
    s.go_offline()
    assert s.party.joincard["on"] and s.party.joincard["size"] == "grande"
    s.shutdown()

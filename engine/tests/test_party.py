"""Festa: ingresso con approvazione, regia con PIN, richieste brani, quiz e gioco immagine."""
from __future__ import annotations

import io
import json
import time

import pytest

from ksb_engine.party.core import Conn, Party
from ksb_engine.party.quizbank import QuizBank


class Box:
    def __init__(self):
        self.msgs = []

    def __call__(self, m):
        self.msgs.append(m)

    def last(self, t="state"):
        return next(m for m in reversed(self.msgs) if m.get("t") == t)


@pytest.fixture
def bank(tmp_path):
    d = tmp_path / "quizset"
    d.mkdir()
    qs = [[f"Domanda {i}?", ["Giusta", "No1", "No2", "No3"], 1 + i % 3] for i in range(30)]
    qs.append(["Il cielo è blu?", "V", 1])
    qs.append(["Di chi è questa bandiera?", ["Italia", "Francia", "Irlanda", "Messico"], 1, {"type": "flag", "code": "it"}])
    (d / "prova.json").write_text(json.dumps({"id": "prova", "name": "Prova", "icon": "🧪", "questions": qs}), encoding="utf-8")
    return QuizBank(tmp_path, d)


@pytest.fixture
def party(tmp_path, bank):
    p = Party(tmp_path, None, bank)
    yield p
    p.stop()


def guest(party, nick):
    c = Conn(send=Box())
    party.connect(c)
    r = party.handle(c, {"t": "join", "nick": nick})
    assert r["t"] == "joined"
    return c


def test_join_needs_approval_and_regia_pin(party):
    a = guest(party, "Anna")
    assert party.handle(a, {"t": "search", "q": "x"})["msg"].startswith("Aspetta")
    assert party.handle(Conn(send=Box()), {"t": "join", "nick": "anna"})["msg"].startswith("Questo nome")
    r = Conn(send=Box())
    party.connect(r)
    for _ in range(5):
        assert party.handle(r, {"t": "regia_login", "pin": "nope"})["t"] == "error"
    assert "Troppi" in party.handle(r, {"t": "regia_login", "pin": party.pin})["msg"]   # bloccato 60 s
    r2 = Conn(send=Box())
    assert party.handle(r2, {"t": "regia_login", "pin": party.pin})["ok"]
    party.handle(r2, {"t": "approve", "kind": "player", "id": a.pid, "ok": True})
    assert party.players[a.pid].status == "approved"
    v = party.view(a)
    assert "staff" not in v and "host" not in v                 # gli ospiti non vedono il PIN
    assert party.view(r2)["staff"]["pending_players"] == []


def test_song_requests_limit_and_approval(party):
    a = guest(party, "Bruno")
    party.players[a.pid].status = "approved"
    got = []
    party.on_song_approved = got.append
    for i in range(2):
        assert party.handle(a, {"t": "request", "id": f"vid00000{i}", "title": f"Brano {i}"})["t"] == "ok"
        time.sleep(0.16)
    assert "già 2" in party.handle(a, {"t": "request", "id": "vid000009", "title": "Troppo"})["msg"]
    host = Conn(send=Box(), role="host")
    req = party.view(host)["staff"]["requests"][0]
    party.handle(host, {"t": "approve", "kind": "song", "id": req["id"], "ok": True})
    assert got and party.setlist[-1]["by"] == "Bruno" and party.setlist[-1]["id"] == "yt-vid000000"
    party.handle(host, {"t": "karaoke", "action": "pause"})
    assert any(m.get("action") == "pause" for m in host.send.msgs) is False  # host non connesso: nessun invio
    party.connect(host)
    party.handle(host, {"t": "karaoke", "action": "pause"})
    assert host.send.msgs[-1] == {"t": "cmd", "action": "pause", "value": None}


def test_quiz_flow_points_and_guest_questions(party):
    host = Conn(send=Box(), role="host")
    a, b = guest(party, "Carla"), guest(party, "Dario")
    for c in (a, b):
        party.players[c.pid].status = "approved"
    assert party.handle(host, {"t": "quiz", "action": "setup", "source": "bank", "count": 3, "timer": 10})["t"] == "ok"
    party.handle(host, {"t": "quiz", "action": "next"})
    q = party.quiz
    assert q["phase"] == "question"
    v = party.view(a)["quiz"]
    assert "correct" not in v and party.view(host)["quiz"]["correct"] == q["cur"]["correct_shown"]
    party.handle(a, {"t": "answer", "idx": 0, "choice": q["cur"]["correct_shown"]})
    party.handle(b, {"t": "answer", "idx": 0, "choice": (q["cur"]["correct_shown"] + 1) % len(q["cur"]["shown"])})
    party._quiz_tick()                       # tutti hanno risposto -> rivelazione
    assert q["phase"] == "reveal"
    assert party.scores["quiz"][a.pid] > 900 and party.scores["quiz"][b.pid] == 0
    assert party.view(a)["quiz"]["my_gain"] > 0
    # domanda di un ospite: approvata e l'autore non puo' rispondere
    time.sleep(0.16)
    assert party.handle(a, {"t": "quiz_submit", "q": "Capitale della Francia?", "answers": ["Parigi", "Lione"], "correct": 0})["t"] == "ok"
    sub = party.view(host)["staff"]["quiz_subs"][0]
    party.handle(host, {"t": "approve", "kind": "question", "id": sub["id"], "ok": True})
    party.handle(host, {"t": "quiz", "action": "setup", "source": "guests"})
    party.handle(host, {"t": "quiz", "action": "next"})
    time.sleep(0.16)
    assert "scritta tu" in party.handle(a, {"t": "answer", "idx": 0, "choice": 0})["msg"]
    assert party.view(a)["quiz"]["can_answer"] is False


def test_quiz_timer_reveal(party):
    host = Conn(send=Box(), role="host")
    a = guest(party, "Elena")
    party.players[a.pid].status = "approved"
    party.handle(host, {"t": "quiz", "action": "setup", "count": 1, "timer": 5})
    party.handle(host, {"t": "quiz", "action": "next"})
    party.quiz["deadline"] = time.time() - 1
    party._quiz_tick()
    assert party.quiz["phase"] == "reveal" and party.scores["quiz"][a.pid] == 0
    party.handle(host, {"t": "quiz", "action": "next"})
    assert party.quiz["phase"] == "end"


def test_image_game(party, tmp_path):
    from PIL import Image
    from ksb_engine.party.images import process_upload
    buf = io.BytesIO()
    Image.new("RGB", (5000, 3000), (200, 30, 30)).save(buf, "JPEG", exif=b"Exif\x00\x00fake")
    img_id = process_upload(buf.getvalue(), party.img_dir)
    im = Image.open(party.img_dir / f"{img_id}.jpg")
    assert max(im.size) == 2560 and not im.info.get("exif")
    with pytest.raises(ValueError):
        process_upload(b"non sono un'immagine", party.img_dir)
    host = Conn(send=Box(), role="host")
    up, g1, g2 = guest(party, "Fede"), guest(party, "Gina"), guest(party, "Ugo")
    for c in (up, g1, g2):
        party.players[c.pid].status = "approved"
    party.add_image(up, img_id, "Colosseo")
    assert party.view(host)["staff"]["img_subs"][0]["answer"] == "Colosseo"
    party.handle(host, {"t": "approve", "kind": "image", "id": img_id, "ok": True})
    party.handle(host, {"t": "image", "action": "start"})
    assert "answer" not in party.view(g1)["image"] and party.view(host)["image"]["answer"] == "Colosseo"
    assert "tua" in party.handle(up, {"t": "buzz"})["msg"]
    for _ in range(5):
        party.handle(host, {"t": "image", "action": "step"})
    party.handle(g1, {"t": "buzz"})
    time.sleep(0.16)
    party.handle(g2, {"t": "buzz"})
    assert party.view(g2)["image"]["my_pos"] == 2
    party.handle(host, {"t": "image", "action": "judge", "ok": False})
    assert party.view(g1)["image"]["locked_me"]
    party.handle(host, {"t": "image", "action": "judge", "ok": True, "points": 80})
    assert party.scores["image"][g2.pid] == 80 and party.scores["image"][up.pid] == 20
    assert party.view(g1)["image"]["answer"] == "Colosseo" and party.image["phase"] == "reveal"


def test_quizbank_edit_flag_import(bank, tmp_path):
    cats = bank.categories()
    assert cats[0]["count"] == 32
    c = bank.add_category("Famiglia", "👪")
    q = bank.save_question({"cat_id": c["id"], "q": "Chi cucina meglio?", "answers": ["Nonna", "Io"], "correct": 0})
    assert q["bank_id"].startswith("u:")
    bank.save_question({**bank.items["prova:0"], "q": "Domanda corretta?"})
    bank.flag("prova:1", "Anna")
    bank.delete_question("prova:2")
    b2 = QuizBank(tmp_path, bank.builtin_dir)              # ricaricato da disco
    assert b2.items["prova:0"]["q"] == "Domanda corretta?" and "prova:2" not in b2.items
    assert b2.list(flagged=True)["items"][0]["bank_id"] == "prova:1"
    n = b2.import_json({"name": "Importate", "questions": [["Quanto fa 2+2?", ["4", "3", "5", "22"], 1], {"q": "Ok?", "tf": True, "correct": 0}]})
    assert n == 2
    picked = b2.pick(["prova"], [1], 5)
    assert len(picked) == 5 and all(p["d"] == 1 for p in picked)


def test_guest_websocket_and_upload(tmp_path, monkeypatch):
    monkeypatch.setenv("KSB_DATA_DIR", str(tmp_path / "data"))
    from fastapi.testclient import TestClient
    from ksb_engine.party.guest import PartyService, create_guest_app

    class FakeEng:
        sources = type("S", (), {"youtube_search": staticmethod(lambda q, limit=12: [{"id": "abcdef12", "title": q, "guess_artist": "X", "guess_title": q}])})
        library = type("L", (), {"exists": staticmethod(lambda sid: False)})

        def submit(self, req):
            self.req = req

    svc = PartyService(FakeEng())
    with TestClient(create_guest_app(svc)) as cl:
        assert cl.get("/").status_code == 200
        with cl.websocket_connect("/ws") as ws:
            ws.send_text(json.dumps({"t": "hello", "k": "sbagliata"}))
            assert json.loads(ws.receive_text())["t"] == "badroom"
        with cl.websocket_connect("/ws") as ws:
            ws.send_text(json.dumps({"t": "hello", "k": svc.party.token}))
            assert json.loads(ws.receive_text())["t"] in ("hello", "state")
            ws.send_text(json.dumps({"t": "join", "nick": "Ivo", "ref": 1}))
            for _ in range(5):
                m = json.loads(ws.receive_text())
                if m.get("t") == "joined":
                    break
            sid = m["sid"]
            pid = next(iter(svc.party.players))
            svc.party.players[pid].status = "approved"
            ws.send_text(json.dumps({"t": "search", "q": "vasco"}))
            for _ in range(10):
                m = json.loads(ws.receive_text())
                if m.get("t") == "search":
                    break
            assert m["results"][0]["id"] == "abcdef12"
        from PIL import Image
        buf = io.BytesIO()
        Image.new("RGB", (100, 100)).save(buf, "PNG")
        r = cl.post("/api/image", content=buf.getvalue(), headers={"x-room": svc.party.token, "x-session": sid, "x-answer": "Gatto"})
        assert r.status_code == 200, r.text
        assert cl.post("/api/image", content=b"x", headers={"x-room": "no"}).status_code == 403
        assert cl.get(f"/img/{svc.party.img_subs[0]['id']}").status_code == 403     # serve la chiave della regia
    svc.shutdown()


def test_host_websocket(tmp_path, monkeypatch):
    """La finestra dell'app si collega come host con il token del motore."""
    from fastapi.testclient import TestClient
    from ksb_engine import config
    from ksb_engine.pipeline import Engine
    from ksb_engine.server import create_app
    monkeypatch.setenv("KSB_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("KSB_TOKEN", "abc")
    s = config.load_settings()
    s["party_autostart"] = False
    app = create_app(Engine(settings=s, components={}))
    with TestClient(app) as cl:
        with cl.websocket_connect("/party/ws?token=abc") as ws:
            m = ws.receive_json()
            assert m["t"] == "state" and m["role"] == "host" and "pin" in str(m)


def test_view_not_resent_when_unchanged(tmp_path, monkeypatch):
    """I telefoni ricevono uno stato solo quando cambia qualcosa (su iPhone ridisegnare blocca la tastiera)."""
    import time as _t
    from ksb_engine import config
    from ksb_engine.pipeline import Engine
    from ksb_engine.party.guest import PartyService
    from ksb_engine.party.core import Conn
    monkeypatch.setenv("KSB_DATA_DIR", str(tmp_path))
    svc = PartyService(Engine(settings=config.load_settings(), components={}), 47960)
    got = []
    svc.party.connect(Conn(send=got.append, role="guest"))
    _t.sleep(3.5)
    states = [m for m in got if m.get("t") == "state"]
    assert len(states) == 1, len(states)


def test_scene_modes_media_and_sounds(party, tmp_path):
    """Sfondo, video e suoni: comandi della regia, archivio persistente, niente accesso agli ospiti."""
    from PIL import Image
    host = Conn(send=Box(), role="host")
    party.connect(host)
    r = Conn(send=Box())
    party.connect(r)
    assert party.handle(r, {"t": "regia_login", "pin": party.pin})["ok"]
    img = tmp_path / "Natale.heic.png"
    Image.new("RGB", (800, 500), "red").save(img, "PNG")
    vid = tmp_path / "Intro.mp4"
    vid.write_bytes(b"\x00" * 1000)
    snd = tmp_path / "Risata.mp3"
    snd.write_bytes(b"ID3" + b"\x00" * 500)
    a = party.media.add_file(img)
    v = party.media.add_file(vid)
    s = party.media.add_file(snd)
    assert (a["kind"], v["kind"], s["kind"]) == ("sfondo", "video", "suono") and a["thumb"]
    with pytest.raises(ValueError):
        party.media.add_file(tmp_path / "x.exe") if (tmp_path / "x.exe").write_bytes(b"x") else None
    # modalita' nuove
    assert party.handle(r, {"t": "mode", "mode": "sfondo"})["t"] == "ok" and party.mode == "sfondo"
    assert host.send.msgs[-1] == {"t": "cmd", "action": "mode", "value": "sfondo"}
    assert party.handle(r, {"t": "scene", "bg": a["id"], "anim": "coriandoli", "caption": "  Buon   Natale  "})["t"] == "ok"
    assert party.scene["bg"] == a["id"] and party.scene["anim"] == "coriandoli" and party.scene["caption"] == "Buon Natale"
    assert party.handle(r, {"t": "scene", "bg": v["id"]})["t"] == "error"            # un video non e' uno sfondo
    # scegliere un video passa alla modalita' video e lo fa partire dall'inizio
    seq = party.scene["vseq"]
    party.handle(r, {"t": "scene", "video": v["id"], "loop": False})
    assert party.mode == "video" and party.scene["vstate"] == "play" and party.scene["vseq"] == seq + 1 and not party.scene["loop"]
    party.handle(r, {"t": "scene", "vstate": "pause"})
    assert party.scene["vstate"] == "pause"
    # suoni: pronti o caricati, arrivano all'app
    assert party.handle(r, {"t": "sound", "id": "applausi"})["t"] == "ok"
    assert host.send.msgs[-1] == {"t": "cmd", "action": "sound", "value": "applausi"}
    assert party.handle(r, {"t": "sound", "id": s["id"]})["t"] == "ok"
    assert party.handle(r, {"t": "sound", "id": "boh"})["t"] == "error"
    # gli ospiti non possono comandare e non vedono archivio e scena
    g = guest(party, "Pia")
    party.handle(r, {"t": "approve", "kind": "player", "id": g.pid, "ok": True})
    g.last_action = 0
    assert party.handle(g, {"t": "sound", "id": "applausi"})["t"] == "error"
    assert "scene" not in party.view(g) and "media" not in party.view(r)["scene"]
    st = party.view(r)["staff"]
    assert {x["id"] for x in st["media"]} == {a["id"], v["id"], s["id"]} and "neve" in st["anims"]
    # cancellare cio' che e' in onda lo toglie dalla scena; l'archivio resta tra una stanza e l'altra
    party.handle(r, {"t": "media_del", "id": v["id"]})
    assert party.scene["video"] == "" and party.scene["vstate"] == "stop"
    party.new_room()
    from ksb_engine.party.media import MediaLib
    assert {x["id"] for x in MediaLib(tmp_path).list()} == {a["id"], s["id"]}


def test_regia_media_upload(tmp_path, monkeypatch):
    monkeypatch.setenv("KSB_DATA_DIR", str(tmp_path / "data"))
    from fastapi.testclient import TestClient
    from PIL import Image
    from ksb_engine.party.guest import PartyService, create_guest_app

    class FakeEng:
        library = type("L", (), {"exists": staticmethod(lambda sid: False)})

    svc = PartyService(FakeEng())
    svc.regia_keys.add("RK")
    buf = io.BytesIO()
    Image.new("RGB", (300, 200), "blue").save(buf, "JPEG")
    with TestClient(create_guest_app(svc)) as cl:
        hdr = {"x-room": svc.party.token, "x-name": "Foto%20festa.jpg"}
        assert cl.post("/api/media", content=buf.getvalue(), headers=hdr).status_code == 403          # serve la regia
        r = cl.post("/api/media", content=buf.getvalue(), headers=dict(hdr, **{"x-regia": "RK"}))
        assert r.status_code == 200, r.text
        it = r.json()["item"]
        assert it["kind"] == "sfondo" and it["name"] == "Foto festa"
        assert cl.get(f"/m/{it['id']}/thumb?rk=RK").status_code == 200
        assert cl.get(f"/m/{it['id']}/thumb?rk=no").status_code == 403
        bad = cl.post("/api/media", content=b"MZ", headers=dict(hdr, **{"x-regia": "RK", "x-name": "virus.exe"}))
        assert bad.status_code == 400
    assert not list(svc.party.media.dir.glob(".upload-*"))
    svc.shutdown()


def test_rejoin_same_nick_when_offline(party):
    a = guest(party, "Anna")
    old_key = party.players[a.pid].key
    party.disconnect(a)                                  # es. tunnel riaperto con indirizzo nuovo
    b = Conn(send=Box())
    party.connect(b)
    r = party.handle(b, {"t": "join", "nick": "anna"})
    assert r["t"] == "joined" and r.get("back") and b.pid == a.pid
    assert r["sid"] != old_key                           # la vecchia chiave non vale più
    c = Conn(send=Box())
    party.connect(c)
    assert party.handle(c, {"t": "join", "nick": "Anna"})["msg"].startswith("Questo nome")   # ora è online


def test_guest_static_gzip_and_cache(tmp_path, monkeypatch):
    monkeypatch.setenv("KSB_DATA_DIR", str(tmp_path / "data"))
    from fastapi.testclient import TestClient
    from ksb_engine.party.guest import PartyService, create_guest_app

    svc = PartyService(object())
    with TestClient(create_guest_app(svc)) as cl:
        html = cl.get("/").text
        assert "/s/app.js?v=" in html and "/s/app.css?v=" in html
        r = cl.get("/s/app.js?v=1", headers={"Accept-Encoding": "gzip"})
        assert r.headers.get("content-encoding") == "gzip" and "immutable" in r.headers["cache-control"]


def test_tunnel_restarts_itself(monkeypatch):
    from ksb_engine.party import tunnel as tm

    spawned = []

    class P:
        def __init__(self, n):
            self.stdout = iter([f"https://prova{n}.trycloudflare.com\n"])

        def poll(self):
            return 0

    monkeypatch.setattr(tm, "find_binary", lambda n: "cloudflared")
    monkeypatch.setattr(tm.subprocess, "Popen", lambda *a, **k: spawned.append(1) or P(len(spawned)))
    monkeypatch.setattr(tm.threading, "Timer", lambda w, f, args=(): type("T", (), {"start": lambda s: f(*args)})())
    t = tm.Tunnel()
    seen = []
    orig = t._respawn
    def resp(old, had):
        seen.append(t.info()["status"])
        if len(spawned) < 3:
            orig(old, had)
    monkeypatch.setattr(t, "_respawn", resp)
    t.start(1234)
    time.sleep(0.3)
    assert len(spawned) == 3 and t.url_changed_at > 0
    t.stop()


def test_joincard_regia_shows_qr_over_anything(party):
    a = guest(party, "Anna")
    r = Conn(send=Box())
    party.connect(r)
    party.handle(r, {"t": "regia_login", "pin": party.pin})
    assert party.view(r)["joincard"]["on"] is False
    assert party.handle(a, {"t": "joincard", "on": True})["t"] == "error"          # solo la regia
    party.handle(r, {"t": "mode", "mode": "gioco"})
    party.handle(r, {"t": "joincard", "on": True, "size": "grande", "minutes": 2})
    v = party.view(r)
    assert v["joincard"]["on"] and v["joincard"]["size"] == "grande" and 100 < v["joincard"]["left"] <= 120
    assert v["mode"] == "gioco"                                                       # non cambia modalità
    assert "joincard" not in party.view(a)
    party.joincard["until"] = time.time() - 1                                         # tempo scaduto
    time.sleep(0.35)
    assert party.view(r)["joincard"]["on"] is False


def test_evening_board_keeps_points_of_finished_games(party):
    a, b = guest(party, "Anna"), guest(party, "Bruno")
    r = Conn(send=Box())
    party.connect(r)
    party.handle(r, {"t": "regia_login", "pin": party.pin})
    for c in (a, b):
        party.handle(r, {"t": "approve", "kind": "player", "id": c.pid, "ok": True})
    party.scores["quiz"][a.pid] = 300

    class G:
        scores = {b.pid: 500, a.pid: 100}

        def tick(self, now):
            pass

        def view(self, c, staff):
            return {}
    party.game = G()
    party.mode = "gioco"
    assert [x["nick"] for x in party.evening_board()] == ["Bruno", "Anna"]      # gioco in corso compreso
    party.handle(r, {"t": "mode", "mode": "karaoke"})                           # il gioco si chiude...
    assert party.game is None and party.scores["giochi"] == {b.pid: 500, a.pid: 100}
    assert [(x["nick"], x["points"]) for x in party.evening_board()] == [("Bruno", 500), ("Anna", 400)]
    party.handle(r, {"t": "joincard", "on": True, "show": ["classifica", "scaletta", "boh"]})
    v = party.view(r)["joincard"]
    assert v["show"] == ["classifica", "scaletta"] and v["board"][0]["points"] == 500
    party.handle(r, {"t": "reset_scores", "kind": "tutto"})
    assert party.evening_board() == []

"""I sette giochi della festa: una partita simulata per ciascuno, con regia, lavagna e telefoni."""
from __future__ import annotations

import time

import pytest

from ksb_engine.party import games as G
from ksb_engine.party.core import Conn, Party


class Box:
    def __init__(self):
        self.msgs = []

    def __call__(self, m):
        self.msgs.append(m)


SONGS = [("yt-a1", "Tanti auguri", "Coro"), ("yt-b2", "Volare (Nel blu dipinto di blu)", "Modugno"),
         ("yt-c3", "Felicità", "Al Bano"), ("yt-d4", "Azzurro", "Celentano"), ("yt-e5", "Una lunga strada", "Prova")]


class FakeLib:
    def list(self):
        return [{"id": i, "title": t, "artist": a, "duration": 200, "status": "ready",
                 "files": ["meta.json", "instrumental.ogg", "vocals.ogg", "lyrics.json"]} for i, t, a in SONGS]

    def collections(self):
        return [{"id": "c1", "name": "Anni 60", "songs": ["yt-b2", "yt-d4"]}]

    def read_json(self, sid, name):
        words = "oggi è una bella giornata da cantare tutti insieme".split()
        lines = []
        for k in range(10):
            ws = [{"text": w, "start": k * 5 + j * 0.4, "end": k * 5 + j * 0.4 + 0.3} for j, w in enumerate(words[: 4 + k % 4])]
            lines.append({"start": ws[0]["start"], "end": ws[-1]["end"], "text": " ".join(w["text"] for w in ws), "words": ws})
        return {"lines": lines}


class FakeEng:
    library = FakeLib()


@pytest.fixture
def P(tmp_path):
    p = Party(tmp_path, FakeEng(), None)
    yield p
    p.stop()


def setup(P, n=4):
    host = Conn(send=Box(), role="host")
    P.connect(host)
    reg = Conn(send=Box())
    P.connect(reg)
    assert P.handle(reg, {"t": "regia_login", "pin": P.pin})["ok"]
    ps = []
    for i in range(n):
        c = Conn(send=Box())
        P.connect(c)
        P.handle(c, {"t": "join", "nick": f"Gioc{i}"})
        P.handle(reg, {"t": "approve", "kind": "player", "id": c.pid, "ok": True})
        ps.append(c)
    return host, reg, ps


def act(P, c, **m):
    c.last_action = 0
    return P.handle(c, {"t": "game", "a": "act", **m})


def ctl(P, reg, a, **m):
    return P.handle(reg, {"t": "game", "a": a, **m})


def tick(P):
    P.game.tick(time.time())


def test_catalog_options_saved(P):
    host, reg, ps = setup(P, 3)
    cat = P.view(reg)["staff"]["games"]
    assert [g["id"] for g in cat] == ["tombola", "anno", "continua", "testo", "disegna", "impostore", "chidinoi", "sondaggio", "piuomeno"]
    coll = next(o for o in cat[2]["options"] if o["k"] == "coll")
    assert ["c1", "Anni 60"] in coll["choices"]
    # personalizzazione salvata e ripulita (valori fuori scala, liste)
    assert ctl(P, reg, "save", id="disegna", opts={"tempo": 9999, "custom": "  zio Pino \n\n torta della nonna ", "livello": "boh"})["t"] == "ok"
    o = P.game_opts["disegna"]
    assert o["tempo"] == 240 and o["custom"] == "zio Pino\ntorta della nonna" and o["livello"] == "misto"
    again = Party(P.dir.parent, FakeEng(), None)
    assert again.game_opts["disegna"]["custom"].startswith("zio Pino")
    again.stop()
    assert "Servono almeno 3" in ctl(P, reg, "setup", id="impostore")["msg"] if len(ps) < 3 else True


def test_fuzzy_answers():
    assert G.same_answer("Pupazzo di neve", "pupazzo di neve") and G.same_answer("gatoo", "gatto")
    assert G.same_answer("la chitara", "chitarra") and not G.same_answer("cane", "gatto")
    assert G.title_ok("volare", "Volare (Nel blu dipinto di blu)") and G.title_ok("felicita", "Felicità")
    assert not G.title_ok("azzurro", "Volare")
    assert G.close_answer("giraff", "giraffa")


def test_continua_tu(P):
    host, reg, ps = setup(P)
    assert ctl(P, reg, "setup", id="continua", opts={"rounds": 2, "solo": 10, "voto": 10})["t"] == "ok"
    g = P.game
    assert P.view(host)["game"].get("next_clip", {}).get("voice") is False or g.pending   # audio preparato in anticipo
    ctl(P, reg, "next")
    assert g.phase == "pick" and "lines" not in P.view(ps[0])["game"]
    assert act(P, ps[1], what="vado")["t"] == "ok"
    assert g.phase == "sing" and g.singer == ps[1].pid
    vh = P.view(host)["game"]
    assert vh["clip"]["voice"] is False and vh["lines"] and vh["singer"]["id"] == ps[1].pid
    assert P.view(ps[1])["game"]["me_singer"] is True
    act(P, ps[2], what="vado")                                   # troppo tardi: canta gia' qualcuno
    assert g.singer == ps[1].pid
    g.deadline = time.time() - 1
    tick(P)
    assert g.phase == "solo" and "clip" not in P.view(host)["game"]   # musica e parole spariscono
    g.deadline = time.time() - 1
    tick(P)
    assert g.phase == "vote"
    assert act(P, ps[1], what="vote", ok=True) is None             # chi canta non vota
    act(P, ps[0], what="vote", ok=True)
    act(P, ps[2], what="vote", ok=True)
    act(P, ps[3], what="vote", ok=False)
    tick(P)                                                      # hanno votato tutti
    assert g.phase == "reveal" and g.won and g.scores[ps[1].pid] == 1000
    assert g.scores[ps[0].pid] == 100 and ps[3].pid not in g.scores
    vh = P.view(host)["game"]
    assert vh["clip"]["voice"] is True and vh["lines"] and vh["yes"] == 2 and vh["no"] == 1
    # nessun volontario: allo scadere sceglie il sistema
    g.next_or_board()
    assert g.phase == "pick"
    g.deadline = time.time() - 1
    tick(P)
    assert g.phase == "sing" and g.singer in [c.pid for c in ps]


def test_auto_advance_and_pause(P):
    host, reg, ps = setup(P, 3)
    ctl(P, reg, "setup", id="piuomeno", opts={"rounds": 6, "tempo": 5})
    g = P.game
    now = time.time()
    g.auto_tick(now)
    g.auto_tick(now + 9)                                         # regole sullo schermo, poi parte da solo
    assert g.phase == "question" and g.round == 1
    ctl(P, reg, "pause")
    left = g.left()
    assert g.paused and g.deadline == 0 and left
    g.tick(time.time() + 100)                                    # in pausa il tempo non scade
    assert g.phase == "question"
    ctl(P, reg, "resume")
    assert not g.paused and g.deadline > time.time()
    g.deadline = time.time() - 1
    g.tick(time.time())
    assert g.phase == "reveal"
    t = time.time()
    g.auto_tick(t)
    g.auto_tick(t + 8)                                           # dopo la risposta: subito la domanda dopo
    assert g.phase == "question" and g.round == 2
    labels = [c["a"] for c in P.view(reg)["game"]["controls"]]
    assert "pause" in labels and "end" in labels


def test_quiz_runs_by_itself(P):
    host, reg, ps = setup(P, 2)
    P.quiz = None
    P.mode = "quiz"
    P.quiz = {"phase": "lobby", "questions": [{"q": f"D{i}", "answers": ["a", "b"], "correct": 0} for i in range(7)], "idx": -1,
              "timer": 10, "source": "bank", "answers": {}, "cur": None, "dist": None, "gain": {}, "auto": True, "paused": False, "since": time.time()}
    t = time.time()
    P._quiz_auto(t)
    P._quiz_auto(t + 9)
    assert P.quiz["phase"] == "question" and P.quiz["idx"] == 0
    P._quiz_reveal()
    P._quiz_auto(t + 10)
    P._quiz_auto(t + 18)
    assert P.quiz["phase"] == "question" and P.quiz["idx"] == 1             # niente classifica dopo ogni domanda
    P._quiz_control({"action": "pause"})
    P.quiz["deadline"] = time.time() - 5
    P._quiz_tick()
    assert P.quiz["phase"] == "question"                                     # in pausa non scade


def test_completa_testo(P):
    host, reg, ps = setup(P, 3)
    ctl(P, reg, "setup", id="testo", opts={"rounds": 1})
    ctl(P, reg, "next")
    g = P.game
    assert g.phase == "listen" and g.hidden
    v = P.view(ps[0])["game"]
    assert "hidden" not in v and len(v["blanks"]) == len(g.hidden) and len(v["context"]) == 2
    g.deadline = time.time() - 1
    tick(P)
    assert g.phase == "write"
    act(P, ps[0], text=" ".join(g.hidden))
    act(P, ps[1], text=g.hidden[0])
    act(P, ps[2], text="niente di niente")
    tick(P)
    assert g.phase == "reveal"
    res = {r["id"]: r["pct"] for r in P.view(host)["game"]["results"]}
    assert res[ps[0].pid] == 100 and 0 < res[ps[1].pid] < 100 and res[ps[2].pid] == 0


def test_disegna_lavagna(P):
    host, reg, ps = setup(P, 3)
    lav = Conn(send=Box())
    P.connect(lav)
    assert P.handle(lav, {"t": "lavagna_login", "pin": "000000" if P.pin != "000000" else "111111"})["t"] == "error"
    assert P.handle(lav, {"t": "lavagna_login", "pin": P.pin})["ok"] and lav.role == "lavagna"
    assert P.handle(lav, {"t": "approve", "kind": "player", "id": "x", "ok": True})["t"] == "error"   # niente poteri di regia
    ctl(P, reg, "setup", id="disegna", opts={"rounds": 2, "fonte": "tue", "custom": "gatto\nzio Pino\ntorta"})
    ctl(P, reg, "next")
    g = P.game
    drawer = g.drawer
    assert g.phase == "pass" and P.view(lav)["game"]["drawer"]["id"] == drawer
    P.handle(lav, {"t": "game", "a": "act", "what": "ready"})
    v = P.view(lav)["game"]
    assert g.phase == "choose" and len(v["choices"]) == 3 and "choices" not in P.view(ps[0])["game"]
    P.handle(lav, {"t": "game", "a": "act", "what": "choose", "i": 1})
    word = g.word
    assert g.phase == "draw" and P.view(lav)["game"]["word"] == word and "word" not in P.view(next(c for c in ps if c.pid != drawer))["game"]
    P.handle(lav, {"t": "draw", "op": {"o": "s", "id": 1, "c": "#ff0000", "w": 8, "p": [0.1, 0.1, 0.2, 0.25]}})
    P.handle(lav, {"t": "draw", "op": {"o": "p", "id": 1, "p": [0.3, 0.4]}})
    P.handle(lav, {"t": "draw", "op": {"o": "s", "id": 2, "c": "javascript:x", "w": 999, "p": [0.5, 0.5]}})
    draws = [m for m in host.send.msgs if m.get("t") == "draw" and m["op"]["o"] != "x"]
    assert len(draws) == 3 and draws[2]["op"]["c"] == "#111111" and draws[2]["op"]["w"] == 60
    assert ctl(P, host, "strokes")["ops"][0]["p"] == [0.1, 0.1, 0.2, 0.25]
    others = [c for c in ps if c.pid != drawer]
    me = next(c for c in ps if c.pid == drawer)
    assert act(P, me, what="guess", text=word) is None             # chi disegna non indovina
    assert act(P, others[0], what="guess", text="boh")["t"] == "ok"
    assert "Esatto" in act(P, others[0], what="guess", text=word.upper())["msg"]
    assert "Esatto" in act(P, others[1], what="guess", text=word)["msg"]
    tick(P)
    assert g.phase == "reveal" and g.scores[others[0].pid] > g.scores[others[1].pid] and g.scores[drawer] == 160
    feed = P.view(host)["game"]["feed"]
    assert feed[0]["text"] == "boh" and feed[1]["ok"]
    ctl(P, reg, "next")
    ctl(P, reg, "next")
    assert g.drawer != drawer and g.phase == "pass"
    ctl(P, reg, "pass")
    assert g.phase == "pass"


def test_impostore(P):
    host, reg, ps = setup(P, 5)
    ctl(P, reg, "setup", id="impostore", opts={"rounds": 1, "discussione": 0, "categoria": "Cibo"})
    ctl(P, reg, "next")
    g = P.game
    imp = g.imps[0]
    cards = {c.pid: P.view(c)["game"]["card"] for c in ps}
    assert cards[imp]["impostor"] and cards[imp]["word"] is None and cards[imp]["cat"] == "Cibo"
    assert all(cards[p]["word"] == g.word for p in cards if p != imp)
    for c in ps:
        act(P, c, what="seen")
    assert g.phase == "discuss"
    ctl(P, reg, "next")
    assert g.phase == "vote"
    for c in ps:
        target = imp if c.pid != imp else next(p.pid for p in ps if p.pid != imp)
        act(P, c, what="vote", target=target)
    tick(P)
    assert g.phase == "lastchance"
    impc = next(c for c in ps if c.pid == imp)
    act(P, impc, what="guess", text=g.word)
    assert g.phase == "reveal" and g.guess_ok and g.caught
    v = P.view(ps[0])["game"]
    assert v["imps"][0]["id"] == imp and v["word"] == g.word
    assert g.scores[imp] == 200 and all(g.scores[c.pid] == 100 for c in ps if c.pid != imp)


def test_chi_di_noi_con_frasi_ospiti(P):
    host, reg, ps = setup(P, 3)
    assert P.handle(ps[0], {"t": "chi_propose", "text": "Chi di noi canterebbe sotto la doccia?"})["t"] == "ok"
    sub = P.view(reg)["staff"]["chi_subs"][0]
    assert sub["text"] == "canterebbe sotto la doccia"
    P.handle(reg, {"t": "approve", "kind": "chi", "id": sub["id"], "ok": True})
    ctl(P, reg, "setup", id="chidinoi", opts={"rounds": 1, "fonte": "tue"})
    ctl(P, reg, "next")
    g = P.game
    assert g.q == "canterebbe sotto la doccia" and g.author == "Gioc0"
    act(P, ps[0], target=ps[1].pid)
    act(P, ps[1], target=ps[1].pid)
    act(P, ps[2], target=ps[0].pid)
    tick(P)
    v = P.view(host)["game"]
    assert v["winners"][0]["id"] == ps[1].pid and v["result"][0]["n"] == 2 and "Gioc0" in v["result"][0]["by"]
    assert g.scores[ps[0].pid] == 100 and g.scores[ps[2].pid] == 0


def test_sondaggio_raggruppa(P):
    host, reg, ps = setup(P, 5)
    ctl(P, reg, "setup", id="sondaggio", opts={"rounds": 1, "fonte": "tue", "custom": "Una cosa che si porta in spiaggia"})
    ctl(P, reg, "next")
    g = P.game
    for c, t in zip(ps, ["Ombrellone", "l'ombrellone", "ombrelloni", "Crema solare", "un panino"]):
        act(P, c, text=t)
    tick(P)
    assert g.phase == "reveal"
    v = P.view(host)["game"]
    assert v["slots"] == [{"n": None}]          # ancora coperto
    ctl(P, reg, "next")
    v = P.view(host)["game"]
    assert v["slots"][0]["n"] == 3 and v["all_shown"] and len(v["unique"]) == 2
    # la regia unisce "Crema solare" e "un panino" (per prova) prima del punteggio
    cl = P.view(reg)["game"]["clusters"]
    ctl(P, reg, "merge", i=cl[1]["i"], j=cl[2]["i"])
    ctl(P, reg, "next")                       # svela il gruppo appena unito
    assert P.view(host)["game"]["slots"][1]["n"] == 2 and not g.scores
    ctl(P, reg, "next")
    assert g.scores[ps[0].pid] == 150 and g.scores[ps[3].pid] == 100


def test_piu_o_meno_eliminazione(P):
    host, reg, ps = setup(P, 3)
    ctl(P, reg, "setup", id="piuomeno", opts={"rounds": 5, "modo": "eliminazione", "fonte": "tue",
                                              "custom": "Quanti anni ha la nonna?;90;anni\nAnno della festa;2026"})
    ctl(P, reg, "next")
    g = P.game
    assert g.ref != g.val
    good = "piu" if g.val > g.ref else "meno"
    bad = "meno" if good == "piu" else "piu"
    act(P, ps[0], choice=good)
    act(P, ps[1], choice=bad)
    act(P, ps[2], choice=good)
    tick(P)
    assert g.phase == "reveal" and [x["id"] for x in P.view(host)["game"]["out"]] == [ps[1].pid]
    assert act(P, ps[1], choice=good) is None                     # chi e' fuori non gioca piu'
    for _ in range(30):
        assert PiuOMeno_ref_ok()
    ctl(P, reg, "next")
    ctl(P, reg, "next")
    assert g.phase == "question"
    for c in (ps[0], ps[2]):
        act(P, c, choice="piu" if g.val < g.ref else "meno")      # tutti sbagliano: nessuno esce
    tick(P)
    assert g.saved and not g.newly_out


def PiuOMeno_ref_ok():
    for val, kind in ((206, ""), (8, ""), (1969, "anno"), (-273, "somma"), (384400, "")):
        r = G.PiuOMeno.reference(val, kind)
        if r == val:
            return False
    return True


def test_altri_controlli(P):
    host, reg, ps = setup(P, 2)
    assert "Nessun gioco" in ctl(P, reg, "next")["msg"]
    c = ps[0]
    c.last_action = 0
    assert P.handle(c, {"t": "game", "a": "setup", "id": "sondaggio"})["msg"].startswith("Solo la regia")
    ctl(P, reg, "setup", id="sondaggio", opts={"rounds": 1})
    P.handle(reg, {"t": "mode", "mode": "karaoke"})
    assert P.game is None and "game" not in P.view(c)


def test_tutte_le_viste_in_ogni_fase(P):
    """ogni gioco, in ogni fase raggiungibile con "Avanti", si vede da regia, schermo, giocatori e lavagna"""
    host, reg, ps = setup(P, 4)
    lav = Conn(send=Box(), role="lavagna")
    P.connect(lav)
    for gid in G.GAMES:
        assert ctl(P, reg, "setup", id=gid, opts={"rounds": 2})["t"] == "ok", gid
        for _ in range(14):
            for c in (host, reg, lav, *ps):
                assert P.view(c).get("game") is not None, (gid, P.game.phase)
            if P.game.phase == "end":
                break
            ctl(P, reg, "next")
            P.game.deadline = time.time() - 1
            tick(P)


def test_game_music_queue(P, tmp_path):
    host, reg, ps = setup(P, 1)
    # dalla libreria (una raccolta)
    r = P.handle(reg, {"t": "gmusic", "a": "lib", "coll": "c1"})
    assert "2 brani" in r["msg"]
    # da una cartella di mp3
    d = tmp_path / "mp3"; d.mkdir()
    for n in ("uno.mp3", "due.m4a", "note.txt"):
        (d / n).write_bytes(b"x")
    r = P.handle(reg, {"t": "gmusic", "a": "folder", "folder": str(d)})
    assert r["_bg"]()["msg"].startswith("2 brani")
    st = P.view(reg)["staff"]["gmusic"]
    assert st["total"] == 4 and not st["on"]
    P.handle(reg, {"t": "gmusic", "a": "on", "on": True})
    # durante il karaoke non suona; nei giochi si'
    assert not P.view(host)["gmusic"]["on"]
    P.handle(reg, {"t": "mode", "mode": "quiz"})
    hv = P.view(host)["gmusic"]
    assert hv["on"] and hv["track"]["kind"] == "song"
    first = hv["track"]["tid"]
    # fine brano: si va avanti una volta sola anche se il PC lo dice due volte
    P.handle(host, {"t": "gmusic", "a": "ended", "tid": first, "seq": hv["seq"]})
    hv2 = P.view(host)["gmusic"]
    assert hv2["track"]["tid"] != first
    P.handle(host, {"t": "gmusic", "a": "ended", "tid": first, "seq": hv["seq"]})
    assert P.view(host)["gmusic"]["track"]["tid"] == hv2["track"]["tid"]
    P.handle(reg, {"t": "gmusic", "a": "skip"})
    P.handle(reg, {"t": "gmusic", "a": "vol", "vol": 0.3})
    hv3 = P.view(host)["gmusic"]
    assert hv3["vol"] == 0.3 and hv3["seq"] == hv2["seq"] + 1
    # i file della cartella si servono al PC
    ft = next(t for t in P.gmusic.queue if t["kind"] == "file")
    assert P.gmusic.file(ft["tid"]).exists()
    P.handle(reg, {"t": "gmusic", "a": "shuffle"})
    P.handle(reg, {"t": "gmusic", "a": "clear"})
    assert not P.view(host)["gmusic"]["on"]
    # gli ospiti non possono comandarla
    P.handle(reg, {"t": "gmusic", "a": "lib"})
    seq = P.gmusic.seq
    r = P.handle(ps[0], {"t": "gmusic", "a": "skip"})
    assert (r or {}).get("t") == "error" and P.gmusic.seq == seq


def test_library_browse_and_play_now(P):
    host, reg, ps = setup(P, 1)
    P.engine.library.list = lambda: [
        {"id": "s1", "title": "Azzurro", "artist": "Celentano", "status": "ready", "language": "it"},
        {"id": "s2", "title": "Let it be", "artist": "Beatles", "status": "ready", "language": "en"},
        {"id": "s3", "title": "Il cerchio della vita", "artist": "Disney", "status": "ready", "language": "it"},
        {"id": "s4", "title": "In preparazione", "artist": "X", "status": "running"}]
    P.engine.library.collections = lambda: [{"id": "k", "name": "Bambini e Disney", "songs": ["s3"]}]
    def br(**m):
        ps[0].last_action = 0
        return P.handle(ps[0], {"t": "browse", **m})
    r = br()
    assert r["all"] == 3 and {c["id"] for c in r["cats"]} >= {"bimbi", "italiane", "straniere", "c:k"}
    assert [x["id"] for x in br(cat="straniere")["songs"]] == ["s2"]
    assert [x["id"] for x in br(cat="bimbi")["songs"]] == ["s3"]
    assert [x["id"] for x in br(q="celentàno")["songs"]] == ["s1"]
    # un ospite chiede dalla libreria: passa dalla regia
    ps[0].last_action = 0
    assert P.handle(ps[0], {"t": "request_lib", "sid": "s2"})["t"] == "ok"
    req = P.requests[-1]
    P.handle(reg, {"t": "approve", "kind": "song", "id": req["id"], "ok": True})
    assert P.setlist[-1]["id"] == "s2"
    # la regia: «▶ Ora» dal quiz -> torna al karaoke e parte subito
    P.handle(reg, {"t": "mode", "mode": "quiz"})
    host.send.msgs.clear()
    P.handle(reg, {"t": "play_lib", "sid": "s1", "when": "now"})
    assert P.mode == "karaoke" and P.setlist[0]["id"] == "s1"
    assert any(m.get("action") == "next" for m in host.send.msgs if m.get("t") == "cmd")
    # ricerca YouTube degli ospiti chiusa dalla regia
    P.handle(reg, {"t": "settings", "guest_yt": False})
    ps[0].last_search = 0
    ps[0].last_action = 0
    assert P.handle(ps[0], {"t": "search", "q": "ciao"})["t"] == "error"
    assert P.view(ps[0])["guest_yt"] is False


def test_tutorial_slides(P):
    host, reg, ps = setup(P, 1)
    P.handle(reg, {"t": "tutorial", "a": "start", "game": "continua"})
    t = P.view(host)["tutorial"]
    assert t["i"] == 0 and t["n"] == 4 and t["head"]
    for _ in range(3):
        P.handle(reg, {"t": "tutorial", "a": "next"})
    assert P.view(host)["tutorial"]["i"] == 3
    P.handle(reg, {"t": "tutorial", "a": "next"})        # oltre l'ultima: si chiude
    assert "tutorial" not in P.view(host)
    assert "tutorial" not in P.view(ps[0])


def test_auto_approve_remembered_and_guest_music(P, tmp_path):
    import time as _t
    host, reg, ps = setup(P, 1)
    P.engine.library.list = lambda: [{"id": "s1", "title": "Azzurro", "artist": "Celentano", "status": "ready", "language": "it",
                                      "files": ["instrumental.ogg", "vocals.ogg"]},
                                     {"id": "s2", "title": "Let it be", "artist": "Beatles", "status": "ready", "language": "en",
                                      "files": ["instrumental.ogg"]}]
    P.engine.library.collections = lambda: []
    # senza automatico: il nuovo ospite aspetta, il brano proposto pure
    c = Conn(send=Box()); P.connect(c); P.handle(c, {"t": "join", "nick": "Nuovo"})
    assert P.players[c.pid].status == "pending"
    ps[0].last_action = 0
    r = P.handle(ps[0], {"t": "music_req", "sid": "s1"})
    assert r["msg"] == "In coda!"                      # la musica degli ospiti entra diretta
    # la regia mette tutto in automatico: si approva da solo e si ricorda
    P.handle(reg, {"t": "settings", "auto": {"players": True, "songs": True, "media": True, "quiz": True}})
    _t.sleep(0.4)
    assert P.players[c.pid].status == "approved"
    q = P.gmusic.queue
    assert q and q[0]["nick"] == "Gioc0" and q[0]["voice"] is True
    # nell'intervallo la musica degli ospiti parte da sola
    P.handle(reg, {"t": "mode", "mode": "sfondo"})
    ps[0].last_action = 0
    P.handle(ps[0], {"t": "music_req", "sid": "s2"})
    assert P.view(host)["gmusic"]["on"]
    # al massimo 3 a testa
    ps[0].last_action = 0
    P.handle(ps[0], {"t": "music_req", "sid": "s2"})
    ps[0].last_action = 0
    assert P.handle(ps[0], {"t": "music_req", "sid": "s1"})["t"] == "error"
    # i brani degli ospiti passano davanti al "riempitivo" della regia, in ordine di arrivo
    P.handle(reg, {"t": "gmusic", "a": "lib"})
    nicks = [t.get("nick") for t in P.gmusic.queue]
    assert nicks[:3] == ["Gioc0"] * 3
    from ksb_engine.party.core import Party as _P
    P2 = _P(tmp_path, FakeEng(), None)
    try:
        assert P2.settings["auto"]["players"] is True
    finally:
        P2.stop()


def test_quiz_mix_no_same_kind_in_a_row(tmp_path):
    import collections
    from ksb_engine.party.quizbank import QuizBank
    b = QuizBank(tmp_path)
    for _ in range(5):
        qs = b.pick(["cultura"], [], 15)
        fam = [b.family(q) for q in qs]
        assert all(a != c for a, c in zip(fam, fam[1:]))
        assert collections.Counter(fam).most_common(1)[0][1] <= 2



def test_guest_sounds_cooldown_and_clear_guests(P):
    host, reg, ps = setup(P, 1)
    ps[0].last_action = 0
    assert P.handle(ps[0], {"t": "gsound", "id": "applausi"})["t"] == "error"     # spenti
    P.handle(reg, {"t": "settings", "guest_sounds": True})
    assert "sounds" in P.view(ps[0])
    host.send.msgs.clear()
    ps[0].last_action = 0
    assert P.handle(ps[0], {"t": "gsound", "id": "applausi"})["t"] == "ok"
    assert any(m.get("action") == "sound" for m in host.send.msgs)
    ps[0].last_action = 0
    assert "Aspetta" in P.handle(ps[0], {"t": "gsound", "id": "ding"})["msg"]
    # togli le richieste degli ospiti: si riprende con la playlist della regia
    P.engine.library.list = lambda: [{"id": f"s{i}", "title": f"T{i}", "artist": "A", "status": "ready", "files": ["instrumental.ogg"]} for i in range(3)]
    P.engine.library.collections = lambda: []
    P.handle(reg, {"t": "gmusic", "a": "lib"})
    ps[0].last_action = 0
    P.handle(ps[0], {"t": "music_req", "sid": "s1"})
    assert any(t.get("nick") for t in P.gmusic.queue)
    P.handle(reg, {"t": "gmusic", "a": "clear_guests"})
    assert not any(t.get("nick") for t in P.gmusic.queue) and len(P.gmusic.queue) == 3


def test_tombola_digitale_premi(P):
    host, reg, ps = setup(P, 2)
    assert ctl(P, reg, "setup", id="tombola", opts={"cartelle": "digitali", "per_testa": 1})["t"] == "ok"
    g = P.game
    ctl(P, reg, "next")
    assert g.phase == "play" and len(g.drawn) == 1
    card = P.view(ps[0])["game"]["cards"][0]
    # trucco: forza l'ordine di estrazione sui numeri della prima riga del giocatore 0
    row = [n for n in card[0] if n]
    g.drawn = []
    for n in row[:2]:
        g.drawn.append(n)
    g.check()
    assert g.won and g.won[0]["prize"] == "ambo" and ps[0].pid in [w["id"] for w in g.won[0]["who"]]
    allnums = [n for r in card for n in r if n]
    g.drawn = list(allnums)
    g.check()
    assert g.phase == "end" and g.won[-1]["prize"] == "tombola"
    assert g.scores[ps[0].pid] >= 50 + 100 + 150 + 250 + 500
    for _ in range(100):
        g.phase = "play"
        g.draw()
    assert len(set(g.drawn)) == len(g.drawn) <= 90


def test_tombola_carta(P):
    host, reg, ps = setup(P, 1)
    ctl(P, reg, "setup", id="tombola", opts={"cartelle": "carta"})
    ctl(P, reg, "next")
    ctl(P, reg, "draw")
    g = P.game
    assert len(g.drawn) == 2 and "cards" not in P.view(ps[0])["game"]
    ctl(P, reg, "prize")
    assert g.won[0]["prize"] == "ambo" and P.view(host)["game"]["smorfia"]
    ctl(P, reg, "undo")
    assert len(g.drawn) == 1


def test_indovina_anno(P):
    host, reg, ps = setup(P, 2)
    assert ctl(P, reg, "setup", id="anno", opts={"tipi": "eventi", "rounds": 2})["t"] == "ok"
    ctl(P, reg, "next")
    g = P.game
    y = g.item["year"]
    assert act(P, ps[0], year=str(y))["t"] == "ok"
    assert act(P, ps[1], year="3000")["t"] == "error"
    act(P, ps[1], year=str(y + 3))
    assert g.phase == "reveal"
    v = P.view(ps[0])["game"]
    assert v["year"] == y and v["closest"][0]["id"] == ps[0].pid
    assert g.scores[ps[0].pid] == 350 and g.scores[ps[1].pid] == 175


def test_sondaggio_automatico_svela_tutto(P):
    host, reg, ps = setup(P, 5)
    ctl(P, reg, "setup", id="sondaggio", opts={"rounds": 2, "fonte": "tue", "custom": "Una cosa che si porta in spiaggia\nUn animale"})
    ctl(P, reg, "next")                       # dalla presentazione alla prima domanda
    g = P.game
    assert g.auto
    for c, t in zip(ps, ["Ombrellone", "ombrellone", "Crema", "crema", "panino"]):
        act(P, c, text=t)
    tick(P)
    assert g.phase == "reveal" and g.shown == 0
    now = time.time()

    def run(secs):
        nonlocal now
        for _ in range(int(secs * 4)):
            now += 0.25
            g.auto_tick(now)
    run(4)
    assert g.shown == 1
    run(3)
    assert g.shown == 2 and P.view(host)["game"]["all_shown"]
    assert not g.scores
    run(11)
    assert g.round == 2 and g.phase == "answer"
    assert g.scores[ps[0].pid] == 100 and g.scores[ps[4].pid] == 0


def test_impostore_cambia_ogni_partita(P):
    host, reg, ps = setup(P, 4)
    ctl(P, reg, "setup", id="impostore", opts={"rounds": 8, "discussione": 0})
    ctl(P, reg, "next")
    g = P.game
    seen = [g.imps[0]]
    for r in range(2, 9):
        g.round = r
        g.next_round()
        assert g.imps[0] != seen[-1]
        seen.append(g.imps[0])
    assert len(set(seen[:4])) == 4          # nei primi 4 giri tocca a tutti


def test_classifica_modificabile(P):
    host, reg, ps = setup(P, 3)
    a, b, c = (x.pid for x in ps)
    P.scores["quiz"][a] = 300
    P.scores["giochi"][b] = 120
    assert P.handle(reg, {"t": "score", "op": "add", "pid": a, "v": -50})["t"] == "ok"
    assert P._evening_total(a) == 250
    P.handle(reg, {"t": "score", "op": "set", "pid": b, "v": 1000})
    assert P._evening_total(b) == 1000
    P.handle(reg, {"t": "score", "op": "add", "pid": c, "v": 10})
    board = {r["id"]: r["points"] for r in P.view(reg)["staff"]["classifica"]}
    assert board == {a: 250, b: 1000, c: 10}
    P.handle(reg, {"t": "score", "op": "remove", "pid": b})
    assert b not in {r["id"] for r in P.evening_board()}
    r = P.handle(ps[0], {"t": "score", "op": "set", "pid": a, "v": 9999})
    assert r["t"] == "error" and P._evening_total(a) == 250          # gli ospiti no
    P.handle(reg, {"t": "reset_scores", "kind": "tutto"})
    assert P.evening_board() == []


def test_musica_riordina_e_riprova(P):
    host, reg, ps = setup(P, 1)
    reg.last_action = 0
    r = P.handle(reg, {"t": "gmusic", "a": "lib"})
    q = [t["tid"] for t in P.gmusic.queue]
    assert len(q) >= 3, r
    reg.last_action = 0
    P.handle(reg, {"t": "gmusic", "a": "move", "tid": q[2], "dir": -1})
    assert [t["tid"] for t in P.gmusic.queue][1] == q[2]
    reg.last_action = 0
    P.handle(reg, {"t": "gmusic", "a": "next", "tid": q[-1]})
    assert [t["tid"] for t in P.gmusic.queue][1] == q[-1]
    # un download non riuscito resta in coda col motivo, e si puo' riprovare
    t = {"tid": "x1", "kind": "file", "title": "prova", "state": "err", "yt": "abcdefgh", "err": "niente internet", "path": "/nope"}
    P.gmusic.queue.append(t)
    st = P.view(reg)["staff"]["gmusic"]
    assert st["queue"][-1]["err"] == "niente internet"
    P.gmusic._kick = lambda: None
    reg.last_action = 0
    P.handle(reg, {"t": "gmusic", "a": "retry"})
    assert t["state"] == "wait" and t in P.gmusic.pending_yt


def test_testo_tempi_dal_vero_avvio(P):
    host, reg, ps = setup(P, 2)
    ctl(P, reg, "setup", id="testo", opts={"rounds": 2})
    ctl(P, reg, "next")
    g = P.game
    hv = P.view(host)["game"]
    assert hv["clip"]["seq"] == g.clip["seq"] and len(hv["ctx_t"]) == 3
    assert g.left() > g.clip["dur"] + 5                 # aspetta che l'audio parta davvero
    P.handle(host, {"t": "game", "a": "clip_started", "seq": g.clip["seq"]})
    assert g.left() <= g.clip["dur"] + 0.4
    assert g.next_clip and g.next_clip["song"]          # il pezzo dopo si prepara prima

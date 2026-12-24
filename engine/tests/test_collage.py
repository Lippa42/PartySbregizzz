"""Collage della festa: cartelle, copie adatte allo schermo, fonti, proposte degli ospiti."""
from __future__ import annotations

import shutil
import subprocess
import time

import pytest

from ksb_engine.party.collage import Collage, clean_opts, probe
from ksb_engine.party.core import Conn, Party
from ksb_engine.party.media import MediaLib

from test_party import Box, bank, guest  # noqa: F401  (fixture e aiuti condivisi)

pytestmark = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="serve ffmpeg")


def make_video(path, codec="libx264", size="320x180", rate=25, secs=4, extra=()):
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"testsrc=size={size}:rate={rate}:duration={secs}",
                    "-c:v", codec, "-pix_fmt", "yuv420p", *extra, str(path)], check=True)


def make_image(path, size=(64, 48)):
    from PIL import Image
    Image.new("RGB", size, (200, 30, 90)).save(path)


def wait_ready(col, n, kind="video", timeout=60):
    end = time.time() + timeout
    while time.time() < end:
        col.scan()
        while col._work_one():
            pass
        st = col.status()[kind]
        if sum(v["ready"] for v in st.values()) >= n:
            return st
        time.sleep(0.2)
    raise AssertionError(col.status())


def test_folder_videos_and_images_become_playable(tmp_path):
    vd, idir = tmp_path / "video", tmp_path / "foto"
    (vd / "sotto").mkdir(parents=True)
    idir.mkdir()
    make_video(vd / "buono.mp4")                                                     # H.264: va bene cosi'
    make_video(vd / "sotto" / "vecchio.avi", codec="mpeg4")                          # da convertire
    make_video(vd / "veloce.mp4", rate=60)                                           # 60 fps: da convertire
    (vd / "rotto.mp4").write_bytes(b"non sono un video")
    make_image(idir / "a.png")
    make_image(idir / "enorme.jpg", (3200, 2000))                                    # troppo grande: si rimpicciolisce
    media = MediaLib(tmp_path / "data")
    col = Collage(tmp_path / "data", media)
    col.set_dirs(str(vd), str(idir))
    st = wait_ready(col, 3)
    assert st["cartella"] == {"ready": 3, "conv": 0, "fail": 1}
    wait_ready(col, 2, "image")
    pool = col.pool("video", ["cartella"])
    assert len(pool) == 3 and all(3.5 < x["d"] < 4.5 for x in pool)
    for x in pool:                                                                   # ogni file servito e' riproducibile
        info = probe(col.file(x["id"]))
        assert info["codec"] == "h264" and info["fps"] <= 30
    imgs = col.pool("image", ["cartella"])
    assert len(imgs) == 2
    from PIL import Image
    assert max(Image.open(col.file(next(e["id"] for e in col.entries if e["name"] == "enorme"))).size) <= 2560
    assert col.pool("video", ["archivio"]) == []                                     # le fonti spente non contano
    # un file tolto dalla cartella sparisce, e con lui la sua copia
    (vd / "sotto" / "vecchio.avi").unlink()
    col.scan()
    assert len(col.pool("video", ["cartella"])) == 2
    assert len(list((col.cache).glob("*.mp4"))) == 1


def test_lowpower_caps_resolution(tmp_path):
    vd = tmp_path / "v"
    vd.mkdir()
    make_video(vd / "fullhd.mp4", size="1920x1080", secs=2)
    col = Collage(tmp_path / "data", MediaLib(tmp_path / "data"), lowpower=True)
    col.set_dirs(str(vd), "")
    wait_ready(col, 1)
    assert probe(col.file(col.pool("video", ["cartella"])[0]["id"]))["h"] == 720


def test_opts_are_cleaned():
    o = clean_opts({"every": 2, "vsrc": ["youtube", "boh"], "music": "rock", "mvol": 7})
    assert o["every"] == 5 and o["vsrc"] == ["youtube"] and o["music"] == "off" and o["mvol"] == 1.0


@pytest.fixture
def party(tmp_path, bank):  # noqa: F811
    p = Party(tmp_path, None, bank)
    yield p
    p.stop()


def regia(party):
    r = Conn(send=Box())
    party.connect(r)
    party.handle(r, {"t": "regia_login", "pin": party.pin})
    return r


def test_collage_scene_and_host_pool(party, tmp_path):
    vd = tmp_path / "vid"
    vd.mkdir()
    make_video(vd / "a.mp4")
    make_video(vd / "b.webm", codec="libvpx-vp9", extra=("-b:v", "200k"))
    party.collage.set_dirs(str(vd), "")
    wait_ready(party.collage, 2)
    r = regia(party)
    h = Conn(send=Box(), role="host")
    party.connect(h)
    party.handle(r, {"t": "scene", "vmode": "collage", "vanim": "neve", "collage": {"every": 15, "music": "basi"}})
    assert party.mode == "video"
    v = party.view(h)
    assert v["collage"]["kind"] == "video" and v["collage"]["every"] == 15 and len(v["collage"]["pool"]) == 2
    assert v["scene"]["vanim"] == "neve"
    assert "collage" not in party.view(r) or "pool" not in party.view(r).get("collage", {})
    assert party.view(r)["staff"]["cstatus"]["video"]["cartella"]["ready"] == 2
    # scegliere un video singolo torna al video normale
    party.media.items.append({"id": "m1", "kind": "video", "name": "x", "file": "x.mp4"})
    party.handle(r, {"t": "scene", "video": "m1"})
    assert party.scene["vmode"] == "singolo" and "collage" not in party.view(h)


def test_guest_video_proposal_needs_regia(party, monkeypatch):
    got = []
    monkeypatch.setattr(party.collage, "download_youtube", lambda vid, title, by=None, on_fail=None: got.append((vid, by)))
    a = guest(party, "Anna")
    r = regia(party)
    party.handle(r, {"t": "approve", "kind": "player", "id": a.pid, "ok": True})
    res = party.handle(a, {"t": "vreq", "id": "abcdefghijk", "title": "Gattini", "duration": 120})
    assert res["t"] == "ok" and got == []
    time.sleep(0.2)
    assert party.handle(a, {"t": "vreq", "id": "abcdefghijk", "title": "Gattini"})["t"] == "error"      # doppione
    time.sleep(0.2)
    assert party.handle(a, {"t": "vreq", "id": "zzzzzzzzzzz", "title": "Film", "duration": 4000})["t"] == "error"
    pend = party.view(r)["staff"]["vreqs"]
    assert len(pend) == 1
    party.handle(r, {"t": "approve", "kind": "video", "id": pend[0]["id"], "ok": True})
    assert got == [("abcdefghijk", "Anna")]
    assert party.view(a)["my_vreqs"][0]["status"] == "approved"


def test_guest_photo_waits_for_approval(party, tmp_path):
    a = guest(party, "Anna")
    r = regia(party)
    party.handle(r, {"t": "approve", "kind": "player", "id": a.pid, "ok": True})
    src = tmp_path / "f.jpg"
    make_image(src)
    item = party.media.add_file(src, "f.jpg", False, {"origin": "ospite", "by": "Anna", "pending": True})
    assert party.media.list() == [] and party.view(r)["staff"]["photo_subs"][0]["by"] == "Anna"
    party.handle(r, {"t": "approve", "kind": "photo", "id": item["id"], "ok": True})
    assert party.media.list()[0]["origin"] == "ospite"
    party.collage.scan()
    assert len(party.collage.pool("image", ["ospiti"])) == 1 and party.collage.pool("image", ["archivio"]) == []


def test_regia_hides_and_deletes_collage_images(party, tmp_path):
    idir = tmp_path / "foto"
    idir.mkdir()
    make_image(idir / "pc1.png")
    make_image(idir / "pc2.png", (50, 40))
    party.collage.set_dirs("", str(idir))
    src = tmp_path / "g.jpg"
    make_image(src, (70, 30))
    party.media.add_file(src, "g.jpg", False, {"origin": "ospite", "by": "Anna"})
    wait_ready(party.collage, 3, "image")
    r = regia(party)
    srcs = ["cartella", "archivio", "ospiti"]
    items = party.handle(r, {"t": "clist", "kind": "image"})["items"]
    assert len(items) == 3 and all(x["on"] for x in items)
    guest_it = next(x for x in items if x["src"] == "ospiti")
    assert guest_it["by"] == "Anna" and guest_it["del"] and items[0] is not None
    pc = [x for x in items if x["src"] == "cartella"]
    assert not any(x["del"] for x in pc)
    # miniatura per il telefono
    assert party.collage.thumb(pc[0]["id"]).exists()
    # togliere dal giro (resta nell'elenco, spento)
    party.handle(r, {"t": "cshow", "ids": [pc[0]["id"]], "on": False})
    assert len(party.collage.pool("image", srcs)) == 2
    assert not next(x for x in party.handle(r, {"t": "clist", "kind": "image"})["items"] if x["id"] == pc[0]["id"])["on"]
    # resta tolta anche dopo un riavvio
    col2 = Collage(party.collage.data_dir, party.media)
    assert pc[0]["id"] in col2.cfg["hidden"]
    # una foto nuova entra da sola
    make_image(idir / "nuova.png", (33, 33))
    wait_ready(party.collage, 4, "image")
    assert len(party.collage.pool("image", srcs)) == 3
    # rimetterla
    party.handle(r, {"t": "cshow", "ids": [pc[0]["id"]], "on": True})
    assert len(party.collage.pool("image", srcs)) == 4
    # eliminare: la foto dell'ospite sparisce davvero, quella del PC si toglie solo dal giro
    res = party.handle(r, {"t": "cdel", "ids": [guest_it["id"], pc[1]["id"]]})
    assert "1 eliminata" in res["msg"] and "cartella del PC" in res["msg"]
    assert party.media.list() == [] and (idir / "pc2.png").exists()
    party.collage.scan()
    left = party.handle(r, {"t": "clist", "kind": "image"})["items"]
    assert len(left) == 3 and sum(x["on"] for x in left) == 2
    # solo la regia
    a = guest(party, "Bea")
    assert party.handle(a, {"t": "cshow", "ids": [pc[0]["id"]], "on": False})["t"] == "error"

"""API HTTP locale usata dall'interfaccia Electron (solo 127.0.0.1).

Se e' impostata la variabile KSB_TOKEN, ogni richiesta deve avere l'header
`X-KSB-Token` uguale (o `?token=` per i file audio/video): Electron genera il
token all'avvio e lo passa al motore, cosi' altri programmi non possono usarlo.
"""
from __future__ import annotations

import zipfile
import asyncio
import logging
import os
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel

from . import __version__, config
from .library import SONG_FILES
from .pipeline import Engine

log = logging.getLogger("ksb.server")

MEDIA_TYPES = {".ogg": "audio/ogg", ".mp4": "video/mp4", ".jpg": "image/jpeg", ".json": "application/json"}


class JobRequest(BaseModel):
    source: str
    id: str | None = None
    path: str | None = None
    query: str | None = None
    wish: str | None = None
    collection: str | None = None
    title: str | None = None
    artist: str | None = None
    force: bool = False


class CollectionBody(BaseModel):
    name: str | None = None
    color: str | None = None
    songs: list[str] | None = None
    add: list[str] | None = None
    remove: list[str] | None = None


class VariantBody(BaseModel):
    semitones: int = 0
    tempo: float = 1.0


class PathBody(BaseModel):
    path: str
    overwrite: bool = False


def create_app(engine: Engine | None = None) -> FastAPI:
    eng = engine or Engine()
    token = os.environ.get("KSB_TOKEN")
    from .audio import AudioController
    from .models import ModelPrefetcher
    from .media import ffmpeg as _ffmpeg_path
    try:
        ff = _ffmpeg_path()
    except Exception:
        ff = "ffmpeg"
    audio = AudioController(ff)
    prefetch = ModelPrefetcher(eng.settings)
    from .party.guest import PartyService, ws_session
    party_svc = PartyService(eng, int(eng.settings.get("party_port", 47900)))
    party_svc.wifi = eng.settings.get("party_wifi") or {}
    party_svc.lan_choice = str(eng.settings.get("party_lan_ip") or "")
    app_state = {"party": party_svc}

    @asynccontextmanager
    async def lifespan(_app):
        eng.start()
        if eng.settings.get("party_autostart", True):
            party_svc.start()
            if eng.settings.get("party_internet"):
                party_svc.set_internet(True, eng.settings.get("party_via") or "cloudflare")
        yield
        eng.stop()
        audio.shutdown()
        party_svc.shutdown()

    app = FastAPI(title="KaraSbregizz engine", version=__version__, lifespan=lifespan)
    app.state.engine = eng
    app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

    @app.middleware("http")
    async def auth(request: Request, call_next):
        if token and request.method != "OPTIONS":
            given = request.headers.get("x-ksb-token") or request.query_params.get("token")
            if given != token:
                return JSONResponse({"detail": "token non valido"}, status_code=401)
        return await call_next(request)

    # ---------------------------------------------------------------- festa
    party = party_svc.party
    bank = party_svc.bank

    @app.websocket("/party/ws")
    async def party_ws(websocket: WebSocket, token: str = ""):
        if os.environ.get("KSB_TOKEN") and token != os.environ.get("KSB_TOKEN"):
            await websocket.close(code=4401)
            return
        await ws_session(websocket, party, "host")

    @app.get("/party/info")
    def party_info():
        return dict(party_svc.info(), internet=bool(eng.settings.get("party_internet")))

    @app.post("/party/internet")
    def party_internet(body: dict):
        on = bool(body.get("on"))
        via = body.get("via") if body.get("via") in party_svc.links else "cloudflare"
        eng.settings = config.save_settings({"party_internet": on, **({"party_via": via} if on else {})})
        if on:
            party_svc.set_internet(True, via)
        else:
            party_svc.go_offline()
        return party_svc.info()

    @app.post("/party/relay")
    def party_relay_setup(body: dict):
        """crea lo smistatore nell'account Cloudflare dell'utente (il token non viene salvato)"""
        from .party.relay_setup import CfError, deploy
        try:
            conf = deploy(str(body.get("token") or ""))
        except CfError as e:
            raise HTTPException(400, str(e)) from e
        eng.settings = config.save_settings({"party_relay": conf, "party_internet": True, "party_via": "smistatore"})
        party_svc.set_internet(True, "smistatore")
        return party_svc.info()

    @app.get("/party/relay/links")
    def party_relay_links():
        from .party.relay_setup import SIGNUP, TOKEN_URL
        return {"signup": SIGNUP, "token": TOKEN_URL}

    @app.post("/party/wifi")
    def party_wifi(body: dict):
        """rete degli ospiti per la modalita' offline, e su quale rete sta il PC"""
        ch = {}
        if "ssid" in body:
            party_svc.wifi = ch["party_wifi"] = {"ssid": str(body.get("ssid") or "").strip()[:32], "pass": str(body.get("pass") or "")[:63]}
        if "ip" in body:
            party_svc.lan_choice = ch["party_lan_ip"] = str(body.get("ip") or "")
        eng.settings = config.save_settings(ch)
        return party_svc.info()

    @app.post("/party/new_room")
    def party_new_room():
        party_svc.new_room()
        return party_svc.info()

    @app.get("/party/qr.svg")
    def party_qr(which: str = "lan"):
        import qrcode
        import qrcode.image.svg
        info = party_svc.info()
        url = info["net_url"] if which == "net" else info["lan_url"]
        if which == "wifi":
            from .party.guest import wifi_qr
            url = wifi_qr(info["wifi"]["ssid"], info["wifi"]["pass"]) if info["wifi"]["ssid"] else None
        if not url:
            raise HTTPException(404, "indirizzo non disponibile")
        img = qrcode.make(url, image_factory=qrcode.image.svg.SvgPathFillImage, box_size=12, border=2)
        from fastapi.responses import Response
        return Response(img.to_string(encoding="unicode"), media_type="image/svg+xml",
                        headers={"Cache-Control": "no-store"})

    @app.get("/party/media")
    def party_media_list():
        return party.media.list()

    @app.post("/party/media/add")
    def party_media_add(body: dict):
        added, errors = [], []
        for p in (body.get("paths") or [])[:50]:
            try:
                added.append(party.media.add_file(Path(p)))
            except (ValueError, OSError) as e:
                errors.append(f"{Path(p).name}: {e}")
        party.dirty = True
        return {"added": added, "errors": errors}

    @app.post("/party/media/upload")
    async def party_media_upload(request: Request):
        """File scelto nell'app (anche video grandi): arriva a pezzi e finisce nell'archivio della festa."""
        import secrets as _s
        from urllib.parse import unquote
        from .party.media import MAX_BYTES as MB, kind_of
        name = unquote(request.headers.get("x-name") or "")[:120] or "file"
        kind = kind_of(name)
        if not kind:
            raise HTTPException(400, "Tipo di file non supportato: immagini, video (mp4, mov, webm) o suoni (mp3, wav…)")
        tmp = party.media.dir / f".upload-{_s.token_hex(4)}"
        size = 0
        try:
            with open(tmp, "wb") as f:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > MB[kind]:
                        raise HTTPException(413, f"File troppo grande (massimo {MB[kind] // 1024 ** 2} MB)")
                    f.write(chunk)
            item = await asyncio.to_thread(party.media.add_file, tmp, name, True)
        except ValueError as e:
            raise HTTPException(400, str(e))
        finally:
            tmp.unlink(missing_ok=True)
        party.dirty = True
        return item

    @app.delete("/party/media/{mid}")
    def party_media_del(mid: str):
        from .party.core import Conn
        party.handle(Conn(send=lambda m: None, role="host"), {"t": "media_del", "id": mid})
        return {"ok": True}

    @app.get("/party/media/{mid}/file")
    def party_media_file(mid: str):
        p = party.media.path(mid)
        if not p or not p.exists():
            raise HTTPException(404, "non trovato")
        return FileResponse(p)

    # ------------------------------------------------------------ collage (video e immagini che cambiano da soli)
    @app.get("/party/collage")
    def party_collage():
        return dict(party.collage.status(), opts=party.collage.opts)

    @app.post("/party/collage/dirs")
    def party_collage_dirs(body: dict):
        for k in ("video_dir", "image_dir"):
            if body.get(k) and not Path(body[k]).is_dir():
                raise HTTPException(400, "Cartella non trovata")
        party.collage.set_dirs(body.get("video_dir"), body.get("image_dir"))
        party.dirty = True
        return party.collage.status()

    @app.post("/party/collage/rescan")
    def party_collage_rescan():
        party.collage.rescan()
        return {"ok": True}

    @app.get("/party/collage/file/{eid}")
    def party_collage_file(eid: str):
        p = party.collage.file(eid)
        if not p or not p.exists():
            raise HTTPException(404, "non trovato")
        return FileResponse(p, headers={"Cache-Control": "private, max-age=3600"})

    @app.get("/party/gmusic/file/{tid}")
    def party_gmusic_file(tid: str):
        p = party.gmusic.file(tid)
        if not p or not p.exists():
            raise HTTPException(404, "non trovato")
        return FileResponse(p, headers={"Cache-Control": "private, max-age=3600"})

    @app.post("/party/gmusic/folder")
    def party_gmusic_folder(body: dict):
        party.gmusic.folder = str(body.get("folder") or "").strip()
        party.gmusic._save()
        return {"folder": party.gmusic.folder}

    @app.get("/party/media/{mid}/thumb")
    def party_media_thumb(mid: str):
        p = party.media.thumb(mid) or party.media.path(mid)
        if not p or not p.exists():
            raise HTTPException(404, "non trovato")
        return FileResponse(p)

    @app.get("/party/img/{img_id}")
    def party_img(img_id: str):
        if not all(ch in "0123456789abcdef" for ch in img_id):
            raise HTTPException(400, "id non valido")
        p = party.img_dir / f"{img_id}.jpg"
        if not p.exists():
            raise HTTPException(404, "immagine non trovata")
        return FileResponse(p, media_type="image/jpeg")

    @app.post("/party/image")
    async def party_upload(request: Request):
        """Immagine caricata dal PC della regia (va subito tra quelle approvate)."""
        from .party.core import Conn
        from .party.images import process_upload
        data = await request.body()
        answer = request.headers.get("x-answer", "")
        from urllib.parse import unquote
        try:
            img_id = process_upload(data, party.img_dir)
            party.add_image(Conn(send=lambda m: None, role="host"), img_id, unquote(answer) or "?")
        except ValueError as e:
            raise HTTPException(400, str(e))
        return {"ok": True}

    # ---------------------------------------------------------------- scaletta condivisa
    @app.get("/setlist")
    def get_setlist():
        return party.setlist

    @app.put("/setlist")
    def put_setlist(items: list[dict]):
        return party.setlist_set(items)

    @app.post("/setlist/add")
    def add_setlist(item: dict):
        return party.setlist_add({k: item.get(k) for k in ("id", "title", "artist", "thumb")} | {"by": item.get("by")})

    @app.post("/setlist/played")
    def played_setlist(body: dict):
        with party.lock:
            for x in party.setlist:
                if x["id"] == body.get("id") and not x.get("played"):
                    x["played"] = True
                    break
            party._save_setlist()
            party.dirty = True
        return party.setlist

    # ---------------------------------------------------------------- archivio quiz
    @app.get("/quiz/categories")
    def quiz_categories():
        return bank.categories()

    @app.get("/quiz/list")
    def quiz_list(cat: str = "", q: str = "", offset: int = 0, limit: int = 50, flagged: bool = False):
        return bank.list(cat or None, q, offset, min(200, limit), flagged)

    @app.post("/quiz/question")
    def quiz_save(body: dict):
        try:
            return bank.save_question(body)
        except ValueError as e:
            raise HTTPException(400, str(e))

    @app.delete("/quiz/question/{bid}")
    def quiz_delete(bid: str):
        bank.delete_question(bid)
        return {"ok": True}

    @app.post("/quiz/category")
    def quiz_cat_add(body: dict):
        return bank.add_category(body.get("name", ""), body.get("icon", "❓"))

    @app.patch("/quiz/category/{cid}")
    def quiz_cat_edit(cid: str, body: dict):
        try:
            bank.update_category(cid, body.get("name"), body.get("icon"))
        except KeyError as e:
            raise HTTPException(400, str(e))
        return {"ok": True}

    @app.delete("/quiz/category/{cid}")
    def quiz_cat_del(cid: str):
        try:
            bank.delete_category(cid)
        except KeyError as e:
            raise HTTPException(400, str(e))
        return {"ok": True}

    @app.post("/quiz/import")
    def quiz_import(body: PathBody):
        import json as _json
        try:
            data = _json.loads(Path(body.path).read_text(encoding="utf-8"))
        except (OSError, ValueError) as e:
            raise HTTPException(400, f"File non valido: {e}")
        sets = data if isinstance(data, list) else [data]
        return {"imported": sum(bank.import_json(d) for d in sets)}

    # ---------------------------------------------------------------- stato
    @app.get("/health")
    def health():
        return {"ok": True, "version": __version__}

    @app.get("/info")
    def info():
        return {"version": __version__, "data_dir": str(config.data_dir()),
                "library_dir": str(eng.library.root), "song_count": len(eng.library.list())}

    @app.get("/hardware")
    def hw():
        return eng.hw.to_dict()

    @app.get("/settings")
    def get_settings():
        return eng.settings

    @app.patch("/settings")
    def patch_settings(changes: dict):
        eng.settings = config.save_settings(changes)
        return eng.settings

    # ---------------------------------------------------------------- ricerca
    @app.get("/search")
    def search(q: str, limit: int = 12):
        if not q.strip():
            return []
        try:
            results = eng.sources.youtube_search(q, limit=min(max(limit, 1), 30))
        except Exception as e:
            raise HTTPException(502, f"Ricerca YouTube non riuscita: {e}")
        for r in results:  # segna quelli gia' pronti in libreria
            r["in_library"] = eng.library.exists("yt-" + r["id"])
        return results

    @app.get("/preview/{video_id}")
    def preview(video_id: str, request: Request):
        """Anteprima audio di un risultato YouTube, passando dal motore (supporta il seek)."""
        import re

        import requests
        from fastapi.responses import StreamingResponse
        if not re.fullmatch(r"[A-Za-z0-9_-]{6,20}", video_id):
            raise HTTPException(400, "id non valido")
        try:
            info = eng.sources.youtube_stream(video_id)
        except Exception as e:
            raise HTTPException(502, f"Anteprima non disponibile: {e}")
        headers = dict(info["headers"])
        rng = request.headers.get("range")
        if rng:
            headers["Range"] = rng
        up = requests.get(info["url"], headers=headers, stream=True, timeout=15)
        if up.status_code >= 400:
            eng.sources._stream_cache.pop(video_id, None)
            raise HTTPException(502, f"YouTube ha risposto {up.status_code}")
        out_headers = {"Accept-Ranges": "bytes"}
        for h in ("Content-Length", "Content-Range"):
            if h in up.headers:
                out_headers[h] = up.headers[h]
        return StreamingResponse(up.iter_content(64 * 1024), status_code=up.status_code,
                                 media_type=info["mime"], headers=out_headers,
                                 background=None)

    # ---------------------------------------------------------------- lavori
    @app.post("/jobs")
    def submit(req: JobRequest):
        try:
            return eng.submit(req.model_dump(exclude_none=True)).public()
        except ValueError as e:
            raise HTTPException(400, str(e))

    @app.get("/jobs")
    def jobs():
        return eng.jobs()

    @app.get("/jobs/{job_id}")
    def job(job_id: str):
        j = eng.job(job_id)
        if not j:
            raise HTTPException(404, "lavoro non trovato")
        return j.public()

    @app.delete("/jobs/{job_id}")
    def cancel(job_id: str):
        return {"cancelled": eng.cancel(job_id)}

    # ---------------------------------------------------------------- libreria
    @app.get("/library")
    def library():
        return eng.library.list()

    @app.get("/library/{song_id}")
    def song(song_id: str):
        try:
            meta = eng.library.get_meta(song_id)
        except ValueError:
            raise HTTPException(400, "id non valido")
        if not meta:
            raise HTTPException(404, "brano non trovato")
        meta = dict(meta, files=[f for f in SONG_FILES if (eng.library.song_dir(song_id) / f).exists()])
        return {"meta": meta,
                "lyrics": eng.library.read_json(song_id, "lyrics.json"),
                "analysis": eng.library.read_json(song_id, "analysis.json")}

    @app.get("/library/{song_id}/files/{name}")
    def song_file(song_id: str, name: str):
        try:
            p = eng.library.file_path(song_id, name)
        except ValueError:
            raise HTTPException(400, "id non valido")
        if not p:
            raise HTTPException(404, "file non trovato")
        return FileResponse(p, media_type=MEDIA_TYPES.get(p.suffix, "application/octet-stream"))

    @app.get("/library/{song_id}/clip")
    def song_clip(song_id: str, start: float = 0.0, dur: float = 15.0, voice: int = 0):
        """Solo il pezzo che serve ai giochi, gia' mixato (base + voce), in WAV: si decodifica in un
        attimo. Prima il PC scaricava e decodificava i due brani interi (anche 2-3 s sul Mac) e la
        canzone partiva in ritardo rispetto alla domanda."""
        import subprocess
        from fastapi.responses import Response
        try:
            inst = eng.library.file_path(song_id, "instrumental.ogg")
            voc = eng.library.file_path(song_id, "vocals.ogg") if voice else None
        except ValueError:
            raise HTTPException(400, "id non valido")
        if not inst:
            raise HTTPException(404, "base non trovata")
        ff = config.find_binary("ffmpeg")
        if not ff:
            raise HTTPException(500, "ffmpeg non trovato")
        st, du = f"{max(0.0, start):.3f}", f"{max(0.3, min(120.0, dur)):.3f}"
        args = [ff, "-v", "error", "-ss", st, "-t", du, "-i", str(inst)]
        if voc:
            args += ["-ss", st, "-t", du, "-i", str(voc), "-filter_complex", "amix=inputs=2:duration=longest:normalize=0"]
        args += ["-ac", "2", "-ar", "44100", "-f", "wav", "-"]
        r = subprocess.run(args, capture_output=True, timeout=30,
                           creationflags=0x08000000 if os.name == "nt" else 0)
        if r.returncode != 0 or len(r.stdout) < 100:
            raise HTTPException(500, "taglio non riuscito")
        return Response(r.stdout, media_type="audio/wav", headers={"Cache-Control": "private, max-age=600"})

    def _variant_dir(song_id: str) -> Path:
        eng.library.song_dir(song_id)  # valida l'id
        return config.data_dir() / "cache" / "variants" / song_id

    @app.post("/library/{song_id}/variant")
    def make_variant(song_id: str, body: VariantBody):
        from . import variants
        if not eng.library.exists(song_id):
            raise HTTPException(404, "brano non pronto")
        if body.semitones == 0 and abs(body.tempo - 1.0) < 0.005:
            return {"key": "original", "semitones": 0, "tempo": 1.0}
        try:
            return variants.render(eng.library.song_dir(song_id), _variant_dir(song_id),
                                   body.semitones, body.tempo,
                                   int(eng.settings.get("audio_bitrate_kbps", 160)))
        except Exception as e:
            raise HTTPException(500, f"Variante non riuscita: {e}")

    @app.get("/library/{song_id}/variant/{key}/{stem}")
    def variant_file(song_id: str, key: str, stem: str):
        import re
        if stem not in ("instrumental.ogg", "vocals.ogg") or not re.fullmatch(r"[a-z0-9_.]+", key):
            raise HTTPException(400, "richiesta non valida")
        p = _variant_dir(song_id) / key / stem
        if not p.exists():
            raise HTTPException(404, "variante non trovata")
        return FileResponse(p, media_type="audio/ogg")

    @app.delete("/library/{song_id}")
    def delete_song(song_id: str):
        import shutil
        shutil.rmtree(_variant_dir(song_id), ignore_errors=True)
        return {"deleted": eng.library.delete(song_id)}

    @app.post("/library/{song_id}/export")
    def export_song(song_id: str, body: PathBody):
        try:
            return {"path": str(eng.library.export_package(song_id, Path(body.path)))}
        except FileNotFoundError:
            raise HTTPException(404, "brano non pronto")

    @app.post("/library/import")
    def import_song(body: PathBody):
        eng.library.touch()
        try:
            if body.path.lower().endswith(".ksbc"):
                r = eng.library.import_collection(Path(body.path), body.overwrite)
                return {"ids": r["songs"], "collection": r["collection"]}
            return {"ids": [eng.library.import_package(Path(body.path), body.overwrite)]}
        except zipfile.BadZipFile:
            raise HTTPException(400, "File danneggiato o incompleto: riesportalo e ricopialo")
        except (ValueError, OSError, KeyError) as e:
            raise HTTPException(400, str(e))
        finally:
            eng.library.touch()

    @app.get("/library/{song_id}/key")
    def song_key(song_id: str):
        return _song_key(song_id)

    class Melodies:
        """Melodia della voce originale per l'autotune. I brani nuovi la hanno gia' dalla preparazione;
        per quelli vecchi si calcola qui, in sottofondo, un brano alla volta (pochi secondi l'uno)."""

        def __init__(self):
            self.urgent: list[str] = []
            self.done: set[str] = set()
            self.ev = threading.Event()
            threading.Thread(target=self.loop, daemon=True, name="ksb-melodie").start()

        def want(self, sid):
            if sid not in self.urgent:
                self.urgent.insert(0, sid)
            self.ev.set()

        def missing(self):
            # i brani gia' controllati non si rileggono (con 1000 brani sarebbero ~50 MB ogni minuto)
            for m in eng.library.list():
                sid = m.get("id")
                if sid and sid not in self.done and "vocals.ogg" in m.get("files", []):
                    an = eng.library.read_json(sid, "analysis.json") or {}
                    if an and "melody" not in an:
                        return sid
                    if an:
                        self.done.add(sid)
            return None

        def compute(self, sid):
            from .analysis import melody_of_file
            p = eng.library.file_path(sid, "vocals.ogg")
            an = eng.library.read_json(sid, "analysis.json") or {}
            if not p or not an or "melody" in an:
                return
            try:
                an["melody"] = melody_of_file(p)
            except Exception as e:
                log.warning("melodia di %s non calcolata: %s", sid, e)
                an["melody"] = {"v": 1, "m": [], "error": str(e)[:200]}
            eng.library.write_json(sid, "analysis.json", an)
            # se quel brano e' aperto adesso, l'autotune la usa subito
            if eng_state.get("song") == sid and an["melody"].get("m"):
                try:
                    _acall("mic", {"melody": an["melody"]["m"], "melody_hop": an["melody"].get("hop", 0.02)})
                except Exception:
                    pass

        def loop(self):
            time.sleep(20)                  # lascia partire tutto il resto
            while True:
                try:
                    sid = self.urgent.pop(0) if self.urgent else None
                    if not sid:
                        busy = any(j.get("status") in ("queued", "running") for j in eng.jobs())
                        sid = None if busy else self.missing()
                    if sid:
                        self.compute(sid)
                        time.sleep(1.0)
                        continue
                except Exception:
                    log.exception("melodie")
                self.ev.wait(60)
                self.ev.clear()

    eng_state: dict = {}
    melodies = Melodies()

    def _song_key(song_id: str) -> dict:
        an = eng.library.read_json(song_id, "analysis.json") or {}
        if an.get("key") and an["key"].get("v") == 2:
            return an["key"]
        from .analysis import key_of_file
        p = eng.library.file_path(song_id, "instrumental.ogg")
        if not p:
            raise HTTPException(404, "brano non trovato")
        key = {**key_of_file(p, vocals_path=eng.library.file_path(song_id, "vocals.ogg")), "v": 2}
        if an:
            an["key"] = key
            eng.library.write_json(song_id, "analysis.json", an)
        return key

    # ---------------------------------------------------------------- collezioni
    # ---------------------------------------------------------------- canzoni consigliate
    @app.get("/wishlist")
    def wishlist():
        return eng.wishlist.listing(eng.library, eng.jobs())

    @app.post("/wishlist/prepare")
    def wishlist_prepare(body: dict):
        """{"keys": [...]} oppure {"list": "solo"|"duetti"|"all"}: mette in coda quelle non ancora pronte."""
        lst = eng.wishlist.listing(eng.library, eng.jobs())["songs"]
        keys = set(body.get("keys") or [])
        which = body.get("list")
        todo = [x for x in lst if x["status"] in ("todo", "error")
                and ((x["key"] in keys) or (which == "all") or (which and x["list"] == which))]
        jobs = [eng.submit(eng.wishlist.request_for(x["key"])).id for x in todo]
        return {"queued": len(jobs)}

    @app.get("/collections")
    def collections():
        return eng.library.collections()

    @app.post("/collections")
    def create_collection(body: CollectionBody):
        return eng.library.collection_create(body.name or "Nuova collezione", body.color, body.songs or [])

    @app.patch("/collections/{cid}")
    def update_collection(cid: str, body: CollectionBody):
        try:
            return eng.library.collection_update(cid, body.name, body.color, body.songs, body.add, body.remove)
        except KeyError:
            raise HTTPException(404, "collezione non trovata")

    @app.delete("/collections/{cid}")
    def delete_collection(cid: str):
        return {"deleted": eng.library.collection_delete(cid)}

    @app.post("/library/export_all")
    def export_library(body: PathBody):
        try:
            return {"path": str(eng.library.export_library(Path(body.path)))}
        except OSError as e:
            raise HTTPException(400, str(e))

    @app.post("/collections/{cid}/export")
    def export_collection(cid: str, body: PathBody):
        try:
            return {"path": str(eng.library.export_collection(cid, Path(body.path)))}
        except KeyError:
            raise HTTPException(404, "collezione non trovata")

    # ---------------------------------------------------------------- modelli (versione portatile)
    @app.post("/models/prepare")
    def models_prepare(body: dict):
        profiles = [p for p in body.get("profiles", []) if p in ("qualita", "veloce", "cpu", "apple", "apple_leggero")] or ["cpu"]
        return prefetch.start(profiles)

    @app.get("/models/status")
    def models_status():
        from .models import models_size
        return dict(prefetch.status, size=models_size(), dir=str(config.models_dir()))

    # ---------------------------------------------------------------- audio nativo
    def _acall(cmd, args=None, timeout=20.0):
        try:
            return audio.call(cmd, args, timeout)
        except (RuntimeError, TimeoutError) as e:
            raise HTTPException(503, str(e))

    @app.get("/audio/devices")
    def audio_devices(refresh: bool = False):
        if refresh and audio.status().get("running"):
            _acall("close")
        return _acall("devices", {"refresh": refresh})

    @app.post("/audio/tone")
    def audio_tone():
        return _acall("tone")

    @app.get("/audio/state")
    def audio_state():
        return audio.status()

    @app.post("/audio/open")
    def audio_open(body: dict):
        return _acall("open", body, 30)

    @app.post("/audio/close")
    def audio_close():
        return _acall("close")

    @app.post("/audio/load")
    def audio_load(body: dict):
        sid = body.get("song_id", "")
        key = body.get("variant") or "original"
        if key == "original":
            inst, voc = eng.library.file_path(sid, "instrumental.ogg"), eng.library.file_path(sid, "vocals.ogg")
        else:
            import re
            if not re.fullmatch(r"[a-z0-9_.]+", key):
                raise HTTPException(400, "variante non valida")
            d = _variant_dir(sid) / key
            inst, voc = d / "instrumental.ogg", d / "vocals.ogg"
        if not inst or not voc or not Path(inst).exists() or not Path(voc).exists():
            raise HTTPException(404, "file audio non trovati")
        eng_state["song"] = sid
        return _acall("load", {"instrumental": str(inst), "vocals": str(voc),
                               "position": float(body.get("position", 0)), "play": bool(body.get("play"))}, 60)

    @app.post("/audio/transport")
    def audio_transport(body: dict):
        act = body.get("action")
        if act not in ("play", "pause", "seek", "unload"):
            raise HTTPException(400, "azione non valida")
        _acall(act, {"position": float(body.get("position", 0))})
        return audio.status()

    @app.post("/audio/gains")
    def audio_gains(body: dict):
        return _acall("gains", body)

    @app.post("/audio/mic")
    def audio_mic(body: dict):
        if body.get("song_id"):
            sid = body.pop("song_id")
            try:
                k = _song_key(sid)
                body.setdefault("key_root", k.get("root"))
                body.setdefault("key_mode", k.get("mode"))
                body.setdefault("key_conf", k.get("confidence", 1.0))
            except HTTPException:
                pass
            an = eng.library.read_json(sid, "analysis.json") or {}
            if an.get("bpm"):
                body.setdefault("bpm", float(an["bpm"]))
            mel = an.get("melody") or {}
            if mel.get("m"):
                body["melody"], body["melody_hop"] = mel["m"], mel.get("hop", 0.02)
            else:
                body["melody"] = None
                if not mel:
                    melodies.want(sid)          # brano preparato prima: la calcola adesso, in sottofondo
        return _acall("mic", body)

    @app.post("/audio/take")
    def audio_take(body: dict):
        return _acall("take", body, 20)

    @app.post("/audio/scan_inputs")
    async def audio_scan_inputs(request: Request):
        b = await request.json()
        return await asyncio.to_thread(_acall, "scan_inputs", {"ids": [int(x) for x in b.get("ids", [])][:24],
                                                               "seconds": float(b.get("seconds", 3.0))}, 20)

    @app.post("/audio/measure")
    def audio_measure(body: dict | None = None):
        return _acall("measure", {"target": (body or {}).get("target", "voice")}, 15)

    @app.get("/audio/presets")
    def audio_presets():
        from .dsp import PRESETS
        return [{"id": k, "label": v["label"], "params": v["params"]} for k, v in PRESETS.items()]

    return app

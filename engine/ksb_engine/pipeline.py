"""Orchestrazione: coda di lavori in background, un brano alla volta sulla GPU.

Fasi: sorgente -> wav -> separazione -> testo -> allineamento -> analisi -> libreria.
I componenti pesanti (separatore, Whisper) restano caricati tra un brano e l'altro.
"""
from __future__ import annotations

import logging
import shutil
import threading
import time
import traceback
import uuid
from collections import deque
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Callable

from . import __version__, align, config, hardware, media
from .library import Library, local_song_id, youtube_song_id
from .textutil import guess_language

log = logging.getLogger("ksb.pipeline")

# (fase, inizio%, fine%, etichetta)
STAGES = {
    "source":   (0, 15, "Recupero il brano"),
    "prepare":  (15, 18, "Preparo l'audio"),
    "separate": (18, 55, "Separo voce e base"),
    "lyrics":   (55, 60, "Cerco il testo"),
    "align":    (60, 85, "Sincronizzo le parole"),
    "analysis": (85, 95, "Analizzo il ritmo"),
    "save":     (95, 100, "Salvo in libreria"),
}


class Cancelled(Exception):
    pass


@dataclass
class Job:
    id: str
    request: dict
    status: str = "queued"          # queued | running | done | error | cancelled
    stage: str | None = None
    progress: float = 0.0           # 0..100
    message: str = "In coda"
    song_id: str | None = None
    error: str | None = None
    cached: bool = False
    created_at: float = field(default_factory=time.time)
    started_at: float | None = None
    finished_at: float | None = None
    timings: dict = field(default_factory=dict)
    _cancel: bool = field(default=False, repr=False)

    def public(self) -> dict:
        d = asdict(self)
        d.pop("_cancel", None)
        return d


class Engine:
    def __init__(self, library: Library | None = None, settings: dict | None = None,
                 components: dict | None = None):
        self.settings = settings or config.load_settings()
        self.library = library or Library(config.library_dir())
        self.hw = hardware.get(self.settings.get("profile", "auto"))
        self._components = components or {}     # per i test: fonti/separatore/aligner/lrclib finti
        self._jobs: dict[str, Job] = {}
        self._queue: deque[str] = deque()
        self._cv = threading.Condition()
        self._worker: threading.Thread | None = None
        self._stop = False

    # ------------------------------------------------------------------ componenti
    def _get(self, name: str, factory: Callable):
        if name not in self._components:
            self._components[name] = factory()
        return self._components[name]

    @property
    def separator(self):
        from .separation import VocalSeparator
        prof = self.hw.profile
        return self._get("separator", lambda: VocalSeparator(
            self.settings["separation_models"][prof], config.models_dir() / "separation",
            use_directml=(self.hw.directml and not self.hw.cuda)))

    @property
    def aligner(self):
        prof = self.hw.profile
        return self._get("aligner", lambda: align.Aligner(
            self.settings["whisper_models"][prof], self.hw.device, config.models_dir(),
            self.settings.get("languages", ["it", "en"])))

    @property
    def lrclib(self):
        from .lyrics import LrcLib
        return self._get("lrclib", lambda: LrcLib(self.settings.get("lrclib_url", "https://lrclib.net")))

    @property
    def sources(self):
        from . import sources
        return self._get("sources", lambda: sources)

    # ------------------------------------------------------------------ coda
    def start(self):
        if self._worker and self._worker.is_alive():
            return
        self._stop = False
        self._worker = threading.Thread(target=self._loop, name="ksb-worker", daemon=True)
        self._worker.start()

    def stop(self):
        with self._cv:
            self._stop = True
            self._cv.notify_all()

    def submit(self, request: dict) -> Job:
        """request: {"source": "youtube", "id": "..."} | {"source": "local", "path": "..."}
        opzionali: "title", "artist", "force": bool"""
        src = request.get("source")
        if src == "search" and not request.get("query"):
            raise ValueError("Manca la ricerca")
        if src == "youtube" and not request.get("id"):
            raise ValueError("Manca l'id del video YouTube")
        if src == "local" and not request.get("path"):
            raise ValueError("Manca il percorso del file")
        if src not in ("youtube", "local", "search"):
            raise ValueError(f"Sorgente non supportata: {src}")
        # stesso brano gia' in coda? restituisce quel lavoro
        for j in self._jobs.values():
            if j.status in ("queued", "running") and j.request.get("source") == src and \
               j.request.get("id") == request.get("id") and j.request.get("path") == request.get("path") and \
               j.request.get("query") == request.get("query"):
                return j
        job = Job(id=uuid.uuid4().hex[:12], request=dict(request))
        with self._cv:
            self._jobs[job.id] = job
            self._queue.append(job.id)
            self._cv.notify_all()
        return job

    @property
    def wishlist(self):
        if "wishlist" not in self._components:
            from .wishlist import Wishlist
            self._components["wishlist"] = Wishlist()
        return self._components["wishlist"]

    def _after_done(self, job: Job):
        """Canzoni consigliate: si ricorda quale brano e' venuto fuori e lo si mette nella raccolta."""
        req = job.request
        try:
            if req.get("wish") and job.song_id:
                self.wishlist.mark(req["wish"], song_id=job.song_id)
            if req.get("collection") and job.song_id:
                self.library.collection_create(req["collection"], songs=[job.song_id])
        except Exception:
            log.warning("Raccolta/consigliate non aggiornate: %s", traceback.format_exc())

    def cancel(self, job_id: str) -> bool:
        j = self._jobs.get(job_id)
        if not j or j.status not in ("queued", "running"):
            return False
        j._cancel = True
        if j.status == "queued":
            j.status, j.message = "cancelled", "Annullato"
        return True

    def jobs(self) -> list[dict]:
        return [j.public() for j in sorted(self._jobs.values(), key=lambda j: j.created_at)]

    def job(self, job_id: str) -> Job | None:
        return self._jobs.get(job_id)

    def _loop(self):
        while True:
            with self._cv:
                while not self._queue and not self._stop:
                    self._cv.wait()
                if self._stop:
                    return
                job_id = self._queue.popleft()
            job = self._jobs[job_id]
            if job.status == "cancelled":
                continue
            self.run_job(job)

    # ------------------------------------------------------------------ elaborazione
    def _stage(self, job: Job, stage: str, frac: float = 0.0, msg: str | None = None):
        if job._cancel:
            raise Cancelled()
        a, b, label = STAGES[stage]
        job.stage = stage
        job.progress = round(a + (b - a) * max(0.0, min(1.0, frac)), 1)
        job.message = msg or label

    def run_job(self, job: Job) -> Job:
        job.status, job.started_at = "running", time.time()
        req = job.request
        workdir = config.temp_dir() / job.id
        t_last = time.perf_counter()

        def tick(name: str):
            nonlocal t_last
            now = time.perf_counter()
            job.timings[name] = round(now - t_last, 2)
            t_last = now

        try:
            # ---- canzone indicata solo per titolo e artista: si cerca su YouTube la versione originale
            if req["source"] == "search":
                self._stage(job, "source", 0.0, "Cerco la canzone su YouTube")
                from .wishlist import pick_best
                found = pick_best(self.sources.youtube_search(req["query"] + " official audio", 10),
                                  req.get("title") or req["query"], req.get("artist") or "")
                if not found:
                    found = pick_best(self.sources.youtube_search(req["query"], 10),
                                      req.get("title") or req["query"], req.get("artist") or "")
                if not found:
                    raise RuntimeError("non ho trovato una versione adatta su YouTube")
                req["source"], req["id"] = "youtube", found["id"]
            # ---- id e cache
            if req["source"] == "youtube":
                song_id = youtube_song_id(req["id"])
            else:
                song_id = local_song_id(Path(req["path"]))
            job.song_id = song_id
            if self.library.exists(song_id) and not req.get("force"):
                job.cached, job.status, job.progress = True, "done", 100.0
                job.message = "Gia' in libreria"
                job.finished_at = time.time()
                self._after_done(job)
                return job
            if not self.hw.can_prepare:
                raise RuntimeError("Questo computer non prepara i brani: preparali sul PC, esportali e importali qui")

            # ---- sorgente
            self._stage(job, "source")
            if req["source"] == "youtube":
                src = self.sources.youtube_download(
                    req["id"], workdir, with_video=self.settings.get("download_video", True),
                    video_max_height=self.settings.get("video_max_height", 480),
                    progress=lambda f, m: self._stage(job, "source", f, m))
            else:
                src = self.sources.local_import(Path(req["path"]), workdir)
            title = req.get("title") or src.title
            artist = req.get("artist") or src.artist
            tick("source")

            # ---- wav
            self._stage(job, "prepare")
            wav = media.to_wav(src.audio_path, workdir / "mix.wav")
            tick("prepare")

            # ---- separazione
            self._stage(job, "separate", 0.05,
                        "Separo voce e base" + ("" if self._components.get("separator") else
                                                " (carico il modello: solo la prima volta)"))
            ins_wav, voc_wav = self.separator.separate(wav, workdir / "stems")
            tick("separate")

            # ---- testo
            self._stage(job, "lyrics")
            lyr = None
            try:
                lyr = self.lrclib.find(artist, title, src.duration)
            except Exception as e:
                log.warning("Ricerca testo non riuscita: %s", e)
            tick("lyrics")

            # ---- allineamento / trascrizione
            self._stage(job, "align")
            languages = self.settings.get("languages", ["it", "en"])
            sync_info: dict = {}
            if lyr:
                language = guess_language(" ".join(lyr.lines), languages) or languages[0]
                try:
                    lines = self.aligner.align(voc_wav, lyr.lines, language)
                    if lyr.synced:
                        lines, sync_info = align.reconcile_with_lrc(lines, lyr.synced, src.duration)
                    else:
                        sync_info = {"mode": "aligned"}
                    lyrics_source = lyr.source
                except Cancelled:
                    raise
                except Exception as e:
                    log.warning("Allineamento fallito (%s), ripiego", e)
                    if lyr.synced:
                        lines = align.lines_from_lrc(lyr.synced, src.duration)
                        sync_info = {"mode": "lrc", "error": str(e)}
                        lyrics_source = lyr.source
                    else:
                        self._stage(job, "align", 0.3, "Trascrivo la voce")
                        lines = self.aligner.transcribe(voc_wav, language)
                        sync_info = {"mode": "transcribed", "error": str(e)}
                        lyrics_source = "transcription"
            else:
                self._stage(job, "align", 0.1, "Testo non trovato: trascrivo la voce")
                language = self.aligner.detect_language(voc_wav)
                lines = self.aligner.transcribe(voc_wav, language)
                sync_info = {"mode": "transcribed"}
                lyrics_source = "transcription"
            lines = align.split_long_lines(align.finalize(lines))
            tick("align")

            # ---- analisi ritmo
            self._stage(job, "analysis")
            from .analysis import analyze
            analysis = analyze(ins_wav, fps=int(self.settings.get("analysis_fps", 30)))
            try:
                from .analysis import melody_of_file
                analysis["melody"] = melody_of_file(voc_wav)      # per l'autotune: la nota "giusta" istante per istante
            except Exception as e:
                log.warning("melodia non calcolata: %s", e)
            tick("analysis")

            # ---- salvataggio
            self._stage(job, "save")
            if req.get("force"):
                self.library.delete(song_id)
            d = self.library.song_dir(song_id)
            d.mkdir(parents=True, exist_ok=True)
            kbps = int(self.settings.get("audio_bitrate_kbps", 160))
            media.to_opus(ins_wav, d / "instrumental.ogg", kbps)
            media.to_opus(voc_wav, d / "vocals.ogg", kbps)
            if src.video_path and Path(src.video_path).exists():
                shutil.move(str(src.video_path), d / "video.mp4")
            if src.cover_path and Path(src.cover_path).exists():
                shutil.move(str(src.cover_path), d / "cover.jpg")
            self.library.write_json(song_id, "lyrics.json", {
                "version": 1, "language": language, "source": lyrics_source,
                "lrclib_id": getattr(lyr, "lrclib_id", None), "sync": sync_info, "lines": lines})
            self.library.write_json(song_id, "analysis.json", analysis)
            tick("save")
            self.library.write_meta(song_id, {
                "status": "ready", "title": title, "artist": artist,
                "duration": round(src.duration, 2), "source": src.source,
                "language": language, "lyrics_source": lyrics_source,
                "sync_mode": sync_info.get("mode"), "line_count": len(lines),
                "bpm": analysis.get("bpm"), "engine_version": __version__,
                "profile": self.hw.profile, "timings": job.timings,
            })
            job.status, job.progress, job.message = "done", 100.0, "Pronto!"
            self._after_done(job)
        except Cancelled:
            job.status, job.message = "cancelled", "Annullato"
        except Exception as e:
            log.error("Lavoro %s fallito: %s", job.id, traceback.format_exc())
            job.status, job.error = "error", f"{type(e).__name__}: {e}"
            job.message = "Errore durante l'elaborazione"
            if req.get("wish"):
                self.wishlist.mark(req["wish"], error=str(e))
        finally:
            job.finished_at = time.time()
            shutil.rmtree(workdir, ignore_errors=True)
        return job

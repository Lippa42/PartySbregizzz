"""Sorgenti audio: ricerca e download da YouTube (yt-dlp), import di file locali."""
from __future__ import annotations

import shutil
from dataclasses import dataclass
import os
from pathlib import Path
from typing import Callable

from . import media
from .config import find_binary
from .textutil import split_artist_title

ProgressFn = Callable[[float, str], None]

AUDIO_EXT = {".mp3", ".m4a", ".aac", ".flac", ".wav", ".ogg", ".opus", ".wma", ".webm", ".mp4", ".mkv"}


@dataclass
class SourceResult:
    audio_path: Path            # audio originale scaricato/copiato (temporaneo)
    title: str
    artist: str | None
    duration: float
    video_path: Path | None = None
    cover_path: Path | None = None
    source: dict | None = None  # info sull'origine (tipo, id, url, file)


# --------------------------------------------------------------------------- YouTube

def _ydl_base_opts() -> dict:
    opts = {"quiet": True, "no_warnings": True, "noprogress": True}
    # YouTube vuole un motore JavaScript: deno (installato coi componenti) e, come riserva, il Node
    # che c'e' dentro l'app (utile sui Mac vecchi dove deno recente non parte)
    node = os.environ.get("KSB_NODE_BIN")
    if node and Path(node).exists():
        opts["js_runtimes"] = {"deno": {}, "node": {"path": node}}
    ff = find_binary("ffmpeg")
    if ff:
        opts["ffmpeg_location"] = str(Path(ff).parent)
    return opts


_search_cache: dict[tuple, tuple[float, list]] = {}


def youtube_search(query: str, limit: int = 12) -> list[dict]:
    """Ricerca su YouTube senza chiave API (risultati tenuti 10 minuti)."""
    import time
    key = (query.strip().lower(), int(limit))
    hit = _search_cache.get(key)
    if hit and time.time() - hit[0] < 600:
        return [dict(r) for r in hit[1]]
    res = _youtube_search(query, limit)
    if res:
        _search_cache[key] = (time.time(), res)
        while len(_search_cache) > 60:
            _search_cache.pop(next(iter(_search_cache)))
    return [dict(r) for r in res]


def _youtube_search(query: str, limit: int = 12) -> list[dict]:
    import yt_dlp

    opts = _ydl_base_opts() | {"extract_flat": "in_playlist", "skip_download": True}
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(f"ytsearch{int(limit)}:{query}", download=False)
    results = []
    for e in (info or {}).get("entries") or []:
        if not e or not e.get("id"):
            continue
        artist, title = split_artist_title(e.get("title") or "", e.get("channel") or e.get("uploader"))
        thumbs = e.get("thumbnails") or []
        results.append({
            "id": e["id"],
            "url": e.get("url") or f"https://www.youtube.com/watch?v={e['id']}",
            "title": e.get("title"),
            "guess_artist": artist,
            "guess_title": title,
            "channel": e.get("channel") or e.get("uploader"),
            "duration": e.get("duration"),
            "thumbnail": (thumbs[-1]["url"] if thumbs else f"https://i.ytimg.com/vi/{e['id']}/hqdefault.jpg"),
        })
    return results


_stream_cache: dict[str, tuple[float, dict]] = {}


def youtube_stream(video_id: str) -> dict:
    """URL diretto dell'audio per l'anteprima (senza scaricare). Valido qualche ora: cache 30 min."""
    import time
    import yt_dlp

    hit = _stream_cache.get(video_id)
    if hit and time.time() - hit[0] < 1800:
        return hit[1]
    opts = _ydl_base_opts() | {"format": "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio",
                               "skip_download": True, "noplaylist": True}
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
    fmt = info.get("requested_formats", [info])[0] if info.get("requested_formats") else info
    ext = fmt.get("ext") or info.get("ext") or "m4a"
    data = {"url": fmt.get("url") or info["url"],
            "headers": dict(fmt.get("http_headers") or info.get("http_headers") or {}),
            "mime": "audio/mp4" if ext == "m4a" else "audio/webm",
            "duration": info.get("duration")}
    _stream_cache[video_id] = (time.time(), data)
    return data


def youtube_download(video_id: str, workdir: Path, with_video: bool = True,
                     video_max_height: int = 480, progress: ProgressFn | None = None) -> SourceResult:
    import yt_dlp

    workdir.mkdir(parents=True, exist_ok=True)
    url = f"https://www.youtube.com/watch?v={video_id}"

    def hook(d):
        if progress and d.get("status") == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            if total:
                progress(min(0.99, d.get("downloaded_bytes", 0) / total), "Scarico l'audio")

    opts = _ydl_base_opts() | {
        "format": "bestaudio/best",
        "outtmpl": str(workdir / "source.%(ext)s"),
        "progress_hooks": [hook],
        "noplaylist": True,
        "writethumbnail": True,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=True)
        audio = Path(ydl.prepare_filename(info))

    video = None
    if with_video:
        try:
            vopts = _ydl_base_opts() | {
                "format": f"bv*[height<={video_max_height}][ext=mp4]/bv*[height<={video_max_height}]",
                "outtmpl": str(workdir / "video.%(ext)s"),
                "noplaylist": True,
            }
            with yt_dlp.YoutubeDL(vopts) as ydl:
                vinfo = ydl.extract_info(url, download=True)
                video = Path(ydl.prepare_filename(vinfo))
        except Exception:
            video = None  # il video e' un extra: se fallisce si continua

    # Metadati: YouTube Music fornisce artist/track, altrimenti si deduce dal titolo
    artist = info.get("artist") or (info.get("artists") or [None])[0]
    title = info.get("track")
    if not title:
        artist_guess, title = split_artist_title(info.get("title") or video_id,
                                                 info.get("channel") or info.get("uploader"))
        artist = artist or artist_guess

    cover = None
    for ext in (".webp", ".jpg", ".jpeg", ".png"):
        thumb = workdir / f"source{ext}"
        if thumb.exists():
            cover = media.extract_cover(thumb, workdir / "cover.jpg")
            break

    return SourceResult(
        audio_path=audio,
        title=title,
        artist=artist,
        duration=float(info.get("duration") or media.duration(audio)),
        video_path=video,
        cover_path=cover,
        source={"type": "youtube", "id": video_id, "url": url,
                "original_title": info.get("title"), "channel": info.get("channel"),
                "thumbnail": info.get("thumbnail")},
    )


# --------------------------------------------------------------------------- file locali

def _read_tags(path: Path) -> tuple[str | None, str | None]:
    try:
        import mutagen  # type: ignore
        f = mutagen.File(str(path), easy=True)
        if f and f.tags:
            a = (f.tags.get("artist") or [None])[0]
            t = (f.tags.get("title") or [None])[0]
            return a, t
    except Exception:
        pass
    return None, None


def local_import(path: Path, workdir: Path) -> SourceResult:
    path = Path(path)
    if not path.exists():
        raise FileNotFoundError(path)
    if path.suffix.lower() not in AUDIO_EXT:
        raise ValueError(f"Formato non supportato: {path.suffix}")
    workdir.mkdir(parents=True, exist_ok=True)
    dst = workdir / ("source" + path.suffix.lower())
    shutil.copy2(path, dst)

    artist, title = _read_tags(path)
    if not title:
        artist_guess, title = split_artist_title(path.stem)
        artist = artist or artist_guess
    cover = media.extract_cover(dst, workdir / "cover.jpg")
    return SourceResult(
        audio_path=dst,
        title=title,
        artist=artist,
        duration=media.duration(dst),
        cover_path=cover,
        source={"type": "local", "file": str(path)},
    )

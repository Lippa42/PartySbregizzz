"""Avvio del motore.

    python -m ksb_engine serve [--port 47823]
    python -m ksb_engine hardware
    python -m ksb_engine process --youtube <id> | --file <percorso> [--force]
    python -m ksb_engine search "vasco albachiara"
"""
from __future__ import annotations

import argparse
import json
import logging
import sys
import time


def main(argv=None):
    ap = argparse.ArgumentParser(prog="ksb_engine")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve")
    s.add_argument("--host", default=None)
    s.add_argument("--port", type=int, default=None)
    sub.add_parser("hardware")
    p = sub.add_parser("process")
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--youtube")
    g.add_argument("--file")
    p.add_argument("--title")
    p.add_argument("--artist")
    p.add_argument("--force", action="store_true")
    q = sub.add_parser("search")
    q.add_argument("query")
    args = ap.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
    from . import config

    if args.cmd == "hardware":
        from . import hardware
        print(json.dumps(hardware.detect(config.load_settings().get("profile", "auto")).to_dict(), indent=2))
    elif args.cmd == "search":
        from .sources import youtube_search
        for r in youtube_search(args.query):
            print(f"{r['id']}  {r['duration'] or '?':>5}s  {r['title']}")
    elif args.cmd == "process":
        from .pipeline import Engine
        eng = Engine()
        req = {"source": "youtube", "id": args.youtube} if args.youtube else \
              {"source": "local", "path": args.file}
        req |= {k: v for k, v in (("title", args.title), ("artist", args.artist)) if v}
        req["force"] = args.force
        job = eng.submit(req)
        eng.start()
        last = None
        while job.status in ("queued", "running"):
            if (job.progress, job.message) != last:
                print(f"[{job.progress:5.1f}%] {job.message}", flush=True)
                last = (job.progress, job.message)
            time.sleep(0.3)
        print(json.dumps(job.public(), indent=2, ensure_ascii=False))
        sys.exit(0 if job.status == "done" else 1)
    elif args.cmd == "serve":
        import uvicorn
        from .server import create_app
        st = config.load_settings()
        uvicorn.run(create_app(), host=args.host or st["host"], port=args.port or st["port"],
                    log_level="info")


if __name__ == "__main__":
    main()

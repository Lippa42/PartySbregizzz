#!/usr/bin/env python3
"""Crea i pacchetti di PartySbregizz partendo da pacchetti gia' fatti (stessa versione di Electron)
e mettendoci dentro il codice di questa cartella (app/ ed engine/).

Serve finche' non ci sono di nuovo gli script completi: Electron, Python portatile e le librerie
vengono dai pacchetti di base, cambia solo il nostro codice.

    python3 build/repack.py --base CARTELLA_PACCHETTI --out dist \
        [--rcodesign PERCORSO] [--appimagetool PERCORSO --runtime PERCORSO]

Nella cartella di base: *-win64.zip, *-mac-x64.zip, *-x86_64.AppImage (anche solo alcuni).
Servono: node/npx (per @electron/asar), unzip/zip.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NAME = "PartySbregizz"
OLD_NAMES = ("KaraSbregizz", "PartySbregizz")


def run(*cmd, **kw):
    print("  $", " ".join(str(c) for c in cmd))
    return subprocess.run([str(c) for c in cmd], check=True, **kw)


def version() -> str:
    return json.loads((ROOT / "app" / "package.json").read_text())["version"]


def asar_hash(asar: Path) -> str:
    """hash di integrita' di Electron: sha256 dell'intestazione JSON dell'asar"""
    with open(asar, "rb") as f:
        head = f.read(16)
        size = int.from_bytes(head[12:16], "little")
        return hashlib.sha256(f.read(size)).hexdigest()


def make_asar(work: Path) -> Path:
    src = work / "app-src"
    shutil.copytree(ROOT / "app", src, ignore=shutil.ignore_patterns("node_modules", "build", "dist", "*.log"), symlinks=False)
    out = work / "app.asar"
    run("npx", "--yes", "@electron/asar", "pack", src, out)
    return out


def copy_engine(dst: Path):
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(ROOT / "engine", dst, ignore=shutil.ignore_patterns("__pycache__", ".pytest_cache", "*.pyc", ".venv"))


def readme(text: str, ver: str) -> str:
    text = re.sub(r"(Kara|Party)Sbregizz \S+-rc\d+|(Kara|Party)Sbregizz \d+\.\d+\.\d+\S*", f"{NAME} {ver}", text, count=1)
    return text.replace("KaraSbregizz", NAME)


def zip_tree(base: Path, names: list[str], out: Path):
    """zip che conserva permessi e collegamenti simbolici (necessari per l'app Mac)"""
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for top in names:
            for root, dirs, files in os.walk(base / top):
                for n in sorted(dirs) + sorted(files):
                    full = Path(root) / n
                    rel = str(full.relative_to(base))
                    st = os.lstat(full)
                    if stat.S_ISLNK(st.st_mode):
                        zi = zipfile.ZipInfo(rel); zi.create_system = 3; zi.external_attr = 0o120777 << 16
                        z.writestr(zi, os.readlink(full))
                    elif full.is_dir():
                        zi = zipfile.ZipInfo(rel + "/"); zi.create_system = 3; zi.external_attr = (0o40755 << 16) | 0x10
                        z.writestr(zi, b"")
                    else:
                        zi = zipfile.ZipInfo.from_file(full, rel); zi.create_system = 3
                        z.writestr(zi, full.read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
            if (base / top).is_file():
                z.write(base / top, top)


def windows(base_zip: Path, asar: Path, out_dir: Path, work: Path, ver: str):
    print("Windows")
    d = work / "win"
    run("unzip", "-q", base_zip, "-d", d)
    top = next(p for p in d.iterdir() if p.is_dir())
    app = d / f"{NAME}-win32-x64"
    if top != app:
        top.rename(app)
    res = app / "resources"
    old = asar_hash(res / "app.asar")
    shutil.copy(asar, res / "app.asar")
    copy_engine(res / "engine")
    exe = next(p for p in app.glob("*.exe") if p.stem in OLD_NAMES)
    data = exe.read_bytes()
    if old.encode() in data:            # l'eseguibile controlla l'hash dell'asar
        exe.write_bytes(data.replace(old.encode(), asar_hash(asar).encode()))
    exe.rename(app / f"{NAME}.exe")
    lg = app / "LEGGIMI.txt"
    if lg.exists():
        lg.write_text(readme(lg.read_text(encoding="utf-8"), ver), encoding="utf-8")
    out = out_dir / f"{NAME}-{ver}-win64.zip"
    out.unlink(missing_ok=True)
    zip_tree(d, [app.name], out)
    print("  ->", out)


def mac(base_zip: Path, asar: Path, out_dir: Path, work: Path, ver: str, rcodesign: str | None):
    print("Mac")
    d = work / "mac"
    run("unzip", "-q", base_zip, "-d", d)
    top = next(p for p in d.iterdir() if p.suffix == ".app")
    app = d / f"{NAME}.app"
    if top != app:
        top.rename(app)
    res = app / "Contents" / "Resources"
    old = asar_hash(res / "app.asar")
    shutil.copy(asar, res / "app.asar")
    copy_engine(res / "engine")
    pl = app / "Contents" / "Info.plist"
    t = pl.read_text()
    t = t.replace(old, asar_hash(asar))
    # Electron cerca i programmi di supporto come "<CFBundleName> Helper*.app": se cambia il nome
    # dell'app vanno rinominati anche loro (altrimenti l'app si chiude subito all'avvio)
    prev = re.search(r"<key>CFBundleName</key>\s*<string>([^<]*)</string>", t).group(1)
    fw = app / "Contents" / "Frameworks"
    if prev != NAME:
        for h in sorted(fw.glob(f"{prev} Helper*.app")):
            suffix = h.name[len(prev):-len(".app")]                 # " Helper", " Helper (GPU)", ...
            exe = h / "Contents" / "MacOS" / f"{prev}{suffix}"
            if exe.exists():
                exe.rename(exe.with_name(f"{NAME}{suffix}"))
            hp = h / "Contents" / "Info.plist"
            ht = hp.read_text().replace(f"{prev} Helper", f"{NAME} Helper")
            ht = re.sub(r"(<key>CFBundleDisplayName</key>\s*<string>)[^<]*(</string>)", rf"\g<1>{NAME}{suffix}\g<2>", ht)
            hp.write_text(ht)
            h.rename(fw / f"{NAME}{suffix}.app")
        # anche l'eseguibile principale
        m = re.search(r"(<key>CFBundleExecutable</key>\s*<string>)([^<]*)(</string>)", t)
        main_exe = app / "Contents" / "MacOS" / m.group(2)
        if main_exe.exists() and m.group(2) != NAME:
            main_exe.rename(main_exe.with_name(NAME))
            t = t[:m.start(2)] + NAME + t[m.end(2):]
    missing = [p.name for p in fw.glob("* Helper*.app") if not p.name.startswith(f"{NAME} Helper")]
    if missing:
        sys.exit(f"Programmi di supporto col nome sbagliato: {missing}")
    for k in ("CFBundleName", "CFBundleDisplayName"):
        t = re.sub(rf"(<key>{k}</key>\s*<string>)[^<]*(</string>)", rf"\g<1>{NAME}\g<2>", t)
    t = re.sub(r"(<key>CFBundleShortVersionString</key>\s*<string>)[^<]*(</string>)", rf"\g<1>{ver}\g<2>", t)
    t = t.replace("KaraSbregizz usa il microfono", f"{NAME} usa il microfono")
    pl.write_text(t)
    if rcodesign:
        run(rcodesign, "sign", app)
    else:
        print("  ATTENZIONE: senza --rcodesign l'app Mac non e' firmata e non parte")
    lg = d / "LEGGIMI.txt"
    names = [app.name]
    if lg.exists():
        lg.write_text(readme(lg.read_text(encoding="utf-8"), ver), encoding="utf-8")
        names.append("LEGGIMI.txt")
    out = out_dir / f"{NAME}-{ver}-mac-x64.zip"
    out.unlink(missing_ok=True)
    zip_tree(d, names, out)
    print("  ->", out)


def linux(base_img: Path, asar: Path, out_dir: Path, work: Path, ver: str, tool: str | None, runtime: str | None):
    print("Linux")
    if not tool:
        print("  salto: serve --appimagetool")
        return
    d = work / "ai"
    d.mkdir()
    img = d / "base.AppImage"
    shutil.copy(base_img, img)
    img.chmod(0o755)
    run(img, "--appimage-extract", cwd=d, stdout=subprocess.DEVNULL)
    root = d / "squashfs-root"
    res = next(root.glob("usr/lib/*/resources"))
    shutil.copy(asar, res / "app.asar")
    copy_engine(res / "engine")
    for desk in root.glob("*.desktop"):
        desk.write_text(re.sub(r"^Name=.*$", f"Name={NAME}", desk.read_text(), flags=re.M))
    run("chmod", "-R", "a+rX", root)
    out = out_dir / f"{NAME}-{ver}-x86_64.AppImage"
    out.unlink(missing_ok=True)
    env = {**os.environ, "ARCH": "x86_64", "APPIMAGE_EXTRACT_AND_RUN": "1"}
    args = [tool] + (["--runtime-file", runtime] if runtime else []) + [root, out]
    run(*args, env=env, stdout=subprocess.DEVNULL)
    print("  ->", out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True, type=Path)
    ap.add_argument("--out", default=ROOT / "dist", type=Path)
    ap.add_argument("--rcodesign")
    ap.add_argument("--appimagetool")
    ap.add_argument("--runtime")
    a = ap.parse_args()
    ver = version()
    a.out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        asar = make_asar(work)
        found = False
        for p in sorted(a.base.iterdir()):
            if p.name.endswith("-win64.zip"):
                windows(p, asar, a.out, work, ver); found = True
            elif p.name.endswith("-mac-x64.zip"):
                mac(p, asar, a.out, work, ver, a.rcodesign); found = True
            elif p.name.endswith(".AppImage"):
                linux(p, asar, a.out, work, ver, a.appimagetool, a.runtime); found = True
        if not found:
            sys.exit("Nessun pacchetto di base trovato")


if __name__ == "__main__":
    main()

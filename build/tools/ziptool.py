"""zip ed estrazione che conservano collegamenti simbolici e permessi (servono per le app del Mac).
    python3 ziptool.py c <out.zip> <cartella> <elemento>...
    python3 ziptool.py x <file.zip> <destinazione>
"""
import os
import stat
import sys
import zipfile


def create(out, cwd, items):
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for it in items:
            top = os.path.join(cwd, it)
            for dp, dns, fns in os.walk(top, followlinks=False):
                names = sorted(dns + fns)
                for n in names:
                    p = os.path.join(dp, n)
                    arc = os.path.relpath(p, cwd)
                    st = os.lstat(p)
                    if stat.S_ISLNK(st.st_mode):
                        zi = zipfile.ZipInfo(arc)
                        zi.create_system = 3
                        zi.external_attr = (stat.S_IFLNK | 0o755) << 16
                        z.writestr(zi, os.readlink(p))
                        if n in dns:
                            dns.remove(n)          # non si entra nei collegamenti a cartelle
                    elif stat.S_ISDIR(st.st_mode):
                        zi = zipfile.ZipInfo(arc + "/")
                        zi.create_system = 3
                        zi.external_attr = (stat.S_IFDIR | 0o755) << 16
                        z.writestr(zi, b"")
                    elif stat.S_ISREG(st.st_mode):
                        zi = zipfile.ZipInfo.from_file(p, arc)
                        zi.create_system = 3
                        zi.external_attr = (st.st_mode & 0xFFFF) << 16
                        zi.compress_type = zipfile.ZIP_DEFLATED
                        with open(p, "rb") as f, z.open(zi, "w") as w:
                            while True:
                                b = f.read(1 << 20)
                                if not b:
                                    break
                                w.write(b)


def extract(src, dest):
    with zipfile.ZipFile(src) as z:
        for zi in z.infolist():
            out = os.path.join(dest, zi.filename)
            mode = zi.external_attr >> 16
            if zi.filename.endswith("/"):
                os.makedirs(out, exist_ok=True)
            elif stat.S_ISLNK(mode):
                os.makedirs(os.path.dirname(out), exist_ok=True)
                if os.path.lexists(out):
                    os.remove(out)
                os.symlink(z.read(zi).decode("utf-8"), out)
            else:
                os.makedirs(os.path.dirname(out), exist_ok=True)
                with z.open(zi) as r, open(out, "wb") as w:
                    while True:
                        b = r.read(1 << 20)
                        if not b:
                            break
                        w.write(b)
                if mode & 0o777:
                    os.chmod(out, mode & 0o777)


if __name__ == "__main__":
    if sys.argv[1] == "c":
        create(sys.argv[2], sys.argv[3], sys.argv[4:])
    else:
        extract(sys.argv[2], sys.argv[3])

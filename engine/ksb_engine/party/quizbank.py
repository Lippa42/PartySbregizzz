"""Archivio domande del quiz: set incluso (file JSON per categoria) + domande e categorie
aggiunte dall'utente, modifiche, eliminazioni e segnalazioni (tutto in un file utente).

Formato compatto delle domande incluse, una lista per domanda:
    [testo, [giusta, sbagliata1, sbagliata2, sbagliata3], difficolta' 1-3, immagine?]
    [testo, "V" | "F", difficolta', immagine?]            (vero/falso)
immagine: {"type": "flag", "code": "it"} | {"type": "shape", "code": "380"} | {"type": "emoji", "text": "🍎📱"}
"""
from __future__ import annotations

import json
import random
import re
import secrets
import threading
import time
from pathlib import Path

BUILTIN_DIR = Path(__file__).resolve().parent / "quiz"


def _expand(raw, cat: dict, bank_id: str) -> dict | None:
    try:
        text, ans, diff = raw[0], raw[1], int(raw[2]) if len(raw) > 2 else 2
        img = raw[3] if len(raw) > 3 else None
    except (IndexError, TypeError, ValueError):
        return None
    if ans in ("V", "F"):
        return {"bank_id": bank_id, "q": text, "answers": ["Vero", "Falso"], "correct": 0 if ans == "V" else 1,
                "tf": True, "d": diff, "img": img, "cat": cat["name"], "cat_id": cat["id"]}
    if not isinstance(ans, list) or len(ans) < 2:
        return None
    return {"bank_id": bank_id, "q": text, "answers": list(ans), "correct": 0, "tf": False, "d": diff,
            "img": img, "cat": cat["name"], "cat_id": cat["id"]}


class QuizBank:
    def __init__(self, data_dir: Path, builtin_dir: Path = BUILTIN_DIR):
        self.user_file = Path(data_dir) / "quiz_utente.json"
        self.builtin_dir = builtin_dir
        self.lock = threading.RLock()
        self._load()

    # ------------------------------------------------------------------ caricamento
    def _load(self):
        self.cats: dict[str, dict] = {}
        self.items: dict[str, dict] = {}
        for f in sorted(self.builtin_dir.glob("*.json")):
            try:
                data = json.loads(f.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            cat = {"id": data["id"], "name": data["name"], "icon": data.get("icon", "❓"), "builtin": True,
                   "order": data.get("order", 50)}
            self.cats[cat["id"]] = cat
            for i, raw in enumerate(data.get("questions", [])):
                it = _expand(raw, cat, f"{cat['id']}:{i}")
                if it:
                    self.items[it["bank_id"]] = it
        try:
            self.user = json.loads(self.user_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            self.user = {}
        for k, d in (("categories", []), ("questions", []), ("deleted", []), ("edited", {}), ("flags", {}), ("played", [])):
            self.user.setdefault(k, d)
        for c in self.user["categories"]:
            self.cats[c["id"]] = {**c, "builtin": False, "order": c.get("order", 90)}
        for bid, patch in self.user["edited"].items():
            if bid in self.items:
                self.items[bid].update(patch)
        for q in self.user["questions"]:
            cat = self.cats.get(q.get("cat_id"))
            if cat:
                self.items[q["bank_id"]] = {**q, "cat": cat["name"]}
        for bid in self.user["deleted"]:
            self.items.pop(bid, None)

    def _save(self):
        tmp = self.user_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.user, ensure_ascii=False), encoding="utf-8")
        tmp.replace(self.user_file)

    # ------------------------------------------------------------------ lettura
    def categories(self) -> list[dict]:
        counts: dict[str, int] = {}
        for it in self.items.values():
            counts[it["cat_id"]] = counts.get(it["cat_id"], 0) + 1
        return sorted([{**c, "count": counts.get(c["id"], 0)} for c in self.cats.values()],
                      key=lambda c: (c.get("order", 50), c["name"]))

    def list(self, cat: str | None = None, search: str = "", offset: int = 0, limit: int = 50, flagged: bool = False):
        s = search.lower().strip()
        rows = [it for it in self.items.values()
                if (not cat or it["cat_id"] == cat) and (not s or s in it["q"].lower() or any(s in a.lower() for a in it["answers"]))
                and (not flagged or it["bank_id"] in self.user["flags"])]
        total = len(rows)
        out = []
        for it in rows[offset:offset + limit]:
            out.append({**it, "flags": self.user["flags"].get(it["bank_id"], [])})
        return {"total": total, "items": out}

    def pick(self, categories: list[str], difficulty: list[int], count: int) -> list[dict]:
        """Domande ben mescolate:
        - tra le categorie scelte, in proporzione a quante domande ha ognuna;
        - dentro una categoria si gira tra i "tipi" di domanda (numeri romani, bandiere, capoluoghi...):
          una per tipo a giro, cosi' non escono dieci domande uguali di fila;
        - mai due dello stesso tipo una dopo l'altra."""
        pool = [it for it in self.items.values() if (not categories or it["cat_id"] in categories)
                and (not difficulty or int(it.get("d", 2)) in difficulty)]
        played = set(self.user["played"][-3000:])
        fresh = [it for it in pool if it["bank_id"] not in played]
        if len(fresh) < count:          # archivio "consumato": si ricomincia
            fresh = pool
        chosen = self._mix(fresh, count)
        with self.lock:
            self.user["played"] = (self.user["played"] + [c["bank_id"] for c in chosen])[-3000:]
            self._save()
        return [dict(c) for c in chosen]

    @staticmethod
    def family(it: dict) -> str:
        """il "tipo" di una domanda: stesso schema con numeri o nomi diversi"""
        img = it.get("img")
        t = str(it.get("q") or "").lower()
        if img:
            kind = img.get("type", "") if isinstance(img, dict) else "img"
            return f"{kind}:{t}"
        t = re.sub(r'"[^"]*"|«[^»]*»|\'[^\']*\'', " ", t)
        t = re.sub(r"\b[ivxlcdm]{2,}\b|\d+([.,]\d+)?", "#", t)
        words = re.findall(r"[\w#]+", t)
        return " ".join(words[:4])

    def _mix(self, items: list[dict], count: int) -> list[dict]:
        if count <= 0 or not items:
            return []
        by_cat: dict[str, list[dict]] = {}
        for it in items:
            by_cat.setdefault(it["cat_id"], []).append(it)
        # quante per categoria: in proporzione (resti piu' grandi), almeno una se c'e' posto
        total = len(items)
        want = {c: count * len(v) / total for c, v in by_cat.items()}
        n = {c: int(w) for c, w in want.items()}
        rest = sorted(by_cat, key=lambda c: want[c] - n[c] + random.random() * 1e-6, reverse=True)
        for c in rest[:max(0, count - sum(n.values()))]:
            n[c] += 1
        picked: list[dict] = []
        for c, lst in by_cat.items():
            fams: dict[str, list[dict]] = {}
            for it in lst:
                fams.setdefault(self.family(it), []).append(it)
            for v in fams.values():
                random.shuffle(v)
            order = list(fams)
            random.shuffle(order)
            got = []
            while len(got) < min(n[c], len(lst)):
                for f in order:                      # un giro: una domanda per tipo
                    if fams[f] and len(got) < n[c]:
                        got.append(fams[f].pop())
                random.shuffle(order)
            picked += got
        # ordine finale: a caso, ma mai due dello stesso tipo (o della stessa categoria, se si puo') di fila
        random.shuffle(picked)
        out: list[dict] = []
        while picked:
            last = out[-1] if out else None
            def bad(x, strict):
                if not last:
                    return False
                same_f = self.family(x) == self.family(last)
                return same_f or (strict and x["cat_id"] == last["cat_id"])
            i = next((k for k, x in enumerate(picked) if not bad(x, True)), None)
            if i is None:
                i = next((k for k, x in enumerate(picked) if not bad(x, False)), 0)
            out.append(picked.pop(i))
        return out

    # ------------------------------------------------------------------ modifica
    def add_category(self, name: str, icon: str = "❓") -> dict:
        with self.lock:
            name = name.strip()[:40] or "Nuova categoria"
            cid = "u-" + re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:30] + "-" + secrets.token_hex(2)
            c = {"id": cid, "name": name, "icon": (icon or "❓")[:4]}
            self.user["categories"].append(c)
            self._save()
            self.cats[cid] = {**c, "builtin": False, "order": 90}
            return self.cats[cid]

    def update_category(self, cid: str, name: str | None = None, icon: str | None = None):
        with self.lock:
            c = next((x for x in self.user["categories"] if x["id"] == cid), None)
            if not c:
                raise KeyError("solo le categorie aggiunte da te si possono rinominare")
            if name:
                c["name"] = name.strip()[:40]
            if icon:
                c["icon"] = icon[:4]
            self._save()
            self._load()

    def delete_category(self, cid: str):
        with self.lock:
            if not any(x["id"] == cid for x in self.user["categories"]):
                raise KeyError("solo le categorie aggiunte da te si possono eliminare")
            self.user["categories"] = [x for x in self.user["categories"] if x["id"] != cid]
            self.user["questions"] = [q for q in self.user["questions"] if q["cat_id"] != cid]
            self._save()
            self._load()

    @staticmethod
    def _clean(q: dict) -> dict:
        text = str(q.get("q", "")).strip()[:240]
        tf = bool(q.get("tf"))
        answers = ["Vero", "Falso"] if tf else [str(a).strip()[:100] for a in q.get("answers", []) if str(a).strip()][:4]
        correct = int(q.get("correct", 0))
        if len(text) < 3 or len(answers) < 2 or not 0 <= correct < len(answers):
            raise ValueError("Servono la domanda, almeno 2 risposte e quella giusta")
        return {"q": text, "answers": answers, "correct": correct, "tf": tf, "d": max(1, min(3, int(q.get("d", 2)))),
                "img": q.get("img")}

    def save_question(self, q: dict, reload: bool = True) -> dict | None:
        with self.lock:
            clean = self._clean(q)
            bid = q.get("bank_id")
            if bid and bid in self.items:
                if bid.startswith("u:"):
                    for x in self.user["questions"]:
                        if x["bank_id"] == bid:
                            x.update(clean)
                else:
                    self.user["edited"][bid] = clean
                self.user["flags"].pop(bid, None)
            else:
                cid = q.get("cat_id")
                if cid not in self.cats:
                    raise ValueError("Categoria inesistente")
                bid = "u:" + secrets.token_hex(5)
                self.user["questions"].append({**clean, "bank_id": bid, "cat_id": cid})
            if not reload:
                return None
            self._save()
            self._load()
            return self.items[bid]

    def delete_question(self, bid: str):
        with self.lock:
            if bid.startswith("u:"):
                self.user["questions"] = [x for x in self.user["questions"] if x["bank_id"] != bid]
            elif bid not in self.user["deleted"]:
                self.user["deleted"].append(bid)
            self.user["flags"].pop(bid, None)
            self._save()
            self._load()

    def flag(self, bid: str, who: str):
        with self.lock:
            lst = self.user["flags"].setdefault(bid, [])
            if who not in lst:
                lst.append(who[:20])
                self._save()

    def import_json(self, data: dict) -> int:
        """Importa {"name": categoria, "questions": [{q, answers, correct, d}]} o il formato compatto."""
        cat = next((c for c in self.cats.values() if c["name"].lower() == str(data.get("name", "")).lower()), None)
        if not cat:
            cat = self.add_category(str(data.get("name", "Importate")), data.get("icon", "📥"))
        n = 0
        for raw in data.get("questions", []):
            if isinstance(raw, list):
                it = _expand(raw, cat, "tmp")
                if not it:
                    continue
                raw = it
            try:
                self.save_question({**raw, "cat_id": cat["id"], "bank_id": None}, reload=False)
                n += 1
            except ValueError:
                pass
        with self.lock:
            self._save()
            self._load()
        return n

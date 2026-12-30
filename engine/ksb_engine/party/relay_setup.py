"""Crea lo smistatore nell'account Cloudflare dell'utente. Il token serve solo adesso e non viene salvato:
al computer resta l'indirizzo e una chiave casuale che vale soltanto per lo smistatore."""
from __future__ import annotations

import json
import re
import secrets
from pathlib import Path

import requests

API = "https://api.cloudflare.com/client/v4"
TAG = "v1"
CODE = Path(__file__).resolve().parent / "smistatore.js"
SIGNUP = "https://dash.cloudflare.com/sign-up"
TOKEN_URL = ("https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C"
             "%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%5D&accountId=%2A&zoneId=all&name=Party")


class CfError(ValueError):
    def __init__(self, msg, code=0):
        super().__init__(msg)
        self.code = code


def _call(token: str, method: str, path: str, **kw):
    try:
        r = requests.request(method, API + path, headers={"Authorization": f"Bearer {token}"}, timeout=30, **kw)
        j = r.json()
    except requests.RequestException as e:
        raise CfError("Cloudflare non risponde: controlla la connessione di questo computer") from e
    except ValueError as e:
        raise CfError(f"Risposta inattesa da Cloudflare ({r.status_code})") from e
    if not j.get("success"):
        err = (j.get("errors") or [{}])[0]
        code = int(err.get("code") or 0)
        if code in (6003, 6111, 9109, 1000, 10000, 10001) or r.status_code in (401, 403):
            raise CfError("Cloudflare non accetta questo token: ricrealo dal pulsante e incollalo intero", code)
        raise CfError(f"Cloudflare: {err.get('message') or r.status_code}", code)
    return j.get("result")


def deploy(token: str) -> dict:
    token = re.sub(r"\s+|^Bearer\s+", "", token or "")
    if len(token) < 30:
        raise CfError("Incolla il token intero, quello che Cloudflare mostra una volta sola")
    accounts = _call(token, "GET", "/accounts") or []
    if not accounts:
        raise CfError("Il token non vede nessun account Cloudflare: ricrealo dal pulsante")
    acc = f"/accounts/{accounts[0]['id']}/workers"
    scripts = {s["id"]: s.get("migration_tag") for s in _call(token, "GET", f"{acc}/scripts") or []}
    # non si tocca un "party" che l'utente ha gia' per altri motivi
    name = next(n for n in ("party", "party-festa", f"party-{secrets.token_hex(3)}") if n not in scripts or scripts[n] == TAG)
    key = secrets.token_urlsafe(32)
    meta = {
        "main_module": "smistatore.js", "compatibility_date": "2026-01-01",
        "bindings": [{"type": "durable_object_namespace", "name": "STANZA", "class_name": "Stanza"},
                     {"type": "secret_text", "name": "CHIAVE", "text": key}],
    }
    if scripts.get(name) != TAG:
        meta["migrations"] = {"new_tag": TAG, "new_sqlite_classes": ["Stanza"]}
    _call(token, "PUT", f"{acc}/scripts/{name}", files={
        "metadata": (None, json.dumps(meta), "application/json"),
        "smistatore.js": ("smistatore.js", CODE.read_bytes(), "application/javascript+module")})
    try:
        sub = (_call(token, "GET", f"{acc}/subdomain") or {}).get("subdomain")
    except CfError as e:
        if e.code != 10007:                    # 10007: account nuovo, il nome su workers.dev non c'e' ancora
            raise
        sub = None
    if not sub:
        sub = (_call(token, "PUT", f"{acc}/subdomain", json={"subdomain": f"festa-{secrets.token_hex(3)}"}) or {})["subdomain"]
    _call(token, "POST", f"{acc}/scripts/{name}/subdomain", json={"enabled": True, "previews_enabled": False})
    return {"url": f"https://{name}.{sub}.workers.dev", "key": key}

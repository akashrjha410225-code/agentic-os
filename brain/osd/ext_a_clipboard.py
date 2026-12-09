"""Clipboard manager: persistent history (SQLite `os_clipboard`), pinning, secret detection, auto-expiry.

Content is never logged. Secret-looking values are returned masked (`content: null, secret: true`) by the list
endpoint and only revealed by `GET /clipboard/{id}`.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import time
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from brain.osd.common import db_all, db_exec, db_one, kernel_of, new_id, utc_iso

router = APIRouter()

MAX_TEXT = 200_000
MAX_IMAGE = 4_000_000  # chars of data URL (~3 MB)
MAX_UNPINNED = 500
DEFAULT_EXPIRE_DAYS = 7
_SETTINGS_KEY = "clipboard.settings"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS os_clipboard (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    content TEXT NOT NULL,
    digest TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0,
    secret INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    used_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS os_clipboard_used ON os_clipboard(used_at);
"""
_ready: set[int] = set()


def _ensure(kernel: Any) -> None:
    conn = kernel.store._conn
    if id(conn) not in _ready:
        conn.executescript(_SCHEMA)
        conn.commit()
        _ready.add(id(conn))


# --------------------------------------------------------------------------- secret detection

_SECRET_PATTERNS = [
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    re.compile(r"\b(AKIA|ASIA)[0-9A-Z]{16}\b"),
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b"),
    re.compile(r"\bgithub_pat_[A-Za-z0-9_]{30,}\b"),
    re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b"),
    re.compile(r"\bsk-[A-Za-z0-9_-]{20,}\b"),
    re.compile(r"\bAIza[0-9A-Za-z_-]{30,}\b"),
    re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b"),  # JWT
    re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{20,}"),
    re.compile(r"(?i)\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\b\s*[:=]\s*\S{4,}"),
]


def _entropy(s: str) -> float:
    if not s:
        return 0.0
    freq = {c: s.count(c) for c in set(s)}
    return -sum(n / len(s) * math.log2(n / len(s)) for n in freq.values())


def looks_secret(text: str) -> bool:
    """True when `text` looks like a password / token / key. Conservative on prose and URLs."""
    t = text.strip()
    if not t or len(t) > 20_000:
        return False
    if any(p.search(t) for p in _SECRET_PATTERNS):
        return True
    # a single opaque token: no whitespace, 16-128 chars, 3+ character classes, high entropy, not a URL/path
    if re.fullmatch(r"\S{16,128}", t) and not re.match(r"(?i)(https?|ftp|file)://", t) and "/" not in t[:3]:
        classes = sum(bool(re.search(p, t)) for p in (r"[a-z]", r"[A-Z]", r"\d", r"[^A-Za-z0-9]"))
        if classes >= 3 and _entropy(t) >= 3.5 and not re.fullmatch(r"[\w.-]+@[\w.-]+", t):
            return True
    return False


def _kind_of(content: str, kind: str | None) -> str:
    if kind in ("image",) or content.startswith("data:image/"):
        return "image"
    if re.fullmatch(r"(?i)https?://\S+", content.strip()):
        return "link"
    return "text"


# --------------------------------------------------------------------------- settings / expiry


async def _settings(kernel: Any) -> dict[str, Any]:
    row = await db_one(kernel, "SELECT value_json FROM os_prefs WHERE key=?", (_SETTINGS_KEY,))
    try:
        s = json.loads(row["value_json"]) if row else {}
    except ValueError:
        s = {}
    return {"expire_days": int(s.get("expire_days", DEFAULT_EXPIRE_DAYS)), "capture": bool(s.get("capture", True))}


async def purge(kernel: Any, now: datetime | None = None) -> int:
    """Delete unpinned items older than `expire_days` (0 = never) and trim to MAX_UNPINNED."""
    _ensure(kernel)
    days = (await _settings(kernel))["expire_days"]
    n = 0
    if days > 0:
        cutoff = ((now or datetime.now(UTC)) - timedelta(days=days)).isoformat()
        n += await db_exec(kernel, "DELETE FROM os_clipboard WHERE pinned=0 AND used_at < ?", (cutoff,))
    n += await db_exec(
        kernel,
        "DELETE FROM os_clipboard WHERE pinned=0 AND id NOT IN "
        "(SELECT id FROM os_clipboard WHERE pinned=0 ORDER BY used_at DESC LIMIT ?)",
        (MAX_UNPINNED,),
    )
    return n


class SettingsIn(BaseModel):
    expire_days: int = Field(default=DEFAULT_EXPIRE_DAYS, ge=0, le=365)
    capture: bool = True


class ClipIn(BaseModel):
    content: str = Field(min_length=1)
    kind: Literal["text", "link", "image"] | None = None


class PinIn(BaseModel):
    pinned: bool = True


def _item(r: Any, reveal: bool = False) -> dict[str, Any]:
    secret = bool(r["secret"])
    hide = secret and not reveal
    kind = r["kind"]
    content: str | None = None if hide else r["content"]
    preview = "•" * 12 if hide else (r["content"][:240] if kind != "image" else "")
    return {
        "id": r["id"], "kind": kind, "content": content if (kind != "image" or reveal) else None,
        "preview": preview, "size": r["size"], "pinned": bool(r["pinned"]), "secret": secret,
        "created_at": r["created_at"], "used_at": r["used_at"],
    }  # fmt: skip


# --------------------------------------------------------------------------- routes


@router.get("/clipboard/settings")
async def get_settings(request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    return await _settings(kernel)


@router.put("/clipboard/settings")
async def put_settings(body: SettingsIn, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    await db_exec(
        kernel, "INSERT INTO os_prefs(key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json",
        (_SETTINGS_KEY, json.dumps(body.model_dump())),
    )
    await purge(kernel)
    return body.model_dump()


@router.get("/clipboard")
async def list_clipboard(request: Request, q: str = "", kind: str = "", limit: int = Query(200, ge=1, le=500)) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    await purge(kernel)
    rows = await db_all(kernel, "SELECT * FROM os_clipboard ORDER BY pinned DESC, used_at DESC LIMIT 1000")
    ql = q.strip().lower()
    items = []
    for r in rows:
        if kind and r["kind"] != kind:
            continue
        # never match against hidden secret values
        if ql and (r["secret"] or r["kind"] == "image" or ql not in r["content"].lower()):
            continue
        items.append(_item(r))
        if len(items) >= limit:
            break
    return {"items": items, "settings": await _settings(kernel)}


@router.post("/clipboard")
async def add_clipboard(body: ClipIn, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    content = body.content
    kind = _kind_of(content, body.kind)
    if kind == "image":
        if not content.startswith("data:image/"):
            raise HTTPException(400, "Images must be data: URLs")
        if len(content) > MAX_IMAGE:
            raise HTTPException(413, "Image too large for the clipboard history")
    elif len(content) > MAX_TEXT:
        raise HTTPException(413, "Text too large for the clipboard history")
    if not content.strip():
        raise HTTPException(400, "Empty clipboard item")
    digest = hashlib.sha256(content.encode("utf-8", "replace")).hexdigest()
    now = utc_iso()
    existing = await db_one(kernel, "SELECT id FROM os_clipboard WHERE digest=?", (digest,))
    if existing:
        await db_exec(kernel, "UPDATE os_clipboard SET used_at=? WHERE id=?", (now, existing["id"]))
        cid = existing["id"]
    else:
        cid = new_id()
        secret = kind == "text" and looks_secret(content)
        await db_exec(
            kernel, "INSERT INTO os_clipboard(id,kind,content,digest,size,pinned,secret,created_at,used_at) VALUES (?,?,?,?,?,0,?,?,?)",
            (cid, kind, content, digest, len(content), int(secret), now, now),
        )
        await purge(kernel)
    return _item(await db_one(kernel, "SELECT * FROM os_clipboard WHERE id=?", (cid,)))  # type: ignore[arg-type]


@router.get("/clipboard/{cid}")
async def get_clipboard(cid: str, request: Request, touch: int = 0) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    row = await db_one(kernel, "SELECT * FROM os_clipboard WHERE id=?", (cid,))
    if not row:
        raise HTTPException(404, "Clipboard item not found")
    if touch:
        await db_exec(kernel, "UPDATE os_clipboard SET used_at=? WHERE id=?", (utc_iso(), cid))
    return _item(row, reveal=True)


@router.post("/clipboard/{cid}/pin")
async def pin_clipboard(cid: str, body: PinIn, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    if not await db_exec(kernel, "UPDATE os_clipboard SET pinned=? WHERE id=?", (int(body.pinned), cid)):
        raise HTTPException(404, "Clipboard item not found")
    return {"ok": True, "id": cid, "pinned": body.pinned}


@router.delete("/clipboard/{cid}")
async def delete_clipboard(cid: str, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    if not await db_exec(kernel, "DELETE FROM os_clipboard WHERE id=?", (cid,)):
        raise HTTPException(404, "Clipboard item not found")
    return {"ok": True, "id": cid}


@router.delete("/clipboard")
async def clear_clipboard(request: Request, keep_pinned: int = 1) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    n = await db_exec(kernel, "DELETE FROM os_clipboard" + (" WHERE pinned=0" if keep_pinned else ""))
    return {"ok": True, "removed": n}


_ = time  # keep import for monkeypatching in tests

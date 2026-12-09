"""Shared helpers for the OS-services layer: subprocess runner, event emit, audit, SQLite access."""

from __future__ import annotations

import asyncio
import hmac
import json
import logging
import os
import re
import shutil
import sqlite3
import uuid
from collections.abc import Iterable
from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException, Request, WebSocket

from brain.core.protocol import MessageType, WsEnvelope

logger = logging.getLogger("openagent.osd")

# --------------------------------------------------------------------------- subprocess


def have(binary: str) -> bool:
    return shutil.which(binary) is not None


async def run_cmd(
    *cmd: str,
    timeout: float = 5.0,
    input_text: str | None = None,
    env: dict[str, str] | None = None,
) -> tuple[int, str, str]:
    """Run a command (never via a shell) with a hard timeout.

    Returns (returncode, stdout, stderr). 127 = binary missing, 124 = timed out.
    """
    full_env = dict(os.environ)
    full_env["LC_ALL"] = "C"
    full_env["LANG"] = "C"
    if env:
        full_env.update(env)
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdin=asyncio.subprocess.PIPE if input_text is not None else asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env=full_env,
        )
    except (FileNotFoundError, PermissionError):
        return 127, "", f"{cmd[0]}: not found"
    except OSError as exc:
        return 126, "", str(exc)
    try:
        out, err = await asyncio.wait_for(
            proc.communicate(input_text.encode() if input_text is not None else None),
            timeout=timeout,
        )
    except TimeoutError:
        try:
            proc.kill()
        except ProcessLookupError:
            pass
        try:
            await asyncio.wait_for(proc.communicate(), timeout=2)
        except Exception:
            pass
        return 124, "", f"{cmd[0]}: timed out after {timeout}s"
    return (
        proc.returncode if proc.returncode is not None else 0,
        out.decode("utf-8", errors="replace"),
        err.decode("utf-8", errors="replace"),
    )


def split_terse(line: str, sep: str = ":") -> list[str]:
    """Split an nmcli '-t' terse line on unescaped separators."""
    parts: list[str] = []
    cur: list[str] = []
    i = 0
    while i < len(line):
        ch = line[i]
        if ch == "\\" and i + 1 < len(line):
            cur.append(line[i + 1])
            i += 2
            continue
        if ch == sep:
            parts.append("".join(cur))
            cur = []
        else:
            cur.append(ch)
        i += 1
    parts.append("".join(cur))
    return parts


# --------------------------------------------------------------------------- events / audit


def utc_iso() -> str:
    return datetime.now(UTC).isoformat()


def new_id() -> str:
    return uuid.uuid4().hex[:12]


async def emit(kernel: Any, kind: str, **payload: Any) -> None:
    """Publish an `os_event` envelope on the brain event bus (never raises)."""
    try:
        await kernel.event_bus.publish(
            WsEnvelope(type=MessageType.OS_EVENT, device_id="brain", payload={"kind": kind, **payload})
        )
    except Exception:  # pragma: no cover - defensive
        logger.exception("failed to emit os_event %s", kind)


async def audit(
    kernel: Any,
    tool: str,
    decision: str,
    reason: str = "",
    args: dict[str, Any] | None = None,
    tier: int = 2,
) -> None:
    try:
        await kernel.store.log_audit(
            request_id=str(uuid.uuid4()),
            tool_name=tool,
            tier=tier,
            decision=decision,
            reason=reason,
            args=args or {},
            device_id="os-shell",
        )
    except Exception:  # pragma: no cover - defensive
        logger.exception("audit log failed for %s", tool)


# --------------------------------------------------------------------------- auth for query-token routes


def token_ok(provided: str | None, expected: str) -> bool:
    return bool(provided) and hmac.compare_digest(str(provided), expected)


def bearer_or_query(request: Request) -> None:
    """Dependency: accept `Authorization: Bearer` or `?token=` (for <img>/<video>/downloads)."""
    expected = request.app.state.kernel.settings.token
    header = request.headers.get("authorization", "")
    provided = header.removeprefix("Bearer ").strip() if header.startswith("Bearer ") else None
    provided = provided or request.query_params.get("token")
    if not token_ok(provided, expected):
        raise HTTPException(status_code=401, detail="Invalid or missing OPENAGENT_TOKEN")


def ws_authorized(websocket: WebSocket) -> bool:
    expected = websocket.app.state.kernel.settings.token
    provided = websocket.query_params.get("token")
    if not provided:
        header = websocket.headers.get("authorization", "")
        if header.startswith("Bearer "):
            provided = header.removeprefix("Bearer ").strip()
    return token_ok(provided, expected)


def kernel_of(request: Request) -> Any:
    return request.app.state.kernel


# --------------------------------------------------------------------------- SQLite (shares the kernel store connection)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS os_notifications (
    id TEXT PRIMARY KEY,
    app TEXT NOT NULL DEFAULT 'system',
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    level TEXT NOT NULL DEFAULT 'info',
    created_at TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0,
    dismissed INTEGER NOT NULL DEFAULT 0,
    actions_json TEXT NOT NULL DEFAULT '[]',
    icon TEXT
);
CREATE TABLE IF NOT EXISTS os_notes (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]',
    pinned INTEGER NOT NULL DEFAULT 0,
    color TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS os_tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    done INTEGER NOT NULL DEFAULT 0,
    priority INTEGER NOT NULL DEFAULT 0,
    due_at TEXT,
    list TEXT NOT NULL DEFAULT 'inbox',
    created_at TEXT NOT NULL,
    completed_at TEXT,
    reminded INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS os_events (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    start TEXT NOT NULL,
    "end" TEXT NOT NULL,
    all_day INTEGER NOT NULL DEFAULT 0,
    color TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    remind_minutes INTEGER,
    recurrence TEXT,
    last_reminded TEXT
);
CREATE TABLE IF NOT EXISTS os_prefs (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS os_auth (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def ensure_schema(store: Any) -> None:
    store._conn.executescript(_SCHEMA)
    store._conn.commit()


async def db_exec(kernel: Any, sql: str, params: Iterable[Any] = ()) -> int:
    async with kernel.store._lock:
        cur = kernel.store._conn.execute(sql, tuple(params))
        kernel.store._conn.commit()
        return cur.rowcount


async def db_all(kernel: Any, sql: str, params: Iterable[Any] = ()) -> list[sqlite3.Row]:
    async with kernel.store._lock:
        return kernel.store._conn.execute(sql, tuple(params)).fetchall()


async def db_one(kernel: Any, sql: str, params: Iterable[Any] = ()) -> sqlite3.Row | None:
    async with kernel.store._lock:
        return kernel.store._conn.execute(sql, tuple(params)).fetchone()


def like_escape(q: str) -> str:
    return "%" + re.sub(r"([\\%_])", r"\\\1", q) + "%"


def jloads(raw: str | None, default: Any) -> Any:
    try:
        return json.loads(raw) if raw else default
    except (ValueError, TypeError):
        return default

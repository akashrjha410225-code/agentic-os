"""Lock-screen PIN: pbkdf2-hmac-sha256 (200k iterations), constant-time verify, rate limited."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import re
import secrets
import time
from collections import deque
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from brain.osd.common import audit, db_exec, db_one, kernel_of

router = APIRouter()

ITERATIONS = 200_000
MAX_FAILS = 5
WINDOW_S = 60.0
_PIN_RE = re.compile(r"^\d{4,12}$")
_fails: deque[float] = deque()
_clock = time.monotonic  # patchable in tests


class PinBody(BaseModel):
    pin: str


class SetPinBody(BaseModel):
    pin: str
    current_pin: str | None = None


def _hash(pin: str, salt: bytes) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", pin.encode(), salt, ITERATIONS)


async def _stored(kernel: Any) -> tuple[bytes, bytes] | None:
    h = await db_one(kernel, "SELECT value FROM os_auth WHERE key='pin_hash'")
    s = await db_one(kernel, "SELECT value FROM os_auth WHERE key='pin_salt'")
    if not h or not s:
        return None
    return bytes.fromhex(h["value"]), bytes.fromhex(s["value"])


def _locked_out() -> float:
    """Seconds until another attempt is allowed (0 if not locked out)."""
    now = _clock()
    while _fails and now - _fails[0] > WINDOW_S:
        _fails.popleft()
    if len(_fails) >= MAX_FAILS:
        return max(1.0, WINDOW_S - (now - _fails[0]))
    return 0.0


async def _check(kernel: Any, pin: str, what: str) -> bool:
    """Verify `pin` against the stored hash, applying the failure rate limit."""
    wait = _locked_out()
    if wait:
        await audit(kernel, "os.auth", "rate_limited", what, {}, tier=1)
        raise HTTPException(429, "Too many failed attempts. Try again later.", headers={"Retry-After": str(int(wait) + 1)})
    stored = await _stored(kernel)
    if stored is None:
        return True
    digest, salt = stored
    cand = await asyncio.to_thread(_hash, pin, salt)
    ok = hmac.compare_digest(cand, digest)
    if not ok:
        _fails.append(_clock())
        await audit(kernel, "os.auth", "failed_pin", what, {}, tier=1)
    else:
        _fails.clear()
    return ok


@router.get("/auth/status")
async def auth_status(request: Request) -> dict[str, Any]:
    pin_set = await _stored(kernel_of(request)) is not None
    return {"pin_set": pin_set, "locked_by_default": pin_set}


@router.post("/auth/set-pin")
async def set_pin(body: SetPinBody, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    if not _PIN_RE.match(body.pin):
        raise HTTPException(422, "PIN must be 4-12 digits")
    if await _stored(kernel) is not None:
        if not body.current_pin or not await _check(kernel, body.current_pin, "set-pin"):
            raise HTTPException(403, "Current PIN is incorrect")
    salt = secrets.token_bytes(16)
    digest = await asyncio.to_thread(_hash, body.pin, salt)
    await db_exec(kernel, "INSERT INTO os_auth(key,value) VALUES('pin_hash',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (digest.hex(),))
    await db_exec(kernel, "INSERT INTO os_auth(key,value) VALUES('pin_salt',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (salt.hex(),))
    await audit(kernel, "os.auth", "pin_set", "", {}, tier=1)
    return {"ok": True, "pin_set": True}


@router.post("/auth/verify")
async def verify_pin(body: PinBody, request: Request) -> JSONResponse:
    ok = await _check(kernel_of(request), body.pin, "verify")
    return JSONResponse({"ok": ok}, status_code=200)


@router.post("/auth/clear-pin")
async def clear_pin(body: PinBody, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    if await _stored(kernel) is None:
        return {"ok": True, "pin_set": False}
    if not await _check(kernel, body.pin, "clear-pin"):
        raise HTTPException(403, "PIN is incorrect")
    await db_exec(kernel, "DELETE FROM os_auth WHERE key IN ('pin_hash','pin_salt')")
    await audit(kernel, "os.auth", "pin_cleared", "", {}, tier=1)
    return {"ok": True, "pin_set": False}

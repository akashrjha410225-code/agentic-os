"""Shell preferences: shallow-merge JSON key/value store (SQLite `os_prefs`)."""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from brain.osd.common import db_all, jloads, kernel_of

router = APIRouter()

MAX_VALUE_BYTES = 256 * 1024
MAX_KEYS = 200


class PrefsBody(BaseModel):
    prefs: dict[str, Any]


async def get_prefs(kernel: Any) -> dict[str, Any]:
    rows = await db_all(kernel, "SELECT key, value_json FROM os_prefs")
    return {r["key"]: jloads(r["value_json"], None) for r in rows}


@router.get("/prefs")
async def read_prefs(request: Request) -> dict[str, Any]:
    return {"prefs": await get_prefs(kernel_of(request))}


@router.put("/prefs")
async def merge_prefs(body: PrefsBody, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    if len(body.prefs) > MAX_KEYS:
        raise HTTPException(413, "Too many keys")
    stmts: list[tuple[str, tuple[Any, ...]]] = []
    for k, v in body.prefs.items():
        if not k or len(k) > 64:
            raise HTTPException(422, "Invalid pref key")
        if v is None:  # null removes the key
            stmts.append(("DELETE FROM os_prefs WHERE key=?", (k,)))
            continue
        raw = json.dumps(v)
        if len(raw.encode()) > MAX_VALUE_BYTES:
            raise HTTPException(413, f"Value for '{k}' too large")
        stmts.append(("INSERT INTO os_prefs(key,value_json) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json", (k, raw)))
    async with kernel.store._lock:
        for sql, params in stmts:
            kernel.store._conn.execute(sql, params)
        kernel.store._conn.commit()
    return {"prefs": await get_prefs(kernel)}

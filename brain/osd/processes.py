"""Process list, signalling (guarded + audited) and renice."""

from __future__ import annotations

import asyncio
import os
import signal as _signal
import time
from typing import Any, Literal

import psutil
from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel

from brain.osd.common import audit, emit, kernel_of
from brain.osd.system import sampler, user_of

router = APIRouter()

_SIGNALS = {
    "TERM": _signal.SIGTERM,
    "KILL": _signal.SIGKILL,
    "STOP": _signal.SIGSTOP,
    "CONT": _signal.SIGCONT,
    "HUP": _signal.SIGHUP,
}


class SignalBody(BaseModel):
    signal: Literal["TERM", "KILL", "STOP", "CONT", "HUP"] = "TERM"


class ReniceBody(BaseModel):
    nice: int


def _row(info: dict[str, Any]) -> dict[str, Any]:
    cmd = info.get("cmdline") or []
    mi = info.get("memory_info")
    return {
        "pid": info["pid"],
        "ppid": info.get("ppid") or 0,
        "name": info.get("name") or "?",
        "user": user_of(info),
        "status": info.get("status") or "",
        "cpu": round(info.get("cpu_percent") or 0.0, 1),
        "mem_percent": round(info.get("memory_percent") or 0.0, 2),
        "rss": mi.rss if mi else 0,
        "threads": info.get("num_threads") or 0,
        "cmdline": " ".join(cmd)[:512] if cmd else (info.get("name") or ""),
        "started": info.get("create_time"),
        "nice": info.get("nice"),
    }


_ATTRS = [
    "pid", "ppid", "name", "uids", "status", "cpu_percent", "memory_percent",
    "memory_info", "num_threads", "cmdline", "create_time", "nice",
]  # fmt: skip


def _list(sort: str, limit: int, q: str) -> dict[str, Any]:
    rows = []
    ql = q.lower().strip()
    for p in psutil.process_iter(_ATTRS):
        info = p.info
        if info.get("pid") == 0:
            continue
        if ql:
            hay = f"{info.get('name') or ''} {' '.join(info.get('cmdline') or [])} {info.get('pid')} {user_of(info)}"
            if ql not in hay.lower():
                continue
        rows.append(_row(info))
    keys = {
        "cpu": lambda r: (-r["cpu"], r["pid"]),
        "mem": lambda r: (-r["mem_percent"], r["pid"]),
        "pid": lambda r: r["pid"],
        "name": lambda r: (r["name"].lower(), r["pid"]),
    }
    rows.sort(key=keys[sort])
    return {"processes": rows[:limit], "total": len(rows)}


@router.get("/processes")
async def list_processes(
    sort: Literal["cpu", "mem", "pid", "name"] = "cpu",
    limit: int = Query(200, ge=1, le=2000),
    q: str = "",
) -> dict[str, Any]:
    if not sampler.primed:
        await asyncio.to_thread(sampler.prime)
        await asyncio.sleep(0.25)
    return await asyncio.to_thread(_list, sort, limit, q)


def _guard(pid: int) -> psutil.Process:
    """Return the Process if it may be controlled, else raise HTTPException."""
    if pid <= 1:
        raise HTTPException(403, "Refusing to touch pid 1 / invalid pid")
    if pid == os.getpid():
        raise HTTPException(403, "Refusing to touch the brain's own process")
    try:
        proc = psutil.Process(pid)
        if proc.uids().real != os.getuid():
            raise HTTPException(403, "Refusing to touch another user's process")
    except psutil.NoSuchProcess:
        raise HTTPException(404, "No such process") from None
    except psutil.AccessDenied:
        raise HTTPException(403, "Access denied") from None
    return proc


@router.post("/processes/{pid}/signal")
async def signal_process(pid: int, body: SignalBody, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    try:
        proc = await asyncio.to_thread(_guard, pid)
    except HTTPException as exc:
        await audit(kernel, "os.signal_process", "refused", str(exc.detail), {"pid": pid, "signal": body.signal})
        raise
    try:
        name = proc.name()
    except psutil.Error:
        name = "?"
    try:
        os.kill(pid, _SIGNALS[body.signal])
    except ProcessLookupError:
        raise HTTPException(404, "No such process") from None
    except PermissionError:
        await audit(kernel, "os.signal_process", "refused", "permission denied", {"pid": pid, "signal": body.signal})
        raise HTTPException(403, "Permission denied") from None
    await audit(kernel, "os.signal_process", "executed", name, {"pid": pid, "signal": body.signal})
    event = "killed" if body.signal in ("TERM", "KILL") else "signalled"
    await emit(kernel, "process_event", pid=pid, name=name, event=event, signal=body.signal)
    return {"ok": True, "pid": pid, "name": name, "signal": body.signal, "ts": time.time()}


@router.post("/processes/{pid}/renice")
async def renice_process(pid: int, body: ReniceBody, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    if not -20 <= body.nice <= 19:
        raise HTTPException(422, "nice must be between -20 and 19")
    proc = await asyncio.to_thread(_guard, pid)
    try:
        await asyncio.to_thread(proc.nice, body.nice)
    except psutil.NoSuchProcess:
        raise HTTPException(404, "No such process") from None
    except psutil.AccessDenied:
        await audit(kernel, "os.renice_process", "refused", "access denied", {"pid": pid, "nice": body.nice})
        raise HTTPException(403, "Not permitted to set that priority") from None
    await audit(kernel, "os.renice_process", "executed", "", {"pid": pid, "nice": body.nice}, tier=1)
    return {"ok": True, "pid": pid, "nice": body.nice}

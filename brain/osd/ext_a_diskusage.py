"""Disk usage analyzer: bounded-time directory size scan (no symlink following) with job id + polling."""

from __future__ import annotations

import asyncio
import heapq
import os
import threading
import time
import uuid
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from brain.osd import fs
from brain.osd.common import kernel_of

router = APIRouter()

MAX_ENTRIES = 3_000_000
MAX_SECONDS = 120.0
MAX_DEPTH = 80
_jobs: dict[str, dict[str, Any]] = {}
_lock = threading.Lock()
_tasks: set[asyncio.Task[Any]] = set()


def scan_tree(root: str, *, top: int = 30, max_seconds: float = 30.0, one_fs: bool = True, job: dict[str, Any] | None = None,
              largest_n: int = 30) -> dict[str, Any]:
    """Synchronous scan. Returns {tree, largest, partial, entries, errors}. `job` is updated live (progress + cancel)."""
    job = job if job is not None else {"cancel": False}
    started = time.monotonic()
    root_dev = os.lstat(root).st_dev
    state = {"entries": 0, "bytes": 0, "errors": 0, "partial": False}
    big: list[tuple[int, str]] = []

    def check() -> None:
        if job.get("cancel") or state["entries"] > MAX_ENTRIES or time.monotonic() - started > max_seconds:
            state["partial"] = True

    def walk(path: str, name: str, depth: int) -> dict[str, Any]:
        node: dict[str, Any] = {"name": name, "path": path, "size": 0, "files": 0, "dir": True, "children": []}
        kids: list[dict[str, Any]] = node["children"]
        try:
            it = os.scandir(path)
        except OSError:
            state["errors"] += 1
            return node
        with it:
            while not state["partial"]:
                try:
                    e = next(it)
                except StopIteration:
                    break
                except OSError:
                    state["errors"] += 1
                    break
                state["entries"] += 1
                if state["entries"] % 512 == 0:
                    job["entries"] = state["entries"]
                    job["bytes"] = state["bytes"]
                    check()
                try:
                    if e.is_symlink():
                        st = e.stat(follow_symlinks=False)
                        kids.append({"name": e.name, "path": e.path, "size": 0, "files": 1, "dir": False, "link": True})
                        node["files"] += 1
                        continue
                    if e.is_dir(follow_symlinks=False):
                        if depth >= MAX_DEPTH:
                            continue
                        if one_fs and e.stat(follow_symlinks=False).st_dev != root_dev:
                            continue
                        sub = walk(e.path, e.name, depth + 1)
                        kids.append(sub)
                        node["size"] += sub["size"]
                        node["files"] += sub["files"]
                    else:
                        st = e.stat(follow_symlinks=False)
                        # allocated size like `du`, falling back to apparent size
                        sz = getattr(st, "st_blocks", 0) * 512 or st.st_size
                        state["bytes"] += sz
                        node["size"] += sz
                        node["files"] += 1
                        kids.append({"name": e.name, "path": e.path, "size": sz, "files": 1, "dir": False})
                        if len(big) < largest_n:
                            heapq.heappush(big, (sz, e.path))
                        elif sz > big[0][0]:
                            heapq.heapreplace(big, (sz, e.path))
                except OSError:
                    state["errors"] += 1
        return node

    def finish(node: dict[str, Any]) -> None:
        kids = node["children"]
        kids.sort(key=lambda k: k["size"], reverse=True)
        if len(kids) > top:
            rest = kids[top:]
            node["children"] = kids[:top]
            node["other"] = {"size": sum(k["size"] for k in rest), "count": len(rest)}

    root_node = walk(root, os.path.basename(root.rstrip(os.sep)) or root, 0)
    total = root_node["size"] or 1

    def prune(n: dict[str, Any]) -> None:
        if not n.get("dir"):
            return
        if n["size"] < total / 1000 and n is not root_node:
            n["children"] = []
            return
        finish(n)
        for c in n["children"]:
            prune(c)

    prune(root_node)
    return {"tree": root_node, "largest": [{"path": p, "size": s} for s, p in sorted(big, reverse=True)], "partial": state["partial"],
            "entries": state["entries"], "errors": state["errors"], "bytes": root_node["size"]}  # fmt: skip


class ScanIn(BaseModel):
    path: str = ""
    max_seconds: float = Field(default=30.0, gt=0, le=MAX_SECONDS)
    top: int = Field(default=30, ge=5, le=100)
    one_fs: bool = True


def _pub(job: dict[str, Any], with_result: bool) -> dict[str, Any]:
    out = {k: job[k] for k in ("id", "path", "state", "entries", "bytes", "message", "elapsed")}
    if with_result and job["state"] in ("done", "partial"):
        out["result"] = job["result"]
    return out


@router.post("/diskusage/scan")
async def start_scan(body: ScanIn, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    from pathlib import Path

    real = fs.resolve_path(kernel, body.path or str(Path.home()))
    if not os.path.isdir(real):
        raise HTTPException(400, "Not a folder")
    job: dict[str, Any] = {"id": uuid.uuid4().hex[:12], "path": real, "state": "running", "entries": 0, "bytes": 0, "message": "",
                           "elapsed": 0.0, "cancel": False, "result": None, "t0": time.monotonic()}  # fmt: skip
    with _lock:
        _jobs[job["id"]] = job
        for jid in sorted(_jobs, key=lambda k: _jobs[k]["t0"])[:-8]:
            if _jobs[jid]["state"] != "running":
                _jobs.pop(jid, None)

    async def run() -> None:
        try:
            res = await asyncio.to_thread(scan_tree, real, top=body.top, max_seconds=body.max_seconds, one_fs=body.one_fs, job=job)
            job["result"] = res
            job["state"] = "partial" if res["partial"] else "done"
            if res["partial"]:
                job["message"] = "Scan stopped early (time limit or cancelled); sizes are partial"
        except OSError as exc:
            job["state"], job["message"] = "error", str(exc)
        except Exception as exc:  # pragma: no cover
            job["state"], job["message"] = "error", f"Unexpected error: {str(exc)[:200]}"
        job["elapsed"] = round(time.monotonic() - job["t0"], 2)

    t = asyncio.create_task(run())
    _tasks.add(t)
    t.add_done_callback(_tasks.discard)
    return {"job": job["id"], "path": real}


@router.get("/diskusage/jobs/{jid}")
async def get_job(jid: str) -> dict[str, Any]:
    job = _jobs.get(jid)
    if not job:
        raise HTTPException(404, "Job not found")
    if job["state"] == "running":
        job["elapsed"] = round(time.monotonic() - job["t0"], 2)
    return _pub(job, True)


@router.post("/diskusage/jobs/{jid}/cancel")
async def cancel_job(jid: str) -> dict[str, Any]:
    job = _jobs.get(jid)
    if not job:
        raise HTTPException(404, "Job not found")
    job["cancel"] = True
    return {"ok": True}

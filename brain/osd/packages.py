"""Software packages: read-only search/list; install/remove ONLY through a Tier-2 safety-gate approval."""

from __future__ import annotations

import asyncio
import os
import re
import time
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from brain.osd.common import audit, have, kernel_of, new_id, run_cmd, utc_iso
from brain.osd.notifications import push_notification

router = APIRouter()

Source = Literal["apt", "flatpak", "snap"]
_Q_RE = re.compile(r"^[\w .+\-]{1,100}$")
_NAME_RE: dict[str, re.Pattern[str]] = {
    "apt": re.compile(r"^[a-z0-9][a-z0-9+.\-]{0,100}(:[a-z0-9]+)?$"),
    "flatpak": re.compile(r"^[A-Za-z0-9][A-Za-z0-9._\-]{1,200}$"),
    "snap": re.compile(r"^[a-z0-9][a-z0-9\-]{0,60}$"),
}
JOB_TIMEOUT = 900.0
jobs: dict[str, dict[str, Any]] = {}
_bg: set[asyncio.Task[Any]] = set()


class PkgBody(BaseModel):
    name: str
    source: Source = "apt"


def _check_q(q: str) -> str:
    q = q.strip()
    if q.startswith("-") or (q and not _Q_RE.match(q)):
        raise HTTPException(400, "Invalid search query")
    return q


async def _apt_search(q: str) -> list[dict[str, Any]]:
    if not have("apt-cache"):
        return []
    rc, out, _ = await run_cmd("apt-cache", "search", "--names-only", q, timeout=10)
    res = []
    for line in out.splitlines():
        name, _, desc = line.partition(" - ")
        if name:
            res.append({"name": name.strip(), "description": desc.strip(), "source": "apt"})
    return res


async def _flatpak_search(q: str) -> list[dict[str, Any]]:
    if not have("flatpak"):
        return []
    rc, out, _ = await run_cmd("flatpak", "search", "--columns=application,name,description", q, timeout=15)
    res = []
    if rc == 0:
        for line in out.splitlines():
            p = line.split("\t")
            if len(p) >= 2 and "." in p[0]:
                res.append({"name": p[0].strip(), "title": p[1].strip(), "description": (p[2] if len(p) > 2 else "").strip(), "source": "flatpak"})
    return res


async def _snap_search(q: str) -> list[dict[str, Any]]:
    if not have("snap"):
        return []
    rc, out, _ = await run_cmd("snap", "find", q, timeout=15)
    res = []
    if rc == 0:
        for line in out.splitlines()[1:]:
            p = line.split(None, 4)
            if len(p) >= 2:
                res.append({"name": p[0], "version": p[1], "description": p[4].strip() if len(p) > 4 else "", "source": "snap"})
    return res


@router.get("/packages/search")
async def packages_search(q: str, source: Source | None = None, limit: int = 50) -> dict[str, Any]:
    q = _check_q(q)
    if not q:
        return {"results": [], "sources": {}}
    wanted = [source] if source else ["apt", "flatpak", "snap"]
    fns = {"apt": _apt_search, "flatpak": _flatpak_search, "snap": _snap_search}
    avail = {"apt": have("apt-cache"), "flatpak": have("flatpak"), "snap": have("snap")}
    lists = await asyncio.gather(*(fns[s](q) for s in wanted))
    limit = max(1, min(limit, 200))
    results = [r for lst in lists for r in lst[:limit]]
    return {"results": results, "sources": {s: avail[s] for s in wanted}}


async def _dpkg_list() -> list[dict[str, Any]]:
    if not have("dpkg-query"):
        return []
    rc, out, _ = await run_cmd("dpkg-query", "-W", "-f=${Package}\t${Version}\t${binary:Summary}\n", timeout=15)
    res = []
    for line in out.splitlines():
        p = line.split("\t")
        if len(p) >= 2:
            res.append({"name": p[0], "version": p[1], "description": p[2] if len(p) > 2 else "", "source": "apt"})
    return res


async def _flatpak_list() -> list[dict[str, Any]]:
    if not have("flatpak"):
        return []
    rc, out, _ = await run_cmd("flatpak", "list", "--app", "--columns=application,name,version", timeout=10)
    res = []
    if rc == 0:
        for line in out.splitlines():
            p = line.split("\t")
            if p and p[0]:
                res.append({"name": p[0], "description": p[1] if len(p) > 1 else "", "version": p[2] if len(p) > 2 else "", "source": "flatpak"})
    return res


async def _snap_list() -> list[dict[str, Any]]:
    if not have("snap"):
        return []
    rc, out, _ = await run_cmd("snap", "list", timeout=10)
    res = []
    if rc == 0:
        for line in out.splitlines()[1:]:
            p = line.split()
            if len(p) >= 2:
                res.append({"name": p[0], "version": p[1], "description": "", "source": "snap"})
    return res


@router.get("/packages/installed")
async def packages_installed(q: str = "", source: Source | None = None, limit: int = 200) -> dict[str, Any]:
    q = q.strip().lower()
    fns = {"apt": _dpkg_list, "flatpak": _flatpak_list, "snap": _snap_list}
    wanted = [source] if source else list(fns)
    lists = await asyncio.gather(*(fns[s]() for s in wanted))
    items = [p for lst in lists for p in lst if not q or q in p["name"].lower() or q in p["description"].lower()]
    items.sort(key=lambda p: p["name"].lower())
    limit = max(1, min(limit, 1000))
    return {"packages": items[:limit], "total": len(items)}


async def _priv_prefix() -> list[str] | None:
    if os.geteuid() == 0:
        return []
    if have("sudo"):
        rc, _, _ = await run_cmd("sudo", "-n", "true", timeout=3)
        if rc == 0:
            return ["sudo", "-n"]
    if have("pkexec"):
        return ["pkexec"]
    return None


async def _build_cmd(action: str, name: str, source: str) -> list[str] | None:
    if source == "flatpak":
        if not have("flatpak"):
            return None
        return ["flatpak", "install", "--user", "-y", "flathub", name] if action == "install" else ["flatpak", "uninstall", "-y", name]
    binary = "apt-get" if source == "apt" else "snap"
    if not have(binary):
        return None
    prefix = await _priv_prefix()
    if prefix is None:
        return None
    verb = "install" if action == "install" else "remove"
    return [*prefix, *( ["apt-get", verb, "-y"] if source == "apt" else ["snap", verb] ), name]


def _set(job: dict[str, Any], status: str, message: str = "") -> None:
    job.update(status=status, message=message[:500], updated_at=utc_iso())


async def _run_job(kernel: Any, job: dict[str, Any]) -> None:
    from brain.safety.gate import SafetyDeniedError

    tool = f"os.package_{job['action']}"
    args = {"name": job["name"], "source": job["source"]}
    try:
        await kernel.safety_gate.authorize(tool, args, device_id="os-shell")
    except SafetyDeniedError as exc:
        _set(job, "denied", str(exc))
        await audit(kernel, tool, "denied", str(exc)[:200], args)
        return
    except Exception as exc:  # pragma: no cover - defensive
        _set(job, "failed", str(exc))
        return
    _set(job, "running")
    cmd = await _build_cmd(job["action"], job["name"], job["source"])
    if cmd is None:
        _set(job, "failed", f"{job['source']} tooling or privileges are not available on this system")
    else:
        rc, out, err = await run_cmd(*cmd, timeout=JOB_TIMEOUT, env={"DEBIAN_FRONTEND": "noninteractive"})
        _set(job, "done" if rc == 0 else "failed", (err.strip() or out.strip())[-400:] if rc else "completed")
    await audit(kernel, tool, "executed" if job["status"] == "done" else "failed", job["message"][:200], args)
    await push_notification(
        kernel,
        f"{job['name']} {'installed' if job['action'] == 'install' else 'removed'}" if job["status"] == "done" else f"Package {job['action']} failed: {job['name']}",
        job["message"][:200], app="packages", level="success" if job["status"] == "done" else "error",
    )  # fmt: skip


async def _request(request: Request, action: str, body: PkgBody) -> JSONResponse:
    kernel = kernel_of(request)
    name = body.name.strip()
    if not _NAME_RE[body.source].match(name):
        raise HTTPException(400, "Invalid package name")
    job = {
        "id": new_id(), "action": action, "name": name, "source": body.source,
        "status": "pending_approval", "message": "", "created_at": utc_iso(), "updated_at": utc_iso(),
    }  # fmt: skip
    jobs[job["id"]] = job
    while len(jobs) > 50:
        jobs.pop(next(iter(jobs)))
    await audit(kernel, f"os.package_{action}", "requested", "awaiting approval", {"name": name, "source": body.source})
    task = asyncio.get_running_loop().create_task(_run_job(kernel, job))
    _bg.add(task)
    task.add_done_callback(_bg.discard)
    return JSONResponse({"ok": True, "job_id": job["id"], "status": "pending_approval", "job": job}, status_code=202)


@router.post("/packages/install")
async def packages_install(body: PkgBody, request: Request) -> JSONResponse:
    return await _request(request, "install", body)


@router.post("/packages/remove")
async def packages_remove(body: PkgBody, request: Request) -> JSONResponse:
    return await _request(request, "remove", body)


@router.get("/packages/jobs")
async def packages_jobs() -> dict[str, Any]:
    return {"jobs": list(reversed(jobs.values())), "ts": time.time()}


@router.get("/packages/jobs/{job_id}")
async def packages_job(job_id: str) -> dict[str, Any]:
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(404, "Job not found")
    return job

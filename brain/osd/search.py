"""Global search aggregation (spotlight): apps, files, notes, tasks, processes, memory, commands."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import psutil
from fastapi import APIRouter, Query, Request

from brain.osd.apps import installed_apps
from brain.osd.common import db_all, kernel_of, like_escape
from brain.osd.fs import _real, search_names
from brain.osd.system import user_of

router = APIRouter()

COMMANDS = [
    {"id": "cmd.lock", "title": "Lock screen", "action": "lock", "keywords": "lock screen secure"},
    {"id": "cmd.terminal", "title": "Open Terminal", "action": "open_app", "args": {"app": "terminal"}, "keywords": "terminal shell console"},
    {"id": "cmd.files", "title": "Open Files", "action": "open_app", "args": {"app": "files"}, "keywords": "files explorer folder"},
    {"id": "cmd.settings", "title": "Open Settings", "action": "open_app", "args": {"app": "settings"}, "keywords": "settings preferences"},
    {"id": "cmd.notes", "title": "Open Notes", "action": "open_app", "args": {"app": "notes"}, "keywords": "notes write"},
    {"id": "cmd.tasks", "title": "Open Tasks", "action": "open_app", "args": {"app": "tasks"}, "keywords": "tasks todo"},
    {"id": "cmd.calendar", "title": "Open Calendar", "action": "open_app", "args": {"app": "calendar"}, "keywords": "calendar events schedule"},
    {"id": "cmd.monitor", "title": "Open System Monitor", "action": "open_app", "args": {"app": "monitor"}, "keywords": "system monitor processes cpu memory"},
]  # fmt: skip


async def _notes(kernel: Any, q: str, limit: int) -> list[dict[str, Any]]:
    pat = like_escape(q)
    rows = await db_all(
        kernel,
        "SELECT id,title,body FROM os_notes WHERE title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' OR tags_json LIKE ? ESCAPE '\\' "
        "ORDER BY pinned DESC, updated_at DESC LIMIT ?",
        (pat, pat, pat, limit),
    )
    out = []
    for r in rows:
        body = r["body"]
        i = body.lower().find(q.lower())
        snippet = body[max(0, i - 30) : i + 90].replace("\n", " ") if i >= 0 else body[:100].replace("\n", " ")
        out.append({"id": r["id"], "title": r["title"], "snippet": snippet})
    return out


async def _tasks(kernel: Any, q: str, limit: int) -> list[dict[str, Any]]:
    pat = like_escape(q)
    rows = await db_all(
        kernel,
        "SELECT id,title,done,due_at FROM os_tasks WHERE title LIKE ? ESCAPE '\\' OR notes LIKE ? ESCAPE '\\' "
        "ORDER BY done ASC, created_at DESC LIMIT ?",
        (pat, pat, limit),
    )
    return [{"id": r["id"], "title": r["title"], "done": bool(r["done"]), "due_at": r["due_at"]} for r in rows]


def _processes(q: str, limit: int) -> list[dict[str, Any]]:
    ql = q.lower()
    out = []
    for p in psutil.process_iter(["pid", "name", "uids"]):
        n = p.info.get("name") or ""
        if ql in n.lower() or ql == str(p.info["pid"]):
            out.append({"pid": p.info["pid"], "name": n, "user": user_of(p.info)})
            if len(out) >= limit:
                break
    return out


async def _memory(kernel: Any, q: str, limit: int) -> list[dict[str, Any]]:
    res = await asyncio.wait_for(kernel.memory_engine.search_memories(query=q, limit=limit), timeout=1.5)
    return [{"id": m.get("id"), "text": m.get("text", ""), "category": (m.get("metadata") or {}).get("category")} for m in res]


def _commands(q: str, limit: int) -> list[dict[str, Any]]:
    ql = q.lower()
    out = []
    for c in COMMANDS:
        if ql in c["title"].lower() or ql in c["keywords"]:
            out.append({k: v for k, v in c.items() if k != "keywords"})
    return out[:limit]


def _apps(q: str, limit: int) -> list[dict[str, Any]]:
    ql = q.lower()
    hits = [a for a in installed_apps() if ql in a["name"].lower() or ql in a["id"].lower() or ql in a["comment"].lower()]
    hits.sort(key=lambda a: (not a["name"].lower().startswith(ql), a["name"].lower()))
    return [{"id": a["id"], "name": a["name"], "exec": a["exec"], "icon": a["icon"]} for a in hits[:limit]]


@router.get("/search")
async def global_search(request: Request, q: str = "", limit: int = Query(8, ge=1, le=50)) -> dict[str, Any]:
    kernel = kernel_of(request)
    q = q.strip()
    empty: dict[str, Any] = {k: [] for k in ("apps", "files", "notes", "tasks", "processes", "memory", "commands")}
    if not q:
        return empty
    roots = [_real(Path.home()), _real(kernel.settings.workspace_dir)]
    results = await asyncio.gather(
        asyncio.to_thread(_apps, q, limit),
        asyncio.to_thread(search_names, roots, q, limit, 0.8),
        _notes(kernel, q, limit),
        _tasks(kernel, q, limit),
        asyncio.to_thread(_processes, q, limit),
        _memory(kernel, q, limit),
        asyncio.to_thread(_commands, q, limit),
        return_exceptions=True,
    )
    for key, res in zip(empty, results):
        empty[key] = [] if isinstance(res, BaseException) else res
    return empty

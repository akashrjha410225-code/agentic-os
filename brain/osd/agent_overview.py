"""Agent overview for the shell: tasks, approvals, audit, MCP servers, skills, models, memory."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Query, Request

from brain.osd.common import kernel_of

router = APIRouter()


async def _models(kernel: Any) -> list[str]:
    try:
        return await asyncio.wait_for(kernel.router.list_available_models(), timeout=2.0)
    except Exception:
        return []


async def _memory_count(kernel: Any) -> int:
    try:
        return int(await asyncio.to_thread(kernel.memory_engine._memories.count))
    except Exception:
        return 0


def _mcp(kernel: Any) -> list[dict[str, Any]]:
    host = kernel.mcp_host
    tools = host.list_tools()
    connected = set(getattr(host, "_sessions", {}).keys())
    out = []
    for name, entry in kernel.settings.mcp_servers.items():
        n = sum(1 for t in tools if t.server_name == name)
        status = "disabled" if not entry.enabled else ("connected" if name in connected else "offline")
        out.append({"name": name, "tools": n, "status": status, "description": entry.description})
    return out


@router.get("/agent/overview")
async def agent_overview(request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    tasks, pending, audit_recent, skills, models, mem = await asyncio.gather(
        kernel.store.list_tasks(limit=20),
        kernel.safety_gate.list_pending(),
        kernel.store.get_audit_logs(limit=20),
        kernel.store.list_skills(),
        _models(kernel),
        _memory_count(kernel),
    )
    return {
        "tasks": tasks,
        "approvals_pending": [p.model_dump() for p in pending],
        "audit_recent": audit_recent,
        "mcp_servers": _mcp(kernel),
        "skills": [{"name": s["name"], "description": s["description"]} for s in skills],
        "models": models,
        "memory_count": mem,
    }


@router.get("/agent/audit")
async def agent_audit(request: Request, limit: int = Query(200, ge=1, le=2000), q: str = "") -> dict[str, Any]:
    kernel = kernel_of(request)
    ql = q.strip().lower()
    rows = await kernel.store.get_audit_logs(limit=5000 if ql else limit)
    if ql:
        rows = [
            r for r in rows
            if ql in f"{r['tool_name']} {r['decision']} {r['reason']} {r['device_id']} {r['args']}".lower()
        ]  # fmt: skip
    return {"audit": rows[:limit], "count": len(rows[:limit])}

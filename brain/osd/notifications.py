"""Persistent notifications (SQLite `os_notifications`) + os_event push."""

from __future__ import annotations

import json
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from brain.osd.common import db_all, db_exec, db_one, emit, jloads, kernel_of, new_id, utc_iso

router = APIRouter()

Level = Literal["info", "success", "warning", "error", "agent"]
MAX_KEEP = 1000


class NotifAction(BaseModel):
    label: str
    action: str
    args: dict[str, Any] = Field(default_factory=dict)


class NotifIn(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    body: str = Field(default="", max_length=4000)
    app: str = Field(default="system", max_length=64)
    level: Level = "info"
    actions: list[NotifAction] = Field(default_factory=list, max_length=6)
    icon: str | None = Field(default=None, max_length=300)


def _row(r: Any) -> dict[str, Any]:
    return {
        "id": r["id"], "app": r["app"], "title": r["title"], "body": r["body"], "level": r["level"],
        "created_at": r["created_at"], "read": bool(r["read"]), "dismissed": bool(r["dismissed"]),
        "actions": jloads(r["actions_json"], []), "icon": r["icon"],
    }  # fmt: skip


async def push_notification(
    kernel: Any,
    title: str,
    body: str = "",
    app: str = "system",
    level: str = "info",
    actions: list[dict[str, Any]] | None = None,
    icon: str | None = None,
) -> dict[str, Any]:
    """Create a notification, persist it and broadcast an `os_event` (kind=notification)."""
    if level not in ("info", "success", "warning", "error", "agent"):
        level = "info"
    nid = new_id()
    await db_exec(
        kernel,
        "INSERT INTO os_notifications(id, app, title, body, level, created_at, actions_json, icon) VALUES (?,?,?,?,?,?,?,?)",
        (nid, app, title[:300], body[:4000], level, utc_iso(), json.dumps(actions or []), icon),
    )
    await db_exec(
        kernel,
        "DELETE FROM os_notifications WHERE rowid NOT IN (SELECT rowid FROM os_notifications ORDER BY rowid DESC LIMIT ?)",
        (MAX_KEEP,),
    )
    row = await db_one(kernel, "SELECT * FROM os_notifications WHERE id=?", (nid,))
    notif = _row(row)
    await emit(kernel, "notification", notification=notif)
    return notif


@router.get("/notifications")
async def list_notifications(request: Request, unread: int = 0, limit: int = Query(100, ge=1, le=1000)) -> dict[str, Any]:
    kernel = kernel_of(request)
    where = "dismissed=0" + (" AND read=0" if unread else "")
    rows = await db_all(kernel, f"SELECT * FROM os_notifications WHERE {where} ORDER BY rowid DESC LIMIT ?", (limit,))
    cnt = await db_one(kernel, "SELECT COUNT(*) AS n FROM os_notifications WHERE dismissed=0 AND read=0")
    items = [_row(r) for r in rows]
    return {"notifications": items, "unread": cnt["n"] if cnt else 0}


@router.post("/notifications")
async def create_notification(body: NotifIn, request: Request) -> dict[str, Any]:
    return await push_notification(
        kernel_of(request), body.title, body.body, body.app, body.level,
        [a.model_dump() for a in body.actions], body.icon,
    )  # fmt: skip


@router.post("/notifications/read-all")
async def read_all(request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    n = await db_exec(kernel, "UPDATE os_notifications SET read=1 WHERE read=0")
    await emit(kernel, "notification_update", id=None, all=True, read=True)
    return {"ok": True, "updated": n}


@router.post("/notifications/{nid}/read")
async def mark_read(nid: str, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    if not await db_exec(kernel, "UPDATE os_notifications SET read=1 WHERE id=?", (nid,)):
        raise HTTPException(404, "Notification not found")
    await emit(kernel, "notification_update", id=nid, read=True)
    return {"ok": True, "id": nid}


@router.post("/notifications/{nid}/dismiss")
async def dismiss(nid: str, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    if not await db_exec(kernel, "UPDATE os_notifications SET dismissed=1, read=1 WHERE id=?", (nid,)):
        raise HTTPException(404, "Notification not found")
    await emit(kernel, "notification_update", id=nid, dismissed=True)
    return {"ok": True, "id": nid}


@router.delete("/notifications")
async def clear(request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    n = await db_exec(kernel, "DELETE FROM os_notifications")
    await emit(kernel, "notification_update", cleared=True)
    return {"ok": True, "removed": n}

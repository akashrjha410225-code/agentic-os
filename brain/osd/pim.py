"""Personal data: notes, tasks, calendar events and the reminder loop (SQLite tables `os_*`)."""

from __future__ import annotations

import asyncio
import calendar
import json
import logging
import time
from datetime import datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field, field_validator

from brain.osd.common import db_all, db_exec, db_one, emit, jloads, kernel_of, like_escape, new_id, utc_iso
from brain.osd.notifications import push_notification

logger = logging.getLogger("openagent.osd.pim")
router = APIRouter()

Recurrence = Literal["daily", "weekly", "monthly"]


# --------------------------------------------------------------------------- time helpers


def parse_dt(s: str) -> datetime:
    return datetime.fromisoformat(s.strip())


def ts(dt: datetime) -> float:
    return (dt.astimezone() if dt.tzinfo is None else dt).timestamp()


def _valid_iso(v: str | None) -> str | None:
    if v is None or v == "":
        return None
    try:
        parse_dt(v)
    except (ValueError, AttributeError):
        raise ValueError("must be an ISO-8601 date/time") from None
    return v


def shift(dt: datetime, rec: str | None, n: int) -> datetime:
    """Move ``dt`` by ``n`` recurrence periods, keeping the *local wall-clock time* (so a 09:00 event stays at
    09:00 across daylight-saving changes even though it is stored in UTC)."""
    if not rec or n == 0:
        return dt
    if dt.tzinfo is not None:
        local = dt.astimezone().replace(tzinfo=None)
        return _shift_naive(local, rec, n).astimezone().astimezone(dt.tzinfo)
    return _shift_naive(dt, rec, n)


def _shift_naive(dt: datetime, rec: str, n: int) -> datetime:
    if rec == "daily":
        return dt + timedelta(days=n)
    if rec == "weekly":
        return dt + timedelta(weeks=n)
    months = dt.month - 1 + n
    year, month = dt.year + months // 12, months % 12 + 1
    day = min(dt.day, calendar.monthrange(year, month)[1])
    return dt.replace(year=year, month=month, day=day)


_PERIOD = {"daily": 86400, "weekly": 7 * 86400, "monthly": 31 * 86400}


def occurrence_at_or_after(start: datetime, rec: str | None, after_ts: float) -> tuple[int, datetime] | None:
    """First occurrence whose start >= after_ts (non-recurring: the base event only)."""
    if not rec:
        return (0, start) if ts(start) >= after_ts else None
    n = max(0, int((after_ts - ts(start)) // _PERIOD[rec]) - 1)
    for _ in range(2000):
        occ = shift(start, rec, n)
        if ts(occ) >= after_ts:
            return n, occ
        n += 1
    return None


# --------------------------------------------------------------------------- notes


class NoteIn(BaseModel):
    title: str = Field(default="Untitled", max_length=300)
    body: str = Field(default="", max_length=500_000)
    tags: list[str] = Field(default_factory=list, max_length=50)
    pinned: bool = False
    color: str | None = Field(default="", max_length=32)  # null = no colour


class NoteUpdate(BaseModel):
    title: str | None = Field(default=None, max_length=300)
    body: str | None = Field(default=None, max_length=500_000)
    tags: list[str] | None = Field(default=None, max_length=50)
    pinned: bool | None = None
    color: str | None = Field(default=None, max_length=32)


def _note(r: Any) -> dict[str, Any]:
    return {
        "id": r["id"], "title": r["title"], "body": r["body"], "tags": jloads(r["tags_json"], []),
        "pinned": bool(r["pinned"]), "color": r["color"], "created_at": r["created_at"], "updated_at": r["updated_at"],
    }  # fmt: skip


@router.get("/notes")
async def list_notes(request: Request, q: str = "", limit: int = Query(500, ge=1, le=5000)) -> dict[str, Any]:
    kernel = kernel_of(request)
    if q.strip():
        pat = like_escape(q.strip())
        rows = await db_all(
            kernel,
            "SELECT * FROM os_notes WHERE title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' OR tags_json LIKE ? ESCAPE '\\' "
            "ORDER BY pinned DESC, updated_at DESC LIMIT ?",
            (pat, pat, pat, limit),
        )
    else:
        rows = await db_all(kernel, "SELECT * FROM os_notes ORDER BY pinned DESC, updated_at DESC LIMIT ?", (limit,))
    return {"notes": [_note(r) for r in rows]}


@router.post("/notes")
async def create_note(body: NoteIn, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    nid, now = new_id(), utc_iso()
    await db_exec(
        kernel,
        "INSERT INTO os_notes(id,title,body,tags_json,pinned,color,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
        (nid, body.title, body.body, json.dumps(body.tags), int(body.pinned), body.color or "", now, now),
    )
    return _note(await db_one(kernel, "SELECT * FROM os_notes WHERE id=?", (nid,)))


@router.get("/notes/{nid}")
async def get_note(nid: str, request: Request) -> dict[str, Any]:
    row = await db_one(kernel_of(request), "SELECT * FROM os_notes WHERE id=?", (nid,))
    if not row:
        raise HTTPException(404, "Note not found")
    return _note(row)


@router.put("/notes/{nid}")
async def update_note(nid: str, body: NoteUpdate, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    data = body.model_dump(exclude_unset=True)
    if "color" in data and data["color"] is None:
        data["color"] = ""  # null clears the colour
    data = {k: v for k, v in data.items() if v is not None}
    sets, vals = [], []
    for k, v in data.items():
        sets.append("tags_json=?" if k == "tags" else f"{k}=?")
        vals.append(json.dumps(v) if k == "tags" else (int(v) if k == "pinned" else v))
    sets.append("updated_at=?")
    vals += [utc_iso(), nid]
    if not await db_exec(kernel, f"UPDATE os_notes SET {', '.join(sets)} WHERE id=?", vals):
        raise HTTPException(404, "Note not found")
    return _note(await db_one(kernel, "SELECT * FROM os_notes WHERE id=?", (nid,)))


@router.delete("/notes/{nid}")
async def delete_note(nid: str, request: Request) -> dict[str, Any]:
    if not await db_exec(kernel_of(request), "DELETE FROM os_notes WHERE id=?", (nid,)):
        raise HTTPException(404, "Note not found")
    return {"ok": True, "id": nid}


# --------------------------------------------------------------------------- tasks


class TaskIn(BaseModel):
    title: str = Field(min_length=1, max_length=500)
    notes: str = Field(default="", max_length=20_000)
    done: bool = False
    priority: int = Field(default=0, ge=0, le=3)
    due_at: str | None = None
    list: str = Field(default="inbox", max_length=64)

    @field_validator("due_at")
    @classmethod
    def _v_due(cls, v: str | None) -> str | None:
        return _valid_iso(v)


class TaskUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=500)
    notes: str | None = Field(default=None, max_length=20_000)
    done: bool | None = None
    priority: int | None = Field(default=None, ge=0, le=3)
    due_at: str | None = None
    list: str | None = Field(default=None, max_length=64)

    @field_validator("due_at")
    @classmethod
    def _v_due(cls, v: str | None) -> str | None:
        return _valid_iso(v)


def _task(r: Any) -> dict[str, Any]:
    return {
        "id": r["id"], "title": r["title"], "notes": r["notes"], "done": bool(r["done"]), "priority": r["priority"],
        "due_at": r["due_at"], "list": r["list"], "created_at": r["created_at"], "completed_at": r["completed_at"],
    }  # fmt: skip


@router.get("/tasks")
async def list_tasks(request: Request, done: int | None = None, list: str | None = None) -> dict[str, Any]:
    kernel = kernel_of(request)
    where, vals = [], []
    if done is not None:
        where.append("done=?")
        vals.append(int(bool(done)))
    if list:
        where.append("list=?")
        vals.append(list)
    sql = "SELECT * FROM os_tasks" + (f" WHERE {' AND '.join(where)}" if where else "")
    sql += " ORDER BY done ASC, (due_at IS NULL) ASC, due_at ASC, priority DESC, created_at DESC LIMIT 2000"
    rows = await db_all(kernel, sql, vals)
    return {"tasks": [_task(r) for r in rows]}


@router.post("/tasks")
async def create_task(body: TaskIn, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    tid, now = new_id(), utc_iso()
    await db_exec(
        kernel,
        "INSERT INTO os_tasks(id,title,notes,done,priority,due_at,list,created_at,completed_at) VALUES (?,?,?,?,?,?,?,?,?)",
        (tid, body.title, body.notes, int(body.done), body.priority, body.due_at, body.list, now, now if body.done else None),
    )
    return _task(await db_one(kernel, "SELECT * FROM os_tasks WHERE id=?", (tid,)))


@router.put("/tasks/{tid}")
async def update_task(tid: str, body: TaskUpdate, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    data = body.model_dump(exclude_unset=True)
    data = {k: v for k, v in data.items() if v is not None or k == "due_at"}
    sets, vals = [], []
    for k, v in data.items():
        if k == "done":
            sets += ["done=?", "completed_at=?"]
            vals += [int(v), utc_iso() if v else None]
            if not v:
                sets.append("reminded=0")
        else:
            sets.append(f"{k}=?")
            vals.append(v or None if k == "due_at" else v)
            if k == "due_at":
                sets.append("reminded=0")
    if not sets:
        row = await db_one(kernel, "SELECT * FROM os_tasks WHERE id=?", (tid,))
    else:
        vals.append(tid)
        if not await db_exec(kernel, f"UPDATE os_tasks SET {', '.join(sets)} WHERE id=?", vals):
            raise HTTPException(404, "Task not found")
        row = await db_one(kernel, "SELECT * FROM os_tasks WHERE id=?", (tid,))
    if not row:
        raise HTTPException(404, "Task not found")
    return _task(row)


@router.delete("/tasks/{tid}")
async def delete_task(tid: str, request: Request) -> dict[str, Any]:
    if not await db_exec(kernel_of(request), "DELETE FROM os_tasks WHERE id=?", (tid,)):
        raise HTTPException(404, "Task not found")
    return {"ok": True, "id": tid}


# --------------------------------------------------------------------------- calendar


class EventIn(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    description: str = Field(default="", max_length=20_000)
    start: str
    end: str | None = None
    all_day: bool = False
    color: str = Field(default="", max_length=32)
    location: str = Field(default="", max_length=300)
    remind_minutes: int | None = Field(default=None, ge=0, le=60 * 24 * 30)
    recurrence: Recurrence | None = None

    @field_validator("start", "end")
    @classmethod
    def _v_iso(cls, v: str | None) -> str | None:
        return _valid_iso(v)


class EventUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=300)
    description: str | None = Field(default=None, max_length=20_000)
    start: str | None = None
    end: str | None = None
    all_day: bool | None = None
    color: str | None = Field(default=None, max_length=32)
    location: str | None = Field(default=None, max_length=300)
    remind_minutes: int | None = Field(default=None, ge=0, le=60 * 24 * 30)
    recurrence: Recurrence | None = None

    @field_validator("start", "end")
    @classmethod
    def _v_iso(cls, v: str | None) -> str | None:
        return _valid_iso(v)


def _event(r: Any) -> dict[str, Any]:
    return {
        "id": r["id"], "title": r["title"], "description": r["description"], "start": r["start"], "end": r["end"],
        "all_day": bool(r["all_day"]), "color": r["color"], "location": r["location"],
        "remind_minutes": r["remind_minutes"], "recurrence": r["recurrence"],
    }  # fmt: skip


def _default_end(start: str, all_day: bool) -> str:
    dt = parse_dt(start)
    return (dt if all_day else dt + timedelta(hours=1)).isoformat()


@router.get("/calendar/events")
async def list_events(request: Request, start: str | None = None, end: str | None = None, expand: int = 0) -> dict[str, Any]:
    kernel = kernel_of(request)
    try:
        q_start = ts(parse_dt(start)) if start else None
        q_end = ts(parse_dt(end)) if end else None
    except ValueError:
        raise HTTPException(422, "start/end must be ISO-8601") from None
    rows = await db_all(kernel, "SELECT * FROM os_events ORDER BY start ASC LIMIT 5000")
    out: list[dict[str, Any]] = []
    for r in rows:
        ev = _event(r)
        try:
            s_dt, e_dt = parse_dt(ev["start"]), parse_dt(ev["end"])
        except ValueError:
            continue
        dur = ts(e_dt) - ts(s_dt)
        rec = ev["recurrence"]
        if not rec:
            if (q_end is not None and ts(s_dt) > q_end) or (q_start is not None and ts(e_dt) < q_start):
                continue
            out.append(ev)
        elif not expand:
            if q_end is None or ts(s_dt) <= q_end:
                out.append(ev)
        else:
            lo = q_start if q_start is not None else ts(s_dt)
            hi = q_end if q_end is not None else lo + 90 * 86400
            got = occurrence_at_or_after(s_dt, rec, lo - dur)
            n_emitted = 0
            while got and n_emitted < 500:
                n, occ = got
                if ts(occ) > hi:
                    break
                inst = dict(ev, start=occ.isoformat(), end=(occ + (e_dt - s_dt)).isoformat(), occurrence=n, series_id=ev["id"])
                out.append(inst)
                n_emitted += 1
                got = (n + 1, shift(s_dt, rec, n + 1))
    return {"events": out}


@router.post("/calendar/events")
async def create_event(body: EventIn, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    eid = new_id()
    if not body.start:
        raise HTTPException(422, "start is required")
    end = body.end or _default_end(body.start, body.all_day)
    if ts(parse_dt(end)) < ts(parse_dt(body.start)):
        raise HTTPException(422, "end must not be before start")
    await db_exec(
        kernel,
        'INSERT INTO os_events(id,title,description,start,"end",all_day,color,location,remind_minutes,recurrence) VALUES (?,?,?,?,?,?,?,?,?,?)',
        (eid, body.title, body.description, body.start, end, int(body.all_day), body.color, body.location,
         body.remind_minutes, body.recurrence),
    )  # fmt: skip
    return _event(await db_one(kernel, "SELECT * FROM os_events WHERE id=?", (eid,)))


@router.put("/calendar/events/{eid}")
async def update_event(eid: str, body: EventUpdate, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    data = body.model_dump(exclude_unset=True)
    data = {k: v for k, v in data.items() if v is not None or k in ("remind_minutes", "recurrence")}
    cur = await db_one(kernel, "SELECT * FROM os_events WHERE id=?", (eid,))
    if not cur:
        raise HTTPException(404, "Event not found")
    new_start = data.get("start", cur["start"])
    new_end = data.get("end", cur["end"])
    if ts(parse_dt(new_end)) < ts(parse_dt(new_start)):
        raise HTTPException(422, "end must not be before start")
    sets, vals = [], []
    for k, v in data.items():
        sets.append('"end"=?' if k == "end" else f"{k}=?")
        vals.append(int(v) if k == "all_day" else v)
    if any(k in data for k in ("start", "remind_minutes", "recurrence")):
        sets.append("last_reminded=NULL")
    if sets:
        await db_exec(kernel, f"UPDATE os_events SET {', '.join(sets)} WHERE id=?", [*vals, eid])
    return _event(await db_one(kernel, "SELECT * FROM os_events WHERE id=?", (eid,)))


@router.delete("/calendar/events/{eid}")
async def delete_event(eid: str, request: Request) -> dict[str, Any]:
    if not await db_exec(kernel_of(request), "DELETE FROM os_events WHERE id=?", (eid,)):
        raise HTTPException(404, "Event not found")
    return {"ok": True, "id": eid}


# --------------------------------------------------------------------------- reminder loop

GRACE_S = 300  # an occurrence that began more than 5 min ago is considered stale (e.g. brain was down)
STALE_TASK_S = 86400


async def reminder_tick(kernel: Any, now: float | None = None) -> int:
    """Fire all due task/event reminders once. Returns the number of reminders fired."""
    now = time.time() if now is None else now
    fired = 0

    for r in await db_all(kernel, "SELECT * FROM os_tasks WHERE done=0 AND reminded=0 AND due_at IS NOT NULL"):
        try:
            due = ts(parse_dt(r["due_at"]))
        except ValueError:
            continue
        if due > now:
            continue
        await db_exec(kernel, "UPDATE os_tasks SET reminded=1 WHERE id=?", (r["id"],))
        if now - due > STALE_TASK_S:
            continue
        await push_notification(
            kernel, f"Task due: {r['title']}", r["notes"][:200], app="tasks", level="warning",
            actions=[{"label": "Open Tasks", "action": "open_app", "args": {"app": "tasks"}}],
        )  # fmt: skip
        await emit(kernel, "reminder", kind_of="task", id=r["id"], title=r["title"])
        fired += 1

    for r in await db_all(kernel, "SELECT * FROM os_events WHERE remind_minutes IS NOT NULL"):
        try:
            start = parse_dt(r["start"])
        except ValueError:
            continue
        got = occurrence_at_or_after(start, r["recurrence"], now - GRACE_S)
        if not got:
            continue
        _, occ = got
        key = occ.isoformat()
        if r["last_reminded"] == key or now < ts(occ) - r["remind_minutes"] * 60:
            continue
        await db_exec(kernel, "UPDATE os_events SET last_reminded=? WHERE id=?", (key, r["id"]))
        mins = max(0, round((ts(occ) - now) / 60))
        when = "now" if mins == 0 else f"in {mins} min"
        body = f"Starts {when} ({occ.astimezone().strftime('%H:%M')})" + (f" at {r['location']}" if r["location"] else "")
        await push_notification(
            kernel, f"Upcoming: {r['title']}", body, app="calendar", level="info",
            actions=[{"label": "Open Calendar", "action": "open_app", "args": {"app": "calendar"}}],
        )  # fmt: skip
        await emit(kernel, "reminder", kind_of="event", id=r["id"], title=r["title"])
        fired += 1
    return fired


class ReminderLoop:
    def __init__(self, kernel: Any, interval: float = 20.0) -> None:
        self.kernel = kernel
        self.interval = interval
        self._task: asyncio.Task[None] | None = None

    async def _run(self) -> None:
        while True:
            try:
                await reminder_tick(self.kernel)
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("reminder tick failed")
            await asyncio.sleep(self.interval)

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.get_running_loop().create_task(self._run())

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task:
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):
                pass

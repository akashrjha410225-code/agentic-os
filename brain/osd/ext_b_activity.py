"""Screen Time / Activity: which OS app windows had focus, and for how long (local only, opt-in).

The shell reports focus changes (`POST /api/os/activity/focus {app, title?}`) plus a once-a-minute heartbeat. Tracking is
OFF by default (pref `activity_tracking`): while off the endpoint discards every report and nothing is stored. Window
titles are accepted for API compatibility but never stored - only the app id is. Data: daily per-app totals, hourly
totals and focus sessions, with a retention window (pref `activity_retention_days`, default 30), export and delete-all.
Gaps longer than MAX_GAP_S between reports (sleep, closed tab) are not counted as focus time.
"""

from __future__ import annotations

import json
import re
import time
from collections import defaultdict
from datetime import datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from brain.osd.common import db_all, db_exec, db_one, kernel_of
from brain.osd.prefs import get_prefs

router = APIRouter()

MAX_GAP_S = 180.0
MIN_SESSION_S = 3.0
DEFAULT_RETENTION = 30
_APP_RE = re.compile(r"^[A-Za-z0-9_.:\-]{1,64}$")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS os_activity_daily (day TEXT NOT NULL, app TEXT NOT NULL, seconds REAL NOT NULL DEFAULT 0, switches INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day, app));
CREATE TABLE IF NOT EXISTS os_activity_hourly (day TEXT NOT NULL, hour INTEGER NOT NULL, seconds REAL NOT NULL DEFAULT 0, PRIMARY KEY(day, hour));
CREATE TABLE IF NOT EXISTS os_activity_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, app TEXT NOT NULL, start REAL NOT NULL, seconds REAL NOT NULL);
CREATE INDEX IF NOT EXISTS idx_actsess_day ON os_activity_sessions(day);
"""

clock = time.time  # monkeypatched in tests
_ensured: set[int] = set()
_current: dict[int, dict[str, Any]] = {}  # per store: {"app", "last", "start", "dur"}


def _ensure(kernel: Any) -> None:
    if id(kernel.store) not in _ensured:
        kernel.store._conn.executescript(_SCHEMA)
        kernel.store._conn.commit()
        _ensured.add(id(kernel.store))


def _day(t: float) -> str:
    return datetime.fromtimestamp(t).strftime("%Y-%m-%d")


class FocusIn(BaseModel):
    app: str | None = Field(default=None, max_length=64)
    title: str | None = Field(default=None, max_length=300)  # accepted, never stored


class SettingsIn(BaseModel):
    enabled: bool | None = None
    retention_days: int | None = Field(default=None, ge=1, le=365)


async def _settings(kernel: Any) -> dict[str, Any]:
    p = await get_prefs(kernel)
    days = p.get("activity_retention_days")
    return {"enabled": bool(p.get("activity_tracking", False)), "retention_days": days if isinstance(days, int) and 1 <= days <= 365 else DEFAULT_RETENTION}


async def _set_pref(kernel: Any, key: str, value: Any) -> None:
    await db_exec(kernel, "INSERT INTO os_prefs(key,value_json) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json", (key, json.dumps(value)))


async def _credit(kernel: Any, app: str, t_end: float, secs: float) -> None:
    if secs <= 0:
        return
    d = _day(t_end)
    await db_exec(kernel, "INSERT INTO os_activity_daily(day,app,seconds) VALUES(?,?,?) ON CONFLICT(day,app) DO UPDATE SET seconds=seconds+excluded.seconds", (d, app, secs))
    await db_exec(kernel, "INSERT INTO os_activity_hourly(day,hour,seconds) VALUES(?,?,?) ON CONFLICT(day,hour) DO UPDATE SET seconds=seconds+excluded.seconds", (d, datetime.fromtimestamp(t_end).hour, secs))


async def _close_session(kernel: Any, cur: dict[str, Any]) -> None:
    if cur["dur"] >= MIN_SESSION_S:
        await db_exec(kernel, "INSERT INTO os_activity_sessions(day,app,start,seconds) VALUES(?,?,?,?)", (_day(cur["start"]), cur["app"], cur["start"], cur["dur"]))


async def record_focus(kernel: Any, app: str | None) -> dict[str, Any]:
    """Core of the endpoint (also used by tests): returns {"tracked": bool}."""
    _ensure(kernel)
    key = id(kernel.store)
    if not (await _settings(kernel))["enabled"]:
        _current.pop(key, None)
        return {"tracked": False}
    now = clock()
    cur = _current.get(key)
    if cur:
        gap = now - cur["last"]
        credit = min(max(gap, 0.0), MAX_GAP_S)
        await _credit(kernel, cur["app"], now, credit)
        cur["dur"] += credit
        if app != cur["app"] or gap > MAX_GAP_S:
            await _close_session(kernel, cur)
            _current.pop(key, None)
            cur = None
        else:
            cur["last"] = now
    if app and cur is None:
        _current[key] = {"app": app, "last": now, "start": now, "dur": 0.0}
        await db_exec(kernel, "INSERT INTO os_activity_daily(day,app,seconds,switches) VALUES(?,?,0,1) ON CONFLICT(day,app) DO UPDATE SET switches=switches+1", (_day(now), app))
    return {"tracked": True}


@router.post("/activity/focus")
async def focus(body: FocusIn, request: Request) -> dict[str, Any]:
    app = (body.app or "").strip() or None
    if app and not _APP_RE.match(app):
        raise HTTPException(422, "Invalid app id")
    return await record_focus(kernel_of(request), app)


async def purge(kernel: Any, retention_days: int) -> int:
    cutoff = _day(clock() - retention_days * 86400)
    n = 0
    for t in ("os_activity_daily", "os_activity_hourly", "os_activity_sessions"):
        n += await db_exec(kernel, f"DELETE FROM {t} WHERE day < ?", (cutoff,))
    return n


@router.get("/activity/settings")
async def get_settings(request: Request) -> dict[str, Any]:
    return await _settings(kernel_of(request))


@router.put("/activity/settings")
async def put_settings(body: SettingsIn, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    if body.enabled is not None:
        await _set_pref(kernel, "activity_tracking", body.enabled)
        if not body.enabled:
            cur = _current.pop(id(kernel.store), None)
            if cur:
                await _close_session(kernel, cur)
    if body.retention_days is not None:
        await _set_pref(kernel, "activity_retention_days", body.retention_days)
        await purge(kernel, body.retention_days)
    return await _settings(kernel)


@router.get("/activity/summary")
async def summary(request: Request, days: int = 7) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    days = max(1, min(days, 90))
    st = await _settings(kernel)
    await purge(kernel, st["retention_days"])
    now = clock()
    today = _day(now)
    first = _day(now - (days - 1) * 86400)
    rows = await db_all(kernel, "SELECT day, app, seconds, switches FROM os_activity_daily WHERE day >= ? ORDER BY day", (first,))
    per_day: dict[str, dict[str, float]] = defaultdict(dict)
    switches: dict[str, int] = defaultdict(int)
    for r in rows:
        per_day[r["day"]][r["app"]] = r["seconds"]
        switches[r["day"]] += r["switches"]
    series = []
    for i in range(days):
        d = _day(now - (days - 1 - i) * 86400)
        apps = per_day.get(d, {})
        series.append({"day": d, "total": round(sum(apps.values())), "apps": {a: round(s) for a, s in sorted(apps.items(), key=lambda kv: -kv[1])[:8]}})
    totals: dict[str, float] = defaultdict(float)
    for apps in per_day.values():
        for a, s in apps.items():
            totals[a] += s
    t_apps = per_day.get(today, {})
    hours = [0.0] * 24
    for r in await db_all(kernel, "SELECT hour, seconds FROM os_activity_hourly WHERE day=?", (today,)):
        hours[r["hour"]] = r["seconds"]
    best = await db_one(kernel, "SELECT app, seconds FROM os_activity_sessions WHERE day=? ORDER BY seconds DESC LIMIT 1", (today,))
    streak = {"app": best["app"], "seconds": round(best["seconds"])} if best else None
    cur = _current.get(id(kernel.store))
    if cur and cur["dur"] > (streak["seconds"] if streak else 0) and _day(cur["start"]) == today:
        streak = {"app": cur["app"], "seconds": round(cur["dur"])}
    return {
        **st, "now": now, "days": series,
        "today": {
            "day": today, "total": round(sum(t_apps.values())), "apps": [{"app": a, "seconds": round(s)} for a, s in sorted(t_apps.items(), key=lambda kv: -kv[1])],
            "hourly": [round(h) for h in hours], "switches": switches.get(today, 0), "longest_streak": streak, "current_app": cur["app"] if cur else None,
        },
        "range": {"days": days, "total": round(sum(totals.values())), "apps": [{"app": a, "seconds": round(s)} for a, s in sorted(totals.items(), key=lambda kv: -kv[1])]},
    }  # fmt: skip


@router.get("/activity/export")
async def export(request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    return {
        "daily": [dict(r) for r in await db_all(kernel, "SELECT day, app, seconds, switches FROM os_activity_daily ORDER BY day, app")],
        "hourly": [dict(r) for r in await db_all(kernel, "SELECT day, hour, seconds FROM os_activity_hourly ORDER BY day, hour")],
        "sessions": [dict(r) for r in await db_all(kernel, "SELECT day, app, start, seconds FROM os_activity_sessions ORDER BY start")],
        "exported_at": datetime.fromtimestamp(clock()).isoformat(),
    }


@router.delete("/activity")
async def delete_all(request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    _current.pop(id(kernel.store), None)
    n = 0
    for t in ("os_activity_daily", "os_activity_hourly", "os_activity_sessions"):
        n += await db_exec(kernel, f"DELETE FROM {t}")
    return {"ok": True, "removed": n}


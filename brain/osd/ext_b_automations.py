"""Automations: "if this, then that" rules for the OS (SQLite `os_automations` + `os_automation_runs`).

An engine loop (started from `start(kernel)`) evaluates triggers every few seconds:
schedule, system condition, file event, calendar event, notification keyword, manual.
Actions: ask the agent (through `orchestrator.handle_prompt`, so the SafetyGate still applies and risky
steps wait for approval), open an app / UI command, notify, create task/note, run a saved agent skill.
Loop guards: per-rule cooldown + max runs per hour, edge-triggered conditions, and the engine ignores the
notifications that automations themselves create.
"""

from __future__ import annotations

import asyncio
import fnmatch
import json
import logging
import os
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import psutil
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from brain.osd.common import db_all, db_exec, db_one, emit, jloads, kernel_of, new_id
from brain.osd.notifications import push_notification
from brain.osd.pim import parse_dt, ts

logger = logging.getLogger("openagent.osd.automations")
router = APIRouter()

TICK_S = 5.0
MAX_AUTOMATIONS = 200
MAX_ACTIONS = 8
KEEP_RUNS = 50
AGENT_TIMEOUT_S = 600.0
MAX_WATCH_ENTRIES = 3000
MAX_CONCURRENT_RUNS = 4

TRIGGER_TYPES = ("schedule", "system", "file", "calendar", "notification", "manual")
ACTION_TYPES = ("agent", "open_app", "ui_command", "notify", "task", "note", "skill")
METRICS = ("cpu", "memory", "disk", "battery", "process", "network")
UI_ACTIONS = ("open_app", "close_app", "focus_app", "snap", "toast", "lock", "switch_workspace")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS os_automations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    trigger_json TEXT NOT NULL,
    actions_json TEXT NOT NULL,
    last_run TEXT,
    run_count INTEGER NOT NULL DEFAULT 0,
    last_status TEXT,
    cooldown_s INTEGER NOT NULL DEFAULT 60,
    max_per_hour INTEGER NOT NULL DEFAULT 6,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS os_automation_runs (
    id TEXT PRIMARY KEY,
    automation_id TEXT NOT NULL,
    ts REAL NOT NULL,
    status TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'trigger',
    output TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_autoruns ON os_automation_runs(automation_id, ts);
"""

TEMPLATES: list[dict[str, Any]] = [
    {
        "id": "low-battery", "name": "Low battery: power saver + notify",
        "description": "When the battery drops below 20% and the charger is unplugged.",
        "trigger": {"type": "system", "metric": "battery", "op": "<", "value": 20, "minutes": 0, "unplugged": True},
        "actions": [
            {"type": "agent", "text": "The battery is low. Switch the power profile to power-saver and tell me what you changed."},
            {"type": "notify", "title": "Battery low", "body": "Power saver requested.", "level": "warning"},
        ],
        "cooldown_s": 1800, "max_per_hour": 2,
    },
    {
        "id": "weekday-briefing", "name": "Weekday morning briefing",
        "description": "Every weekday at 9:00 the agent prepares your daily briefing.",
        "trigger": {"type": "schedule", "mode": "daily", "at": "09:00", "weekdays_only": True},
        "actions": [{"type": "agent", "text": "Give me my daily briefing: today's calendar events, due tasks and anything notable on the system."}],
        "cooldown_s": 3600, "max_per_hour": 1,
    },
    {
        "id": "downloads-pdf", "name": "New PDF in Downloads: summarize",
        "description": "When a new PDF lands in ~/Downloads the agent summarizes it.",
        "trigger": {"type": "file", "folder": "~/Downloads", "event": "created", "pattern": "*.pdf"},
        "actions": [{"type": "agent", "text": "A new PDF arrived: {{file}}. Read it and write a short summary as a note."}],
        "cooldown_s": 120, "max_per_hour": 10,
    },
    {
        "id": "cpu-hog", "name": "CPU hog: notify with Investigate",
        "description": "CPU above 90% for 5 minutes sends a notification with an Investigate button.",
        "trigger": {"type": "system", "metric": "cpu", "op": ">", "value": 90, "minutes": 5},
        "actions": [{
            "type": "notify", "title": "CPU has been high for 5 minutes", "body": "Something is hogging the CPU.", "level": "warning",
            "buttons": [{"label": "Investigate", "action": "ask_agent", "args": {"text": "My CPU has been above 90% for 5 minutes. Find out which process is responsible and explain what it is."}}],
        }],
        "cooldown_s": 900, "max_per_hour": 3,
    },
    {
        "id": "meeting-soon", "name": "Meeting reminder with prep",
        "description": "10 minutes before any calendar event, notify you.",
        "trigger": {"type": "calendar", "minutes_before": 10},
        "actions": [{"type": "notify", "title": "{{event}} starts soon", "body": "Starts in about 10 minutes.", "level": "info"}],
        "cooldown_s": 0, "max_per_hour": 20,
    },
    {
        "id": "disk-full", "name": "Disk almost full",
        "description": "Disk usage above 90%: notify and offer to find big files.",
        "trigger": {"type": "system", "metric": "disk", "op": ">", "value": 90, "minutes": 0},
        "actions": [{
            "type": "notify", "title": "Disk is almost full", "body": "Less than 10% free space.", "level": "warning",
            "buttons": [{"label": "Find big files", "action": "ask_agent", "args": {"text": "My disk is almost full. List the largest folders in my home directory and suggest what is safe to clean up (do not delete anything)."}}],
        }],
        "cooldown_s": 21600, "max_per_hour": 1,
    },
]

# --------------------------------------------------------------------------- validation + description


def _num(v: Any, name: str, lo: float, hi: float, default: float | None = None) -> float:
    if v is None or v == "":
        if default is None:
            raise ValueError(f"{name} is required")
        return default
    try:
        f = float(v)
    except (TypeError, ValueError):
        raise ValueError(f"{name} must be a number") from None
    if not lo <= f <= hi:
        raise ValueError(f"{name} must be between {lo:g} and {hi:g}")
    return f


def _hhmm(v: Any) -> str:
    try:
        h, m = str(v).split(":")
        if not (0 <= int(h) <= 23 and 0 <= int(m) <= 59):
            raise ValueError
        return f"{int(h):02d}:{int(m):02d}"
    except (ValueError, TypeError):
        raise ValueError("time must look like HH:MM") from None


def _text(v: Any, name: str, maxlen: int, required: bool = True) -> str:
    s = str(v or "").strip()
    if required and not s:
        raise ValueError(f"{name} is required")
    if len(s) > maxlen:
        raise ValueError(f"{name} is too long (max {maxlen})")
    return s


def normalize_trigger(t: Any) -> dict[str, Any]:
    if not isinstance(t, dict) or t.get("type") not in TRIGGER_TYPES:
        raise ValueError(f"trigger.type must be one of {', '.join(TRIGGER_TYPES)}")
    kind = t["type"]
    if kind == "manual":
        return {"type": "manual"}
    if kind == "schedule":
        mode = t.get("mode", "interval")
        if mode == "interval":
            unit = t.get("unit", "minutes")
            if unit not in ("minutes", "hours"):
                raise ValueError("unit must be minutes or hours")
            return {"type": "schedule", "mode": "interval", "every": int(_num(t.get("every"), "every", 1, 10000, 15)), "unit": unit}
        if mode == "daily":
            days = t.get("days")
            if days is not None:
                if not isinstance(days, list) or not all(isinstance(d, int) and 0 <= d <= 6 for d in days):
                    raise ValueError("days must be a list of 0-6 (Mon=0)")
            out: dict[str, Any] = {"type": "schedule", "mode": "daily", "at": _hhmm(t.get("at", "09:00")), "weekdays_only": bool(t.get("weekdays_only"))}
            if days:
                out["days"] = sorted(set(days))
            return out
        raise ValueError("schedule.mode must be interval or daily")
    if kind == "system":
        metric = t.get("metric")
        if metric not in METRICS:
            raise ValueError(f"metric must be one of {', '.join(METRICS)}")
        out = {"type": "system", "metric": metric}
        if metric in ("cpu", "memory", "disk", "battery"):
            op = t.get("op") or ("<" if metric == "battery" else ">")
            if op not in (">", "<"):
                raise ValueError("op must be > or <")
            out.update(op=op, value=_num(t.get("value"), "value", 0, 100), minutes=_num(t.get("minutes"), "minutes", 0, 1440, 0))
            if metric == "battery":
                out["unplugged"] = bool(t.get("unplugged", True))
        elif metric == "process":
            op = t.get("op") or "running"
            if op not in ("running", "not_running"):
                raise ValueError("op must be running or not_running")
            out.update(op=op, name=_text(t.get("name"), "process name", 100), minutes=_num(t.get("minutes"), "minutes", 0, 1440, 0))
        else:
            op = t.get("op") or "disconnected"
            if op not in ("connected", "disconnected"):
                raise ValueError("op must be connected or disconnected")
            out.update(op=op, minutes=_num(t.get("minutes"), "minutes", 0, 1440, 0))
        return out
    if kind == "file":
        ev = t.get("event", "created")
        if ev not in ("created", "modified"):
            raise ValueError("event must be created or modified")
        return {"type": "file", "folder": _text(t.get("folder"), "folder", 500), "event": ev, "pattern": _text(t.get("pattern") or "*", "pattern", 100)}
    if kind == "calendar":
        return {"type": "calendar", "minutes_before": int(_num(t.get("minutes_before"), "minutes_before", 0, 1440, 10))}
    return {"type": "notification", "keyword": _text(t.get("keyword"), "keyword", 100)}


def normalize_action(a: Any) -> dict[str, Any]:
    if not isinstance(a, dict) or a.get("type") not in ACTION_TYPES:
        raise ValueError(f"action.type must be one of {', '.join(ACTION_TYPES)}")
    k = a["type"]
    if k == "agent":
        return {"type": "agent", "text": _text(a.get("text"), "agent task", 2000)}
    if k == "open_app":
        out: dict[str, Any] = {"type": "open_app", "app": _text(a.get("app"), "app", 64)}
        if isinstance(a.get("args"), dict):
            out["args"] = a["args"]
        return out
    if k == "ui_command":
        if a.get("action") not in UI_ACTIONS:
            raise ValueError(f"action must be one of {', '.join(UI_ACTIONS)}")
        out = {"type": "ui_command", "action": a["action"]}
        for f in ("app", "text", "level"):
            if a.get(f):
                out[f] = _text(a[f], f, 500)
        return out
    if k == "notify":
        out = {"type": "notify", "title": _text(a.get("title"), "title", 300), "body": _text(a.get("body"), "body", 2000, False),
               "level": a.get("level") if a.get("level") in ("info", "success", "warning", "error", "agent") else "info"}
        btns = a.get("buttons")
        if isinstance(btns, list):
            out["buttons"] = [
                {"label": _text(b.get("label"), "button label", 60), "action": _text(b.get("action"), "button action", 40), "args": b.get("args") if isinstance(b.get("args"), dict) else {}}
                for b in btns[:3] if isinstance(b, dict)
            ]
        return out
    if k == "task":
        return {"type": "task", "title": _text(a.get("title"), "task title", 300), "notes": _text(a.get("notes"), "notes", 2000, False)}
    if k == "note":
        return {"type": "note", "title": _text(a.get("title"), "note title", 300), "body": _text(a.get("body"), "note body", 8000, False)}
    return {"type": "skill", "name": _text(a.get("name"), "skill name", 100), "args": _text(a.get("args"), "skill args", 1000, False)}


def describe_trigger(t: dict[str, Any]) -> str:
    k = t.get("type")
    if k == "manual":
        return "you press Run"
    if k == "schedule":
        if t.get("mode") == "interval":
            n = t.get("every", 15)
            return f"every {n} {t.get('unit', 'minutes')[:-1] if n == 1 else t.get('unit', 'minutes')}"
        days = t.get("days")
        names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
        when = "weekday" if t.get("weekdays_only") else ("on " + ", ".join(names[d] for d in days) if days else "day")
        return f"every {when} at {t.get('at')}" if when in ("weekday", "day") else f"{when} at {t.get('at')}"
    if k == "system":
        m, op, mins = t.get("metric"), t.get("op"), t.get("minutes", 0)
        dur = f" for {mins:g} min" if mins else ""
        if m in ("cpu", "memory", "disk"):
            return f"{m.upper() if m == 'cpu' else m} usage is {'above' if op == '>' else 'below'} {t.get('value'):g}%{dur}"
        if m == "battery":
            return f"the battery is {'above' if op == '>' else 'below'} {t.get('value'):g}%" + (" and unplugged" if t.get("unplugged") else "")
        if m == "process":
            return f"{t.get('name')} is {'running' if op == 'running' else 'not running'}{dur}"
        return f"the network is {op}{dur}"
    if k == "file":
        return f"a file matching {t.get('pattern')} is {t.get('event')} in {t.get('folder')}"
    if k == "calendar":
        return f"a calendar event starts in {t.get('minutes_before')} min"
    if k == "notification":
        return f"a new notification contains \"{t.get('keyword')}\""
    return "something happens"


def describe_action(a: dict[str, Any]) -> str:
    k = a.get("type")
    if k == "agent":
        return f"ask the agent: \"{a.get('text', '')[:80]}\""
    if k == "open_app":
        return f"open {a.get('app')}"
    if k == "ui_command":
        return f"run UI command {a.get('action')}"
    if k == "notify":
        return f"notify \"{a.get('title')}\""
    if k == "task":
        return f"create task \"{a.get('title')}\""
    if k == "note":
        return f"create note \"{a.get('title')}\""
    return f"run skill {a.get('name')}"


def describe(trigger: dict[str, Any], actions: list[dict[str, Any]]) -> str:
    when = describe_trigger(trigger)
    # Schedules read naturally without "When" ("Every weekday at 09:00, ..."); everything else is a condition.
    lead = when[0].upper() + when[1:] if trigger.get("type") == "schedule" else f"When {when}"
    text = f"{lead}, " + ", then ".join(describe_action(a) for a in actions)
    return text if text.rstrip("\"").endswith((".", "!", "?")) else text + "."


def normalize_rule(body: dict[str, Any]) -> dict[str, Any]:
    trig = normalize_trigger(body.get("trigger"))
    acts = body.get("actions")
    if not isinstance(acts, list) or not acts:
        raise ValueError("at least one action is required")
    if len(acts) > MAX_ACTIONS:
        raise ValueError(f"at most {MAX_ACTIONS} actions")
    return {
        "name": _text(body.get("name"), "name", 120),
        "trigger": trig,
        "actions": [normalize_action(a) for a in acts],
        "cooldown_s": int(_num(body.get("cooldown_s"), "cooldown_s", 0, 86400, 60)),
        "max_per_hour": int(_num(body.get("max_per_hour"), "max_per_hour", 1, 120, 6)),
    }


# --------------------------------------------------------------------------- samplers


def _sample_sync(need_procs: bool) -> dict[str, Any]:
    out: dict[str, Any] = {"cpu": psutil.cpu_percent(None), "memory": psutil.virtual_memory().percent}
    try:
        out["disk"] = psutil.disk_usage("/").percent
    except OSError:
        out["disk"] = None
    try:
        b = psutil.sensors_battery()
    except Exception:
        b = None
    out["battery"] = b.percent if b else None
    out["plugged"] = bool(b.power_plugged) if b else None
    try:
        stats = psutil.net_if_stats()
        out["network"] = any(s.isup and n != "lo" for n, s in stats.items())
    except Exception:
        out["network"] = None
    if need_procs:
        names: set[str] = set()
        for p in psutil.process_iter(["name"]):
            n = (p.info.get("name") or "").lower()
            if n:
                names.add(n)
        out["processes"] = names
    return out


async def default_sampler(need_procs: bool) -> dict[str, Any]:
    return await asyncio.to_thread(_sample_sync, need_procs)


Sampler = Callable[[bool], Awaitable[dict[str, Any]]]


# --------------------------------------------------------------------------- engine


def _sub(text: str, ctx: dict[str, str], untrusted: bool) -> str:
    from brain.safety.gate import wrap_untrusted_data

    for k, v in ctx.items():
        token = "{{" + k + "}}"
        if token in text:
            text = text.replace(token, wrap_untrusted_data("automation.trigger", v) if untrusted else v)
    return text


def _row(r: Any) -> dict[str, Any]:
    trig, acts = jloads(r["trigger_json"], {}), jloads(r["actions_json"], [])
    return {
        "id": r["id"], "name": r["name"], "enabled": bool(r["enabled"]), "trigger": trig, "actions": acts,
        "last_run": r["last_run"], "run_count": r["run_count"], "last_status": r["last_status"],
        "cooldown_s": r["cooldown_s"], "max_per_hour": r["max_per_hour"], "created_at": r["created_at"],
        "summary": describe(trig, acts) if trig and acts else "",
    }


class Engine:
    def __init__(self, kernel: Any, clock: Callable[[], float] = time.time, sampler: Sampler = default_sampler) -> None:
        self.kernel = kernel
        self.clock = clock
        self.sampler = sampler
        self._task: asyncio.Task[None] | None = None
        self._bg: set[asyncio.Task[Any]] = set()
        self._st: dict[str, dict[str, Any]] = {}
        self._notif_cursor: int | None = None
        self._sem = asyncio.Semaphore(MAX_CONCURRENT_RUNS)
        self.ensure_tables()

    # ---- lifecycle
    def ensure_tables(self) -> None:
        self.kernel.store._conn.executescript(_SCHEMA)
        self.kernel.store._conn.commit()

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._task = asyncio.get_running_loop().create_task(self._loop())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):
                pass
            self._task = None
        for t in list(self._bg):
            t.cancel()

    async def _loop(self) -> None:
        while True:
            try:
                await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("automation tick failed")
            await asyncio.sleep(TICK_S)

    def spawn(self, coro: Awaitable[Any]) -> asyncio.Task[Any]:
        t = asyncio.get_running_loop().create_task(coro)  # type: ignore[arg-type]
        self._bg.add(t)
        t.add_done_callback(self._bg.discard)
        return t

    async def drain(self) -> None:
        """Wait for in-flight runs (used by tests)."""
        while self._bg:
            await asyncio.gather(*list(self._bg), return_exceptions=True)

    # ---- evaluation
    async def tick(self, now: float | None = None) -> list[str]:
        now = self.clock() if now is None else now
        rows = await db_all(self.kernel, "SELECT * FROM os_automations WHERE enabled=1")
        autos = [_row(r) for r in rows]
        live = {a["id"] for a in autos}
        for k in [k for k in self._st if k not in live]:
            del self._st[k]
        need_procs = any(a["trigger"].get("metric") == "process" for a in autos)
        sample: dict[str, Any] | None = None
        if any(a["trigger"].get("type") == "system" for a in autos):
            try:
                sample = await self.sampler(need_procs)
            except Exception:
                sample = None
        notifs = await self._new_notifications() if any(a["trigger"].get("type") == "notification" for a in autos) else []
        fired: list[str] = []
        for a in autos:
            try:
                ctx = await self.evaluate(a, now, sample, notifs)
            except Exception:
                logger.exception("evaluating automation %s failed", a["id"])
                continue
            if ctx is not None:
                fired.append(a["id"])
                self.spawn(self.fire(a, ctx, "trigger", now=now))
        return fired

    async def _new_notifications(self) -> list[dict[str, str]]:
        if self._notif_cursor is None:
            r = await db_one(self.kernel, "SELECT COALESCE(MAX(rowid),0) AS m FROM os_notifications")
            self._notif_cursor = r["m"] if r else 0
            return []
        rows = await db_all(
            self.kernel, "SELECT rowid AS rid, title, body, app FROM os_notifications WHERE rowid>? ORDER BY rowid LIMIT 200", (self._notif_cursor,)
        )
        if rows:
            self._notif_cursor = rows[-1]["rid"]
        return [{"title": r["title"], "body": r["body"]} for r in rows if r["app"] != "automations"]  # never trigger on our own output

    async def evaluate(self, a: dict[str, Any], now: float, sample: dict[str, Any] | None, notifs: list[dict[str, str]]) -> dict[str, str] | None:
        t = a["trigger"]
        st = self._st.setdefault(a["id"], {})
        kind = t.get("type")
        if kind == "schedule":
            return self._eval_schedule(a, t, st, now)
        if kind == "system":
            return self._eval_system(t, st, now, sample)
        if kind == "file":
            return await asyncio.to_thread(self._eval_file, t, st)
        if kind == "calendar":
            return await self._eval_calendar(t, st, now)
        if kind == "notification":
            kw = t["keyword"].lower()
            for n in notifs:
                if kw in (n["title"] + " " + n["body"]).lower():
                    return {"notification": n["title"], "body": n["body"]}
        return None

    def _eval_schedule(self, a: dict[str, Any], t: dict[str, Any], st: dict[str, Any], now: float) -> dict[str, str] | None:
        if t["mode"] == "interval":
            period = t["every"] * (3600 if t["unit"] == "hours" else 60)
            anchor = st.setdefault("anchor", now)
            if now - anchor >= period:
                st["anchor"] = now
                return {"schedule": describe_trigger(t)}
            return None
        dt = datetime.fromtimestamp(now)
        h, m = (int(x) for x in t["at"].split(":"))
        due = dt.replace(hour=h, minute=m, second=0, microsecond=0)
        key = dt.strftime("%Y-%m-%d")
        if "day_done" not in st and (dt - due).total_seconds() > 120:
            st["day_done"] = key  # first seen long after today's slot: do not fire retroactively
        if dt < due or st.get("day_done") == key:
            return None
        days = t.get("days")
        ok = dt.weekday() < 5 if t.get("weekdays_only") else (dt.weekday() in days if days else True)
        st["day_done"] = key
        return {"schedule": describe_trigger(t)} if ok else None

    def _eval_system(self, t: dict[str, Any], st: dict[str, Any], now: float, sample: dict[str, Any] | None) -> dict[str, str] | None:
        if not sample:
            return None
        m = t["metric"]
        cond: bool | None
        info = ""
        if m in ("cpu", "memory", "disk", "battery"):
            v = sample.get(m)
            if v is None:
                cond = None
            else:
                cond = v > t["value"] if t["op"] == ">" else v < t["value"]
                if m == "battery" and t.get("unplugged") and sample.get("plugged") is not False:
                    cond = False
                info = f"{m} at {v:g}%"
        elif m == "process":
            procs = sample.get("processes")
            if procs is None:
                cond = None
            else:
                running = t["name"].lower() in procs
                cond = running if t["op"] == "running" else not running
                info = f"{t['name']} {'running' if running else 'not running'}"
        else:
            net = sample.get("network")
            cond = None if net is None else (net if t["op"] == "connected" else not net)
            info = f"network {'connected' if net else 'disconnected'}"
        if not cond:
            st.pop("since", None)
            st["armed"] = True
            return None
        since = st.setdefault("since", now)
        if st.get("armed", True) and now - since >= t.get("minutes", 0) * 60:
            st["armed"] = False  # edge triggered: re-arms once the condition clears
            return {"condition": info}
        return None

    def _eval_file(self, t: dict[str, Any], st: dict[str, Any]) -> dict[str, str] | None:
        folder = Path(os.path.expanduser(t["folder"]))
        snap: dict[str, float] = {}
        try:
            with os.scandir(folder) as it:
                for i, e in enumerate(it):
                    if i >= MAX_WATCH_ENTRIES:
                        break
                    if fnmatch.fnmatch(e.name, t["pattern"]) and not e.name.endswith((".part", ".crdownload", ".tmp")):
                        try:
                            snap[e.name] = e.stat().st_mtime
                        except OSError:
                            pass
        except OSError:
            st.pop("snap", None)
            return None
        old = st.get("snap")
        st["snap"] = snap
        if old is None:
            return None
        changed = [n for n in snap if n not in old] if t["event"] == "created" else [n for n in snap if n in old and snap[n] != old[n]]
        if not changed:
            return None
        changed.sort()
        return {"file": str(folder / changed[0]), "event": t["event"], "count": str(len(changed))}

    async def _eval_calendar(self, t: dict[str, Any], st: dict[str, Any], now: float) -> dict[str, str] | None:
        lo = datetime.fromtimestamp(now - 86400).isoformat()
        hi = datetime.fromtimestamp(now + t["minutes_before"] * 60 + 86400).isoformat()
        rows = await db_all(self.kernel, "SELECT id, title, start FROM os_events WHERE start>=? AND start<=? AND all_day=0", (lo, hi))
        seen: set[str] = st.setdefault("seen", set())
        for r in rows:
            try:
                delta = ts(parse_dt(r["start"])) - now
            except ValueError:
                continue
            key = f"{r['id']}@{r['start']}"
            if 0 <= delta <= t["minutes_before"] * 60 and key not in seen:
                seen.add(key)
                if len(seen) > 500:
                    seen.clear()
                return {"event": r["title"], "start": r["start"]}
        return None

    # ---- guards + execution
    async def _guard(self, a: dict[str, Any], now: float) -> str | None:
        last = await db_one(
            self.kernel, "SELECT MAX(ts) AS m FROM os_automation_runs WHERE automation_id=? AND status NOT IN ('skipped','dry-run')", (a["id"],)
        )
        if last and last["m"] is not None and a["cooldown_s"] and now - last["m"] < a["cooldown_s"]:
            return f"cooldown ({a['cooldown_s']}s) still active"
        cnt = await db_one(
            self.kernel, "SELECT COUNT(*) AS n FROM os_automation_runs WHERE automation_id=? AND ts>? AND status NOT IN ('skipped','dry-run')", (a["id"], now - 3600)
        )
        if cnt and cnt["n"] >= a["max_per_hour"]:
            return f"limit of {a['max_per_hour']} runs per hour reached"
        return None

    async def fire(self, a: dict[str, Any], ctx: dict[str, str], source: str = "trigger", dry_run: bool = False, now: float | None = None) -> dict[str, Any]:
        now = self.clock() if now is None else now
        run_id = new_id()
        if source == "trigger" and not dry_run:
            why = await self._guard(a, now)
            if why:
                await self._record(run_id, a["id"], now, "skipped", source, f"Skipped: {why}")
                return {"id": run_id, "status": "skipped", "output": why}
        status = "dry-run" if dry_run else "running"
        await self._record(run_id, a["id"], now, status, source, "")
        if not dry_run:
            await db_exec(
                self.kernel, "UPDATE os_automations SET last_run=?, run_count=run_count+1, last_status='running' WHERE id=?",
                (datetime.fromtimestamp(now, UTC).isoformat(), a["id"]),
            )
        lines: list[str] = []
        ok = True
        async with self._sem:
            for act in a["actions"]:
                try:
                    lines.append(await self._do(a, act, ctx, dry_run))
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    ok = False
                    lines.append(f"{act['type']}: failed - {str(exc)[:200]}")
                    break
        final = "dry-run" if dry_run else ("ok" if ok else "error")
        out = "\n".join(lines)[:4000]
        await db_exec(self.kernel, "UPDATE os_automation_runs SET status=?, output=? WHERE id=?", (final, out, run_id))
        if not dry_run:
            await db_exec(self.kernel, "UPDATE os_automations SET last_status=? WHERE id=?", (final, a["id"]))
        await db_exec(
            self.kernel,
            "DELETE FROM os_automation_runs WHERE automation_id=? AND id NOT IN (SELECT id FROM os_automation_runs WHERE automation_id=? ORDER BY ts DESC, rowid DESC LIMIT ?)",
            (a["id"], a["id"], KEEP_RUNS),
        )
        await emit(self.kernel, "automation_run", id=a["id"], run_id=run_id, status=final)
        return {"id": run_id, "status": final, "output": out}

    async def _record(self, run_id: str, aid: str, now: float, status: str, source: str, output: str) -> None:
        await db_exec(
            self.kernel, "INSERT INTO os_automation_runs(id, automation_id, ts, status, source, output) VALUES (?,?,?,?,?,?)",
            (run_id, aid, now, status, source, output),
        )

    async def _do(self, a: dict[str, Any], act: dict[str, Any], ctx: dict[str, str], dry: bool) -> str:
        k = act["type"]
        k_ = self.kernel
        if k == "agent":
            text = _sub(act["text"], ctx, True)
            if dry:
                return f"agent: would ask: {text[:300]}"
            return "agent: " + await self._ask(f"automation:{a['id']}", text)
        if k == "skill":
            line = f"/{act['name']} {_sub(act.get('args', ''), ctx, True)}".strip()
            if dry:
                return f"skill: would run {line[:200]}"
            return "skill: " + await self._ask(f"automation:{a['id']}", line)
        if k == "open_app":
            if dry:
                return f"open_app: would open {act['app']}"
            await emit(k_, "ui_command", action="open_app", app=act["app"], **({"args": act["args"]} if act.get("args") else {}))
            return f"opened {act['app']}"
        if k == "ui_command":
            if dry:
                return f"ui_command: would send {act['action']}"
            await emit(k_, "ui_command", **{x: y for x, y in act.items() if x != "type"})
            return f"ui command {act['action']} sent"
        if k == "notify":
            title, body = _sub(act["title"], ctx, False), _sub(act.get("body", ""), ctx, False)
            if dry:
                return f"notify: would show \"{title}\""
            btns = [{"label": b["label"], "action": b["action"], "args": b.get("args", {})} for b in act.get("buttons", [])]
            await push_notification(k_, title, body, app="automations", level=act.get("level", "info"), actions=btns)
            return f"notified \"{title}\""
        if k == "task":
            title = _sub(act["title"], ctx, False)
            if dry:
                return f"task: would create \"{title}\""
            await db_exec(
                k_, "INSERT INTO os_tasks(id, title, notes, list, created_at) VALUES (?,?,?,?,?)",
                (new_id(), title[:300], _sub(act.get("notes", ""), ctx, False), "inbox", datetime.now(UTC).isoformat()),
            )
            return f"created task \"{title}\""
        if k == "note":
            title = _sub(act["title"], ctx, False)
            if dry:
                return f"note: would create \"{title}\""
            nowi = datetime.now(UTC).isoformat()
            await db_exec(
                k_, "INSERT INTO os_notes(id, title, body, created_at, updated_at) VALUES (?,?,?,?,?)",
                (new_id(), title[:300], _sub(act.get("body", ""), ctx, False), nowi, nowi),
            )
            return f"created note \"{title}\""
        raise ValueError(f"unknown action {k}")

    async def _ask(self, session: str, text: str) -> str:
        from brain.core.protocol import PromptRequest

        orch = getattr(self.kernel, "orchestrator", None)
        if orch is None:
            raise RuntimeError("agent is not available")
        resp = await asyncio.wait_for(orch.handle_prompt(PromptRequest(text=text, session_id=session, source="text", mode="auto")), AGENT_TIMEOUT_S)
        return str(getattr(resp, "reply", resp))[:1500]


def get_engine(kernel: Any) -> Engine:
    eng = getattr(kernel, "_ext_b_automations", None)
    if eng is None:
        eng = Engine(kernel)
        kernel._ext_b_automations = eng
    return eng


async def start(kernel: Any) -> None:
    get_engine(kernel).start()


async def stop(kernel: Any) -> None:
    eng = getattr(kernel, "_ext_b_automations", None)
    if eng:
        await eng.stop()


# --------------------------------------------------------------------------- routes


class RuleIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    trigger: dict[str, Any]
    actions: list[dict[str, Any]]
    enabled: bool = False
    cooldown_s: int | None = None
    max_per_hour: int | None = None


class RuleUpdate(BaseModel):
    name: str | None = None
    trigger: dict[str, Any] | None = None
    actions: list[dict[str, Any]] | None = None
    enabled: bool | None = None
    cooldown_s: int | None = None
    max_per_hour: int | None = None


class RunBody(BaseModel):
    dry_run: bool = False


def _norm_or_422(body: dict[str, Any]) -> dict[str, Any]:
    try:
        return normalize_rule(body)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None


async def _get(kernel: Any, aid: str) -> dict[str, Any]:
    r = await db_one(kernel, "SELECT * FROM os_automations WHERE id=?", (aid,))
    if not r:
        raise HTTPException(404, "Automation not found")
    return _row(r)


@router.get("/automations")
async def list_automations(request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    get_engine(kernel)
    rows = await db_all(kernel, "SELECT * FROM os_automations ORDER BY created_at DESC, rowid DESC")
    return {"automations": [_row(r) for r in rows]}


@router.get("/automations/templates")
async def templates() -> dict[str, Any]:
    return {"templates": [{**t, "summary": describe(t["trigger"], t["actions"])} for t in TEMPLATES]}


@router.post("/automations/validate")
async def validate(body: dict[str, Any]) -> dict[str, Any]:
    """Normalize a rule JSON (e.g. one proposed by the agent) and return it with a plain-English summary."""
    rule = _norm_or_422({"name": body.get("name") or "Untitled automation", **body})
    return {"rule": rule, "summary": describe(rule["trigger"], rule["actions"])}


@router.post("/automations")
async def create_automation(body: RuleIn, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    get_engine(kernel)
    n = await db_one(kernel, "SELECT COUNT(*) AS n FROM os_automations")
    if n and n["n"] >= MAX_AUTOMATIONS:
        raise HTTPException(409, "Too many automations")
    rule = _norm_or_422(body.model_dump())
    aid = new_id()
    await db_exec(
        kernel,
        "INSERT INTO os_automations(id, name, enabled, trigger_json, actions_json, cooldown_s, max_per_hour, created_at) VALUES (?,?,?,?,?,?,?,?)",
        (aid, rule["name"], int(body.enabled), json.dumps(rule["trigger"]), json.dumps(rule["actions"]), rule["cooldown_s"], rule["max_per_hour"], datetime.now(UTC).isoformat()),
    )
    return await _get(kernel, aid)


@router.put("/automations/{aid}")
async def update_automation(aid: str, body: RuleUpdate, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    cur = await _get(kernel, aid)
    patch = body.model_dump(exclude_none=True)
    merged = {**{k: cur[k] for k in ("name", "trigger", "actions", "cooldown_s", "max_per_hour")}, **{k: v for k, v in patch.items() if k != "enabled"}}
    rule = _norm_or_422(merged)
    enabled = int(patch["enabled"]) if "enabled" in patch else int(cur["enabled"])
    await db_exec(
        kernel, "UPDATE os_automations SET name=?, enabled=?, trigger_json=?, actions_json=?, cooldown_s=?, max_per_hour=? WHERE id=?",
        (rule["name"], enabled, json.dumps(rule["trigger"]), json.dumps(rule["actions"]), rule["cooldown_s"], rule["max_per_hour"], aid),
    )
    get_engine(kernel)._st.pop(aid, None)
    return await _get(kernel, aid)


@router.delete("/automations/{aid}")
async def delete_automation(aid: str, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    if not await db_exec(kernel, "DELETE FROM os_automations WHERE id=?", (aid,)):
        raise HTTPException(404, "Automation not found")
    await db_exec(kernel, "DELETE FROM os_automation_runs WHERE automation_id=?", (aid,))
    get_engine(kernel)._st.pop(aid, None)
    return {"ok": True, "id": aid}


@router.post("/automations/{aid}/run")
async def run_automation(aid: str, request: Request, body: RunBody | None = None) -> dict[str, Any]:
    """Run now (manual) or dry-run (describes each action, executes nothing). Waits for completion."""
    kernel = kernel_of(request)
    a = await _get(kernel, aid)
    dry = bool(body and body.dry_run)
    ctx = {"file": "/example/file.pdf", "event": "Example event", "notification": "Example", "condition": "example"} if dry else {"manual": "run button"}
    res = await get_engine(kernel).fire(a, ctx, source="dry-run" if dry else "manual", dry_run=dry)
    return {"ok": res["status"] != "error", **res}


@router.get("/automations/{aid}/runs")
async def runs(aid: str, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    await _get(kernel, aid)
    rows = await db_all(kernel, "SELECT * FROM os_automation_runs WHERE automation_id=? ORDER BY ts DESC, rowid DESC LIMIT ?", (aid, KEEP_RUNS))
    return {"runs": [{"id": r["id"], "ts": r["ts"], "status": r["status"], "source": r["source"], "output": r["output"]} for r in rows]}


"""Pulse — the OS that watches itself and proposes one-click fixes.

A light background loop turns raw telemetry into *actionable* notifications:
every card carries buttons ("Investigate with agent", "Open Monitor", "Free up space"…) that the shell
executes. Cards are de-duplicated with cooldowns, can be switched off per category in prefs (`pulse`),
and a `/pulse/briefing` endpoint returns the "what's happening" digest the voice agent can speak.

Nothing here acts on its own: Pulse only *suggests*. Any risky follow-up goes through the agent + SafetyGate.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from datetime import datetime
from typing import Any

import psutil
from fastapi import APIRouter, Request

from brain.osd.common import db_all, have, kernel_of, run_cmd
from brain.osd.notifications import push_notification
from brain.osd.pim import parse_dt, ts
from brain.osd.prefs import get_prefs

logger = logging.getLogger("openagent.pulse")
router = APIRouter()

DEFAULTS = {"enabled": True, "cpu": True, "memory": True, "disk": True, "battery": True, "services": True, "calendar": True}
INTERVAL_S = 10.0


def _open(app: str, label: str, **args: Any) -> dict[str, Any]:
    return {"label": label, "action": "open_app", "args": {"app": app, **args}}


def _ask(label: str, text: str) -> dict[str, Any]:
    return {"label": label, "action": "ask_agent", "args": {"text": text}}


class Pulse:
    def __init__(self, kernel: Any) -> None:
        self.kernel = kernel
        self._task: asyncio.Task[None] | None = None
        self._last_fired: dict[str, float] = {}
        self._streak: dict[str, int] = {}
        self._snoozed_until = 0.0
        self.fired_total = 0
        self._own_pid = os.getpid()

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    def snooze(self, minutes: float) -> None:
        self._snoozed_until = time.time() + minutes * 60

    # ---- engine ------------------------------------------------------------------
    async def _loop(self) -> None:
        await asyncio.sleep(20)  # let the system settle after boot
        psutil.cpu_percent(None)
        while True:
            try:
                await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.debug("pulse tick failed: %s", exc)
            await asyncio.sleep(INTERVAL_S)

    async def _cfg(self) -> dict[str, Any]:
        try:
            prefs = await get_prefs(self.kernel)
        except Exception:
            prefs = {}
        cfg = dict(DEFAULTS)
        raw = prefs.get("pulse")
        if isinstance(raw, dict):
            cfg.update({k: bool(v) for k, v in raw.items() if k in DEFAULTS})
        return cfg

    def _ready(self, key: str, cooldown_s: float) -> bool:
        return time.time() - self._last_fired.get(key, 0) >= cooldown_s

    async def _fire(self, key: str, cooldown_s: float, title: str, body: str, level: str, actions: list[dict[str, Any]]) -> None:
        if not self._ready(key, cooldown_s) or time.time() < self._snoozed_until:
            return
        self._last_fired[key] = time.time()
        self.fired_total += 1
        actions = [*actions, {"label": "Snooze 1h", "action": "/api/os/pulse/snooze", "args": {"minutes": 60}}]
        await push_notification(self.kernel, title, body, app="Pulse", level=level, actions=actions)

    def _streaked(self, key: str, cond: bool, need: int) -> bool:
        self._streak[key] = self._streak.get(key, 0) + 1 if cond else 0
        return self._streak[key] >= need

    async def tick(self) -> None:
        cfg = await self._cfg()
        if not cfg["enabled"]:
            return
        snap = await asyncio.to_thread(self._sample)

        if cfg["cpu"]:
            hog = snap["hog"]
            if self._streaked("cpu", bool(hog and hog[1] >= 70), 3):
                name, pct, pid = hog
                # psutil reports per-core percent (400% = four cores busy): word it so it reads naturally
                usage = f"{pct:.0f}% of a CPU core" if pct < 100 else f"{pct / 100:.1f} CPU cores"
                await self._fire(
                    f"cpu:{name}", 1800, f"{name} is using {usage}",
                    "It has been running hot for about 30 seconds. Want me to look into it?", "warning",
                    [_ask("Investigate", f"Process {name} (pid {pid}) has used about {usage} for 30 seconds. Look at what it is doing and tell me whether it is safe to stop. Do not stop it without asking me."),
                     _open("monitor", "Open Monitor", tab="processes")],
                )
        if cfg["memory"] and self._streaked("mem", snap["mem"] >= 90, 2):
            await self._fire(
                "mem", 3600, f"Memory is {snap['mem']:.0f}% full",
                "The system may start swapping and slow down. The top memory users are listed in Monitor.", "warning",
                [_ask("Find memory hogs", "Memory is nearly full. List the top 5 memory-consuming processes and suggest what I could close."), _open("monitor", "Open Monitor", tab="processes")],
            )
        if cfg["disk"] and snap["disk"] >= 90:
            await self._fire(
                "disk", 6 * 3600, f"Disk is {snap['disk']:.0f}% full",
                f"Only {snap['disk_free_gb']:.0f} GB left on the system drive.", "warning",
                [_ask("Find big files", "My disk is almost full. Find the 10 largest files and folders in my home directory and suggest what is safe to clean up. Do not delete anything."), _open("files", "Open Files")],
            )
        b = snap["battery"]
        if cfg["battery"] and b and not b[1] and b[0] <= 20:
            await self._fire(
                "battery", 1800, f"Battery low ({b[0]:.0f}%)", "Plug in soon. Switching to power-saver can stretch what is left.", "error",
                [{"label": "Power saver", "action": "/api/os/power/profile", "args": {"profile": "power-saver"}}],
            )
        if cfg["services"] and have("systemctl") and self._ready("services", 3600):
            failed = await self._failed_units()
            if failed:
                await self._fire(
                    "services", 3600, f"{len(failed)} background service{'s' if len(failed) > 1 else ''} failed",
                    ", ".join(failed[:4]), "warning",
                    [_ask("Diagnose", f"These user services failed: {', '.join(failed[:6])}. Check their status and recent logs and tell me why."), _open("monitor", "Open Services", tab="services")],
                )
        if cfg["calendar"]:
            await self._upcoming()

    def _sample(self) -> dict[str, Any]:
        procs = []
        for p in psutil.process_iter(["pid", "name", "cpu_percent"]):
            try:
                if p.info["pid"] in (self._own_pid, 0):
                    continue
                procs.append((p.info["name"] or "?", float(p.info["cpu_percent"] or 0.0), p.info["pid"]))
            except Exception:
                continue
        procs.sort(key=lambda r: r[1], reverse=True)
        bat = psutil.sensors_battery()
        d = psutil.disk_usage("/")
        return {
            "hog": procs[0] if procs else None,
            "mem": psutil.virtual_memory().percent,
            "disk": d.percent,
            "disk_free_gb": d.free / 2**30,
            "battery": (bat.percent, bool(bat.power_plugged)) if bat else None,
            "cpu": psutil.cpu_percent(None),
        }

    async def _failed_units(self) -> list[str]:
        try:
            rc, out, _ = await run_cmd("systemctl", "--user", "list-units", "--failed", "--no-legend", "--plain", "--no-pager", timeout=4)
            if rc != 0:
                return []
            return [ln.lstrip("●* ").split()[0] for ln in out.splitlines() if ln.strip()]
        except Exception:
            return []

    async def _upcoming(self) -> None:
        """Nudge for an event starting soon that has no reminder configured (those are handled by the reminder loop)."""
        now = time.time()
        rows = await db_all(self.kernel, "SELECT id, title, start FROM os_events WHERE remind_minutes IS NULL AND recurrence IS NULL")
        for r in rows:
            try:
                start = ts(parse_dt(r["start"]))
            except ValueError:
                continue
            if now < start <= now + 15 * 60:
                await self._fire(f"evt:{r['id']}", 24 * 3600, f"Coming up: {r['title']}", "Starts in under 15 minutes.", "info", [_open("calendar", "Open Calendar")])

    # ---- briefing ----------------------------------------------------------------
    async def briefing(self) -> dict[str, Any]:
        snap = await asyncio.to_thread(self._sample)
        now = datetime.now().astimezone()
        end_day = now.replace(hour=23, minute=59, second=59)
        now_ts, end_ts = now.timestamp(), end_day.timestamp()
        events, overdue, today = [], [], []
        for r in await db_all(self.kernel, "SELECT title, start FROM os_events ORDER BY start LIMIT 5000"):
            try:
                t = ts(parse_dt(r["start"]))
            except ValueError:
                continue
            if now_ts <= t <= end_ts:
                events.append((t, r))
        events = [r for _, r in sorted(events, key=lambda x: x[0])[:5]]
        for r in await db_all(self.kernel, "SELECT title, due_at FROM os_tasks WHERE done=0 AND due_at IS NOT NULL LIMIT 2000"):
            try:
                t = ts(parse_dt(r["due_at"]))
            except ValueError:
                continue
            if t < now_ts:
                overdue.append(r)
            elif t <= end_ts:
                today.append(r)
        unread = await db_all(self.kernel, "SELECT id FROM os_notifications WHERE read=0 AND dismissed=0")
        health = "healthy"
        issues: list[str] = []
        if snap["mem"] >= 85:
            issues.append(f"memory {snap['mem']:.0f}%")
        if snap["disk"] >= 85:
            issues.append(f"disk {snap['disk']:.0f}% full")
        b = snap["battery"]
        if b and not b[1] and b[0] <= 25:
            issues.append(f"battery {b[0]:.0f}%")
        if issues:
            health = "needs attention: " + ", ".join(issues)
        parts = [f"System is {health}."]
        if events:
            nxt = events[0]
            t = parse_dt(nxt["start"]).astimezone().strftime("%-I:%M %p").lower()
            parts.append(f"{len(events)} event{'s' if len(events) != 1 else ''} today, next is {nxt['title']} at {t}.")
        else:
            parts.append("Nothing on your calendar for the rest of today.")
        if overdue:
            parts.append(f"{len(overdue)} overdue task{'s' if len(overdue) != 1 else ''}.")
        if today:
            parts.append(f"{len(today)} task{'s' if len(today) != 1 else ''} due today.")
        if unread:
            parts.append(f"{len(unread)} unread notification{'s' if len(unread) != 1 else ''}.")
        return {
            "summary": " ".join(parts),
            "health": health,
            "events": [dict(r) for r in events],
            "overdue": [r["title"] for r in overdue],
            "due_today": [r["title"] for r in today],
            "unread": len(unread),
            "metrics": {"cpu": snap["cpu"], "mem": snap["mem"], "disk": snap["disk"], "battery": snap["battery"][0] if snap["battery"] else None},
        }


def _pulse(request: Request) -> Pulse:
    kernel = kernel_of(request)
    p = getattr(kernel, "_pulse", None)
    if p is None:
        p = kernel._pulse = Pulse(kernel)
    return p


@router.get("/pulse/briefing")
async def pulse_briefing(request: Request) -> dict[str, Any]:
    return await _pulse(request).briefing()


@router.post("/pulse/snooze")
async def pulse_snooze(request: Request, body: dict[str, Any] | None = None) -> dict[str, Any]:
    try:
        minutes = float((body or {}).get("minutes", 60))
    except (TypeError, ValueError):
        minutes = 60.0
    _pulse(request).snooze(max(1.0, min(minutes, 24 * 60)))
    return {"ok": True, "snoozed_minutes": minutes}


@router.get("/pulse/status")
async def pulse_status(request: Request) -> dict[str, Any]:
    p = _pulse(request)
    return {"running": bool(p._task and not p._task.done()), "fired_total": p.fired_total, "snoozed": time.time() < p._snoozed_until, "config": await p._cfg()}


@router.post("/pulse/test")
async def pulse_test(request: Request) -> dict[str, Any]:
    """Fire a sample card so users can preview the experience."""
    p = _pulse(request)
    await push_notification(
        p.kernel, "Pulse is watching your system", "I'll flag CPU hogs, low disk, failing services and more — with one-click fixes.", app="Pulse", level="agent",
        actions=[_open("monitor", "Open Monitor"), _ask("What's up?", "Give me a quick briefing of my system and day.")],
    )
    return {"ok": True}

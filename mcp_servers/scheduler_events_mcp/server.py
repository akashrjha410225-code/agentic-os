"""scheduler_events_mcp — APScheduler cron jobs, watchdog file watchers & cross-device rules."""

from __future__ import annotations

import atexit
import json
import os
import re
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger
from mcp.server.mcpserver import MCPServer
from watchdog.events import FileSystemEvent, FileSystemEventHandler
from watchdog.observers import Observer

mcp = MCPServer("scheduler_events_mcp")

_DB_PATH = Path(os.environ.get("OPENAGENT_DB_PATH", "./data/openagent.db")).expanduser().resolve()
_DB_PATH.parent.mkdir(parents=True, exist_ok=True)


def _conn() -> sqlite3.Connection:
    c = sqlite3.connect(str(_DB_PATH), check_same_thread=False)
    c.row_factory = sqlite3.Row
    c.executescript(
        """
        CREATE TABLE IF NOT EXISTS scheduled_jobs (
            job_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            schedule_expr TEXT NOT NULL,
            prompt TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS file_watchers (
            watcher_id TEXT PRIMARY KEY,
            watch_path TEXT NOT NULL,
            prompt_template TEXT NOT NULL,
            events TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS cross_device_rules (
            rule_id TEXT PRIMARY KEY,
            rule_name TEXT NOT NULL,
            trigger_type TEXT NOT NULL,
            pattern TEXT NOT NULL,
            action_prompt TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS scheduled_events_outbox (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_type TEXT NOT NULL,
            source_id TEXT NOT NULL,
            prompt TEXT NOT NULL,
            payload_json TEXT NOT NULL DEFAULT '{}',
            processed INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );
        """
    )
    c.commit()
    return c


_DB = _conn()
_SCHEDULER = BackgroundScheduler(daemon=True)
_SCHEDULER.start()
_OBSERVER = Observer()
_OBSERVER.daemon = True
_OBSERVER.start()
_WATCH_HANDLES: dict[str, Any] = {}


def _shutdown_background() -> None:
    try:
        _SCHEDULER.shutdown(wait=False)
    except Exception:
        pass
    try:
        _OBSERVER.stop()
        _OBSERVER.join(timeout=1.0)
    except Exception:
        pass


atexit.register(_shutdown_background)


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _enqueue_event(source_type: str, source_id: str, prompt: str, payload: dict[str, Any] | None = None) -> None:
    _DB.execute(
        """
        INSERT INTO scheduled_events_outbox(source_type, source_id, prompt, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?)
        """,
        (source_type, source_id, prompt, json.dumps(payload or {}), _now()),
    )
    _DB.commit()


def _parse_schedule(expr: str) -> CronTrigger | IntervalTrigger:
    clean = expr.strip().lower()
    # Match "every 5m", "every 30s", "every 2h"
    m = re.match(r"^every\s+(\d+)\s*(s|sec|seconds?|m|min|minutes?|h|hr|hours?)$", clean)
    if m:
        val = int(m.group(1))
        unit = m.group(2)[0]
        if unit == "s":
            return IntervalTrigger(seconds=val)
        if unit == "m":
            return IntervalTrigger(minutes=val)
        return IntervalTrigger(hours=val)

    # Match "daily at HH:MM"
    m_daily = re.match(r"^daily\s+at\s+(\d{1,2}):(\d{2})$", clean)
    if m_daily:
        return CronTrigger(hour=int(m_daily.group(1)), minute=int(m_daily.group(2)))

    # Standard 5-field cron
    parts = clean.split()
    if len(parts) == 5:
        return CronTrigger.from_crontab(clean)

    raise ValueError(
        f"Unsupported schedule expression '{expr}'. Use 'every 5m', 'daily at 09:00', or 5-field cron '*/5 * * * *'."
    )


class _WatchHandler(FileSystemEventHandler):
    def __init__(self, watcher_id: str, prompt_template: str, events: set[str]) -> None:
        self.watcher_id = watcher_id
        self.prompt_template = prompt_template
        self.events = events

    def on_any_event(self, event: FileSystemEvent) -> None:
        if event.is_directory:
            return
        if event.event_type in self.events:
            prompt = self.prompt_template.replace("{path}", event.src_path).replace(
                "{event}", event.event_type
            )
            _enqueue_event(
                "watchdog",
                self.watcher_id,
                prompt,
                {"path": event.src_path, "event": event.event_type},
            )


@mcp.tool()
def create_job(name: str, schedule_expr: str, prompt: str) -> str:
    """Create a recurring scheduled job using natural intervals ('every 5m', 'daily at 09:00') or cron."""
    trigger = _parse_schedule(schedule_expr)
    job_id = str(uuid4())[:8]
    _SCHEDULER.add_job(
        _enqueue_event,
        trigger=trigger,
        args=["cron", job_id, prompt, {"job_name": name}],
        id=job_id,
        replace_existing=True,
    )
    _DB.execute(
        "INSERT INTO scheduled_jobs(job_id, name, schedule_expr, prompt, created_at) VALUES (?, ?, ?, ?, ?)",
        (job_id, name, schedule_expr, prompt, _now()),
    )
    _DB.commit()
    return json.dumps({"status": "created", "job_id": job_id, "name": name, "schedule": schedule_expr})


@mcp.tool()
def list_jobs() -> str:
    """List all scheduled cron/interval jobs."""
    rows = _DB.execute(
        "SELECT job_id, name, schedule_expr, prompt, enabled, created_at FROM scheduled_jobs ORDER BY created_at DESC"
    ).fetchall()
    return json.dumps([dict(r) for r in rows])


@mcp.tool()
def delete_job(job_id: str) -> str:
    """Delete a scheduled job by job_id."""
    try:
        _SCHEDULER.remove_job(job_id)
    except Exception:
        pass
    cur = _DB.execute("DELETE FROM scheduled_jobs WHERE job_id = ?", (job_id,))
    _DB.commit()
    return json.dumps({"status": "deleted" if cur.rowcount else "not_found", "job_id": job_id})


@mcp.tool()
def add_watcher(watch_path: str, prompt_template: str, events: str = "created,modified") -> str:
    """Attach a live watchdog filesystem watcher to a directory."""
    target = Path(watch_path).expanduser().resolve()
    if not target.exists() or not target.is_dir():
        return f"Error: Directory does not exist: {target}"
    watcher_id = str(uuid4())[:8]
    ev_set = {e.strip().lower() for e in events.split(",") if e.strip()}
    handle = _OBSERVER.schedule(_WatchHandler(watcher_id, prompt_template, ev_set), str(target), recursive=False)
    _WATCH_HANDLES[watcher_id] = handle
    _DB.execute(
        "INSERT INTO file_watchers(watcher_id, watch_path, prompt_template, events, created_at) VALUES (?, ?, ?, ?, ?)",
        (watcher_id, str(target), prompt_template, events, _now()),
    )
    _DB.commit()
    return json.dumps({"status": "watching", "watcher_id": watcher_id, "path": str(target)})


@mcp.tool()
def list_watchers() -> str:
    """List active filesystem watchers."""
    rows = _DB.execute(
        "SELECT watcher_id, watch_path, prompt_template, events, created_at FROM file_watchers"
    ).fetchall()
    return json.dumps([dict(r) for r in rows])


@mcp.tool()
def remove_watcher(watcher_id: str) -> str:
    """Stop and remove a filesystem watcher."""
    handle = _WATCH_HANDLES.pop(watcher_id, None)
    if handle is not None:
        _OBSERVER.unschedule(handle)
    cur = _DB.execute("DELETE FROM file_watchers WHERE watcher_id = ?", (watcher_id,))
    _DB.commit()
    return json.dumps({"status": "removed" if cur.rowcount else "not_found", "watcher_id": watcher_id})


@mcp.tool()
def add_cross_device_rule(rule_name: str, trigger_type: str, pattern: str, action_prompt: str) -> str:
    """Register a cross-device trigger rule (e.g., Android notification regex -> laptop action)."""
    rule_id = str(uuid4())[:8]
    _DB.execute(
        """
        INSERT INTO cross_device_rules(rule_id, rule_name, trigger_type, pattern, action_prompt, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (rule_id, rule_name, trigger_type, pattern, action_prompt, _now()),
    )
    _DB.commit()
    return json.dumps({"status": "created", "rule_id": rule_id, "rule_name": rule_name})


@mcp.tool()
def list_cross_device_rules() -> str:
    """List configured cross-device trigger rules."""
    rows = _DB.execute(
        "SELECT rule_id, rule_name, trigger_type, pattern, action_prompt, created_at FROM cross_device_rules"
    ).fetchall()
    return json.dumps([dict(r) for r in rows])


if __name__ == "__main__":
    mcp.run(transport="stdio")

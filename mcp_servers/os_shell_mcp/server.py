"""os_shell_mcp — lets the agent drive the AgenticOS shell through the brain's own /api/os/* REST API."""

from __future__ import annotations

import json
import os
from typing import Any

import httpx
from mcp.server.mcpserver import MCPServer

mcp = MCPServer("os_shell_mcp")

_BRAIN_URL = os.environ.get("OPENAGENT_BRAIN_URL", "http://127.0.0.1:8420").rstrip("/")
_TOKEN = os.environ.get("OPENAGENT_TOKEN", "")
_TIMEOUT = 20.0
_SIGNALS = {"TERM", "KILL", "STOP", "CONT", "HUP"}
_LEVELS = {"info", "success", "warning", "error", "agent"}


async def _call(method: str, path: str, *, params: dict[str, Any] | None = None, body: dict[str, Any] | None = None) -> str:
    """Call the brain REST API; always returns a JSON string (errors included, never raises)."""
    url = f"{_BRAIN_URL}/api/os{path}"
    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
            resp = await client.request(
                method, url, params=params, json=body, headers={"Authorization": f"Bearer {_TOKEN}"}
            )
        try:
            data: Any = resp.json()
        except ValueError:
            data = {"raw": resp.text[:2000]}
        if resp.status_code >= 400:
            detail = data.get("detail") if isinstance(data, dict) else data
            return json.dumps({"error": detail, "status": resp.status_code})
        return json.dumps(data)[:60000]
    except httpx.HTTPError as exc:
        return json.dumps({"error": f"brain unreachable: {exc}"})


@mcp.tool()
async def open_app(app: str, args: dict[str, Any] | None = None) -> str:
    """Open (or focus) an application window in the desktop shell by app id, e.g. 'files', 'terminal', 'notes'."""
    return await _call("POST", "/ui/command", body={"action": "open_app", "app": app, "args": args or {}})


@mcp.tool()
async def close_app(app: str) -> str:
    """Close an application window in the desktop shell by app id."""
    return await _call("POST", "/ui/command", body={"action": "close_app", "app": app})


@mcp.tool()
async def notify(title: str, body: str = "", level: str = "agent") -> str:
    """Create a persistent notification in the shell's notification center (level: info|success|warning|error|agent)."""
    lvl = level if level in _LEVELS else "agent"
    return await _call("POST", "/notifications", body={"title": title, "body": body, "app": "agent", "level": lvl})


@mcp.tool()
async def toast(text: str) -> str:
    """Show a transient toast message on the desktop (not persisted)."""
    return await _call("POST", "/ui/command", body={"action": "toast", "text": text, "level": "agent"})


@mcp.tool()
async def list_processes(q: str = "", limit: int = 30) -> str:
    """List running processes sorted by CPU, optionally filtered by name/cmdline text."""
    return await _call("GET", "/processes", params={"q": q, "limit": max(1, min(limit, 200)), "sort": "cpu"})


@mcp.tool()
async def signal_process(pid: int, signal: str = "TERM") -> str:
    """Send a signal (TERM, KILL, STOP, CONT, HUP) to one of the user's own processes (Tier 2: needs approval).

    pid 1, the brain itself and other users' processes are always refused.
    """
    sig = signal.upper().removeprefix("SIG")
    if sig not in _SIGNALS:
        return json.dumps({"error": f"signal must be one of {sorted(_SIGNALS)}"})
    return await _call("POST", f"/processes/{int(pid)}/signal", body={"signal": sig})


@mcp.tool()
async def get_system_snapshot() -> str:
    """Return system info plus the current CPU/memory/disk/network/battery state."""
    info = json.loads(await _call("GET", "/system/info"))
    power = json.loads(await _call("GET", "/power"))
    top = json.loads(await _call("GET", "/processes", params={"limit": 5, "sort": "cpu"}))
    import psutil

    vm = psutil.virtual_memory()
    return json.dumps(
        {
            "info": info,
            "cpu_percent": psutil.cpu_percent(interval=0.2),
            "mem": {"total": vm.total, "used": vm.used, "percent": vm.percent},
            "battery": power.get("battery") if isinstance(power, dict) else None,
            "top_processes": [
                {"pid": p["pid"], "name": p["name"], "cpu": p["cpu"]} for p in (top.get("processes") or [])
            ]
            if isinstance(top, dict)
            else [],
        }
    )


@mcp.tool()
async def set_volume(percent: int, target: str = "output") -> str:
    """Set the output (speaker) or input (microphone) volume, 0-100."""
    tgt = target if target in ("output", "input") else "output"
    return await _call("POST", "/audio/volume", body={"target": tgt, "percent": max(0, min(100, int(percent)))})


@mcp.tool()
async def set_brightness(percent: int) -> str:
    """Set the display brightness, 5-100."""
    return await _call("POST", "/display/brightness", body={"percent": max(5, min(100, int(percent)))})


@mcp.tool()
async def get_network_status() -> str:
    """Return Wi-Fi/ethernet status: active connections, nearby Wi-Fi networks, devices, connectivity."""
    return await _call("GET", "/network")


@mcp.tool()
async def create_note(title: str, body: str = "", tags: list[str] | None = None) -> str:
    """Create a markdown note in the Notes app."""
    return await _call("POST", "/notes", body={"title": title, "body": body, "tags": tags or []})


@mcp.tool()
async def create_task(title: str, due_at: str | None = None, priority: int = 0, notes: str = "") -> str:
    """Create a to-do task. due_at is an ISO-8601 datetime (a reminder fires then); priority 0-3."""
    return await _call(
        "POST", "/tasks", body={"title": title, "due_at": due_at, "priority": max(0, min(3, int(priority))), "notes": notes}
    )


@mcp.tool()
async def create_event(
    title: str,
    start: str,
    end: str | None = None,
    description: str = "",
    location: str = "",
    remind_minutes: int | None = None,
    recurrence: str | None = None,
) -> str:
    """Create a calendar event (ISO-8601 start/end). recurrence: daily|weekly|monthly; remind_minutes: minutes before start."""
    body: dict[str, Any] = {
        "title": title, "start": start, "end": end, "description": description,
        "location": location, "remind_minutes": remind_minutes,
        "recurrence": recurrence if recurrence in ("daily", "weekly", "monthly") else None,
    }  # fmt: skip
    return await _call("POST", "/calendar/events", body=body)


@mcp.tool()
async def list_tasks(done: bool | None = None) -> str:
    """List tasks, optionally only done (true) or open (false) ones."""
    params = {} if done is None else {"done": int(done)}
    return await _call("GET", "/tasks", params=params)


@mcp.tool()
async def search_files(query: str, root: str = "", limit: int = 30) -> str:
    """Find files/folders by name (glob like *.pdf or substring) under the home folder or the given root."""
    return await _call("GET", "/fs/search", params={"q": query, "root": root, "limit": max(1, min(limit, 200))})


@mcp.tool()
async def lock_screen() -> str:
    """Lock the desktop shell (the user must enter their PIN to resume)."""
    return await _call("POST", "/ui/command", body={"action": "lock"})


if __name__ == "__main__":
    mcp.run(transport="stdio")

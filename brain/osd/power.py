"""Power: battery, profiles, and gated power actions (always via the safety gate approval flow)."""

from __future__ import annotations

import asyncio
import os
import re
from pathlib import Path
from typing import Any, Literal

import psutil
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from brain.osd.common import audit, emit, have, kernel_of, run_cmd
from brain.osd.notifications import push_notification

router = APIRouter()

PROFILES = ["power-saver", "balanced", "performance"]
_bg: set[asyncio.Task[Any]] = set()


class ProfileBody(BaseModel):
    profile: Literal["power-saver", "balanced", "performance"]


class ActionBody(BaseModel):
    action: Literal["lock", "suspend", "reboot", "poweroff", "logout"]
    confirm: bool = False


def power_actions_enabled(kernel: Any) -> bool:
    if getattr(kernel.settings, "power_actions_enabled", False):
        return True
    return os.environ.get("OPENAGENT_POWER_ACTIONS", "").lower() in ("1", "true", "yes")


def _sysfs_battery() -> dict[str, Any] | None:
    try:
        bats = sorted(Path("/sys/class/power_supply").glob("BAT*"))
    except OSError:
        return None
    if not bats:
        return None
    b = bats[0]

    def rd(name: str) -> str | None:
        try:
            return (b / name).read_text().strip()
        except OSError:
            return None

    info: dict[str, Any] = {"status": (rd("status") or "").lower()}
    for full, design in (("energy_full", "energy_full_design"), ("charge_full", "charge_full_design")):
        f, d = rd(full), rd(design)
        if f and d and d.isdigit() and int(d) > 0:
            info["health"] = round(100 * int(f) / int(d))
            break
    return info


async def _upower() -> dict[str, str]:
    if not have("upower"):
        return {}
    rc, out, _ = await run_cmd("upower", "-e", timeout=3)
    if rc != 0:
        return {}
    dev = next((line.strip() for line in out.splitlines() if "battery" in line), None)
    if not dev:
        return {}
    rc, info, _ = await run_cmd("upower", "-i", dev, timeout=3)
    kv: dict[str, str] = {}
    for line in info.splitlines():
        k, sep, v = line.strip().partition(":")
        if sep:
            kv[k.strip()] = v.strip()
    return kv


async def _battery() -> dict[str, Any] | None:
    batt = await asyncio.to_thread(psutil.sensors_battery)
    if batt is None:
        return None
    sysfs, up = await asyncio.gather(asyncio.to_thread(_sysfs_battery), _upower())
    secs = batt.secsleft if batt.secsleft not in (psutil.POWER_TIME_UNLIMITED, psutil.POWER_TIME_UNKNOWN) else None
    state = up.get("state") or (sysfs or {}).get("status") or ("charging" if batt.power_plugged else "discharging")
    health = (sysfs or {}).get("health")
    if health is None and up.get("capacity"):
        m = re.match(r"([\d.]+)%", up["capacity"])
        health = round(float(m.group(1))) if m else None
    return {
        "percent": round(batt.percent, 1), "plugged": bool(batt.power_plugged),
        "state": state, "secs_left": secs, "health": health,
    }  # fmt: skip


async def _profile() -> tuple[str | None, list[str]]:
    if not have("powerprofilesctl"):
        return None, []
    rc, out, _ = await run_cmd("powerprofilesctl", "get", timeout=3)
    cur = out.strip() if rc == 0 and out.strip() else None
    rc2, lst, _ = await run_cmd("powerprofilesctl", "list", timeout=3)
    names = re.findall(r"^\*?\s*([a-z\-]+):\s*$", lst, re.MULTILINE) if rc2 == 0 else []
    return cur, names or PROFILES


@router.get("/power")
async def get_power(request: Request) -> dict[str, Any]:
    batt, (profile, profiles) = await asyncio.gather(_battery(), _profile())
    import time

    return {
        "battery": batt, "profile": profile, "profiles": profiles,
        "uptime_s": int(time.time() - psutil.boot_time()),
        "actions_enabled": power_actions_enabled(kernel_of(request)),
    }  # fmt: skip


@router.post("/power/profile")
async def set_profile(body: ProfileBody, request: Request) -> dict[str, Any]:
    if not have("powerprofilesctl"):
        raise HTTPException(503, "powerprofilesctl not available")
    rc, _, err = await run_cmd("powerprofilesctl", "set", body.profile, timeout=5)
    await audit(kernel_of(request), "os.power_profile", "executed" if rc == 0 else "failed", err.strip()[:160], body.model_dump(), tier=1)
    if rc != 0:
        raise HTTPException(502, err.strip()[:300] or "powerprofilesctl failed")
    return {"ok": True, "profile": body.profile}


async def execute_action(action: str) -> tuple[int, str]:
    """Actually perform a power action. Only ever called after approval."""
    if action in ("suspend", "reboot", "poweroff"):
        rc, _, err = await run_cmd("systemctl", action, timeout=15)
        return rc, err.strip()
    if action == "logout":
        sid = os.environ.get("XDG_SESSION_ID")
        if not sid or not have("loginctl"):
            return 1, "no login session id available"
        rc, _, err = await run_cmd("loginctl", "terminate-session", sid, timeout=10)
        return rc, err.strip()
    return 1, "unsupported action"


async def _approved_run(kernel: Any, action: str) -> None:
    from brain.safety.gate import SafetyDeniedError

    try:
        await kernel.safety_gate.authorize("os.power_action", {"action": action}, device_id="os-shell")
    except SafetyDeniedError as exc:
        await audit(kernel, "os.power_action", "denied", str(exc)[:200], {"action": action})
        await push_notification(kernel, f"Power action '{action}' was not approved", str(exc)[:200], app="power", level="warning")
        return
    except Exception as exc:  # pragma: no cover - defensive
        await audit(kernel, "os.power_action", "error", str(exc)[:200], {"action": action})
        return
    await audit(kernel, "os.power_action", "executing", "", {"action": action})
    rc, err = await execute_action(action)
    await audit(kernel, "os.power_action", "executed" if rc == 0 else "failed", err[:200], {"action": action})
    if rc != 0:
        await push_notification(kernel, f"Power action '{action}' failed", err[:200], app="power", level="error")


@router.post("/power/action")
async def power_action(body: ActionBody, request: Request) -> JSONResponse:
    kernel = kernel_of(request)
    if body.action == "lock":
        await audit(kernel, "os.power_action", "executed", "shell lock", {"action": "lock"}, tier=1)
        await emit(kernel, "ui_command", action="lock")
        return JSONResponse({"ok": True, "action": "lock", "status": "done"})
    if not body.confirm:
        raise HTTPException(400, "confirm:true is required for this action")
    if not power_actions_enabled(kernel):
        await audit(kernel, "os.power_action", "refused", "power actions disabled", {"action": body.action})
        raise HTTPException(403, "Power actions are disabled. Set OPENAGENT_POWER_ACTIONS=1 to allow approval-gated power actions.")
    await audit(kernel, "os.power_action", "requested", "awaiting approval", {"action": body.action})
    task = asyncio.get_running_loop().create_task(_approved_run(kernel, body.action))
    _bg.add(task)
    task.add_done_callback(_bg.discard)
    return JSONResponse({"ok": True, "action": body.action, "status": "pending_approval"}, status_code=202)

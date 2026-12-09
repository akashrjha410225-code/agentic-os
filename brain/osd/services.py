"""systemd units (user scope controllable; system scope read-only)."""

from __future__ import annotations

import asyncio
import re
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request

from brain.osd.common import audit, have, kernel_of, run_cmd

router = APIRouter()

_UNIT_RE = re.compile(r"^[A-Za-z0-9:_.@\\-]{1,200}$")
_ACTIONS = {"start", "stop", "restart", "enable", "disable"}


@router.get("/services")
async def list_services(scope: Literal["user", "system"] = "user") -> dict[str, Any]:
    if not have("systemctl"):
        return {"available": False, "units": []}
    flag = ["--user"] if scope == "user" else []
    base = ["systemctl", *flag]
    (rc, out, err), (rc2, out2, _) = await asyncio.gather(
        run_cmd(*base, "list-units", "--type=service", "--all", "--no-legend", "--plain", "--no-pager", timeout=8),
        run_cmd(*base, "list-unit-files", "--type=service", "--no-legend", "--plain", "--no-pager", timeout=8),
    )
    if rc != 0 and not out.strip():
        return {"available": False, "units": [], "error": err.strip()[:200]}
    enabled: dict[str, str] = {}
    if rc2 == 0:
        for line in out2.splitlines():
            cols = line.split()
            if len(cols) >= 2:
                enabled[cols[0]] = cols[1]
    units = []
    for line in out.splitlines():
        cols = line.split(None, 4)
        if len(cols) < 4:
            continue
        name = cols[0].lstrip("●* ")
        if not name.endswith(".service"):
            continue
        units.append(
            {
                "name": name,
                "description": cols[4].strip() if len(cols) > 4 else "",
                "load": cols[1],
                "active": cols[2],
                "sub": cols[3],
                "enabled": enabled.get(name, "unknown"),
            }
        )
    units.sort(key=lambda u: u["name"])
    return {"available": True, "scope": scope, "units": units}


@router.post("/services/{unit}/{action}")
async def service_action(
    unit: str, action: str, request: Request, scope: Literal["user", "system"] = "user"
) -> dict[str, Any]:
    kernel = kernel_of(request)
    if action not in _ACTIONS:
        raise HTTPException(400, f"Unknown action '{action}'")
    if scope != "user":
        await audit(kernel, "os.service_action", "refused", "system scope", {"unit": unit, "action": action})
        raise HTTPException(403, "System-scope service control requires approval via agent")
    if not _UNIT_RE.match(unit) or unit.startswith("-"):
        raise HTTPException(400, "Invalid unit name")
    if "." not in unit:
        unit += ".service"
    if not have("systemctl"):
        raise HTTPException(503, "systemctl not available")
    rc, _, err = await run_cmd("systemctl", "--user", action, unit, timeout=20)
    await audit(
        kernel, "os.service_action", "executed" if rc == 0 else "failed", err.strip()[:200],
        {"unit": unit, "action": action, "scope": scope}, tier=1,
    )  # fmt: skip
    if rc != 0:
        raise HTTPException(502, err.strip()[:300] or f"systemctl exited {rc}")
    return {"ok": True, "unit": unit, "action": action}

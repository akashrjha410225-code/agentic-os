"""Display: brightness (brightnessctl or sysfs), resolution, session type, night light."""

from __future__ import annotations

import asyncio
import os
import re
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from brain.osd.common import audit, have, kernel_of, run_cmd

router = APIRouter()


class BrightnessBody(BaseModel):
    percent: int = Field(ge=0, le=100)


def _backlight_dir() -> Path | None:
    base = Path("/sys/class/backlight")
    try:
        dirs = sorted(p for p in base.iterdir() if (p / "brightness").exists())
    except OSError:
        return None
    return dirs[0] if dirs else None


def _sysfs_brightness() -> int | None:
    d = _backlight_dir()
    if not d:
        return None
    try:
        cur = int((d / "brightness").read_text())
        mx = int((d / "max_brightness").read_text())
        return round(cur * 100 / max(1, mx))
    except (OSError, ValueError):
        return None


async def _brightness() -> int | None:
    if have("brightnessctl"):
        rc, out, _ = await run_cmd("brightnessctl", "-m", timeout=3)
        if rc == 0:
            for line in out.splitlines():
                p = line.split(",")
                if len(p) >= 4 and p[1] == "backlight":
                    m = re.match(r"(\d+)%", p[3])
                    if m:
                        return int(m.group(1))
    return await asyncio.to_thread(_sysfs_brightness)


def _drm_resolution() -> str | None:
    try:
        for card in sorted(Path("/sys/class/drm").glob("card*-*")):
            if (card / "status").read_text().strip() == "connected":
                modes = (card / "modes").read_text().split()
                if modes:
                    return modes[0]
    except OSError:
        pass
    return None


async def _resolution() -> str | None:
    if os.environ.get("DISPLAY") and have("xrandr"):
        rc, out, _ = await run_cmd("xrandr", "--current", timeout=3)
        if rc == 0:
            m = re.search(r"^\s+(\d+x\d+)\s+.*\*", out, re.MULTILINE)
            if m:
                return m.group(1)
    return await asyncio.to_thread(_drm_resolution)


def _server() -> str:
    st = os.environ.get("XDG_SESSION_TYPE", "").lower()
    if st in ("x11", "wayland"):
        return st
    if os.environ.get("WAYLAND_DISPLAY"):
        return "wayland"
    return "x11" if os.environ.get("DISPLAY") else "unknown"


async def _night_light() -> bool | None:
    if not have("gsettings"):
        return None
    rc, out, _ = await run_cmd("gsettings", "get", "org.gnome.settings-daemon.plugins.color", "night-light-enabled", timeout=3)
    return out.strip() == "true" if rc == 0 else None


@router.get("/display")
async def get_display() -> dict[str, Any]:
    bright, res, nl = await asyncio.gather(_brightness(), _resolution(), _night_light())
    return {
        "available": bright is not None or res is not None,
        "brightness_percent": bright,
        "resolution": res,
        "server": _server(),
        "night_light": nl,
    }


@router.post("/display/brightness")
async def set_brightness(body: BrightnessBody, request: Request) -> dict[str, Any]:
    pct = max(5, body.percent)  # never allow a black screen
    kernel = kernel_of(request)
    backend, err = None, ""
    if have("brightnessctl"):
        rc, _, e = await run_cmd("brightnessctl", "-c", "backlight", "set", f"{pct}%", timeout=4)
        if rc == 0:
            backend = "brightnessctl"
        err = e.strip()
    if backend is None:
        d = _backlight_dir()
        if d is None:
            raise HTTPException(503, "No controllable backlight found")
        try:
            mx = int((d / "max_brightness").read_text())
            await asyncio.to_thread((d / "brightness").write_text, str(max(1, round(mx * pct / 100))))
            backend = "sysfs"
        except (OSError, ValueError) as exc:
            await audit(kernel, "os.display_brightness", "failed", str(exc), {"percent": pct}, tier=1)
            raise HTTPException(403, f"Cannot set brightness: {err or exc}") from None
    await audit(kernel, "os.display_brightness", "executed", backend, {"percent": pct}, tier=1)
    return {"ok": True, "brightness_percent": pct, "backend": backend}

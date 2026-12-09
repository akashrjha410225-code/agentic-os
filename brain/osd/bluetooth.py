"""Bluetooth via bluetoothctl (non-interactive subcommands)."""

from __future__ import annotations

import asyncio
import re
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from brain.osd.common import audit, have, kernel_of, run_cmd

router = APIRouter()

_ADDR = re.compile(r"^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$")


class PowerBody(BaseModel):
    on: bool


class ConnectBody(BaseModel):
    address: str
    connect: bool = True


def _kv(text: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in text.splitlines():
        k, sep, v = line.strip().partition(":")
        if sep:
            out[k.strip()] = v.strip()
    return out


async def _device_info(addr: str, name: str) -> dict[str, Any]:
    rc, out, _ = await run_cmd("bluetoothctl", "info", addr, timeout=4)
    kv = _kv(out) if rc == 0 else {}
    return {
        "address": addr,
        "name": kv.get("Alias") or kv.get("Name") or name,
        "paired": kv.get("Paired") == "yes",
        "connected": kv.get("Connected") == "yes",
        "type": kv.get("Icon", "unknown"),
    }


async def _status() -> dict[str, Any]:
    if not have("bluetoothctl"):
        return {"available": False, "powered": False, "devices": []}
    rc, show, _ = await run_cmd("bluetoothctl", "show", timeout=4)
    if rc != 0 or "Controller" not in show:
        return {"available": False, "powered": False, "devices": []}
    powered = _kv(show).get("Powered") == "yes"
    _, devs, _ = await run_cmd("bluetoothctl", "devices", timeout=4)
    found = [m.groups() for m in (re.match(r"Device\s+(\S+)\s+(.*)", line) for line in devs.splitlines()) if m]
    devices = await asyncio.gather(*(_device_info(a, n) for a, n in found[:50]))
    devices.sort(key=lambda d: (not d["connected"], not d["paired"], d["name"].lower()))
    return {"available": True, "powered": powered, "devices": devices}


@router.get("/bluetooth")
async def get_bluetooth() -> dict[str, Any]:
    return await _status()


async def _ctl(request: Request, tool: str, args: dict[str, Any], *cmd: str, timeout: float = 15) -> None:
    if not have("bluetoothctl"):
        raise HTTPException(503, "bluetoothctl not available")
    rc, out, err = await run_cmd("bluetoothctl", *cmd, timeout=timeout)
    failed = rc != 0 or "Failed" in out or "not available" in out
    await audit(kernel_of(request), tool, "failed" if failed else "executed", out.strip()[-160:], args, tier=1)
    if failed:
        raise HTTPException(502, (out.strip() or err.strip() or f"bluetoothctl exited {rc}")[-300:])


@router.post("/bluetooth/power")
async def bt_power(body: PowerBody, request: Request) -> dict[str, Any]:
    await _ctl(request, "os.bluetooth_power", {"on": body.on}, "power", "on" if body.on else "off")
    return {"ok": True, "powered": body.on}


@router.post("/bluetooth/connect")
async def bt_connect(body: ConnectBody, request: Request) -> dict[str, Any]:
    if not _ADDR.match(body.address):
        raise HTTPException(400, "Invalid Bluetooth address")
    await _ctl(request, "os.bluetooth_connect", body.model_dump(), "connect" if body.connect else "disconnect", body.address, timeout=20)
    return {"ok": True, "address": body.address, "connected": body.connect}


@router.post("/bluetooth/scan")
async def bt_scan() -> dict[str, Any]:
    if not have("bluetoothctl"):
        return {"available": False, "powered": False, "devices": []}
    await run_cmd("bluetoothctl", "--timeout", "5", "scan", "on", timeout=9)
    return await _status()

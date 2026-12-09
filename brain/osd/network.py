"""Network (NetworkManager via nmcli): status, Wi-Fi control, SSRF-safe ping."""

from __future__ import annotations

import asyncio
import ipaddress
import re
import socket
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from brain.osd.common import audit, have, kernel_of, run_cmd, split_terse

router = APIRouter()

_HOST_RE = re.compile(r"^(?!-)[A-Za-z0-9.\-]{1,253}$")


class ToggleBody(BaseModel):
    enabled: bool


class ConnectBody(BaseModel):
    ssid: str = Field(min_length=1, max_length=64)
    password: str | None = Field(default=None, max_length=128)


class NameBody(BaseModel):
    name: str = Field(min_length=1, max_length=200)


class PingBody(BaseModel):
    host: str = Field(min_length=1, max_length=253)


def _unavailable() -> dict[str, Any]:
    return {
        "available": False, "wifi_enabled": False, "connectivity": "unknown",
        "active": [], "wifi": [], "devices": [],
    }  # fmt: skip


async def _device_ip(device: str) -> dict[str, Any]:
    rc, out, _ = await run_cmd("nmcli", "-t", "-f", "IP4.ADDRESS,IP4.GATEWAY,IP4.DNS", "device", "show", device, timeout=4)
    ip, gw, dns = None, None, []
    if rc == 0:
        for line in out.splitlines():
            k, _, v = line.partition(":")
            if k.startswith("IP4.ADDRESS") and ip is None and v:
                ip = v.split("/")[0]
            elif k.startswith("IP4.GATEWAY") and v:
                gw = v
            elif k.startswith("IP4.DNS") and v:
                dns.append(v)
    return {"ip": ip, "gateway": gw, "dns": dns}


@router.get("/network")
async def get_network() -> dict[str, Any]:
    if not have("nmcli"):
        return _unavailable()
    (rc_r, radio, _), (rc_c, conn, _), (rc_a, act, _), (rc_w, wifi, _), (rc_d, dev, _) = await asyncio.gather(
        run_cmd("nmcli", "radio", "wifi", timeout=4),
        run_cmd("nmcli", "networking", "connectivity", timeout=6),
        run_cmd("nmcli", "-t", "-f", "NAME,TYPE,DEVICE", "connection", "show", "--active", timeout=4),
        run_cmd("nmcli", "-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY,BSSID", "device", "wifi", "list", "--rescan", "no", timeout=6),
        run_cmd("nmcli", "-t", "-f", "DEVICE,TYPE,STATE", "device", "status", timeout=4),
    )
    if rc_a == 127 or (rc_a != 0 and rc_d != 0):
        return _unavailable()

    active: list[dict[str, Any]] = []
    if rc_a == 0:
        rows = [split_terse(line) for line in act.splitlines() if line.strip()]
        rows = [r for r in rows if len(r) >= 3 and r[1] != "loopback" and r[2]]
        details = await asyncio.gather(*(_device_ip(r[2]) for r in rows))
        for r, d in zip(rows, details):
            active.append({"name": r[0], "type": r[1], "device": r[2], **d})

    nets: dict[str, dict[str, Any]] = {}
    if rc_w == 0:
        for line in wifi.splitlines():
            p = split_terse(line)
            if len(p) < 5 or not p[1]:
                continue
            try:
                sig = int(p[2])
            except ValueError:
                sig = 0
            item = {"ssid": p[1], "signal": sig, "security": p[3] or "open", "in_use": p[0].strip() == "*", "bssid": p[4]}
            cur = nets.get(p[1])
            if cur is None or item["in_use"] or (not cur["in_use"] and sig > cur["signal"]):
                nets[p[1]] = item
    wifi_list = sorted(nets.values(), key=lambda n: (not n["in_use"], -n["signal"]))

    devices = []
    if rc_d == 0:
        for line in dev.splitlines():
            p = split_terse(line)
            if len(p) >= 3:
                devices.append({"device": p[0], "type": p[1], "state": p[2]})
    return {
        "available": True,
        "wifi_enabled": radio.strip() == "enabled",
        "connectivity": conn.strip() if rc_c == 0 else "unknown",
        "active": active,
        "wifi": wifi_list,
        "devices": devices,
    }


async def _nmcli_action(kernel: Any, tool: str, args: dict[str, Any], *cmd: str, stdin: str | None = None, timeout: float = 30) -> str:
    if not have("nmcli"):
        raise HTTPException(503, "nmcli not available")
    rc, out, err = await run_cmd("nmcli", *cmd, timeout=timeout, input_text=stdin)
    await audit(kernel, tool, "executed" if rc == 0 else "failed", err.strip()[:200], args, tier=1)
    if rc != 0:
        raise HTTPException(502, (err.strip() or out.strip() or f"nmcli exited {rc}")[:300])
    return out.strip()


@router.post("/network/wifi/toggle")
async def wifi_toggle(body: ToggleBody, request: Request) -> dict[str, Any]:
    await _nmcli_action(kernel_of(request), "os.wifi_toggle", {"enabled": body.enabled}, "radio", "wifi", "on" if body.enabled else "off")
    return {"ok": True, "wifi_enabled": body.enabled}


@router.post("/network/wifi/connect")
async def wifi_connect(body: ConnectBody, request: Request) -> dict[str, Any]:
    ssid = body.ssid
    if ssid.startswith("-") or "\x00" in ssid or len(ssid.encode()) > 32:
        raise HTTPException(400, "Invalid SSID")
    # password goes via stdin (--ask), never argv, so it cannot leak through `ps`
    if body.password:
        out = await _nmcli_action(
            kernel_of(request), "os.wifi_connect", {"ssid": ssid},
            "--ask", "device", "wifi", "connect", ssid, stdin=body.password + "\n", timeout=45,
        )  # fmt: skip
    else:
        out = await _nmcli_action(kernel_of(request), "os.wifi_connect", {"ssid": ssid}, "device", "wifi", "connect", ssid, timeout=45)
    return {"ok": True, "ssid": ssid, "message": out[:200]}


@router.post("/network/disconnect")
async def net_disconnect(body: NameBody, request: Request) -> dict[str, Any]:
    if body.name.startswith("-"):
        raise HTTPException(400, "Invalid connection name")
    await _nmcli_action(kernel_of(request), "os.net_disconnect", {"name": body.name}, "connection", "down", "id", body.name)
    return {"ok": True, "name": body.name}


async def resolve_public(host: str) -> str:
    """Resolve host and require every address to be globally routable; return the pinned IP."""
    host = host.strip().rstrip(".")
    try:
        ip = ipaddress.ip_address(host)
        infos = [ip]
    except ValueError:
        if not _HOST_RE.match(host):
            raise HTTPException(400, "Invalid host") from None
        try:
            res = await asyncio.wait_for(asyncio.get_running_loop().getaddrinfo(host, None, type=socket.SOCK_STREAM), 5)
        except (TimeoutError, OSError):
            raise HTTPException(400, "Host could not be resolved") from None
        infos = [ipaddress.ip_address(r[4][0]) for r in res]
    if not infos or any(not i.is_global for i in infos):
        raise HTTPException(403, "Only public hosts may be pinged")
    return str(sorted(infos, key=lambda i: i.version)[0])


@router.post("/network/ping")
async def net_ping(body: PingBody, request: Request) -> dict[str, Any]:
    ip = await resolve_public(body.host)
    if not have("ping"):
        return {"available": False, "host": body.host, "ip": ip}
    rc, out, err = await run_cmd("ping", "-c", "3", "-W", "2", "-n", ip, timeout=12)
    m = re.search(r"(\d+) packets transmitted, (\d+) (?:packets )?received", out)
    rtt = re.search(r"= ([\d.]+)/([\d.]+)/([\d.]+)", out)
    sent, got = (int(m.group(1)), int(m.group(2))) if m else (3, 0)
    await audit(kernel_of(request), "os.ping", "executed", "", {"host": body.host, "ip": ip}, tier=0)
    return {
        "available": True, "host": body.host, "ip": ip, "ok": got > 0, "sent": sent, "received": got,
        "loss_percent": round(100 * (sent - got) / sent) if sent else 100,
        "rtt_ms": {"min": float(rtt.group(1)), "avg": float(rtt.group(2)), "max": float(rtt.group(3))} if rtt else None,
        "error": err.strip()[:200] if rc not in (0, 1) else None,
    }  # fmt: skip

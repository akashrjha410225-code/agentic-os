"""System info + 1 Hz live metrics stream (psutil, sampled in a worker thread)."""

from __future__ import annotations

import asyncio
import getpass
import os
import platform
import pwd
import threading
import time
from pathlib import Path
from typing import Any

import psutil
from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from brain.osd.common import ws_authorized

router = APIRouter()
ws_router = APIRouter()

_SKIP_FS = {"squashfs", "tmpfs", "devtmpfs", "overlay", "proc", "sysfs", "cgroup2", "efivarfs", "ramfs", "fuse.portal"}


_UNAMES: dict[int, str] = {}


def user_of(info: dict[str, Any]) -> str:
    """User name for a psutil info dict fetched with the "uids" attr.

    Cached per uid: psutil's "username" does a getpwuid() per process, which on
    SSSD/LDAP machines means hundreds of NSS round trips per sample and (when it
    races a subprocess fork) can deadlock the whole brain.
    """
    uids = info.get("uids")
    if not uids:
        return ""
    uid = uids.real
    name = _UNAMES.get(uid)
    if name is None:
        try:
            name = pwd.getpwuid(uid).pw_name
        except (KeyError, OSError):
            name = str(uid)
        _UNAMES[uid] = name
    return name


def _os_pretty() -> str:
    try:
        for line in Path("/etc/os-release").read_text().splitlines():
            if line.startswith("PRETTY_NAME="):
                return line.split("=", 1)[1].strip().strip('"')
    except OSError:
        pass
    return platform.system()


def _cpu_model() -> str:
    try:
        for line in Path("/proc/cpuinfo").read_text().splitlines():
            if line.lower().startswith("model name"):
                return line.split(":", 1)[1].strip()
    except OSError:
        pass
    return platform.processor() or platform.machine()


def _display_server() -> str:
    st = os.environ.get("XDG_SESSION_TYPE", "").lower()
    if st in ("x11", "wayland"):
        return st
    if os.environ.get("WAYLAND_DISPLAY"):
        return "wayland"
    if os.environ.get("DISPLAY"):
        return "x11"
    return "unknown"


def system_info() -> dict[str, Any]:
    try:
        user = getpass.getuser()
    except Exception:
        user = str(os.getuid())
    freq = None
    try:
        f = psutil.cpu_freq()
        freq = round(f.max or f.current) if f else None
    except Exception:
        pass
    return {
        "hostname": platform.node(),
        "os": _os_pretty(),
        "kernel": platform.release(),
        "arch": platform.machine(),
        "cpu_model": _cpu_model(),
        "cpu_cores": psutil.cpu_count(logical=False) or psutil.cpu_count() or 1,
        "cpu_threads": psutil.cpu_count(logical=True) or 1,
        "cpu_max_mhz": freq,
        "ram_total": psutil.virtual_memory().total,
        "boot_time": psutil.boot_time(),
        "uptime_s": int(time.time() - psutil.boot_time()),
        "user": user,
        "shell": os.environ.get("SHELL", ""),
        "display_server": _display_server(),
        "python": platform.python_version(),
    }


class Sampler:
    """Shared sampler: one psutil pass per ~second regardless of subscriber count."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._last: dict[str, Any] | None = None
        self._last_at = 0.0
        self._prev_net: dict[str, Any] | None = None
        self._prev_disk: Any = None
        self._prev_t = 0.0
        self.primed = False

    def prime(self) -> None:
        with self._lock:
            if self.primed:
                return
            psutil.cpu_percent(percpu=True)
            for p in psutil.process_iter(["cpu_percent"]):
                pass
            self.primed = True

    def snapshot(self, max_age: float = 0.8) -> dict[str, Any]:
        with self._lock:
            now = time.monotonic()
            if self._last is not None and now - self._last_at < max_age:
                return self._last
            snap = self._collect(now)
            self._last, self._last_at = snap, now
            return snap

    def _collect(self, now: float) -> dict[str, Any]:
        dt = max(now - self._prev_t, 0.001) if self._prev_t else None
        per_core = psutil.cpu_percent(percpu=True)
        total = round(sum(per_core) / len(per_core), 1) if per_core else 0.0
        try:
            freq = psutil.cpu_freq()
            freq_mhz = round(freq.current) if freq else None
        except Exception:
            freq_mhz = None
        try:
            load = [round(x, 2) for x in os.getloadavg()]
        except OSError:
            load = [0.0, 0.0, 0.0]
        vm = psutil.virtual_memory()
        sw = psutil.swap_memory()

        parts: list[dict[str, Any]] = []
        seen: set[str] = set()
        for p in psutil.disk_partitions(all=False):
            if p.fstype in _SKIP_FS or p.mountpoint in seen or p.mountpoint.startswith("/snap"):
                continue
            if p.mountpoint.startswith(("/var/lib/docker", "/run/")):
                continue
            seen.add(p.mountpoint)
            try:
                u = psutil.disk_usage(p.mountpoint)
            except OSError:
                continue
            parts.append(
                {
                    "mount": p.mountpoint,
                    "device": p.device,
                    "fstype": p.fstype,
                    "total": u.total,
                    "used": u.used,
                    "percent": u.percent,
                }
            )
        io_now = psutil.disk_io_counters()
        read_bps = write_bps = 0
        if io_now and self._prev_disk and dt:
            read_bps = max(0, int((io_now.read_bytes - self._prev_disk.read_bytes) / dt))
            write_bps = max(0, int((io_now.write_bytes - self._prev_disk.write_bytes) / dt))
        self._prev_disk = io_now

        counters = psutil.net_io_counters(pernic=True)
        addrs = psutil.net_if_addrs()
        stats = psutil.net_if_stats()
        ifaces: list[dict[str, Any]] = []
        rx_tot = tx_tot = 0
        for name, c in counters.items():
            if name == "lo":
                continue
            rx = tx = 0
            if self._prev_net and name in self._prev_net and dt:
                rx = max(0, int((c.bytes_recv - self._prev_net[name].bytes_recv) / dt))
                tx = max(0, int((c.bytes_sent - self._prev_net[name].bytes_sent) / dt))
            ip = next((a.address for a in addrs.get(name, []) if a.family.name == "AF_INET"), None)
            st = stats.get(name)
            ifaces.append({"name": name, "up": bool(st and st.isup), "ip": ip, "rx_bps": rx, "tx_bps": tx})
            rx_tot += rx
            tx_tot += tx
        self._prev_net = counters
        self._prev_t = now

        temps: list[dict[str, Any]] = []
        try:
            for chip, entries in (psutil.sensors_temperatures() or {}).items():
                for e in entries:
                    temps.append({"label": f"{chip}:{e.label}" if e.label else chip, "current": e.current})
        except Exception:
            pass
        battery = None
        try:
            b = psutil.sensors_battery()
            if b:
                secs = b.secsleft if b.secsleft not in (psutil.POWER_TIME_UNLIMITED, psutil.POWER_TIME_UNKNOWN) else None
                battery = {"percent": round(b.percent, 1), "plugged": bool(b.power_plugged), "secs_left": secs}
        except Exception:
            pass

        procs: list[dict[str, Any]] = []
        for p in psutil.process_iter(["pid", "name", "cpu_percent", "memory_percent", "uids"]):
            i = p.info
            if i.get("pid") == 0:
                continue
            procs.append(
                {
                    "pid": i["pid"],
                    "name": i.get("name") or "?",
                    "cpu": round(i.get("cpu_percent") or 0.0, 1),
                    "mem": round(i.get("memory_percent") or 0.0, 1),
                    "user": user_of(i),
                }
            )
        procs.sort(key=lambda r: (r["cpu"], r["mem"]), reverse=True)

        return {
            "t": time.time(),
            "cpu": {"percent": total, "per_core": per_core, "freq_mhz": freq_mhz, "load": load},
            "mem": {
                "total": vm.total,
                "used": vm.used,
                "available": vm.available,
                "percent": vm.percent,
                "swap_total": sw.total,
                "swap_used": sw.used,
            },
            "disk": {"partitions": parts, "io": {"read_bps": read_bps, "write_bps": write_bps}},
            "net": {"rx_bps": rx_tot, "tx_bps": tx_tot, "ifaces": ifaces},
            "temps": temps,
            "battery": battery,
            "top": procs[:8],
        }


sampler = Sampler()


@router.get("/system/info")
async def get_system_info() -> dict[str, Any]:
    return await asyncio.to_thread(system_info)


@ws_router.websocket("/stream")
async def system_stream(websocket: WebSocket) -> None:
    if not ws_authorized(websocket):
        await websocket.close(code=1008, reason="Unauthorized")
        return
    await websocket.accept()
    await asyncio.to_thread(sampler.prime)
    closed = asyncio.Event()

    async def _drain() -> None:
        try:
            while True:
                await websocket.receive_text()
        except Exception:
            closed.set()

    drain = asyncio.create_task(_drain())
    try:
        while not closed.is_set():
            snap = await asyncio.to_thread(sampler.snapshot)
            await websocket.send_json(snap)
            try:
                await asyncio.wait_for(closed.wait(), timeout=1.0)
            except TimeoutError:
                pass
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        drain.cancel()

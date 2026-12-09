"""AgenticOS OS-services layer (`/api/os/*`, `/ws/os/*`). See docs/OS_API.md."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from typing import Any

from fastapi import Depends, FastAPI

from brain.osd import (
    agent_overview,
    apps,
    audio,
    auth,
    bluetooth,
    display,
    fs,
    network,
    notifications,
    packages,
    pim,
    power,
    prefs,
    proactive,
    processes,
    pty_term,
    search,
    services,
    system,
    ui,
)
from brain.osd import extras
from brain.osd.common import bearer_or_query, ensure_schema
from brain.osd.notifications import push_notification

logger = logging.getLogger("openagent.osd")

__all__ = ["mount", "start", "stop", "push_notification"]

_REST_MODULES = (
    system, processes, services, fs, pty_term, network, bluetooth, audio, display, power,
    notifications, pim, prefs, auth, search, apps, packages, agent_overview, ui, proactive,
)  # fmt: skip


def mount(app: FastAPI, kernel: Any, verify_bearer: Callable[..., Any]) -> None:
    """Register all OS-service routes on `app` and prepare the SQLite schema."""
    ensure_schema(kernel.store)
    app.state.kernel = kernel
    deps = [Depends(verify_bearer)]
    for mod in _REST_MODULES:
        app.include_router(mod.router, prefix="/api/os", dependencies=deps)
    # routes that also accept ?token= (used by <img>/<video>/<a download>)
    app.include_router(fs.media_router, prefix="/api/os")
    app.include_router(apps.media_router, prefix="/api/os")
    # websockets authenticate themselves with ?token= (hmac.compare_digest)
    app.include_router(system.ws_router, prefix="/ws/os")
    app.include_router(pty_term.ws_router, prefix="/ws/os")
    ext_mods = extras.load_extensions()
    for mod in ext_mods:
        if getattr(mod, "router", None) is not None:
            app.include_router(mod.router, prefix="/api/os", dependencies=deps)
        if getattr(mod, "ws_router", None) is not None:
            app.include_router(mod.ws_router, prefix="/ws/os")
    state = {"ext": ext_mods, "reminders": pim.ReminderLoop(kernel), "watcher": fs.FsWatcher(kernel)}
    kernel._osd = state
    kernel._pulse = proactive.Pulse(kernel)


async def start(kernel: Any) -> None:
    """Start background services (reminder loop, fs watcher). Safe to call once per kernel start."""
    state = getattr(kernel, "_osd", None)
    if not state:
        return
    state["reminders"].start()
    await extras.start_all(kernel, state.get("ext", []))
    state["watcher"].start(asyncio.get_running_loop())
    getattr(kernel, "_pulse").start()
    logger.info("OS services started (reminders + fs watcher)")


async def stop(kernel: Any) -> None:
    state = getattr(kernel, "_osd", None)
    if not state:
        return
    await extras.stop_all(kernel, state.get("ext", []))
    await state["reminders"].stop()
    await getattr(kernel, "_pulse").stop()
    state["watcher"].stop()


_ = bearer_or_query  # re-exported for convenience

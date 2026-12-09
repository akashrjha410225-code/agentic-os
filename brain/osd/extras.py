"""Optional OS-service extensions. Each `brain/osd/ext_*.py` module may expose:
    router: APIRouter                      (mounted under /api/os)
    ws_router: APIRouter                   (mounted under /ws/os; must self-authenticate)
    async def start(kernel) / stop(kernel) (background services)
Modules that fail to import are skipped (and logged) so one bad extension can never take the OS down.
"""

from __future__ import annotations

import importlib
import logging
import pkgutil
from types import ModuleType
from typing import Any

logger = logging.getLogger("openagent.osd.extras")


def load_extensions() -> list[ModuleType]:
    import brain.osd as pkg

    mods: list[ModuleType] = []
    for info in pkgutil.iter_modules(pkg.__path__):
        if not info.name.startswith("ext_"):
            continue
        try:
            mods.append(importlib.import_module(f"brain.osd.{info.name}"))
        except Exception as exc:  # pragma: no cover
            logger.warning("OS extension %s failed to import: %s", info.name, exc)
    return mods


async def start_all(kernel: Any, mods: list[ModuleType]) -> None:
    for m in mods:
        fn = getattr(m, "start", None)
        if fn:
            try:
                await fn(kernel)
            except Exception as exc:  # pragma: no cover
                logger.warning("extension %s start failed: %s", m.__name__, exc)


async def stop_all(kernel: Any, mods: list[ModuleType]) -> None:
    for m in mods:
        fn = getattr(m, "stop", None)
        if fn:
            try:
                await fn(kernel)
            except Exception:  # pragma: no cover
                pass

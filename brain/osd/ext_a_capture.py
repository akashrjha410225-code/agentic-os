"""Screenshots (mss) + a base64 binary writer used by the annotator / recorders."""

from __future__ import annotations

import asyncio
import base64
import binascii
import os
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from brain.osd import fs
from brain.osd.common import audit, emit, kernel_of
from brain.osd.notifications import push_notification

router = APIRouter()

MAX_DELAY = 30.0
MAX_BINARY = 64 * 1024 * 1024
IMG_EXT = {".png", ".jpg", ".jpeg", ".webp"}


def shots_dir() -> Path:
    return Path.home() / "Pictures" / "Screenshots"


def _grab(monitor: int) -> tuple[bytes, int, int]:
    """Capture one monitor to PNG bytes. Separate function so tests can stub it."""
    import mss
    import mss.tools

    with mss.mss() as sct:
        mons = sct.monitors
        if len(mons) < 2:
            raise RuntimeError("No monitor found")
        idx = monitor if 0 <= monitor < len(mons) else 1
        shot = sct.grab(mons[idx])
        return mss.tools.to_png(shot.rgb, shot.size), shot.width, shot.height


class ShotIn(BaseModel):
    delay: float = Field(default=0, ge=0, le=MAX_DELAY)
    monitor: int = Field(default=1, ge=0, le=16)


@router.post("/screenshot")
async def screenshot(body: ShotIn, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    if body.delay:
        await asyncio.sleep(body.delay)
    try:
        png, w, h = await asyncio.to_thread(_grab, body.monitor)
    except ImportError:
        raise HTTPException(501, "Screen capture library (mss) is not installed") from None
    except Exception as exc:
        raise HTTPException(503, f"Screen capture failed: {str(exc)[:200]}") from None
    d = shots_dir()
    d.mkdir(parents=True, exist_ok=True)
    name = f"Screenshot-{datetime.now():%Y%m%d-%H%M%S}.png"
    target = fs.resolve_path(kernel, str(d / name), follow_leaf=False)
    target = fs._unique(target, "-")  # noqa: SLF001 - same-second captures
    await asyncio.to_thread(fs._atomic_write, target, png)  # noqa: SLF001
    await audit(kernel, "os.screenshot", "executed", "", {"path": target}, tier=1)
    await emit(kernel, "fs_change", path=target, event="created")
    await push_notification(
        kernel, "Screenshot saved", os.path.basename(target), app="Capture", level="success",
        actions=[{"label": "Open", "action": "open_app", "args": {"app": "images", "args": {"path": target}}}],
    )  # fmt: skip
    return {"path": target, "width": w, "height": h, "size": len(png)}


@router.get("/screenshots")
async def list_screenshots(request: Request, limit: int = 200) -> dict[str, Any]:
    kernel = kernel_of(request)
    d = shots_dir()

    def work() -> list[dict[str, Any]]:
        if not d.is_dir():
            return []
        real = fs.resolve_path(kernel, str(d))
        out = []
        with os.scandir(real) as it:
            for e in it:
                if e.is_file(follow_symlinks=False) and os.path.splitext(e.name)[1].lower() in IMG_EXT:
                    st = e.stat(follow_symlinks=False)
                    out.append({"name": e.name, "path": os.path.join(real, e.name), "size": st.st_size, "mtime": st.st_mtime})
        out.sort(key=lambda x: x["mtime"], reverse=True)
        return out[: max(1, min(limit, 1000))]

    return {"screenshots": await asyncio.to_thread(work), "dir": str(d)}


class BinaryIn(BaseModel):
    path: str
    base64: str = Field(min_length=1)
    create_parents: bool = False
    overwrite: bool = False


@router.post("/fs/write-binary")
async def write_binary(body: BinaryIn, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    real = fs.resolve_path(kernel, body.path, follow_leaf=False)
    raw = body.base64.split(",", 1)[1] if body.base64.startswith("data:") else body.base64
    if len(raw) > MAX_BINARY * 4 // 3 + 16:
        raise HTTPException(413, "Content too large")
    try:
        data = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(400, "Invalid base64") from None

    def work() -> dict[str, Any]:
        if fs._is_root_itself(kernel, real) or os.path.isdir(real):  # noqa: SLF001
            raise HTTPException(409, "Target is a directory")
        if os.path.lexists(real) and not body.overwrite:
            raise HTTPException(409, "A file with that name already exists")
        if os.path.islink(real):
            raise HTTPException(403, "Refusing to write through a symlink")
        parent = os.path.dirname(real)
        if not os.path.isdir(parent):
            if not body.create_parents:
                raise HTTPException(404, "Parent directory does not exist")
            os.makedirs(parent, exist_ok=True)
        try:
            fs._atomic_write(real, data)  # noqa: SLF001
        except PermissionError:
            raise HTTPException(403, "Permission denied") from None
        return {"ok": True, "path": real, "size": len(data)}

    return await asyncio.to_thread(work)

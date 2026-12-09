"""Installed desktop applications (.desktop entries) and icon serving."""

from __future__ import annotations

import asyncio
import configparser
import glob
import os
import re
import shlex
import threading
import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse

from brain.osd.common import bearer_or_query

router = APIRouter()
media_router = APIRouter()

CACHE_TTL = 30.0
_lock = threading.Lock()
_cache: dict[str, Any] = {"at": 0.0, "apps": [], "icon_paths": set()}
_icon_cache: dict[str, str | None] = {}

_ICON_EXT = (".png", ".svg", ".xpm", ".ico")
_NAME_RE = re.compile(r"^[\w.+\-]{1,200}$")


def _app_dirs() -> list[Path]:
    home = Path.home()
    return [
        Path("/usr/share/applications"),
        Path("/usr/local/share/applications"),
        Path("/var/lib/snapd/desktop/applications"),
        Path("/var/lib/flatpak/exports/share/applications"),
        home / ".local/share/flatpak/exports/share/applications",
        home / ".local/share/applications",
    ]


def _icon_roots() -> list[str]:
    home = Path.home()
    return [
        str(home / ".local/share/icons"), "/usr/share/icons", "/usr/local/share/icons",
        "/var/lib/flatpak/exports/share/icons", str(home / ".local/share/flatpak/exports/share/icons"),
        "/var/lib/snapd/desktop/icons",
    ]  # fmt: skip


def _size_score(path: str) -> float:
    parts = Path(path).parts
    for p in parts:
        if p == "scalable":
            return 1000
        m = re.fullmatch(r"(\d+)x\d+", p)
        if m:
            n = int(m.group(1))
            return n if n <= 256 else 256 - (n - 256) / 100
    return 1


def find_icon(name: str) -> str | None:
    if not name or not _NAME_RE.match(name):
        return None
    if name in _icon_cache:
        return _icon_cache[name]
    cands: list[str] = []
    for root in _icon_roots():
        if os.path.isdir(root):
            for ext in ("png", "svg", "xpm"):
                cands += glob.glob(f"{root}/*/*/apps/{name}.{ext}")
    for ext in ("png", "svg", "xpm"):
        p = f"/usr/share/pixmaps/{name}.{ext}"
        if os.path.exists(p):
            cands.append(p)
    best = max(cands, key=_size_score) if cands else None
    if len(_icon_cache) > 2000:
        _icon_cache.clear()
    _icon_cache[name] = best
    return best


def _scan() -> tuple[list[dict[str, Any]], set[str]]:
    apps: dict[str, dict[str, Any]] = {}
    for d in _app_dirs():
        if not d.is_dir():
            continue
        for f in d.glob("*.desktop"):
            cp = configparser.ConfigParser(interpolation=None, strict=False)
            try:
                cp.read(f, encoding="utf-8")
                if "Desktop Entry" not in cp:
                    continue
                sec = cp["Desktop Entry"]
                if sec.get("Type", "") != "Application":
                    continue
                if sec.get("NoDisplay", "").lower() == "true" or sec.get("Hidden", "").lower() == "true":
                    continue
                name, exec_cmd = sec.get("Name", "").strip(), sec.get("Exec", "").strip()
                if not name or not exec_cmd:
                    continue
                parts = [p for p in shlex.split(exec_cmd) if not (p.startswith("%") and len(p) == 2)]
                if not parts:
                    continue
                cats = [c for c in sec.get("Categories", "").split(";") if c]
                icon_name = sec.get("Icon", "").strip()
                icon_path = None
                if icon_name:
                    if os.path.isabs(icon_name):
                        icon_path = icon_name if os.path.isfile(icon_name) else None
                    else:
                        icon_path = find_icon(icon_name)
                apps[f.stem] = {
                    "id": f.stem, "name": name, "exec": shlex.join(parts),
                    "icon": icon_path, "icon_name": icon_name or None,
                    "categories": cats, "category": cats[0] if cats else "App",
                    "comment": sec.get("Comment", "").strip(),
                    "terminal": sec.get("Terminal", "").lower() == "true",
                }  # fmt: skip
            except Exception:
                continue
    items = sorted(apps.values(), key=lambda a: a["name"].lower())
    return items, {a["icon"] for a in items if a["icon"]}


def installed_apps(force: bool = False) -> list[dict[str, Any]]:
    with _lock:
        if not force and time.monotonic() - _cache["at"] < CACHE_TTL and _cache["apps"]:
            return _cache["apps"]
        apps, icons = _scan()
        _cache.update(at=time.monotonic(), apps=apps, icon_paths=icons)
        return apps


@router.get("/apps")
async def list_apps() -> dict[str, Any]:
    apps = await asyncio.to_thread(installed_apps)
    return {"apps": apps, "total": len(apps)}


@media_router.get("/apps/icon", dependencies=[Depends(bearer_or_query)])
async def app_icon(request: Request, name: str) -> FileResponse:
    def resolve() -> str | None:
        if os.path.isabs(name):
            installed_apps()
            real = os.path.realpath(name)
            return real if (name in _cache["icon_paths"] or real in _cache["icon_paths"]) and real.lower().endswith(_ICON_EXT) else None
        return find_icon(name)

    path = await asyncio.to_thread(resolve)
    if not path or not os.path.isfile(path):
        raise HTTPException(404, "Icon not found")
    mime = {".svg": "image/svg+xml", ".png": "image/png", ".xpm": "image/x-xpixmap", ".ico": "image/x-icon"}[
        os.path.splitext(path)[1].lower()
    ]
    return FileResponse(
        path, media_type=mime,
        headers={"Cache-Control": "private, max-age=3600", "Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff"},
    )  # fmt: skip

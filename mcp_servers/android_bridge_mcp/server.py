"""android_bridge_mcp — Routes Android UI & Notification actions via Brain WebSocket or ADB fallback."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import httpx
from mcp.server.mcpserver import MCPServer
from PIL import Image, ImageDraw

mcp = MCPServer("android_bridge_mcp")

_WORKSPACE = Path(os.environ.get("OPENAGENT_WORKSPACE", "./workspace")).expanduser().resolve()
_WORKSPACE.mkdir(parents=True, exist_ok=True)

_BRAIN_URL = os.environ.get("OPENAGENT_BRAIN_URL", "http://127.0.0.1:8420").rstrip("/")
_TOKEN = os.environ.get("OPENAGENT_TOKEN", "change-me-local-dev-token")

# Cache of element_id -> center coordinates from last get_ui_tree() for ADB fallback
_CACHED_BOUNDS: dict[int, tuple[int, int]] = {}


def _headers() -> dict[str, str]:
    return {"Authorization": f"Bearer {_TOKEN}"}


async def _find_ws_android_device(preferred_id: str | None = None) -> str | None:
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.get(f"{_BRAIN_URL}/api/devices", headers=_headers())
            if resp.status_code != 200:
                return None
            devices = resp.json()
            if preferred_id:
                if any(d.get("device_id") == preferred_id for d in devices):
                    return preferred_id
            for d in devices:
                if d.get("device_type") == "android":
                    return str(d["device_id"])
    except Exception:
        return None
    return None


async def _send_ws_command(device_id: str, command: str, args: dict[str, Any]) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=22.0) as client:
        resp = await client.post(
            f"{_BRAIN_URL}/api/devices/{device_id}/command",
            headers=_headers(),
            json={"command": command, "args": args, "timeout": 20.0},
        )
        resp.raise_for_status()
        return resp.json()


def _adb_available() -> bool:
    if not shutil.which("adb"):
        return False
    try:
        proc = subprocess.run(["adb", "get-state"], capture_output=True, text=True, timeout=3)
        return proc.returncode == 0 and "device" in proc.stdout
    except Exception:
        return False


def _run_adb(args: list[str], timeout: int = 12) -> tuple[int, str, str]:
    proc = subprocess.run(["adb", *args], capture_output=True, text=True, timeout=timeout)
    return proc.returncode, proc.stdout, proc.stderr


def _parse_bounds(bounds_str: str) -> tuple[int, int, int, int] | None:
    m = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", bounds_str or "")
    if not m:
        return None
    return int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4))


def _annotate_som_png(path: Path) -> None:
    with Image.open(path).convert("RGBA") as img:
        w, h = img.size
        overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
        draw = ImageDraw.Draw(overlay)
        cols, rows = 6, 10
        cw, ch = max(1, w // cols), max(1, h // rows)
        idx = 0
        for r in range(rows):
            for c in range(cols):
                x0, y0 = c * cw, r * ch
                x1, y1 = min(w - 1, x0 + cw), min(h - 1, y0 + ch)
                draw.rectangle([x0, y0, x1, y1], outline=(34, 211, 238, 120), width=1)
                draw.rectangle([x0 + 2, y0 + 2, x0 + 30, y0 + 20], fill=(15, 23, 42, 200))
                draw.text((x0 + 6, y0 + 4), str(idx), fill=(248, 250, 252, 255))
                idx += 1
        Image.alpha_composite(img, overlay).convert("RGB").save(path, format="PNG")


async def _dispatch(
    command: str,
    args: dict[str, Any],
    device_id: str | None,
    adb_fallback,
) -> str:
    target = await _find_ws_android_device(device_id)
    if target:
        res = await _send_ws_command(target, command, args)
        return json.dumps({"transport": "websocket", "device_id": target, **res})
    if _adb_available():
        res = adb_fallback()
        return json.dumps({"transport": "adb_fallback", **res})
    return json.dumps(
        {
            "error": "No Android Companion WebSocket device connected and no ADB device attached.",
            "hint": "Start the Android OpenAgentOS app on LAN/WireGuard or connect via USB/Wi-Fi ADB.",
        }
    )


@mcp.tool()
async def get_ui_tree(device_id: str | None = None) -> str:
    """Extract live Android Accessibility UI tree as compact indexed interactive elements."""

    def _adb() -> dict[str, Any]:
        _CACHED_BOUNDS.clear()
        _run_adb(["shell", "uiautomator", "dump", "/sdcard/openagent_ui.xml"])
        rc, xml_text, err = _run_adb(["shell", "cat", "/sdcard/openagent_ui.xml"])
        if rc != 0 or not xml_text.strip():
            return {"error": f"ADB uiautomator failed: {err}", "elements": []}
        root = ET.fromstring(xml_text)
        elements: list[dict[str, Any]] = []
        for idx, node in enumerate(root.iter("node")):
            text = node.attrib.get("text", "")
            desc = node.attrib.get("content-desc", "")
            clickable = node.attrib.get("clickable") == "true"
            editable = "EditText" in node.attrib.get("class", "")
            if not (text or desc or clickable or editable):
                continue
            b = _parse_bounds(node.attrib.get("bounds", ""))
            if b:
                _CACHED_BOUNDS[idx] = ((b[0] + b[2]) // 2, (b[1] + b[3]) // 2)
            elements.append(
                {
                    "id": idx,
                    "class": node.attrib.get("class", "").split(".")[-1],
                    "text": text[:80],
                    "desc": desc[:80],
                    "clickable": clickable,
                    "editable": editable,
                    "bounds": b,
                }
            )
            if len(elements) >= 120:
                break
        return {"count": len(elements), "elements": elements}

    return await _dispatch("get_ui_tree", {}, device_id, _adb)


@mcp.tool()
async def take_screen_som(device_id: str | None = None, annotate_som: bool = True) -> str:
    """Capture Android screen (with optional Set-of-Mark grid) into workspace/."""

    def _adb() -> dict[str, Any]:
        out = (_WORKSPACE / "android_screen.png").resolve()
        proc = subprocess.run(["adb", "exec-out", "screencap", "-p"], capture_output=True, timeout=12)
        if proc.returncode != 0 or not proc.stdout:
            return {"error": "ADB screencap failed"}
        out.write_bytes(proc.stdout)
        if annotate_som:
            _annotate_som_png(out)
        return {"path": str(out), "annotated": annotate_som}

    return await _dispatch("take_screen_som", {"annotate_som": annotate_som}, device_id, _adb)


@mcp.tool()
async def tap_element(element_id: int, device_id: str | None = None) -> str:
    """Tap an Android UI element by its numeric ID from get_ui_tree()."""

    def _adb() -> dict[str, Any]:
        coords = _CACHED_BOUNDS.get(element_id)
        if not coords:
            return {"error": f"Element {element_id} not in cached ADB UI tree; call get_ui_tree first."}
        rc, _, err = _run_adb(["shell", "input", "tap", str(coords[0]), str(coords[1])])
        return {"status": "tapped" if rc == 0 else "error", "x": coords[0], "y": coords[1], "stderr": err}

    return await _dispatch("tap_element", {"element_id": element_id}, device_id, _adb)


@mcp.tool()
async def input_text(element_id: int, text: str, device_id: str | None = None) -> str:
    """Focus element_id and enter text on Android."""

    def _adb() -> dict[str, Any]:
        coords = _CACHED_BOUNDS.get(element_id)
        if coords:
            _run_adb(["shell", "input", "tap", str(coords[0]), str(coords[1])])
        escaped = text.replace(" ", "%s")
        rc, _, err = _run_adb(["shell", "input", "text", escaped])
        return {"status": "typed" if rc == 0 else "error", "element_id": element_id, "stderr": err}

    return await _dispatch("input_text", {"element_id": element_id, "text": text}, device_id, _adb)


@mcp.tool()
async def swipe(
    start_x: int,
    start_y: int,
    end_x: int,
    end_y: int,
    duration_ms: int = 300,
    device_id: str | None = None,
) -> str:
    """Perform a swipe gesture on Android."""

    def _adb() -> dict[str, Any]:
        rc, _, err = _run_adb(
            ["shell", "input", "swipe", str(start_x), str(start_y), str(end_x), str(end_y), str(duration_ms)]
        )
        return {"status": "swiped" if rc == 0 else "error", "stderr": err}

    return await _dispatch(
        "swipe",
        {"start_x": start_x, "start_y": start_y, "end_x": end_x, "end_y": end_y, "duration_ms": duration_ms},
        device_id,
        _adb,
    )


@mcp.tool()
async def press_key(key: str, device_id: str | None = None) -> str:
    """Press Android navigation key: 'home', 'back', or 'recents'."""
    key_map = {"home": "3", "back": "4", "recents": "187"}
    if key.lower() not in key_map:
        return json.dumps({"error": f"Unsupported key '{key}'. Use home, back, or recents."})

    def _adb() -> dict[str, Any]:
        rc, _, err = _run_adb(["shell", "input", "keyevent", key_map[key.lower()]])
        return {"status": "pressed" if rc == 0 else "error", "key": key, "stderr": err}

    return await _dispatch("press_key", {"key": key.lower()}, device_id, _adb)


@mcp.tool()
async def launch_app(package_or_name: str, device_id: str | None = None) -> str:
    """Launch an Android app by package name or app label."""

    def _adb() -> dict[str, Any]:
        rc, out, err = _run_adb(
            ["shell", "monkey", "-p", package_or_name, "-c", "android.intent.category.LAUNCHER", "1"]
        )
        return {"status": "launched" if rc == 0 else "error", "stdout": out, "stderr": err}

    return await _dispatch("launch_app", {"package_or_name": package_or_name}, device_id, _adb)


@mcp.tool()
async def get_notifications(device_id: str | None = None) -> str:
    """Fetch active Android notifications from NotificationListenerService (or ADB dumpsys)."""

    def _adb() -> dict[str, Any]:
        rc, out, err = _run_adb(["shell", "dumpsys", "notification", "--noredact"])
        if rc != 0:
            return {"error": err, "notifications": []}
        titles = re.findall(r"android\.title=String \((.*?)\)", out)
        texts = re.findall(r"android\.text=String \((.*?)\)", out)
        items = [{"title": t, "text": x} for t, x in zip(titles[:20], texts[:20])]
        return {"count": len(items), "notifications": items}

    return await _dispatch("get_notifications", {}, device_id, _adb)


@mcp.tool()
async def reply_notification(notification_key: str, reply_text: str, device_id: str | None = None) -> str:
    """Reply inline to an active Android notification (Tier-2 approval required)."""

    def _adb() -> dict[str, Any]:
        return {"error": "Inline notification reply requires the Android Companion App NotificationListenerService."}

    return await _dispatch(
        "reply_notification",
        {"notification_key": notification_key, "reply_text": reply_text},
        device_id,
        _adb,
    )


@mcp.tool()
async def get_device_status(device_id: str | None = None) -> str:
    """Return Android battery, network, and listener state."""

    def _adb() -> dict[str, Any]:
        _, batt_out, _ = _run_adb(["shell", "dumpsys", "battery"])
        level_m = re.search(r"level:\s*(\d+)", batt_out)
        return {
            "battery_percent": int(level_m.group(1)) if level_m else None,
            "adb_connected": True,
        }

    return await _dispatch("get_device_status", {}, device_id, _adb)


@mcp.tool()
async def send_intent(
    action: str,
    data_uri: str = "",
    package: str = "",
    device_id: str | None = None,
) -> str:
    """Broadcast or start an Android Intent (Tier-2 approval required)."""

    def _adb() -> dict[str, Any]:
        cmd = ["shell", "am", "start", "-a", action]
        if data_uri:
            cmd.extend(["-d", data_uri])
        if package:
            cmd.append(package)
        rc, out, err = _run_adb(cmd)
        return {"status": "sent" if rc == 0 else "error", "stdout": out, "stderr": err}

    return await _dispatch(
        "send_intent",
        {"action": action, "data_uri": data_uri, "package": package},
        device_id,
        _adb,
    )


if __name__ == "__main__":
    mcp.run(transport="stdio")

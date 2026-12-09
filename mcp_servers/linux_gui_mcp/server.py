"""linux_gui_mcp — AT-SPI2 accessibility tree, Wayland/X11 input, and Set-of-Mark screenshots."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

from mcp.server.mcpserver import MCPServer
from PIL import Image, ImageDraw

mcp = MCPServer("linux_gui_mcp")

_WORKSPACE = Path(os.environ.get("OPENAGENT_WORKSPACE", "./workspace")).expanduser().resolve()
_WORKSPACE.mkdir(parents=True, exist_ok=True)


def _is_wayland() -> bool:
    return os.environ.get("XDG_SESSION_TYPE", "").lower() == "wayland" or bool(
        os.environ.get("WAYLAND_DISPLAY")
    )


def _run(cmd: list[str], timeout: int = 10) -> tuple[int, str, str]:
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    return proc.returncode, proc.stdout, proc.stderr


def _annotate_som_grid(image_path: Path, output_path: Path, cols: int = 8, rows: int = 6) -> dict[str, Any]:
    """Overlay a Set-of-Mark (SoM) labeled coordinate grid onto a screenshot for VLM grounding."""
    with Image.open(image_path).convert("RGBA") as img:
        w, h = img.size
        overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
        draw = ImageDraw.Draw(overlay)

        cell_w = max(1, w // cols)
        cell_h = max(1, h // rows)
        marks: list[dict[str, Any]] = []
        idx = 0

        for r in range(rows):
            for c in range(cols):
                x0 = c * cell_w
                y0 = r * cell_h
                x1 = min(w - 1, x0 + cell_w)
                y1 = min(h - 1, y0 + cell_h)
                cx = (x0 + x1) // 2
                cy = (y0 + y1) // 2

                draw.rectangle([x0, y0, x1, y1], outline=(34, 211, 238, 120), width=1)
                tag_box = [x0 + 4, y0 + 4, x0 + 34, y0 + 22]
                draw.rectangle(tag_box, fill=(15, 23, 42, 200), outline=(99, 102, 241, 220))
                draw.text((x0 + 8, y0 + 6), str(idx), fill=(248, 250, 252, 255))

                marks.append({"id": idx, "center_x": cx, "center_y": cy, "bbox": [x0, y0, x1, y1]})
                idx += 1

        combined = Image.alpha_composite(img, overlay).convert("RGB")
        combined.save(output_path, format="PNG")
    return {"width": w, "height": h, "marks_count": len(marks), "marks": marks[:24]}


@mcp.tool()
def get_accessibility_tree(max_depth: int = 4, max_nodes: int = 120) -> str:
    """Inspect active desktop UI elements via AT-SPI2 (accessibility-first grounding)."""
    try:
        import gi

        gi.require_version("Atspi", "2.0")
        from gi.repository import Atspi
    except Exception as exc:
        return json.dumps(
            {
                "backend": "atspi2_unavailable",
                "error": str(exc),
                "hint": "Install python3-gi and gir1.2-atspi-2.0, or use take_screenshot(annotate_som=True).",
                "nodes": [],
            }
        )

    desktop = Atspi.get_desktop(0)
    nodes: list[dict[str, Any]] = []

    def _walk(acc: Any, depth: int) -> None:
        if len(nodes) >= max_nodes or depth > max_depth or acc is None:
            return
        try:
            role = acc.get_role_name()
            name = acc.get_name() or ""
            comp = acc.get_component_iface()
            bbox = None
            if comp is not None:
                ext = comp.get_extents(Atspi.CoordType.SCREEN)
                if ext.width > 0 and ext.height > 0:
                    bbox = {"x": ext.x, "y": ext.y, "w": ext.width, "h": ext.height}
            if name or bbox:
                nodes.append({"index": len(nodes), "role": role, "name": name[:80], "bbox": bbox})
            count = acc.get_child_count()
            for i in range(min(count, 40)):
                _walk(acc.get_child_at_index(i), depth + 1)
        except Exception:
            return

    _walk(desktop, 0)
    return json.dumps({"backend": "atspi2", "count": len(nodes), "nodes": nodes})


@mcp.tool()
def take_screenshot(
    annotate_som: bool = True,
    filename: str = "desktop_screen.png",
) -> str:
    """Capture desktop screenshot (Wayland grim / X11 mss) with optional Set-of-Mark grid."""
    safe_name = re.sub(r"[^a-zA-Z0-9._-]", "_", Path(filename).name) or "desktop_screen.png"
    raw_path = (_WORKSPACE / f"raw_{safe_name}").resolve()
    final_path = (_WORKSPACE / safe_name).resolve()

    captured_via = "none"
    if _is_wayland() and shutil.which("grim"):
        rc, _, err = _run(["grim", str(raw_path)])
        if rc == 0 and raw_path.exists():
            captured_via = "grim"

    if captured_via == "none":
        try:
            import mss

            with mss.mss() as sct:
                sct.shot(output=str(raw_path))
                if raw_path.exists():
                    captured_via = "mss"
        except Exception as exc:
            # Headless fallback: create an explicit diagnostic canvas if no display server is attached
            img = Image.new("RGB", (1280, 720), color=(15, 18, 28))
            draw = ImageDraw.Draw(img)
            draw.text((40, 40), f"OpenAgentOS Headless Screen Fallback ({exc})", fill=(226, 232, 240))
            img.save(raw_path, format="PNG")
            captured_via = "headless_fallback"

    if annotate_som:
        som_meta = _annotate_som_grid(raw_path, final_path)
        return json.dumps({"status": "ok", "backend": captured_via, "path": str(final_path), "som": som_meta})

    shutil.move(str(raw_path), str(final_path))
    return json.dumps({"status": "ok", "backend": captured_via, "path": str(final_path)})


@mcp.tool()
def click(x: int, y: int, button: str = "left") -> str:
    """Click at screen coordinates (x, y) adapting automatically to Wayland or X11."""
    btn_map = {"left": "1", "middle": "2", "right": "3"}
    btn_code = btn_map.get(button.lower(), "1")
    if _is_wayland() and shutil.which("ydotool"):
        rc, _, err = _run(["ydotool", "mousemove", "--absolute", "-x", str(x), "-y", str(y)])
        if rc == 0:
            _run(["ydotool", "click", "0xC0" if button == "left" else "0xC1"])
            return json.dumps({"status": "clicked", "backend": "ydotool", "x": x, "y": y})
    if shutil.which("xdotool"):
        rc, _, err = _run(["xdotool", "mousemove", str(x), str(y), "click", btn_code])
        return json.dumps({"status": "clicked" if rc == 0 else "error", "backend": "xdotool", "stderr": err})
    return json.dumps({"status": "error", "error": "Neither ydotool nor xdotool available for click."})


@mcp.tool()
def double_click(x: int, y: int) -> str:
    """Double-click at screen coordinates (x, y)."""
    if shutil.which("xdotool"):
        rc, _, err = _run(["xdotool", "mousemove", str(x), str(y), "click", "--repeat", "2", "1"])
        return json.dumps({"status": "double_clicked" if rc == 0 else "error", "backend": "xdotool", "stderr": err})
    return json.dumps({"status": "error", "error": "xdotool not available for double_click."})


@mcp.tool()
def type_text(text: str) -> str:
    """Type text into the currently focused window (Wayland wtype/ydotool or X11 xdotool)."""
    if _is_wayland() and shutil.which("wtype"):
        rc, _, err = _run(["wtype", text])
        return json.dumps({"status": "typed" if rc == 0 else "error", "backend": "wtype", "stderr": err})
    if _is_wayland() and shutil.which("ydotool"):
        rc, _, err = _run(["ydotool", "type", text])
        return json.dumps({"status": "typed" if rc == 0 else "error", "backend": "ydotool", "stderr": err})
    if shutil.which("xdotool"):
        rc, _, err = _run(["xdotool", "type", "--clearmodifiers", text])
        return json.dumps({"status": "typed" if rc == 0 else "error", "backend": "xdotool", "stderr": err})
    return json.dumps({"status": "error", "error": "No input typing tool (wtype/ydotool/xdotool) available."})


@mcp.tool()
def hotkey(keys: str) -> str:
    """Send a keyboard shortcut (e.g. 'ctrl+c', 'alt+Tab')."""
    if shutil.which("xdotool"):
        rc, _, err = _run(["xdotool", "key", keys])
        return json.dumps({"status": "sent" if rc == 0 else "error", "backend": "xdotool", "keys": keys, "stderr": err})
    return json.dumps({"status": "error", "error": "Hotkey automation requires xdotool."})


@mcp.tool()
def scroll(direction: str = "down", amount: int = 3) -> str:
    """Scroll up or down at the current cursor position."""
    btn = "5" if direction.lower() == "down" else "4"
    if shutil.which("xdotool"):
        rc, _, err = _run(["xdotool", "click", "--repeat", str(max(1, amount)), btn])
        return json.dumps({"status": "scrolled" if rc == 0 else "error", "direction": direction, "stderr": err})
    return json.dumps({"status": "error", "error": "Scroll automation requires xdotool."})


if __name__ == "__main__":
    mcp.run(transport="stdio")

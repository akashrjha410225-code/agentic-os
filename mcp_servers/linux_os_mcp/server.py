"""linux_os_mcp — Sandboxed shell, filesystem, clipboard, telemetry, windows & notifications."""

from __future__ import annotations

import asyncio
import csv
import json
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

import psutil
from mcp.server.mcpserver import MCPServer
from pypdf import PdfReader

mcp = MCPServer("linux_os_mcp")

_WORKSPACE = Path(os.environ.get("OPENAGENT_WORKSPACE", "./workspace")).expanduser().resolve()
_WORKSPACE.mkdir(parents=True, exist_ok=True)
_CURRENT_CWD: Path = _WORKSPACE


def _resolve_path(raw_path: str, base: Path | None = None) -> Path:
    p = Path(raw_path).expanduser()
    if not p.is_absolute():
        p = (base or _CURRENT_CWD) / p
    return p.resolve()


def _is_wayland() -> bool:
    return os.environ.get("XDG_SESSION_TYPE", "").lower() == "wayland" or bool(
        os.environ.get("WAYLAND_DISPLAY")
    )


def _run_cmd_sync(cmd: list[str], input_text: str | None = None, timeout: int = 10) -> tuple[int, str, str]:
    proc = subprocess.run(
        cmd,
        input=input_text,
        text=True,
        capture_output=True,
        timeout=timeout,
    )
    return proc.returncode, proc.stdout, proc.stderr


@mcp.tool()
async def run_shell(command: str, cwd: str | None = None, timeout_seconds: int = 30) -> str:
    """Execute a shell command with working directory tracking and stdout/stderr capture."""
    global _CURRENT_CWD
    target_cwd = _resolve_path(cwd) if cwd else _CURRENT_CWD
    if not target_cwd.exists() or not target_cwd.is_dir():
        target_cwd = _WORKSPACE

    proc = await asyncio.create_subprocess_shell(
        command,
        cwd=str(target_cwd),
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout_seconds)
    except TimeoutError:
        proc.kill()
        await proc.wait()
        return json.dumps(
            {
                "exit_code": -1,
                "cwd": str(target_cwd),
                "stdout": "",
                "stderr": f"Command timed out after {timeout_seconds}s",
            }
        )

    # Track simple `cd <dir>` calls
    stripped = command.strip()
    if stripped.startswith("cd ") and "&&" not in stripped and ";" not in stripped:
        dest = stripped[3:].strip().strip("'\"")
        candidate = _resolve_path(dest, target_cwd)
        if candidate.exists() and candidate.is_dir():
            _CURRENT_CWD = candidate

    return json.dumps(
        {
            "exit_code": proc.returncode,
            "cwd": str(_CURRENT_CWD),
            "stdout": stdout_b.decode("utf-8", errors="replace")[:16000],
            "stderr": stderr_b.decode("utf-8", errors="replace")[:8000],
        }
    )


@mcp.tool()
def read_file(path: str, max_bytes: int = 65536) -> str:
    """Read UTF-8 text from a file up to max_bytes."""
    target = _resolve_path(path)
    if not target.exists():
        return f"Error: File not found: {target}"
    if target.is_dir():
        return f"Error: Path is a directory: {target}"
    data = target.read_bytes()[:max_bytes]
    return data.decode("utf-8", errors="replace")


@mcp.tool()
def write_workspace_file(path: str, content: str, append: bool = False) -> str:
    """Create, overwrite, or append a file strictly inside the OpenAgentOS workspace."""
    p = Path(path).expanduser()
    target = (p if p.is_absolute() else (_WORKSPACE / p)).resolve()
    try:
        target.relative_to(_WORKSPACE)
    except ValueError:
        return f"Error: '{target}' is outside workspace '{_WORKSPACE}'. Use write_outside_workspace."

    target.parent.mkdir(parents=True, exist_ok=True)
    mode = "a" if append else "w"
    with target.open(mode, encoding="utf-8") as fh:
        fh.write(content)
    return json.dumps({"status": "ok", "path": str(target), "bytes_written": len(content.encode("utf-8"))})


@mcp.tool()
def write_outside_workspace(path: str, content: str) -> str:
    """Write a file to an arbitrary path on the filesystem (requires Tier-2 approval)."""
    target = _resolve_path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")
    return json.dumps({"status": "ok", "path": str(target), "bytes_written": len(content.encode("utf-8"))})


@mcp.tool()
def delete_file(path: str) -> str:
    """Delete a file from disk (requires Tier-2 approval)."""
    target = _resolve_path(path)
    if not target.exists():
        return f"Error: File not found: {target}"
    if target.is_dir():
        return f"Error: Refusing to delete directory without explicit shell rmdir: {target}"
    target.unlink()
    return json.dumps({"status": "deleted", "path": str(target)})


@mcp.tool()
def list_dir(path: str = ".") -> str:
    """List directory entries with type and byte size."""
    target = _resolve_path(path, _WORKSPACE)
    if not target.exists() or not target.is_dir():
        return f"Error: Not a directory: {target}"
    entries = []
    for item in sorted(target.iterdir(), key=lambda x: (not x.is_dir(), x.name.lower())):
        entries.append(
            {
                "name": item.name,
                "type": "dir" if item.is_dir() else "file",
                "size": item.stat().st_size if item.is_file() else 0,
            }
        )
    return json.dumps({"path": str(target), "entries": entries[:200]})


@mcp.tool()
def search_files(pattern: str, path: str = ".", max_results: int = 50) -> str:
    """Search files for a regex pattern using ripgrep if installed or Python fallback."""
    target = _resolve_path(path, _WORKSPACE)
    if shutil.which("rg"):
        rc, out, err = _run_cmd_sync(
            ["rg", "-n", "--max-count", "5", pattern, str(target)],
            timeout=15,
        )
        lines = out.splitlines()[:max_results]
        return json.dumps({"matches": lines, "count": len(lines), "stderr": err.strip()})

    regex = re.compile(pattern)
    matches: list[str] = []
    for root, _, files in os.walk(target):
        for fname in files:
            fpath = Path(root) / fname
            try:
                for idx, line in enumerate(fpath.read_text(encoding="utf-8", errors="ignore").splitlines(), start=1):
                    if regex.search(line):
                        matches.append(f"{fpath}:{idx}:{line}")
                        if len(matches) >= max_results:
                            return json.dumps({"matches": matches, "count": len(matches)})
            except OSError:
                continue
    return json.dumps({"matches": matches, "count": len(matches)})


@mcp.tool()
def extract_pdf_text(path: str, max_pages: int = 20) -> str:
    """Extract text from a local PDF file."""
    target = _resolve_path(path)
    if not target.exists():
        return f"Error: PDF not found: {target}"
    reader = PdfReader(str(target))
    pages = []
    for i, page in enumerate(reader.pages[:max_pages], start=1):
        pages.append(f"--- Page {i} ---\n{page.extract_text() or ''}")
    return "\n".join(pages)


@mcp.tool()
def transform_csv_to_markdown(path: str, max_rows: int = 50) -> str:
    """Convert a CSV file into a GitHub-flavored Markdown table."""
    target = _resolve_path(path)
    if not target.exists():
        return f"Error: CSV not found: {target}"
    with target.open("r", encoding="utf-8", newline="") as fh:
        rows = list(csv.reader(fh))
    if not rows:
        return "(empty CSV)"
    header = rows[0]
    body = rows[1 : max_rows + 1]
    lines = [
        "| " + " | ".join(header) + " |",
        "| " + " | ".join("---" for _ in header) + " |",
    ]
    for row in body:
        padded = row + [""] * max(0, len(header) - len(row))
        lines.append("| " + " | ".join(padded[: len(header)]) + " |")
    return "\n".join(lines)


@mcp.tool()
def get_clipboard() -> str:
    """Read current text from the Linux clipboard (Wayland/X11 auto-detected)."""
    if _is_wayland() and shutil.which("wl-paste"):
        rc, out, err = _run_cmd_sync(["wl-paste", "--no-newline"])
        return out if rc == 0 else f"Error: {err}"
    if shutil.which("xclip"):
        rc, out, err = _run_cmd_sync(["xclip", "-o", "-selection", "clipboard"])
        return out if rc == 0 else f"Error: {err}"
    if shutil.which("xsel"):
        rc, out, err = _run_cmd_sync(["xsel", "-ob"])
        return out if rc == 0 else f"Error: {err}"
    return "Error: No clipboard CLI found (install wl-clipboard or xclip)."


@mcp.tool()
def set_clipboard(text: str) -> str:
    """Write text to the Linux clipboard (Wayland/X11 auto-detected)."""
    if _is_wayland() and shutil.which("wl-copy"):
        rc, _, err = _run_cmd_sync(["wl-copy"], input_text=text)
        return "Clipboard updated (wl-copy)." if rc == 0 else f"Error: {err}"
    if shutil.which("xclip"):
        rc, _, err = _run_cmd_sync(["xclip", "-i", "-selection", "clipboard"], input_text=text)
        return "Clipboard updated (xclip)." if rc == 0 else f"Error: {err}"
    return "Error: No clipboard CLI found (install wl-clipboard or xclip)."


@mcp.tool()
def set_volume(percent: int) -> str:
    """Set system audio output volume (0-100) using pactl or wpctl."""
    clamped = max(0, min(100, percent))
    if shutil.which("pactl"):
        rc, _, err = _run_cmd_sync(["pactl", "set-sink-volume", "@DEFAULT_SINK@", f"{clamped}%"])
        return f"Volume set to {clamped}%." if rc == 0 else f"Error: {err}"
    if shutil.which("wpctl"):
        rc, _, err = _run_cmd_sync(["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", f"{clamped / 100:.2f}"])
        return f"Volume set to {clamped}%." if rc == 0 else f"Error: {err}"
    return "Error: Neither pactl nor wpctl is available."


_APP_ALIASES: dict[str, list[str]] = {
    "browser": ["brave-browser", "google-chrome", "chromium", "firefox", "xdg-open"],
    "web": ["brave-browser", "google-chrome", "chromium", "firefox"],
    "chrome": ["google-chrome", "chromium"],
    "brave": ["brave-browser"],
    "firefox": ["firefox"],
    "terminal": ["gnome-terminal", "konsole", "xfce4-terminal", "alacritty", "kitty", "x-terminal-emulator"],
    "files": ["nautilus", "dolphin", "thunar", "nemo", "xdg-open"],
    "file manager": ["nautilus", "dolphin", "thunar", "nemo"],
    "camera": ["cheese", "snapshot", "guvcview", "kamoso"],
    "calculator": ["gnome-calculator", "kcalc", "galculator"],
    "settings": ["gnome-control-center", "systemsettings"],
    "editor": ["code", "gedit", "gnome-text-editor", "kate", "nano"],
    "vscode": ["code"],
}


@mcp.tool()
def launch_app(app_command: str) -> str:
    """Launch a Linux desktop application detached in the background (supports aliases, quotes, and .desktop names)."""
    import shlex

    raw = app_command.strip()
    if not raw:
        return "Error: Empty app command."
    try:
        parts = shlex.split(raw)
    except ValueError:
        parts = raw.split()
    if not parts:
        return "Error: Empty app command."

    key = raw.lower()
    exe = shutil.which(parts[0])
    extra_args = parts[1:]

    if not exe and key in _APP_ALIASES:
        for candidate in _APP_ALIASES[key]:
            found = shutil.which(candidate)
            if found:
                exe = found
                if candidate == "xdg-open" and key == "browser":
                    extra_args = ["https://duckduckgo.com"]
                elif candidate == "xdg-open" and key in ("files", "file manager"):
                    extra_args = [str(Path.home())]
                break

    # Fallback: scan .desktop entries for matching application Name
    if not exe:
        import configparser

        for d in (
            Path("/usr/share/applications"),
            Path("/var/lib/snapd/desktop/applications"),
            Path.home() / ".local/share/applications",
        ):
            if not d.exists():
                continue
            for df in d.glob("*.desktop"):
                cp = configparser.ConfigParser(interpolation=None)
                try:
                    cp.read(df, encoding="utf-8")
                    sec = cp["Desktop Entry"]
                    if sec.get("Name", "").strip().lower() == key:
                        cmd_parts = [p for p in shlex.split(sec.get("Exec", "")) if not p.startswith("%")]
                        if cmd_parts and shutil.which(cmd_parts[0]):
                            exe = shutil.which(cmd_parts[0])
                            extra_args = cmd_parts[1:]
                            break
                except Exception:
                    continue
            if exe:
                break

    if not exe:
        return f"Error: Application '{app_command}' not found in PATH."
    subprocess.Popen(
        [exe, *extra_args],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    return json.dumps({"status": "launched", "command": app_command, "executable": exe})


@mcp.tool()
def list_windows() -> str:
    """List open desktop windows (wmctrl / xdotool / GNOME fallback)."""
    if shutil.which("wmctrl"):
        rc, out, _ = _run_cmd_sync(["wmctrl", "-l"])
        if rc == 0:
            return json.dumps({"backend": "wmctrl", "windows": out.splitlines()})
    if shutil.which("xdotool"):
        rc, out, _ = _run_cmd_sync(["xdotool", "search", "--onlyvisible", "--name", ".*"])
        if rc == 0:
            names = []
            for wid in out.splitlines()[:30]:
                _, wname, _ = _run_cmd_sync(["xdotool", "getwindowname", wid])
                names.append({"id": wid, "title": wname.strip()})
            return json.dumps({"backend": "xdotool", "windows": names})
    return json.dumps({"backend": "none", "windows": [], "note": "Wayland compositor restricts global window listing without GNOME shell extension."})


@mcp.tool()
def focus_window(title_query: str) -> str:
    """Focus an open window matching title_query."""
    if shutil.which("wmctrl"):
        rc, _, err = _run_cmd_sync(["wmctrl", "-a", title_query])
        return f"Focused '{title_query}'." if rc == 0 else f"Error: {err}"
    if shutil.which("xdotool"):
        rc, _, err = _run_cmd_sync(["xdotool", "search", "--name", title_query, "windowactivate"])
        return f"Focused '{title_query}'." if rc == 0 else f"Error: {err}"
    return "Error: Window focus requires wmctrl or xdotool."


@mcp.tool()
def get_system_telemetry() -> str:
    """Return live CPU, memory, disk, battery, and network telemetry."""
    vm = psutil.virtual_memory()
    disk = psutil.disk_usage(str(_WORKSPACE))
    batt = psutil.sensors_battery()
    net = psutil.net_io_counters()
    data: dict[str, Any] = {
        "cpu_percent": psutil.cpu_percent(interval=0.1),
        "cpu_cores_logical": psutil.cpu_count(logical=True),
        "ram_total_gb": round(vm.total / (1024**3), 2),
        "ram_used_gb": round(vm.used / (1024**3), 2),
        "ram_percent": vm.percent,
        "disk_free_gb": round(disk.free / (1024**3), 2),
        "disk_percent": disk.percent,
        "battery_percent": round(batt.percent, 1) if batt else None,
        "battery_plugged": bool(batt.power_plugged) if batt else None,
        "net_bytes_sent": net.bytes_sent if net else 0,
        "net_bytes_recv": net.bytes_recv if net else 0,
        "display_session": os.environ.get("XDG_SESSION_TYPE", "unknown"),
    }
    return json.dumps(data)


@mcp.tool()
def get_os_components() -> str:
    """Audit core Linux OS components (kernel, bootloader, init, libc, shell, filesystems, network, editors)."""
    import platform

    def _first_line(cmd: list[str]) -> str:
        try:
            rc, out, _ = _run_cmd_sync(cmd, timeout=3)
            return out.splitlines()[0].strip() if rc == 0 and out.strip() else "unavailable"
        except Exception:
            return "unavailable"

    fs_text = Path("/proc/filesystems").read_text(encoding="utf-8", errors="ignore") if Path("/proc/filesystems").exists() else ""
    report = {
        "kernel": platform.release(),
        "bootloader": "grub" if shutil.which("grub-install") or Path("/boot/grub").exists() else "missing",
        "init_system": _first_line(["systemctl", "--version"]),
        "libc": _first_line(["ldd", "--version"]),
        "initramfs": "update-initramfs" if shutil.which("update-initramfs") else "missing",
        "shell": _first_line(["bash", "--version"]),
        "coreutils": _first_line(["ls", "--version"]),
        "package_manager": _first_line(["apt", "--version"]),
        "system_libraries": {
            "ld_linux": Path("/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2").exists(),
            "libc_so": Path("/lib/x86_64-linux-gnu/libc.so.6").exists(),
        },
        "device_nodes": {
            "/dev/null": Path("/dev/null").exists(),
            "/dev/console": Path("/dev/console").exists(),
            "/dev/tty": Path("/dev/tty").exists(),
        },
        "filesystems": {
            "ext4": "ext4" in fs_text or bool(shutil.which("mkfs.ext4")),
            "btrfs": "btrfs" in fs_text or bool(shutil.which("mkfs.btrfs")),
            "xfs": "xfs" in fs_text or bool(shutil.which("mkfs.xfs")),
        },
        "network_tools": _first_line(["ip", "-V"]),
        "editors": {ed: bool(shutil.which(ed)) for ed in ("nano", "vim", "vi")},
    }
    return json.dumps(report)


@mcp.tool()
def send_notification(title: str, body: str) -> str:
    """Display a Linux desktop notification via notify-send."""
    if shutil.which("notify-send"):
        rc, _, err = _run_cmd_sync(["notify-send", "OpenAgentOS: " + title, body])
        return "Notification sent." if rc == 0 else f"Error: {err}"
    return f"Notification logged (notify-send not installed): {title} — {body}"


if __name__ == "__main__":
    mcp.run(transport="stdio")

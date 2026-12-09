"""Real PTY terminal over WebSocket (binary frames = raw bytes, text frame = JSON control)."""

from __future__ import annotations

import asyncio
import fcntl
import json
import logging
import os
import re
import signal
import struct
import subprocess
import termios
import threading
from pathlib import Path
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from brain.osd.common import audit, ws_authorized

logger = logging.getLogger("openagent.osd.pty")

router = APIRouter()
ws_router = APIRouter()

MAX_PTYS = 8
_active: set[int] = set()  # master fds in use (cap enforcement)

_SECRET_ENV = re.compile(r"(TOKEN|SECRET|API_?KEY|PASSWORD|PASSWD|CREDENTIAL)", re.IGNORECASE)


def list_shells() -> list[str]:
    shells: list[str] = []
    try:
        for line in Path("/etc/shells").read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and os.path.isfile(line) and not line.endswith(("nologin", "false")):
                shells.append(line)
    except OSError:
        pass
    return shells or ["/bin/sh"]


def pick_shell(requested: str | None) -> str:
    shells = list_shells()
    real_map = {os.path.realpath(s): s for s in shells}
    if requested:
        cand = os.path.realpath(requested)
        if requested in shells or cand in real_map:
            return requested if requested in shells else real_map[cand]
    env_shell = os.environ.get("SHELL", "")
    if env_shell in shells:
        return env_shell
    return "/bin/bash" if "/bin/bash" in shells else shells[0]


def clean_env(cols: int, rows: int) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if not k.startswith("OPENAGENT_") and not _SECRET_ENV.search(k)}
    env.update({"TERM": "xterm-256color", "COLORTERM": "truecolor", "COLUMNS": str(cols), "LINES": str(rows)})
    env.setdefault("HOME", str(Path.home()))
    return env


def set_winsize(fd: int, cols: int, rows: int) -> None:
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def _clamp(v: Any, default: int) -> int:
    try:
        return max(1, min(500, int(v)))
    except (TypeError, ValueError):
        return default


def _become_ctty() -> None:  # runs in the child after setsid(): stdin is the pty slave
    fcntl.ioctl(0, termios.TIOCSCTTY, 0)


def _signal_group(proc: subprocess.Popen[bytes], sig: int) -> None:
    try:
        os.killpg(proc.pid, sig)  # start_new_session => child is its own group leader
    except (ProcessLookupError, PermissionError):
        pass
    # Interactive shells with job control put background jobs (`cmd &`) in their own pgid
    # while preserving the PTY session ID (sid == proc.pid). Signal every member of that session.
    sid_str = str(proc.pid)
    try:
        for entry in os.scandir("/proc"):
            if not entry.name.isdigit():
                continue
            try:
                stat = Path(entry.path, "stat").read_text()
                fields = stat.rsplit(") ", 1)[1].split()
                if len(fields) > 3 and fields[3] == sid_str:
                    os.kill(int(entry.name), sig)
            except (OSError, ValueError, IndexError, ProcessLookupError, PermissionError):
                pass
    except OSError:
        pass


def _kill_group(proc: subprocess.Popen[bytes]) -> None:
    """Terminate the whole process group without blocking: HUP+TERM now, KILL + reap in a daemon thread."""
    _signal_group(proc, signal.SIGHUP)
    _signal_group(proc, signal.SIGTERM)

    def reap() -> None:
        try:
            proc.wait(timeout=1.0)
        except subprocess.TimeoutExpired:
            pass
        _signal_group(proc, signal.SIGKILL)  # stragglers in the group
        try:
            proc.wait(timeout=2.0)
        except subprocess.TimeoutExpired:
            pass

    threading.Thread(target=reap, daemon=True).start()


@router.get("/pty/shells")
async def pty_shells() -> dict[str, Any]:
    shells = await asyncio.to_thread(list_shells)
    return {"shells": shells, "default": pick_shell(None), "active": len(_active), "max": MAX_PTYS}


@ws_router.websocket("/pty")
async def pty_socket(websocket: WebSocket) -> None:
    if not ws_authorized(websocket):
        await websocket.close(code=1008, reason="Unauthorized")
        return
    kernel = websocket.app.state.kernel
    qp = websocket.query_params
    cols, rows = _clamp(qp.get("cols"), 80), _clamp(qp.get("rows"), 24)
    await websocket.accept()

    if len(_active) >= MAX_PTYS:
        await websocket.close(code=1013, reason=f"Too many terminals (max {MAX_PTYS})")
        return

    from brain.osd.fs import allowed_roots

    cwd = str(Path.home())
    if qp.get("cwd"):
        cand = os.path.realpath(os.path.expanduser(qp["cwd"]))
        if os.path.isdir(cand) and any(cand == r or cand.startswith(r.rstrip("/") + "/") for r in allowed_roots(kernel)):
            cwd = cand
    shell = pick_shell(qp.get("shell"))

    master, slave = os.openpty()
    try:
        set_winsize(slave, cols, rows)
        proc = subprocess.Popen(
            [shell],
            stdin=slave, stdout=slave, stderr=slave,
            cwd=cwd, env=clean_env(cols, rows),
            start_new_session=True, close_fds=True,
            preexec_fn=_become_ctty,  # noqa: PLW1509 - required to set the controlling tty
        )  # fmt: skip
    except Exception as exc:
        os.close(master)
        os.close(slave)
        await websocket.close(code=1011, reason=f"Could not start shell: {exc}"[:120])
        return
    os.close(slave)
    _active.add(master)
    os.set_blocking(master, False)
    await audit(kernel, "os.pty_open", "opened", shell, {"cwd": cwd, "pid": proc.pid}, tier=1)

    loop = asyncio.get_running_loop()
    out_q: asyncio.Queue[bytes | None] = asyncio.Queue()

    def _on_readable() -> None:
        try:
            data = os.read(master, 65536)
        except BlockingIOError:
            return
        except OSError:
            data = b""
        if data:
            out_q.put_nowait(data)
        else:
            try:
                loop.remove_reader(master)
            except Exception:
                pass
            out_q.put_nowait(None)

    loop.add_reader(master, _on_readable)

    async def pump_out() -> None:
        while True:
            chunk = await out_q.get()
            if chunk is None:
                return
            await websocket.send_bytes(chunk)

    async def write_in(data: bytes) -> None:
        view = memoryview(data)
        while view:
            try:
                n = os.write(master, view)
                view = view[n:]
            except BlockingIOError:
                await asyncio.sleep(0.01)

    async def pump_in() -> None:
        while True:
            msg = await websocket.receive()
            if msg["type"] == "websocket.disconnect":
                return
            if msg.get("bytes") is not None:
                await write_in(msg["bytes"])
            elif msg.get("text") is not None:
                text = msg["text"]
                try:
                    ctl = json.loads(text)
                except ValueError:
                    ctl = None
                if isinstance(ctl, dict) and ctl.get("type") == "resize":
                    try:
                        set_winsize(master, _clamp(ctl.get("cols"), cols), _clamp(ctl.get("rows"), rows))
                    except OSError:
                        pass
                elif isinstance(ctl, dict):
                    continue  # unknown control message
                else:
                    await write_in(text.encode())

    t_out = asyncio.create_task(pump_out())
    t_in = asyncio.create_task(pump_in())
    try:
        done, _ = await asyncio.wait({t_out, t_in}, return_when=asyncio.FIRST_COMPLETED)
        if t_out in done and not t_in.done():
            code = await asyncio.to_thread(proc.wait)
            try:
                await websocket.send_text(json.dumps({"type": "exit", "code": code}))
                await websocket.close(code=1000)
            except Exception:
                pass
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        for t in (t_in, t_out):
            if t.done() and not t.cancelled():
                t.exception()  # mark retrieved
            t.cancel()
        try:
            loop.remove_reader(master)
        except Exception:
            pass
        _kill_group(proc)
        try:
            os.close(master)
        except OSError:
            pass
        _active.discard(master)

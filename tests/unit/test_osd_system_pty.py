"""System stream/info, PTY websocket, graceful hardware services, gated power/package actions, UI commands, MCP bridge."""

from __future__ import annotations

import asyncio
import json
import os
import re
import time
from types import SimpleNamespace

import pytest
from starlette.websockets import WebSocketDisconnect

from brain.osd import packages, power, pty_term
from brain.safety.gate import SafetyDeniedError
from tests.unit.conftest import TOKEN


def test_system_info(osd):
    i = osd.client.get("/api/os/system/info").json()
    for k in ("hostname", "os", "kernel", "arch", "cpu_model", "cpu_cores", "cpu_threads", "ram_total",
              "boot_time", "uptime_s", "user", "shell", "display_server", "python"):  # fmt: skip
        assert k in i, k
    assert i["ram_total"] > 0 and i["uptime_s"] > 0 and i["cpu_threads"] >= i["cpu_cores"] >= 1


def test_system_stream_message_shape(osd):
    with osd.client.websocket_connect(f"/ws/os/stream?token={TOKEN}") as ws:
        m1 = ws.receive_json()
        t0 = time.monotonic()
        m2 = ws.receive_json()
        assert 0.5 < time.monotonic() - t0 < 3  # ~1 message / second
    for m in (m1, m2):
        assert set(m) >= {"t", "cpu", "mem", "disk", "net", "temps", "battery", "top"}
        assert set(m["cpu"]) == {"percent", "per_core", "freq_mhz", "load"} and len(m["cpu"]["load"]) == 3
        assert isinstance(m["cpu"]["per_core"], list) and m["cpu"]["per_core"]
        assert set(m["mem"]) == {"total", "used", "available", "percent", "swap_total", "swap_used"}
        assert set(m["disk"]) == {"partitions", "io"} and set(m["disk"]["io"]) == {"read_bps", "write_bps"}
        for part in m["disk"]["partitions"]:
            assert set(part) == {"mount", "device", "fstype", "total", "used", "percent"}
        assert set(m["net"]) == {"rx_bps", "tx_bps", "ifaces"}
        for iface in m["net"]["ifaces"]:
            assert set(iface) == {"name", "up", "ip", "rx_bps", "tx_bps"}
        assert isinstance(m["temps"], list)
        assert m["battery"] is None or set(m["battery"]) == {"percent", "plugged", "secs_left"}
        assert 0 < len(m["top"]) <= 8
        assert set(m["top"][0]) == {"pid", "name", "cpu", "mem", "user"}
    assert m2["t"] >= m1["t"]


def test_websockets_require_token(osd):
    from fastapi.testclient import TestClient

    anon = TestClient(osd.app)
    for path in ("/ws/os/stream", "/ws/os/stream?token=wrong", "/ws/os/pty", "/ws/os/pty?token=nope"):
        with pytest.raises(WebSocketDisconnect), anon.websocket_connect(path):
            pass


def _read_until(ws, needle: bytes, timeout: float = 8.0) -> bytes:
    buf = b""
    deadline = time.monotonic() + timeout
    while needle not in buf and time.monotonic() < deadline:
        msg = ws.receive()
        if msg.get("bytes"):
            buf += msg["bytes"]
        elif msg.get("type") == "websocket.close":
            break
    return buf


def test_pty_echo_roundtrip_resize_and_cleanup(osd):
    with osd.client.websocket_connect(f"/ws/os/pty?token={TOKEN}&cols=100&rows=30&cwd={osd.home}") as ws:
        ws.send_bytes(b"echo marker$((6*7))end\n")
        out = _read_until(ws, b"marker42end")
        assert b"marker42end" in out  # computed by the shell, so this is real execution, not just echo of input
        ws.send_bytes(b"stty size; pwd; echo fin$((1+1))\n")
        out = _read_until(ws, b"fin2")
        assert b"30 100" in out
        assert str(osd.home).encode() in out
        ws.send_text(json.dumps({"type": "resize", "cols": 120, "rows": 40}))
        time.sleep(0.2)
        ws.send_bytes(b"stty size\n")
        assert b"40 120" in _read_until(ws, b"40 120")
        ws.send_bytes(b"sleep 300 &\necho bg$((1+1))pid=$!\n")
        buf = b""
        while not re.search(rb"bg2pid=\d+\r", buf):
            buf += ws.receive()["bytes"]
        bg = int(re.search(rb"bg2pid=(\d+)\r", buf).group(1))
        assert len(pty_term._active) == 1
    # closing the socket kills the whole process group (shell + background job)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline and _alive(bg):
        time.sleep(0.1)
    assert not _alive(bg)
    assert _wait(lambda: not pty_term._active)


def _alive(pid: int) -> bool:
    try:
        with open(f"/proc/{pid}/stat") as fh:
            return fh.read().split(") ")[-1][0] != "Z"
    except OSError:
        return False


def test_pty_env_hides_secrets_and_exit_message(osd, monkeypatch):
    monkeypatch.setenv("OPENAGENT_TOKEN", "super-secret-token")
    monkeypatch.setenv("SOME_API_KEY", "key-123")
    with osd.client.websocket_connect(f"/ws/os/pty?token={TOKEN}") as ws:
        ws.send_bytes(b"echo T=[$OPENAGENT_TOKEN] K=[$SOME_API_KEY] TERM=$TERM\n")
        out = _read_until(ws, b"TERM=xterm")
        assert b"T=[] K=[]" in out and b"super-secret" not in out
        ws.send_bytes(b"exit 3\n")
        got_exit = None
        for _ in range(50):
            msg = ws.receive()
            if msg.get("text"):
                got_exit = json.loads(msg["text"])
                break
            if msg.get("type") == "websocket.close":
                break
        assert got_exit == {"type": "exit", "code": 3}


def test_pty_cap_and_shells(osd, monkeypatch):
    monkeypatch.setattr(pty_term, "MAX_PTYS", 0)
    with osd.client.websocket_connect(f"/ws/os/pty?token={TOKEN}") as ws:
        msg = ws.receive()
        assert msg["type"] == "websocket.close" and msg["code"] == 1013
    shells = osd.client.get("/api/os/pty/shells").json()
    assert shells["shells"] and shells["default"] in shells["shells"] and "max" in shells
    assert pty_term.pick_shell("/bin/definitely-not-a-shell") in shells["shells"]


def test_hardware_services_degrade_gracefully(osd):
    c = osd.client
    for path in ("/network", "/bluetooth", "/audio", "/display", "/power", "/services?scope=user", "/apps", "/pty/shells"):
        r = c.get(f"/api/os{path}")
        assert r.status_code == 200, (path, r.text)
        assert isinstance(r.json(), dict)
    assert "available" in c.get("/api/os/network").json()
    assert "available" in c.get("/api/os/bluetooth").json()
    assert "available" in c.get("/api/os/audio").json()
    assert "available" in c.get("/api/os/display").json()
    pw = c.get("/api/os/power").json()
    assert {"battery", "profile", "profiles", "uptime_s"} <= set(pw)


def test_missing_binaries_report_unavailable(osd, monkeypatch):
    from brain.osd import audio, bluetooth, display, network

    for mod in (network, bluetooth, audio, display, power):
        monkeypatch.setattr(mod, "have", lambda _b: False)
    c = osd.client
    assert c.get("/api/os/network").json()["available"] is False
    assert c.get("/api/os/bluetooth").json() == {"available": False, "powered": False, "devices": []}
    assert c.get("/api/os/audio").json() == {"available": False}
    assert c.post("/api/os/audio/volume", json={"target": "output", "percent": 10}).status_code == 503
    assert c.post("/api/os/network/wifi/toggle", json={"enabled": True}).status_code == 503
    assert c.post("/api/os/power/profile", json={"profile": "balanced"}).status_code == 503


def test_validation_and_ssrf_guards(osd):
    c = osd.client
    assert c.post("/api/os/network/ping", json={"host": "127.0.0.1"}).status_code == 403
    assert c.post("/api/os/network/ping", json={"host": "192.168.1.1"}).status_code == 403
    assert c.post("/api/os/network/ping", json={"host": "10.0.0.5"}).status_code == 403
    assert c.post("/api/os/network/ping", json={"host": "169.254.169.254"}).status_code == 403
    assert c.post("/api/os/network/ping", json={"host": "localhost"}).status_code == 403
    assert c.post("/api/os/network/ping", json={"host": "-c 100 8.8.8.8"}).status_code == 400
    assert c.post("/api/os/network/ping", json={"host": "a;rm -rf /"}).status_code == 400
    assert c.post("/api/os/network/wifi/connect", json={"ssid": "--help"}).status_code == 400
    assert c.post("/api/os/bluetooth/connect", json={"address": "not-a-mac"}).status_code == 400
    assert c.post("/api/os/audio/volume", json={"target": "output", "percent": 500}).status_code == 422
    assert c.post("/api/os/display/brightness", json={"percent": 101}).status_code == 422
    assert c.post("/api/os/services/ssh.service/start?scope=system").status_code == 403
    assert c.post("/api/os/services/ssh.service/explode").status_code == 400
    assert c.post("/api/os/services/-bad/start").status_code == 400
    assert c.post("/api/os/services/..%2Fevil/start").status_code in (400, 404)
    assert c.get("/api/os/packages/search", params={"q": "--help"}).status_code == 400
    assert c.get("/api/os/packages/search", params={"q": "a;b"}).status_code == 400
    assert c.get("/api/os/apps/icon", params={"name": "../../etc/passwd"}).status_code == 404
    assert c.get("/api/os/apps/icon", params={"name": "/etc/passwd"}).status_code == 404


def test_services_user_scope_listing(osd):
    r = osd.client.get("/api/os/services", params={"scope": "user"}).json()
    assert "units" in r
    for u in r["units"][:3]:
        assert set(u) == {"name", "description", "load", "active", "sub", "enabled"}


def test_package_listing_read_only(osd):
    inst = osd.client.get("/api/os/packages/installed", params={"q": "bash", "limit": 10}).json()
    assert "packages" in inst and "total" in inst
    for p in inst["packages"]:
        assert set(p) >= {"name", "version", "description", "source"}
    s = osd.client.get("/api/os/packages/search", params={"q": "htop", "source": "apt"}).json()
    assert set(s) == {"results", "sources"}


class _Gate:
    def __init__(self, deny: bool = False) -> None:
        self.calls: list[tuple[str, dict]] = []
        self.deny = deny

    async def authorize(self, tool_name, args=None, device_id="brain", **_kw):
        self.calls.append((tool_name, args or {}))
        await asyncio.sleep(0.05)
        if self.deny:
            raise SafetyDeniedError("User denied")
        return SimpleNamespace(tier=2)


def _wait(cond, timeout=3.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if cond():
            return True
        time.sleep(0.05)
    return False


def test_power_actions_are_gated(osd, monkeypatch):
    c = osd.client
    executed: list[str] = []

    async def fake_exec(action):
        executed.append(action)
        return 0, ""

    monkeypatch.setattr(power, "execute_action", fake_exec)
    # lock is shell-level: no confirmation, no approval, emits ui_command
    assert c.post("/api/os/power/action", json={"action": "lock"}).json()["status"] == "done"
    assert osd.kinds("ui_command")[-1] == {"kind": "ui_command", "action": "lock"}

    assert c.post("/api/os/power/action", json={"action": "reboot"}).status_code == 400  # needs confirm
    r = c.post("/api/os/power/action", json={"action": "reboot", "confirm": True})
    assert r.status_code == 403 and "OPENAGENT_POWER_ACTIONS" in r.json()["detail"]  # disabled by default
    assert executed == []

    monkeypatch.setenv("OPENAGENT_POWER_ACTIONS", "1")
    gate = _Gate(deny=True)
    osd.kernel.safety_gate = gate
    r = c.post("/api/os/power/action", json={"action": "poweroff", "confirm": True})
    assert r.status_code == 202 and r.json()["status"] == "pending_approval"
    assert _wait(lambda: any(n["title"].startswith("Power action") for n in c.get("/api/os/notifications").json()["notifications"]))
    assert gate.calls == [("os.power_action", {"action": "poweroff"})] and executed == []  # denied -> never executed

    gate2 = _Gate()
    osd.kernel.safety_gate = gate2
    assert c.post("/api/os/power/action", json={"action": "suspend", "confirm": True}).status_code == 202
    assert _wait(lambda: executed == ["suspend"])
    assert gate2.calls[0][0] == "os.power_action"
    audit = c.get("/api/os/agent/audit", params={"q": "os.power_action"}).json()["audit"]
    assert {a["decision"] for a in audit} >= {"refused", "requested", "denied", "executed"}


def test_power_policy_is_tier2():
    import tempfile
    from pathlib import Path

    from brain.core.config import load_settings
    from brain.core.event_bus import EventBus
    from brain.core.protocol import SafetyTier
    from brain.core.storage import SQLiteStore
    from brain.safety.gate import SafetyGate

    s = load_settings()
    with tempfile.TemporaryDirectory() as d:
        store = SQLiteStore(Path(d) / "x.db")
        gate = SafetyGate(s, store, EventBus())
        for tool in ("os.power_action", "os.package_install", "os.package_remove", "os_shell_mcp.signal_process"):
            assert gate.classify(tool, {"name": "x", "action": "y"}).tier == SafetyTier.TIER_2_APPROVAL_REQUIRED, tool
        for tool in ("os_shell_mcp.notify", "os_shell_mcp.open_app", "os_shell_mcp.create_note"):
            assert gate.classify(tool, {}).tier == SafetyTier.TIER_1_REVERSIBLE, tool
        assert gate.classify("os_shell_mcp.list_processes", {}).tier == SafetyTier.TIER_0_READONLY
        store.close()


def test_package_install_requires_approval(osd, monkeypatch):
    c = osd.client
    ran: list[tuple] = []

    async def fake_run(*cmd, **kw):
        ran.append(cmd)
        return 0, "ok", ""

    async def fake_build(action, name, source):
        return [source, action, name]

    monkeypatch.setattr(packages, "run_cmd", fake_run)
    monkeypatch.setattr(packages, "_build_cmd", fake_build)

    assert c.post("/api/os/packages/install", json={"name": "htop; rm -rf /", "source": "apt"}).status_code == 400
    assert c.post("/api/os/packages/install", json={"name": "-oops", "source": "apt"}).status_code == 400
    assert c.post("/api/os/packages/install", json={"name": "htop", "source": "pip"}).status_code == 422

    osd.kernel.safety_gate = _Gate(deny=True)
    r = c.post("/api/os/packages/install", json={"name": "htop", "source": "apt"})
    assert r.status_code == 202 and r.json()["status"] == "pending_approval"
    jid = r.json()["job_id"]
    assert _wait(lambda: c.get(f"/api/os/packages/jobs/{jid}").json()["status"] == "denied")
    assert ran == []  # nothing executed without approval

    gate = _Gate()
    osd.kernel.safety_gate = gate
    r = c.post("/api/os/packages/remove", json={"name": "org.gnome.Calculator", "source": "flatpak"})
    jid = r.json()["job_id"]
    assert _wait(lambda: c.get(f"/api/os/packages/jobs/{jid}").json()["status"] == "done")
    assert gate.calls == [("os.package_remove", {"name": "org.gnome.Calculator", "source": "flatpak"})]
    assert ran and ran[0][-3:] == ("flatpak", "remove", "org.gnome.Calculator")
    assert any(n["app"] == "packages" for n in c.get("/api/os/notifications").json()["notifications"])
    assert c.get("/api/os/packages/jobs").json()["jobs"][0]["id"] == jid
    assert c.get("/api/os/packages/jobs/ghost").status_code == 404


def test_ui_command_and_agent_overview(osd):
    c = osd.client
    r = c.post("/api/os/ui/command", json={"action": "open_app", "app": "files", "args": {"path": "/tmp"}})
    assert r.json() == {"ok": True, "action": "open_app"}
    assert osd.kinds("ui_command")[-1] == {"kind": "ui_command", "action": "open_app", "app": "files", "args": {"path": "/tmp"}}
    c.post("/api/os/ui/command", json={"action": "toast", "text": "hi", "level": "success"})
    assert osd.kinds("ui_command")[-1]["text"] == "hi"
    assert c.post("/api/os/ui/command", json={"action": "format_disk"}).status_code == 422

    ov = c.get("/api/os/agent/overview").json()
    assert set(ov) == {"tasks", "approvals_pending", "audit_recent", "mcp_servers", "skills", "models", "memory_count"}
    assert ov["models"] == ["test-model"] and isinstance(ov["mcp_servers"], list)
    assert any(s["name"] == "os_shell_mcp" for s in ov["mcp_servers"])
    audit = c.get("/api/os/agent/audit", params={"limit": 5}).json()
    assert audit["count"] <= 5


def test_auth_required_on_rest(osd):
    from fastapi.testclient import TestClient

    anon = TestClient(osd.app)
    for path in ("/api/os/system/info", "/api/os/fs/places", "/api/os/notes", "/api/os/prefs", "/api/os/search?q=a"):
        assert anon.get(path).status_code == 401, path
    assert anon.get("/api/os/prefs", headers={"Authorization": "Bearer nope"}).status_code == 401


def test_mcp_bridge_tools(monkeypatch):
    import mcp_servers.os_shell_mcp.server as srv

    calls: list[tuple] = []

    async def fake_call(method, path, *, params=None, body=None):
        calls.append((method, path, params, body))
        return json.dumps({"ok": True})

    monkeypatch.setattr(srv, "_call", fake_call)
    run = asyncio.run
    assert json.loads(run(srv.signal_process(123, "SIGKILL"))) == {"ok": True}
    assert calls[-1] == ("POST", "/processes/123/signal", None, {"signal": "KILL"})
    assert "error" in json.loads(run(srv.signal_process(123, "SEGV")))
    run(srv.open_app("files", {"path": "/tmp"}))
    assert calls[-1][1] == "/ui/command" and calls[-1][3]["action"] == "open_app"
    run(srv.notify("t", "b", "bogus"))
    assert calls[-1][3]["level"] == "agent"
    run(srv.create_task("x", "2026-01-01T10:00:00", 99))
    assert calls[-1][3]["priority"] == 3
    run(srv.set_brightness(0))
    assert calls[-1][3]["percent"] == 5
    run(srv.lock_screen())
    assert calls[-1][3] == {"action": "lock"}
    run(srv.create_event("e", "2026-01-01T10:00:00", recurrence="yearly"))
    assert calls[-1][3]["recurrence"] is None


def test_mcp_bridge_handles_unreachable_brain(monkeypatch):
    import mcp_servers.os_shell_mcp.server as srv

    monkeypatch.setattr(srv, "_BRAIN_URL", "http://127.0.0.1:1")
    out = json.loads(asyncio.run(srv.get_network_status()))
    assert "error" in out and "unreachable" in out["error"]
    assert os.environ.get("OPENAGENT_TOKEN", "") not in json.dumps(out) or not os.environ.get("OPENAGENT_TOKEN")

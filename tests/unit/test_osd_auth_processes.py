"""PIN auth (pbkdf2 + rate limit) and process control refusals."""

from __future__ import annotations

import os
import subprocess
import sys
import time

import psutil
import pytest

from brain.osd import auth as osd_auth


def test_pin_set_verify_clear(osd):
    c = osd.client
    assert c.get("/api/os/auth/status").json() == {"pin_set": False, "locked_by_default": False}
    assert c.post("/api/os/auth/verify", json={"pin": "1234"}).json() == {"ok": True}  # nothing to verify yet
    assert c.post("/api/os/auth/set-pin", json={"pin": "12"}).status_code == 422
    assert c.post("/api/os/auth/set-pin", json={"pin": "12ab34"}).status_code == 422
    assert c.post("/api/os/auth/set-pin", json={"pin": "1" * 13}).status_code == 422
    assert c.post("/api/os/auth/set-pin", json={"pin": "2468"}).json() == {"ok": True, "pin_set": True}
    assert c.get("/api/os/auth/status").json() == {"pin_set": True, "locked_by_default": True}
    assert c.post("/api/os/auth/verify", json={"pin": "2468"}).json() == {"ok": True}
    assert c.post("/api/os/auth/verify", json={"pin": "0000"}).json() == {"ok": False}

    # the PIN is stored as pbkdf2 hash + salt, never in clear text
    rows = {r["key"]: r["value"] for r in osd.kernel.store._conn.execute("SELECT key, value FROM os_auth")}
    assert "2468" not in "".join(rows.values()) and len(rows["pin_hash"]) == 64 and len(rows["pin_salt"]) == 32
    assert osd_auth.ITERATIONS == 200_000

    # changing requires the current pin
    assert c.post("/api/os/auth/set-pin", json={"pin": "9999"}).status_code == 403
    assert c.post("/api/os/auth/set-pin", json={"pin": "9999", "current_pin": "1111"}).status_code == 403
    assert c.post("/api/os/auth/set-pin", json={"pin": "9999", "current_pin": "2468"}).status_code == 200
    assert c.post("/api/os/auth/verify", json={"pin": "9999"}).json()["ok"] is True
    assert c.post("/api/os/auth/verify", json={"pin": "2468"}).json()["ok"] is False

    assert c.post("/api/os/auth/clear-pin", json={"pin": "0000"}).status_code == 403
    assert c.post("/api/os/auth/clear-pin", json={"pin": "9999"}).json()["pin_set"] is False
    assert c.get("/api/os/auth/status").json()["pin_set"] is False


def test_pin_rate_limit(osd, monkeypatch):
    c = osd.client
    c.post("/api/os/auth/set-pin", json={"pin": "4321"})
    clock = [1000.0]
    monkeypatch.setattr(osd_auth, "_clock", lambda: clock[0])
    for _ in range(5):
        assert c.post("/api/os/auth/verify", json={"pin": "0000"}).json() == {"ok": False}
    r = c.post("/api/os/auth/verify", json={"pin": "0000"})
    assert r.status_code == 429 and int(r.headers["retry-after"]) >= 1
    assert c.post("/api/os/auth/verify", json={"pin": "4321"}).status_code == 429  # even the right pin is locked out
    assert c.post("/api/os/auth/clear-pin", json={"pin": "4321"}).status_code == 429
    clock[0] += 61  # window expires
    assert c.post("/api/os/auth/verify", json={"pin": "4321"}).json() == {"ok": True}
    assert c.post("/api/os/auth/verify", json={"pin": "0000"}).json() == {"ok": False}


def test_process_list_shape(osd):
    r = osd.client.get("/api/os/processes", params={"sort": "mem", "limit": 5}).json()
    assert r["total"] >= len(r["processes"]) and 0 < len(r["processes"]) <= 5
    p = r["processes"][0]
    assert set(p) >= {"pid", "ppid", "name", "user", "status", "cpu", "mem_percent", "rss", "threads", "cmdline", "started", "nice"}
    mems = [x["mem_percent"] for x in r["processes"]]
    assert mems == sorted(mems, reverse=True)
    me = osd.client.get("/api/os/processes", params={"q": str(os.getpid()), "limit": 50}).json()
    assert any(x["pid"] == os.getpid() for x in me["processes"])
    by_pid = osd.client.get("/api/os/processes", params={"sort": "pid", "limit": 3}).json()["processes"]
    assert [x["pid"] for x in by_pid] == sorted(x["pid"] for x in by_pid)
    assert osd.client.get("/api/os/processes", params={"sort": "bogus"}).status_code == 422


def test_signal_refusals_are_audited(osd):
    c = osd.client
    r = c.post("/api/os/processes/1/signal", json={"signal": "TERM"})
    assert r.status_code == 403 and "pid 1" in r.json()["detail"]
    r = c.post(f"/api/os/processes/{os.getpid()}/signal", json={"signal": "KILL"})
    assert r.status_code == 403 and "own process" in r.json()["detail"]
    assert c.post("/api/os/processes/0/signal", json={"signal": "TERM"}).status_code == 403
    assert c.post("/api/os/processes/-5/signal", json={"signal": "TERM"}).status_code == 403
    assert c.post("/api/os/processes/4194000/signal", json={"signal": "TERM"}).status_code == 404
    assert c.post("/api/os/processes/12345/signal", json={"signal": "SEGV"}).status_code == 422
    assert c.post("/api/os/processes/12345/signal", json={}).status_code in (200, 403, 404)  # default TERM is valid input

    foreign = next((p.pid for p in psutil.process_iter() if p.pid > 1 and _uid(p) not in (None, os.getuid())), None)
    if foreign is not None:
        r = c.post(f"/api/os/processes/{foreign}/signal", json={"signal": "TERM"})
        assert r.status_code == 403 and "another user" in r.json()["detail"]
        assert c.post(f"/api/os/processes/{foreign}/renice", json={"nice": 5}).status_code == 403
    audit = c.get("/api/os/agent/audit", params={"q": "os.signal_process"}).json()["audit"]
    assert sum(1 for a in audit if a["decision"] == "refused") >= 4
    assert osd.kinds("process_event") == []  # nothing was signalled


def _uid(p: psutil.Process) -> int | None:
    try:
        return p.uids().real
    except psutil.Error:
        return None


@pytest.mark.skipif(os.name != "posix", reason="posix only")
def test_signal_own_child_process(osd):
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    try:
        pid = child.pid
        assert osd.client.post(f"/api/os/processes/{pid}/renice", json={"nice": 7}).status_code == 200
        assert psutil.Process(pid).nice() == 7
        assert osd.client.post(f"/api/os/processes/{pid}/renice", json={"nice": 99}).status_code == 422

        assert osd.client.post(f"/api/os/processes/{pid}/signal", json={"signal": "STOP"}).status_code == 200
        time.sleep(0.2)
        assert psutil.Process(pid).status() == psutil.STATUS_STOPPED
        assert osd.kinds("process_event")[-1] == {"kind": "process_event", "pid": pid, "name": psutil.Process(pid).name(), "event": "signalled", "signal": "STOP"}
        assert osd.client.post(f"/api/os/processes/{pid}/signal", json={"signal": "CONT"}).status_code == 200

        r = osd.client.post(f"/api/os/processes/{pid}/signal", json={"signal": "TERM"})
        assert r.status_code == 200 and r.json()["ok"] is True
        assert child.wait(timeout=5) == -15
        ev = osd.kinds("process_event")[-1]
        assert ev["event"] == "killed" and ev["signal"] == "TERM" and ev["pid"] == pid
        audit = osd.client.get("/api/os/agent/audit", params={"q": "os.signal_process"}).json()["audit"]
        assert any(a["decision"] == "executed" and a["args"]["pid"] == pid for a in audit)
        assert osd.client.post(f"/api/os/processes/{pid}/signal", json={"signal": "TERM"}).status_code == 404
    finally:
        if child.poll() is None:
            child.kill()
            child.wait()

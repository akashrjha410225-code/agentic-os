"""Pulse: briefing, snooze, cooldown dedupe, per-category disable, action buttons, tz-aware payloads."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta

from brain.osd.proactive import Pulse


def _iso(dt: datetime) -> str:
    return dt.replace(microsecond=0).isoformat()


def _snap(**over):
    base = {"hog": ("burner", 95.0, 4242), "mem": 40.0, "disk": 40.0, "disk_free_gb": 100.0, "battery": None, "cpu": 50.0}
    base.update(over)
    return base


def _pulse(osd, snap):
    p = Pulse(osd.kernel)
    p._sample = lambda: snap  # patched sampler
    return p


def _titles(osd):
    return [n["title"] for n in osd.client.get("/api/os/notifications").json()["notifications"]]


def test_briefing_shape_with_seeded_data_and_tz_aware_inputs(osd):
    c = osd.client
    now = datetime.now().astimezone()
    c.post("/api/os/tasks", json={"title": "Overdue thing", "due_at": _iso(now - timedelta(hours=3))})
    c.post("/api/os/tasks", json={"title": "Later today", "due_at": _iso(now.replace(hour=23, minute=58))})
    c.post("/api/os/tasks", json={"title": "Naive overdue", "due_at": _iso((now - timedelta(days=1)).replace(tzinfo=None))})
    soon = now + timedelta(minutes=1)
    if soon.date() == now.date():
        c.post("/api/os/calendar/events", json={"title": "Standup", "start": soon.isoformat(), "end": (soon + timedelta(minutes=15)).isoformat()})
    c.post("/api/os/notifications", json={"title": "unread one"})
    b = c.get("/api/os/pulse/briefing").json()
    assert set(b) == {"summary", "health", "events", "overdue", "due_today", "unread", "metrics"}
    assert sorted(b["overdue"]) == ["Naive overdue", "Overdue thing"]
    assert b["unread"] == 1 and set(b["metrics"]) == {"cpu", "mem", "disk", "battery"}
    assert "2 overdue tasks" in b["summary"] and b["summary"].startswith("System is")
    if now.hour < 23 or now.minute < 58:
        assert b["due_today"] == ["Later today"]


def test_cpu_hog_needs_streak_then_cooldown_dedupes(osd):
    p = _pulse(osd, _snap())

    async def run():
        for _ in range(2):
            await p.tick()
        assert p.fired_total == 0  # needs 3 consecutive hot samples
        await p.tick()
        assert p.fired_total == 1
        for _ in range(5):
            await p.tick()
        assert p.fired_total == 1  # cooldown: no duplicates

    asyncio.run(run())
    notes = osd.client.get("/api/os/notifications").json()["notifications"]
    assert len(notes) == 1 and notes[0]["app"] == "Pulse" and "burner" in notes[0]["title"]
    kinds = [a["action"] for a in notes[0]["actions"]]
    assert "ask_agent" in kinds and "open_app" in kinds
    ask = next(a for a in notes[0]["actions"] if a["action"] == "ask_agent")
    assert "4242" in ask["args"]["text"] and "without asking" in ask["args"]["text"]
    assert any(a["args"].get("app") == "monitor" for a in notes[0]["actions"] if a["action"] == "open_app")


def test_streak_resets_when_load_drops(osd):
    snap = _snap()
    p = _pulse(osd, snap)

    async def run():
        await p.tick()
        await p.tick()
        snap["hog"] = ("burner", 5.0, 4242)
        await p.tick()
        snap["hog"] = ("burner", 95.0, 4242)
        await p.tick()
        await p.tick()

    asyncio.run(run())
    assert p.fired_total == 0


def test_disabled_category_via_prefs_and_global_switch(osd):
    c = osd.client
    p = _pulse(osd, _snap(hog=None, disk=95.0, disk_free_gb=3.0))
    c.put("/api/os/prefs", json={"prefs": {"pulse": {"disk": False}}})
    asyncio.run(p.tick())
    assert p.fired_total == 0 and _titles(osd) == []
    c.put("/api/os/prefs", json={"prefs": {"pulse": {"disk": True}}})
    asyncio.run(p.tick())
    assert p.fired_total == 1 and _titles(osd)[0].startswith("Disk is 95%")
    c2 = _pulse(osd, _snap(hog=None, battery=(10.0, False)))
    c.put("/api/os/prefs", json={"prefs": {"pulse": {"enabled": False}}})
    asyncio.run(c2.tick())
    assert c2.fired_total == 0
    assert c.get("/api/os/pulse/status").json()["config"]["enabled"] is False


def test_battery_card_action_and_snooze(osd):
    p = _pulse(osd, _snap(hog=None, battery=(12.0, False)))
    osd.kernel._pulse = p
    r = osd.client.post("/api/os/pulse/snooze", json={"minutes": 30}).json()
    assert r["ok"] is True
    assert osd.client.get("/api/os/pulse/status").json()["snoozed"] is True
    asyncio.run(p.tick())
    assert p.fired_total == 0  # snoozed
    p._snoozed_until = 0
    asyncio.run(p.tick())
    notes = osd.client.get("/api/os/notifications").json()["notifications"]
    assert notes[0]["level"] == "error" and any(a["args"].get("profile") == "power-saver" for a in notes[0]["actions"])
    assert osd.client.post("/api/os/pulse/snooze", json={"minutes": "abc"}).status_code == 200


def test_upcoming_event_without_reminder(osd):
    c = osd.client
    start = datetime.now().astimezone() + timedelta(minutes=10)
    c.post("/api/os/calendar/events", json={"title": "Call", "start": start.isoformat()})
    c.post("/api/os/calendar/events", json={"title": "Has reminder", "start": start.isoformat(), "remind_minutes": 5})
    p = _pulse(osd, _snap(hog=None))
    asyncio.run(p.tick())
    assert _titles(osd) == ["Coming up: Call"]
    asyncio.run(p.tick())
    assert _titles(osd) == ["Coming up: Call"]


def test_pulse_test_endpoint_and_lifecycle(osd):
    r = osd.client.post("/api/os/pulse/test")
    assert r.json() == {"ok": True}
    n = osd.client.get("/api/os/notifications").json()["notifications"][0]
    assert {"open_app", "ask_agent"} <= {a["action"] for a in n["actions"]}
    assert osd.client.get("/api/os/pulse/status").json()["running"] is False

    async def life():
        from brain.osd import start, stop

        await start(osd.kernel)
        assert osd.kernel._pulse._task is not None
        await stop(osd.kernel)
        assert osd.kernel._pulse._task is None

    asyncio.run(life())

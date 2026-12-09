"""Notes / tasks / calendar CRUD, reminder loop, prefs merge, search aggregation, notifications."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta

from brain.osd.notifications import push_notification
from brain.osd.pim import reminder_tick


def _iso(dt: datetime) -> str:
    return dt.replace(microsecond=0).isoformat()


def test_notes_crud_and_search(osd):
    c = osd.client
    n = c.post("/api/os/notes", json={"title": "Groceries", "body": "# list\n- milk\n- eggs", "tags": ["home"], "pinned": True}).json()
    assert n["id"] and n["tags"] == ["home"] and n["pinned"] is True and n["created_at"] and n["updated_at"]
    c.post("/api/os/notes", json={"title": "Work", "body": "quarterly planning 100%"})
    assert len(c.get("/api/os/notes").json()["notes"]) == 2
    assert c.get("/api/os/notes").json()["notes"][0]["id"] == n["id"]  # pinned first
    assert [x["title"] for x in c.get("/api/os/notes", params={"q": "milk"}).json()["notes"]] == ["Groceries"]
    assert [x["title"] for x in c.get("/api/os/notes", params={"q": "100%"}).json()["notes"]] == ["Work"]  # LIKE-escape
    assert c.get("/api/os/notes", params={"q": "%"}).json()["notes"][0]["title"] == "Work"
    upd = c.put(f"/api/os/notes/{n['id']}", json={"body": "changed", "pinned": False}).json()
    assert upd["body"] == "changed" and upd["title"] == "Groceries" and upd["pinned"] is False
    assert c.get(f"/api/os/notes/{n['id']}").json()["body"] == "changed"
    assert c.delete(f"/api/os/notes/{n['id']}").status_code == 200
    assert c.get(f"/api/os/notes/{n['id']}").status_code == 404
    assert c.put("/api/os/notes/nope", json={"title": "x"}).status_code == 404
    assert c.delete("/api/os/notes/nope").status_code == 404


def test_tasks_crud(osd):
    c = osd.client
    due = _iso(datetime.now() + timedelta(days=1))
    t = c.post("/api/os/tasks", json={"title": "Pay rent", "priority": 3, "due_at": due, "list": "home"}).json()
    assert t["done"] is False and t["priority"] == 3 and t["completed_at"] is None and t["list"] == "home"
    assert c.post("/api/os/tasks", json={"title": "x", "priority": 9}).status_code == 422
    assert c.post("/api/os/tasks", json={"title": "x", "due_at": "not-a-date"}).status_code == 422
    c.post("/api/os/tasks", json={"title": "Other"})
    done = c.put(f"/api/os/tasks/{t['id']}", json={"done": True}).json()
    assert done["done"] is True and done["completed_at"]
    assert [x["title"] for x in c.get("/api/os/tasks", params={"done": 0}).json()["tasks"]] == ["Other"]
    assert [x["title"] for x in c.get("/api/os/tasks", params={"done": 1}).json()["tasks"]] == ["Pay rent"]
    assert [x["title"] for x in c.get("/api/os/tasks", params={"list": "home"}).json()["tasks"]] == ["Pay rent"]
    undone = c.put(f"/api/os/tasks/{t['id']}", json={"done": False, "due_at": None}).json()
    assert undone["completed_at"] is None and undone["due_at"] is None
    assert c.delete(f"/api/os/tasks/{t['id']}").status_code == 200
    assert c.put(f"/api/os/tasks/{t['id']}", json={"title": "x"}).status_code == 404


def test_calendar_crud_range_and_recurrence(osd):
    c = osd.client
    ev = c.post("/api/os/calendar/events", json={
        "title": "Standup", "start": "2026-03-02T09:00:00", "end": "2026-03-02T09:15:00",
        "remind_minutes": 10, "location": "Zoom",
    }).json()
    assert ev["recurrence"] is None and ev["all_day"] is False and ev["remind_minutes"] == 10
    c.post("/api/os/calendar/events", json={"title": "Weekly sync", "start": "2026-03-03T14:00:00", "recurrence": "weekly"})
    c.post("/api/os/calendar/events", json={"title": "Offsite", "start": "2026-04-10", "end": "2026-04-11", "all_day": True})
    assert c.post("/api/os/calendar/events", json={"title": "bad", "start": "nope"}).status_code == 422
    assert c.post("/api/os/calendar/events", json={"title": "bad", "start": "2026-03-02T10:00", "end": "2026-03-02T09:00"}).status_code == 422

    got = c.get("/api/os/calendar/events", params={"start": "2026-03-01T00:00:00", "end": "2026-03-31T23:59:59"}).json()["events"]
    assert sorted(e["title"] for e in got) == ["Standup", "Weekly sync"]
    assert [e["title"] for e in c.get("/api/os/calendar/events", params={"start": "2026-04-01", "end": "2026-04-30"}).json()["events"]] == [
        "Weekly sync", "Offsite"]  # fmt: skip
    exp = c.get("/api/os/calendar/events", params={"start": "2026-03-01T00:00:00", "end": "2026-03-31T23:59:59", "expand": 1}).json()["events"]
    weekly = [e for e in exp if e["title"] == "Weekly sync"]
    assert [e["start"][:10] for e in weekly] == ["2026-03-03", "2026-03-10", "2026-03-17", "2026-03-24", "2026-03-31"]
    assert weekly[0]["series_id"] == weekly[1]["series_id"]

    upd = c.put(f"/api/os/calendar/events/{ev['id']}", json={"title": "Daily standup", "recurrence": "daily", "remind_minutes": None}).json()
    assert upd["title"] == "Daily standup" and upd["recurrence"] == "daily" and upd["remind_minutes"] is None
    assert c.delete(f"/api/os/calendar/events/{ev['id']}").status_code == 200
    assert c.put(f"/api/os/calendar/events/{ev['id']}", json={"title": "x"}).status_code == 404


def test_reminder_loop_fires_tasks_and_events_once(osd):
    c = osd.client
    now = datetime.now()
    past_due = c.post("/api/os/tasks", json={"title": "Call mom", "due_at": _iso(now - timedelta(minutes=1))}).json()
    c.post("/api/os/tasks", json={"title": "Later", "due_at": _iso(now + timedelta(hours=3))})
    c.post("/api/os/tasks", json={"title": "Ancient", "due_at": _iso(now - timedelta(days=30))})
    c.post("/api/os/tasks", json={"title": "Done already", "done": True, "due_at": _iso(now - timedelta(minutes=2))})
    soon = c.post("/api/os/calendar/events", json={
        "title": "Dentist", "start": _iso(now + timedelta(minutes=8)), "remind_minutes": 10, "location": "Main St"}).json()
    c.post("/api/os/calendar/events", json={"title": "Far away", "start": _iso(now + timedelta(hours=5)), "remind_minutes": 10})
    c.post("/api/os/calendar/events", json={"title": "No reminder", "start": _iso(now + timedelta(minutes=1))})
    c.post("/api/os/calendar/events", json={"title": "Missed", "start": _iso(now - timedelta(hours=2)), "remind_minutes": 5})
    # daily recurring event that began long ago, next occurrence in ~5 minutes
    nxt = now + timedelta(minutes=5)
    c.post("/api/os/calendar/events", json={
        "title": "Daily pill", "start": _iso(nxt - timedelta(days=20)), "end": _iso(nxt - timedelta(days=20) + timedelta(minutes=5)),
        "remind_minutes": 15, "recurrence": "daily"})

    fired = asyncio.run(reminder_tick(osd.kernel))
    assert fired == 3
    reminders = osd.kinds("reminder")
    assert {(r["kind_of"], r["title"]) for r in reminders} == {("task", "Call mom"), ("event", "Dentist"), ("event", "Daily pill")}
    assert next(r for r in reminders if r["title"] == "Call mom")["id"] == past_due["id"]
    assert next(r for r in reminders if r["title"] == "Dentist")["id"] == soon["id"]
    notes = c.get("/api/os/notifications").json()["notifications"]
    assert {n["title"] for n in notes} == {"Task due: Call mom", "Upcoming: Dentist", "Upcoming: Daily pill"}
    assert any("Main St" in n["body"] for n in notes)
    assert len(osd.kinds("notification")) == 3

    assert asyncio.run(reminder_tick(osd.kernel)) == 0  # no duplicates on the next tick
    # a task whose due date is moved gets a fresh reminder
    c.put(f"/api/os/tasks/{past_due['id']}", json={"due_at": _iso(now - timedelta(seconds=5))})
    assert asyncio.run(reminder_tick(osd.kernel)) == 1


def test_reminder_loop_object_runs_in_background(osd):
    from brain.osd.pim import ReminderLoop

    osd.client.post("/api/os/tasks", json={"title": "bg", "due_at": _iso(datetime.now() - timedelta(seconds=1))})

    async def run() -> None:
        loop = ReminderLoop(osd.kernel, interval=0.05)
        loop.start()
        await asyncio.sleep(0.4)
        await loop.stop()

    asyncio.run(run())
    assert [r["title"] for r in osd.kinds("reminder")] == ["bg"]


def test_prefs_shallow_merge(osd):
    c = osd.client
    assert c.get("/api/os/prefs").json() == {"prefs": {}}
    r = c.put("/api/os/prefs", json={"prefs": {"accent": "#ff0000", "dock_pinned": ["files", "terminal"], "window_state": {"a": {"x": 1}}}}).json()
    assert r["prefs"]["accent"] == "#ff0000"
    r = c.put("/api/os/prefs", json={"prefs": {"accent": "#00ff00", "user_name": "Ada", "window_state": {"b": 2}}}).json()["prefs"]
    assert r["accent"] == "#00ff00" and r["user_name"] == "Ada"
    assert r["dock_pinned"] == ["files", "terminal"]  # untouched key preserved
    assert r["window_state"] == {"b": 2}  # shallow: nested value replaced, not deep-merged
    assert c.get("/api/os/prefs").json()["prefs"] == r
    assert "accent" not in c.put("/api/os/prefs", json={"prefs": {"accent": None}}).json()["prefs"]
    assert c.put("/api/os/prefs", json={"prefs": {"x" * 80: 1}}).status_code == 422
    assert c.put("/api/os/prefs", json={"prefs": {"big": "y" * (300 * 1024)}}).status_code == 413


def test_notifications_lifecycle_and_events(osd):
    c = osd.client
    n = c.post("/api/os/notifications", json={
        "title": "Backup done", "body": "ok", "app": "backup", "level": "success",
        "actions": [{"label": "Open", "action": "open_app", "args": {"app": "files"}}]}).json()
    assert n["read"] is False and n["dismissed"] is False and n["level"] == "success" and n["actions"][0]["label"] == "Open"
    assert osd.kinds("notification")[-1]["notification"]["id"] == n["id"]
    assert c.post("/api/os/notifications", json={"title": "x", "level": "bogus"}).status_code == 422
    n2 = c.post("/api/os/notifications", json={"title": "second"}).json()
    assert [x["title"] for x in c.get("/api/os/notifications").json()["notifications"]] == ["second", "Backup done"]

    assert c.post(f"/api/os/notifications/{n['id']}/read").status_code == 200
    assert osd.kinds("notification_update")[-1] == {"kind": "notification_update", "id": n["id"], "read": True}
    unread = c.get("/api/os/notifications", params={"unread": 1}).json()
    assert [x["id"] for x in unread["notifications"]] == [n2["id"]] and unread["unread"] == 1

    assert c.post(f"/api/os/notifications/{n2['id']}/dismiss").status_code == 200
    assert osd.kinds("notification_update")[-1]["dismissed"] is True
    assert [x["id"] for x in c.get("/api/os/notifications").json()["notifications"]] == [n["id"]]
    assert c.post("/api/os/notifications/ghost/read").status_code == 404
    assert c.post("/api/os/notifications/ghost/dismiss").status_code == 404

    c.post("/api/os/notifications", json={"title": "third"})
    assert c.post("/api/os/notifications/read-all").status_code == 200
    assert c.get("/api/os/notifications", params={"unread": 1}).json()["notifications"] == []
    assert c.delete("/api/os/notifications").status_code == 200
    assert osd.kinds("notification_update")[-1] == {"kind": "notification_update", "cleared": True}
    assert c.get("/api/os/notifications").json()["notifications"] == []


def test_push_notification_helper(osd):
    n = asyncio.run(push_notification(osd.kernel, "From python", "body", app="agent", level="agent", actions=[{"label": "L", "action": "a"}]))
    assert n["app"] == "agent" and n["level"] == "agent"
    assert osd.kinds("notification")[-1]["notification"]["title"] == "From python"
    assert osd.client.get("/api/os/notifications").json()["notifications"][0]["title"] == "From python"


def test_search_aggregation(osd):
    c = osd.client
    (osd.home / "Documents").mkdir()
    (osd.home / "Documents" / "zebra-plan.txt").write_text("x")
    c.post("/api/os/notes", json={"title": "Zebra notes", "body": "stripes"})
    c.post("/api/os/tasks", json={"title": "Feed the zebra"})
    r = c.get("/api/os/search", params={"q": "zebra"}).json()
    assert set(r) == {"apps", "files", "notes", "tasks", "processes", "memory", "commands"}
    assert [f["name"] for f in r["files"]] == ["zebra-plan.txt"]
    assert r["notes"][0]["title"] == "Zebra notes" and "id" in r["notes"][0]
    assert r["tasks"][0]["title"] == "Feed the zebra"
    assert r["memory"][0]["text"] == "remembered zebra"
    assert r["processes"] == [] and isinstance(r["apps"], list)
    lock = c.get("/api/os/search", params={"q": "lock"}).json()
    assert lock["commands"][0]["action"] == "lock"
    py = c.get("/api/os/search", params={"q": "python", "limit": 2}).json()
    assert len(py["processes"]) <= 2
    empty = c.get("/api/os/search", params={"q": ""}).json()
    assert all(v == [] for v in empty.values())


def test_note_null_colour_create_and_clear(osd):
    """The Notes UI sends colour=null for 'no colour'; that must create and clear, not 422."""
    c = osd.client
    r = c.post("/api/os/notes", json={"title": "T", "body": "b", "tags": [], "pinned": False, "color": None})
    assert r.status_code == 200 and r.json()["color"] == ""
    nid = r.json()["id"]
    assert c.put(f"/api/os/notes/{nid}", json={"color": "blue"}).json()["color"] == "blue"
    assert c.put(f"/api/os/notes/{nid}", json={"color": None}).json()["color"] == ""


def test_recurrence_keeps_local_wall_clock_across_dst(monkeypatch):
    import os
    import time
    from datetime import UTC

    from brain.osd.pim import shift

    monkeypatch.setenv("TZ", "America/New_York")
    time.tzset()
    try:
        start = datetime(2026, 3, 7, 14, 0, tzinfo=UTC)  # 09:00 EST
        nxt = shift(start, "daily", 2)  # Mar 9 is after the spring-forward change -> 09:00 EDT = 13:00 UTC
        assert nxt.astimezone().hour == 9 and nxt.astimezone(UTC).hour == 13
        assert shift(start, "weekly", 1).astimezone().hour == 9
        assert shift(start, "monthly", 1).astimezone().hour == 9
    finally:
        monkeypatch.delenv("TZ", raising=False)
        time.tzset()
        os.environ.pop("TZ", None)

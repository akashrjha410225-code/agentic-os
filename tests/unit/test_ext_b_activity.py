"""Activity: opt-in privacy, aggregation with a fake clock, gap handling, sessions/streaks, retention, export/delete."""

from __future__ import annotations

from datetime import datetime

import pytest

from brain.osd import ext_b_activity as act


@pytest.fixture
def t(monkeypatch):
    state = {"now": datetime(2026, 3, 2, 9, 0, 0).timestamp()}
    monkeypatch.setattr(act, "clock", lambda: state["now"])
    act._ensured.clear()
    act._current.clear()
    return state


def focus(c, app, title=None):
    r = c.post("/api/os/activity/focus", json={"app": app, "title": title})
    assert r.status_code == 200, r.text
    return r.json()


def test_off_by_default_discards_everything(osd, t):
    c = osd.client
    assert c.get("/api/os/activity/settings").json() == {"enabled": False, "retention_days": 30}
    assert focus(c, "notes") == {"tracked": False}
    t["now"] += 60
    focus(c, "files")
    s = c.get("/api/os/activity/summary").json()
    assert s["today"]["total"] == 0 and s["range"]["apps"] == []
    assert osd.kernel.store._conn.execute("SELECT COUNT(*) FROM os_activity_daily").fetchone()[0] == 0


def test_aggregation_switches_and_streak(osd, t):
    c = osd.client
    assert c.put("/api/os/activity/settings", json={"enabled": True}).json()["enabled"] is True
    assert c.get("/api/os/prefs").json()["prefs"]["activity_tracking"] is True  # shared with the prefs API
    assert focus(c, "editor", title="secret.txt") == {"tracked": True}
    t["now"] += 100
    focus(c, "editor")  # heartbeat: continuation, not a switch
    t["now"] += 80
    focus(c, "browser")
    t["now"] += 50
    focus(c, "editor")
    t["now"] += 30
    focus(c, None)  # nothing focused
    s = c.get("/api/os/activity/summary").json()
    apps = {a["app"]: a["seconds"] for a in s["today"]["apps"]}
    assert apps == {"editor": 210, "browser": 50} and s["today"]["total"] == 260
    assert s["today"]["switches"] == 3 and s["today"]["current_app"] is None
    assert s["today"]["longest_streak"] == {"app": "editor", "seconds": 180}
    assert s["today"]["hourly"][9] == 260 and sum(s["today"]["hourly"]) == 260
    assert s["days"][-1]["day"] == "2026-03-02" and s["days"][-1]["apps"]["editor"] == 210 and len(s["days"]) == 7
    # titles are never stored
    assert "secret" not in str(c.get("/api/os/activity/export").json())


def test_long_gap_is_not_counted(osd, t):
    c = osd.client
    c.put("/api/os/activity/settings", json={"enabled": True})
    focus(c, "notes")
    t["now"] += 3600  # laptop slept
    focus(c, "notes")
    s = c.get("/api/os/activity/summary").json()
    assert s["today"]["total"] == int(act.MAX_GAP_S)
    t["now"] += 40
    focus(c, "notes")
    assert c.get("/api/os/activity/summary").json()["today"]["total"] == int(act.MAX_GAP_S) + 40


def test_validation(osd, t):
    c = osd.client
    assert c.post("/api/os/activity/focus", json={"app": "bad app!"}).status_code == 422
    assert c.put("/api/os/activity/settings", json={"retention_days": 0}).status_code == 422
    assert c.put("/api/os/activity/settings", json={"retention_days": 400}).status_code == 422


def test_retention_purges_old_days(osd, t):
    c = osd.client
    c.put("/api/os/activity/settings", json={"enabled": True})
    focus(c, "old")
    t["now"] += 60
    focus(c, "old")
    focus(c, None)
    t["now"] += 10 * 86400
    focus(c, "new")
    t["now"] += 60
    focus(c, "new")
    assert c.put("/api/os/activity/settings", json={"retention_days": 5}).json()["retention_days"] == 5
    exp = c.get("/api/os/activity/export").json()
    assert {r["app"] for r in exp["daily"]} == {"new"} and all(r["day"] == "2026-03-12" for r in exp["hourly"])
    s = c.get("/api/os/activity/summary", params={"days": 30}).json()
    assert [a["app"] for a in s["range"]["apps"]] == ["new"]


def test_disable_closes_session_and_delete_all(osd, t):
    c = osd.client
    c.put("/api/os/activity/settings", json={"enabled": True})
    focus(c, "terminal")
    t["now"] += 90
    focus(c, "terminal")
    c.put("/api/os/activity/settings", json={"enabled": False})
    assert focus(c, "terminal") == {"tracked": False}
    exp = c.get("/api/os/activity/export").json()
    assert exp["sessions"][0]["app"] == "terminal" and exp["sessions"][0]["seconds"] == 90
    assert c.delete("/api/os/activity").json()["ok"] is True
    exp = c.get("/api/os/activity/export").json()
    assert exp["daily"] == [] and exp["hourly"] == [] and exp["sessions"] == []

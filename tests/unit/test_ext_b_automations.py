"""Automation engine: trigger evaluation with a fake clock, loop guards, dry-run, validation."""

from __future__ import annotations

from datetime import datetime
from types import SimpleNamespace

from brain.osd.ext_b_automations import Engine, describe, get_engine, normalize_rule


class FakeClock:
    def __init__(self, t: float) -> None:
        self.t = t

    def __call__(self) -> float:
        return self.t


def _ts(y=2026, mo=3, d=2, h=8, mi=0) -> float:  # 2026-03-02 is a Monday
    return datetime(y, mo, d, h, mi).timestamp()


def _make(osd, sample=None, now=None):
    clock = FakeClock(now or _ts())
    box = {"s": sample or {}}

    async def sampler(need):
        return box["s"]

    eng = Engine(osd.kernel, clock=clock, sampler=sampler)
    osd.kernel._ext_b_automations = eng
    return eng, clock, box


def _create(osd, trigger, actions=None, **kw):
    body = {"name": "t", "enabled": True, "trigger": trigger, "actions": actions or [{"type": "notify", "title": "hit"}], **kw}
    r = osd.client.post("/api/os/automations", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def test_validation_and_summary(osd):
    c = osd.client
    assert c.post("/api/os/automations", json={"name": "x", "trigger": {"type": "bogus"}, "actions": [{"type": "notify", "title": "a"}]}).status_code == 422
    assert c.post("/api/os/automations", json={"name": "x", "trigger": {"type": "manual"}, "actions": []}).status_code == 422
    assert c.post("/api/os/automations", json={"name": "x", "trigger": {"type": "system", "metric": "cpu", "value": 500}, "actions": [{"type": "notify", "title": "a"}]}).status_code == 422
    a = _create(osd, {"type": "system", "metric": "cpu", "op": ">", "value": 90, "minutes": 5}, [{"type": "agent", "text": "look"}])
    assert "CPU usage is above 90% for 5 min" in a["summary"] and a["enabled"] is True and a["run_count"] == 0
    v = c.post("/api/os/automations/validate", json={"trigger": {"type": "schedule", "mode": "daily", "at": "9:5", "weekdays_only": True}, "actions": [{"type": "open_app", "app": "notes"}]}).json()
    assert v["rule"]["trigger"]["at"] == "09:05" and v["summary"].startswith("Every weekday at 09:05, ")
    assert len(c.get("/api/os/automations/templates").json()["templates"]) >= 4
    for t in c.get("/api/os/automations/templates").json()["templates"]:  # every template must be valid
        normalize_rule({"name": t["name"], "trigger": t["trigger"], "actions": t["actions"]})
    assert describe({"type": "manual"}, [{"type": "note", "title": "n"}]).startswith("When you press Run")
    s = describe({"type": "schedule", "mode": "interval", "every": 15, "unit": "minutes"}, [{"type": "agent", "text": "Brief me."}])
    assert s == 'Every 15 minutes, ask the agent: "Brief me."'


def test_crud_toggle_delete(osd):
    c = osd.client
    a = _create(osd, {"type": "manual"}, enabled=False)
    assert a["enabled"] is False
    u = c.put(f"/api/os/automations/{a['id']}", json={"enabled": True, "name": "renamed"}).json()
    assert u["enabled"] and u["name"] == "renamed"
    assert c.put("/api/os/automations/nope", json={"name": "x"}).status_code == 404
    assert c.delete(f"/api/os/automations/{a['id']}").status_code == 200
    assert c.get("/api/os/automations").json()["automations"] == []


async def test_interval_schedule_with_fake_clock(osd):
    eng, clock, _ = _make(osd)
    _create(osd, {"type": "schedule", "mode": "interval", "every": 10, "unit": "minutes"}, cooldown_s=0)
    assert await eng.tick() == []  # anchors
    clock.t += 9 * 60
    assert await eng.tick() == []
    clock.t += 61
    assert len(await eng.tick()) == 1
    await eng.drain()
    clock.t += 5
    assert await eng.tick() == []
    a = osd.client.get("/api/os/automations").json()["automations"][0]
    assert a["run_count"] == 1 and a["last_status"] == "ok"
    assert osd.client.get("/api/os/notifications").json()["notifications"][0]["title"] == "hit"


async def test_daily_weekday_schedule(osd):
    eng, clock, _ = _make(osd, now=_ts(h=8, mi=59))
    _create(osd, {"type": "schedule", "mode": "daily", "at": "09:00", "weekdays_only": True})
    assert await eng.tick() == []
    clock.t = _ts(h=9, mi=0)
    assert len(await eng.tick()) == 1
    clock.t = _ts(h=9, mi=1)
    assert await eng.tick() == []  # only once per day
    # Saturday: never fires
    eng2, clock2, _ = _make(osd, now=_ts(d=7, h=8, mi=59))
    await eng2.tick()
    clock2.t = _ts(d=7, h=9, mi=1)
    assert await eng2.tick() == []


async def test_daily_does_not_fire_retroactively(osd):
    eng, _, _ = _make(osd, now=_ts(h=15))
    _create(osd, {"type": "schedule", "mode": "daily", "at": "09:00"})
    assert await eng.tick() == []


async def test_system_condition_sustained_and_edge_triggered(osd):
    eng, clock, box = _make(osd, sample={"cpu": 95.0})
    _create(osd, {"type": "system", "metric": "cpu", "op": ">", "value": 90, "minutes": 5}, cooldown_s=0)
    assert await eng.tick() == []
    clock.t += 4 * 60
    assert await eng.tick() == []
    clock.t += 61
    assert len(await eng.tick()) == 1
    await eng.drain()
    clock.t += 600
    assert await eng.tick() == []  # still high: no repeat (edge-triggered)
    box["s"] = {"cpu": 10.0}
    clock.t += 5
    await eng.tick()
    box["s"] = {"cpu": 99.0}
    clock.t += 5
    await eng.tick()
    clock.t += 301
    assert len(await eng.tick()) == 1  # re-armed after the condition cleared


async def test_battery_requires_unplugged_and_process_and_network(osd):
    eng, clock, box = _make(osd, sample={"battery": 10.0, "plugged": True, "processes": {"firefox"}, "network": False})
    _create(osd, {"type": "system", "metric": "battery", "op": "<", "value": 20, "unplugged": True})
    _create(osd, {"type": "system", "metric": "process", "op": "not_running", "name": "slack"})
    _create(osd, {"type": "system", "metric": "network", "op": "disconnected"})
    fired = await eng.tick()
    assert len(fired) == 2  # process + network, battery is plugged in
    await eng.drain()
    box["s"] = {"battery": 10.0, "plugged": False, "processes": {"slack"}, "network": False}
    clock.t += 10
    assert len(await eng.tick()) == 1  # battery now unplugged (process/network stay latched)


async def test_file_trigger(osd, tmp_path):
    folder = tmp_path / "dl"
    folder.mkdir()
    (folder / "old.pdf").write_text("x")
    eng, _, _ = _make(osd)
    a = _create(osd, {"type": "file", "folder": str(folder), "event": "created", "pattern": "*.pdf"}, [{"type": "notify", "title": "got {{file}}"}], cooldown_s=0)
    assert await eng.tick() == []  # baseline
    (folder / "new.pdf").write_text("y")
    (folder / "ignore.txt").write_text("z")
    assert await eng.tick() == [a["id"]]
    await eng.drain()
    out = osd.client.get(f"/api/os/automations/{a['id']}/runs").json()["runs"][0]
    assert str(folder / "new.pdf") in out["output"]
    assert await eng.tick() == []


async def test_calendar_trigger(osd):
    start = datetime(2026, 3, 2, 10, 0)
    osd.client.post("/api/os/calendar/events", json={"title": "Standup", "start": start.isoformat(), "end": "2026-03-02T10:15:00"})
    eng, clock, _ = _make(osd, now=_ts(h=9, mi=0))
    _create(osd, {"type": "calendar", "minutes_before": 10}, cooldown_s=0)
    assert await eng.tick() == []
    clock.t = _ts(h=9, mi=51)
    assert len(await eng.tick()) == 1
    clock.t = _ts(h=9, mi=52)
    assert await eng.tick() == []  # deduplicated


async def test_notification_keyword_ignores_own_output(osd):
    from brain.osd.notifications import push_notification

    eng, _, _ = _make(osd)
    _create(osd, {"type": "notification", "keyword": "backup"}, [{"type": "notify", "title": "backup noticed"}], cooldown_s=0)
    await eng.tick()  # sets cursor
    await push_notification(osd.kernel, "Backup finished", "ok", app="system")
    fired = await eng.tick()
    assert len(fired) == 1
    await eng.drain()
    assert await eng.tick() == []  # our own "backup noticed" notification (app=automations) is ignored: no feedback loop


async def test_cooldown_and_hourly_cap(osd):
    eng, clock, _ = _make(osd)
    a = _create(osd, {"type": "manual"}, cooldown_s=60, max_per_hour=2)
    auto = (await _rows(osd))[0]
    r1 = await eng.fire(auto, {}, "trigger")
    assert r1["status"] == "ok"
    clock.t += 10
    r2 = await eng.fire(auto, {}, "trigger")
    assert r2["status"] == "skipped" and "cooldown" in r2["output"]
    clock.t += 100
    assert (await eng.fire(auto, {}, "trigger"))["status"] == "ok"
    clock.t += 100
    r4 = await eng.fire(auto, {}, "trigger")
    assert r4["status"] == "skipped" and "per hour" in r4["output"]
    clock.t += 3600
    assert (await eng.fire(auto, {}, "trigger"))["status"] == "ok"
    runs = osd.client.get(f"/api/os/automations/{a['id']}/runs").json()["runs"]
    assert [r["status"] for r in runs][:2] == ["ok", "skipped"]


async def _rows(osd):
    from brain.osd.ext_b_automations import _row
    from brain.osd.common import db_all

    return [_row(r) for r in await db_all(osd.kernel, "SELECT * FROM os_automations")]


def test_dry_run_executes_nothing_and_manual_run_works(osd):
    c = osd.client
    a = _create(osd, {"type": "manual"}, [{"type": "task", "title": "Dry task"}, {"type": "open_app", "app": "notes"}, {"type": "agent", "text": "do {{file}}"}], enabled=False)
    d = c.post(f"/api/os/automations/{a['id']}/run", json={"dry_run": True}).json()
    assert d["status"] == "dry-run" and "would create" in d["output"] and "would ask" in d["output"]
    assert c.get("/api/os/tasks").json()["tasks"] == []
    assert not osd.kinds("ui_command")
    assert c.get("/api/os/automations").json()["automations"][0]["run_count"] == 0
    # real manual run: task + ui_command; agent unavailable in this stub kernel -> error status recorded
    r = c.post(f"/api/os/automations/{a['id']}/run").json()
    assert r["status"] == "error" and "agent is not available" in r["output"]
    assert [t["title"] for t in c.get("/api/os/tasks").json()["tasks"]] == ["Dry task"]
    assert osd.kinds("ui_command")[0]["app"] == "notes"


def test_agent_action_goes_through_orchestrator_with_untrusted_wrapping(osd):
    calls = []

    class Orch:
        async def handle_prompt(self, req):
            calls.append(req)
            return SimpleNamespace(reply="done: summary")

    osd.kernel.orchestrator = Orch()
    a = _create(osd, {"type": "manual"}, [{"type": "agent", "text": "summarize {{file}}"}], enabled=False)
    r = osd.client.post(f"/api/os/automations/{a['id']}/run").json()
    assert r["status"] == "ok" and "done: summary" in r["output"]
    assert calls[0].mode == "auto" and calls[0].session_id.startswith("automation:")
    assert "summarize" in calls[0].text


async def test_run_history_capped_at_50(osd):
    eng, clock, _ = _make(osd)
    a = _create(osd, {"type": "manual"}, cooldown_s=0, max_per_hour=120)
    auto = (await _rows(osd))[0]
    for _ in range(55):
        clock.t += 1
        await eng.fire(auto, {}, "manual")
    assert len(osd.client.get(f"/api/os/automations/{a['id']}/runs").json()["runs"]) == 50
    assert get_engine(osd.kernel) is eng

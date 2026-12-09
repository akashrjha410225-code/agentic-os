"""Instant intent engine: correctness, safety (unknown -> None) and speed."""

from __future__ import annotations

import time
from datetime import datetime

import pytest

from brain.orchestrator.intents import IntentEngine, parse_when, resolve_app


class Rec:
    def __init__(self) -> None:
        self.ui: list[dict] = []
        self.api: list[tuple] = []

    async def emit(self, p):
        self.ui.append(p)

    async def call(self, method, path, body=None):
        self.api.append((method, path, body))
        if path == "/api/os/audio":
            return {"output": {"volume": 40}}
        if path == "/api/os/display":
            return {"brightness_percent": 50}
        return {"ok": True}


@pytest.fixture
def eng():
    r = Rec()
    return IntentEngine(r.call, r.emit), r


@pytest.mark.parametrize(
    "text,app",
    [("open files", "files"), ("Hey Jarvis, please open the terminal", "terminal"), ("launch the file manger", "files"),
     ("show me my calendar", "calendar"), ("can you open system monitor", "monitor"), ("start the calculator.", "calculator")],
)
async def test_open_apps(eng, text, app):
    e, r = eng
    hit = await e.try_handle(text)
    assert hit and r.ui[0] == {"action": "open_app", "app": app}
    assert hit.elapsed_ms < 50


async def test_compound_open(eng):
    e, r = eng
    hit = await e.try_handle("open files and then open the terminal and settings")
    assert hit and [u["app"] for u in r.ui] == ["files", "terminal", "settings"]


async def test_compound_with_unknown_part_executes_nothing(eng):
    e, r = eng
    assert await e.try_handle("open files and then reticulate the splines") is None
    assert r.ui == []


@pytest.mark.parametrize("text", ["write me a poem about autumn", "delete everything in my home folder", "what is the capital of France", "rm -rf /", "open the pod bay doors", "check my phone battery"])
async def test_unknown_falls_through(eng, text):
    e, r = eng
    assert await e.try_handle(text) is None
    assert r.ui == [] and r.api == []


async def test_volume_set_and_step(eng):
    e, r = eng
    await e.try_handle("set volume to 30")
    assert r.api[-1] == ("POST", "/api/os/audio/volume", {"target": "output", "percent": 30})
    await e.try_handle("turn the volume up")
    assert r.api[-1][2]["percent"] == 50
    await e.try_handle("mute")
    assert r.api[-1] == ("POST", "/api/os/audio/mute", {"target": "output", "muted": True})


async def test_note_keeps_and_inside_text(eng):
    e, r = eng
    hit = await e.try_handle("take a note buy milk and eggs")
    assert hit and r.api[-1][1] == "/api/os/notes" and "milk and eggs" in r.api[-1][2]["body"]


async def test_reminder_due_time(eng):
    e, r = eng
    hit = await e.try_handle("remind me to call mom in 20 minutes")
    body = r.api[-1][2]
    assert hit and body["title"] == "Call mom" and "20 minutes" in hit.reply
    due = datetime.fromisoformat(body["due_at"]).replace(tzinfo=None)
    assert 19 * 60 < (due - datetime.now()).total_seconds() < 21 * 60


async def test_system_questions_are_instant(eng):
    e, _ = eng
    for q in ["what time is it", "what's the date", "how's my system", "how much memory is used", "disk space"]:
        t = time.perf_counter()
        hit = await e.try_handle(q)
        assert hit and hit.reply
        assert (time.perf_counter() - t) < 1.0


def test_parse_when():
    now = datetime(2026, 12, 2, 10, 0)
    due, rest = parse_when("submit report tomorrow at 5pm", now)
    assert due == datetime(2026, 12, 3, 17, 0) and rest == "submit report"
    due, _ = parse_when("in two hours", now)
    assert due == datetime(2026, 12, 2, 12, 0)


def test_resolve_app_fuzzy():
    assert resolve_app("the file manger") == "files"
    assert resolve_app("banana") is None


@pytest.mark.parametrize(
    "text,url",
    [("open youtube", "https://youtube.com"), ("go to github dot com", "https://github.com"), ("visit https://example.org/a", "https://example.org/a"),
     ("open the website wikipedia", "https://wikipedia.org"), ("navigate to bloo dot io slash docs", "https://bloo.io/docs"), ("take me to hacker news", "https://news.ycombinator.com")],
)
async def test_open_websites(eng, text, url):
    e, r = eng
    hit = await e.try_handle(text)
    assert hit and r.ui[-1]["app"] == "browser" and r.ui[-1]["args"]["url"] == url


async def test_search_web(eng):
    e, r = eng
    hit = await e.try_handle("search for best linux terminals")
    assert hit and r.ui[-1]["args"]["url"] == "https://www.bing.com/search?q=best+linux+terminals"
    hit = await e.try_handle("search youtube for lofi beats")
    assert r.ui[-1]["args"]["url"].startswith("https://www.youtube.com/results?search_query=lofi")


@pytest.mark.parametrize("text,direction", [("scroll down", "down"), ("scroll up a little", "up"), ("page down", "down"), ("scroll to the bottom", "bottom"), ("go to the top", "top"), ("scroll down a lot", "down")])
async def test_scroll(eng, text, direction):
    e, r = eng
    hit = await e.try_handle(text)
    assert hit and r.ui[-1]["action"] == "scroll" and r.ui[-1]["args"]["direction"] == direction


@pytest.mark.parametrize("text,op", [("go back", "back"), ("back", "back"), ("refresh the page", "reload"), ("go forward", "forward")])
async def test_browser_history(eng, text, op):
    e, r = eng
    assert await e.try_handle(text)
    assert r.ui[-1] == {"action": "browser_op", "args": {"op": op, "nonce": r.ui[-1]["args"]["nonce"]}}


async def test_click_link_number(eng):
    e, r = eng
    assert await e.try_handle("click link three")
    assert r.ui[-1]["args"]["op"] == "click" and r.ui[-1]["args"]["index"] == 3


async def test_open_browser_and_scroll_compound(eng):
    e, r = eng
    assert await e.try_handle("open the browser and go to youtube and scroll down")
    assert [u.get("app") or u["action"] for u in r.ui] == ["browser", "browser", "scroll"]


@pytest.mark.parametrize("text,pct", [("set volume to forty", 40), ("set the volume to seventy five", 75), ("volume to one hundred", 100), ("set brightness to twenty percent", 20)])
async def test_number_words(eng, text, pct):
    e, r = eng
    assert await e.try_handle(text)
    assert r.api[-1][2]["percent"] == pct


async def test_workspace_number_not_an_app(eng):
    e, r = eng
    for t, idx in [("switch to workspace 2", 1), ("workspace two", 1), ("go to desktop three", 2)]:
        assert await e.try_handle(t)
        assert r.ui[-1] == {"action": "switch_workspace", "args": {"index": idx}}


async def test_stt_homophones_and_garbled_and(eng):
    e, r = eng
    assert await e.try_handle("click link to")
    assert r.ui[-1]["args"]["index"] == 2
    assert await e.try_handle("open files end then the terminal")
    assert [u.get("app") for u in r.ui[-2:]] == ["files", "terminal"]
    assert await e.try_handle("tap this window to the left")
    assert r.ui[-1]["args"]["zone"] == "left"


async def test_dictation_keeps_case(eng):
    e, r = eng
    assert await e.try_handle("type Hello World, this is a test")
    assert r.ui[-1] == {"action": "type_text", "args": {"text": "Hello World, this is a test"}}
    assert await e.try_handle("press enter")
    assert r.ui[-1] == {"action": "press_key", "args": {"key": "enter"}}
    assert await e.try_handle("select all")
    assert r.ui[-1]["args"]["cmd"] == "selectAll"
    assert await e.try_handle("undo that")
    assert r.ui[-1]["args"]["cmd"] == "undo"
    assert await e.try_handle("save")
    assert r.ui[-1]["args"]["cmd"] == "save"


async def test_screenshot_intent(eng):
    e, r = eng
    assert await e.try_handle("take a screenshot")
    assert r.api[-1][1] == "/api/os/screenshot"


async def test_stop_talking_is_silent_command(eng):
    e, r = eng
    hit = await e.try_handle("stop talking")
    assert hit is not None and hit.reply == "" and r.ui[-1] == {"action": "stop_speaking"}


@pytest.mark.parametrize("text,app", [("browser", "browser"), ("terminal", "terminal"), ("the calendar", "calendar"), ("settings", "settings")])
async def test_bare_app_name_opens_it(eng, text, app):
    e, r = eng
    assert await e.try_handle(text)
    assert r.ui[-1] == {"action": "open_app", "app": app}

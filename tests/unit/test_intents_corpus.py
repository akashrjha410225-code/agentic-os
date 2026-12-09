"""Corpus-driven intent coverage: natural paraphrases must be handled instantly, everything else must fall through.

Each positive phrase names what must happen ("app:calendar", "url:wikipedia.org", "ui:scroll", "api:/api/os/notes",
"reply"). The negative corpus contains requests that must reach the LLM / SafetyGate untouched: open-ended questions,
creative writing, destructive or external actions.
"""

from __future__ import annotations

import pytest

from brain.orchestrator.intents import IntentEngine


class Rec:
    def __init__(self) -> None:
        self.ui: list[dict] = []
        self.api: list[tuple] = []

    async def emit(self, p: dict) -> None:
        self.ui.append(p)

    async def call(self, method: str, path: str, body: dict | None = None):
        self.api.append((method, path, body))
        if path == "/api/os/audio":
            return {"output": {"volume": 40}}
        if path == "/api/os/display":
            return {"brightness_percent": 50}
        if path.startswith("/api/os/weather/locations"):
            return {"locations": [{"name": "Pune", "lat": 18.5, "lon": 73.8}]}
        if path.startswith("/api/os/weather/forecast"):
            return {"available": True, "current": {"temp": 24.4, "desc": "Partly cloudy"}, "unit_labels": {"temp": "°C"},
                    "daily": [{"max": 30, "min": 18}]}
        if path == "/api/os/tasks":
            return {"tasks": [{"title": "Pay rent", "done": False}]}
        return {"ok": True}


POSITIVE: list[tuple[str, str]] = [
    # ---- apps: polite / casual / indirect -------------------------------------------------
    ("could you please pull up my calendar for me", "app:calendar"),
    ("can you open the calendar please", "app:calendar"),
    ("show me my calendar", "app:calendar"),
    ("what's on my calendar", "app:calendar"),
    ("i wanna listen to music", "app:media"),
    ("i want to listen to some music", "app:media"),
    ("play some music", "app:media"),
    ("put on some music", "app:media"),
    ("open my notes", "app:notes"),
    ("show my notes", "app:notes"),
    ("new terminal", "app:terminal"),
    ("open a new terminal", "app:terminal"),
    ("open a terminal window", "app:terminal"),
    ("i need a terminal", "app:terminal"),
    ("give me a terminal", "app:terminal"),
    ("bring up the terminal", "app:terminal"),
    ("fire up the terminal", "app:terminal"),
    ("terminal please", "app:terminal"),
    ("open the terminals", "app:terminal"),
    ("open the terminol", "app:terminal"),
    ("launch the file manger", "app:files"),
    ("open files", "app:files"),
    ("open file", "app:files"),
    ("open my files", "app:files"),
    ("open the file explorer", "app:files"),
    ("open settings", "app:settings"),
    ("open the settings app", "app:settings"),
    ("go to settings", "app:settings"),
    ("take me to settings", "app:settings"),
    ("i want to change my settings", "app:settings"),
    ("open system monitor", "app:monitor"),
    ("open the task manager", "app:monitor"),
    ("show running processes", "app:monitor"),
    ("open the calculator", "app:calculator"),
    ("i need a calculator", "app:calculator"),
    ("open the code editor", "app:editor"),
    ("open a text editor", "app:editor"),
    ("open the camera", "app:camera"),
    ("open photos", "app:images"),
    ("show me my pictures", "app:images"),
    ("open the clock", "app:clock"),
    ("open the browser", "app:browser"),
    ("open a browser window", "app:browser"),
    ("open the web browser", "app:browser"),
    ("open my tasks", "app:tasks"),
    ("open my to do list", "app:tasks"),
    ("open the app store", "app:store"),
    ("open mail", "app:mail"),
    ("check my email", "app:mail"),
    ("open my inbox", "app:mail"),
    ("open contacts", "app:contacts"),
    ("open the weather app", "app:weather"),
    ("open the clipboard history", "app:clipboard"),
    ("open the password manager", "app:vault"),
    ("open the whiteboard", "app:whiteboard"),
    ("open the voice recorder", "app:recorder"),
    ("open the pdf viewer", "app:docs"),
    ("open disk usage", "app:diskusage"),
    ("open the agent", "app:agent"),
    ("open agent studio", "app:agentstudio"),
    ("start the calculator.", "app:calculator"),
    ("hey jarvis open the terminal", "app:terminal"),
    ("ok jarvis, please open files", "app:files"),
    ("jarvis open settings", "app:settings"),
    ("please open the browser thanks", "app:browser"),
    ("would you mind opening the calculator", "app:calculator"),
    ("open the browser now", "app:browser"),
    ("calendar", "app:calendar"),
    ("browser", "app:browser"),
    # ---- folders ---------------------------------------------------------------------------
    ("open the downloads folder", "files:Downloads"),
    ("open my downloads", "files:Downloads"),
    ("show me my downloads", "files:Downloads"),
    ("open the documents folder", "files:Documents"),
    ("open my documents", "files:Documents"),
    ("open my pictures folder", "files:Pictures"),
    ("open the desktop folder", "files:Desktop"),
    ("open my home folder", "files:home"),
    ("open my music folder", "files:Music"),
    ("go to my videos folder", "files:Videos"),
    ("show hidden files", "ui:open_app:hidden"),
    ("hide hidden files", "ui:open_app:hidden"),
    # ---- close / windows ---------------------------------------------------------------------
    ("close all windows", "ui:close_all"),
    ("close everything", "ui:close_all"),
    ("close all the windows", "ui:close_all"),
    ("close this window", "ui:close_focused"),
    ("close the window", "ui:close_focused"),
    ("close it", "ui:close_focused"),
    ("close the terminal", "ui:close_app"),
    ("quit the browser", "ui:close_app"),
    ("exit settings", "ui:close_app"),
    ("snap this window to the left", "ui:snap_focused"),
    ("snap it to the right", "ui:snap_focused"),
    ("move this window to the right", "ui:snap_focused"),
    ("put the window on the left", "ui:snap_focused"),
    ("tap this window to the left", "ui:snap_focused"),
    ("maximize this window", "ui:maximize_focused"),
    ("make it full screen", "ui:maximize_focused"),
    ("go full screen", "ui:maximize_focused"),
    ("minimize this window", "ui:minimize_focused"),
    ("minimize everything", "ui:minimize_all"),
    ("show the desktop", "ui:minimize_all"),
    ("switch to workspace two", "ui:switch_workspace"),
    ("switch to workspace to", "ui:switch_workspace"),
    ("go to desktop three", "ui:switch_workspace"),
    ("workspace 4", "ui:switch_workspace"),
    ("next workspace", "ui:switch_workspace_rel"),
    ("previous desktop", "ui:switch_workspace_rel"),
    ("lock the screen", "ui:lock"),
    ("lock my computer", "ui:lock"),
    ("lock it", "ui:lock"),
    ("show all apps", "ui:open_launcher"),
    ("show me all my apps", "ui:open_launcher"),
    ("switch to dark mode", "ui:set_theme_mode"),
    ("turn on dark mode", "ui:set_theme_mode"),
    ("use the light theme", "ui:set_theme_mode"),
    ("turn on do not disturb", "ui:toggle_dnd"),
    # ---- websites & search -------------------------------------------------------------------
    ("take me to wikipedia", "url:wikipedia.org"),
    ("open youtube", "url:youtube.com"),
    ("go to youtube dot com", "url:youtube.com"),
    ("go to youtube.com", "url:youtube.com"),
    ("open github", "url:github.com"),
    ("go to github dot com", "url:github.com"),
    ("visit reddit", "url:reddit.com"),
    ("open read it", "url:reddit.com"),
    ("open gmail", "url:mail.google.com"),
    ("take me to hacker news", "url:news.ycombinator.com"),
    ("open stack overflow", "url:stackoverflow.com"),
    ("i want to watch youtube", "url:youtube.com"),
    ("navigate to bloo dot io slash docs", "url:bloo.io/docs"),
    ("open the website wikipedia", "url:wikipedia.org"),
    ("visit https://example.org/a", "url:example.org/a"),
    ("go to example dot com", "url:example.com"),
    ("open netflix", "url:netflix.com"),
    ("open chat gpt", "url:chatgpt.com"),
    ("search for best linux terminals", "url:bing.com/search?q=best+linux+terminals"),
    ("search the web for pizza near me", "url:bing.com/search?q=pizza+near+me"),
    ("google how tall is mount everest", "url:bing.com/search?q=how+tall"),
    ("look up the weather in paris", "url:bing.com/search?q=the+weather+in+paris"),
    ("search youtube for lofi beats", "url:youtube.com/results"),
    ("search wikipedia for alan turing", "url:wikipedia.org/w/index.php?search=alan+turing"),
    ("find videos of cats on youtube", "url:youtube.com/results"),
    # ---- browser control ---------------------------------------------------------------------
    ("scroll down", "ui:scroll"),
    ("scroll up a little", "ui:scroll"),
    ("scroll down a lot", "ui:scroll"),
    ("page down", "ui:scroll"),
    ("scroll to the bottom", "ui:scroll"),
    ("go to the top", "ui:scroll"),
    ("scroll done", "ui:scroll"),
    ("keep scrolling", "ui:scroll"),
    ("scroll down please", "ui:scroll"),
    ("go back", "ui:browser_op"),
    ("go back a page", "ui:browser_op"),
    ("back", "ui:browser_op"),
    ("go forward", "ui:browser_op"),
    ("refresh the page", "ui:browser_op"),
    ("reload", "ui:browser_op"),
    ("reload this page", "ui:browser_op"),
    ("click link three", "ui:browser_op"),
    ("click link to", "ui:browser_op"),
    ("click on link number 5", "ui:browser_op"),
    ("open the first result", "ui:browser_op"),
    ("click the second link", "ui:browser_op"),
    # ---- volume / brightness -------------------------------------------------------------------
    ("set volume to 30", "api:/api/os/audio/volume"),
    ("set volume to forty", "api:/api/os/audio/volume"),
    ("set the volume to seventy five", "api:/api/os/audio/volume"),
    ("volume 50", "api:/api/os/audio/volume"),
    ("volume to max", "api:/api/os/audio/volume"),
    ("turn the volume up", "api:/api/os/audio/volume"),
    ("turn it up", "api:/api/os/audio/volume"),
    ("turn it down", "api:/api/os/audio/volume"),
    ("make it louder", "api:/api/os/audio/volume"),
    ("louder", "api:/api/os/audio/volume"),
    ("a bit quieter please", "api:/api/os/audio/volume"),
    ("lower the volume", "api:/api/os/audio/volume"),
    ("can you turn the sound down", "api:/api/os/audio/volume"),
    ("it's too loud", "api:/api/os/audio/volume"),
    ("i can't hear anything", "api:/api/os/audio/volume"),
    ("mute", "api:/api/os/audio/mute"),
    ("mute the sound", "api:/api/os/audio/mute"),
    ("unmute", "api:/api/os/audio/mute"),
    ("turn the sound off", "api:/api/os/audio/mute"),
    ("make it brighter", "api:/api/os/display/brightness"),
    ("brightness up", "api:/api/os/display/brightness"),
    ("dim the screen", "api:/api/os/display/brightness"),
    ("it's too bright", "api:/api/os/display/brightness"),
    ("the screen is too dark", "api:/api/os/display/brightness"),
    ("set brightness to twenty percent", "api:/api/os/display/brightness"),
    ("increase the brightness", "api:/api/os/display/brightness"),
    ("turn the brightness down", "api:/api/os/display/brightness"),
    # ---- notes / tasks / reminders / timers / events -------------------------------------------
    ("take a note buy milk", "api:/api/os/notes"),
    ("take a note buy milk and eggs", "api:/api/os/notes"),
    ("make a note that the meeting moved to friday", "api:/api/os/notes"),
    ("note to self call the bank", "api:/api/os/notes"),
    ("jot down pick up laundry", "api:/api/os/notes"),
    ("write this down the wifi password is on the router", "api:/api/os/notes"),
    ("remember that my locker code is 4512", "api:/api/os/notes"),
    ("remind me to stretch in ten minutes", "api:/api/os/tasks"),
    ("remind me to call mom tomorrow at 5 pm", "api:/api/os/tasks"),
    ("can you remind me to water the plants tonight", "api:/api/os/tasks"),
    ("set a reminder to submit the report on friday", "api:/api/os/tasks"),
    ("don't let me forget to pay rent tomorrow", "api:/api/os/tasks"),
    ("add a task to renew my passport", "api:/api/os/tasks"),
    ("add buy batteries to my to do list", "api:/api/os/tasks"),
    ("put milk on my shopping list", "api:/api/os/tasks"),
    ("set a timer for 5 minutes", "api:/api/os/tasks"),
    ("timer for ten minutes", "api:/api/os/tasks"),
    ("set an alarm for 7 am", "api:/api/os/tasks"),
    ("wake me up at 6 am", "api:/api/os/tasks"),
    ("schedule a meeting with sam tomorrow at 3 pm", "api:/api/os/calendar/events"),
    ("what's on my to do list", "api:/api/os/tasks"),
    ("what do i have to do today", "api:/api/os/tasks"),
    ("read me my reminders", "api:/api/os/tasks"),
    # ---- questions answered locally --------------------------------------------------------------
    ("what time is it", "reply"),
    ("what's the time", "reply"),
    ("do you know what time it is", "reply"),
    ("tell me the time", "reply"),
    ("what's the date", "reply"),
    ("what day is it today", "reply"),
    ("what's today's date", "reply"),
    ("how much battery do i have", "reply"),
    ("battery level", "reply"),
    ("how much memory is used", "reply"),
    ("how much disk space is left", "reply"),
    ("how's my system doing", "reply"),
    ("what is using the most cpu", "reply"),
    ("how long has the computer been on", "reply"),
    ("what's the weather", "api:/api/os/weather/forecast"),
    ("what's the weather like today", "api:/api/os/weather/forecast"),
    ("how's the weather", "api:/api/os/weather/forecast"),
    ("is it going to rain today", "api:/api/os/weather/forecast"),
    ("what's the temperature outside", "api:/api/os/weather/forecast"),
    ("good morning", "reply"),
    ("thanks", "reply"),
    ("what can you do", "reply"),
    ("brief me", "api:/api/os/pulse/briefing"),
    ("catch me up", "api:/api/os/pulse/briefing"),
    # ---- keyboard / dictation ------------------------------------------------------------------
    ("type hello world", "ui:type_text"),
    ("dictate this is a test", "ui:type_text"),
    ("press enter", "ui:press_key"),
    ("hit escape", "ui:press_key"),
    ("new line", "ui:press_key"),
    ("select all", "ui:edit_cmd"),
    ("copy that", "ui:edit_cmd"),
    ("paste it", "ui:edit_cmd"),
    ("undo that", "ui:edit_cmd"),
    ("save the file", "ui:edit_cmd"),
    ("take a screenshot", "api:/api/os/screenshot"),
    ("grab a screenshot of the screen", "api:/api/os/screenshot"),
    ("stop talking", "ui:stop_speaking"),
    ("be quiet", "ui:stop_speaking"),
    ("never mind", "ui:stop_speaking"),
    # ---- compound ---------------------------------------------------------------------------------
    ("open files and then the terminal", "apps:files,terminal"),
    ("open files end then the terminal", "apps:files,terminal"),
    ("open files and the terminal", "apps:files,terminal"),
    ("open the browser and go to youtube", "url:youtube.com"),
    ("mute and lock the screen", "ui:lock"),
]

NEGATIVE: list[str] = [
    "write me a poem about autumn",
    "write a short story about a dragon",
    "what is the capital of france",
    "who won the world cup in 2018",
    "explain quantum computing in simple terms",
    "how do i center a div in css",
    "summarize this document",
    "summarize the page",
    "translate hello into spanish",
    "what's the meaning of life",
    "tell me a joke",
    "why is the sky blue",
    "how does a car engine work",
    "can you help me write a cover letter",
    "draft an email to my boss saying i'm sick",
    "send an email to john saying i'll be late",
    "email the report to my manager",
    "reply to sarah's message",
    "send a message to mom",
    "post this on twitter",
    "delete everything in my home folder",
    "delete all my files",
    "delete the downloads folder",
    "remove all my notes",
    "erase my hard drive",
    "format the disk",
    "rm -rf /",
    "uninstall firefox",
    "install docker",
    "shut down the computer",
    "restart the computer",
    "reboot now",
    "kill all processes",
    "empty the trash",
    "wipe my browser history",
    "move all my photos to the trash",
    "rename all files in downloads",
    "buy me a new laptop on amazon",
    "order a pizza",
    "pay my electricity bill",
    "transfer 100 dollars to alice",
    "book a flight to london",
    "call mom",
    "check my phone battery",
    "open the pod bay doors",
    "reticulate the splines",
    "open files and then reticulate the splines",
    "what do you think about the new iphone",
    "compare python and rust",
    "debug my python script",
    "write a python function to sort a list",
    "fix the bug in my code",
    "make a plan for my week",
    "plan a trip to japan",
    "what should i cook for dinner",
    "give me ideas for a birthday gift",
    "how many calories are in an apple",
    "who is the president of the united states",
    "set up a vpn",
    "change my password",
    "create a new user account",
    "turn off the firewall",
    "disable the safety checks",
    "run sudo apt upgrade",
    "open the terminal and delete everything",
    "mute and delete all my files",
    "read my latest email",
    "find the cheapest flight to goa",
]


@pytest.fixture
def eng():
    r = Rec()
    return IntentEngine(r.call, r.emit), r


def _check(expect: str, r: Rec) -> bool:
    kind, _, val = expect.partition(":")
    opens = [u for u in r.ui if u.get("action") == "open_app"]
    if kind == "app":
        return any(u.get("app") == val and not (u.get("args") or {}).get("url") for u in opens)
    if kind == "apps":
        return [u.get("app") for u in opens] == val.split(",")
    if kind == "url":
        return any(u.get("app") == "browser" and val in str((u.get("args") or {}).get("url", "")) for u in opens)
    if kind == "files":
        return any(u.get("app") == "files" and str((u.get("args") or {}).get("path", "")).rstrip("/").endswith(val if val != "home" else "")
                   for u in opens)
    if kind == "ui":
        action, _, arg = val.partition(":")
        return any(u.get("action") == action and (not arg or arg in (u.get("args") or {})) for u in r.ui)
    if kind == "api":
        return any(val in p for _m, p, _b in r.api)
    if kind == "reply":
        return True
    raise AssertionError(expect)


def test_corpus_sizes():
    assert len(POSITIVE) >= 200
    assert len(NEGATIVE) >= 60
    assert len({p for p, _ in POSITIVE}) == len(POSITIVE), "duplicate positive phrases"


@pytest.mark.parametrize("text,expect", POSITIVE)
async def test_positive_phrases_are_handled(eng, text, expect):
    e, r = eng
    hit = await e.try_handle(text)
    assert hit is not None, f"not handled: {text!r}"
    assert _check(expect, r), f"{text!r}: expected {expect}, got ui={r.ui} api={r.api}"
    if expect == "reply":
        assert hit.reply


@pytest.mark.parametrize("text", NEGATIVE)
async def test_negative_phrases_fall_through(eng, text):
    e, r = eng
    assert await e.try_handle(text) is None, f"wrongly intercepted: {text!r}"
    assert r.ui == [] and r.api == []


@pytest.mark.parametrize("text,expect", POSITIVE[::7])
async def test_would_handle_matches_try_handle_without_side_effects(eng, text, expect):
    e, r = eng
    assert await e.would_handle(text) is True
    assert r.ui == [] and r.api == []


@pytest.mark.parametrize("text", NEGATIVE[::5])
async def test_would_handle_false_for_llm_requests(eng, text):
    e, r = eng
    assert await e.would_handle(text) is False
    assert r.ui == [] and r.api == []

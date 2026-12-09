"""Instant intent engine: millisecond, model-free handling of the commands people say most.

Runs BEFORE memory recall, history loading and any LLM call. Anything it cannot confidently
parse returns ``None`` so the normal Fast/Deep loops take over. Compound commands
("open files and then the terminal") are split and every part must be understood, otherwise
the whole utterance is delegated (never half-executed).

Only low-risk, reversible actions live here (UI control, volume/brightness, notes, tasks,
reminders, read-only system questions). Destructive or external actions always go through the
SafetyGate via the MCP tools.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from typing import Any

import psutil
from pydantic import BaseModel, Field

logger = logging.getLogger(__name__)

# app id -> spoken names (first = display name)
APP_NAMES: dict[str, tuple[str, ...]] = {
    "agent": ("agent", "assistant", "ai assistant", "chat", "jarvis"),
    "workspace": ("agent tasks", "task grid", "workspace", "tasks grid"),
    "agentstudio": ("agent studio", "audit log", "approvals", "control center", "mission control"),
    "files": ("files", "file manager", "file explorer", "explorer", "folders", "nautilus"),
    "terminal": ("terminal", "shell", "console", "command line", "bash"),
    "editor": ("code editor", "editor", "text editor", "notepad", "ide"),
    "monitor": ("system monitor", "monitor", "task manager", "process manager", "processes", "activity monitor", "running processes", "running apps"),
    "browser": ("browser", "web browser", "internet", "web"),
    "media": ("media player", "music player", "video player", "music", "videos", "player", "some music"),
    "images": ("images", "image viewer", "photos", "pictures", "gallery"),
    "camera": ("camera", "webcam"),
    "notes": ("notes", "notepad app", "memo", "notebook"),
    "tasks": ("tasks", "to do", "todo", "to-do list", "todo list", "reminders"),
    "calendar": ("calendar", "agenda", "schedule", "events"),
    "clock": ("clock", "timer", "stopwatch", "alarms", "alarm"),
    "calculator": ("calculator", "calc"),
    "store": ("software", "software center", "app store", "store", "package manager"),
    "settings": ("settings", "preferences", "system settings", "pc settings", "options"),
}
from brain.orchestrator.app_names_extra import EXTRA_APP_NAMES  # noqa: E402

APP_NAMES.update(EXTRA_APP_NAMES)
_NAME_TO_APP = {n: a for a, names in APP_NAMES.items() for n in names}
_DISPLAY = {a: names[0].title() for a, names in APP_NAMES.items()}

_PREFIX = re.compile(
    r"^\s*(?:(?:hey|hi|ok|okay|yo)[\s,]+)?(?:jarvis\s*[,.!]?\s*)?"
    r"(?:(?:please|kindly|can\s+you|could\s+you|would\s+you(?:\s+mind)?|will\s+you|i\s+want\s+you\s+to|i\s+need\s+you\s+to|"
    r"i\s+would\s+like\s+(?:you\s+)?to|i'?d\s+like\s+(?:you\s+)?to|i\s+want\s+to|i\s+wanna|i\s+need\s+to|let'?s|just|"
    r"go\s+ahead\s+and|quickly|now)[\s,]+)*",
    re.I,
)
_SUFFIX = re.compile(r"(?:\s*,?\s*(?:please|thanks|thank\s+you|now|for\s+me|right\s+now))*[.!?\s]*$", re.I)
_GERUND = {"opening": "open", "launching": "launch", "starting": "start", "closing": "close", "showing": "show",
           "playing": "play", "muting": "mute", "locking": "lock", "taking": "take", "setting": "set", "turning": "turn"}
_FOLDERS = {"download": "Downloads", "downloads": "Downloads", "document": "Documents", "documents": "Documents",
            "picture": "Pictures", "pictures": "Pictures", "photo": "Pictures", "photos": "Pictures", "desktop": "Desktop",
            "music": "Music", "video": "Videos", "videos": "Videos", "home": "", "public": "Public", "templates": "Templates"}
# indirect phrasings -> the canonical command the matchers below understand (applied after prefix/suffix stripping)
_REWRITES: list[tuple[re.Pattern[str], str]] = [(re.compile(p, re.I), r) for p, r in [
    (r"^(?:listen\s+to|play|put\s+on|hear)\s+(?:some\s+)?(?:music|songs?|tunes)$", "open media player"),
    (r"^(?:watch|see|visit|check(?:\s+out)?|go\s+on|browse)\s+(.+)$", r"open \1"),
    (r"^(?:take\s+me\s+to|get\s+me\s+to|load)\s+(.+)$", r"open \1"),
    (r"^(?:change|adjust|tweak)\s+(?:my\s+|the\s+|some\s+)?(?:settings|preferences)$", "open settings"),
    (r"^(?:check|read|see)\s+my\s+(?:e-?mails?|mail|inbox)$", "open mail"),
    (r"^what(?:'s|\s+is)\s+on\s+my\s+calendar(?:\s+today)?$", "open calendar"),
    (r"^(?:keep|continue)\s+scrolling(?:\s+down)?$", "scroll down"),
    (r"^(?:turn|crank)\s+it\s+up$", "turn the volume up"),
    (r"^turn\s+it\s+down$", "turn the volume down"),
    (r"^(?:a\s+(?:bit|little)\s+|bit\s+)(louder|quieter|brighter|dimmer|softer)$", r"\1"),
    (r"^(?:it'?s|that'?s|this\s+is)\s+(?:way\s+|much\s+|a\s+bit\s+)?too\s+(?:loud|noisy)$", "turn the volume down"),
    (r"^(?:i\s+can'?t|i\s+cannot)\s+hear\s+(?:anything|you|it|a\s+thing)$", "turn the volume up"),
    (r"^(?:it'?s|the\s+screen\s+is|screen\s+is)\s+(?:way\s+|much\s+|a\s+bit\s+)?too\s+bright$", "turn the brightness down"),
    (r"^(?:it'?s|the\s+screen\s+is|screen\s+is)\s+(?:way\s+|much\s+|a\s+bit\s+)?too\s+(?:dark|dim)$", "turn the brightness up"),
    (r"^dim\s+(?:the\s+)?(?:screen|display|brightness)$", "turn the brightness down"),
    (r"^brighten\s+(?:up\s+)?(?:the\s+)?(?:screen|display)$", "turn the brightness up"),
    (r"^(?:don'?t|do\s+not)\s+let\s+me\s+forget\s+(?:to\s+)?(.+)$", r"remind me to \1"),
    (r"^wake\s+me\s+(?:up\s+)?(at|in)\s+(.+)$", r"set an alarm \1 \2"),
    (r"^write\s+this\s+down[:,]?\s+(.+)$", r"take a note \1"),
    (r"^(?:do\s+you\s+know\s+)?what\s+time\s+it\s+is$", "what time is it"),
    (r"^(?:go\s+)?full\s*screen$", "fullscreen"),
    (r"^(?:close|quit|exit)\s+(?:everything|all\s+(?:the\s+|my\s+|open\s+)?(?:windows|apps))$", "close all windows"),
    (r"^close\s+(?:it|the\s+window|that|that\s+window)$", "close this window"),
    (r"^lock\s+it(?:\s+up)?$", "lock the screen"),
]]
_SPLIT = re.compile(r"\s*(?:,?\s+(?:and|end|an)\s+then\s+|,?\s+then\s+|\s+end\s+(?:also\s+)?|\s*;\s*|,\s+and\s+|\s+and\s+also\s+|\s+and\s+)\s*", re.I)
_NUM_WORDS = {
    "zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9,
    "ten": 10, "fifteen": 15, "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50, "sixty": 60, "ninety": 90,
    "hundred": 100, "half": 30, "a": 1, "an": 1,
}


_HOMOPHONES = {"to": 2, "too": 2, "tu": 2, "for": 4, "fore": 4, "won": 1, "tree": 3, "ate": 8, "fife": 5}
_UNITS = {"zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9,
          "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16, "seventeen": 17,
          "eighteen": 18, "nineteen": 19}
_TENS = {"twenty": 20, "thirty": 30, "forty": 40, "fourty": 40, "fifty": 50, "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90}


def _num(tok: str) -> int | None:
    tok = tok.strip().lower()
    if tok.isdigit():
        return int(tok)
    return _NUM_WORDS.get(tok)


def words_to_int(text: str, allow_homophones: bool = False) -> int | None:
    """'forty five' -> 45, 'one hundred' -> 100, '72' -> 72, (homophones: 'to' -> 2)."""
    t = text.strip().lower().replace("-", " ")
    if t.isdigit():
        return int(t)
    if allow_homophones and t in _HOMOPHONES:
        return _HOMOPHONES[t]
    total, seen = 0, False
    for w in t.split():
        if w in _UNITS:
            total += _UNITS[w]
        elif w in _TENS:
            total += _TENS[w]
        elif w == "hundred":
            total = max(1, total) * 100
        elif w in ("and", "percent"):
            continue
        else:
            return None
        seen = True
    return total if seen else None


SITES: dict[str, str] = {
    "youtube": "youtube.com", "google": "google.com", "gmail": "mail.google.com", "google maps": "maps.google.com", "maps": "maps.google.com",
    "google drive": "drive.google.com", "drive": "drive.google.com", "google docs": "docs.google.com", "google calendar": "calendar.google.com",
    "github": "github.com", "gitlab": "gitlab.com", "stack overflow": "stackoverflow.com", "stackoverflow": "stackoverflow.com",
    "wikipedia": "wikipedia.org", "reddit": "reddit.com", "twitter": "x.com", "x": "x.com", "linkedin": "linkedin.com",
    "facebook": "facebook.com", "instagram": "instagram.com", "amazon": "amazon.com", "netflix": "netflix.com", "spotify": "open.spotify.com",
    "whatsapp": "web.whatsapp.com", "whatsapp web": "web.whatsapp.com", "chatgpt": "chatgpt.com", "chat gpt": "chatgpt.com", "claude": "claude.ai", "anthropic": "anthropic.com",
    "bbc": "bbc.com", "bbc news": "bbc.com/news", "cnn": "cnn.com", "hacker news": "news.ycombinator.com", "duckduckgo": "duckduckgo.com",
    "bing": "bing.com", "outlook": "outlook.live.com", "zoom": "zoom.us", "notion": "notion.so", "figma": "figma.com", "twitch": "twitch.tv",
    "pinterest": "pinterest.com", "ebay": "ebay.com", "flipkart": "flipkart.com", "bloo": "bloo.io", "bloo io": "bloo.io",
}
_DOMAIN_RE = re.compile(r"^(?:https?://)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:/\S*)?$", re.I)


def spoken_to_url(phrase: str) -> str | None:
    """'youtube dot com slash watch' / 'github' / 'https://x.org/a' -> https URL, else None."""
    p = phrase.strip().lower().strip("\"' .,")
    p = re.sub(r"^(?:the\s+)?(?:website|web\s*site|site|page|web\s*page|url|link)\s+(?:called\s+|named\s+|at\s+)?", "", p)
    p = re.sub(r"\s+(?:website|web\s*site|site|web\s*page|page)$", "", p)
    p = p.replace(" dot ", ".").replace(" slash ", "/").replace(" colon ", ":")
    p = re.sub(r"\s*\.\s*", ".", p)
    p = re.sub(r"^w\s*w\s*w\.", "www.", p)
    if p in SITES:
        return "https://" + SITES[p]
    if _DOMAIN_RE.match(p) and " " not in p:
        return p if p.startswith("http") else "https://" + p
    return None


def _clipboard_text() -> str:
    import shutil
    import subprocess

    for cmd in (["wl-paste", "-n"], ["xclip", "-o", "-selection", "clipboard"], ["xsel", "-b", "-o"]):
        if shutil.which(cmd[0]):
            try:
                out = subprocess.run(cmd, capture_output=True, text=True, timeout=1.5)
                if out.returncode == 0 and out.stdout.strip():
                    return out.stdout.strip()
            except Exception:
                continue
    return ""


class IntentResult(BaseModel):
    reply: str
    actions: list[dict[str, Any]] = Field(default_factory=list)
    elapsed_ms: float = 0.0


ApiCall = Callable[[str, str, dict[str, Any] | None], Awaitable[Any]]
UiEmit = Callable[[dict[str, Any]], Awaitable[None]]


class _Unhandled(Exception):
    pass


def resolve_app(phrase: str) -> str | None:
    p = re.sub(r"^(?:the|my|a|an)\s+", "", phrase.strip().lower())
    p = re.sub(r"\s+(?:app|application|window|program)$", "", p)
    if p in _NAME_TO_APP:
        return _NAME_TO_APP[p]
    # tolerate plural/singular & STT slips ("file manger") — but never for "workspace 2"-style phrases
    if re.search(r"\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|to|too|for|won|tree|ate)$", p):
        return None
    best: tuple[float, str] | None = None
    for name, app in _NAME_TO_APP.items():
        if abs(len(name) - len(p)) > 3:
            continue
        r = _ratio(p, name)
        if r >= 0.84 and (best is None or r > best[0]):
            best = (r, app)
    return best[1] if best else None


def _ratio(a: str, b: str) -> float:
    from difflib import SequenceMatcher

    return SequenceMatcher(None, a, b).ratio()


def parse_when(text: str, now: datetime | None = None) -> tuple[datetime | None, str]:
    """Extract a time expression from text; returns (due, text_without_time)."""
    now = now or datetime.now()
    s = text
    due: datetime | None = None

    m = re.search(r"\bin\s+(\d+|an?|one|two|three|four|five|ten|fifteen|twenty|thirty|forty|fifty|sixty|half)\s*(?:and\s+a\s+half\s+)?(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?)\b", s, re.I)
    if m:
        n = _num(m.group(1)) or 1
        unit = m.group(2).lower()
        delta = (
            timedelta(seconds=n) if unit.startswith("sec")
            else timedelta(minutes=n) if unit.startswith("min")
            else timedelta(hours=n) if unit.startswith(("hour", "hr"))
            else timedelta(days=n) if unit.startswith("day")
            else timedelta(weeks=n)
        )
        due = now + delta
        s = s.replace(m.group(0), " ")
    else:
        day_off = 0
        md = re.search(r"\b(tomorrow|tonight|today|day after tomorrow)\b", s, re.I)
        if md:
            w = md.group(1).lower()
            day_off = 1 if w == "tomorrow" else 2 if w.startswith("day after") else 0
            s = s.replace(md.group(0), " ")
        mw = re.search(r"\b(?:on\s+|next\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b", s, re.I)
        if mw:
            names = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
            target = names.index(mw.group(1).lower())
            day_off = (target - now.weekday()) % 7 or 7
            s = s.replace(mw.group(0), " ")
        mt = re.search(r"\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)\b|\bat\s+(\d{1,2})(?::(\d{2}))?\b|\b(noon|midnight)\b", s, re.I)
        hh = mm = None
        if mt:
            if mt.group(6):
                hh, mm = (12, 0) if mt.group(6).lower() == "noon" else (0, 0)
            elif mt.group(1):
                hh, mm = int(mt.group(1)) % 12, int(mt.group(2) or 0)
                if mt.group(3).lower().startswith("p"):
                    hh += 12
            else:
                hh, mm = int(mt.group(4)), int(mt.group(5) or 0)
                if hh < 8:  # "at 5" almost always means 5pm
                    hh += 12
            s = s.replace(mt.group(0), " ")
        if md or mw or mt:
            base = (now + timedelta(days=day_off)).replace(second=0, microsecond=0)
            if hh is None:
                hh, mm = 9, 0
            due = base.replace(hour=min(hh, 23), minute=min(mm or 0, 59))
            if due <= now and day_off == 0:
                due += timedelta(days=1)
    s = re.sub(r"\s+", " ", s).strip(" ,.-")
    return due, s


async def _dry_api(_method: str, path: str, _body: dict[str, Any] | None = None) -> Any:
    if path.startswith("/api/os/weather/locations"):
        return {"locations": [{"name": "Here", "lat": 0.0, "lon": 0.0}]}
    return {"ok": True, "tasks": [], "results": [], "output": {"volume": 50}, "brightness_percent": 50, "summary": "",
            "available": True, "current": {}, "daily": []}


async def _dry_emit(_payload: dict[str, Any]) -> None:
    return None


class IntentEngine:
    _dry = False

    def __init__(self, call_api: ApiCall, emit_ui: UiEmit, brain_name: str = "OS") -> None:
        self.call_api = call_api
        self.emit_ui = emit_ui
        self.brain_name = brain_name

    async def would_handle(self, text: str) -> bool:
        """Dry run: True when try_handle would answer without the LLM. No UI events, API calls or clipboard reads."""
        probe = IntentEngine(_dry_api, _dry_emit, self.brain_name)
        probe._dry = True
        try:
            return await probe.try_handle(text) is not None
        except Exception:
            return False

    # ---- public -----------------------------------------------------------------
    async def try_handle(self, text: str) -> IntentResult | None:
        t0 = time.perf_counter()
        clean = self._normalize(text)
        if not clean or len(clean) > 220 or re.search(r"\b(?:phone|android|mobile)\b", clean, re.I):
            return None
        parts = [p for p in _SPLIT.split(clean) if p.strip()]
        if not parts or len(parts) > 5:
            return None
        # Whole-utterance rules first (some contain "and" legitimately, e.g. note text)
        try:
            whole = await self._handle_one(clean, whole=True)
            if whole is not None:
                return self._done(whole, t0)
        except _Unhandled:
            return None
        if len(parts) == 1:
            return None
        # compound: every part must be understood BEFORE executing anything (matcher + side-effect-free dry run)
        plans = []
        for p in parts:
            norm = self._normalize(p)
            plan = self._plan_one(norm)
            if plan is None or not (self._dry or await self.would_handle(norm)):
                return None
            plans.append(plan)
        replies: list[str] = []
        actions: list[dict[str, Any]] = []
        for plan in plans:
            try:
                r = await plan()
            except _Unhandled:
                return None
            if r is None:
                return None
            replies.append(r[0])
            actions.extend(r[1])
        return self._done((" ".join(replies), actions), t0)

    # ---- internals --------------------------------------------------------------
    @staticmethod
    def _normalize(text: str) -> str:
        s = text.strip()
        s = _PREFIX.sub("", s)
        stripped = _SUFFIX.sub("", s)
        s = stripped if stripped.strip() else s.strip(" .!?")  # "thanks" alone is a phrase, not a suffix
        s = re.sub(r"^(?:and|end|an|then|also)\s+", "", s.strip(), flags=re.I)  # STT turns "and then" into "end"
        s = s.strip()
        g = re.match(r"^(\w+ing)\b", s, re.I)
        if g and g.group(1).lower() in _GERUND:
            s = _GERUND[g.group(1).lower()] + s[g.end():]
        for rx, rep in _REWRITES:
            if rx.match(s):
                s = rx.sub(rep, s, count=1)
                break
        # "new terminal", "i need a calculator", "give me a terminal" -> open <app>, only when <app> is an app
        m = re.match(r"^(?:(?:open|start|launch)\s+)?(?:a\s+)?new\s+(.+?)(?:\s+window)?$|^(?:i\s+need|i\s+want|give\s+me|get\s+me)\s+(?:a|an|the|my)\s+(.+)$", s, re.I)
        if m:
            target = (m.group(1) or m.group(2)).strip()
            if resolve_app(target):
                s = "open " + target
        return s.strip()

    def _done(self, res: tuple[str, list[dict[str, Any]]], t0: float) -> IntentResult:
        return IntentResult(reply=res[0], actions=res[1], elapsed_ms=round((time.perf_counter() - t0) * 1000, 1))

    def _plan_one(self, s: str) -> Callable[[], Awaitable[tuple[str, list[dict[str, Any]]] | None]] | None:
        """Return an executor only if `s` is something we understand (dry-run via matcher)."""
        if not self._matches(s):
            return None

        async def run() -> tuple[str, list[dict[str, Any]]] | None:
            return await self._handle_one(s, whole=False)

        return run

    _OPEN = re.compile(r"^(?:open|launch|start|run|show(?:\s+me)?|switch\s+to|go\s+to|bring\s+up|pull\s+up|fire\s+up|take\s+me\s+to)\s+(?:up\s+)?(.+)$", re.I)
    _WEATHER = re.compile(
        r"^(?:what(?:'s|\s+is)\s+the\s+weather(?:\s+like)?|how(?:'s|\s+is)\s+the\s+weather(?:\s+looking)?|weather\s+(?:today|now|forecast)|"
        r"(?:is\s+it|will\s+it)\s+(?:going\s+to\s+|gonna\s+)?rain|what(?:'s|\s+is)\s+the\s+temperature|how\s+(?:hot|cold|warm)\s+is\s+it|"
        r"do\s+i\s+need\s+an?\s+(?:umbrella|jacket))(?:\s+(?:outside|today|tonight|now|right\s+now|tomorrow|here))*$", re.I)

    @staticmethod
    def _folder(low: str) -> str | None:
        """'open the downloads folder' / 'show me my documents' -> absolute folder path, else None."""
        m = re.match(r"^(?:open|show(?:\s+me)?|go\s+to|take\s+me\s+to|browse|pull\s+up|bring\s+up)\s+(?:up\s+)?(?:the\s+|my\s+)?"
                     r"(downloads?|documents?|pictures?|photos?|desktop|music|videos?|home|public|templates)(\s+(?:folder|directory|dir))?$", low)
        if not m:
            return None
        word, explicit = m.group(1), bool(m.group(2))
        mine = bool(re.search(r"\bmy\s+", low))
        # without "folder", only Downloads (and "my documents") clearly mean a folder: "show me my pictures" is the Images app
        if not explicit and not (word.startswith("download") or (mine and word.startswith("document")) or (word == "home" and mine)):
            return None
        import os

        sub = _FOLDERS[word]
        return os.path.join(os.path.expanduser("~"), sub) if sub else os.path.expanduser("~")
    _CLOSE = re.compile(r"^(?:close|quit|exit|kill|shut)\s+(?:down\s+)?(.+)$", re.I)

    def _matches(self, s: str) -> bool:
        low = s.lower()
        m = self._OPEN.match(low)
        if m and resolve_app(m.group(1)):
            return True
        if not m and resolve_app(low):
            return True
        m = self._CLOSE.match(low)
        if m and (resolve_app(m.group(1)) or re.match(r"^(?:this|the\s+(?:current|active))\s*(?:window|app)?$|^window$|^all(?:\s+windows)?$", m.group(1))):
            return True
        if self._folder(low) is not None or re.match(r"^(?:show|hide|display)\s+(?:the\s+)?hidden\s+files$", low) or self._WEATHER.match(low):
            return True
        if re.match(r"^(?:find|show\s+me|search\s+for|look\s+for|look\s+up)\s+.+\s+on\s+(?:youtube|wikipedia|amazon|github|reddit)$", low):
            return True
        if re.match(r"^(?:stop|quiet|silence|enough|never|cancel|shut|what(?:'s|\s+are|\s+is)\s+(?:on\s+)?my|list\s|read\s+me|read\s+my|what\s+do\s+i)", low):
            return True
        if re.match(r"^(?:type|dictate|press|hit|push|new\s+line|next\s+line|new\s+paragraph|select\s+all|copy|cut|paste|undo|redo|save|take\s+a|capture|grab|make\s+a)\b", low):
            return True
        if re.match(r"^(?:scroll|page\s*(?:down|up)|go\s+(?:back|forward)|back$|forward$|refresh|reload|click|search|google|look\s+up|(?:go\s+to|visit|navigate\s+to|open)\s)", low):
            return True
        return any(rx.search(low) for rx, _ in self._SIMPLE) or bool(
            re.match(r"^(?:note|take\s+a\s+note|remind|add|create|schedule|set\s+(?:a\s+)?(?:timer|alarm|reminder)|volume|brightness|workspace|desktop|turn|switch|snap|maximi|minimi|fullscreen|full\s+screen|lock|mute|unmute)", low)
        )

    _SIMPLE: list[tuple[re.Pattern[str], str]] = [
        (re.compile(r"\bwhat(?:'s|\s+is)?\s+the\s+time\b|\bwhat\s+time\s+is\s+it\b|\bcurrent\s+time\b|\btell\s+me\s+the\s+time\b|\bwhat\s+time\s+it\s+is\b", re.I), "time"),
        (re.compile(r"\bwhat(?:'s|\s+is)?\s+(?:the\s+|today'?s\s+)?(?:date|day)\b|\bwhat\s+day\s+is\s+it\b|\btoday'?s\s+date\b", re.I), "date"),
        (re.compile(r"\b(?:battery|charge)\b.*\b(?:level|left|percent|status)\b|\bhow\s+much\s+battery\b|\bbattery\s*\??$", re.I), "battery"),
        (re.compile(r"\b(?:cpu|processor)\b.*\b(?:usage|load|using)\b|\bwhat(?:'s|\s+is)\s+using\s+(?:the\s+)?(?:most\s+)?(?:cpu|memory|ram)\b|\bwhat\s+is\s+(?:eating|hogging)\b|\bmost\s+cpu\b", re.I), "top"),
        (re.compile(r"\b(?:memory|ram)\s+(?:usage|used|left|free)\b|\bhow\s+much\s+(?:memory|ram)\b", re.I), "mem"),
        (re.compile(r"\bdisk\s+(?:usage|space|free|used)\b|\bhow\s+much\s+(?:disk|storage)\b|\bstorage\s+(?:left|free)\b", re.I), "disk"),
        (re.compile(r"\b(?:system|computer|pc|laptop)\s+(?:status|stats|health|info)\b|\bhow(?:'s|\s+is)\s+(?:my\s+)?(?:system|computer|pc|laptop)\b|\bsystem\s+report\b", re.I), "sys"),
        (re.compile(r"\buptime\b|\bhow\s+long\s+has\s+(?:this|the|my)\s+(?:computer|pc|laptop|system)\s+been\s+(?:on|up|running)\b", re.I), "uptime"),
        (re.compile(r"^(?:hi|hello|hey|yo|good\s+(?:morning|afternoon|evening))\b[\s!.,]*(?:there|jarvis)?$", re.I), "greet"),
        (re.compile(r"^(?:thanks|thank\s+you|cheers|great|awesome|nice|cool|perfect)[\s!.]*$", re.I), "thanks"),
        (re.compile(r"\bwhat\s+can\s+you\s+do\b|^help$|\bwhat\s+commands\b", re.I), "help"),
        (re.compile(r"\b(?:dark|night)\s+(?:mode|theme)\b", re.I), "dark"),
        (re.compile(r"\b(?:light|day)\s+(?:mode|theme)\b", re.I), "light"),
        (re.compile(r"\b(?:show|go\s+to)\s+(?:the\s+)?desktop\b(?!\s*(?:\d|one|two|three|four|five|six|to\b|too\b|for\b))|\bminimi[sz]e\s+(?:all|everything)\b", re.I), "desktop"),
        (re.compile(r"\b(?:do\s+not\s+disturb|dnd|silence\s+notifications)\b", re.I), "dnd"),
        (re.compile(r"\b(?:brief(?:ing)?\s+me|daily\s+brief(?:ing)?|my\s+briefing|what(?:'s|\s+is)\s+(?:up|going\s+on|happening)|what\s+did\s+i\s+miss|catch\s+me\s+up|how(?:'s|\s+is)\s+my\s+day|what(?:'s|\s+is)\s+on\s+(?:my\s+)?(?:agenda|schedule|plate))\b", re.I), "brief"),
        (re.compile(r"\b(?:overview|activities|all\s+(?:my\s+|the\s+)?apps|app\s+grid)\b", re.I), "overview"),
    ]

    async def _handle_one(self, s: str, whole: bool) -> tuple[str, list[dict[str, Any]]] | None:  # noqa: C901
        low = s.lower().strip()
        acts: list[dict[str, Any]] = []

        # ---- folders, hidden files ---------------------------------------------
        folder = self._folder(low)
        if folder is not None:
            await self.emit_ui({"action": "open_app", "app": "files", "args": {"path": folder}})
            import os

            return f"Opening {os.path.basename(folder) or 'your home folder'}.", [{"tool": "ui.open_app", "app": "files", "path": folder}]
        m = re.match(r"^(show|hide|display)\s+(?:the\s+)?hidden\s+files$", low)
        if m:
            show = m.group(1) != "hide"
            await self.emit_ui({"action": "open_app", "app": "files", "args": {"hidden": show, "nonce": int(time.time() * 1000) % 10_000_000}})
            return ("Showing hidden files." if show else "Hiding hidden files."), [{"tool": "ui.files_hidden", "hidden": show}]
        if self._WEATHER.match(low):
            return await self._weather()

        # ---- open / close apps -------------------------------------------------
        m = self._OPEN.match(low)
        if m:  # a well-known site name beats a fuzzy app match ("gmail" is not the Mail app)
            phrase = re.sub(r"^(?:the|my)\s+", "", m.group(1).strip())
            if phrase in SITES and phrase not in _NAME_TO_APP:
                url = "https://" + SITES[phrase]
                await self.emit_ui({"action": "open_app", "app": "browser", "args": {"url": url, "nonce": int(time.time() * 1000) % 10_000_000}})
                return f"Opening {SITES[phrase]}.", [{"tool": "browser.navigate", "url": url}]
        # a lone app name ("browser", "terminal") means open it; fuzzy matching only inside compound commands
        bare = (resolve_app(low) if not whole else (_NAME_TO_APP.get(re.sub(r"^(?:the|my)\s+", "", low)) if not m else None)) if not m else None  # "open files and settings" -> bare "settings"
        if m or bare:
            app = resolve_app(m.group(1)) if m else bare
            if app:
                await self.emit_ui({"action": "open_app", "app": app})
                return f"Opening {_DISPLAY[app]}.", [{"tool": "ui.open_app", "app": app}]
        m = self._CLOSE.match(low)
        if m:
            target = m.group(1).strip()
            if re.match(r"^all\s+(?:the\s+)?windows$", target):
                target = "all windows"
            app = resolve_app(target)
            if app:
                await self.emit_ui({"action": "close_app", "app": app})
                return f"Closed {_DISPLAY[app]}.", [{"tool": "ui.close_app", "app": app}]
            if re.match(r"^(?:this|the\s+(?:current|active))\s*(?:window|app)?$|^window$", target):
                await self.emit_ui({"action": "close_focused"})
                return "Closed the window.", [{"tool": "ui.close_focused"}]
            if re.match(r"^all(?:\s+windows)?$", target):
                await self.emit_ui({"action": "close_all"})
                return "Closed all windows.", [{"tool": "ui.close_all"}]

        # ---- simple questions & toggles ---------------------------------------
        for rx, kind in self._SIMPLE:
            if rx.search(low):
                return await self._simple(kind)

        # ---- browser: websites, search, scroll, history ---------------------------
        nonce = int(time.time() * 1000) % 10_000_000
        m = re.match(r"^(?:open|go\s+to|visit|navigate\s+to|load|take\s+me\s+to|browse\s+to|pull\s+up|bring\s+up|show(?:\s+me)?)\s+(?:up\s+)?(?:the\s+)?(this|that|the\s+copied|my\s+copied)?\s*(?:website|web\s*site|site|link|url|page|web\s*page|address)$", low)
        if m:  # "open this website" -> whatever web address is on the clipboard
            if self._dry:
                return "", []
            clip = await asyncio.to_thread(_clipboard_text)
            url = spoken_to_url(clip.split()[0]) if clip else None
            if not url:
                return "I don't see a web address on the clipboard. Copy a link, or say the site name, like open youtube dot com.", []
            await self.emit_ui({"action": "open_app", "app": "browser", "args": {"url": url, "nonce": nonce}})
            return f"Opening {url.replace('https://', '')}.", [{"tool": "browser.navigate", "url": url}]
        m = re.match(r"^(?:open|go\s+to|visit|navigate\s+to|load|take\s+me\s+to|browse\s+to|pull\s+up|bring\s+up|launch|start|run|show(?:\s+me)?)\s+(?:up\s+)?(?:the\s+)?(?:(?:website|site|web\s*page|page|url|link)\s+(?:called\s+|named\s+|at\s+)?)?(.+)$", low)
        if m:
            url = spoken_to_url(m.group(1))
            if url and not resolve_app(m.group(1)):
                await self.emit_ui({"action": "open_app", "app": "browser", "args": {"url": url, "nonce": nonce}})
                return f"Opening {url.replace('https://', '')}.", [{"tool": "browser.navigate", "url": url}]
        m = re.match(r"^(?:in\s+(?:the\s+)?browser\s+)?(?:search\s+(youtube|wikipedia|amazon|github|reddit|google|duckduckgo|bing)\s+for|(?:search|look\s+up|google|bing|duckduckgo)(?:\s+(?:the\s+web|online|on\s+(?:the\s+)?(?:web|internet|google)))?(?:\s+for)?)\s+(.{2,120})$", low)
        if m and not re.search(r"\b(?:my\s+)?files?\b$", low):
            engine, q = (m.group(1) or "web"), m.group(2).strip()
            from urllib.parse import quote_plus

            q = re.sub(r"\s+(?:on|in)\s+(?:the\s+)?(?:web|internet|browser)$", "", q)
            tmpl = {
                "youtube": "https://www.youtube.com/results?search_query=",
                "wikipedia": "https://en.wikipedia.org/w/index.php?search=",
                "amazon": "https://www.amazon.com/s?k=",
                "github": "https://github.com/search?q=",
                "reddit": "https://www.reddit.com/search/?q=",
                "google": "https://www.bing.com/search?q=",
                "bing": "https://www.bing.com/search?q=",
                "duckduckgo": "https://www.bing.com/search?q=",
                "web": "https://www.bing.com/search?q=",
            }[engine]
            await self.emit_ui({"action": "open_app", "app": "browser", "args": {"url": tmpl + quote_plus(q), "nonce": nonce}})
            return f"Searching for {q}.", [{"tool": "browser.search", "q": q}]
        m = re.match(r"^(?:find|show\s+me|search\s+for|look\s+for|look\s+up)\s+(.{2,100}?)\s+on\s+(youtube|wikipedia|amazon|github|reddit)$", low)
        if m:
            from urllib.parse import quote_plus

            q, site = m.group(1).strip(), m.group(2)
            tmpl = {"youtube": "https://www.youtube.com/results?search_query=", "wikipedia": "https://en.wikipedia.org/w/index.php?search=",
                    "amazon": "https://www.amazon.com/s?k=", "github": "https://github.com/search?q=", "reddit": "https://www.reddit.com/search/?q="}[site]
            await self.emit_ui({"action": "open_app", "app": "browser", "args": {"url": tmpl + quote_plus(q), "nonce": nonce}})
            return f"Searching {site.capitalize()} for {q}.", [{"tool": "browser.search", "q": q, "site": site}]
        m = re.match(r"^(?:scroll|move|go|page|swipe)\s*(down|up)(?:\s+(?:a\s+)?(little|bit|lot|bunch|page|screen|far|more|again))?$|^page\s*(down|up)$|^(?:scroll|go|jump)\s+(?:all\s+the\s+way\s+)?(?:to\s+)?(?:the\s+)?(top|bottom|start|end)(?:\s+of\s+(?:the\s+)?page)?$|^(?:back\s+to\s+(?:the\s+)?)?(top|bottom)$", low)
        if m:
            g = [x for x in m.groups() if x]
            word = g[0]
            direction = {"start": "top", "end": "bottom"}.get(word, word)
            amount = "page"
            if len(g) > 1:
                amount = "small" if g[1] in ("little", "bit") else "big" if g[1] in ("lot", "bunch", "far", "more") else "page"
            await self.emit_ui({"action": "scroll", "args": {"direction": direction, "amount": amount}})
            return f"Scrolling {direction}.", [{"tool": "ui.scroll", "direction": direction}]
        m = re.match(r"^(?:go\s+)?(back|forward)(?:\s+(?:a\s+page|one\s+page|in\s+(?:the\s+)?browser))?$|^(?:refresh|reload)(?:\s+(?:the\s+|this\s+)?(?:page|tab|site|browser))?$|^(?:previous|next)\s+page$", low)
        if m:
            op = "reload" if low.startswith(("refresh", "reload")) else "back" if ("back" in low or low.startswith("previous")) else "forward"
            await self.emit_ui({"action": "browser_op", "args": {"op": op, "nonce": nonce}})
            return {"back": "Going back.", "forward": "Going forward.", "reload": "Reloading the page."}[op], [{"tool": "browser.history", "op": op}]
        m = re.match(r"^(?:click|press|tap|select|open)\s+(?:on\s+)?(?:the\s+)?(?:link|number|element|item|button|result)\s+(?:number\s+)?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|to|too|for|won)$|^(?:click|open)\s+(?:the\s+)?(first|second|third|fourth|fifth)\s+(?:link|result|item)$", low)
        if m:
            ordinal = {"first": 1, "second": 2, "third": 3, "fourth": 4, "fifth": 5}
            idx = words_to_int(m.group(1), allow_homophones=True) if m.group(1) else ordinal.get(m.group(2))
            if idx is not None:
                await self.emit_ui({"action": "browser_op", "args": {"op": "click", "index": idx, "nonce": nonce}})
                return f"Clicking link {idx}.", [{"tool": "browser.click", "index": idx}]

        if re.match(r"^(?:stop|stop\s+talking|stop\s+speaking|be\s+quiet|quiet|shut\s+up|silence|enough|that'?s\s+enough|never\s*mind|cancel)$", low):
            await self.emit_ui({"action": "stop_speaking"})
            return "", [{"tool": "voice.stop_speaking"}]
        if re.match(r"^(?:what(?:'s|\s+are|\s+is)\s+(?:on\s+)?my\s+(?:tasks|to[- ]?do(?:\s+list)?|reminders)|(?:list|read|show)\s+(?:me\s+)?my\s+(?:tasks|to[- ]?dos?|reminders)|what\s+(?:do\s+i\s+have\s+to\s+do|is\s+due)(?:\s+today)?)$", low):
            r = await self._api("GET", "/api/os/tasks")
            items = [t for t in (r.get("tasks") if isinstance(r, dict) else r or []) if not t.get("done")]
            if not items:
                return "You have no open tasks.", []
            top = ", ".join(t["title"] for t in items[:4])
            more = f", and {len(items) - 4} more" if len(items) > 4 else ""
            await self.emit_ui({"action": "open_app", "app": "tasks"})
            return f"You have {len(items)} open task{'s' if len(items) != 1 else ''}: {top}{more}.", [{"tool": "tasks.list"}]

        # ---- dictation & keyboard-by-voice ----------------------------------------
        m = re.match(r"^(?:type|dictate|enter\s+the\s+text|write\s+down)\s*(?:the\s+following\s*)?[:,-]?\s+(.+)$", s, re.I)
        if m and not low.startswith(("type of", "type a ", "write down a")):
            text_to_type = m.group(1).strip()
            await self.emit_ui({"action": "type_text", "args": {"text": text_to_type}})
            return f"Typed: {text_to_type[:60]}.", [{"tool": "ui.type_text", "chars": len(text_to_type)}]
        m = re.match(r"^(?:press|hit|push)\s+(?:the\s+)?(enter|return|escape|tab|backspace|delete|space|up|down|left|right)(?:\s+key)?$|^(new\s+line|next\s+line|new\s+paragraph)$", low)
        if m:
            key = {"return": "enter", "new line": "enter", "next line": "enter", "new paragraph": "enter"}.get(m.group(1) or m.group(2), m.group(1) or "enter")
            await self.emit_ui({"action": "press_key", "args": {"key": key}})
            return "Done.", [{"tool": "ui.press_key", "key": key}]
        m = re.match(r"^(select\s+all|copy(?:\s+(?:that|this|it|selection))?|cut(?:\s+(?:that|this|it))?|paste(?:\s+(?:it|that|here))?|undo(?:\s+that)?|redo(?:\s+that)?|save(?:\s+(?:it|this|the\s+file|file|document))?)$", low)
        if m:
            cmd = m.group(1).split()[0] if not m.group(1).startswith("select") else "selectAll"
            await self.emit_ui({"action": "edit_cmd", "args": {"cmd": cmd}})
            return {"selectAll": "Selected all.", "copy": "Copied.", "cut": "Cut.", "paste": "Pasted.", "undo": "Undone.", "redo": "Redone.", "save": "Saved."}[cmd], [{"tool": "ui.edit_cmd", "cmd": cmd}]
        if re.match(r"^(?:take|capture|grab|make)\s+(?:a\s+|an\s+)?(?:screenshot|screen\s*shot|screen\s*capture|picture\s+of\s+(?:the\s+|my\s+)?screen)(?:\s+of\s+(?:the\s+|my\s+)?(?:screen|desktop))?$", low):
            r = await self._api("POST", "/api/os/screenshot", {})
            return "Screenshot saved.", [{"tool": "screen.capture", "path": (r or {}).get("path")}]

        # ---- volume / brightness ------------------------------------------------
        if re.match(r"^(?:un)?mute(?:\s+(?:the\s+|my\s+)?(?:sound|audio|volume|speakers?|computer|laptop|it|everything|all))?$", low) or re.match(r"^(?:turn|switch)\s+(?:the\s+)?(?:sound|audio|volume)\s+(?:off|on)$", low):
            muted = not low.startswith("unmute") and not re.search(r"\bon\b", low)
            await self._api("POST", "/api/os/audio/mute", {"target": "output", "muted": muted})
            return ("Muted." if muted else "Unmuted."), [{"tool": "audio.mute", "muted": muted}]
        m = re.match(r"^(?:set\s+|change\s+|put\s+)?(?:the\s+)?(volume|brightness)\s+(?:to\s+|at\s+)?((?:\d{1,3}|(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety|hundred)(?:[\s-]+(?:one|two|three|four|five|six|seven|eight|nine|hundred))*))\s*(?:%|percent)?$", low) or re.match(r"^(?:set\s+)?(?:the\s+)?(volume|brightness)\s+(?:to\s+)(max(?:imum)?|full|min(?:imum)?|half)$", low)
        if m:
            what, v = m.group(1), m.group(2)
            named = {"max": 100, "maximum": 100, "full": 100, "min": 0, "minimum": 0, "half": 50}
            pct = named.get(v) if v in named else words_to_int(v)
            pct = None if pct is None else min(100, pct)
            return await self._set_level(what, int(pct if pct is not None else 50))
        m = re.match(r"^(?:turn\s+)?(?:the\s+)?(volume|brightness|sound)\s+(up|down)(?:\s+a\s+(?:bit|little|lot))?$|^(?:turn\s+it\s+|make\s+it\s+)(louder|quieter|brighter|dimmer|softer)$|^(louder|quieter|brighter|dimmer)$|^(?:increase|raise|lower|decrease|reduce)\s+(?:the\s+)?(volume|brightness)$", low)
        if m:
            g = [x for x in m.groups() if x]
            what = "brightness" if any(w in low for w in ("bright", "dim")) else "volume"
            up = any(w in low for w in ("up", "louder", "brighter", "increase", "raise"))
            return await self._step_level(what, +10 if up else -10, big="lot" in low)

        # ---- workspaces & window management ------------------------------------
        m = re.match(r"^(?:switch\s+to\s+|go\s+to\s+|show\s+)?(?:workspace|desktop)\s+(\d|one|two|three|four|five|six|to|too|for|won)$", low)
        if m:
            n = words_to_int(m.group(1), allow_homophones=True) or 1
            await self.emit_ui({"action": "switch_workspace", "args": {"index": n - 1}})
            return f"Switched to workspace {n}.", [{"tool": "ui.switch_workspace", "index": n - 1}]
        if re.match(r"^(?:next|previous|prev|last)\s+(?:workspace|desktop)$", low):
            d = 1 if low.startswith("next") else -1
            await self.emit_ui({"action": "switch_workspace_rel", "args": {"delta": d}})
            return ("Next workspace." if d > 0 else "Previous workspace."), [{"tool": "ui.switch_workspace_rel", "delta": d}]
        m = re.match(r"^(?:snap|tap|snapped|move|put|dock)\s+(?:this\s+|the\s+|it\s+|that\s+)?(?:window\s+|app\s+)?(?:(?:to|on)\s+(?:the\s+)?)?(left|right)(?:\s+(?:half|side))?$", low)
        if m:
            await self.emit_ui({"action": "snap_focused", "args": {"zone": m.group(1)}})
            return f"Snapped {m.group(1)}.", [{"tool": "ui.snap_focused", "zone": m.group(1)}]
        if re.match(r"^(?:maximi[sz]e(?:\s+it)?|make\s+(?:it\s+|this\s+)?(?:full\s*screen|bigger|big)|full\s*screen)(?:\s+(?:this|the)\s+window)?$", low):
            await self.emit_ui({"action": "maximize_focused"})
            return "Maximized.", [{"tool": "ui.maximize_focused"}]
        if re.match(r"^(?:minimi[sz]e)(?:\s+(?:this|the)\s+window)?$", low):
            await self.emit_ui({"action": "minimize_focused"})
            return "Minimized.", [{"tool": "ui.minimize_focused"}]
        if re.match(r"^(?:lock)(?:\s+(?:the\s+|my\s+)?(?:screen|computer|pc|laptop|system))?$|^(?:lock\s+up)$", low):
            await self.emit_ui({"action": "lock"})
            return "Locking the screen.", [{"tool": "ui.lock"}]
        m = re.match(r"^(?:search|find|look\s+for)\s+(?:for\s+)?(?:files?\s+(?:named|called|matching|with)\s+|my\s+)?(.{2,60})\s+(?:in\s+(?:my\s+)?files|files)$|^(?:find|search\s+for|locate)\s+(?:the\s+|my\s+)?(?:(?:file|document|folder)\s+(?:named\s+|called\s+)?[\"']?([\w.\- ]{2,50}?)[\"']?|[\"']?([\w\-]+\.[a-z0-9]{1,5})[\"']?)$", low)
        if m:
            q = (m.group(1) or m.group(2) or m.group(3) or "").strip()
            if q and not resolve_app(q):
                return await self._find_files(q)

        # ---- toggles (wifi / bluetooth) ---------------------------------------
        m = re.match(r"^(?:turn|switch)\s+(on|off)\s+(?:the\s+)?(wi-?fi|wireless|bluetooth)$|^(?:turn|switch)\s+(?:the\s+)?(wi-?fi|wireless|bluetooth)\s+(on|off)$|^(enable|disable)\s+(?:the\s+)?(wi-?fi|bluetooth)$", low)
        if m:
            g = [x for x in m.groups() if x]
            state = next((x for x in g if x in ("on", "off", "enable", "disable")), "on") in ("on", "enable")
            dev = next(x for x in g if x not in ("on", "off", "enable", "disable"))
            if "blue" in dev:
                await self._api("POST", "/api/os/bluetooth/power", {"on": state})
                return f"Bluetooth {'on' if state else 'off'}.", [{"tool": "bluetooth.power", "on": state}]
            await self._api("POST", "/api/os/network/wifi/toggle", {"enabled": state})
            return f"Wi-Fi {'on' if state else 'off'}.", [{"tool": "network.wifi", "enabled": state}]

        # ---- notes / tasks / reminders / events -----------------------------------
        m = re.match(r"^(?:take\s+a\s+note|make\s+a\s+note|write\s+(?:down|a\s+note)|note(?:\s+down)?|jot\s+(?:down|this\s+down)|remember\s+that)\s*(?:that|:|-|,)?\s*(.{2,})$|^(?:create|add|new)\s+(?:a\s+)?note\s*(?:called|titled|about|that says|:)?\s*(.{2,})?$", low)
        if m:
            body = (m.group(1) or m.group(2) or "").strip()
            if body:
                title = (body[:48] + "…") if len(body) > 48 else body
                await self._api("POST", "/api/os/notes", {"title": title.capitalize(), "body": body[0].upper() + body[1:], "tags": ["voice"]})
                return f"Noted: {title}.", [{"tool": "notes.create", "title": title}]
            await self.emit_ui({"action": "open_app", "app": "notes"})
            return "Opening Notes.", [{"tool": "ui.open_app", "app": "notes"}]
        m = re.match(r"^(?:remind\s+me\s+(?:to\s+|about\s+)?|set\s+(?:a\s+)?reminder\s+(?:to\s+|for\s+|about\s+)?|reminder\s*:?\s*)(.+)$", low)
        if m:
            due, what = parse_when(m.group(1))
            what = re.sub(r"^(?:to|about)\s+", "", what).strip()
            if not what:
                raise _Unhandled
            if due is None:
                due = datetime.now() + timedelta(hours=1)
            await self._api("POST", "/api/os/tasks", {"title": what[0].upper() + what[1:], "due_at": due.astimezone().isoformat(), "priority": 2, "list": "Reminders"})
            return f"I'll remind you to {what} {self._friendly(due)}.", [{"tool": "tasks.create", "title": what, "due": due.isoformat()}]
        m = re.match(r"^(?:set\s+(?:a\s+|an\s+)?)?(timer|alarm)\s+(?:for\s+|in\s+)?(.+)$", low)
        if m:
            due, rest = parse_when(m.group(2) if re.search(r"\b(?:in|at|tomorrow)\b", m.group(2)) else "in " + m.group(2))
            if due is None:
                raise _Unhandled
            await self._api("POST", "/api/os/tasks", {"title": f"{m.group(1).capitalize()} finished", "due_at": due.astimezone().isoformat(), "priority": 3, "list": "Timers"})
            return f"{m.group(1).capitalize()} set {self._friendly(due)}.", [{"tool": "tasks.create", "title": "timer", "due": due.isoformat()}]
        m = re.match(r"^(?:put|add)\s+(.+?)\s+(?:on|to)\s+(?:my\s+|the\s+)?(shopping|grocery|groceries)\s+list$", low)
        if m:
            what = m.group(1).strip()
            await self._api("POST", "/api/os/tasks", {"title": what[0].upper() + what[1:], "priority": 1, "list": "Shopping"})
            return f"Added {what} to your shopping list.", [{"tool": "tasks.create", "title": what, "list": "Shopping"}]
        m = re.match(r"^(?:add|create|new)\s+(?:a\s+)?(?:task|to[- ]?do)\s*(?:to\s+|called\s+|:)?\s*(.+)$|^add\s+(.+?)\s+to\s+(?:my\s+)?(?:tasks|to[- ]?do(?:\s+list)?|list)$", low)
        if m:
            raw = (m.group(1) or m.group(2) or "").strip()
            due, what = parse_when(raw)
            what = re.sub(r"^(?:to)\s+", "", what).strip()
            if what:
                body: dict[str, Any] = {"title": what[0].upper() + what[1:], "priority": 1}
                if due:
                    body["due_at"] = due.astimezone().isoformat()
                await self._api("POST", "/api/os/tasks", body)
                return f"Added task: {what}.", [{"tool": "tasks.create", "title": what}]
        m = re.match(r"^(?:schedule|add|create|book|put)\s+(?:a\s+|an\s+)?(?:meeting|event|appointment|call|lunch|dinner|reminder)?\s*(?:called\s+|titled\s+|with\s+|for\s+|about\s+)?(.+?)\s+((?:on|at|tomorrow|today|tonight|next|in)\b.*)$", low)
        if m and not low.startswith(("add task", "add a task")):
            title, when = m.group(1).strip(), m.group(2)
            due, _ = parse_when(when)
            if due and title:
                end = due + timedelta(hours=1)
                await self._api("POST", "/api/os/calendar/events", {"title": title.capitalize(), "start": due.astimezone().isoformat(), "end": end.astimezone().isoformat(), "remind_minutes": 10, "color": "#6366f1"})
                return f"Scheduled {title} {self._friendly(due)}.", [{"tool": "calendar.create", "title": title, "start": due.isoformat()}]

        return None

    # ---- helpers -------------------------------------------------------------------
    @staticmethod
    def _friendly(due: datetime) -> str:
        now = datetime.now()
        delta = due - now
        if delta.total_seconds() < 90:
            return "in a moment"
        if delta < timedelta(hours=1):
            return f"in {round(delta.total_seconds() / 60)} minutes"
        if due.date() == now.date():
            return "at " + due.strftime("%-I:%M %p").lower()
        if due.date() == (now + timedelta(days=1)).date():
            return "tomorrow at " + due.strftime("%-I:%M %p").lower()
        return due.strftime("on %A at %-I:%M %p")

    async def _api(self, method: str, path: str, body: dict[str, Any] | None = None) -> Any:
        try:
            return await self.call_api(method, path, body)
        except Exception as exc:  # backend service missing -> let the LLM path explain
            logger.debug("intent api %s %s failed: %s", method, path, exc)
            raise _Unhandled from exc

    async def _set_level(self, what: str, pct: int) -> tuple[str, list[dict[str, Any]]]:
        if what == "volume":
            await self._api("POST", "/api/os/audio/volume", {"target": "output", "percent": pct})
        else:
            await self._api("POST", "/api/os/display/brightness", {"percent": max(5, pct)})
        return f"{what.capitalize()} {pct} percent.", [{"tool": f"{what}.set", "percent": pct}]

    async def _step_level(self, what: str, delta: int, big: bool = False) -> tuple[str, list[dict[str, Any]]]:
        path = "/api/os/audio" if what == "volume" else "/api/os/display"
        cur = await self._api("GET", path)
        if what == "volume":
            now = float((cur.get("output") or {}).get("volume", 50))
        else:
            now = float(cur.get("brightness_percent") or 50)
        step = delta * (2 if big else 1)
        return await self._set_level(what, int(max(0, min(100, now + step))))

    async def _find_files(self, q: str) -> tuple[str, list[dict[str, Any]]]:
        from urllib.parse import quote

        r = await self._api("GET", f"/api/os/fs/search?q={quote(q)}&limit=5")
        items = r if isinstance(r, list) else (r.get("results") or r.get("entries") or [])
        if not items:
            return f"I couldn't find anything matching {q}.", []
        first = items[0]
        p = first.get("path") if isinstance(first, dict) else str(first)
        import os

        await self.emit_ui({"action": "open_app", "app": "files", "args": {"path": os.path.dirname(p) or "/"}})
        names = ", ".join(os.path.basename((i.get("path") if isinstance(i, dict) else str(i))) for i in items[:3])
        return f"Found {len(items)} match{'es' if len(items) != 1 else ''}: {names}.", [{"tool": "fs.search", "q": q}]

    async def _weather(self) -> tuple[str, list[dict[str, Any]]]:
        """Local weather from the Weather app's saved locations (first one)."""
        locs = (await self._api("GET", "/api/os/weather/locations") or {}).get("locations") or []
        if not locs:
            await self.emit_ui({"action": "open_app", "app": "weather"})
            return "Add your city in the Weather app, then ask me again.", [{"tool": "ui.open_app", "app": "weather"}]
        loc = locs[0]
        f = await self._api("GET", f"/api/os/weather/forecast?lat={float(loc['lat'])}&lon={float(loc['lon'])}")
        if not isinstance(f, dict) or not f.get("available"):
            await self.emit_ui({"action": "open_app", "app": "weather"})
            return "I couldn't reach the weather service. Check your internet connection and try again.", [{"tool": "weather.forecast", "ok": False}]
        cur, unit = f.get("current") or {}, (f.get("unit_labels") or {}).get("temp", "°")
        unit_word = {"°C": "degrees Celsius", "°F": "degrees Fahrenheit"}.get(unit, "degrees")
        day = (f.get("daily") or [{}])[0]
        parts = []
        if cur.get("temp") is not None:
            parts.append(f"It's {round(float(cur['temp']))} {unit_word}")
        if cur.get("desc"):
            parts.append(str(cur["desc"]).lower())
        where = f" in {loc.get('name')}" if loc.get("name") else ""
        reply = (", ".join(parts) or "Here's the forecast") + where + "."
        if day.get("max") is not None and day.get("min") is not None:
            reply += f" Today: high {round(float(day['max']))}, low {round(float(day['min']))}."
        if day.get("pop") is not None:
            reply += f" {round(float(day['pop']))} percent chance of rain."
        return reply, [{"tool": "weather.forecast", "location": loc.get("name")}]

    async def _simple(self, kind: str) -> tuple[str, list[dict[str, Any]]]:
        if self._dry:
            return "", []
        now = datetime.now()
        if kind == "time":
            return "It's " + now.strftime("%-I:%M %p").lower() + ".", []
        if kind == "date":
            return "Today is " + now.strftime("%A, %B %-d") + ".", []
        if kind == "greet":
            part = "morning" if now.hour < 12 else "afternoon" if now.hour < 18 else "evening"
            return f"Good {part}. What can I do for you?", []
        if kind == "thanks":
            return "Anytime.", []
        if kind == "help":
            return ("I can open and arrange apps, control volume and brightness, take notes, add tasks, set reminders and timers, "
                    "schedule events, check system health, find files, and run multi-step jobs. Just ask."), []
        if kind in ("dark", "light"):
            await self.emit_ui({"action": "set_theme_mode", "args": {"mode": kind}})
            return f"Switched to {kind} mode.", [{"tool": "ui.theme", "mode": kind}]
        if kind == "desktop":
            await self.emit_ui({"action": "minimize_all"})
            return "Showing the desktop.", [{"tool": "ui.minimize_all"}]
        if kind == "dnd":
            await self.emit_ui({"action": "toggle_dnd"})
            return "Toggled Do Not Disturb.", [{"tool": "ui.toggle_dnd"}]
        if kind == "brief":
            b = await self._api("GET", "/api/os/pulse/briefing")
            return str(b.get("summary") or "Nothing notable right now."), [{"tool": "pulse.briefing"}]
        if kind == "overview":
            await self.emit_ui({"action": "open_launcher"})
            return "Here are your apps.", [{"tool": "ui.open_launcher"}]

        def _cpu() -> float:
            return psutil.cpu_percent(interval=0.15)

        if kind == "battery":
            b = await asyncio.to_thread(psutil.sensors_battery)
            if not b:
                return "This machine has no battery — it's on mains power.", []
            state = "charging" if b.power_plugged else "on battery"
            left = ""
            if not b.power_plugged and b.secsleft and b.secsleft > 0:
                left = f", about {round(b.secsleft / 3600, 1)} hours left"
            return f"Battery is at {round(b.percent)} percent, {state}{left}.", []
        if kind == "mem":
            v = psutil.virtual_memory()
            return f"Memory: {v.used / 2**30:.1f} of {v.total / 2**30:.1f} gigabytes in use, {v.percent:.0f} percent.", []
        if kind == "disk":
            d = psutil.disk_usage("/")
            return f"Disk is {d.percent:.0f} percent full, {d.free / 2**30:.0f} gigabytes free.", []
        if kind == "uptime":
            up = time.time() - psutil.boot_time()
            h, m = int(up // 3600), int(up % 3600 // 60)
            return f"Up for {h} hours and {m} minutes." if h else f"Up for {m} minutes.", []
        if kind == "top":
            def _top() -> list[tuple[str, float]]:
                for p in psutil.process_iter():
                    try:
                        p.cpu_percent(None)
                    except Exception:
                        pass
                time.sleep(0.3)
                rows = []
                for p in psutil.process_iter(["name"]):
                    try:
                        rows.append((p.info["name"] or "?", p.cpu_percent(None)))
                    except Exception:
                        pass
                return sorted(rows, key=lambda r: r[1], reverse=True)[:3]

            rows = await asyncio.to_thread(_top)
            await self.emit_ui({"action": "open_app", "app": "monitor", "args": {"tab": "processes"}})
            return "Top CPU users: " + ", ".join(f"{n} at {c:.0f} percent" for n, c in rows) + ".", [{"tool": "system.top"}]
        if kind == "sys":
            cpu = await asyncio.to_thread(_cpu)
            v, d = psutil.virtual_memory(), psutil.disk_usage("/")
            b = await asyncio.to_thread(psutil.sensors_battery)
            bat = f" Battery {round(b.percent)} percent." if b else ""
            return f"CPU {cpu:.0f} percent, memory {v.percent:.0f} percent, disk {d.percent:.0f} percent full.{bat}", []
        raise _Unhandled

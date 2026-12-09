"""Shared, interactive browser: ONE Playwright Chromium session owned by the brain.

The Browser app (WebSocket /ws/os/browser), voice commands and the agent (REST /api/os/browser/*, browser_mcp
proxy) all drive the very same tabs, so what the agent does is exactly what the user sees.

Security model
  * only http/https; file:, chrome:, javascript:, data: ... are refused for navigation
  * loopback / private / link-local / reserved addresses are refused (SSRF) for every request the browser makes
    (test-only escape hatch: OPENAGENT_BROWSER_ALLOW_LOCAL=1)
  * at most MAX_TABS tabs, frame rate capped, permission prompts denied, cookies are never exposed over the API
  * downloads are saved only inside the allowed roots (default ~/Downloads) and announced as a notification
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import ipaddress
import json
import logging
import os
import re
import socket
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote, urljoin, urlsplit

from fastapi import APIRouter, HTTPException, Query, Request, Response, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from brain.osd.common import audit, ws_authorized

logger = logging.getLogger("openagent.osd.browser")

router = APIRouter(prefix="/browser")
ws_router = APIRouter()

MAX_TABS = 8
MAX_FPS = 30
MIN_FRAME_GAP = 1.0 / MAX_FPS
NAV_TIMEOUT_MS = 30_000
MAX_MARKDOWN_CHARS = 24_000
MAX_DOWNLOADS_LISTED = 50
PROFILE_DIR = Path("~/.local/share/agentic-os/browser-profile").expanduser()
BLANK = "about:blank"
FALLBACK_UA_MAJOR = "131"

# --------------------------------------------------------------------------- URL policy (SSRF)


class BlockedURL(Exception):
    """Raised when a URL is not allowed; the message is safe to show to the user."""


def allow_local() -> bool:
    return os.environ.get("OPENAGENT_BROWSER_ALLOW_LOCAL", "") == "1"


def ip_is_public(ip: str) -> bool:
    try:
        addr = ipaddress.ip_address(ip.split("%")[0])
    except ValueError:
        return False
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    return not (
        addr.is_private or addr.is_loopback or addr.is_link_local or addr.is_multicast
        or addr.is_reserved or addr.is_unspecified or not addr.is_global
    )


_host_cache: dict[str, tuple[float, str | None]] = {}
HOST_TTL = 60.0


async def resolve_ips(host: str) -> list[str]:
    loop = asyncio.get_running_loop()
    infos = await loop.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    return sorted({i[4][0] for i in infos})


async def host_problem(host: str) -> str | None:
    """None when the host is fine, else a human reason. Cached for HOST_TTL seconds."""
    host = host.strip("[]").lower().rstrip(".")
    if not host:
        return "The address has no host name."
    if allow_local():
        return None
    now = time.monotonic()
    hit = _host_cache.get(host)
    if hit and now - hit[0] < HOST_TTL:
        return hit[1]
    reason: str | None = None
    if host == "localhost" or host.endswith(".localhost") or host.endswith(".local") or host.endswith(".internal"):
        reason = "Local and internal addresses are blocked for safety."
    else:
        try:
            ipaddress.ip_address(host.split("%")[0])
            literal = True
        except ValueError:
            literal = False
        if literal:
            if not ip_is_public(host):
                reason = "Private, loopback and link-local addresses are blocked for safety."
        else:
            try:
                ips = await resolve_ips(host)
            except OSError:
                ips = []  # unresolvable: let Chromium show its own "can't be reached" page
            if any(not ip_is_public(i) for i in ips):
                reason = "This address points to a private network and is blocked for safety."
    _host_cache[host] = (now, reason)
    if len(_host_cache) > 500:
        for k in sorted(_host_cache, key=lambda k: _host_cache[k][0])[:200]:
            _host_cache.pop(k, None)
    return reason


async def check_url(raw: str) -> str:
    """Validate a user/agent supplied navigation target. Returns the cleaned URL or raises BlockedURL."""
    url = (raw or "").strip()
    if not url:
        raise BlockedURL("Enter an address to open.")
    if url.lower() == BLANK:
        return BLANK
    if len(url) > 8192:
        raise BlockedURL("That address is too long.")
    if any(ch in url for ch in "\x00\r\n"):
        raise BlockedURL("The address contains invalid characters.")
    parts = urlsplit(url)
    scheme = parts.scheme.lower()
    if not scheme:
        url = "https://" + url
        parts = urlsplit(url)
        scheme = "https"
    if scheme not in ("http", "https"):
        raise BlockedURL(f"Only http and https addresses can be opened (not {scheme}:).")
    try:
        host = parts.hostname or ""
    except ValueError:
        host = ""
    problem = await host_problem(host)
    if problem:
        raise BlockedURL(problem)
    return url


# --------------------------------------------------------------------------- input translation (pure, unit tested)

MOD_ALT, MOD_CTRL, MOD_META, MOD_SHIFT = 1, 2, 4, 8
BUTTONS = {"left": 1, "right": 2, "middle": 4}
_VK = {
    "Backspace": 8, "Tab": 9, "Enter": 13, "Shift": 16, "Control": 17, "Alt": 18, "Pause": 19, "CapsLock": 20,
    "Escape": 27, " ": 32, "PageUp": 33, "PageDown": 34, "End": 35, "Home": 36, "ArrowLeft": 37, "ArrowUp": 38,
    "ArrowRight": 39, "ArrowDown": 40, "Insert": 45, "Delete": 46, "Meta": 91, "ContextMenu": 93,
    ";": 186, ":": 186, "=": 187, "+": 187, ",": 188, "<": 188, "-": 189, "_": 189, ".": 190, ">": 190,
    "/": 191, "?": 191, "`": 192, "~": 192, "[": 219, "{": 219, "\\": 220, "|": 220, "]": 221, "}": 221,
    "'": 222, '"': 222, "!": 49, "@": 50, "#": 51, "$": 52, "%": 53, "^": 54, "&": 55, "*": 56, "(": 57, ")": 48,
}  # fmt: skip
_COMMANDS = {
    "a": "selectAll", "c": "copy", "x": "cut", "z": "undo", "y": "redo",
}  # Ctrl+V is handled by the client (paste event) so the system clipboard text arrives as insertText


def vk_of(key: str) -> int:
    if key in _VK:
        return _VK[key]
    if len(key) == 1:
        c = key.upper()
        if "A" <= c <= "Z" or "0" <= c <= "9":
            return ord(c)
    m = re.fullmatch(r"F(\d{1,2})", key)
    if m and 1 <= int(m.group(1)) <= 12:
        return 111 + int(m.group(1))
    return 0


def _clamp(v: Any, lo: float, hi: float, default: float = 0.0) -> float:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return default
    if f != f:  # NaN
        return default
    return max(lo, min(hi, f))


def translate_mouse(msg: dict[str, Any], vw: float, vh: float, held: int = 0) -> list[dict[str, Any]]:
    """Client mouse message (coordinates normalised 0..1 to the frame) -> CDP Input.dispatchMouseEvent param list."""
    x = round(_clamp(msg.get("x"), 0, 1) * vw, 2)
    y = round(_clamp(msg.get("y"), 0, 1) * vh, 2)
    mods = int(_clamp(msg.get("mods"), 0, 15))
    button = msg.get("button") if msg.get("button") in BUTTONS else "left"
    kind = msg.get("type")
    base = {"x": x, "y": y, "modifiers": mods}
    if kind == "move":
        return [{**base, "type": "mouseMoved", "button": "none", "buttons": held}]
    if kind in ("down", "up"):
        cc = int(_clamp(msg.get("cc", 1), 1, 3, 1))
        bit = BUTTONS[button]
        buttons = held | bit if kind == "down" else held & ~bit
        return [{**base, "type": "mousePressed" if kind == "down" else "mouseReleased", "button": button, "buttons": buttons, "clickCount": cc}]
    if kind in ("click", "dblclick"):
        bit = BUTTONS[button]
        out = [{**base, "type": "mouseMoved", "button": "none", "buttons": 0}]
        for n in range(1, 3 if kind == "dblclick" else 2):
            out.append({**base, "type": "mousePressed", "button": button, "buttons": bit, "clickCount": n})
            out.append({**base, "type": "mouseReleased", "button": button, "buttons": 0, "clickCount": n})
        return out
    if kind == "wheel":
        return [{**base, "type": "mouseWheel", "button": "none", "buttons": held,
                 "deltaX": _clamp(msg.get("dx"), -5000, 5000), "deltaY": _clamp(msg.get("dy"), -5000, 5000)}]
    return []


def translate_key(msg: dict[str, Any]) -> dict[str, Any] | None:
    """Client key message -> CDP Input.dispatchKeyEvent params (None when it must be ignored)."""
    key = msg.get("key")
    if not isinstance(key, str) or not key or len(key) > 32:
        return None
    kind = msg.get("type")
    if kind not in ("down", "up"):
        return None
    mods = int(_clamp(msg.get("mods"), 0, 15))
    code = msg.get("code") if isinstance(msg.get("code"), str) else ""
    vk = vk_of(key)
    printable = len(key) == 1 and not (mods & (MOD_CTRL | MOD_META))
    p: dict[str, Any] = {"key": key, "code": code[:32], "modifiers": mods,
                         "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk}
    if kind == "up":
        p["type"] = "keyUp"
        return p
    if key == "Enter":
        p["text"] = "\r"
        p["unmodifiedText"] = "\r"
        p["type"] = "keyDown"
    elif printable:
        p["text"] = key
        p["unmodifiedText"] = key
        p["type"] = "keyDown"
    else:
        p["type"] = "rawKeyDown"
    if msg.get("repeat"):
        p["autoRepeat"] = True
    if mods & MOD_CTRL and not mods & (MOD_ALT | MOD_META) and len(key) == 1:
        low = key.lower()
        cmd = _COMMANDS.get(low)
        if low == "z" and mods & MOD_SHIFT:
            cmd = "redo"
        if cmd:
            p["commands"] = [cmd]
    return p


# --------------------------------------------------------------------------- page scripts

_DOM_INDEXER_JS = """
() => {
  const selector = ['a[href]','button','input','textarea','select','[role="button"]','[role="link"]','[role="textbox"]',
    '[role="checkbox"]','[role="menuitem"]','[contenteditable="true"]'].join(',');
  document.querySelectorAll('[data-openagent-idx]').forEach(el => el.removeAttribute('data-openagent-idx'));
  const nodes = Array.from(document.querySelectorAll(selector));
  const items = []; let idx = 0;
  for (const el of nodes) {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    el.setAttribute('data-openagent-idx', String(idx));
    const text = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().slice(0, 120);
    items.push({ index: idx, tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || '', role: el.getAttribute('role') || '',
      text, placeholder: el.getAttribute('placeholder') || '', href: el.getAttribute('href') || '',
      bbox: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) } });
    idx += 1; if (idx >= 150) break;
  }
  return { title: document.title, url: window.location.href, count: items.length, elements: items };
}
"""

_MARKDOWN_JS = """
() => {
  const title = document.title || ''; const url = window.location.href; const blocks = [];
  const nodes = document.querySelectorAll('h1, h2, h3, h4, p, li, pre, td, th, article'); const seen = new Set();
  for (const el of nodes) {
    const txt = (el.innerText || '').trim(); if (!txt || seen.has(txt)) continue; seen.add(txt);
    const tag = el.tagName.toLowerCase();
    if (tag === 'h1') blocks.push('# ' + txt); else if (tag === 'h2') blocks.push('## ' + txt);
    else if (tag === 'h3' || tag === 'h4') blocks.push('### ' + txt); else if (tag === 'li') blocks.push('- ' + txt);
    else if (tag === 'pre') blocks.push('```\\n' + txt + '\\n```'); else blocks.push(txt);
    if (blocks.length >= 250) break;
  }
  if (blocks.length === 0) blocks.push((document.body && document.body.innerText ? document.body.innerText : '').trim().slice(0, 8000));
  return `# ${title}\\nSource: ${url}\\n\\n` + blocks.join('\\n\\n');
}
"""

_HIT_JS = """
([x, y]) => {
  const el = document.elementFromPoint(x, y);
  if (!el) return {};
  const a = el.closest('a[href]'); const img = el.closest('img');
  const editable = !!el.closest('input,textarea,[contenteditable=""],[contenteditable="true"]');
  return { link: a ? a.href : '', link_text: a ? (a.innerText || '').trim().slice(0, 80) : '',
           image: img ? (img.currentSrc || img.src) : '', editable, selection: String(window.getSelection() || '').slice(0, 4000) };
}
"""

_CURSOR_JS = """
([x, y]) => {
  const el = document.elementFromPoint(x, y);
  if (!el) return 'default';
  const c = getComputedStyle(el).cursor;
  if (c && c !== 'auto') return c;
  if (el.closest('a[href],button,summary,select,[role="button"],[role="link"]')) return 'pointer';
  if (el.closest('input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]),textarea,[contenteditable=""],[contenteditable="true"]')) return 'text';
  return 'default';
}
"""

_FAVICON_JS = """
() => {
  const l = document.querySelector('link[rel~="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]');
  return l && l.href ? l.href : '';
}
"""

_FIND_JS = """
([text, forward, matchCase]) => {
  if (!text) { window.getSelection().removeAllRanges(); return { found: false, count: 0 }; }
  const body = document.body ? document.body.innerText : '';
  const hay = matchCase ? body : body.toLowerCase(); const needle = matchCase ? text : text.toLowerCase();
  let count = 0, i = 0; while ((i = hay.indexOf(needle, i)) !== -1 && count < 9999) { count++; i += needle.length || 1; }
  const found = window.find(text, matchCase, !forward, true, false, false, false);
  return { found, count };
}
"""

_BAD_NET = {
    "ERR_NAME_NOT_RESOLVED": "The site's address could not be found. Check the spelling or your internet connection.",
    "ERR_INTERNET_DISCONNECTED": "You are offline. Check your internet connection and try again.",
    "ERR_CONNECTION_REFUSED": "The site refused the connection.",
    "ERR_CONNECTION_RESET": "The connection was reset while loading the page.",
    "ERR_CONNECTION_TIMED_OUT": "The site took too long to respond.",
    "ERR_TIMED_OUT": "The site took too long to respond.",
    "ERR_CERT": "The site's security certificate is not trusted, so the page was not opened.",
    "ERR_SSL": "A secure connection to the site could not be made.",
    "ERR_TOO_MANY_REDIRECTS": "The site redirected too many times.",
    "ERR_BLOCKED_BY_CLIENT": "This address is blocked for safety.",
    "ERR_ABORTED": "",
}  # fmt: skip


def friendly_net_error(message: str) -> str:
    m = re.search(r"net::(ERR_[A-Z_]+)", message or "")
    code = m.group(1) if m else ""
    for k, v in _BAD_NET.items():
        if code.startswith(k):
            return v
    if "Timeout" in (message or "") or "timeout" in (message or ""):
        return "The page took too long to load. Try again."
    return f"The page could not be loaded ({code or 'unknown error'})."


_EXPLICIT_SCHEME = r"^(file|javascript|vbscript|data|chrome|chrome-extension|chrome-untrusted|devtools|view-source|about|ftp|blob|ws|wss|edge|intent):"


def search_url(q: str) -> str:
    return "https://www.bing.com/search?q=" + quote(q)


def smart_target(raw: str) -> str:
    """Address-bar parsing: URL, bare domain or search words (Bing)."""
    t = (raw or "").strip()
    if not t:
        return ""
    if re.match(r"^https?://", t, re.I):
        return t
    if " " not in t and re.match(_EXPLICIT_SCHEME, t, re.I):
        return t  # file:, javascript:, chrome: ... are passed through so the URL policy refuses them visibly
    if " " not in t and re.match(r"^([\w-]+\.)+[a-z]{2,}(:\d+)?(/\S*)?(\?\S*)?(#\S*)?$", t, re.I):
        return "https://" + t
    if " " not in t and re.match(r"^\d{1,3}(\.\d{1,3}){3}(:\d+)?(/\S*)?$", t):
        return "https://" + t
    return search_url(t)


async def favicon_for(page_url: str, declared: str) -> str:
    """Favicon URL safe for the UI to load: http(s) on a public host, or a small data:image; else /favicon.ico."""
    fav = declared or ""
    if fav.startswith("data:image/") and len(fav) <= 20_000:
        return fav
    parts = urlsplit(page_url)
    if not fav.startswith(("http://", "https://")):
        if parts.scheme not in ("http", "https"):
            return ""
        fav = f"{parts.scheme}://{parts.netloc}/favicon.ico"
    try:
        host = urlsplit(fav).hostname or ""
    except ValueError:
        return ""
    return "" if await host_problem(host) else fav[:2000]


# --------------------------------------------------------------------------- tabs / session


class Tab:
    def __init__(self, tid: int, page: Any) -> None:
        self.id = tid
        self.page = page
        self.cdp: Any = None
        self.url = BLANK
        self.title = ""
        self.loading = False
        self.favicon = ""
        self.can_back = False
        self.can_forward = False
        self.zoom = 1.0
        self.error: dict[str, Any] | None = None
        self.crashed = False
        self.requested = ""
        self.last_frame: bytes | None = None
        self.screencasting = False

    def info(self, active: bool) -> dict[str, Any]:
        return {"id": self.id, "url": self.url, "title": self.title, "loading": self.loading, "favicon": self.favicon,
                "active": active, "can_back": self.can_back, "can_forward": self.can_forward, "zoom": self.zoom,
                "error": self.error, "crashed": self.crashed}


class Client:
    """One connected UI. Holds the flow-control state for screencast frames."""

    def __init__(self, ws: WebSocket | None = None) -> None:
        self.ws = ws
        self.ready = asyncio.Event()  # set when the client acked the previous frame
        self.ready.set()
        self.wake = asyncio.Event()
        self.queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=200)
        self.alive = True


class BrowserSession:
    def __init__(self) -> None:
        self.pw: Any = None
        self.ctx: Any = None
        self.tabs: dict[int, Tab] = {}
        self.order: list[int] = []
        self.active: int | None = None
        self._next_id = 1
        self.clients: set[Client] = set()
        self._start_lock = asyncio.Lock()
        self.kernel: Any = None
        self.vw, self.vh, self.dpr = 1280, 720, 1.0
        self.held = 0
        self.latest: bytes | None = None
        self.downloads: list[dict[str, Any]] = []
        self.pending_dialogs: dict[str, tuple[Any, asyncio.Future[Any]]] = {}
        self.ua_info: dict[str, str] = {}
        self.fatal = ""
        self._cursor_at = 0.0
        self._cursor_last = "default"
        self._pump_task: asyncio.Task[None] | None = None
        self._frame_seq = 0

    # ------------------------------------------------------------------ lifecycle

    @property
    def started(self) -> bool:
        return self.ctx is not None

    async def ensure(self) -> None:
        if self.ctx is not None:
            return
        async with self._start_lock:
            if self.ctx is not None:
                return
            await self._launch()

    async def _launch(self) -> None:
        try:
            from playwright.async_api import async_playwright
        except ImportError as exc:  # pragma: no cover
            self.fatal = "The browser engine (Playwright) is not installed. Run: pip install playwright"
            raise RuntimeError(self.fatal) from exc
        PROFILE_DIR.mkdir(parents=True, exist_ok=True)
        with contextlib.suppress(OSError):
            os.chmod(PROFILE_DIR, 0o700)
        # a stale lock from a crashed process would otherwise prevent a second launch
        for stale in ("SingletonLock", "SingletonCookie", "SingletonSocket"):
            with contextlib.suppress(OSError):
                if os.path.islink(PROFILE_DIR / stale) or (PROFILE_DIR / stale).exists():
                    target = os.readlink(PROFILE_DIR / stale) if os.path.islink(PROFILE_DIR / stale) else ""
                    pid = target.rsplit("-", 1)[-1]
                    if not pid.isdigit() or not Path(f"/proc/{pid}").exists():
                        (PROFILE_DIR / stale).unlink()
        self.pw = await async_playwright().start()
        args = [
            "--no-sandbox", "--disable-blink-features=AutomationControlled", "--deny-permission-prompts",
            "--disable-features=Translate,MediaRouter", "--no-first-run", "--no-default-browser-check", "--hide-scrollbars=false",
        ]
        opts: dict[str, Any] = {"headless": True, "args": args, "no_viewport": True, "accept_downloads": True,
                                "permissions": [], "locale": "en-US", "service_workers": "block"}
        last: Exception | None = None
        for extra in ({}, {"channel": "chrome"}):
            try:
                self.ctx = await self.pw.chromium.launch_persistent_context(str(PROFILE_DIR), **opts, **extra)
                break
            except Exception as exc:  # noqa: BLE001
                last = exc
                logger.warning("browser launch failed (%s): %s", extra or "bundled chromium", str(exc)[:200])
        if self.ctx is None:
            self.fatal = "The browser engine could not start. Install it with: .venv/bin/python -m playwright install chromium"
            with contextlib.suppress(Exception):
                await self.pw.stop()
            self.pw = None
            raise RuntimeError(self.fatal) from last
        self.fatal = ""
        self.ctx.on("page", lambda p: asyncio.ensure_future(self._on_new_page(p)))
        self.ctx.on("close", lambda *_: asyncio.ensure_future(self._on_ctx_closed()))
        await self.ctx.route("**/*", self._route)
        pages = list(self.ctx.pages)
        # first page: discover the real UA once and strip the "Headless" marker
        first = pages[0] if pages else await self.ctx.new_page()
        with contextlib.suppress(Exception):
            ua = await first.evaluate("navigator.userAgent")
            self._set_ua_info(ua)
        for p in list(self.ctx.pages):
            if p not in [t.page for t in self.tabs.values()]:
                await self._adopt(p)
        if self.active is None and self.order:
            self.active = self.order[0]
        self._pump_task = asyncio.create_task(self._pump())
        await self._activate_screencast()
        self.broadcast_state()

    def _set_ua_info(self, ua: str) -> None:
        ua = ua.replace("HeadlessChrome", "Chrome")
        m = re.search(r"Chrome/(\d+)\.", ua)
        major = m.group(1) if m else FALLBACK_UA_MAJOR
        full = re.search(r"Chrome/([\d.]+)", ua)
        self.ua_info = {"ua": ua, "major": major, "full": full.group(1) if full else f"{major}.0.0.0"}

    async def _on_ctx_closed(self) -> None:
        logger.warning("browser context closed")
        self.ctx = None
        self.tabs.clear()
        self.order.clear()
        self.active = None
        if self._pump_task:
            self._pump_task.cancel()
        with contextlib.suppress(Exception):
            if self.pw:
                await self.pw.stop()
        self.pw = None
        self.broadcast({"t": "state", **self.state()})

    async def stop(self) -> None:
        if self._pump_task:
            self._pump_task.cancel()
        ctx, pw = self.ctx, self.pw
        self.ctx = None
        self.pw = None
        with contextlib.suppress(Exception):
            if ctx:
                await asyncio.wait_for(ctx.close(), 5)
        with contextlib.suppress(Exception):
            if pw:
                await asyncio.wait_for(pw.stop(), 5)
        self.tabs.clear()
        self.order.clear()
        self.active = None

    # ------------------------------------------------------------------ network policy

    async def _route(self, route: Any) -> None:
        req = route.request
        url = req.url
        scheme = urlsplit(url).scheme.lower()
        if scheme not in ("http", "https"):
            # data:/blob:/about: are page-local; file:/chrome:/ftp: etc. are never fetched
            if scheme in ("data", "blob", "about", "ws", "wss"):
                await route.continue_()
            else:
                await route.abort("blockedbyclient")
            return
        try:
            host = urlsplit(url).hostname or ""
        except ValueError:
            host = ""
        problem = await host_problem(host)
        if problem:
            await route.abort("blockedbyclient")
            if req.resource_type == "document" and req.frame == req.frame.page.main_frame:
                tab = self._tab_of(req.frame.page)
                if tab:
                    tab.error = {"kind": "blocked", "message": problem, "url": url}
                    tab.requested = url
                    tab.loading = False
                    self.broadcast_state()
            return
        await route.continue_()

    # ------------------------------------------------------------------ tabs

    def _tab_of(self, page: Any) -> Tab | None:
        for t in self.tabs.values():
            if t.page is page:
                return t
        return None

    async def _on_new_page(self, page: Any) -> None:
        if self._tab_of(page):
            return
        if len(self.tabs) >= MAX_TABS:
            with contextlib.suppress(Exception):
                await page.close()
            self.broadcast({"t": "notice", "level": "warning", "message": f"Tab limit reached ({MAX_TABS}). Close a tab to open another."})
            return
        tab = await self._adopt(page)
        # popups / target=_blank links open in the foreground like a normal browser
        await self.select(tab.id)

    async def _adopt(self, page: Any) -> Tab:
        tab = Tab(self._next_id, page)
        self._next_id += 1
        self.tabs[tab.id] = tab
        self.order.append(tab.id)
        tab.url = page.url or BLANK
        try:
            tab.cdp = await self.ctx.new_cdp_session(page)
            await self._apply_ua(tab)
            await self._apply_metrics(tab)
            tab.cdp.on("Page.screencastFrame", lambda ev, t=tab: asyncio.ensure_future(self._on_frame(t, ev)))
        except Exception as exc:  # noqa: BLE001
            logger.warning("tab setup failed: %s", exc)
        page.on("framenavigated", lambda f, t=tab: asyncio.ensure_future(self._on_navigated(t, f)))
        page.on("domcontentloaded", lambda *_a, t=tab: asyncio.ensure_future(self._refresh_meta(t)))
        page.on("load", lambda *_a, t=tab: asyncio.ensure_future(self._on_load(t)))
        page.on("close", lambda *_a, t=tab: asyncio.ensure_future(self._on_closed(t)))
        page.on("crash", lambda *_a, t=tab: self._on_crash(t))
        page.on("dialog", lambda d, t=tab: asyncio.ensure_future(self._on_dialog(t, d)))
        page.on("download", lambda d, t=tab: asyncio.ensure_future(self._on_download(t, d)))
        page.on("filechooser", lambda fc, t=tab: asyncio.ensure_future(self._on_filechooser(t, fc)))
        page.on("request", lambda r, t=tab: self._on_request(t, r))
        self.broadcast_state()
        return tab

    def _on_request(self, tab: Tab, req: Any) -> None:
        with contextlib.suppress(Exception):
            if req.is_navigation_request() and req.frame == tab.page.main_frame:
                tab.loading = True
                tab.error = None
                tab.crashed = False
                self.broadcast_state()

    async def _apply_ua(self, tab: Tab) -> None:
        info = self.ua_info
        if not info or tab.cdp is None:
            return
        major = info["major"]
        await tab.cdp.send("Emulation.setUserAgentOverride", {
            "userAgent": info["ua"], "acceptLanguage": "en-US,en", "platform": "Linux x86_64",
            "userAgentMetadata": {
                "brands": [{"brand": "Chromium", "version": major}, {"brand": "Google Chrome", "version": major},
                           {"brand": "Not.A/Brand", "version": "24"}],
                "fullVersionList": [{"brand": "Chromium", "version": info["full"]}, {"brand": "Google Chrome", "version": info["full"]},
                                    {"brand": "Not.A/Brand", "version": "24.0.0.0"}],
                "fullVersion": info["full"], "platform": "Linux", "platformVersion": "6.8.0", "architecture": "x86",
                "model": "", "mobile": False, "bitness": "64", "wow64": False,
            },
        })

    def css_viewport(self, tab: Tab) -> tuple[int, int]:
        z = tab.zoom or 1.0
        return max(120, round(self.vw / z)), max(80, round(self.vh / z))

    async def _apply_metrics(self, tab: Tab) -> None:
        if tab.cdp is None:
            return
        w, h = self.css_viewport(tab)
        await tab.cdp.send("Emulation.setDeviceMetricsOverride", {
            "width": w, "height": h, "deviceScaleFactor": self.dpr * (tab.zoom or 1.0), "mobile": False,
        })

    async def new_tab(self, url: str | None = None) -> Tab:
        await self.ensure()
        if len(self.tabs) >= MAX_TABS:
            raise HTTPException(409, f"Tab limit reached ({MAX_TABS}). Close a tab first.")
        target = await check_url(url) if url else None
        page = await self.ctx.new_page()  # fires ctx "page" -> _on_new_page adopts + activates
        for _ in range(50):
            tab = self._tab_of(page)
            if tab:
                break
            await asyncio.sleep(0.02)
        else:
            tab = await self._adopt(page)
            await self.select(tab.id)
        if target:
            asyncio.ensure_future(self._goto(tab, target))
        return tab

    async def select(self, tid: int) -> None:
        tab = self.tabs.get(tid)
        if not tab:
            raise HTTPException(404, "No such tab")
        if self.active is not None and self.active != tid and self.active in self.tabs:
            await self._stop_screencast(self.tabs[self.active])
        self.active = tid
        with contextlib.suppress(Exception):
            await tab.page.bring_to_front()
        await self._apply_metrics(tab)
        self.latest = tab.last_frame
        await self._activate_screencast()
        self.broadcast_state()
        for c in list(self.clients):
            c.wake.set()

    async def close_tab(self, tid: int) -> None:
        tab = self.tabs.get(tid)
        if not tab:
            raise HTTPException(404, "No such tab")
        with contextlib.suppress(Exception):
            await tab.page.close()
        await self._on_closed(tab)

    async def _on_closed(self, tab: Tab) -> None:
        if tab.id not in self.tabs:
            return
        idx = self.order.index(tab.id)
        self.tabs.pop(tab.id, None)
        self.order.remove(tab.id)
        if self.active == tab.id:
            self.active = None
            if self.order:
                await self.select(self.order[min(idx, len(self.order) - 1)])
            elif self.ctx is not None:
                with contextlib.suppress(Exception):
                    await self.new_tab()  # a browser always keeps one tab
        self.broadcast_state()

    def _on_crash(self, tab: Tab) -> None:
        tab.crashed = True
        tab.loading = False
        self.broadcast_state()

    @property
    def tab(self) -> Tab | None:
        return self.tabs.get(self.active) if self.active is not None else None

    async def active_tab(self) -> Tab:
        await self.ensure()
        t = self.tab
        if t is None:
            t = await self.new_tab()
        return t

    # ------------------------------------------------------------------ navigation + metadata

    async def _goto(self, tab: Tab, url: str, wait: str = "domcontentloaded") -> dict[str, Any]:
        tab.requested = url
        tab.error = None
        tab.crashed = False
        tab.loading = True
        tab.url = url
        self.broadcast_state()
        status = None
        try:
            resp = await tab.page.goto(url, wait_until=wait, timeout=NAV_TIMEOUT_MS)
            status = resp.status if resp else None
        except Exception as exc:  # noqa: BLE001
            msg = str(exc)
            if "net::ERR_ABORTED" in msg or "interrupted by another navigation" in msg or "Download is starting" in msg:
                tab.loading = False
            elif not (tab.error and tab.error.get("kind") == "blocked"):
                tab.error = {"kind": "network", "message": friendly_net_error(msg), "url": url}
        tab.loading = False
        await self._refresh_meta(tab)
        self.broadcast_state()
        return {"url": tab.url, "title": tab.title, "status": status, **({"error": tab.error["message"]} if tab.error else {})}

    async def navigate(self, raw: str, wait: str = "domcontentloaded") -> dict[str, Any]:
        url = await check_url(raw)
        tab = await self.active_tab()
        return await self._goto(tab, url, wait)

    async def _on_navigated(self, tab: Tab, frame: Any) -> None:
        if frame != tab.page.main_frame:
            return
        url = frame.url
        if url.startswith("chrome-error:"):
            tab.url = tab.requested or tab.url
            if not tab.error:
                tab.error = {"kind": "network", "message": "The page could not be loaded.", "url": tab.url}
        else:
            tab.url = url or BLANK
            if not url.startswith("chrome-error:") and tab.error and tab.error.get("kind") == "network":
                tab.error = None
        await self._history_state(tab)
        self.broadcast_state()

    async def _on_load(self, tab: Tab) -> None:
        tab.loading = False
        await self._refresh_meta(tab)
        self.broadcast_state()

    async def _history_state(self, tab: Tab) -> None:
        if tab.cdp is None:
            return
        with contextlib.suppress(Exception):
            h = await tab.cdp.send("Page.getNavigationHistory")
            idx, entries = h["currentIndex"], h["entries"]
            tab.can_back = idx > 0
            tab.can_forward = idx < len(entries) - 1

    async def _refresh_meta(self, tab: Tab) -> None:
        if tab.page.is_closed():
            return
        with contextlib.suppress(Exception):
            if not tab.url.startswith("chrome-error:"):
                tab.title = (await tab.page.title()) or ""
        if tab.error and tab.error.get("kind") in ("network", "blocked"):
            tab.title = "Can't open this page" if tab.error["kind"] == "network" else "Blocked"
            tab.favicon = ""
        elif tab.url and tab.url != BLANK:
            with contextlib.suppress(Exception):
                fav = await asyncio.wait_for(tab.page.evaluate(_FAVICON_JS), 2)
                tab.favicon = await favicon_for(tab.url, fav)
        else:
            tab.favicon = ""
        await self._history_state(tab)
        self.broadcast_state()

    async def history(self, action: str) -> dict[str, Any]:
        tab = await self.active_tab()
        a = action.strip().lower()
        try:
            if a == "back":
                await tab.page.go_back(wait_until="domcontentloaded", timeout=15000)
            elif a == "forward":
                await tab.page.go_forward(wait_until="domcontentloaded", timeout=15000)
            elif a == "reload":
                if tab.error and tab.requested:
                    return await self._goto(tab, tab.requested)
                await tab.page.reload(wait_until="domcontentloaded", timeout=20000)
            elif a == "stop":
                with contextlib.suppress(Exception):
                    await tab.cdp.send("Page.stopLoading")
                tab.loading = False
            else:
                raise HTTPException(400, "action must be back, forward, reload or stop")
        except HTTPException:
            raise
        except Exception as exc:  # noqa: BLE001
            return {"status": "noop", "action": a, "error": str(exc)[:160], "url": tab.url}
        await self._refresh_meta(tab)
        return {"status": a, "url": tab.url, "title": tab.title}

    async def set_zoom(self, level: float) -> None:
        tab = await self.active_tab()
        tab.zoom = max(0.25, min(5.0, round(level, 2)))
        await self._apply_metrics(tab)
        self.broadcast_state()

    async def resize(self, w: float, h: float, dpr: float) -> None:
        self.vw = int(_clamp(w, 160, 4096, 1280))
        self.vh = int(_clamp(h, 120, 4096, 720))
        self.dpr = _clamp(dpr, 1, 2, 1.0)
        if not self.started:
            return
        for t in self.tabs.values():
            with contextlib.suppress(Exception):
                await self._apply_metrics(t)
        # restart the screencast so the frame size matches the new size
        t = self.tab
        if t:
            await self._stop_screencast(t)
            await self._activate_screencast()

    # ------------------------------------------------------------------ screencast + flow control

    async def _activate_screencast(self) -> None:
        t = self.tab
        if not t or t.cdp is None or t.screencasting:
            return
        t.screencasting = True
        try:
            await t.cdp.send("Page.startScreencast", {
                "format": "jpeg", "quality": 72, "maxWidth": int(self.vw * self.dpr), "maxHeight": int(self.vh * self.dpr),
                "everyNthFrame": 1,
            })
        except Exception as exc:  # noqa: BLE001
            t.screencasting = False
            logger.warning("startScreencast failed: %s", exc)

    async def _stop_screencast(self, t: Tab) -> None:
        if t.cdp is None or not t.screencasting:
            return
        t.screencasting = False
        with contextlib.suppress(Exception):
            await t.cdp.send("Page.stopScreencast")

    async def _on_frame(self, tab: Tab, ev: dict[str, Any]) -> None:
        with contextlib.suppress(Exception):
            await tab.cdp.send("Page.screencastFrameAck", {"sessionId": ev["sessionId"]})
        data = base64.b64decode(ev["data"])
        tab.last_frame = data
        if tab.id == self.active:
            self.latest = data
            self._frame_seq += 1
            for c in self.clients:
                c.wake.set()

    async def _pump(self) -> None:
        """Fan latest frame out to every client, honouring each client's ack and the FPS cap."""
        sent: dict[int, int] = {}
        while True:
            await asyncio.sleep(MIN_FRAME_GAP)
            frame, seq = self.latest, self._frame_seq
            if frame is None:
                continue
            for c in list(self.clients):
                if not c.alive or not c.ready.is_set() or c.ws is None:
                    continue
                if sent.get(id(c)) == seq and not c.wake.is_set():
                    continue
                c.wake.clear()
                sent[id(c)] = seq
                c.ready.clear()
                try:
                    await asyncio.wait_for(c.ws.send_bytes(frame), 5)
                except Exception:  # noqa: BLE001
                    c.alive = False
            if len(sent) > 50:
                sent = {k: v for k, v in sent.items() if k in {id(c) for c in self.clients}}

    # ------------------------------------------------------------------ events

    def state(self) -> dict[str, Any]:
        t = self.tab
        return {
            "started": self.started, "fatal": self.fatal, "active": self.active,
            "tabs": [self.tabs[i].info(i == self.active) for i in self.order if i in self.tabs],
            "url": t.url if t else "", "title": t.title if t else "", "loading": t.loading if t else False,
            "can_back": t.can_back if t else False, "can_forward": t.can_forward if t else False,
            "zoom": t.zoom if t else 1.0, "error": t.error if t else None, "crashed": t.crashed if t else False,
            "viewport": {"w": self.vw, "h": self.vh, "dpr": self.dpr}, "max_tabs": MAX_TABS,
        }

    def broadcast(self, ev: dict[str, Any]) -> None:
        for c in list(self.clients):
            try:
                c.queue.put_nowait(ev)
            except asyncio.QueueFull:
                with contextlib.suppress(asyncio.QueueEmpty):
                    c.queue.get_nowait()
                with contextlib.suppress(asyncio.QueueFull):
                    c.queue.put_nowait(ev)

    def broadcast_state(self) -> None:
        self.broadcast({"t": "state", **self.state()})

    # ------------------------------------------------------------------ dialogs, downloads, file choosers

    async def _on_dialog(self, tab: Tab, dialog: Any) -> None:
        kind = dialog.type
        msg = (dialog.message or "")[:500]
        if kind == "alert" or not self.clients:
            self.broadcast({"t": "notice", "level": "info", "message": f"{urlsplit(tab.url).netloc or 'Page'} says: {msg}"})
            if kind == "alert":
                await dialog.accept()
            else:
                await dialog.dismiss()
            return
        did = f"d{int(time.time() * 1000)}"
        fut: asyncio.Future[Any] = asyncio.get_running_loop().create_future()
        self.pending_dialogs[did] = (dialog, fut)
        self.broadcast({"t": "dialog", "id": did, "kind": kind, "message": msg, "default": dialog.default_value or "",
                        "host": urlsplit(tab.url).netloc})
        try:
            accept, text = await asyncio.wait_for(fut, 25)
        except TimeoutError:
            accept, text = False, None
        self.pending_dialogs.pop(did, None)
        with contextlib.suppress(Exception):
            if accept:
                await dialog.accept(text) if kind == "prompt" and text is not None else await dialog.accept()
            else:
                await dialog.dismiss()

    async def _on_filechooser(self, tab: Tab, fc: Any) -> None:
        self.broadcast({"t": "notice", "level": "warning", "message": "Uploading files from this browser is not supported yet."})

    async def _on_download(self, tab: Tab, dl: Any) -> None:
        from brain.osd import fs as osfs

        entry: dict[str, Any] = {"id": f"dl{int(time.time() * 1000)}", "name": "", "path": "", "state": "progress", "url": dl.url, "error": ""}
        try:
            name = re.sub(r"[^\w.\- ()\[\]]+", "_", dl.suggested_filename or "download").strip(" .") or "download"
            entry["name"] = name
            self.downloads.insert(0, entry)
            del self.downloads[MAX_DOWNLOADS_LISTED:]
            self.broadcast({"t": "download", **entry})
            kernel = self.kernel
            dest_dir = Path.home() / "Downloads"
            dest_dir.mkdir(parents=True, exist_ok=True)
            target = osfs.resolve_path(kernel, str(dest_dir / name), follow_leaf=False) if kernel else str(dest_dir / name)
            target = osfs._unique(target, suffix=" (1)")
            await dl.save_as(target)
            entry.update(state="done", path=target, name=os.path.basename(target))
            if kernel:
                from brain.osd.notifications import push_notification

                await push_notification(kernel, "Download complete", os.path.basename(target), app="browser", level="success")
                await audit(kernel, "browser.download", "allowed", reason=os.path.basename(target), args={"url": dl.url[:300]}, tier=1)
        except Exception as exc:  # noqa: BLE001
            entry.update(state="failed", error=str(exc)[:200] or "Download failed")
            self.broadcast({"t": "notice", "level": "error", "message": f"Download failed: {entry['error']}"})
        self.broadcast({"t": "download", **entry})

    # ------------------------------------------------------------------ input

    async def mouse(self, msg: dict[str, Any]) -> None:
        tab = self.tab
        if not tab or tab.cdp is None:
            return
        w, h = self.css_viewport(tab)
        for p in translate_mouse(msg, w, h, self.held):
            self.held = int(p.get("buttons", self.held)) if p["type"] != "mouseMoved" else self.held
            with contextlib.suppress(Exception):
                await tab.cdp.send("Input.dispatchMouseEvent", p)
        if msg.get("type") == "move" and time.monotonic() - self._cursor_at > 0.09:
            self._cursor_at = time.monotonic()
            asyncio.ensure_future(self._update_cursor(tab, msg))

    async def _update_cursor(self, tab: Tab, msg: dict[str, Any]) -> None:
        w, h = self.css_viewport(tab)
        try:
            cur = await asyncio.wait_for(tab.page.evaluate(_CURSOR_JS, [_clamp(msg.get("x"), 0, 1) * w, _clamp(msg.get("y"), 0, 1) * h]), 1.0)
        except Exception:  # noqa: BLE001
            return
        if cur != self._cursor_last:
            self._cursor_last = cur
            self.broadcast({"t": "cursor", "cursor": str(cur)[:32]})

    async def key(self, msg: dict[str, Any]) -> None:
        tab = self.tab
        p = translate_key(msg)
        if not tab or tab.cdp is None or p is None:
            return
        with contextlib.suppress(Exception):
            await tab.cdp.send("Input.dispatchKeyEvent", p)
        if p["type"] == "keyUp" and msg.get("mods", 0) & MOD_CTRL and str(msg.get("key", "")).lower() in ("c", "x"):
            with contextlib.suppress(Exception):
                sel = await tab.page.evaluate("String(window.getSelection() || '')")
                if sel:
                    self.broadcast({"t": "copied", "text": sel[:100_000]})

    async def insert_text(self, text: str) -> None:
        tab = self.tab
        if tab and tab.cdp is not None and text:
            with contextlib.suppress(Exception):
                await tab.cdp.send("Input.insertText", {"text": text[:100_000]})

    async def hit_test(self, msg: dict[str, Any]) -> dict[str, Any]:
        tab = self.tab
        if not tab:
            return {}
        w, h = self.css_viewport(tab)
        with contextlib.suppress(Exception):
            return await asyncio.wait_for(tab.page.evaluate(_HIT_JS, [_clamp(msg.get("x"), 0, 1) * w, _clamp(msg.get("y"), 0, 1) * h]), 2)
        return {}

    async def find(self, text: str, forward: bool = True, match_case: bool = False) -> dict[str, Any]:
        tab = await self.active_tab()
        with contextlib.suppress(Exception):
            return await tab.page.evaluate(_FIND_JS, [text[:200], forward, match_case])
        return {"found": False, "count": 0}

    # ------------------------------------------------------------------ agent-facing operations

    async def elements(self) -> dict[str, Any]:
        tab = await self.active_tab()
        return await tab.page.evaluate(_DOM_INDEXER_JS)

    async def _locator(self, tab: Tab, index: int) -> Any:
        loc = tab.page.locator(f'[data-openagent-idx="{int(index)}"]')
        if await loc.count() == 0:
            await tab.page.evaluate(_DOM_INDEXER_JS)
            if await loc.count() == 0:
                raise HTTPException(404, f"Element {index} was not found on the current page. Re-read the page elements and try again.")
        return loc.first

    async def click_index(self, index: int) -> dict[str, Any]:
        tab = await self.active_tab()
        loc = await self._locator(tab, index)
        await loc.click(timeout=10000)
        await asyncio.sleep(0.3)
        tab = self.tab or tab
        return {"status": "clicked", "index": index, "url": tab.page.url or tab.url, "title": await self._title(tab)}

    async def fill_index(self, index: int, text: str, press_enter: bool = False) -> dict[str, Any]:
        tab = await self.active_tab()
        loc = await self._locator(tab, index)
        await loc.fill(text, timeout=10000)
        if press_enter:
            await loc.press("Enter")
            await asyncio.sleep(0.3)
        return {"status": "filled", "index": index, "length": len(text)}

    async def _title(self, tab: Tab) -> str:
        with contextlib.suppress(Exception):
            return await tab.page.title()
        return tab.title

    async def scroll(self, direction: str = "down", pixels: int = 550) -> dict[str, Any]:
        tab = await self.active_tab()
        d = direction.strip().lower()
        px = max(1, min(abs(int(pixels)), 20000))
        if d == "top":
            await tab.page.evaluate("window.scrollTo({ top: 0 })")
        elif d == "bottom":
            await tab.page.evaluate("window.scrollTo({ top: document.documentElement.scrollHeight })")
        elif d in ("up", "down", "left", "right"):
            w, h = self.css_viewport(tab)
            dy = -px if d == "up" else px if d == "down" else 0
            dx = -px if d == "left" else px if d == "right" else 0
            await tab.cdp.send("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": w / 2, "y": h / 2, "deltaX": dx, "deltaY": dy})
        else:
            raise HTTPException(400, "direction must be up, down, left, right, top or bottom")
        await asyncio.sleep(0.25)
        return {"status": "scrolled", "direction": d, "url": tab.url}

    async def markdown(self) -> dict[str, Any]:
        tab = await self.active_tab()
        md = str(await tab.page.evaluate(_MARKDOWN_JS))[:MAX_MARKDOWN_CHARS]
        return {"url": tab.url, "title": tab.title, "markdown": md}

    async def screenshot(self, full_page: bool = False, fmt: str = "png") -> bytes:
        tab = await self.active_tab()
        if fmt == "jpeg":
            return await tab.page.screenshot(type="jpeg", quality=70, full_page=full_page)
        return await tab.page.screenshot(type="png", full_page=full_page)

    def tab_list(self) -> list[dict[str, Any]]:
        return [{"index": n, "id": i, "url": self.tabs[i].url, "title": self.tabs[i].title, "active": i == self.active}
                for n, i in enumerate(self.order) if i in self.tabs]

    async def tabs_action(self, action: str, index: int | None, url: str | None) -> dict[str, Any]:
        await self.ensure()
        a = action.strip().lower()
        if a == "list":
            return {"tabs": self.tab_list()}
        if a == "new":
            t = await self.new_tab(url)
            return {"status": "created", "index": self.order.index(t.id), "url": t.url}
        if index is None or not 0 <= index < len(self.order):
            raise HTTPException(400, f"Invalid tab action '{action}' or index {index}")
        tid = self.order[index]
        if a == "switch":
            await self.select(tid)
            return {"status": "switched", "index": index, "url": self.tabs[tid].url}
        if a == "close":
            await self.close_tab(tid)
            return {"status": "closed", "remaining": len(self.tabs)}
        raise HTTPException(400, f"Invalid tab action '{action}' or index {index}")


SESSION = BrowserSession()


# --------------------------------------------------------------------------- REST


def _blocked(exc: BlockedURL) -> HTTPException:
    return HTTPException(400, f"Blocked: {exc}")


async def _guard(coro: Any) -> Any:
    try:
        return await coro
    except BlockedURL as exc:
        raise _blocked(exc) from exc
    except HTTPException:
        raise
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from exc


class NavigateBody(BaseModel):
    url: str = Field(min_length=1, max_length=8192)
    wait_until: str = "domcontentloaded"


class ScrollBody(BaseModel):
    direction: str = "down"
    pixels: int = Field(550, ge=1, le=20000)


class IndexBody(BaseModel):
    index: int = Field(ge=0, le=100000)


class FillBody(IndexBody):
    text: str = Field(max_length=20000)
    press_enter: bool = False


class HistoryBody(BaseModel):
    action: str = "back"


class TabsBody(BaseModel):
    action: str = "list"
    index: int | None = None
    url: str | None = None


def _bind(request: Request) -> None:
    SESSION.kernel = request.app.state.kernel


@router.get("/state")
async def get_state(request: Request) -> dict[str, Any]:
    _bind(request)
    return SESSION.state()


@router.post("/navigate")
async def rest_navigate(body: NavigateBody, request: Request) -> dict[str, Any]:
    _bind(request)
    wait = body.wait_until if body.wait_until in ("commit", "domcontentloaded", "load", "networkidle") else "domcontentloaded"
    target = smart_target(body.url) or body.url
    return await _guard(SESSION.navigate(target, wait))


@router.post("/scroll")
async def rest_scroll(body: ScrollBody, request: Request) -> dict[str, Any]:
    _bind(request)
    return await _guard(SESSION.scroll(body.direction, body.pixels))


@router.get("/elements")
async def rest_elements(request: Request) -> dict[str, Any]:
    _bind(request)
    return await _guard(SESSION.elements())


@router.post("/click_index")
async def rest_click(body: IndexBody, request: Request) -> dict[str, Any]:
    _bind(request)
    return await _guard(SESSION.click_index(body.index))


@router.post("/fill_index")
async def rest_fill(body: FillBody, request: Request) -> dict[str, Any]:
    _bind(request)
    return await _guard(SESSION.fill_index(body.index, body.text, body.press_enter))


@router.post("/history")
async def rest_history(body: HistoryBody, request: Request) -> dict[str, Any]:
    _bind(request)
    return await _guard(SESSION.history(body.action))


@router.post("/tabs")
async def rest_tabs(body: TabsBody, request: Request) -> dict[str, Any]:
    _bind(request)
    return await _guard(SESSION.tabs_action(body.action, body.index, body.url))


@router.get("/tabs")
async def rest_tabs_list(request: Request) -> dict[str, Any]:
    _bind(request)
    return await _guard(SESSION.tabs_action("list", None, None))


@router.get("/text")
async def rest_text(request: Request) -> dict[str, Any]:
    _bind(request)
    return await _guard(SESSION.markdown())


@router.get("/screenshot")
async def rest_screenshot(request: Request, full_page: bool = False, format: str = Query("png", pattern="^(png|jpeg)$")) -> Response:
    _bind(request)
    data = await _guard(SESSION.screenshot(full_page, format))
    return Response(content=data, media_type="image/png" if format == "png" else "image/jpeg", headers={"Cache-Control": "no-store"})


@router.get("/downloads")
async def rest_downloads(request: Request) -> dict[str, Any]:
    _bind(request)
    return {"downloads": SESSION.downloads}


@router.post("/image/save")
async def save_image(body: NavigateBody, request: Request) -> dict[str, Any]:
    """Save an image from the page to ~/Downloads (fetched through the browser session, SSRF-checked)."""
    _bind(request)
    from brain.osd import fs as osfs

    try:
        url = await check_url(body.url)
    except BlockedURL as exc:
        raise _blocked(exc) from exc
    await SESSION.ensure()
    resp = await SESSION.ctx.request.get(url, timeout=20000, max_redirects=3)
    if not resp.ok or int(resp.headers.get("content-length", "0") or 0) > 40 * 1024 * 1024:
        raise HTTPException(502, "The image could not be downloaded.")
    ctype = (resp.headers.get("content-type") or "").split(";")[0]
    if not ctype.startswith("image/"):
        raise HTTPException(415, "That address is not an image.")
    name = re.sub(r"[^\w.\-]+", "_", os.path.basename(urlsplit(url).path)) or "image"
    if "." not in name:
        name += "." + (ctype.split("/")[-1].replace("jpeg", "jpg").replace("svg+xml", "svg") or "img")
    dest_dir = Path.home() / "Downloads"
    dest_dir.mkdir(parents=True, exist_ok=True)
    target = osfs._unique(osfs.resolve_path(request.app.state.kernel, str(dest_dir / name), follow_leaf=False), suffix=" (1)")
    Path(target).write_bytes(await resp.body())
    from brain.osd.notifications import push_notification

    await push_notification(request.app.state.kernel, "Image saved", os.path.basename(target), app="browser", level="success")
    return {"path": target}


async def legacy_action(kernel: Any, body: dict[str, Any]) -> dict[str, Any]:
    """Backs POST /api/browser/action (the old shell contract): perform an op, return url/title/screenshot/elements."""
    SESSION.kernel = kernel
    action = str(body.get("action", "navigate"))
    url = str(body.get("url", "")).strip()
    index = body.get("index")
    err = ""
    try:
        if action == "navigate" and url:
            await SESSION.navigate(smart_target(url) or url)
        elif action == "click" and index is not None:
            await SESSION.click_index(int(index))
        elif action == "scroll":
            await SESSION.scroll(str(body.get("direction", "down")), int(body.get("pixels", 550)))
        elif action in ("back", "forward", "reload", "stop"):
            await SESSION.history(action)
        elif action == "fill" and index is not None:
            await SESSION.fill_index(int(index), str(body.get("text", "")), True)
    except BlockedURL as exc:
        err = f"Blocked: {exc}"
    except HTTPException as exc:
        err = str(exc.detail)
    except Exception as exc:  # noqa: BLE001
        err = str(exc)[:300]
    out: dict[str, Any] = {"url": url, "title": "", "screenshot_b64": "", "elements": []}
    try:
        tab = await SESSION.active_tab()
        data = await SESSION.screenshot(False, "jpeg")
        els = await SESSION.elements()
        out.update(url=tab.url, title=tab.title, screenshot_b64=base64.b64encode(data).decode("ascii"),
                   elements=(els.get("elements") or [])[:24])
    except Exception as exc:  # noqa: BLE001
        err = err or str(exc)[:300]
    if err:
        out["error"] = err
    return out


# --------------------------------------------------------------------------- WebSocket


@ws_router.websocket("/browser")
async def browser_ws(websocket: WebSocket) -> None:
    if not ws_authorized(websocket):
        await websocket.close(code=1008, reason="Unauthorized")
        return
    await websocket.accept()
    SESSION.kernel = websocket.app.state.kernel
    client = Client(websocket)
    SESSION.clients.add(client)
    closed = asyncio.Event()

    async def sender() -> None:
        try:
            while not closed.is_set():
                ev = await client.queue.get()
                await websocket.send_text(json.dumps(ev))
        except Exception:  # noqa: BLE001
            closed.set()

    send_task = asyncio.create_task(sender())
    try:
        client.queue.put_nowait({"t": "state", **SESSION.state()})
        try:
            await SESSION.ensure()
        except Exception as exc:  # noqa: BLE001
            client.queue.put_nowait({"t": "state", **SESSION.state(), "fatal": SESSION.fatal or str(exc)[:200]})
        else:
            client.queue.put_nowait({"t": "state", **SESSION.state()})
            for d in SESSION.downloads[:10]:
                client.queue.put_nowait({"t": "download", **d})
            client.wake.set()
        while not closed.is_set():
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            if isinstance(msg, dict):
                await _handle(client, msg)
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        closed.set()
        client.alive = False
        SESSION.clients.discard(client)
        send_task.cancel()


async def _handle(client: Client, m: dict[str, Any]) -> None:
    t = m.get("t")
    S = SESSION
    try:
        if t == "ack":
            client.ready.set()
        elif t == "mouse":
            await S.mouse(m)
        elif t == "wheel":
            await S.mouse({**m, "type": "wheel"})
        elif t == "key":
            await S.key(m)
        elif t == "text":
            await S.insert_text(str(m.get("text", "")))
        elif t == "resize":
            await S.resize(m.get("w"), m.get("h"), m.get("dpr", 1))
        elif t == "nav":
            asyncio.ensure_future(_nav(client, str(m.get("url", ""))))
        elif t in ("back", "forward", "reload", "stop"):
            asyncio.ensure_future(_safe(client, S.history(t)))
        elif t == "tab":
            op = m.get("op")
            if op == "new":
                await _safe(client, S.new_tab(m.get("url") or None))
            elif op == "close":
                await _safe(client, S.close_tab(int(m.get("id", -1))))
            elif op == "select":
                await _safe(client, S.select(int(m.get("id", -1))))
        elif t == "zoom":
            await S.set_zoom(float(m.get("level", 1)))
        elif t == "find":
            res = await S.find(str(m.get("text", "")), bool(m.get("forward", True)), bool(m.get("case", False)))
            client.queue.put_nowait({"t": "find", **res})
        elif t == "hit":
            res = await S.hit_test(m)
            client.queue.put_nowait({"t": "hit", "id": m.get("id"), **res})
        elif t == "dialog_reply":
            entry = S.pending_dialogs.get(str(m.get("id")))
            if entry and not entry[1].done():
                entry[1].set_result((bool(m.get("accept")), m.get("text")))
        elif t == "ping":
            client.queue.put_nowait({"t": "pong"})
    except Exception as exc:  # noqa: BLE001
        logger.debug("browser ws message %s failed: %s", t, exc)


async def _nav(client: Client, raw: str) -> None:
    target = smart_target(raw) or raw
    try:
        await SESSION.navigate(target)
    except BlockedURL as exc:
        tab = SESSION.tab
        if tab:
            tab.error = {"kind": "blocked", "message": str(exc), "url": target}
            tab.url = target
            tab.title = "Blocked"
            tab.favicon = ""
            tab.loading = False
            SESSION.broadcast_state()
        else:
            client.queue.put_nowait({"t": "notice", "level": "error", "message": f"Blocked: {exc}"})
    except Exception as exc:  # noqa: BLE001
        client.queue.put_nowait({"t": "notice", "level": "error", "message": str(getattr(exc, "detail", exc))[:200]})


async def _safe(client: Client, coro: Any) -> None:
    try:
        await coro
    except BlockedURL as exc:
        client.queue.put_nowait({"t": "notice", "level": "error", "message": f"Blocked: {exc}"})
    except HTTPException as exc:
        client.queue.put_nowait({"t": "notice", "level": "warning", "message": str(exc.detail)})
    except Exception as exc:  # noqa: BLE001
        client.queue.put_nowait({"t": "notice", "level": "error", "message": str(exc)[:200]})


# --------------------------------------------------------------------------- lifecycle hooks


async def start(kernel: Any) -> None:
    SESSION.kernel = kernel


async def stop(kernel: Any) -> None:
    await SESSION.stop()

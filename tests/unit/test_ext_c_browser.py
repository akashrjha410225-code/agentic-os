"""Shared browser (brain/osd/ext_c_browser.py): URL policy, input translation, REST ops on a stubbed page."""

from __future__ import annotations

from typing import Any

import pytest

from brain.osd import ext_c_browser as b

# --------------------------------------------------------------------------- URL policy


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.delenv("OPENAGENT_BROWSER_ALLOW_LOCAL", raising=False)
    b._host_cache.clear()

    async def fake_resolve(host: str) -> list[str]:
        table = {"example.com": ["93.184.215.14"], "rebind.test": ["10.1.2.3"], "mixed.test": ["8.8.8.8", "192.168.1.5"]}
        if host not in table:
            raise OSError("nx")
        return table[host]

    monkeypatch.setattr(b, "resolve_ips", fake_resolve)
    yield
    b._host_cache.clear()


@pytest.mark.parametrize("url", [
    "file:///etc/passwd", "javascript:alert(1)", "chrome://settings", "data:text/html,hi", "ftp://example.com/x",
    "view-source:https://example.com", "http://127.0.0.1/", "http://localhost:8080/", "http://foo.localhost/",
    "http://10.0.0.1/", "http://192.168.0.1/", "http://172.16.5.4/", "http://169.254.169.254/latest/meta-data",
    "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://0.0.0.0/", "http://printer.local/", "http://rebind.test/",
    "http://mixed.test/", "http://100.64.0.1/", "http://[fe80::1]/", "",
])  # fmt: skip
async def test_blocked_urls(url):
    with pytest.raises(b.BlockedURL):
        await b.check_url(url)


@pytest.mark.parametrize(("raw", "out"), [
    ("https://example.com/a?b=1", "https://example.com/a?b=1"),
    ("example.com", "https://example.com"),
    ("http://8.8.8.8/", "http://8.8.8.8/"),
    ("about:blank", "about:blank"),
    ("https://unresolvable.invalid/", "https://unresolvable.invalid/"),  # Chromium shows its own error page
])  # fmt: skip
async def test_allowed_urls(raw, out):
    assert await b.check_url(raw) == out


async def test_allow_local_flag_is_test_only_escape(monkeypatch):
    monkeypatch.setenv("OPENAGENT_BROWSER_ALLOW_LOCAL", "1")
    assert await b.check_url("http://127.0.0.1:9999/") == "http://127.0.0.1:9999/"
    with pytest.raises(b.BlockedURL):  # schemes stay blocked even then
        await b.check_url("file:///etc/passwd")


def test_smart_target():
    assert b.smart_target("wikipedia.org") == "https://wikipedia.org"
    assert b.smart_target("https://x.org/p") == "https://x.org/p"
    assert b.smart_target("cats and dogs") == "https://www.bing.com/search?q=cats%20and%20dogs"
    assert b.smart_target("file:///etc/passwd") == "file:///etc/passwd"  # passed through so it is refused, not searched
    assert b.smart_target("javascript:alert(1)").startswith("javascript:")
    assert b.smart_target("  ") == ""


def test_ip_is_public():
    assert b.ip_is_public("8.8.8.8")
    for ip in ("127.0.0.1", "10.0.0.1", "::1", "fe80::1", "169.254.1.1", "::ffff:10.0.0.1", "nonsense"):
        assert not b.ip_is_public(ip)


def test_friendly_net_error():
    assert "could not be found" in b.friendly_net_error("net::ERR_NAME_NOT_RESOLVED at https://x")
    assert "certificate" in b.friendly_net_error("net::ERR_CERT_AUTHORITY_INVALID")
    assert "unknown" in b.friendly_net_error("boom")


async def test_favicon_for():
    assert await b.favicon_for("https://example.com/a", "") == "https://example.com/favicon.ico"
    assert await b.favicon_for("https://example.com/a", "data:,") == "https://example.com/favicon.ico"
    assert await b.favicon_for("https://example.com/a", "http://10.0.0.1/f.ico") == ""
    assert await b.favicon_for("https://example.com/", "data:image/png;base64,AAA") == "data:image/png;base64,AAA"


# --------------------------------------------------------------------------- input translation


def test_translate_mouse_click_scales_and_sequences():
    ev = b.translate_mouse({"type": "click", "x": 0.5, "y": 0.25, "button": "left"}, 1000, 800)
    assert [e["type"] for e in ev] == ["mouseMoved", "mousePressed", "mouseReleased"]
    assert ev[1]["x"] == 500 and ev[1]["y"] == 200 and ev[1]["clickCount"] == 1 and ev[1]["buttons"] == 1


def test_translate_mouse_dblclick_wheel_and_clamping():
    ev = b.translate_mouse({"type": "dblclick", "x": 2, "y": -1}, 100, 100)
    assert [e["clickCount"] for e in ev if e["type"] == "mousePressed"] == [1, 2]
    assert ev[0]["x"] == 100 and ev[0]["y"] == 0  # clamped to the viewport
    w = b.translate_mouse({"type": "wheel", "x": 0.1, "y": 0.1, "dy": 99999, "dx": "bad"}, 100, 100)[0]
    assert w["type"] == "mouseWheel" and w["deltaY"] == 5000 and w["deltaX"] == 0
    assert b.translate_mouse({"type": "evil"}, 1, 1) == []


def test_translate_mouse_drag_tracks_held_buttons():
    down = b.translate_mouse({"type": "down", "x": 0, "y": 0, "button": "left"}, 10, 10, 0)[0]
    assert down["type"] == "mousePressed" and down["buttons"] == 1
    move = b.translate_mouse({"type": "move", "x": 0.5, "y": 0.5}, 10, 10, 1)[0]
    assert move["buttons"] == 1
    up = b.translate_mouse({"type": "up", "x": 0.5, "y": 0.5, "button": "left"}, 10, 10, 1)[0]
    assert up["type"] == "mouseReleased" and up["buttons"] == 0


def test_translate_key():
    a = b.translate_key({"type": "down", "key": "a", "code": "KeyA"})
    assert a["type"] == "keyDown" and a["text"] == "a" and a["windowsVirtualKeyCode"] == 65
    ent = b.translate_key({"type": "down", "key": "Enter"})
    assert ent["text"] == "\r" and ent["windowsVirtualKeyCode"] == 13
    bs = b.translate_key({"type": "down", "key": "Backspace"})
    assert bs["type"] == "rawKeyDown" and "text" not in bs
    ca = b.translate_key({"type": "down", "key": "a", "mods": b.MOD_CTRL})
    assert ca["commands"] == ["selectAll"] and "text" not in ca
    redo = b.translate_key({"type": "down", "key": "Z", "mods": b.MOD_CTRL | b.MOD_SHIFT})
    assert redo["commands"] == ["redo"]
    assert b.translate_key({"type": "up", "key": "a"})["type"] == "keyUp"
    assert b.translate_key({"type": "down", "key": ""}) is None
    assert b.translate_key({"type": "press", "key": "a"}) is None
    assert b.vk_of("F5") == 116 and b.vk_of("ArrowDown") == 40


# --------------------------------------------------------------------------- REST ops with a stubbed page


class FakeCDP:
    def __init__(self) -> None:
        self.sent: list[tuple[str, dict[str, Any]]] = []

    async def send(self, method: str, params: dict[str, Any] | None = None) -> Any:
        self.sent.append((method, params or {}))
        if method == "Page.getNavigationHistory":
            return {"currentIndex": 1, "entries": [{}, {}]}
        return {}


class FakeLocator:
    def __init__(self, page: FakePage, sel: str) -> None:
        self.page, self.sel = page, sel
        self.first = self

    async def count(self) -> int:
        return 1 if "7" in self.sel or "0" in self.sel else 0

    async def click(self, timeout: int = 0) -> None:
        self.page.actions.append(("click", self.sel))
        self.page.url = "https://example.com/clicked"

    async def fill(self, text: str, timeout: int = 0) -> None:
        self.page.actions.append(("fill", text))

    async def press(self, key: str) -> None:
        self.page.actions.append(("press", key))


class FakePage:
    def __init__(self) -> None:
        self.url = "about:blank"
        self.actions: list[tuple[str, Any]] = []
        self.main_frame = object()

    async def goto(self, url: str, wait_until: str = "", timeout: int = 0) -> Any:
        self.actions.append(("goto", url))
        self.url = url
        return type("R", (), {"status": 200})()

    async def go_back(self, **kw: Any) -> None:
        self.actions.append(("back", None))

    async def go_forward(self, **kw: Any) -> None:
        self.actions.append(("forward", None))

    async def reload(self, **kw: Any) -> None:
        self.actions.append(("reload", None))

    async def title(self) -> str:
        return "Fake title"

    def is_closed(self) -> bool:
        return False

    async def evaluate(self, js: str, arg: Any = None) -> Any:
        if js is b._DOM_INDEXER_JS:
            return {"title": "Fake title", "url": self.url, "count": 1, "elements": [{"index": 0, "tag": "a", "text": "Link"}]}
        if js is b._MARKDOWN_JS:
            return "# Fake title\n\nhello " + "x" * 30000
        if js is b._FAVICON_JS:
            return ""
        self.actions.append(("eval", js))
        return None

    def locator(self, sel: str) -> FakeLocator:
        return FakeLocator(self, sel)

    async def screenshot(self, **kw: Any) -> bytes:
        return b"\x89PNG fake"


@pytest.fixture
def stub_session(monkeypatch):
    s = b.BrowserSession()
    page = FakePage()
    tab = b.Tab(1, page)
    tab.cdp = FakeCDP()
    s.tabs = {1: tab}
    s.order = [1]
    s.active = 1
    s.ctx = object()  # "started": ensure() returns immediately
    monkeypatch.setattr(b, "SESSION", s)
    return s, page, tab


async def _noop(*a: Any, **k: Any) -> None:
    return None


def test_rest_navigate_and_state(osd, stub_session, monkeypatch):
    s, page, _ = stub_session
    r = osd.client.post("/api/os/browser/navigate", json={"url": "example.com"})
    assert r.status_code == 200, r.text
    assert page.actions[0] == ("goto", "https://example.com")
    assert r.json()["title"] == "Fake title" and r.json()["status"] == 200
    st = osd.client.get("/api/os/browser/state").json()
    assert st["url"] == "https://example.com" and st["can_back"] is True and st["tabs"][0]["active"]


def test_rest_navigate_blocked(osd, stub_session):
    _, page, _ = stub_session
    for url in ("file:///etc/passwd", "http://10.0.0.1/admin", "javascript:alert(1)"):
        r = osd.client.post("/api/os/browser/navigate", json={"url": url})
        assert r.status_code == 400 and r.json()["detail"].startswith("Blocked:")
    assert page.actions == []


def test_rest_scroll_click_fill_text(osd, stub_session):
    s, page, tab = stub_session
    r = osd.client.post("/api/os/browser/scroll", json={"direction": "down", "pixels": 400})
    assert r.status_code == 200
    wheel = [p for m, p in tab.cdp.sent if m == "Input.dispatchMouseEvent"]
    assert wheel and wheel[-1]["type"] == "mouseWheel" and wheel[-1]["deltaY"] == 400
    assert osd.client.post("/api/os/browser/scroll", json={"direction": "sideways"}).status_code == 400
    r = osd.client.post("/api/os/browser/click_index", json={"index": 7}).json()
    assert r["status"] == "clicked" and r["url"] == "https://example.com/clicked"
    assert osd.client.post("/api/os/browser/click_index", json={"index": 3}).status_code == 404
    r = osd.client.post("/api/os/browser/fill_index", json={"index": 0, "text": "hello", "press_enter": True}).json()
    assert r["status"] == "filled" and ("press", "Enter") in page.actions
    els = osd.client.get("/api/os/browser/elements").json()
    assert els["elements"][0]["text"] == "Link"
    md = osd.client.get("/api/os/browser/text").json()["markdown"]
    assert md.startswith("# Fake title") and len(md) <= b.MAX_MARKDOWN_CHARS


def test_rest_history_tabs_screenshot(osd, stub_session):
    s, page, _ = stub_session
    assert osd.client.post("/api/os/browser/history", json={"action": "back"}).json()["status"] == "back"
    assert ("back", None) in page.actions
    assert osd.client.post("/api/os/browser/history", json={"action": "jump"}).status_code == 400
    tabs = osd.client.get("/api/os/browser/tabs").json()["tabs"]
    assert tabs == [{"index": 0, "id": 1, "url": "about:blank", "title": "Fake title", "active": True}]
    assert osd.client.post("/api/os/browser/tabs", json={"action": "switch", "index": 5}).status_code == 400
    r = osd.client.get("/api/os/browser/screenshot")
    assert r.status_code == 200 and r.headers["content-type"] == "image/png" and r.content.startswith(b"\x89PNG")


def test_rest_requires_auth(osd):
    osd.client.headers.pop("Authorization", None)
    assert osd.client.get("/api/os/browser/state").status_code == 401


def test_no_cookie_api(osd):
    paths = {getattr(r, "path", "") for r in osd.app.routes}
    assert not any("cookie" in p for p in paths)


async def test_legacy_action_delegates(stub_session):
    s, page, _ = stub_session
    out = await b.legacy_action(None, {"action": "navigate", "url": "example.com"})
    assert out["url"] == "https://example.com" and out["title"] == "Fake title"
    assert out["screenshot_b64"] and out["elements"][0]["text"] == "Link" and "error" not in out
    out = await b.legacy_action(None, {"action": "navigate", "url": "http://192.168.1.1/"})
    assert out["error"].startswith("Blocked:")


async def test_ws_handle_routes_messages(stub_session, monkeypatch):
    s, page, tab = stub_session
    c = b.Client(None)
    await b._handle(c, {"t": "mouse", "type": "click", "x": 0.5, "y": 0.5})
    types = [p["type"] for m, p in tab.cdp.sent if m == "Input.dispatchMouseEvent"]
    assert types == ["mouseMoved", "mousePressed", "mouseReleased"]
    await b._handle(c, {"t": "key", "type": "down", "key": "x"})
    assert any(m == "Input.dispatchKeyEvent" and p.get("text") == "x" for m, p in tab.cdp.sent)
    await b._handle(c, {"t": "text", "text": "pasted"})
    assert ("Input.insertText", {"text": "pasted"}) in tab.cdp.sent
    c.ready.clear()
    await b._handle(c, {"t": "ack"})
    assert c.ready.is_set()
    await b._handle(c, {"t": "ping"})
    assert (await c.queue.get())["t"] == "pong"

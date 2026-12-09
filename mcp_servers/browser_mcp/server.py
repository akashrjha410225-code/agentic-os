"""browser_mcp: thin proxy to the brain's shared browser (/api/os/browser/*).

The Browser app the user sees and these tools drive the very same Chromium tabs, so the agent never works
in a hidden second browser. Page text returned here is wrapped as untrusted data by the agent loop.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

import httpx
from mcp.server.mcpserver import MCPServer

mcp = MCPServer("browser_mcp")

_BRAIN_URL = os.environ.get("OPENAGENT_BRAIN_URL", "http://127.0.0.1:8420").rstrip("/")
_TOKEN = os.environ.get("OPENAGENT_TOKEN", "")
_WORKSPACE = Path(os.environ.get("OPENAGENT_WORKSPACE", "./workspace")).expanduser().resolve()
_TIMEOUT = 45.0


async def _call(method: str, path: str, *, params: dict[str, Any] | None = None, body: dict[str, Any] | None = None) -> httpx.Response | str:
    """Call the brain; returns the response, or an 'Error: ...' string (never raises)."""
    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
            resp = await client.request(
                method, f"{_BRAIN_URL}/api/os/browser{path}", params=params, json=body,
                headers={"Authorization": f"Bearer {_TOKEN}"},
            )
    except httpx.HTTPError as exc:
        return f"Error: the brain is unreachable ({exc})"
    if resp.status_code >= 400:
        try:
            detail = resp.json().get("detail", resp.text)
        except ValueError:
            detail = resp.text
        return f"Error: {detail}"
    return resp


async def _json(method: str, path: str, **kw: Any) -> str:
    r = await _call(method, path, **kw)
    return r if isinstance(r, str) else json.dumps(r.json())


@mcp.tool()
async def navigate(url: str, wait_until: str = "domcontentloaded") -> str:
    """Navigate the active browser tab to a URL and return title + status."""
    return await _json("POST", "/navigate", body={"url": url, "wait_until": wait_until})


@mcp.tool()
async def get_indexed_elements() -> str:
    """Assign numeric IDs to visible interactive DOM elements and return the indexed list."""
    return await _json("GET", "/elements")


@mcp.tool()
async def click_element(index: int) -> str:
    """Click an interactive DOM element by its numeric index from get_indexed_elements()."""
    return await _json("POST", "/click_index", body={"index": index})


@mcp.tool()
async def fill_element(index: int, text: str, press_enter: bool = False) -> str:
    """Fill an input/textarea DOM element by its numeric index from get_indexed_elements()."""
    return await _json("POST", "/fill_index", body={"index": index, "text": text, "press_enter": press_enter})


@mcp.tool()
async def extract_page_markdown() -> str:
    """Extract structured Markdown content from the current page."""
    r = await _call("GET", "/text")
    return r if isinstance(r, str) else str(r.json().get("markdown", ""))[:24000]


@mcp.tool()
async def scroll(direction: str = "down", pixels: int = 550) -> str:
    """Scroll the active browser page ('up', 'down', 'top', or 'bottom')."""
    return await _json("POST", "/scroll", body={"direction": direction, "pixels": max(1, abs(int(pixels)))})


@mcp.tool()
async def history_nav(action: str = "back") -> str:
    """Navigate browser history: 'back', 'forward' or 'reload'."""
    return await _json("POST", "/history", body={"action": action})


@mcp.tool()
async def screenshot(filename: str = "browser_screenshot.png", full_page: bool = False) -> str:
    """Capture a screenshot of the current browser page into workspace/."""
    r = await _call("GET", "/screenshot", params={"full_page": str(bool(full_page)).lower()})
    if isinstance(r, str):
        return r
    safe_name = re.sub(r"[^a-zA-Z0-9._-]", "_", Path(filename).name) or "browser_screenshot.png"
    _WORKSPACE.mkdir(parents=True, exist_ok=True)
    target = (_WORKSPACE / safe_name).resolve()
    target.write_bytes(r.content)
    state = await _call("GET", "/state")
    url = "" if isinstance(state, str) else state.json().get("url", "")
    return json.dumps({"status": "saved", "path": str(target), "url": url})


@mcp.tool()
async def manage_tabs(action: str = "list", index: int | None = None, url: str | None = None) -> str:
    """Manage browser tabs: action in ('list', 'new', 'switch', 'close')."""
    return await _json("POST", "/tabs", body={"action": action, "index": index, "url": url})


if __name__ == "__main__":
    mcp.run(transport="stdio")

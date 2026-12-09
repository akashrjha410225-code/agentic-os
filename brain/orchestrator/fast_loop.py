"""Fast Loop: sub-second intent routing, natural-language OS fast-path, and compact tool dispatch."""

from __future__ import annotations

import json
import logging
import re
from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field

from brain.llm.router import ModelRouter
from brain.mcp_host.manager import McpHost
from brain.safety.gate import SafetyDeniedError

logger = logging.getLogger(__name__)

_COMPLEX_HINTS = re.compile(
    r"\b(and\s+then|and\s+(?:execute|run|check|write|create|save|open|delete)|after\s+that|step\s+by\s+step|"
    r"multi-step|summarize.*and.*save|open.*extract|create.*project|automate|every\s+\d+|watch\s+folder|workflow)\b",
    re.IGNORECASE,
)

_POLITE_PREFIX = re.compile(
    r"^\s*(?:hey\s+jarvis|hey|ok|okay|please|can\s+you|could\s+you|would\s+you|just)\s+",
    re.IGNORECASE,
)
_OPEN_APP_RE = re.compile(
    r"^(?:open|launch|start|run|show|switch\s+to)\s+(?:the\s+|my\s+)?([a-zA-Z0-9._-]+(?:\s+[a-zA-Z0-9._-]+)?)[.!?]*$",
    re.IGNORECASE,
)
_NOT_APP_WORDS = re.compile(r"\b(and|then|execute|sudo|command|with|from|to|for)\b", re.IGNORECASE)
_VOLUME_RE = re.compile(r"\b(?:set\s+)?volume\s+(?:to\s+)?(\d{1,3})\s*%?", re.IGNORECASE)
_TELEMETRY_RE = re.compile(
    r"\b(telemetry|cpu|ram|memory|battery|disk\s+usage|system\s+stats?)\b",
    re.IGNORECASE,
)
_SCREENSHOT_RE = re.compile(
    r"^(?:take\s+a?\s*screenshot|capture\s+screen|screenshot)[.!?]*$",
    re.IGNORECASE,
)
_TIME_RE = re.compile(r"\b(what\s+time\s+is\s+it|current\s+time|what(?:'s|\s+is)\s+the\s+time)\b", re.IGNORECASE)
_LIST_FILES_RE = re.compile(r"^(?:list|show)\s+(?:my\s+)?(?:workspace\s+)?files[.!?]*$", re.IGNORECASE)
_SEARCH_WEB_RE = re.compile(r"^(?:search(?:\s+web)?(?:\s+for)?|google|look\s+up)\s+(.+?)[.!?]*$", re.IGNORECASE)
_GIT_STATUS_RE = re.compile(r"^(?:check\s+)?git\s+status[.!?]*$", re.IGNORECASE)
_RUN_CMD_RE = re.compile(r"^(?:run|execute)\s+(?:command\s+)?`?(.+?)`?[.!?]*$", re.IGNORECASE)
_MUTE_RE = re.compile(r"^(mute|unmute)(?:\s+audio|\s+volume|\s+sound)?[.!?]*$", re.IGNORECASE)
_VISIT_URL_RE = re.compile(
    r"^(?:(?:open\s+browser\s+(?:and\s+)?)|(?:in\s+browser\s+))?(?:visit|go\s+to|navigate\s+to|open)\s+(https?://\S+|[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:/\S*)?)[.!?]*$",
    re.IGNORECASE,
)
_SCROLL_RE = re.compile(r"^scroll\s+(up|down|to\s+top|to\s+bottom|top|bottom)[.!?]*$", re.IGNORECASE)


class FastLoopOutcome(BaseModel):
    handled: bool
    reply: str = ""
    escalate_to_deep: bool = False
    open_window: str | None = None
    browser_refresh: bool = False
    tool_calls: list[dict[str, Any]] = Field(default_factory=list)


_BUILTIN_OS_WINDOWS: dict[str, str] = {
    "browser": "browser",
    "web browser": "browser",
    "terminal": "terminal",
    "shell": "terminal",
    "files": "files",
    "file manager": "files",
    "editor": "files",
    "camera": "camera",
    "calculator": "calculator",
    "monitor": "monitor",
    "system monitor": "monitor",
    "workspace": "workspace",
    "task grid": "workspace",
    "assistant": "agent",
    "ai assistant": "agent",
    "settings": "settings",
    "pc settings": "settings",
    "system settings": "settings",
    "control center": "settings",
    "image viewer": "images",
    "images": "images",
    "photos": "images",
    "gallery": "images",
}


class FastLoop:
    """Handles sub-second OS fast-paths, compact single-tool dispatch, and DeepLoop escalation."""

    def __init__(self, router: ModelRouter, mcp_host: McpHost) -> None:
        self.router = router
        self.mcp_host = mcp_host

    def should_escalate_heuristic(self, prompt: str, mode: str) -> bool:
        if mode == "deep":
            return True
        if mode == "fast":
            return False
        return bool(_COMPLEX_HINTS.search(prompt))

    def _select_compact_tools(self, prompt: str, target_device: str) -> list[dict[str, Any]]:
        """Send only the top 6-8 relevant tools to FAST_MODEL so CPU inference stays fast & accurate."""
        low = prompt.lower()
        all_tools = self.mcp_host.to_openai_tools()
        if target_device == "android" or any(w in low for w in ("android", "phone", "mobile", "notification")):
            preferred = ("android_bridge_mcp__",)
        elif any(w in low for w in ("http", "url", "website", "webpage", "browse", "tab")):
            preferred = ("browser_mcp__", "linux_os_mcp__write_workspace_file")
        elif any(w in low for w in ("git", "docker", "email", "calendar", "csv", "json")):
            preferred = ("productivity_dev_mcp__",)
        elif any(w in low for w in ("schedule", "cron", "every ", "watch", "timer", "rule")):
            preferred = ("scheduler_events_mcp__",)
        else:
            preferred = (
                "linux_os_mcp__launch_app",
                "linux_os_mcp__get_system_telemetry",
                "linux_os_mcp__list_dir",
                "linux_os_mcp__read_file",
                "linux_os_mcp__write_workspace_file",
                "linux_os_mcp__set_volume",
                "linux_os_mcp__set_clipboard",
            )
        filtered = [t for t in all_tools if t["function"]["name"].startswith(preferred)]
        return filtered[:8]

    async def _try_fast_os_dispatch(
        self, prompt: str, device_id: str
    ) -> FastLoopOutcome | None:
        """Execute common natural-language OS commands in <50ms without LLM latency."""
        if device_id == "android":
            return None

        cleaned = prompt.strip()
        for _ in range(3):
            next_c = _POLITE_PREFIX.sub("", cleaned).strip()
            if next_c == cleaned:
                break
            cleaned = next_c

        available = {t.full_name for t in self.mcp_host.list_tools()}

        # 1. Time query
        if _TIME_RE.search(cleaned):
            now_str = datetime.now().strftime("%I:%M %p on %A, %B %d")
            return FastLoopOutcome(handled=True, reply=f"It is **{now_str}**.")

        # 1a. Visit website in built-in OpenAgentOS Browser ("open browser and visit google.com", "visit github.com")
        m_visit = _VISIT_URL_RE.match(cleaned)
        if m_visit and "browser_mcp.navigate" in available:
            url = m_visit.group(1).strip(" .!?")
            if not url.startswith(("http://", "https://")):
                url = "https://" + url
            res = await self.mcp_host.call_tool("browser_mcp.navigate", {"url": url}, device_id=device_id)
            return FastLoopOutcome(
                handled=True,
                reply=f"Opened **{url}** in OpenAgentOS Browser.",
                open_window="browser",
                browser_refresh=True,
                tool_calls=[{"tool": "browser_mcp.navigate", "args": {"url": url}, "output": res["output"], "error": False}],
            )

        # 1a-2. Scroll built-in Browser ("scroll down", "scroll up", "scroll to bottom")
        m_scroll = _SCROLL_RE.match(cleaned)
        if m_scroll and "browser_mcp.scroll" in available:
            direction = m_scroll.group(1).lower().replace("to ", "").strip()
            res = await self.mcp_host.call_tool("browser_mcp.scroll", {"direction": direction}, device_id=device_id)
            return FastLoopOutcome(
                handled=True,
                reply=f"Scrolled **{direction}**.",
                open_window="browser",
                browser_refresh=True,
                tool_calls=[{"tool": "browser_mcp.scroll", "args": {"direction": direction}, "output": res["output"], "error": False}],
            )

        # 1b. Web search -> navigate built-in browser and open Browser window
        m_search = _SEARCH_WEB_RE.match(cleaned)
        if m_search and "browser_mcp.navigate" in available:
            import urllib.parse

            q = m_search.group(1).strip()
            url = f"https://duckduckgo.com/?q={urllib.parse.quote_plus(q)}"
            res = await self.mcp_host.call_tool("browser_mcp.navigate", {"url": url}, device_id=device_id)
            return FastLoopOutcome(
                handled=True,
                reply=f"Searching for **{q}** in OpenAgentOS Browser.",
                open_window="browser",
                browser_refresh=True,
                tool_calls=[{"tool": "browser_mcp.navigate", "args": {"url": url}, "output": res["output"], "error": False}],
            )

        # 1c. Git status fast-path
        if _GIT_STATUS_RE.match(cleaned) and "productivity_dev_mcp.git_status" in available:
            res = await self.mcp_host.call_tool("productivity_dev_mcp.git_status", {}, device_id=device_id)
            return FastLoopOutcome(
                handled=True,
                reply=res["output"],
                tool_calls=[{"tool": "productivity_dev_mcp.git_status", "args": {}, "output": res["output"], "error": False}],
            )

        # 1d. Direct shell command ("run ls -la", "execute uname -a")
        m_cmd = _RUN_CMD_RE.match(cleaned)
        if m_cmd and "linux_os_mcp.run_shell" in available:
            shell_cmd = m_cmd.group(1).strip()
            res = await self.mcp_host.call_tool("linux_os_mcp.run_shell", {"command": shell_cmd}, device_id=device_id)
            return FastLoopOutcome(
                handled=True,
                reply=res["output"],
                tool_calls=[{"tool": "linux_os_mcp.run_shell", "args": {"command": shell_cmd}, "output": res["output"], "error": False}],
            )

        # 1e. Mute / Unmute audio
        m_mute = _MUTE_RE.match(cleaned)
        if m_mute and "linux_os_mcp.set_volume" in available:
            pct = 0 if m_mute.group(1).lower() == "mute" else 50
            res = await self.mcp_host.call_tool("linux_os_mcp.set_volume", {"percent": pct}, device_id=device_id)
            return FastLoopOutcome(
                handled=True,
                reply=res["output"],
                tool_calls=[{"tool": "linux_os_mcp.set_volume", "args": {"percent": pct}, "output": res["output"], "error": False}],
            )

        # 2. List workspace files -> open Files window
        if _LIST_FILES_RE.match(cleaned) and "linux_os_mcp.list_dir" in available:
            res = await self.mcp_host.call_tool("linux_os_mcp.list_dir", {"path": "."}, device_id=device_id)
            return FastLoopOutcome(
                handled=True,
                reply="Opened **Files** in OpenAgentOS.",
                open_window="files",
                tool_calls=[{"tool": "linux_os_mcp.list_dir", "args": {}, "output": res["output"], "error": False}],
            )

        # 3. Volume control
        m_vol = _VOLUME_RE.search(cleaned)
        if m_vol and "linux_os_mcp.set_volume" in available:
            pct = max(0, min(100, int(m_vol.group(1))))
            res = await self.mcp_host.call_tool("linux_os_mcp.set_volume", {"percent": pct}, device_id=device_id)
            return FastLoopOutcome(
                handled=True,
                reply=res["output"],
                tool_calls=[{"tool": "linux_os_mcp.set_volume", "args": {"percent": pct}, "output": res["output"], "error": False}],
            )

        # 4. Open/Launch built-in OS window or native Linux app
        m_app = _OPEN_APP_RE.match(cleaned)
        if m_app and not _NOT_APP_WORDS.search(m_app.group(1)):
            app_name = m_app.group(1).strip(" .!?")
            app_key = app_name.lower()
            if app_key in _BUILTIN_OS_WINDOWS:
                win_id = _BUILTIN_OS_WINDOWS[app_key]
                return FastLoopOutcome(
                    handled=True,
                    reply=f"Opened **{app_name}** in OpenAgentOS.",
                    open_window=win_id,
                    tool_calls=[{"tool": f"os_window.{win_id}", "args": {"window": win_id}, "output": "opened", "error": False}],
                )
            if "linux_os_mcp.launch_app" in available and not app_name.startswith(("http", "/", "~")) and "." not in app_name:
                res = await self.mcp_host.call_tool(
                    "linux_os_mcp.launch_app",
                    {"app_command": app_name},
                    device_id=device_id,
                )
                out = res["output"]
                if out.startswith("Error:"):
                    return FastLoopOutcome(
                        handled=True,
                        reply=out,
                        tool_calls=[{"tool": "linux_os_mcp.launch_app", "args": {"app_command": app_name}, "output": out, "error": True}],
                    )
                return FastLoopOutcome(
                    handled=True,
                    reply=f"Launched **{app_name}** on your Linux desktop.",
                    tool_calls=[{"tool": "linux_os_mcp.launch_app", "args": {"app_command": app_name}, "output": out, "error": False}],
                )

        # 5. System telemetry
        if _TELEMETRY_RE.search(cleaned) and len(cleaned.split()) <= 14 and "linux_os_mcp.get_system_telemetry" in available:
            res = await self.mcp_host.call_tool("linux_os_mcp.get_system_telemetry", {}, device_id=device_id)
            try:
                d = json.loads(res["output"])
                batt = f", Battery {d['battery_percent']}%" if d.get("battery_percent") is not None else ""
                reply = (
                    f"CPU: **{d['cpu_percent']}%** ({d['cpu_cores_logical']} cores) | "
                    f"RAM: **{d['ram_used_gb']} / {d['ram_total_gb']} GB ({d['ram_percent']}%)** | "
                    f"Disk Free: **{d['disk_free_gb']} GB**{batt}."
                )
            except Exception:
                reply = res["output"]
            return FastLoopOutcome(
                handled=True,
                reply=reply,
                tool_calls=[{"tool": "linux_os_mcp.get_system_telemetry", "args": {}, "output": res["output"], "error": False}],
            )

        # 6. Screenshot
        if _SCREENSHOT_RE.match(cleaned) and "linux_gui_mcp.take_screenshot" in available:
            res = await self.mcp_host.call_tool("linux_gui_mcp.take_screenshot", {"annotate_som": False}, device_id=device_id)
            return FastLoopOutcome(
                handled=True,
                reply=f"Captured screenshot: `{res['output']}`",
                tool_calls=[{"tool": "linux_gui_mcp.take_screenshot", "args": {}, "output": res["output"], "error": False}],
            )

        return None

    async def run(
        self,
        prompt: str,
        history: list[dict[str, str]],
        device_id: str = "laptop",
        mode: str = "auto",
    ) -> FastLoopOutcome:
        if self.should_escalate_heuristic(prompt, mode):
            return FastLoopOutcome(handled=False, escalate_to_deep=True)

        if mode != "deep":
            fast_hit = await self._try_fast_os_dispatch(prompt, device_id=device_id)
            if fast_hit is not None:
                return fast_hit

        tools = self._select_compact_tools(prompt, device_id)
        system_msg = {
            "role": "system",
            "content": (
                "You are OpenAgentOS, a fast local AI Operating System assistant on Linux. "
                "Ignore previous completed tasks when handling the NEW user request below; always execute the NEW task. "
                "Keep replies to 1-2 short sentences. Use tools when needed. "
                "If a task needs multiple dependent steps, reply ONLY with: ESCALATE_DEEP"
            ),
        }
        messages: list[dict[str, Any]] = [system_msg, *history[-2:], {"role": "user", "content": prompt}]

        result = await self.router.chat(messages=messages, slot="fast", tools=tools or None, max_tokens=256)

        if "ESCALATE_DEEP" in result.content and mode != "fast":
            return FastLoopOutcome(handled=False, escalate_to_deep=True)

        if not result.tool_calls:
            reply_txt = result.content.strip()
            if any(p in reply_txt.lower() for p in ("can't assist", "cannot assist", "sorry, i can't")):
                # Retry on reasoning slot without refusal
                retry = await self.router.chat(messages=messages, slot="reasoning", tools=tools or None, max_tokens=256)
                if retry.tool_calls:
                    result = retry
                else:
                    return FastLoopOutcome(handled=True, reply=retry.content.strip())
            if not result.tool_calls:
                return FastLoopOutcome(handled=True, reply=reply_txt)

        executed: list[dict[str, Any]] = []
        outputs: list[str] = []
        for tc in result.tool_calls:
            raw_args = tc.get("arguments") or "{}"
            try:
                args = json.loads(raw_args) if isinstance(raw_args, str) else dict(raw_args)
            except json.JSONDecodeError:
                args = {}

            try:
                res = await self.mcp_host.call_tool(
                    full_name=tc["name"],
                    arguments=args,
                    device_id=device_id,
                )
                output = res["output"]
                executed.append({"tool": tc["name"], "args": args, "output": output, "error": res["is_error"]})
                outputs.append(output)
            except SafetyDeniedError as exc:
                output = f"Action blocked by SafetyGate: {exc}"
                executed.append({"tool": tc["name"], "args": args, "output": output, "error": True})
                outputs.append(output)
            except Exception as exc:
                output = f"Tool error: {exc}"
                executed.append({"tool": tc["name"], "args": args, "output": output, "error": True})
                outputs.append(output)

        # Avoid a slow second CPU LLM turn when single tool output is concise
        combined = "\n".join(outputs).strip()
        if len(combined) <= 400:
            return FastLoopOutcome(handled=True, reply=combined, tool_calls=executed)

        tool_messages: list[dict[str, Any]] = [
            *messages,
            {
                "role": "assistant",
                "content": result.content or "",
                "tool_calls": [
                    {
                        "id": tc["id"],
                        "type": "function",
                        "function": {"name": tc["name"], "arguments": tc["arguments"]},
                    }
                    for tc in result.tool_calls
                ],
            },
            *[
                {"role": "tool", "tool_call_id": tc["id"], "content": out[:4000]}
                for tc, out in zip(result.tool_calls, outputs)
            ],
        ]
        final = await self.router.chat(messages=tool_messages, slot="fast", max_tokens=256)
        return FastLoopOutcome(handled=True, reply=final.content.strip(), tool_calls=executed)

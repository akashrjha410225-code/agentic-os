"""MCP Host connecting to configured MCP servers over stdio and enforcing SafetyGate."""

from __future__ import annotations

import asyncio
import logging
import os
import sys
from contextlib import AsyncExitStack
from typing import Any

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from pydantic import BaseModel, Field

from brain.core.config import AppSettings, McpServerEntry
from brain.core.event_bus import EventBus
from brain.core.protocol import MessageType, WsEnvelope
from brain.safety.gate import SafetyGate

logger = logging.getLogger(__name__)


class RegisteredTool(BaseModel):
    full_name: str  # e.g. "linux_os_mcp.run_shell"
    server_name: str
    tool_name: str
    description: str = ""
    input_schema: dict[str, Any] = Field(default_factory=dict)


class McpHost:
    """Manages MCP server subprocesses, discovers tools, and routes SafetyGate-checked calls."""

    def __init__(
        self,
        settings: AppSettings,
        safety_gate: SafetyGate,
        event_bus: EventBus,
    ) -> None:
        self.settings = settings
        self.safety_gate = safety_gate
        self.event_bus = event_bus
        self._exit_stack: AsyncExitStack | None = None
        self._sessions: dict[str, ClientSession] = {}
        self._tools: dict[str, RegisteredTool] = {}
        self._lock = asyncio.Lock()

    async def start(self, server_names: list[str] | None = None) -> None:
        """Connect to enabled MCP servers defined in config/mcp_servers.json."""
        if self._exit_stack is not None:
            return
        self._exit_stack = AsyncExitStack()
        await self._exit_stack.__aenter__()

        for name, entry in self.settings.mcp_servers.items():
            if not entry.enabled:
                continue
            if server_names is not None and name not in server_names:
                continue
            await self._connect_server(name, entry)

    async def _connect_server(self, name: str, entry: McpServerEntry) -> None:
        if self._exit_stack is None:
            raise RuntimeError("McpHost not started")

        cmd = sys.executable if entry.command in ("python", "python3") else entry.command
        merged_env = dict(os.environ)
        merged_env.update(entry.env)
        merged_env["PYTHONPATH"] = str(self.settings.root_dir)
        merged_env["OPENAGENT_WORKSPACE"] = str(self.settings.workspace_dir)
        merged_env["OPENAGENT_DB_PATH"] = str(self.settings.db_path)
        merged_env["OPENAGENT_BRAIN_URL"] = f"http://127.0.0.1:{self.settings.port}"
        merged_env["OPENAGENT_TOKEN"] = self.settings.token

        params = StdioServerParameters(
            command=cmd,
            args=entry.args,
            env=merged_env,
            cwd=str(self.settings.root_dir),
        )

        try:
            read_stream, write_stream = await self._exit_stack.enter_async_context(
                stdio_client(params)
            )
            session = await self._exit_stack.enter_async_context(
                ClientSession(read_stream, write_stream)
            )
            await session.initialize()
            self._sessions[name] = session

            tools_resp = await session.list_tools()
            for tool in tools_resp.tools:
                full_name = f"{name}.{tool.name}"
                raw_schema = getattr(tool, "input_schema", None) or getattr(tool, "inputSchema", None)
                schema = (
                    raw_schema
                    if isinstance(raw_schema, dict)
                    else {"type": "object", "properties": {}}
                )
                self._tools[full_name] = RegisteredTool(
                    full_name=full_name,
                    server_name=name,
                    tool_name=tool.name,
                    description=tool.description or "",
                    input_schema=schema,
                )
            logger.info("Connected MCP server '%s' (%d tools)", name, len(tools_resp.tools))
        except Exception as exc:
            logger.warning("Failed to connect MCP server '%s': %s", name, exc)

    async def stop(self) -> None:
        """Gracefully close all MCP client sessions and child processes."""
        self._sessions.clear()
        self._tools.clear()
        if self._exit_stack is not None:
            try:
                await self._exit_stack.aclose()
            except Exception as exc:
                logger.debug("Error closing McpHost exit stack: %s", exc)
            finally:
                self._exit_stack = None

    async def restart(self, server_names: list[str] | None = None) -> None:
        async with self._lock:
            await self.stop()
            await self.start(server_names=server_names)

    def list_tools(self) -> list[RegisteredTool]:
        return list(self._tools.values())

    def to_openai_tools(self, allowed_servers: list[str] | None = None) -> list[dict[str, Any]]:
        """Format discovered MCP tools as OpenAI-compatible function-calling schemas."""
        tools: list[dict[str, Any]] = []
        for t in self._tools.values():
            if allowed_servers and t.server_name not in allowed_servers:
                continue
            # OpenAI function names prefer [a-zA-Z0-9_-]; map "." <-> "__" cleanly
            safe_fn_name = t.full_name.replace(".", "__")
            tools.append(
                {
                    "type": "function",
                    "function": {
                        "name": safe_fn_name,
                        "description": f"[{t.server_name}] {t.description}".strip(),
                        "parameters": t.input_schema,
                    },
                }
            )
        return tools

    def resolve_tool_name(self, name: str) -> str:
        """Map safe OpenAI tool name (server__tool) back to server.tool."""
        if name in self._tools:
            return name
        if "__" in name:
            candidate = name.replace("__", ".", 1)
            if candidate in self._tools:
                return candidate
        # Fallback match by bare tool_name if unique
        matches = [k for k, v in self._tools.items() if v.tool_name == name]
        if len(matches) == 1:
            return matches[0]
        return name

    async def call_tool(
        self,
        full_name: str,
        arguments: dict[str, Any] | None = None,
        device_id: str = "brain",
        from_untrusted_context: bool = False,
    ) -> dict[str, Any]:
        """Authorize via SafetyGate, execute the MCP tool, and emit TOOL_EVENTs."""
        resolved_name = self.resolve_tool_name(full_name)
        args = arguments or {}

        if resolved_name not in self._tools:
            raise KeyError(f"Unknown MCP tool: '{full_name}'")

        tool_meta = self._tools[resolved_name]
        session = self._sessions.get(tool_meta.server_name)
        if session is None:
            raise RuntimeError(f"MCP server '{tool_meta.server_name}' is not connected")

        # 1. Mandatory 3-Tier Safety Gate
        classification = await self.safety_gate.authorize(
            tool_name=resolved_name,
            args=args,
            device_id=device_id,
            from_untrusted_context=from_untrusted_context,
        )

        await self.event_bus.publish(
            WsEnvelope(
                type=MessageType.TOOL_EVENT,
                device_id="brain",
                payload={
                    "stage": "started",
                    "tool_name": resolved_name,
                    "tier": int(classification.tier),
                    "args": args,
                },
            )
        )

        # 2. Execute MCP tool
        result = await session.call_tool(tool_meta.tool_name, arguments=args)
        texts: list[str] = []
        for item in result.content:
            text_val = getattr(item, "text", None)
            if text_val is not None:
                texts.append(text_val)
            else:
                texts.append(str(item))
        output = "\n".join(texts)

        is_err = bool(getattr(result, "is_error", getattr(result, "isError", False)))
        payload_out = {
            "tool_name": resolved_name,
            "tier": int(classification.tier),
            "is_error": is_err,
            "output": output,
        }

        await self.event_bus.publish(
            WsEnvelope(
                type=MessageType.TOOL_EVENT,
                device_id="brain",
                payload={"stage": "finished", **payload_out},
            )
        )
        return payload_out

"""Phase 1 Integration Tests: Real stdio MCP servers, LangGraph DeepLoop, and FastAPI WS Auth."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from brain.core.config import load_settings
from brain.core.event_bus import EventBus
from brain.core.protocol import MessageType, PromptRequest, WsEnvelope
from brain.core.session import SessionManager
from brain.core.storage import SQLiteStore
from brain.llm.router import ChatResult, ModelRouter
from brain.main import BrainKernel, create_app
from brain.mcp_host.manager import McpHost
from brain.orchestrator.coordinator import Orchestrator
from brain.safety.gate import SafetyDeniedError, SafetyGate


class ScriptedTestRouter(ModelRouter):
    """Deterministic ModelRouter subclass driving real LangGraph + real MCP tool calls."""

    def __init__(self, settings, workspace_file: str) -> None:
        super().__init__(settings)
        self.workspace_file = workspace_file
        self.step = 0

    async def chat(
        self,
        messages: list[dict[str, Any]],
        slot: str = "fast",
        tools: list[dict[str, Any]] | None = None,
        temperature: float | None = None,
        max_tokens: int | None = None,
    ) -> ChatResult:
        self.step += 1
        if slot == "fast":
            return ChatResult(content="ESCALATE_DEEP", model_used="scripted-fast", slot="fast")

        # Deep Loop: Step 1 -> write file, Step 2 -> run safe shell ls, Step 3 -> summarize
        if self.step == 1:
            return ChatResult(
                content="",
                tool_calls=[
                    {
                        "id": "call_1",
                        "name": "linux_os_mcp__write_workspace_file",
                        "arguments": json.dumps({"path": self.workspace_file, "content": "OpenAgentOS Phase 1 OK\n"}),
                    }
                ],
                model_used="scripted-reasoning",
                slot="reasoning",
            )
        if self.step == 2:
            return ChatResult(
                content="",
                tool_calls=[
                    {
                        "id": "call_2",
                        "name": "linux_os_mcp__run_shell",
                        "arguments": json.dumps({"command": f"cat {self.workspace_file}"}),
                    }
                ],
                model_used="scripted-reasoning",
                slot="reasoning",
            )
        return ChatResult(
            content=f"Verified workspace file {self.workspace_file} was written and read back cleanly.",
            model_used="scripted-reasoning",
            slot="reasoning",
        )


@pytest.mark.asyncio
async def test_real_mcp_servers_and_safety_gate(tmp_path: Path):
    settings = load_settings()
    settings.workspace_dir = (tmp_path / "workspace").resolve()
    settings.workspace_dir.mkdir(parents=True, exist_ok=True)
    settings.db_path = tmp_path / "mcp_test.db"

    store = SQLiteStore(settings.db_path)
    bus = EventBus()
    gate = SafetyGate(settings=settings, store=store, event_bus=bus)
    host = McpHost(settings=settings, safety_gate=gate, event_bus=bus)

    await host.start(server_names=["linux_os_mcp", "scheduler_events_mcp"])
    try:
        tool_names = {t.full_name for t in host.list_tools()}
        assert "linux_os_mcp.run_shell" in tool_names
        assert "linux_os_mcp.write_workspace_file" in tool_names
        assert "linux_os_mcp.get_system_telemetry" in tool_names
        assert "scheduler_events_mcp.create_job" in tool_names

        # 1. Tier-1 write inside workspace succeeds without blocking
        w_res = await host.call_tool(
            "linux_os_mcp.write_workspace_file",
            {"path": "hello.txt", "content": "hello phase 1"},
        )
        assert not w_res["is_error"]
        assert (settings.workspace_dir / "hello.txt").read_text() == "hello phase 1"

        # 2. Tier-0 telemetry succeeds
        tel = await host.call_tool("linux_os_mcp.get_system_telemetry", {})
        tel_data = json.loads(tel["output"])
        assert "ram_total_gb" in tel_data

        # 3. Scheduler MCP job create -> list -> delete
        job_res = await host.call_tool(
            "scheduler_events_mcp.create_job",
            {"name": "heartbeat", "schedule_expr": "every 10m", "prompt": "check telemetry"},
        )
        job_id = json.loads(job_res["output"])["job_id"]
        jobs = json.loads((await host.call_tool("scheduler_events_mcp.list_jobs", {}))["output"])
        assert any(j["job_id"] == job_id for j in jobs)
        await host.call_tool("scheduler_events_mcp.delete_job", {"job_id": job_id})

        # 4. Dangerous rm -rf blocks on Tier 2 and raises SafetyDeniedError if denied
        seen: list[WsEnvelope] = []

        async def _on_req(e: WsEnvelope) -> None:
            seen.append(e)

        await bus.subscribe(MessageType.APPROVAL_REQUEST, _on_req)
        danger_task = asyncio.create_task(
            host.call_tool("linux_os_mcp.run_shell", {"command": "rm -rf /tmp/should_block"})
        )
        for _ in range(20):
            if seen:
                break
            await asyncio.sleep(0.02)
        assert len(seen) == 1
        assert not danger_task.done()
        resolved = await gate.resolve_latest_verbal(False, decided_by="test-deny")
        assert resolved is True
        with pytest.raises(SafetyDeniedError):
            await danger_task
    finally:
        await host.stop()
        store.close()


@pytest.mark.asyncio
async def test_langgraph_deep_loop_multistep_execution(tmp_path: Path):
    settings = load_settings()
    settings.workspace_dir = (tmp_path / "workspace").resolve()
    settings.workspace_dir.mkdir(parents=True, exist_ok=True)
    settings.db_path = tmp_path / "deep_test.db"

    store = SQLiteStore(settings.db_path)
    bus = EventBus()
    gate = SafetyGate(settings=settings, store=store, event_bus=bus)
    host = McpHost(settings=settings, safety_gate=gate, event_bus=bus)
    await host.start(server_names=["linux_os_mcp"])

    try:
        router = ScriptedTestRouter(settings, workspace_file="phase1_verify.txt")
        session_mgr = SessionManager(store)
        orch = Orchestrator(
            router=router,
            mcp_host=host,
            safety_gate=gate,
            session_mgr=session_mgr,
            store=store,
            event_bus=bus,
        )

        resp = await orch.handle_prompt(
            PromptRequest(
                text="Write phase1_verify.txt and then read it back via shell",
                session_id="e2e",
                mode="deep",
            )
        )
        assert resp.loop_used == "deep"
        assert len(resp.tool_calls) == 2
        assert "OpenAgentOS Phase 1 OK" in resp.tool_calls[1]["output"]
        assert "Verified workspace file" in resp.reply
    finally:
        await host.stop()
        store.close()


def test_fastapi_auth_and_websocket_registration(tmp_path: Path):
    settings = load_settings()
    settings.token = "secret-phase1-token"
    settings.workspace_dir = (tmp_path / "workspace").resolve()
    settings.workspace_dir.mkdir(parents=True, exist_ok=True)
    settings.db_path = tmp_path / "api_test.db"

    kernel = BrainKernel(
        settings=settings,
        mcp_servers_filter=["linux_os_mcp"],
        enable_mdns=False,
    )
    app = create_app(kernel)

    with TestClient(app) as client:
        # Health is open
        r_health = client.get("/health")
        assert r_health.status_code == 200
        assert r_health.json()["mcp_tools"] > 0

        # Protected endpoints reject missing/wrong token
        assert client.get("/api/status").status_code == 401
        assert (
            client.get("/api/status", headers={"Authorization": "Bearer secret-phase1-token"}).status_code
            == 200
        )

        # WebSocket rejects unauthorized token
        with pytest.raises(Exception):
            with client.websocket_connect("/ws?token=wrong-token"):
                pass

        # WebSocket accepts valid token and registers device
        with client.websocket_connect("/ws?token=secret-phase1-token") as ws:
            ws.send_text(
                WsEnvelope(
                    type=MessageType.DEVICE_REGISTER,
                    device_id="laptop-test",
                    payload={"device_type": "laptop", "name": "Test Laptop", "capabilities": ["shell"]},
                ).model_dump_json()
            )
            ack = WsEnvelope.model_validate_json(ws.receive_text())
            assert ack.type == MessageType.DEVICE_REGISTER
            assert ack.payload["status"] == "registered"

            ws.send_text(WsEnvelope(type=MessageType.PING, device_id="laptop-test").model_dump_json())
            pong = WsEnvelope.model_validate_json(ws.receive_text())
            assert pong.type == MessageType.PONG

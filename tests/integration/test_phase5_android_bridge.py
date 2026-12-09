"""Phase 5 Verification Gate: Laptop <-> Android WebSocket bridge, Tier-2 gating & cross-device rules."""

from __future__ import annotations

import asyncio
import json
import socket
import threading
from pathlib import Path

import pytest
import uvicorn
import websockets

from brain.core.config import load_settings
from brain.core.protocol import (
    ApprovalDecision,
    MessageType,
    PromptRequest,
    PromptResponse,
    WsEnvelope,
)
from brain.main import BrainKernel, create_app


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


@pytest.mark.asyncio
async def test_android_websocket_bridge_and_cross_device_trigger(tmp_path: Path):
    port = _free_port()
    settings = load_settings()
    settings.host = "127.0.0.1"
    settings.port = port
    settings.token = "phase5-secret-token"
    settings.workspace_dir = (tmp_path / "workspace").resolve()
    settings.workspace_dir.mkdir(parents=True, exist_ok=True)
    settings.db_path = tmp_path / "phase5.db"
    settings.chroma_path = tmp_path / "chroma"

    kernel = BrainKernel(
        settings=settings,
        mcp_servers_filter=["android_bridge_mcp", "scheduler_events_mcp"],
        enable_mdns=False,
        enable_voice=False,
    )
    triggered_prompts: list[str] = []

    async def _capture_prompt(req: PromptRequest) -> PromptResponse:
        triggered_prompts.append(req.text)
        return PromptResponse(task_id="rule-hit", session_id=req.session_id, reply="OK", loop_used="fast")

    kernel.scheduler_engine.prompt_callback = _capture_prompt

    app = create_app(kernel)
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
    server = uvicorn.Server(config)
    srv_thread = threading.Thread(target=server.run, daemon=True)
    srv_thread.start()

    # Wait for server startup
    for _ in range(50):
        if server.started:
            break
        await asyncio.sleep(0.05)
    assert server.started

    android_commands_received: list[str] = []

    async def _mock_android_device(stop_ev: asyncio.Event):
        uri = f"ws://127.0.0.1:{port}/ws?token={settings.token}"
        async with websockets.connect(uri) as ws:
            await ws.send(
                WsEnvelope(
                    type=MessageType.DEVICE_REGISTER,
                    device_id="android-pixel-mock",
                    payload={
                        "device_id": "android-pixel-mock",
                        "device_type": "android",
                        "name": "Mock Pixel 8",
                        "capabilities": ["accessibility", "notifications"],
                    },
                ).model_dump_json()
            )
            _reg_ack = await ws.recv()

            while not stop_ev.is_set():
                try:
                    raw = await asyncio.wait_for(ws.recv(), timeout=0.1)
                except TimeoutError:
                    continue
                env = WsEnvelope.model_validate_json(raw)
                if env.type == MessageType.DEVICE_COMMAND:
                    cmd = env.payload.get("command", "")
                    args = env.payload.get("args", {})
                    android_commands_received.append(cmd)
                    result_payload = {"request_id": env.id, "command": cmd}
                    if cmd == "get_ui_tree":
                        result_payload.update(
                            {
                                "count": 2,
                                "elements": [
                                    {"id": 0, "class": "EditText", "text": "", "clickable": True, "editable": True},
                                    {"id": 1, "class": "Button", "text": "Send", "clickable": True, "editable": False},
                                ],
                            }
                        )
                    elif cmd == "tap_element":
                        result_payload.update({"status": "tapped", "element_id": args.get("element_id")})
                    elif cmd == "get_notifications":
                        result_payload.update(
                            {"count": 1, "notifications": [{"key": "n1", "title": "Bank", "text": "OTP 492817"}]}
                        )
                    await ws.send(
                        WsEnvelope(
                            type=MessageType.DEVICE_RESULT,
                            device_id="android-pixel-mock",
                            payload=result_payload,
                        ).model_dump_json()
                    )

    stop_ev = asyncio.Event()
    android_task = asyncio.create_task(_mock_android_device(stop_ev))

    try:
        # Wait for mock android device registration
        for _ in range(30):
            devs = await kernel.device_registry.list_devices()
            if any(d.device_type == "android" for d in devs):
                break
            await asyncio.sleep(0.05)

        # 1. Tier-0 get_ui_tree routed over WebSocket to mock Android
        ui_res = json.loads((await kernel.mcp_host.call_tool("android_bridge_mcp.get_ui_tree", {}))["output"])
        assert ui_res["transport"] == "websocket"
        assert ui_res["count"] == 2

        # 2. Tier-2 tap_element blocks until approved, then executes on mock Android
        tap_task = asyncio.create_task(
            kernel.mcp_host.call_tool("android_bridge_mcp.tap_element", {"element_id": 1})
        )
        for _ in range(30):
            if await kernel.safety_gate.list_pending():
                break
            await asyncio.sleep(0.03)
        pending = await kernel.safety_gate.list_pending()
        assert len(pending) == 1
        assert not tap_task.done()
        await kernel.safety_gate.resolve_approval(
            ApprovalDecision(request_id=pending[0].request_id, approved=True, decided_by="phase5-test")
        )
        tap_out = json.loads((await tap_task)["output"])
        assert tap_out["status"] == "tapped"
        assert tap_out["element_id"] == 1
        assert "tap_element" in android_commands_received

        # 3. Cross-device OTP notification rule test
        await kernel.mcp_host.call_tool(
            "scheduler_events_mcp.add_cross_device_rule",
            {
                "rule_name": "OTP Sync",
                "trigger_type": "android_notification",
                "pattern": r"OTP.*?(\d{6})",
                "action_prompt": "Copy OTP {match} to laptop clipboard",
            },
        )

        # Send notification event from a second authenticated WS client (representing Android NotificationListener)
        async with websockets.connect(f"ws://127.0.0.1:{port}/ws?token={settings.token}") as notif_ws:
            await notif_ws.send(
                WsEnvelope(
                    type=MessageType.DEVICE_EVENT,
                    device_id="android-pixel-mock",
                    payload={
                        "event_type": "android_notification",
                        "text": "com.bank.app: Security — Your OTP code is 492817",
                    },
                ).model_dump_json()
            )
            await asyncio.sleep(0.2)

        assert any("Copy OTP 492817 to laptop clipboard" in p for p in triggered_prompts)
    finally:
        stop_ev.set()
        await android_task
        server.should_exit = True
        srv_thread.join(timeout=3)

"""Phase 3 Verification Gate: Playwright DOM indexing, GUI SoM, Productivity MCP & Persistent Memory."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

from brain.core.config import load_settings
from brain.core.event_bus import EventBus
from brain.core.protocol import ApprovalDecision, MessageType, WsEnvelope
from brain.core.storage import SQLiteStore
from brain.mcp_host.manager import McpHost
from brain.memory.engine import MemoryEngine
from brain.safety.gate import SafetyGate


class _DemoPageHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        html = """<!doctype html>
<html>
<head><title>OpenAgentOS Test Portal</title></head>
<body>
  <h1>Release Metrics</h1>
  <p>OpenAgentOS v0.1 achieved 100 percent local zero-cost execution.</p>
  <form onsubmit="event.preventDefault(); document.getElementById('status').innerText='Submitted: ' + document.getElementById('q').value;">
    <input id="q" type="text" placeholder="Enter note" />
    <button type="submit">Submit Note</button>
  </form>
  <p id="status">Idle</p>
</body>
</html>"""
        body = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args) -> None:
        pass


@pytest.fixture
def local_web_server():
    server = HTTPServer(("127.0.0.1", 0), _DemoPageHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{port}/"
    server.shutdown()
    server.server_close()


@pytest.mark.asyncio
async def test_playwright_extraction_to_summary_file_and_gui_productivity(
    tmp_path: Path, local_web_server: str
):
    settings = load_settings()
    settings.workspace_dir = (tmp_path / "workspace").resolve()
    settings.workspace_dir.mkdir(parents=True, exist_ok=True)
    settings.db_path = tmp_path / "phase3.db"
    settings.chroma_path = tmp_path / "chroma"

    store = SQLiteStore(settings.db_path)
    bus = EventBus()
    gate = SafetyGate(settings=settings, store=store, event_bus=bus)
    host = McpHost(settings=settings, safety_gate=gate, event_bus=bus)

    # Auto-approve Tier-2 browser interaction requests from simulated user click
    async def _approve_browser(env: WsEnvelope) -> None:
        req_id = env.payload["request_id"]
        await gate.resolve_approval(
            ApprovalDecision(request_id=req_id, approved=True, decided_by="phase3-test")
        )

    await bus.subscribe(MessageType.APPROVAL_REQUEST, _approve_browser)
    await host.start(
        server_names=["linux_os_mcp", "browser_mcp", "linux_gui_mcp", "productivity_dev_mcp"]
    )
    try:
        # 1. Navigate & index interactive DOM elements via browser_mcp
        nav = json.loads((await host.call_tool("browser_mcp.navigate", {"url": local_web_server}))["output"])
        assert nav["status"] == 200
        assert nav["title"] == "OpenAgentOS Test Portal"

        indexed = json.loads((await host.call_tool("browser_mcp.get_indexed_elements", {}))["output"])
        assert indexed["count"] >= 2
        input_idx = next(el["index"] for el in indexed["elements"] if el["tag"] == "input")
        btn_idx = next(el["index"] for el in indexed["elements"] if el["tag"] == "button")

        # 2. Fill and click using numeric DOM indices (enforced through Tier-2 SafetyGate)
        await host.call_tool("browser_mcp.fill_element", {"index": input_idx, "text": "Phase3OK"})
        await host.call_tool("browser_mcp.click_element", {"index": btn_idx})

        md = (await host.call_tool("browser_mcp.extract_page_markdown", {}))["output"]
        assert "Release Metrics" in md
        assert "Submitted: Phase3OK" in md

        # 3. Write summary file into workspace via linux_os_mcp
        await host.call_tool(
            "linux_os_mcp.write_workspace_file",
            {"path": "web_summary.md", "content": md},
        )
        summary_file = settings.workspace_dir / "web_summary.md"
        assert summary_file.exists()
        assert "Submitted: Phase3OK" in summary_file.read_text(encoding="utf-8")

        # 4. Linux GUI Set-of-Mark screenshot & AT-SPI2 inspection
        at_res = json.loads((await host.call_tool("linux_gui_mcp.get_accessibility_tree", {}))["output"])
        assert "backend" in at_res
        som_res = json.loads(
            (await host.call_tool("linux_gui_mcp.take_screenshot", {"annotate_som": True, "filename": "som.png"}))["output"]
        )
        assert Path(som_res["path"]).exists()
        assert som_res["som"]["marks_count"] == 48

        # 5. Productivity MCP: ICS calendar + CSV->JSON transform
        await host.call_tool(
            "productivity_dev_mcp.add_calendar_event",
            {
                "title": "OpenAgentOS Review",
                "start_iso": "2026-12-02T10:00:00+00:00",
                "end_iso": "2026-12-02T11:00:00+00:00",
            },
        )
        cal = json.loads((await host.call_tool("productivity_dev_mcp.list_calendar_events", {}))["output"])
        assert any(ev["summary"] == "OpenAgentOS Review" for ev in cal["events"])

        csv_file = settings.workspace_dir / "metrics.csv"
        csv_file.write_text("metric,value\ntests,100\n", encoding="utf-8")
        tr = json.loads(
            (
                await host.call_tool(
                    "productivity_dev_mcp.transform_data",
                    {"input_path": str(csv_file), "output_format": "json"},
                )
            )["output"]
        )
        assert tr["records"] == 1
        assert json.loads((settings.workspace_dir / "metrics.json").read_text())[0]["metric"] == "tests"
    finally:
        await host.stop()
        store.close()


@pytest.mark.asyncio
async def test_memory_and_skill_recall_across_restarts(tmp_path: Path):
    settings = load_settings()
    settings.db_path = tmp_path / "mem_restart.db"
    settings.chroma_path = tmp_path / "chroma_restart"

    # Session 1: store preference and procedural skill
    store1 = SQLiteStore(settings.db_path)
    mem1 = MemoryEngine(settings=settings, store=store1, router=None)
    await mem1.add_memory(
        text="User prefers the Neon Pulse UI theme and concise bullet-point answers.",
        user_id="akash",
        category="preference",
    )
    await mem1.save_procedural_skill(
        name="summarize_web_page",
        description="Navigate to a URL with browser_mcp, extract markdown, and save summary to workspace.",
        steps=[{"tool": "browser_mcp.navigate"}, {"tool": "browser_mcp.extract_page_markdown"}],
    )
    store1.close()
    del mem1

    # Session 2 (fresh instances simulating daemon restart)
    store2 = SQLiteStore(settings.db_path)
    mem2 = MemoryEngine(settings=settings, store=store2, router=None)
    recalled = await mem2.search_memories("What UI theme does the user prefer?", user_id="akash", limit=2)
    assert len(recalled) >= 1
    assert "Neon Pulse" in recalled[0]["text"]

    skills = await mem2.search_skills("extract markdown from webpage", limit=1)
    assert len(skills) == 1
    assert skills[0]["name"] == "summarize_web_page"
    store2.close()

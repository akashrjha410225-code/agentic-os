"""Integration tests for built-in OS App APIs (Terminal, Files, Telemetry, Browser)."""

from __future__ import annotations

import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from fastapi.testclient import TestClient

from brain.core.config import load_settings
from brain.main import BrainKernel, create_app


class _SimpleHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        html = b"<html><head><title>OS Browser App</title></head><body><h1>Inside OpenAgentOS</h1><button>Click Me</button></body></html>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(html)))
        self.end_headers()
        self.wfile.write(html)

    def log_message(self, format: str, *args) -> None:
        pass


def test_builtin_os_apps_apis(tmp_path: Path):
    srv = HTTPServer(("127.0.0.1", 0), _SimpleHandler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()

    settings = load_settings()
    settings.token = "os-apps-token"
    settings.workspace_dir = (tmp_path / "workspace").resolve()
    settings.workspace_dir.mkdir(parents=True, exist_ok=True)
    settings.db_path = tmp_path / "os_apps.db"
    settings.chroma_path = tmp_path / "chroma"

    kernel = BrainKernel(
        settings=settings,
        mcp_servers_filter=["linux_os_mcp", "browser_mcp"],
        enable_mdns=False,
        enable_voice=False,
    )
    app = create_app(kernel)
    headers = {"Authorization": "Bearer os-apps-token"}

    try:
        with TestClient(app) as client:
            # 1. Telemetry
            tel = client.get("/api/telemetry", headers=headers)
            assert tel.status_code == 200
            assert "cpu_percent" in tel.json()

            # 2. Files App CRUD
            mk = client.post("/api/workspace/mkdir", json={"path": "notes"}, headers=headers)
            assert mk.status_code == 200
            wr = client.post("/api/workspace/write", json={"path": "notes/todo.txt", "content": "Finish OS"}, headers=headers)
            assert wr.status_code == 200
            rd = client.get("/api/workspace/read?path=notes/todo.txt", headers=headers)
            assert rd.status_code == 200
            assert rd.json()["content"] == "Finish OS"
            ls = client.get("/api/workspace/files?subpath=notes", headers=headers)
            assert any(e["name"] == "todo.txt" for e in ls.json()["entries"])

            # 3. Terminal App safe command
            term = client.post("/api/terminal/exec", json={"command": "ls -la"}, headers=headers)
            assert term.status_code == 200
            assert term.json()["exit_code"] == 0
            assert "notes" in term.json()["stdout"]

            # 4. Built-in Browser App
            br = client.post(
                "/api/browser/action",
                json={"action": "navigate", "url": f"http://127.0.0.1:{port}/"},
                headers=headers,
            )
            assert br.status_code == 200
            bdata = br.json()
            assert bdata["title"] == "OS Browser App"
            assert len(bdata["screenshot_b64"]) > 100
            assert len(bdata["elements"]) >= 1
    finally:
        srv.shutdown()
        srv.server_close()

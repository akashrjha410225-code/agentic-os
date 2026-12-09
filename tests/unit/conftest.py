"""Shared fixtures for OS-services (brain.osd) tests: a bare FastAPI app with a stub kernel."""

from __future__ import annotations

import hmac
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI, Header, HTTPException
from fastapi.testclient import TestClient

from brain.core.config import load_settings
from brain.core.event_bus import EventBus
from brain.core.storage import SQLiteStore
from brain.osd import auth as osd_auth
from brain.osd import mount
from brain.safety.gate import SafetyGate

TOKEN = "osd-test-token"


class _Mem:
    async def search_memories(self, query: str, user_id: str = "default", limit: int = 5) -> list[dict[str, Any]]:
        return [{"id": "m1", "text": f"remembered {query}", "metadata": {"category": "fact"}, "distance": 0.1}]


class _Router:
    async def list_available_models(self) -> list[str]:
        return ["test-model"]


class _Host:
    _sessions: dict[str, Any] = {}

    def list_tools(self) -> list[Any]:
        return []


class OsdEnv:
    def __init__(self, kernel: Any, app: FastAPI, client: TestClient, events: list[Any]) -> None:
        self.kernel, self.app, self.client, self.events = kernel, app, client, events
        self.home = None

    def kinds(self, kind: str) -> list[dict[str, Any]]:
        return [e.payload for e in self.events if e.type.value == "os_event" and e.payload.get("kind") == kind]


@pytest.fixture
def osd(tmp_path, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("OPENAGENT_POWER_ACTIONS", "")
    osd_auth._fails.clear()

    settings = load_settings()
    settings.token = TOKEN
    settings.workspace_dir = (tmp_path / "workspace").resolve()
    settings.workspace_dir.mkdir(parents=True, exist_ok=True)
    settings.db_path = tmp_path / "osd.db"
    store = SQLiteStore(settings.db_path)
    bus = EventBus()
    events: list[Any] = []

    async def collect(env: Any) -> None:
        events.append(env)

    bus._wildcard_subscribers.append(collect)
    kernel = SimpleNamespace(
        settings=settings, store=store, event_bus=bus, memory_engine=_Mem(), router=_Router(),
        mcp_host=_Host(), safety_gate=SafetyGate(settings=settings, store=store, event_bus=bus),
    )  # fmt: skip

    def verify_bearer(authorization: str | None = Header(default=None)) -> None:
        if not authorization or not hmac.compare_digest(authorization, f"Bearer {TOKEN}"):
            raise HTTPException(401, "Invalid or missing OPENAGENT_TOKEN")

    app = FastAPI()
    mount(app, kernel, verify_bearer)
    # entering the client keeps one event loop alive, so background tasks (approval flows) can complete
    with TestClient(app, headers={"Authorization": f"Bearer {TOKEN}"}) as client:
        env = OsdEnv(kernel, app, client, events)
        env.home = home
        yield env
    store.close()

"""Unit tests for ModelRouter, SQLiteStore, and unified SessionManager."""

from __future__ import annotations

from pathlib import Path

import pytest

from brain.core.config import load_settings
from brain.core.session import SessionManager
from brain.core.storage import SQLiteStore
from brain.llm.router import ModelRouter


def test_model_router_slots_and_override(monkeypatch, tmp_path: Path):
    monkeypatch.setenv("OPENAI_COMPAT_BASE_URL", "http://127.0.0.1:9999/v1")
    monkeypatch.setenv("OPENAI_COMPAT_API_KEY", "custom-key")
    settings = load_settings()
    router = ModelRouter(settings)

    assert router.base_url == "http://127.0.0.1:9999/v1"
    assert router.get_slot_config("fast").model == "qwen2.5:1.5b"
    assert router.get_slot_config("reasoning").model == "qwen2.5:3b"
    assert router.get_slot_config("vision").model == "moondream:latest"
    assert router.get_embedding_model() == "nomic-embed-text"


@pytest.mark.asyncio
async def test_unified_voice_text_session_thread(tmp_path: Path):
    store = SQLiteStore(tmp_path / "session.db")
    mgr = SessionManager(store)

    await mgr.append_user_message("main", "Check disk space", source="voice", device_id="android-1")
    await mgr.append_assistant_message("main", "Free space is 220 GB.")
    await mgr.append_user_message("main", "Now save that to report.md", source="text", device_id="laptop")

    history = await mgr.get_llm_history("main")
    assert len(history) == 3
    assert history[0] == {"role": "user", "content": "Check disk space"}
    assert history[1] == {"role": "assistant", "content": "Free space is 220 GB."}
    assert history[2] == {"role": "user", "content": "Now save that to report.md"}

    await store.save_skill("disk_report", "Write disk telemetry to report.md", [{"tool": "get_system_telemetry"}])
    skills = await store.list_skills()
    assert len(skills) == 1
    assert skills[0]["name"] == "disk_report"
    store.close()

"""Unified multimodal SessionManager (voice + text share the exact same thread)."""

from __future__ import annotations

from typing import Any

from brain.core.storage import SQLiteStore


class SessionManager:
    """Manages unified conversation history across voice and written inputs."""

    def __init__(self, store: SQLiteStore) -> None:
        self.store = store

    async def append_user_message(
        self,
        session_id: str,
        content: str,
        source: str = "text",
        device_id: str = "laptop",
        metadata: dict[str, Any] | None = None,
    ) -> int:
        return await self.store.add_message(
            session_id=session_id,
            role="user",
            content=content,
            source=source,
            device_id=device_id,
            metadata=metadata,
        )

    async def append_assistant_message(
        self,
        session_id: str,
        content: str,
        source: str = "brain",
        metadata: dict[str, Any] | None = None,
    ) -> int:
        return await self.store.add_message(
            session_id=session_id,
            role="assistant",
            content=content,
            source=source,
            device_id="brain",
            metadata=metadata,
        )

    async def get_llm_history(self, session_id: str, limit: int = 16) -> list[dict[str, str]]:
        rows = await self.store.get_recent_messages(session_id, limit=limit)
        return [{"role": r["role"], "content": r["content"]} for r in rows]

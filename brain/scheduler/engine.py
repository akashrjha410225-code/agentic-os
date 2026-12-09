"""Polls scheduled_events_outbox and evaluates cross-device trigger rules."""

from __future__ import annotations

import asyncio
import logging
import re
import sqlite3
from collections.abc import Awaitable, Callable
from pathlib import Path

from brain.core.protocol import PromptRequest

logger = logging.getLogger(__name__)


class SchedulerEngine:
    """Bridges APScheduler/watchdog SQLite outbox events into the Orchestrator."""

    def __init__(
        self,
        db_path: Path,
        prompt_callback: Callable[[PromptRequest], Awaitable[object]],
        poll_interval: float = 1.5,
    ) -> None:
        self.db_path = db_path
        self.prompt_callback = prompt_callback
        self.poll_interval = poll_interval
        self._task: asyncio.Task[None] | None = None
        self._running = False

    def _conn(self) -> sqlite3.Connection:
        c = sqlite3.connect(str(self.db_path), check_same_thread=False)
        c.row_factory = sqlite3.Row
        return c

    async def start(self) -> None:
        if self._running:
            return
        self._running = True
        self._task = asyncio.create_task(self._poll_loop())

    async def stop(self) -> None:
        self._running = False
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def _poll_loop(self) -> None:
        while self._running:
            try:
                await self.process_outbox_once()
            except Exception as exc:
                logger.debug("SchedulerEngine poll tick error: %s", exc)
            await asyncio.sleep(self.poll_interval)

    async def process_outbox_once(self) -> int:
        if not self.db_path.exists():
            return 0
        conn = self._conn()
        try:
            tables = {
                r[0]
                for r in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).fetchall()
            }
            if "scheduled_events_outbox" not in tables:
                return 0

            rows = conn.execute(
                """
                SELECT id, source_type, source_id, prompt, payload_json
                FROM scheduled_events_outbox
                WHERE processed = 0
                ORDER BY id ASC
                LIMIT 10
                """
            ).fetchall()

            count = 0
            for row in rows:
                conn.execute(
                    "UPDATE scheduled_events_outbox SET processed = 1 WHERE id = ?",
                    (row["id"],),
                )
                conn.commit()
                count += 1
                req = PromptRequest(
                    text=row["prompt"],
                    session_id=f"trigger-{row['source_type']}",
                    source="scheduler",
                    target_device="laptop",
                    mode="auto",
                )
                asyncio.create_task(self.prompt_callback(req))
            return count
        finally:
            conn.close()

    async def evaluate_cross_device_event(self, trigger_type: str, text: str) -> int:
        """Evaluate an incoming event (e.g. android_notification) against stored rules."""
        if not self.db_path.exists():
            return 0
        conn = self._conn()
        try:
            tables = {
                r[0]
                for r in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).fetchall()
            }
            if "cross_device_rules" not in tables:
                return 0

            rows = conn.execute(
                "SELECT rule_id, rule_name, pattern, action_prompt FROM cross_device_rules WHERE trigger_type = ?",
                (trigger_type,),
            ).fetchall()

            triggered = 0
            for r in rows:
                m = re.search(r["pattern"], text, re.IGNORECASE)
                if m:
                    captured = m.group(1) if m.groups() else m.group(0)
                    prompt = r["action_prompt"].replace("{match}", captured).replace("{text}", text)
                    triggered += 1
                    await self.prompt_callback(
                        PromptRequest(
                            text=prompt,
                            session_id=f"rule-{r['rule_id']}",
                            source="cross_device_rule",
                            target_device="laptop",
                            mode="auto",
                        )
                    )
            return triggered
        finally:
            conn.close()

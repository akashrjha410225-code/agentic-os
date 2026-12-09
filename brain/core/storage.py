"""SQLite persistence layer for sessions, messages, tasks, skills, and safety audit logs."""

from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path
from typing import Any

from brain.core.protocol import utc_now_iso


class SQLiteStore:
    """Lightweight async-friendly SQLite state store for the Brain daemon."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = asyncio.Lock()
        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        cur = self._conn.cursor()
        cur.executescript(
            """
            PRAGMA journal_mode=WAL;
            PRAGMA foreign_keys=ON;

            CREATE TABLE IF NOT EXISTS sessions (
                session_id TEXT PRIMARY KEY,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                metadata_json TEXT NOT NULL DEFAULT '{}'
            );

            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                session_id TEXT NOT NULL,
                role TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'text',
                device_id TEXT NOT NULL DEFAULT 'laptop',
                content TEXT NOT NULL,
                metadata_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tasks (
                task_id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                prompt TEXT NOT NULL,
                loop_used TEXT NOT NULL,
                status TEXT NOT NULL,
                result TEXT DEFAULT '',
                steps_json TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                request_id TEXT NOT NULL,
                tool_name TEXT NOT NULL,
                tier INTEGER NOT NULL,
                decision TEXT NOT NULL,
                reason TEXT NOT NULL DEFAULT '',
                args_json TEXT NOT NULL DEFAULT '{}',
                device_id TEXT NOT NULL DEFAULT 'brain',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS skills (
                name TEXT PRIMARY KEY,
                description TEXT NOT NULL,
                steps_json TEXT NOT NULL,
                parameters_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL
            );
            """
        )
        self._conn.commit()

    async def ensure_session(self, session_id: str) -> None:
        now = utc_now_iso()
        async with self._lock:
            self._conn.execute(
                """
                INSERT INTO sessions(session_id, created_at, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(session_id) DO UPDATE SET updated_at = excluded.updated_at
                """,
                (session_id, now, now),
            )
            self._conn.commit()

    async def add_message(
        self,
        session_id: str,
        role: str,
        content: str,
        source: str = "text",
        device_id: str = "laptop",
        metadata: dict[str, Any] | None = None,
    ) -> int:
        await self.ensure_session(session_id)
        now = utc_now_iso()
        async with self._lock:
            cur = self._conn.execute(
                """
                INSERT INTO messages(session_id, role, source, device_id, content, metadata_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (session_id, role, source, device_id, content, json.dumps(metadata or {}), now),
            )
            self._conn.commit()
            return int(cur.lastrowid)

    async def get_recent_messages(self, session_id: str, limit: int = 20) -> list[dict[str, Any]]:
        async with self._lock:
            rows = self._conn.execute(
                """
                SELECT role, source, device_id, content, metadata_json, created_at
                FROM messages
                WHERE session_id = ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (session_id, limit),
            ).fetchall()
        result = []
        for row in reversed(rows):
            result.append(
                {
                    "role": row["role"],
                    "source": row["source"],
                    "device_id": row["device_id"],
                    "content": row["content"],
                    "metadata": json.loads(row["metadata_json"]),
                    "created_at": row["created_at"],
                }
            )
        return result

    async def upsert_task(
        self,
        task_id: str,
        session_id: str,
        prompt: str,
        loop_used: str,
        status: str,
        result: str = "",
        steps: list[dict[str, Any]] | None = None,
    ) -> None:
        now = utc_now_iso()
        async with self._lock:
            self._conn.execute(
                """
                INSERT INTO tasks(task_id, session_id, prompt, loop_used, status, result, steps_json, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(task_id) DO UPDATE SET
                    status = excluded.status,
                    result = excluded.result,
                    steps_json = excluded.steps_json,
                    updated_at = excluded.updated_at
                """,
                (task_id, session_id, prompt, loop_used, status, result, json.dumps(steps or []), now, now),
            )
            self._conn.commit()

    async def list_tasks(self, limit: int = 30) -> list[dict[str, Any]]:
        async with self._lock:
            rows = self._conn.execute(
                """
                SELECT task_id, session_id, prompt, loop_used, status, result, steps_json, created_at, updated_at
                FROM tasks
                ORDER BY updated_at DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [
            {
                "task_id": r["task_id"],
                "session_id": r["session_id"],
                "prompt": r["prompt"],
                "loop_used": r["loop_used"],
                "status": r["status"],
                "result": r["result"],
                "steps": json.loads(r["steps_json"]),
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            }
            for r in rows
        ]

    async def log_audit(
        self,
        request_id: str,
        tool_name: str,
        tier: int,
        decision: str,
        reason: str = "",
        args: dict[str, Any] | None = None,
        device_id: str = "brain",
    ) -> None:
        now = utc_now_iso()
        async with self._lock:
            self._conn.execute(
                """
                INSERT INTO audit_logs(request_id, tool_name, tier, decision, reason, args_json, device_id, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (request_id, tool_name, tier, decision, reason, json.dumps(args or {}), device_id, now),
            )
            self._conn.commit()

    async def get_audit_logs(self, limit: int = 50) -> list[dict[str, Any]]:
        async with self._lock:
            rows = self._conn.execute(
                """
                SELECT request_id, tool_name, tier, decision, reason, args_json, device_id, created_at
                FROM audit_logs
                ORDER BY id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [
            {
                "request_id": r["request_id"],
                "tool_name": r["tool_name"],
                "tier": r["tier"],
                "decision": r["decision"],
                "reason": r["reason"],
                "args": json.loads(r["args_json"]),
                "device_id": r["device_id"],
                "created_at": r["created_at"],
            }
            for r in rows
        ]

    async def save_skill(
        self, name: str, description: str, steps: list[dict[str, Any]], parameters: dict[str, Any] | None = None
    ) -> None:
        now = utc_now_iso()
        async with self._lock:
            self._conn.execute(
                """
                INSERT INTO skills(name, description, steps_json, parameters_json, created_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(name) DO UPDATE SET
                    description = excluded.description,
                    steps_json = excluded.steps_json,
                    parameters_json = excluded.parameters_json
                """,
                (name, description, json.dumps(steps), json.dumps(parameters or {}), now),
            )
            self._conn.commit()

    async def list_skills(self) -> list[dict[str, Any]]:
        async with self._lock:
            rows = self._conn.execute(
                "SELECT name, description, steps_json, parameters_json, created_at FROM skills ORDER BY name"
            ).fetchall()
        return [
            {
                "name": r["name"],
                "description": r["description"],
                "steps": json.loads(r["steps_json"]),
                "parameters": json.loads(r["parameters_json"]),
                "created_at": r["created_at"],
            }
            for r in rows
        ]

    def close(self) -> None:
        self._conn.close()

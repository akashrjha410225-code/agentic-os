"""Unified Orchestrator coordinating FastLoop, DeepLoop, Skills, Approvals, and Panic Stop."""

from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Any
from uuid import uuid4

import httpx

from brain.core.event_bus import EventBus
from brain.core.protocol import MessageType, PromptRequest, PromptResponse, WsEnvelope
from brain.core.session import SessionManager
from brain.core.storage import SQLiteStore
from brain.llm.router import ModelRouter
from brain.mcp_host.manager import McpHost
from brain.memory.engine import MemoryEngine
from brain.orchestrator.deep_loop import DeepLoop
from brain.orchestrator.fast_loop import FastLoop
from brain.orchestrator.intents import IntentEngine
from brain.safety.gate import SafetyGate

logger = logging.getLogger(__name__)

_APPROVE_VERBAL = re.compile(r"^\s*(approve|approved|yes approve|confirm)\s*[.!]?$", re.IGNORECASE)
_DENY_VERBAL = re.compile(r"^\s*(deny|denied|reject|cancel|no deny)\s*[.!]?$", re.IGNORECASE)


class Orchestrator:
    """Central task coordinator for unified voice and text prompts."""

    def __init__(
        self,
        router: ModelRouter,
        mcp_host: McpHost,
        safety_gate: SafetyGate,
        session_mgr: SessionManager,
        store: SQLiteStore,
        event_bus: EventBus,
        memory_engine: MemoryEngine | None = None,
    ) -> None:
        self.router = router
        self.mcp_host = mcp_host
        self.safety_gate = safety_gate
        self.session_mgr = session_mgr
        self.store = store
        self.event_bus = event_bus
        self.memory_engine = memory_engine
        self.fast_loop = FastLoop(router=router, mcp_host=mcp_host)
        self.deep_loop = DeepLoop(router=router, mcp_host=mcp_host, event_bus=event_bus)
        self._active_tasks: dict[str, asyncio.Task[PromptResponse]] = {}
        self._lock = asyncio.Lock()
        self._http: httpx.AsyncClient | None = None
        self.intents = IntentEngine(call_api=self._call_local_api, emit_ui=self._emit_ui)

    async def _call_local_api(self, method: str, path: str, body: dict[str, Any] | None = None) -> Any:
        """Loopback call to the brain's own REST API (keeps intents decoupled from service modules)."""
        if self._http is None:
            st = self.safety_gate.settings
            self._http = httpx.AsyncClient(
                base_url=f"http://127.0.0.1:{st.port}",
                headers={"Authorization": f"Bearer {st.token}"},
                timeout=4.0,
            )
        r = await self._http.request(method, path, json=body if method != "GET" else None)
        r.raise_for_status()
        return r.json() if r.content else None

    async def warmup(self) -> None:
        """Load the fast model + embedder into RAM so the first real request isn't a cold start."""
        async def _llm() -> None:
            try:
                await self.router.chat(messages=[{"role": "user", "content": "hi"}], slot="fast", max_tokens=1)
            except Exception as exc:
                logger.debug("fast-model warmup skipped: %s", exc)

        async def _mem() -> None:
            if self.memory_engine is None:
                return
            try:
                await asyncio.wait_for(self.memory_engine.search_memories("warmup", limit=1), timeout=20)
            except Exception as exc:
                logger.debug("memory warmup skipped: %s", exc)

        await asyncio.gather(_llm(), _mem())

    async def _emit_ui(self, payload: dict[str, Any]) -> None:
        await self.event_bus.publish(
            WsEnvelope(type=MessageType.OS_EVENT, device_id="brain", payload={"kind": "ui_command", **payload})
        )

    async def _instant(self, req: PromptRequest, t0: float) -> PromptResponse | None:
        """Model-free fast lane: runs before memory recall, history load and DB writes."""
        if req.mode == "deep" or req.target_device != "laptop":
            return None
        try:
            hit = await self.intents.try_handle(req.text)
        except Exception as exc:  # never let the fast lane break the slow lane
            logger.debug("intent engine skipped: %s", exc)
            return None
        if hit is None:
            return None
        task_id = str(uuid4())[:12]
        total = round((time.perf_counter() - t0) * 1000, 1)
        resp = PromptResponse(
            task_id=task_id,
            session_id=req.session_id,
            prompt=req.text,
            reply=hit.reply,
            loop_used="fast",
            tool_calls=hit.actions,
            timings={"path": "instant", "route_ms": hit.elapsed_ms, "total_ms": total},
        )
        await self.event_bus.publish(WsEnvelope(type=MessageType.RESPONSE, device_id="brain", payload=resp.model_dump()))
        # bookkeeping happens AFTER the user already has their answer
        asyncio.create_task(self._record_instant(task_id, req, hit.reply))
        return resp

    async def _record_instant(self, task_id: str, req: PromptRequest, reply: str) -> None:
        try:
            await self.session_mgr.append_user_message(
                session_id=req.session_id, content=req.text, source=req.source, device_id=req.target_device
            )
            await self.session_mgr.append_assistant_message(req.session_id, reply)
            await self.store.upsert_task(
                task_id=task_id, session_id=req.session_id, prompt=req.text, loop_used="fast", status="completed", result=reply
            )
        except Exception as exc:
            logger.debug("instant bookkeeping failed: %s", exc)

    async def handle_prompt(self, req: PromptRequest) -> PromptResponse:
        t0 = time.perf_counter()
        # 0. Instant lane (model-free, milliseconds) — before anything slow
        pending_now = await self.safety_gate.list_pending()
        if not pending_now:
            instant = await self._instant(req, t0)
            if instant is not None:
                return instant

        # 1. Check for verbal Tier-2 approval/denial shortcut when approvals are pending
        pending = await self.safety_gate.list_pending()
        if pending:
            if _APPROVE_VERBAL.match(req.text):
                await self.safety_gate.resolve_latest_verbal(True, decided_by=req.source)
                return PromptResponse(
                    task_id="approval-ack",
                    session_id=req.session_id,
                    reply="Approved pending action.",
                    loop_used="fast",
                )
            if _DENY_VERBAL.match(req.text):
                await self.safety_gate.resolve_latest_verbal(False, decided_by=req.source)
                return PromptResponse(
                    task_id="approval-ack",
                    session_id=req.session_id,
                    reply="Denied pending action.",
                    loop_used="fast",
                )

        # 2. Expand slash skills if prompt starts with /<skill_name>
        effective_prompt = req.text.strip()
        if effective_prompt.startswith("/"):
            parts = effective_prompt[1:].split(maxsplit=1)
            skill_name = parts[0]
            skill_args = parts[1] if len(parts) > 1 else ""
            skills = await self.store.list_skills()
            matched = next((s for s in skills if s["name"] == skill_name), None)
            if matched:
                effective_prompt = (
                    f"Execute saved skill '{skill_name}': {matched['description']}.\n"
                    f"Steps: {matched['steps']}\nUser arguments: {skill_args}"
                )

        task_id = str(uuid4())[:12]
        await self.session_mgr.append_user_message(
            session_id=req.session_id,
            content=req.text,
            source=req.source,
            device_id=req.target_device,
        )
        # history + semantic recall in parallel; recall is capped so a cold embedder can never stall a reply
        async def _recall() -> list[dict[str, Any]]:
            if self.memory_engine is None:
                return []
            try:
                return await asyncio.wait_for(self.memory_engine.search_memories(req.text, limit=3), timeout=0.9)
            except Exception:
                return []

        history, recalled = await asyncio.gather(self.session_mgr.get_llm_history(req.session_id, limit=14), _recall())
        # Exclude the just-appended message from prior history
        prior_history = history[:-1] if history else []

        # Inject relevant long-term semantic memories when available
        if self.memory_engine is not None:
            if recalled:
                mem_block = "\n".join(f"- {m['text']}" for m in recalled)
                prior_history = [
                    {"role": "system", "content": f"Relevant long-term memory:\n{mem_block}"},
                    *prior_history,
                ]

        await self.store.upsert_task(
            task_id=task_id,
            session_id=req.session_id,
            prompt=req.text,
            loop_used="fast" if req.mode == "fast" else "auto",
            status="running",
        )

        coro = self._execute_prompt(
            task_id=task_id,
            req=req,
            effective_prompt=effective_prompt,
            prior_history=prior_history,
            t0=t0,
        )
        task = asyncio.create_task(coro)
        async with self._lock:
            self._active_tasks[task_id] = task

        try:
            return await task
        except asyncio.CancelledError:
            await self.store.upsert_task(
                task_id=task_id,
                session_id=req.session_id,
                prompt=req.text,
                loop_used="aborted",
                status="aborted",
                result="Aborted by Panic Kill Switch.",
            )
            return PromptResponse(
                task_id=task_id,
                session_id=req.session_id,
                reply="Task aborted by Panic Kill Switch.",
                loop_used="aborted",
                aborted=True,
            )
        finally:
            async with self._lock:
                self._active_tasks.pop(task_id, None)

    async def _execute_prompt(
        self,
        task_id: str,
        req: PromptRequest,
        effective_prompt: str,
        prior_history: list[dict[str, str]],
        t0: float | None = None,
    ) -> PromptResponse:
        t_start = t0 if t0 is not None else time.perf_counter()
        # Try Fast Loop first unless deep mode requested
        fast_out = await self.fast_loop.run(
            prompt=effective_prompt,
            history=prior_history,
            device_id=req.target_device,
            mode=req.mode,
        )

        if fast_out.handled and not fast_out.escalate_to_deep:
            await self.store.upsert_task(
                task_id=task_id,
                session_id=req.session_id,
                prompt=req.text,
                loop_used="fast",
                status="completed",
                result=fast_out.reply,
            )
            await self.session_mgr.append_assistant_message(req.session_id, fast_out.reply)
            resp = PromptResponse(
                task_id=task_id,
                session_id=req.session_id,
                prompt=req.text,
                reply=fast_out.reply,
                loop_used="fast",
                open_window=fast_out.open_window,
                browser_refresh=fast_out.browser_refresh,
                tool_calls=fast_out.tool_calls,
                timings={"path": "llm", "total_ms": round((time.perf_counter() - t_start) * 1000, 1)},
            )
            await self.event_bus.publish(
                WsEnvelope(type=MessageType.RESPONSE, device_id="brain", payload=resp.model_dump())
            )
            return resp

        # Escalate to LangGraph Deep Loop
        await self.store.upsert_task(
            task_id=task_id,
            session_id=req.session_id,
            prompt=req.text,
            loop_used="deep",
            status="running",
        )
        deep_state = await self.deep_loop.run(
            task_id=task_id,
            prompt=effective_prompt,
            history=prior_history,
            device_id=req.target_device,
        )
        reply = deep_state["final_reply"]
        await self.store.upsert_task(
            task_id=task_id,
            session_id=req.session_id,
            prompt=req.text,
            loop_used="deep",
            status="completed",
            result=reply,
            steps=deep_state["steps"],
        )
        await self.session_mgr.append_assistant_message(req.session_id, reply)
        resp = PromptResponse(
            task_id=task_id,
            session_id=req.session_id,
            prompt=req.text,
            reply=reply,
            loop_used="deep",
            steps=deep_state["steps"],
            tool_calls=deep_state["tool_calls"],
            timings={"path": "deep", "total_ms": round((time.perf_counter() - t_start) * 1000, 1)},
        )
        await self.event_bus.publish(
            WsEnvelope(type=MessageType.RESPONSE, device_id="brain", payload=resp.model_dump())
        )
        return resp

    async def panic_stop(self) -> dict[str, int]:
        """Hardware panic kill switch: cancel pending approvals and active agent tasks."""
        cancelled_approvals = await self.safety_gate.panic_cancel_all()
        async with self._lock:
            tasks = list(self._active_tasks.values())
        cancelled_tasks = 0
        for t in tasks:
            if not t.done():
                t.cancel()
                cancelled_tasks += 1

        await self.event_bus.publish(
            WsEnvelope(
                type=MessageType.PANIC_STOP,
                device_id="brain",
                payload={
                    "cancelled_approvals": cancelled_approvals,
                    "cancelled_tasks": cancelled_tasks,
                },
            )
        )
        return {
            "cancelled_approvals": cancelled_approvals,
            "cancelled_tasks": cancelled_tasks,
        }

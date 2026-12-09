"""Pluggable ModelRouter supporting local Ollama (default) and OpenAI-compatible endpoints."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from typing import Any

import httpx
from openai import AsyncOpenAI
from pydantic import BaseModel, Field

from brain.core.config import AppSettings, EmbeddingSlotConfig, ModelSlotConfig

logger = logging.getLogger(__name__)


class ChatResult(BaseModel):
    content: str = ""
    tool_calls: list[dict[str, Any]] = Field(default_factory=list)
    model_used: str = ""
    slot: str = "fast"
    raw_usage: dict[str, Any] = Field(default_factory=dict)


class ModelRouter:
    """Routes logical slots (fast, reasoning, vision, embedding) to Ollama or OpenAI-compatible APIs."""

    def __init__(self, settings: AppSettings) -> None:
        self.settings = settings
        base_url = settings.openai_compat_base_url or settings.models.provider.base_url
        api_key = settings.openai_compat_api_key or settings.models.provider.api_key or "ollama"
        self.base_url = base_url.rstrip("/")
        self.client = AsyncOpenAI(
            base_url=self.base_url,
            api_key=api_key,
            timeout=float(settings.models.provider.timeout_seconds),
        )
        # Native Ollama API base (strip trailing /v1 if present)
        self.ollama_native_url = (
            self.base_url.removesuffix("/v1")
        )

    def get_slot_config(self, slot: str) -> ModelSlotConfig:
        cfg = self.settings.models.slots.get(slot)
        if isinstance(cfg, ModelSlotConfig):
            return cfg
        return ModelSlotConfig(model="qwen2.5:1.5b")

    def get_embedding_model(self) -> str:
        cfg = self.settings.models.slots.get("embedding")
        if isinstance(cfg, EmbeddingSlotConfig):
            return cfg.model
        return "nomic-embed-text"

    async def list_available_models(self) -> list[str]:
        """Query Ollama /api/tags (or OpenAI /models fallback) for installed models."""
        try:
            async with httpx.AsyncClient(timeout=5.0) as http:
                resp = await http.get(f"{self.ollama_native_url}/api/tags")
                if resp.status_code == 200:
                    data = resp.json()
                    return [m["name"] for m in data.get("models", []) if "name" in m]
        except Exception as exc:
            logger.debug("Ollama /api/tags unreachable: %s", exc)

        try:
            models = await self.client.models.list()
            return [m.id for m in models.data]
        except Exception:
            return []

    async def is_healthy(self) -> bool:
        try:
            async with httpx.AsyncClient(timeout=3.0) as http:
                resp = await http.get(f"{self.ollama_native_url}/api/tags")
                return resp.status_code == 200
        except Exception:
            return False

    async def _pick_models_for_slot(self, slot: str) -> list[str]:
        cfg = self.get_slot_config(slot)
        candidates = [cfg.model] + list(cfg.fallback_models)
        available = await self.list_available_models()
        if not available:
            return candidates

        # Prefer installed models in priority order, keeping configured candidates if exact match or tag prefix matches
        ordered: list[str] = []
        for cand in candidates:
            if cand in available or any(a.split(":")[0] == cand.split(":")[0] for a in available):
                ordered.append(cand)
        for cand in candidates:
            if cand not in ordered:
                ordered.append(cand)
        return ordered

    async def chat(
        self,
        messages: list[dict[str, Any]],
        slot: str = "fast",
        tools: list[dict[str, Any]] | None = None,
        temperature: float | None = None,
        max_tokens: int | None = None,
    ) -> ChatResult:
        """Execute a chat completion on the specified logical slot with fallback models."""
        cfg = self.get_slot_config(slot)
        candidates = await self._pick_models_for_slot(slot)
        last_error: Exception | None = None

        for model_name in candidates:
            try:
                kwargs: dict[str, Any] = {
                    "model": model_name,
                    "messages": messages,
                    "temperature": temperature if temperature is not None else cfg.temperature,
                    "max_tokens": max_tokens if max_tokens is not None else cfg.max_tokens,
                    "extra_body": {"keep_alive": "30m"},
                }
                if tools:
                    kwargs["tools"] = tools
                    kwargs["tool_choice"] = "auto"

                resp = await self.client.chat.completions.create(**kwargs)
                choice = resp.choices[0]
                msg = choice.message

                parsed_calls: list[dict[str, Any]] = []
                if msg.tool_calls:
                    for tc in msg.tool_calls:
                        parsed_calls.append(
                            {
                                "id": tc.id,
                                "name": tc.function.name,
                                "arguments": tc.function.arguments,
                            }
                        )

                usage = resp.usage.model_dump() if resp.usage else {}
                return ChatResult(
                    content=msg.content or "",
                    tool_calls=parsed_calls,
                    model_used=model_name,
                    slot=slot,
                    raw_usage=usage,
                )
            except Exception as exc:
                logger.warning("Model '%s' failed for slot '%s': %s", model_name, slot, exc)
                last_error = exc

        raise RuntimeError(f"All models failed for slot '{slot}': {last_error}")

    async def stream_chat(
        self,
        messages: list[dict[str, Any]],
        slot: str = "fast",
        temperature: float | None = None,
    ) -> AsyncIterator[str]:
        """Stream text tokens for low-latency voice TTS and live UI rendering."""
        cfg = self.get_slot_config(slot)
        candidates = await self._pick_models_for_slot(slot)
        last_error: Exception | None = None

        for model_name in candidates:
            try:
                stream = await self.client.chat.completions.create(
                    model=model_name,
                    messages=messages,
                    temperature=temperature if temperature is not None else cfg.temperature,
                    max_tokens=cfg.max_tokens,
                    stream=True,
                )
                async for chunk in stream:
                    if chunk.choices and chunk.choices[0].delta.content:
                        yield chunk.choices[0].delta.content
                return
            except Exception as exc:
                logger.warning("Streaming model '%s' failed for slot '%s': %s", model_name, slot, exc)
                last_error = exc

        raise RuntimeError(f"All streaming models failed for slot '{slot}': {last_error}")

    async def embed(self, texts: list[str]) -> list[list[float]]:
        """Generate local embeddings via Ollama / OpenAI-compatible embeddings endpoint."""
        model = self.get_embedding_model()
        resp = await self.client.embeddings.create(model=model, input=texts)
        return [item.embedding for item in resp.data]

"""MemoryEngine: Persistent ChromaDB + Mem0 OSS + Ollama nomic-embed-text + Skill Library."""

from __future__ import annotations

import hashlib
import logging
import math
import re
from typing import Any
from uuid import uuid4

import chromadb

from brain.core.config import AppSettings
from brain.core.protocol import utc_now_iso
from brain.core.storage import SQLiteStore
from brain.llm.router import ModelRouter

logger = logging.getLogger(__name__)


def _deterministic_hash_embed(text: str, dims: int = 768) -> list[float]:
    """Local deterministic token/trigram embedding fallback when Ollama isn't running."""
    vec = [0.0] * dims
    tokens = re.findall(r"[a-z0-9_]+", text.lower())
    if not tokens:
        vec[0] = 1.0
        return vec
    for tok in tokens:
        h = hashlib.sha256(tok.encode("utf-8")).digest()
        idx = int.from_bytes(h[:4], "little") % dims
        sign = 1.0 if (h[4] & 1) == 0 else -1.0
        vec[idx] += sign
        # Character trigrams for fuzzy subword matching
        for i in range(max(0, len(tok) - 2)):
            tri = tok[i : i + 3]
            th = hashlib.md5(tri.encode("utf-8")).digest()
            tidx = int.from_bytes(th[:4], "little") % dims
            vec[tidx] += 0.35
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / norm for v in vec]


class MemoryEngine:
    """Persistent semantic memory & procedural Skill Library backed by ChromaDB, Mem0 & SQLite."""

    def __init__(
        self,
        settings: AppSettings,
        store: SQLiteStore,
        router: ModelRouter | None = None,
    ) -> None:
        self.settings = settings
        self.store = store
        self.router = router
        self.settings.chroma_path.mkdir(parents=True, exist_ok=True)
        self._chroma = chromadb.PersistentClient(path=str(self.settings.chroma_path))
        self._memories = self._chroma.get_or_create_collection("openagent_memories")
        self._skills = self._chroma.get_or_create_collection("openagent_skills")
        self._mem0 = None

    async def _embed_one(self, text: str) -> list[float]:
        if self.router is not None:
            try:
                if await self.router.is_healthy():
                    vecs = await self.router.embed([text])
                    if vecs and vecs[0]:
                        return vecs[0]
            except Exception as exc:
                logger.debug("Ollama embed fallback to local hash embedding: %s", exc)
        return _deterministic_hash_embed(text)

    def _init_mem0_if_ready(self) -> Any:
        if self._mem0 is not None:
            return self._mem0
        try:
            from mem0 import Memory

            cfg = {
                "vector_store": {
                    "provider": "chroma",
                    "config": {
                        "collection_name": "openagent_mem0",
                        "path": str(self.settings.chroma_path),
                    },
                },
                "llm": {
                    "provider": "ollama",
                    "config": {
                        "model": self.router.get_slot_config("fast").model if self.router else "qwen2.5:1.5b",
                        "ollama_base_url": self.router.ollama_native_url if self.router else "http://127.0.0.1:11434",
                    },
                },
                "embedder": {
                    "provider": "ollama",
                    "config": {
                        "model": self.router.get_embedding_model() if self.router else "nomic-embed-text",
                        "ollama_base_url": self.router.ollama_native_url if self.router else "http://127.0.0.1:11434",
                    },
                },
            }
            self._mem0 = Memory.from_config(cfg)
            return self._mem0
        except Exception as exc:
            logger.debug("Mem0 OSS optional init skipped (%s); using direct ChromaDB engine", exc)
            return None

    async def add_memory(
        self,
        text: str,
        user_id: str = "default",
        category: str = "preference",
        metadata: dict[str, Any] | None = None,
    ) -> str:
        """Persist a memory item to ChromaDB (and Mem0 when Ollama is online)."""
        mem_id = str(uuid4())
        emb = await self._embed_one(text)
        meta = {
            "user_id": user_id,
            "category": category,
            "created_at": utc_now_iso(),
            **(metadata or {}),
        }
        self._memories.add(
            ids=[mem_id],
            embeddings=[emb],
            documents=[text],
            metadatas=[meta],
        )

        # Optionally mirror to Mem0 OSS if Ollama is reachable
        if self.router is not None and await self.router.is_healthy():
            mem0_inst = self._init_mem0_if_ready()
            if mem0_inst is not None:
                try:
                    mem0_inst.add(text, user_id=user_id, metadata={"category": category})
                except Exception as exc:
                    logger.debug("Mem0 mirror skipped: %s", exc)
        return mem_id

    async def search_memories(
        self,
        query: str,
        user_id: str = "default",
        limit: int = 5,
    ) -> list[dict[str, Any]]:
        """Recall semantically similar memories across restarts."""
        count = self._memories.count()
        if count == 0:
            return []
        emb = await self._embed_one(query)
        res = self._memories.query(
            query_embeddings=[emb],
            n_results=min(limit, count),
            where={"user_id": user_id},
        )
        docs = (res.get("documents") or [[]])[0]
        metas = (res.get("metadatas") or [[]])[0]
        dists = (res.get("distances") or [[]])[0]
        ids = (res.get("ids") or [[]])[0]

        items: list[dict[str, Any]] = []
        for mid, doc, meta, dist in zip(ids, docs, metas, dists):
            items.append(
                {
                    "id": mid,
                    "text": doc,
                    "metadata": meta,
                    "distance": float(dist),
                }
            )
        return items

    async def save_procedural_skill(
        self,
        name: str,
        description: str,
        steps: list[dict[str, Any]],
        parameters: dict[str, Any] | None = None,
    ) -> None:
        """Save a verified Deep Loop workflow into SQLite + semantic skill index."""
        await self.store.save_skill(name=name, description=description, steps=steps, parameters=parameters)
        emb = await self._embed_one(f"{name}: {description}")
        self._skills.upsert(
            ids=[name],
            embeddings=[emb],
            documents=[f"{name} — {description}"],
            metadatas=[{"name": name, "step_count": len(steps)}],
        )

    async def search_skills(self, query: str, limit: int = 3) -> list[dict[str, Any]]:
        count = self._skills.count()
        if count == 0:
            return []
        emb = await self._embed_one(query)
        res = self._skills.query(query_embeddings=[emb], n_results=min(limit, count))
        ids = (res.get("ids") or [[]])[0]
        docs = (res.get("documents") or [[]])[0]
        all_skills = {s["name"]: s for s in await self.store.list_skills()}
        return [
            all_skills[sid] if sid in all_skills else {"name": sid, "description": doc}
            for sid, doc in zip(ids, docs)
        ]

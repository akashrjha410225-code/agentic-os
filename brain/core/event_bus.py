"""Async EventBus for decoupling Kernel components and WebSocket broadcasts."""

from __future__ import annotations

import asyncio
import logging
from collections import defaultdict
from collections.abc import Awaitable, Callable

from brain.core.protocol import MessageType, WsEnvelope

logger = logging.getLogger(__name__)

Subscriber = Callable[[WsEnvelope], Awaitable[None]]


class EventBus:
    """In-process asynchronous pub-sub bus for WsEnvelope events."""

    def __init__(self) -> None:
        self._subscribers: dict[str, list[Subscriber]] = defaultdict(list)
        self._wildcard_subscribers: list[Subscriber] = []
        self._lock = asyncio.Lock()

    async def subscribe(self, msg_type: MessageType | None, handler: Subscriber) -> None:
        async with self._lock:
            if msg_type is None:
                self._wildcard_subscribers.append(handler)
            else:
                self._subscribers[msg_type.value].append(handler)

    async def unsubscribe(self, msg_type: MessageType | None, handler: Subscriber) -> None:
        async with self._lock:
            if msg_type is None:
                self._wildcard_subscribers = [h for h in self._wildcard_subscribers if h != handler]
            else:
                self._subscribers[msg_type.value] = [
                    h for h in self._subscribers[msg_type.value] if h != handler
                ]

    async def publish(self, event: WsEnvelope) -> None:
        async with self._lock:
            handlers = list(self._subscribers.get(event.type.value, [])) + list(
                self._wildcard_subscribers
            )

        if not handlers:
            return

        results = await asyncio.gather(*(h(event) for h in handlers), return_exceptions=True)
        for res in results:
            if isinstance(res, Exception):
                logger.exception("EventBus subscriber raised error on %s", event.type.value, exc_info=res)

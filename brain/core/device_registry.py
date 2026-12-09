"""Device Registry tracking connected Linux Desktop and Android Companion bodies."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, Field

from brain.core.protocol import WsEnvelope

SendFn = Callable[[WsEnvelope], Awaitable[None]]


class DeviceInfo(BaseModel):
    device_id: str
    device_type: str  # "laptop" | "android" | "cli"
    name: str
    capabilities: list[str] = Field(default_factory=list)
    connected_at: str = Field(default_factory=lambda: datetime.now(UTC).isoformat())
    last_seen: str = Field(default_factory=lambda: datetime.now(UTC).isoformat())
    metadata: dict[str, Any] = Field(default_factory=dict)


class DeviceRegistry:
    """Maintains active client connections and routes cross-device commands."""

    def __init__(self) -> None:
        self._devices: dict[str, DeviceInfo] = {}
        self._senders: dict[str, SendFn] = {}
        self._pending_results: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self._lock = asyncio.Lock()

    async def register(
        self,
        device_id: str,
        device_type: str,
        name: str,
        capabilities: list[str] | None = None,
        sender: SendFn | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> DeviceInfo:
        async with self._lock:
            info = DeviceInfo(
                device_id=device_id,
                device_type=device_type,
                name=name,
                capabilities=capabilities or [],
                metadata=metadata or {},
            )
            self._devices[device_id] = info
            if sender is not None:
                self._senders[device_id] = sender
            return info

    async def unregister(self, device_id: str) -> None:
        async with self._lock:
            self._devices.pop(device_id, None)
            self._senders.pop(device_id, None)

    async def touch(self, device_id: str) -> None:
        async with self._lock:
            if device_id in self._devices:
                self._devices[device_id].last_seen = datetime.now(UTC).isoformat()

    async def list_devices(self) -> list[DeviceInfo]:
        async with self._lock:
            return list(self._devices.values())

    async def find_by_type(self, device_type: str) -> DeviceInfo | None:
        async with self._lock:
            for dev in self._devices.values():
                if dev.device_type == device_type:
                    return dev
            return None

    async def send_to(self, device_id: str, envelope: WsEnvelope) -> bool:
        async with self._lock:
            sender = self._senders.get(device_id)
        if sender is None:
            return False
        await sender(envelope)
        return True

    async def broadcast(self, envelope: WsEnvelope, exclude_device_id: str | None = None) -> None:
        async with self._lock:
            targets = [
                (dev_id, fn)
                for dev_id, fn in self._senders.items()
                if dev_id != exclude_device_id
            ]
        for _, fn in targets:
            try:
                await fn(envelope)
            except Exception:
                # Stale connection cleanup happens on WebSocket disconnect
                pass

    async def request_device_command(
        self,
        device_id: str,
        command: str,
        args: dict[str, Any] | None = None,
        timeout: float = 20.0,
    ) -> dict[str, Any]:
        """Send a command envelope to a connected device and await its DEVICE_RESULT."""
        from brain.core.protocol import MessageType

        envelope = WsEnvelope(
            type=MessageType.DEVICE_COMMAND,
            device_id="brain",
            payload={"command": command, "args": args or {}},
        )
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[dict[str, Any]] = loop.create_future()
        async with self._lock:
            self._pending_results[envelope.id] = fut

        try:
            sent = await self.send_to(device_id, envelope)
            if not sent:
                raise RuntimeError(f"Target device '{device_id}' is not connected.")
            return await asyncio.wait_for(fut, timeout=timeout)
        finally:
            async with self._lock:
                self._pending_results.pop(envelope.id, None)

    async def resolve_device_result(self, request_id: str, result: dict[str, Any]) -> bool:
        async with self._lock:
            fut = self._pending_results.get(request_id)
        if fut and not fut.done():
            fut.set_result(result)
            return True
        return False

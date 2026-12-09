"""Typed Pydantic v2 protocol contracts for OpenAgentOS WebSocket & Kernel events."""

from __future__ import annotations

from datetime import UTC, datetime
from enum import Enum, StrEnum
from typing import Any
from uuid import uuid4

from pydantic import BaseModel, Field


def utc_now_iso() -> str:
    return datetime.now(UTC).isoformat()


class ListenerState(StrEnum):
    OFF = "OFF"
    STANDBY = "STANDBY"
    LIVE = "LIVE"


class SafetyTier(int, Enum):
    TIER_0_READONLY = 0
    TIER_1_REVERSIBLE = 1
    TIER_2_APPROVAL_REQUIRED = 2


class MessageType(StrEnum):
    PROMPT = "prompt"
    RESPONSE = "response"
    VOICE_STATE = "voice_state"
    AUDIO_RMS = "audio_rms"
    TOOL_EVENT = "tool_event"
    APPROVAL_REQUEST = "approval_request"
    APPROVAL_RESPONSE = "approval_response"
    TASK_UPDATE = "task_update"
    PANIC_STOP = "panic_stop"
    DEVICE_REGISTER = "device_register"
    DEVICE_COMMAND = "device_command"
    DEVICE_RESULT = "device_result"
    DEVICE_EVENT = "device_event"
    OS_EVENT = "os_event"
    ERROR = "error"
    PING = "ping"
    PONG = "pong"


class WsEnvelope(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid4()))
    type: MessageType
    device_id: str = "brain"
    timestamp: str = Field(default_factory=utc_now_iso)
    payload: dict[str, Any] = Field(default_factory=dict)


class PromptRequest(BaseModel):
    text: str
    session_id: str = "default"
    source: str = "text"  # "text" | "voice"
    target_device: str = "laptop"
    mode: str = "auto"  # "auto" | "fast" | "deep"
    attachments: list[dict[str, Any]] = Field(default_factory=list)


class PromptResponse(BaseModel):
    task_id: str
    session_id: str
    prompt: str = ""
    reply: str
    loop_used: str  # "fast" | "deep"
    open_window: str | None = None
    browser_refresh: bool = False
    steps: list[dict[str, Any]] = Field(default_factory=list)
    tool_calls: list[dict[str, Any]] = Field(default_factory=list)
    aborted: bool = False
    timings: dict[str, Any] = Field(default_factory=dict)


class ApprovalDecision(BaseModel):
    request_id: str
    approved: bool
    decided_by: str = "user"
    reason: str = ""

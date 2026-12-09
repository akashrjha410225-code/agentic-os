"""UI control: let the API / agent ask the desktop shell to act (broadcast as `ui_command` os_event)."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from brain.osd.common import emit, kernel_of

router = APIRouter()

Action = Literal["open_app", "close_app", "focus_app", "snap", "toast", "lock", "switch_workspace"]


class UiCommand(BaseModel):
    action: Action
    app: str | None = Field(default=None, max_length=200)
    args: dict[str, Any] | None = None
    text: str | None = Field(default=None, max_length=2000)
    level: Literal["info", "success", "warning", "error", "agent"] | None = None


async def send_ui_command(kernel: Any, action: str, **fields: Any) -> None:
    await emit(kernel, "ui_command", action=action, **{k: v for k, v in fields.items() if v is not None})


@router.post("/ui/command")
async def ui_command(body: UiCommand, request: Request) -> dict[str, Any]:
    payload = body.model_dump(exclude_none=True)
    action = payload.pop("action")
    await send_ui_command(kernel_of(request), action, **payload)
    return {"ok": True, "action": action}

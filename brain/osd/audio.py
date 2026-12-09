"""Audio via pactl (PulseAudio / PipeWire-pulse)."""

from __future__ import annotations

import asyncio
import re
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from brain.osd.common import audit, have, kernel_of, run_cmd

router = APIRouter()


class VolumeBody(BaseModel):
    target: Literal["output", "input"] = "output"
    percent: int = Field(ge=0, le=150)


class MuteBody(BaseModel):
    target: Literal["output", "input"] = "output"
    muted: bool


class DefaultBody(BaseModel):
    sink: str = Field(min_length=1, max_length=300)


def _parse_devices(text: str, kind: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    cur: dict[str, Any] | None = None
    for line in text.splitlines():
        if re.match(rf"^{kind} #\d+", line):
            cur = {"name": "", "description": ""}
            items.append(cur)
        elif cur is not None:
            s = line.strip()
            if s.startswith("Name:"):
                cur["name"] = s[5:].strip()
            elif s.startswith("Description:"):
                cur["description"] = s[12:].strip()
    return [i for i in items if i["name"]]


def _vol(text: str) -> int:
    m = re.search(r"(\d+)%", text)
    return int(m.group(1)) if m else 0


async def _status() -> dict[str, Any]:
    if not have("pactl"):
        return {"available": False}
    (rc, sink, _), (_, source, _) = await asyncio.gather(
        run_cmd("pactl", "get-default-sink", timeout=3), run_cmd("pactl", "get-default-source", timeout=3)
    )
    if rc != 0:
        return {"available": False}
    sink, source = sink.strip(), source.strip()
    (_, ov, _), (_, om, _), (_, iv, _), (_, im, _), (_, sinks_t, _), (_, sources_t, _) = await asyncio.gather(
        run_cmd("pactl", "get-sink-volume", "@DEFAULT_SINK@", timeout=3),
        run_cmd("pactl", "get-sink-mute", "@DEFAULT_SINK@", timeout=3),
        run_cmd("pactl", "get-source-volume", "@DEFAULT_SOURCE@", timeout=3),
        run_cmd("pactl", "get-source-mute", "@DEFAULT_SOURCE@", timeout=3),
        run_cmd("pactl", "list", "sinks", timeout=5),
        run_cmd("pactl", "list", "sources", timeout=5),
    )
    sinks = _parse_devices(sinks_t, "Sink")
    sources = [s for s in _parse_devices(sources_t, "Source") if not s["name"].endswith(".monitor")]
    for s in sinks:
        s["default"] = s["name"] == sink
    for s in sources:
        s["default"] = s["name"] == source
    return {
        "available": True,
        "output": {"volume": _vol(ov), "muted": "yes" in om.lower(), "sink": sink},
        "input": {"volume": _vol(iv), "muted": "yes" in im.lower(), "source": source},
        "sinks": sinks,
        "sources": sources,
    }


@router.get("/audio")
async def get_audio() -> dict[str, Any]:
    return await _status()


async def _pactl(request: Request, tool: str, args: dict[str, Any], *cmd: str) -> None:
    if not have("pactl"):
        raise HTTPException(503, "pactl not available")
    rc, _, err = await run_cmd("pactl", *cmd, timeout=5)
    await audit(kernel_of(request), tool, "executed" if rc == 0 else "failed", err.strip()[:160], args, tier=1)
    if rc != 0:
        raise HTTPException(502, err.strip()[:300] or f"pactl exited {rc}")


@router.post("/audio/volume")
async def set_volume(body: VolumeBody, request: Request) -> dict[str, Any]:
    out = body.target == "output"
    await _pactl(
        request, "os.audio_volume", body.model_dump(),
        "set-sink-volume" if out else "set-source-volume", "@DEFAULT_SINK@" if out else "@DEFAULT_SOURCE@", f"{body.percent}%",
    )  # fmt: skip
    return {"ok": True, "target": body.target, "percent": body.percent}


@router.post("/audio/mute")
async def set_mute(body: MuteBody, request: Request) -> dict[str, Any]:
    out = body.target == "output"
    await _pactl(
        request, "os.audio_mute", body.model_dump(),
        "set-sink-mute" if out else "set-source-mute", "@DEFAULT_SINK@" if out else "@DEFAULT_SOURCE@", "1" if body.muted else "0",
    )  # fmt: skip
    return {"ok": True, "target": body.target, "muted": body.muted}


@router.post("/audio/default")
async def set_default(body: DefaultBody, request: Request) -> dict[str, Any]:
    if not have("pactl"):
        raise HTTPException(503, "pactl not available")
    _, sinks_t, _ = await run_cmd("pactl", "list", "sinks", timeout=5)
    if body.sink not in {s["name"] for s in _parse_devices(sinks_t, "Sink")}:
        raise HTTPException(404, "Unknown sink")
    await _pactl(request, "os.audio_default", {"sink": body.sink}, "set-default-sink", body.sink)
    return {"ok": True, "sink": body.sink}

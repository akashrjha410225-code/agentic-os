"""Speech-to-text for saved recordings via faster-whisper (reuses the voice pipeline's STT object when present)."""

from __future__ import annotations

import asyncio
import os
import tempfile
import threading
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from brain.osd import fs
from brain.osd.common import kernel_of

router = APIRouter()

MAX_SECONDS = 600.0
MAX_BYTES = 200 * 1024 * 1024
AUDIO_EXT = {".webm", ".wav", ".mp3", ".ogg", ".m4a", ".flac", ".opus", ".mp4", ".mkv"}
_lock = threading.Lock()
_fallback: Any = None


def _get_stt(kernel: Any) -> Any:
    global _fallback
    pipe = getattr(kernel, "voice_pipeline", None)
    stt = getattr(pipe, "stt", None)
    if stt is not None:
        return stt
    with _lock:
        if _fallback is None:
            from brain.voice.stt import WhisperTranscriber

            _fallback = WhisperTranscriber()
        return _fallback


def _decode(path: str) -> Any:
    """Decode any audio file to 16 kHz mono int16 via ffmpeg (if present) or soundfile. Returns (pcm, seconds)."""
    import shutil
    import subprocess

    import numpy as np

    if shutil.which("ffmpeg"):
        proc = subprocess.run(  # noqa: S603
            ["ffmpeg", "-v", "error", "-nostdin", "-t", str(int(MAX_SECONDS) + 5), "-i", path, "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
            capture_output=True, timeout=120, check=False,
        )  # fmt: skip
        if proc.returncode != 0 or not proc.stdout:
            raise ValueError("Could not decode audio")
        pcm = np.frombuffer(proc.stdout, dtype=np.int16)
        return pcm, len(pcm) / 16000
    import soundfile as sf

    try:
        data, sr = sf.read(path, dtype="int16")
    except Exception as exc:
        raise ValueError("Could not decode audio (install ffmpeg for webm/mp3)") from exc
    if data.ndim > 1:
        data = data[:, 0]
    if sr != 16000:
        n = int(len(data) * 16000 / sr)
        data = np.interp(np.linspace(0, len(data) - 1, n), np.arange(len(data)), data).astype(np.int16)
    return data, len(data) / 16000


def _transcribe(kernel: Any, path: str) -> dict[str, Any]:
    pcm, secs = _decode(path)
    if secs > MAX_SECONDS:
        raise ValueError(f"Recording is longer than {int(MAX_SECONDS // 60)} minutes")
    text = _get_stt(kernel).transcribe_pcm(pcm, 16000)
    return {"text": text, "duration": round(secs, 1)}


class TranscribeIn(BaseModel):
    path: str


@router.post("/transcribe")
async def transcribe(body: TranscribeIn, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    real = fs.resolve_path(kernel, body.path)
    if not os.path.isfile(real):
        raise HTTPException(404, "File not found")
    if os.path.splitext(real)[1].lower() not in AUDIO_EXT:
        raise HTTPException(415, "Not an audio file")
    if os.path.getsize(real) > MAX_BYTES:
        raise HTTPException(413, "Audio file too large")
    try:
        res = await asyncio.to_thread(_transcribe, kernel, real)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    except ImportError:
        raise HTTPException(501, "Speech recognition (faster-whisper) is not installed") from None
    except Exception as exc:
        raise HTTPException(500, f"Transcription failed: {str(exc)[:200]}") from None
    return {"path": real, **res}


_ = tempfile

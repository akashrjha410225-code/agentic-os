"""Local low-latency TTS: Kokoro-82M (primary), Piper TTS (fallback), espeak-ng (zero-weight fallback)."""

from __future__ import annotations

import io
import logging
import os
import shutil
import subprocess
import wave
from collections.abc import AsyncIterator
from pathlib import Path

import numpy as np

logger = logging.getLogger(__name__)


class LocalTTS:
    """Synthesizes speech locally and yields small PCM chunks for barge-in-capable streaming."""

    def __init__(
        self,
        models_dir: Path,
        primary: str = "kokoro",
        kokoro_voice: str = "af_heart",
        piper_model: str = "en_US-lessac-medium",
        isolate: bool | None = None,
    ) -> None:
        self.models_dir = Path(models_dir)
        # Kokoro/Piper run in a separate process by default (see brain/voice/tts_worker.py for why)
        self.isolate = (os.environ.get("OPENAGENT_TTS_INPROC", "") not in ("1", "true", "yes")) if isolate is None else isolate
        self._worker = None
        self.primary = primary
        self.kokoro_voice = kokoro_voice
        self.piper_model = piper_model
        self._kokoro = None
        self._piper = None
        self.active_backend = "uninitialized"

    def set_engine(self, primary: str, kokoro_voice: str | None = None) -> bool:
        """Switch the preferred engine at runtime (Settings -> Agent & voice). Returns True if changed."""
        primary = (primary or "").strip().lower()
        if primary not in ("kokoro", "piper", "espeak"):
            return False
        changed = primary != self.primary or (kokoro_voice is not None and kokoro_voice != self.kokoro_voice)
        if changed:
            self.primary = primary
            if kokoro_voice:
                self.kokoro_voice = kokoro_voice
            self.active_backend = "uninitialized"  # next synthesis picks the new engine; loaded models are kept
        return changed

    def _neural_available(self) -> bool:
        kokoro = (self.models_dir / "kokoro-v1.0.onnx").exists() and (self.models_dir / "voices-v1.0.bin").exists()
        piper = (self.models_dir / f"{self.piper_model}.onnx").exists()
        return (self.primary == "kokoro" and (kokoro or piper)) or (self.primary == "piper" and piper)

    def _synthesize_isolated(self, text: str) -> tuple[np.ndarray, int] | None:
        """Kokoro/Piper in the worker process; None means 'use the in-process espeak fallback'."""
        from brain.voice.tts_worker import TtsWorker

        if self._worker is None:
            self._worker = TtsWorker(self.models_dir, self.piper_model)
        try:
            pcm, sr, backend = self._worker.synthesize(text, self.primary, self.kokoro_voice)
        except Exception as exc:
            logger.warning("Neural TTS unavailable (%s); using espeak-ng for this reply", exc)
            return None
        self.active_backend = backend
        return pcm, sr

    def close(self) -> None:
        if self._worker is not None:
            self._worker.stop()
            self._worker = None

    def _ensure_backend(self) -> str:
        if self.active_backend != "uninitialized":
            return self.active_backend

        # 1. Try Kokoro-82M ONNX if local weights exist
        kokoro_onnx = self.models_dir / "kokoro-v1.0.onnx"
        kokoro_voices = self.models_dir / "voices-v1.0.bin"
        if self.primary == "kokoro" and kokoro_onnx.exists() and kokoro_voices.exists():
            try:
                from kokoro_onnx import Kokoro

                if self._kokoro is None:
                    self._kokoro = Kokoro(str(kokoro_onnx), str(kokoro_voices))
                self.active_backend = "kokoro_onnx"
                logger.info("Using Kokoro-82M ONNX TTS")
                return self.active_backend
            except Exception as exc:
                logger.warning("Kokoro-82M init failed (%s); falling back to Piper", exc)

        # 2. Try Piper TTS if local voice model exists
        piper_onnx = self.models_dir / f"{self.piper_model}.onnx"
        if self.primary in ("kokoro", "piper") and piper_onnx.exists():
            try:
                from piper.voice import PiperVoice

                if self._piper is None:
                    self._piper = PiperVoice.load(str(piper_onnx))
                self.active_backend = "piper_tts"
                logger.info("Using Piper TTS (%s)", self.piper_model)
                return self.active_backend
            except Exception as exc:
                logger.warning("Piper TTS init failed (%s); falling back to espeak-ng", exc)

        # 3. Zero-weight espeak-ng CLI fallback (always available on Ubuntu)
        if shutil.which("espeak-ng"):
            self.active_backend = "espeak_ng"
            logger.info("Using espeak-ng lightweight CPU TTS fallback")
            return self.active_backend

        # 4. Pure-Python silent/tone fallback if even espeak-ng is absent
        self.active_backend = "tone_fallback"
        return self.active_backend

    def synthesize_pcm(self, text: str) -> tuple[np.ndarray, int]:
        """Synthesize full utterance into (int16 PCM array, sample_rate)."""
        clean = text.strip()
        if not clean:
            return np.array([], dtype=np.int16), 16000

        if self.isolate and self.primary in ("kokoro", "piper") and self._neural_available():
            res = self._synthesize_isolated(clean)
            if res is not None:
                return res
            return self._espeak_pcm(clean)

        backend = self._ensure_backend()

        if backend == "kokoro_onnx" and self._kokoro is not None:
            samples, sr = self._kokoro.create(clean, voice=self.kokoro_voice, speed=1.0, lang="en-us")
            pcm = np.clip(samples * 32767.0, -32768, 32767).astype(np.int16)
            return pcm, int(sr)

        if backend == "piper_tts" and self._piper is not None:
            return self._piper_pcm(clean)

        if backend == "espeak_ng":
            return self._espeak_pcm(clean)
        return self._tone(clean)

    @staticmethod
    def _tone(clean: str) -> tuple[np.ndarray, int]:
        # Tone fallback (soft chime proportional to length, avoids crashing headless systems)
        sr = 16000
        dur = min(1.2, max(0.25, len(clean) * 0.02))
        t = np.linspace(0, dur, int(sr * dur), endpoint=False)
        pcm = (0.15 * np.sin(2 * np.pi * 440.0 * t) * 32767.0).astype(np.int16)
        return pcm, sr

    def _espeak_pcm(self, clean: str) -> tuple[np.ndarray, int]:
        if shutil.which("espeak-ng"):
            proc = subprocess.run(
                ["espeak-ng", "--stdout", "-s", "165", clean],
                capture_output=True,
                check=False,
                timeout=15,
            )
            if proc.returncode == 0 and proc.stdout:
                with wave.open(io.BytesIO(proc.stdout), "rb") as wf:
                    sr = wf.getframerate()
                    frames = wf.readframes(wf.getnframes())
                if self.active_backend == "uninitialized":
                    self.active_backend = "espeak_ng"
                return np.frombuffer(frames, dtype=np.int16), int(sr)
        return self._tone(clean)

    def _piper_pcm(self, text: str) -> tuple[np.ndarray, int]:
        """piper-tts >= 1.3 yields AudioChunk objects; older releases wrote into a wave file."""
        assert self._piper is not None
        if hasattr(self._piper, "synthesize_wav"):
            parts: list[np.ndarray] = []
            sr = int(getattr(getattr(self._piper, "config", None), "sample_rate", 22050))
            for chunk in self._piper.synthesize(text):
                sr = int(chunk.sample_rate)
                parts.append(chunk.audio_int16_array)
            pcm = np.concatenate(parts) if parts else np.array([], dtype=np.int16)
            return pcm.astype(np.int16, copy=False), sr
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            self._piper.synthesize(text, wf)
        buf.seek(0)
        with wave.open(buf, "rb") as wf:
            sr = wf.getframerate()
            frames = wf.readframes(wf.getnframes())
        return np.frombuffer(frames, dtype=np.int16), int(sr)

    @staticmethod
    def split_sentences(text: str, max_len: int = 220) -> list[str]:
        """Split into speakable pieces so the first sound starts after ONE short synthesis."""
        import re

        parts = [p.strip() for p in re.split(r"(?<=[.!?;:])\s+|\n+", text.strip()) if p.strip()]
        out: list[str] = []
        for p in parts:
            while len(p) > max_len:
                cut = p.rfind(",", 0, max_len)
                cut = cut if cut > 40 else p.rfind(" ", 0, max_len)
                cut = cut if cut > 0 else max_len
                out.append(p[:cut].strip())
                p = p[cut:].lstrip(" ,")
            if p:
                out.append(p)
        # merge tiny fragments ("Ok.", "Done.") into their neighbour to avoid choppy prosody
        merged: list[str] = []
        for p in out:
            if merged and len(merged[-1]) < 18:
                merged[-1] = f"{merged[-1]} {p}"
            else:
                merged.append(p)
        return merged

    async def stream_chunks(
        self, text: str, chunk_ms: int = 40
    ) -> AsyncIterator[tuple[np.ndarray, int]]:
        """Yield ~40ms PCM chunks. Sentence-pipelined: sentence N+1 synthesizes while N plays,
        so time-to-first-audio is one short sentence, not the whole reply."""
        import asyncio

        sentences = self.split_sentences(text) or [text.strip()]
        if not sentences or not sentences[0]:
            return
        pending: asyncio.Task[tuple[np.ndarray, int]] = asyncio.create_task(asyncio.to_thread(self.synthesize_pcm, sentences[0]))
        try:
            for i in range(len(sentences)):
                pcm, sr = await pending
                if i + 1 < len(sentences):  # prefetch next while this one plays
                    pending = asyncio.create_task(asyncio.to_thread(self.synthesize_pcm, sentences[i + 1]))
                if pcm.size == 0:
                    continue
                step = max(160, int(sr * chunk_ms / 1000))
                for start in range(0, len(pcm), step):
                    yield pcm[start : start + step], sr
        finally:
            if not pending.done():
                pending.cancel()

    async def warmup(self) -> None:
        """Load the synthesis backend + run one dummy utterance so the first real reply isn't cold."""
        import asyncio

        await asyncio.to_thread(self.synthesize_pcm, "Ready.")

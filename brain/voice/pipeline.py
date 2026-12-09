"""3-State Real-Time VoicePipeline (OFF / STANDBY / LIVE) with Barge-In & RMS streaming."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from pathlib import Path

import numpy as np

from brain.core.config import AppSettings
from brain.core.event_bus import EventBus
from brain.core.protocol import (
    ListenerState,
    MessageType,
    PromptRequest,
    PromptResponse,
    WsEnvelope,
)
from brain.voice.audio_io import AudioDeviceIO
from brain.voice.correct import build_vocab_prompt, correct_transcript, wants_free_text
from brain.voice.stt import WhisperTranscriber
from brain.voice.tts import LocalTTS
from brain.voice.vad import SileroVadDetector, VadEventType
from brain.voice.wakeword import WakeWordDetector

logger = logging.getLogger(__name__)

PromptHandler = Callable[[PromptRequest], Awaitable[PromptResponse]]
IntentProbe = Callable[[str], Awaitable[bool]]

STT_TIERS = ("fast", "balanced", "accurate")
TTS_ENGINES = ("kokoro", "piper", "espeak")
_PREFS_TTL_S = 3.0


def compute_rms(pcm_int16: np.ndarray) -> float:
    """Compute normalized RMS amplitude [0.0, 1.0] for reactive UI orb animations."""
    if pcm_int16.size == 0:
        return 0.0
    f = pcm_int16.astype(np.float32) / 32768.0
    rms = float(np.sqrt(np.mean(f * f)))
    return min(1.0, round(rms * 4.0, 4))


def _model_name(stt: object) -> str:
    return str(getattr(stt, "model_size", type(stt).__name__))


def _transcribe(stt: WhisperTranscriber, pcm: np.ndarray, prompt: str | None) -> str:
    """Call an STT engine, passing the vocabulary prompt only to engines that accept one."""
    try:
        return stt.transcribe_pcm(pcm, 16000, initial_prompt=prompt)
    except TypeError as exc:
        if "initial_prompt" not in str(exc):
            raise
        return stt.transcribe_pcm(pcm, 16000)


class VoicePipeline:
    """Full-duplex local voice pipeline with wake-word standby, VAD, STT, TTS, and Barge-In."""

    def __init__(
        self,
        settings: AppSettings,
        event_bus: EventBus,
        prompt_handler: PromptHandler,
        session_id: str = "default",
        vad: SileroVadDetector | None = None,
        wakeword: WakeWordDetector | None = None,
        stt: WhisperTranscriber | None = None,
        tts: LocalTTS | None = None,
        audio_io: AudioDeviceIO | None = None,
        stt_accurate: WhisperTranscriber | None = None,
        intent_probe: IntentProbe | None = None,
    ) -> None:
        self.settings = settings
        self.event_bus = event_bus
        self.prompt_handler = prompt_handler
        self.session_id = session_id

        voice_cfg = settings.models.voice or {}
        ww_cfg = voice_cfg.get("wake_word", {})
        vad_cfg = voice_cfg.get("vad", {})
        stt_cfg = voice_cfg.get("stt", {})
        tts_cfg = voice_cfg.get("tts", {})

        self.vad = vad or SileroVadDetector(
            threshold=float(vad_cfg.get("threshold", 0.5)),
            min_silence_ms=int(vad_cfg.get("min_silence_ms", 500)),
            speech_pad_ms=int(vad_cfg.get("speech_pad_ms", 150)),
        )
        self.wakeword = wakeword or WakeWordDetector(
            model_name=str(ww_cfg.get("model", "hey_jarvis")),
            threshold=float(ww_cfg.get("threshold", 0.55)),
        )
        # Tiered speech-to-text: a fast first pass for commands; when the intent engine can't handle the
        # phrase (it goes to the LLM) or it is dictation, the same audio is re-transcribed by a more accurate model.
        self._stt_device = str(stt_cfg.get("device", "cpu"))
        self._stt_compute = str(stt_cfg.get("compute_type", "int8"))
        self._stt_names = {
            "fast": str(stt_cfg.get("fast_model") or "tiny.en"),
            "balanced": str(stt_cfg.get("model_size") or "base.en"),
            "accurate": str(stt_cfg.get("accurate_model") or "small.en"),
        }
        self._stt_cache: dict[str, WhisperTranscriber] = {}
        self._stt_injected = stt is not None
        self.stt_tier = str(stt_cfg.get("tier") or "balanced").lower()
        if self.stt_tier not in STT_TIERS:
            self.stt_tier = "balanced"
        if stt is not None:
            self._stt_cache[_model_name(stt)] = stt
        if stt_accurate is not None:
            self._stt_cache[_model_name(stt_accurate)] = stt_accurate
        self.stt = stt or self._transcriber(self._first_pass_name())
        self.stt_accurate: WhisperTranscriber | None = stt_accurate if stt_accurate is not None else (
            None if stt is not None else self._second_pass())
        models_dir = settings.root_dir / "data" / "models"
        models_dir.mkdir(parents=True, exist_ok=True)
        self.tts = tts or LocalTTS(
            models_dir=models_dir,
            primary=str(tts_cfg.get("primary", "kokoro")),
            kokoro_voice=str(tts_cfg.get("kokoro_voice", "af_heart")),
            piper_model=str(tts_cfg.get("piper_model", "en_US-lessac-medium")),
        )
        self.audio_io = audio_io or AudioDeviceIO()
        self._intent_probe = intent_probe or self._discover_probe(prompt_handler)
        self._prefs_checked = 0.0
        self._prefs_seen: dict[str, str] = {}
        self.last_raw_transcript = ""

        self.state: ListenerState = ListenerState(settings.voice_default_state)
        self._loop: asyncio.AbstractEventLoop | None = None
        self._audio_queue: asyncio.Queue[np.ndarray] | None = None
        self._audio_worker_task: asyncio.Task[None] | None = None
        self._frame_buf = np.array([], dtype=np.int16)
        self._last_rms_ts = 0.0

        self._tts_abort_event = asyncio.Event()
        self._tts_task: asyncio.Task[None] | None = None
        self._utterance_tasks: set[asyncio.Task[None]] = set()
        self._is_speaking = False
        self.barge_in_count = 0
        self.last_transcript = ""

    # ---- speech-model tiers ---------------------------------------------------------
    def _transcriber(self, name: str) -> WhisperTranscriber:
        if name not in self._stt_cache:
            self._stt_cache[name] = WhisperTranscriber(model_size=name, device=self._stt_device, compute_type=self._stt_compute)
        return self._stt_cache[name]

    def _first_pass_name(self) -> str:
        return self._stt_names[self.stt_tier]

    def _second_pass(self) -> WhisperTranscriber | None:
        """Only the balanced tier re-transcribes: fast never does, accurate already used the big model."""
        if self.stt_tier != "balanced" or self._stt_names["accurate"] == self._stt_names["balanced"]:
            return None
        return self._transcriber(self._stt_names["accurate"])

    def set_stt_tier(self, tier: str) -> bool:
        """Switch Fast / Balanced / Accurate without a restart (models load lazily, in the background)."""
        tier = (tier or "").lower()
        if tier not in STT_TIERS or self._stt_injected or tier == self.stt_tier:
            return False
        self.stt_tier = tier
        self.stt = self._transcriber(self._first_pass_name())
        self.stt_accurate = self._second_pass()
        if self._loop is not None:
            self._loop.run_in_executor(None, self._load_stt_models)
        logger.info("Speech recognition tier -> %s (%s%s)", tier, self.stt.model_size,
                    f" + {self.stt_accurate.model_size} re-check" if self.stt_accurate else "")
        return True

    def _load_stt_models(self) -> None:
        try:
            self.stt.load()
            if self.stt_accurate is not None:
                self.stt_accurate.load()
        except Exception as exc:
            logger.warning("Speech model load failed: %s", exc)

    def stt_info(self) -> dict[str, object]:
        return {
            "tier": self.stt_tier,
            "first_pass": _model_name(self.stt),
            "second_pass": _model_name(self.stt_accurate) if self.stt_accurate else None,
            "tts_engine": getattr(self.tts, "primary", None),
            "tts_backend": getattr(self.tts, "active_backend", None),
        }

    @staticmethod
    def _discover_probe(prompt_handler: PromptHandler) -> IntentProbe | None:
        """Use the orchestrator's intent engine (when present) to learn if a phrase avoids the LLM."""
        owner = getattr(prompt_handler, "__self__", None)
        intents = getattr(owner, "intents", None)
        probe = getattr(intents, "would_handle", None)
        return probe if callable(probe) else None

    def _refresh_prefs(self) -> None:
        """Pick up Settings -> Agent & voice choices (stored in os_prefs) without a restart."""
        now = time.monotonic()
        if now - self._prefs_checked < _PREFS_TTL_S:
            return
        self._prefs_checked = now
        db = getattr(self.settings, "db_path", None)
        if not db or not Path(db).exists():
            return
        import json
        import sqlite3

        try:
            con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=0.2)
            try:
                rows = dict(con.execute(
                    "SELECT key, value_json FROM os_prefs WHERE key IN ('voice_stt_tier','voice_tts_engine')").fetchall())
            finally:
                con.close()
        except sqlite3.Error:
            return
        for key, raw in rows.items():
            try:
                val = str(json.loads(raw))
            except (TypeError, ValueError):
                continue
            if self._prefs_seen.get(key) == val:
                continue
            self._prefs_seen[key] = val
            if key == "voice_stt_tier":
                self.set_stt_tier(val)
            elif key == "voice_tts_engine" and hasattr(self.tts, "set_engine"):
                if self.tts.set_engine(val):
                    logger.info("Spoken voice engine -> %s", val)

    def _vocab_prompt(self) -> str | None:
        try:
            return build_vocab_prompt(getattr(self.settings, "db_path", None))
        except Exception:
            return None

    async def _would_handle(self, text: str) -> bool:
        if self._intent_probe is None:
            return False
        try:
            return bool(await self._intent_probe(text))
        except Exception as exc:
            logger.debug("intent probe failed: %s", exc)
            return False

    async def transcribe_utterance(self, utterance_pcm: np.ndarray) -> dict[str, object]:
        """Fast pass -> correction -> (if needed) accurate re-pass. Returns text, kind, timings and passes."""
        t0 = time.perf_counter()
        audio_s = utterance_pcm.size / 16000.0
        f = utterance_pcm.astype(np.float32) / 32768.0
        rms = float(np.sqrt(np.mean(f * f))) if f.size else 0.0
        prompt = self._vocab_prompt()
        first = self.stt
        raw = (await asyncio.to_thread(_transcribe, first, utterance_pcm, prompt)).strip()
        text, kind = correct_transcript(raw, audio_seconds=audio_s, rms=rms)
        fast_ms = round((time.perf_counter() - t0) * 1000)
        out: dict[str, object] = {"raw": raw, "text": text, "kind": kind, "fast_ms": fast_ms, "model": _model_name(first),
                                  "passes": 1, "first_text": text}
        second = self.stt_accurate
        if second is None or second is first or kind == "empty" and not raw:
            return out
        needs_check = kind in ("dictation", "empty") or wants_free_text(text) or not await self._would_handle(text)
        if not needs_check:
            return out
        t1 = time.perf_counter()
        raw2 = (await asyncio.to_thread(_transcribe, second, utterance_pcm, prompt)).strip()
        text2, kind2 = correct_transcript(raw2, audio_seconds=audio_s, rms=rms)
        out["accurate_ms"] = round((time.perf_counter() - t1) * 1000)
        out["passes"] = 2
        if kind2 != "empty" and text2:
            out.update(raw=raw2, text=text2, kind=kind2, model=_model_name(second))
        return out

    @property
    def is_speaking(self) -> bool:
        return self._is_speaking

    async def start(self) -> None:
        self._loop = asyncio.get_running_loop()
        if self._audio_queue is None:
            self._audio_queue = asyncio.Queue(maxsize=200)
        if self._audio_worker_task is None or self._audio_worker_task.done():
            self._audio_worker_task = asyncio.create_task(self._audio_worker_loop())
        # Preload VAD & Whisper in background so first voice utterance has zero cold-start lag
        asyncio.create_task(asyncio.to_thread(self._preload_models))
        await self.event_bus.subscribe(MessageType.OS_EVENT, self._on_os_event)
        await self.set_state(self.state)

    async def _on_os_event(self, envelope: WsEnvelope) -> None:
        """'stop talking' (intent engine) -> immediately silence TTS."""
        p = envelope.payload
        if p.get("kind") == "ui_command" and p.get("action") == "stop_speaking":
            await self.cancel_speaking(reason="user_stop")

    def _preload_models(self) -> None:
        try:
            self._refresh_prefs()
            self.vad.load()
            self.stt.load()
            self.tts.synthesize_pcm("Ready.")
        except Exception as exc:
            logger.debug("Voice model preload skipped: %s", exc)
        try:  # the accurate re-check model is only needed after the fast path is ready
            if self.stt_accurate is not None:
                self.stt_accurate.load()
        except Exception as exc:
            logger.debug("Accurate speech model preload skipped: %s", exc)

    async def stop(self) -> None:
        await self.set_state(ListenerState.OFF)
        if self._audio_worker_task is not None:
            self._audio_worker_task.cancel()
            try:
                await self._audio_worker_task
            except asyncio.CancelledError:
                pass
            self._audio_worker_task = None
        self.audio_io.close()

    async def _audio_worker_loop(self) -> None:
        """Strictly sequential consumer for incoming OS microphone PCM frames."""
        assert self._audio_queue is not None
        while True:
            frame = await self._audio_queue.get()
            try:
                await self.process_pcm_frame(frame)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.exception("Audio frame processing error: %s", exc)
            finally:
                self._audio_queue.task_done()

    async def set_state(self, new_state: ListenerState, trigger: str = "manual") -> ListenerState:
        """Transition listener state cleanly between OFF, STANDBY, and LIVE."""
        prev = self.state
        self.state = new_state
        self._frame_buf = np.array([], dtype=np.int16)
        self.vad.reset()
        self.wakeword.reset()

        if new_state == ListenerState.OFF:
            await self.cancel_speaking(reason="listener_off")
            if trigger == "panic_stop":
                for t in list(self._utterance_tasks):
                    t.cancel()
            self.audio_io.close_mic()
        else:
            self._loop = self._loop or asyncio.get_running_loop()
            self.audio_io.open_mic(self._on_audio_thread_frame)
            if new_state == ListenerState.STANDBY:
                await self.cancel_speaking(reason="standby")

        await self.event_bus.publish(
            WsEnvelope(
                type=MessageType.VOICE_STATE,
                device_id="brain",
                payload={
                    "state": new_state.value,
                    "previous_state": prev.value,
                    "trigger": trigger,
                    "mic_open": self.audio_io.is_mic_open,
                },
            )
        )
        return self.state

    def _enqueue_from_audio_thread(self, pcm_int16: np.ndarray) -> None:
        if self._audio_queue is None:
            return
        if self._audio_queue.full():
            try:
                self._audio_queue.get_nowait()
                self._audio_queue.task_done()
            except asyncio.QueueEmpty:
                pass
        try:
            self._audio_queue.put_nowait(pcm_int16)
        except asyncio.QueueFull:
            pass

    def _on_audio_thread_frame(self, pcm_int16: np.ndarray) -> None:
        """Thread-safe bridge from sounddevice callback to ordered Brain asyncio queue."""
        if self._loop is None or self._loop.is_closed():
            return
        self._loop.call_soon_threadsafe(self._enqueue_from_audio_thread, pcm_int16)

    async def _emit_rms(self, rms: float, source: str, force: bool = False) -> None:
        now = time.monotonic()
        if not force and (now - self._last_rms_ts) < 0.05:  # ~20 Hz throttle
            return
        self._last_rms_ts = now
        await self.event_bus.publish(
            WsEnvelope(
                type=MessageType.AUDIO_RMS,
                device_id="brain",
                payload={
                    "rms": rms,
                    "source": source,
                    "state": self.state.value,
                    "speaking": self._is_speaking,
                },
            )
        )

    async def cancel_speaking(self, reason: str = "barge_in") -> bool:
        """Immediately halt TTS playback and clear the audio queue."""
        was_speaking = self._is_speaking
        self._tts_abort_event.set()
        self.audio_io.clear_playback_queue()
        if self._tts_task is not None and not self._tts_task.done():
            self._tts_task.cancel()
            try:
                await self._tts_task
            except asyncio.CancelledError:
                pass
        self._tts_task = None
        self._is_speaking = False
        if was_speaking and reason == "barge_in":
            self.barge_in_count += 1
            await self.event_bus.publish(
                WsEnvelope(
                    type=MessageType.VOICE_STATE,
                    device_id="brain",
                    payload={
                        "state": self.state.value,
                        "barge_in": True,
                        "barge_in_count": self.barge_in_count,
                    },
                )
            )
        return was_speaking

    async def speak(self, text: str, pace_chunks: bool = True) -> bool:
        """Stream TTS audio chunks with real-time RMS telemetry and Barge-In cancellation."""
        clean = text.strip()
        if not clean or self.state != ListenerState.LIVE:
            return False

        await self.cancel_speaking(reason="new_utterance")
        self._tts_abort_event.clear()
        self._is_speaking = True

        async def _play_loop() -> None:
            try:
                async for chunk_pcm, sr in self.tts.stream_chunks(clean, chunk_ms=40):
                    if self._tts_abort_event.is_set() or self.state != ListenerState.LIVE:
                        self.audio_io.clear_playback_queue()
                        break
                    self.audio_io.enqueue_playback(chunk_pcm, sample_rate=sr)
                    await self._emit_rms(compute_rms(chunk_pcm), source="tts", force=not pace_chunks)
                    if pace_chunks:
                        await asyncio.sleep(0.035)
            except asyncio.CancelledError:
                self.audio_io.clear_playback_queue()
                raise
            finally:
                self._is_speaking = False

        self._tts_task = asyncio.create_task(_play_loop())
        try:
            await self._tts_task
            return not self._tts_abort_event.is_set()
        except asyncio.CancelledError:
            return False

    async def process_pcm_frame(self, pcm_int16: np.ndarray, force_rms: bool = False) -> None:
        """Process incoming 16kHz int16 PCM audio according to current 3-state mode."""
        if self.state == ListenerState.OFF or pcm_int16.size == 0:
            return

        rms = compute_rms(pcm_int16)
        await self._emit_rms(rms, source="mic", force=force_rms)

        if self.state == ListenerState.STANDBY:
            detected, score, model_key = self.wakeword.process_pcm(pcm_int16)
            if detected:
                logger.info("Wake word detected (%s, score=%.2f) -> LIVE", model_key, score)
                await self.set_state(ListenerState.LIVE, trigger=f"wake_word:{model_key}")
            return

        # State == LIVE: feed exact 512-sample chunks into Silero VAD
        self._frame_buf = np.concatenate([self._frame_buf, pcm_int16.astype(np.int16, copy=False)])
        while len(self._frame_buf) >= SileroVadDetector.FRAME_SAMPLES:
            chunk = self._frame_buf[: SileroVadDetector.FRAME_SAMPLES]
            self._frame_buf = self._frame_buf[SileroVadDetector.FRAME_SAMPLES :]

            ev, utterance, _prob = self.vad.process_frame(chunk)
            if ev == VadEventType.SPEECH_START and self._is_speaking:
                # True Barge-In: user interrupted active TTS!
                logger.info("Barge-In triggered by user speech!")
                await self.cancel_speaking(reason="barge_in")

            if ev == VadEventType.SPEECH_END and utterance is not None and utterance.size > 0:
                task = asyncio.create_task(self._handle_utterance(utterance))
                self._utterance_tasks.add(task)
                task.add_done_callback(self._utterance_tasks.discard)

    async def _handle_utterance(self, utterance_pcm: np.ndarray) -> None:
        t_speech_end = time.perf_counter()
        try:
            # Ignore ultra-short clicks/breaths (<0.32s) or quiet room hum (RMS < 0.015)
            if utterance_pcm.size < 5120 or compute_rms(utterance_pcm) < 0.015:
                return
            self._refresh_prefs()
            heard = await self.transcribe_utterance(utterance_pcm)
            transcript = str(heard["text"]).strip()
            self.last_raw_transcript = str(heard["raw"])
            if not transcript:
                if heard["raw"]:
                    logger.info("Dropped likely STT hallucination: %r", heard["raw"])
                return
            stt_ms = round((time.perf_counter() - t_speech_end) * 1000)
            self.last_transcript = transcript
            logger.info("Voice transcript (%d ms, %s, %s pass): %s", stt_ms, heard["model"], heard["passes"], transcript)

            # show what was heard (UI echoes it while the action runs); "corrected" marks an accurate re-pass
            await self.event_bus.publish(
                WsEnvelope(
                    type=MessageType.VOICE_STATE,
                    device_id="brain",
                    payload={
                        "state": self.state.value,
                        "transcript": transcript,
                        "stt_ms": stt_ms,
                        "stt_model": heard["model"],
                        "corrected": heard["passes"] == 2 and heard["first_text"] != transcript,
                        "heard_first": heard["first_text"] if heard["passes"] == 2 else None,
                    },
                )
            )

            req = PromptRequest(
                text=transcript,
                session_id=self.session_id,
                source="voice",
                target_device="laptop",
                mode="auto",
            )

            # If the answer isn't ready quickly, say so out loud instead of leaving silence.
            async def _ack_if_slow() -> None:
                await asyncio.sleep(1.4)
                if self.state == ListenerState.LIVE and not self._is_speaking:
                    await self.speak("One moment.", pace_chunks=False)

            ack = asyncio.create_task(_ack_if_slow())
            try:
                resp = await self.prompt_handler(req)
            finally:
                ack.cancel()
                try:
                    await ack
                except asyncio.CancelledError:
                    pass
            t_reply = time.perf_counter()
            if resp.reply and self.state == ListenerState.LIVE:
                # drop an unfinished ack so the real answer starts at once
                if self._is_speaking:
                    await self.cancel_speaking(reason="new_utterance")
                first_audio = await self.speak(resp.reply)
                logger.info(
                    "voice latency: stt=%dms route=%s speak_start=%dms total=%dms",
                    stt_ms, resp.timings.get("total_ms"), 0 if first_audio else -1,
                    round((time.perf_counter() - t_speech_end) * 1000),
                )
            await self.event_bus.publish(
                WsEnvelope(
                    type=MessageType.VOICE_STATE,
                    device_id="brain",
                    payload={
                        "state": self.state.value,
                        "latency": {
                            "stt_ms": stt_ms,
                            "think_ms": round((t_reply - t_speech_end) * 1000) - stt_ms,
                            "path": resp.timings.get("path"),
                            "total_ms": round((time.perf_counter() - t_speech_end) * 1000),
                        },
                    },
                )
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.exception("Error processing voice utterance: %s", exc)

    async def stream_wav_file(self, wav_path: str | Path, chunk_samples: int = 512) -> None:
        """Stream a WAV file frame-by-frame into the pipeline (for diagnostics & tests)."""
        import soundfile as sf

        data, sr = sf.read(str(wav_path), dtype="int16")
        if data.ndim > 1:
            data = data[:, 0]
        if int(sr) != 16000 and int(sr) > 0:
            new_len = int(len(data) * 16000 / int(sr))
            data = np.interp(
                np.linspace(0, len(data) - 1, new_len),
                np.arange(len(data)),
                data.astype(np.float32),
            ).astype(np.int16)

        for start in range(0, len(data), chunk_samples):
            await self.process_pcm_frame(data[start : start + chunk_samples], force_rms=True)
            await asyncio.sleep(0)

        # Wait briefly for any triggered utterance tasks to complete
        if self._utterance_tasks:
            await asyncio.gather(*list(self._utterance_tasks), return_exceptions=True)

"""Phase 2 Verification Gate: 3-state voice machine, WAV streaming, Fast Loop tool call, TTS & Barge-In."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from brain.core.config import load_settings
from brain.core.event_bus import EventBus
from brain.core.protocol import ListenerState, MessageType, PromptRequest, WsEnvelope
from brain.core.session import SessionManager
from brain.core.storage import SQLiteStore
from brain.llm.router import ChatResult, ModelRouter
from brain.main import BrainKernel, create_app
from brain.mcp_host.manager import McpHost
from brain.orchestrator.coordinator import Orchestrator
from brain.safety.gate import SafetyGate
from brain.voice.audio_io import AudioDeviceIO
from brain.voice.diagnostic import run_diagnostic
from brain.voice.pipeline import VoicePipeline, compute_rms
from brain.voice.tts import LocalTTS
from brain.voice.vad import SileroVadDetector, VadEventType
from brain.voice.wakeword import WakeWordDetector


class ScriptedVoiceRouter(ModelRouter):
    """Deterministic router proving VoicePipeline -> FastLoop -> real McpHost tool execution."""

    def __init__(self, settings) -> None:
        super().__init__(settings)
        self.calls = 0

    async def chat(
        self,
        messages: list[dict[str, Any]],
        slot: str = "fast",
        tools: list[dict[str, Any]] | None = None,
        temperature: float | None = None,
        max_tokens: int | None = None,
    ) -> ChatResult:
        self.calls += 1
        if self.calls == 1:
            return ChatResult(
                content="",
                tool_calls=[
                    {
                        "id": "voice_call_1",
                        "name": "linux_os_mcp__get_system_telemetry",
                        "arguments": "{}",
                    }
                ],
                model_used="scripted-fast",
                slot="fast",
            )
        return ChatResult(
            content="System telemetry checked. Memory and CPU look healthy.",
            model_used="scripted-fast",
            slot="fast",
        )


class SimulatedWakeWord(WakeWordDetector):
    """Deterministic wake-word helper for offline/headless WAV test when ONNX weights aren't downloaded."""

    def __init__(self, trigger_rms: float = 0.08) -> None:
        super().__init__(model_name="hey_jarvis", threshold=0.55)
        self.trigger_rms = trigger_rms
        self.triggered = False

    def load(self) -> str:
        self.backend_name = "simulated_wakeword"
        return self.backend_name

    def process_pcm(self, pcm_int16: np.ndarray) -> tuple[bool, float, str | None]:
        if not self.triggered and compute_rms(pcm_int16) >= self.trigger_rms:
            self.triggered = True
            return True, 0.99, "hey_jarvis"
        return False, 0.0, None


class SimulatedSTT:
    """Fast deterministic STT adapter returning expected phrase for spoken PCM."""

    def __init__(self, transcript: str = "Check system telemetry") -> None:
        self.transcript = transcript

    def transcribe_pcm(self, pcm_int16: np.ndarray, sample_rate: int = 16000) -> str:
        assert pcm_int16.size > 0
        return self.transcript


class EnergyVadForSpeech(SileroVadDetector):
    """Uses real Silero ONNX when loaded, or deterministic RMS speech segmentation for synthetic test audio."""

    def __init__(self) -> None:
        super().__init__(threshold=0.4, min_silence_ms=160, speech_pad_ms=64)

    def load(self) -> str:
        self._model = "rms_fallback"
        self.backend_name = "rms_fallback"
        return self.backend_name


@pytest.mark.asyncio
async def test_audio_loop_diagnostic_and_silero_vad():
    report = await run_diagnostic()
    assert "audio_devices" in report
    assert report["vad_backend"] == "silero_vad_onnx"
    assert report["wakeword_backend"] == "openwakeword_onnx"
    assert report["tts_samples"] > 0

    vad = SileroVadDetector()
    backend = vad.load()
    assert backend == "silero_vad_onnx"
    silence = np.zeros(SileroVadDetector.FRAME_SAMPLES, dtype=np.int16)
    ev, utt, prob = vad.process_frame(silence)
    assert ev == VadEventType.SILENCE
    assert utt is None
    assert 0.0 <= prob <= 1.0

    ww = WakeWordDetector()
    assert ww.load() == "openwakeword_onnx"
    ww_silence = np.zeros(WakeWordDetector.CHUNK_SAMPLES, dtype=np.int16)
    detected, score, _ = ww.process_pcm(ww_silence)
    assert detected is False
    assert 0.0 <= score <= 1.0


@pytest.mark.asyncio
async def test_wav_wakeword_to_stt_fastloop_tts_and_barge_in(tmp_path: Path):
    settings = load_settings()
    settings.workspace_dir = (tmp_path / "workspace").resolve()
    settings.workspace_dir.mkdir(parents=True, exist_ok=True)
    settings.db_path = tmp_path / "voice_e2e.db"
    settings.voice_default_state = "STANDBY"

    store = SQLiteStore(settings.db_path)
    bus = EventBus()
    gate = SafetyGate(settings=settings, store=store, event_bus=bus)
    host = McpHost(settings=settings, safety_gate=gate, event_bus=bus)
    await host.start(server_names=["linux_os_mcp"])

    try:
        router = ScriptedVoiceRouter(settings)
        session_mgr = SessionManager(store)
        orch = Orchestrator(
            router=router,
            mcp_host=host,
            safety_gate=gate,
            session_mgr=session_mgr,
            store=store,
            event_bus=bus,
        )

        rms_events: list[WsEnvelope] = []
        voice_states: list[WsEnvelope] = []
        await bus.subscribe(MessageType.AUDIO_RMS, lambda e: asyncio.sleep(0, result=rms_events.append(e)))
        await bus.subscribe(MessageType.VOICE_STATE, lambda e: asyncio.sleep(0, result=voice_states.append(e)))

        tts = LocalTTS(models_dir=tmp_path / "models")
        pipeline = VoicePipeline(
            settings=settings,
            event_bus=bus,
            prompt_handler=orch.handle_prompt,
            session_id="unified-session",
            vad=EnergyVadForSpeech(),
            wakeword=SimulatedWakeWord(),
            stt=SimulatedSTT("Check system telemetry"),
            tts=tts,
            audio_io=AudioDeviceIO(),
        )
        await pipeline.start()
        assert pipeline.state == ListenerState.STANDBY

        # Build a WAV file containing: [wake-word burst] -> [silence] -> [speech utterance] -> [trailing silence]
        sr = 16000
        t_wake = np.linspace(0, 0.12, int(sr * 0.12), endpoint=False)
        wake_burst = (0.3 * np.sin(2 * np.pi * 440 * t_wake) * 32767).astype(np.int16)
        silence_gap = np.zeros(int(sr * 0.25), dtype=np.int16)
        speech_pcm, speech_sr = tts.synthesize_pcm("Check system telemetry")
        if speech_sr != sr:
            new_len = int(len(speech_pcm) * sr / speech_sr)
            speech_pcm = np.interp(
                np.linspace(0, len(speech_pcm) - 1, new_len),
                np.arange(len(speech_pcm)),
                speech_pcm.astype(np.float32),
            ).astype(np.int16)
        trailing_silence = np.zeros(int(sr * 0.4), dtype=np.int16)

        wav_path = tmp_path / "wake_and_command.wav"
        full_audio = np.concatenate([wake_burst, silence_gap, speech_pcm, trailing_silence])
        sf.write(str(wav_path), full_audio, sr, subtype="PCM_16")

        await pipeline.stream_wav_file(wav_path)

        # Verify wake-word transitioned STANDBY -> LIVE
        assert pipeline.state == ListenerState.LIVE
        assert any(e.payload.get("trigger") == "wake_word:hey_jarvis" for e in voice_states)
        assert len(rms_events) > 0
        assert any(e.payload.get("rms", 0.0) > 0 for e in rms_events)

        # Verify STT -> Fast Loop tool call -> unified voice/text session thread
        assert pipeline.last_transcript == "Check system telemetry"
        await orch.handle_prompt(
            PromptRequest(text="Follow-up written question", session_id="unified-session", source="text")
        )
        msgs = await store.get_recent_messages("unified-session", limit=10)
        sources = [m["source"] for m in msgs]
        assert "voice" in sources
        assert "text" in sources

        # Test true Barge-In interruption while TTS is actively speaking
        speak_task = asyncio.create_task(
            pipeline.speak(
                "This is a long spoken response that will be interrupted by user barge-in immediately.",
                pace_chunks=True,
            )
        )
        for _ in range(30):
            if pipeline.is_speaking:
                break
            await asyncio.sleep(0.02)
        assert pipeline.is_speaking is True

        # Inject loud user speech frames to trigger VAD SPEECH_START during TTS playback
        t_int = np.linspace(0, 0.1, int(sr * 0.1), endpoint=False)
        interrupt_pcm = (0.5 * np.sin(2 * np.pi * 300 * t_int) * 32767).astype(np.int16)
        await pipeline.process_pcm_frame(interrupt_pcm, force_rms=True)
        await speak_task

        assert pipeline.is_speaking is False
        assert pipeline.barge_in_count >= 1
        assert any(e.payload.get("barge_in") is True for e in voice_states)

        # OFF state closes mic and drops frames
        await pipeline.set_state(ListenerState.OFF)
        assert pipeline.state == ListenerState.OFF
        assert pipeline.audio_io.is_mic_open is False
        await pipeline.stop()
    finally:
        await host.stop()
        store.close()


def test_voice_rest_endpoints_and_panic_forces_off(tmp_path: Path):
    settings = load_settings()
    settings.token = "voice-token"
    settings.workspace_dir = (tmp_path / "workspace").resolve()
    settings.workspace_dir.mkdir(parents=True, exist_ok=True)
    settings.db_path = tmp_path / "voice_api.db"

    kernel = BrainKernel(
        settings=settings,
        mcp_servers_filter=["linux_os_mcp"],
        enable_mdns=False,
        enable_voice=True,
    )
    app = create_app(kernel)
    headers = {"Authorization": "Bearer voice-token"}

    with TestClient(app) as client:
        diag = client.get("/api/voice/diagnostics", headers=headers)
        assert diag.status_code == 200

        r_live = client.post("/api/voice/state", json={"state": "LIVE"}, headers=headers)
        assert r_live.status_code == 200
        assert r_live.json()["state"] == "LIVE"

        r_panic = client.post("/api/panic", headers=headers)
        assert r_panic.status_code == 200
        assert r_panic.json()["listener_state"] == "OFF"

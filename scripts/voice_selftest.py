#!/usr/bin/env python3
"""Voice self-test: speak commands (via espeak-ng) through the REAL voice pipeline and verify the right action fires.

    .venv/bin/python scripts/voice_selftest.py            # quick run
    .venv/bin/python scripts/voice_selftest.py --voices 3  # more speaker variety

Real components: Silero VAD, faster-whisper STT, intent engine, event bus, sentence-pipelined TTS.
Stubbed (so the test is safe to run on your own machine): speakers/mic, side-effecting REST calls (volume, notes…),
and the clipboard.  Exit code 1 if any command fails.
"""

from __future__ import annotations

import argparse
import asyncio
import io
import subprocess
import sys
import time
import wave
from pathlib import Path
from typing import Any

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from brain.core.config import load_settings  # noqa: E402
from brain.core.event_bus import EventBus  # noqa: E402
from brain.core.protocol import ListenerState, MessageType  # noqa: E402
from brain.core.session import SessionManager  # noqa: E402
from brain.core.storage import SQLiteStore  # noqa: E402
from brain.llm.router import ModelRouter  # noqa: E402
from brain.mcp_host.manager import McpHost  # noqa: E402
from brain.orchestrator import intents as intents_mod  # noqa: E402
from brain.orchestrator.coordinator import Orchestrator  # noqa: E402
from brain.safety.gate import SafetyGate  # noqa: E402
from brain.voice.pipeline import VoicePipeline  # noqa: E402


class SilentAudio:
    """Audio device stub: no mic, no speakers."""

    is_mic_open = False

    def open_mic(self, *_a: Any, **_k: Any) -> None:
        self.is_mic_open = True

    def close_mic(self) -> None:
        self.is_mic_open = False

    def close(self) -> None:
        self.is_mic_open = False

    def enqueue_playback(self, *_a: Any, **_k: Any) -> None:
        pass

    def clear_playback_queue(self) -> None:
        pass


def ui(action: str, **kw: Any):
    def check(ev: list[dict[str, Any]], api: list[tuple]) -> bool:
        for e in ev:
            if e.get("action") != action:
                continue
            if all((e.get("args", {}).get(k) == v or e.get(k) == v) for k, v in kw.items()):
                return True
        return False

    return check


def api_call(path_part: str, method: str = "POST", **body_kw: Any):
    def check(ev: list[dict[str, Any]], api: list[tuple]) -> bool:
        return any(m == method and path_part in p and all((b or {}).get(k) == v for k, v in body_kw.items()) for m, p, b in api)

    return check


def url_opened(fragment: str):
    def check(ev: list[dict[str, Any]], api: list[tuple]) -> bool:
        return any(e.get("action") == "open_app" and e.get("app") == "browser" and fragment in str(e.get("args", {}).get("url", "")) for e in ev)

    return check


CASES: list[tuple[str, Any, str]] = [
    ("open browser", ui("open_app", app="browser"), "open the browser"),
    ("open the terminal", ui("open_app", app="terminal"), "open an app"),
    ("open files", ui("open_app", app="files"), "open an app"),
    ("go to youtube dot com", url_opened("youtube.com"), "open a website by spoken domain"),
    ("open github", url_opened("github.com"), "open a website by name"),
    ("open this website", url_opened("news.ycombinator.com"), "open the website on the clipboard"),
    ("search for linux tutorials", url_opened("bing.com/search?q=linux+tutorial"), "web search"),
    ("scroll down", ui("scroll", direction="down"), "scroll"),
    ("scroll up", ui("scroll", direction="up"), "scroll"),
    ("scroll to the bottom", ui("scroll", direction="bottom"), "scroll to bottom"),
    ("go back", ui("browser_op", op="back"), "browser history"),
    ("refresh the page", ui("browser_op", op="reload"), "reload"),
    ("click link two", ui("browser_op", op="click", index=2), "click link by number"),
    ("set volume to forty", api_call("/api/os/audio/volume", percent=40), "volume"),
    ("mute", api_call("/api/os/audio/mute", muted=True), "mute"),
    ("take a note buy milk", api_call("/api/os/notes"), "note"),
    ("remind me to stretch in ten minutes", api_call("/api/os/tasks"), "reminder"),
    ("lock the screen", ui("lock"), "lock"),
    ("switch to workspace two", ui("switch_workspace", index=1), "workspace"),
    ("snap this window to the left", ui("snap_focused", zone="left"), "window snap"),
    ("open files and then the terminal", lambda ev, api: [e.get("app") for e in ev if e.get("action") == "open_app"] == ["files", "terminal"], "compound command"),
    ("what time is it", lambda ev, api: True, "answer a question (reply checked separately)"),
]


def synth(text: str, voice: str, speed: int) -> np.ndarray:
    wav = subprocess.run(["espeak-ng", "--stdout", "-v", voice, "-s", str(speed), text], capture_output=True, check=True).stdout
    with wave.open(io.BytesIO(wav)) as wf:
        sr, raw = wf.getframerate(), wf.readframes(wf.getnframes())
    pcm = np.frombuffer(raw, dtype=np.int16).astype(np.float32)
    pcm = np.interp(np.linspace(0, len(pcm) - 1, int(len(pcm) * 16000 / sr)), np.arange(len(pcm)), pcm)
    pcm = pcm / max(1.0, np.abs(pcm).max()) * 0.6 * 32767  # normalize like a normal mic level
    return pcm.astype(np.int16)


async def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--voices", type=int, default=1, help="1 = en-us, 2 = + female, 3 = + fast male")
    args = ap.parse_args()
    voices = [("en-us", 160), ("en-us+f3", 150), ("en-gb", 185)][: max(1, args.voices)]

    settings = load_settings()
    tmp = Path("/tmp/aos-voice-selftest")
    tmp.mkdir(exist_ok=True)
    settings.db_path = tmp / "selftest.db"
    settings.workspace_dir = tmp
    store = SQLiteStore(settings.db_path)
    bus = EventBus()
    gate = SafetyGate(settings=settings, store=store, event_bus=bus)
    host = McpHost(settings=settings, safety_gate=gate, event_bus=bus)
    await host.start(server_names=["linux_os_mcp"])

    api_log: list[tuple] = []

    async def fake_api(method: str, path: str, body: dict | None = None) -> Any:
        api_log.append((method, path, body))
        if path == "/api/os/audio":
            return {"output": {"volume": 50}}
        if path == "/api/os/display":
            return {"brightness_percent": 50}
        return {"ok": True}

    intents_mod._clipboard_text = lambda: "https://news.ycombinator.com/item?id=1"  # no real clipboard access

    orch = Orchestrator(router=ModelRouter(settings), mcp_host=host, safety_gate=gate, session_mgr=SessionManager(store), store=store, event_bus=bus)
    orch.intents.call_api = fake_api

    ui_events: list[dict[str, Any]] = []
    voice_events: list[dict[str, Any]] = []
    spoken: list[str] = []

    async def on_os(e: Any) -> None:
        if e.payload.get("kind") == "ui_command":
            ui_events.append(e.payload)

    async def on_voice(e: Any) -> None:
        voice_events.append(e.payload)

    await bus.subscribe(MessageType.OS_EVENT, on_os)
    await bus.subscribe(MessageType.VOICE_STATE, on_voice)

    pipe = VoicePipeline(settings=settings, event_bus=bus, prompt_handler=orch.handle_prompt, session_id="selftest", audio_io=SilentAudio())  # type: ignore[arg-type]
    real_speak = pipe.speak

    async def spy_speak(text: str, pace_chunks: bool = True) -> bool:
        spoken.append(text)
        return await real_speak(text, pace_chunks=False)

    pipe.speak = spy_speak  # type: ignore[method-assign]
    await pipe.start()
    await asyncio.to_thread(pipe._preload_models)  # noqa: SLF001
    await pipe.set_state(ListenerState.LIVE)

    print(f"{'command (spoken)':44} {'heard':40} {'stt':>6} {'total':>7}  result")
    print("-" * 112)
    fails = 0
    total = 0
    sr = 16000
    for voice, speed in voices:
        for text, check, what in CASES:
            total += 1
            ui_events.clear(), api_log.clear(), spoken.clear(), voice_events.clear()
            pipe.last_transcript = ""
            pcm = np.concatenate([np.zeros(int(sr * 0.35), np.int16), synth(text, voice, speed), np.zeros(int(sr * 0.9), np.int16)])
            t0 = time.perf_counter()
            await pipe.stream_wav_file_array(pcm) if hasattr(pipe, "stream_wav_file_array") else await _feed(pipe, pcm)
            wall = (time.perf_counter() - t0) * 1000
            lat = next((v["latency"] for v in reversed(voice_events) if "latency" in v), {})
            heard = pipe.last_transcript
            ok = bool(heard) and bool(check(ui_events, api_log)) and bool(spoken)
            fails += 0 if ok else 1
            print(f"{(text if voice == voices[0][0] else text + ' [' + voice + ']')[:44]:44} {heard[:40]:40} {lat.get('stt_ms', '-'):>6} {lat.get('total_ms', int(wall)):>7}  {'PASS' if ok else 'FAIL  <- ' + what}")
    print("-" * 112)
    print(f"{total - fails}/{total} voice commands executed correctly")
    await pipe.stop()
    await host.stop()
    store.close()
    return 1 if fails else 0


async def _feed(pipe: VoicePipeline, pcm: np.ndarray, chunk: int = 512) -> None:
    for i in range(0, len(pcm), chunk):
        await pipe.process_pcm_frame(pcm[i : i + chunk], force_rms=True)
        await asyncio.sleep(0)
    if pipe._utterance_tasks:  # noqa: SLF001
        await asyncio.gather(*list(pipe._utterance_tasks), return_exceptions=True)  # noqa: SLF001


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))

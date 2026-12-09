"""Audio loop & local voice stack diagnostic utility."""

from __future__ import annotations

import asyncio
import json

from brain.core.config import load_settings
from brain.voice.audio_io import AudioDeviceIO
from brain.voice.tts import LocalTTS
from brain.voice.vad import SileroVadDetector
from brain.voice.wakeword import WakeWordDetector


async def run_diagnostic() -> dict[str, object]:
    settings = load_settings()
    audio_diag = AudioDeviceIO.get_diagnostics()

    vad = SileroVadDetector()
    vad_backend = vad.load()

    ww = WakeWordDetector()
    ww_backend = ww.load()

    tts = LocalTTS(models_dir=settings.root_dir / "data" / "models")
    pcm, sr = tts.synthesize_pcm("OpenAgentOS voice diagnostic complete.")

    return {
        "audio_devices": audio_diag,
        "vad_backend": vad_backend,
        "wakeword_backend": ww_backend,
        "tts_backend": tts.active_backend,
        "tts_samples": int(pcm.size),
        "tts_sample_rate": sr,
    }


def main() -> None:
    report = asyncio.run(run_diagnostic())
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

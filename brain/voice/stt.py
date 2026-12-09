"""Streaming-ready local Speech-to-Text backed by faster-whisper (MIT)."""

from __future__ import annotations

import logging
import os

import numpy as np

logger = logging.getLogger(__name__)

_SILENCE_HALLUCINATIONS = {
    "you",
    "you.",
    "thank you",
    "thank you.",
    "thanks for watching.",
    "thanks for watching",
    "bye",
    "bye.",
    "i love it.",
    "let's do it.",
}


_OS_VOCAB = (
    "Open files, terminal, settings, calendar, notes, tasks, browser, system monitor, code editor, media player. "
    "Set volume to forty. Mute. Unmute. Brightness up. Scroll down. Scroll up. Go back. Refresh the page. Click link two. "
    "Snap this window to the left. Switch to workspace two. Remind me to stretch in ten minutes. Take a note. "
    "Go to youtube dot com. Open this website. Search for linux. Lock the screen. Jarvis."
)


class WhisperTranscriber:
    """Local CPU/iGPU Speech-to-Text using faster-whisper int8 quantization."""

    def __init__(
        self,
        model_size: str = "base.en",
        device: str = "cpu",
        compute_type: str = "int8",
    ) -> None:
        self.model_size = model_size
        self.device = device
        self.compute_type = compute_type
        self._model = None

    def load(self) -> None:
        if self._model is not None:
            return
        from faster_whisper import WhisperModel

        self._model = WhisperModel(
            self.model_size,
            device=self.device,
            compute_type=self.compute_type,
            cpu_threads=max(4, min(8, (os.cpu_count() or 4))),
            num_workers=1,
        )
        logger.info("Loaded faster-whisper (%s, %s, %s)", self.model_size, self.device, self.compute_type)

    @property
    def loaded(self) -> bool:
        return self._model is not None

    def transcribe_pcm(self, pcm_int16: np.ndarray, sample_rate: int = 16000, initial_prompt: str | None = None) -> str:
        """Transcribe 16kHz int16 PCM audio into clean text.

        ``initial_prompt`` biases decoding toward expected vocabulary (see brain.voice.correct.build_vocab_prompt).
        """
        if pcm_int16.size == 0:
            return ""
        self.load()
        assert self._model is not None

        audio_f32 = pcm_int16.astype(np.float32) / 32768.0
        if audio_f32.size < 16000 * 1.2:  # short commands ("mute") decode far more reliably with a little context silence
            pad = np.zeros(int(16000 * 0.4), dtype=np.float32)
            audio_f32 = np.concatenate([pad, audio_f32, pad])
        if sample_rate != 16000 and sample_rate > 0:
            # Simple linear resample to 16kHz if needed
            new_len = int(len(audio_f32) * 16000 / sample_rate)
            audio_f32 = np.interp(
                np.linspace(0, len(audio_f32) - 1, new_len),
                np.arange(len(audio_f32)),
                audio_f32,
            ).astype(np.float32)

        segments, _info = self._model.transcribe(
            audio_f32,
            beam_size=1,
            vad_filter=False,
            language="en",
            condition_on_previous_text=False,
            # bias decoding toward OS vocabulary: better accuracy at zero latency cost
            initial_prompt=initial_prompt or _OS_VOCAB,
            without_timestamps=True,
            no_speech_threshold=0.65,
            log_prob_threshold=-1.0,
        )
        kept: list[str] = []
        for seg in segments:
            if getattr(seg, "no_speech_prob", 0.0) > 0.7:
                continue
            if seg.text:
                kept.append(seg.text.strip())
        text = " ".join(kept).strip()
        if text.lower() in _SILENCE_HALLUCINATIONS:
            rms = float(np.sqrt(np.mean(audio_f32 * audio_f32)))
            if rms < 0.04:
                return ""
        return text

    def transcribe_wav_file(self, wav_path: str) -> str:
        """Transcribe a WAV file from disk directly."""
        import soundfile as sf

        data, sr = sf.read(wav_path, dtype="int16")
        if data.ndim > 1:
            data = data[:, 0]
        return self.transcribe_pcm(data, sample_rate=int(sr))

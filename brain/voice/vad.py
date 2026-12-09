"""Silero VAD wrapper with stateful speech segmentation and barge-in detection."""

from __future__ import annotations

import logging
from collections import deque
from enum import StrEnum

import numpy as np

logger = logging.getLogger(__name__)


class VadEventType(StrEnum):
    SILENCE = "silence"
    SPEECH_START = "speech_start"
    SPEECH_CONTINUE = "speech_continue"
    SPEECH_END = "speech_end"


class SileroVadDetector:
    """Stateful Voice Activity Detector backed by Silero VAD (MIT) with RMS fallback."""

    SAMPLE_RATE = 16000
    FRAME_SAMPLES = 512  # 32ms @ 16kHz (required by Silero VAD v5)

    def __init__(
        self,
        threshold: float = 0.5,
        min_silence_ms: int = 500,
        speech_pad_ms: int = 150,
    ) -> None:
        self.threshold = threshold
        self.min_silence_frames = max(1, min_silence_ms // 32)
        self.pad_frames = max(1, speech_pad_ms // 32)
        self._model = None
        self.backend_name = "uninitialized"

        self._in_speech = False
        self._silence_counter = 0
        self._pre_roll: deque[np.ndarray] = deque(maxlen=self.pad_frames)
        self._speech_buffer: list[np.ndarray] = []

    def load(self) -> str:
        if self._model is not None:
            return self.backend_name
        try:
            from silero_vad import load_silero_vad

            self._model = load_silero_vad(onnx=True)
            self.backend_name = "silero_vad_onnx"
            logger.info("Loaded Silero VAD (ONNX)")
        except Exception as exc:
            logger.warning("Silero VAD unavailable (%s); using energy RMS VAD fallback", exc)
            self._model = "rms_fallback"
            self.backend_name = "rms_fallback"
        return self.backend_name

    def reset(self) -> None:
        self._in_speech = False
        self._silence_counter = 0
        self._pre_roll.clear()
        self._speech_buffer.clear()
        if self._model not in (None, "rms_fallback") and hasattr(self._model, "reset_states"):
            try:
                self._model.reset_states()
            except Exception:
                pass

    def speech_probability(self, frame_int16: np.ndarray) -> float:
        """Return speech probability [0.0, 1.0] for a 512-sample 16kHz int16 frame."""
        self.load()
        if len(frame_int16) < self.FRAME_SAMPLES:
            padded = np.zeros(self.FRAME_SAMPLES, dtype=np.int16)
            padded[: len(frame_int16)] = frame_int16
            frame_int16 = padded
        elif len(frame_int16) > self.FRAME_SAMPLES:
            frame_int16 = frame_int16[: self.FRAME_SAMPLES]

        float_frame = frame_int16.astype(np.float32) / 32768.0
        if self._model == "rms_fallback":
            rms = float(np.sqrt(np.mean(float_frame * float_frame)))
            return min(1.0, rms * 10.0)

        import torch

        tensor = torch.from_numpy(float_frame)
        prob = float(self._model(tensor, self.SAMPLE_RATE).item())
        return prob

    def process_frame(self, frame_int16: np.ndarray) -> tuple[VadEventType, np.ndarray | None, float]:
        """Process one 512-sample frame and emit segmentation event + completed utterance PCM."""
        prob = self.speech_probability(frame_int16)
        is_speech = prob >= self.threshold

        if not self._in_speech:
            self._pre_roll.append(frame_int16.copy())
            if is_speech:
                self._in_speech = True
                self._silence_counter = 0
                self._speech_buffer = list(self._pre_roll)
                return VadEventType.SPEECH_START, None, prob
            return VadEventType.SILENCE, None, prob

        # Currently inside speech segment
        self._speech_buffer.append(frame_int16.copy())
        if is_speech:
            self._silence_counter = 0
            return VadEventType.SPEECH_CONTINUE, None, prob

        self._silence_counter += 1
        if self._silence_counter >= self.min_silence_frames:
            utterance = np.concatenate(self._speech_buffer) if self._speech_buffer else np.array([], dtype=np.int16)
            self._in_speech = False
            self._silence_counter = 0
            self._speech_buffer.clear()
            self._pre_roll.clear()
            return VadEventType.SPEECH_END, utterance, prob

        return VadEventType.SPEECH_CONTINUE, None, prob

"""openWakeWord detector (Apache 2.0) for low-CPU STANDBY wake-word listening."""

from __future__ import annotations

import logging

import numpy as np

logger = logging.getLogger(__name__)


class WakeWordDetector:
    """Detects configured wake word (e.g., hey_jarvis) on 16kHz PCM audio."""

    CHUNK_SAMPLES = 1280  # 80ms @ 16kHz recommended by openWakeWord

    def __init__(self, model_name: str = "hey_jarvis", threshold: float = 0.55) -> None:
        self.model_name = model_name
        self.threshold = threshold
        self._oww = None
        self.backend_name = "uninitialized"
        self._buf = np.array([], dtype=np.int16)

    def load(self) -> str:
        if self._oww is not None:
            return self.backend_name
        try:
            import inspect

            from openwakeword.model import Model

            sig = inspect.signature(Model.__init__)
            if "inference_framework" in sig.parameters:
                try:
                    self._oww = Model(wakeword_models=[self.model_name], inference_framework="onnx")
                except Exception:
                    self._oww = Model(inference_framework="onnx")
            else:
                self._oww = Model()
            self.backend_name = "openwakeword_onnx"
            logger.info("Loaded openWakeWord (%s)", list(self._oww.models.keys()))
        except Exception as exc:
            logger.warning("openWakeWord model load failed (%s); wake-word requires manual/API trigger", exc)
            self._oww = "unavailable"
            self.backend_name = "unavailable"
        return self.backend_name

    def reset(self) -> None:
        self._buf = np.array([], dtype=np.int16)
        if self._oww not in (None, "unavailable") and hasattr(self._oww, "reset"):
            try:
                self._oww.reset()
            except Exception:
                pass

    def process_pcm(self, pcm_int16: np.ndarray) -> tuple[bool, float, str | None]:
        """Feed arbitrary-length 16kHz int16 PCM; returns (detected, max_score, model_key)."""
        self.load()
        if self._oww == "unavailable":
            return False, 0.0, None

        self._buf = np.concatenate([self._buf, pcm_int16.astype(np.int16, copy=False)])
        detected = False
        best_score = 0.0
        best_model: str | None = None

        while len(self._buf) >= self.CHUNK_SAMPLES:
            chunk = self._buf[: self.CHUNK_SAMPLES]
            self._buf = self._buf[self.CHUNK_SAMPLES :]
            preds = self._oww.predict(chunk)
            for name, score in preds.items():
                if self.model_name and self.model_name in self._oww.models and name != self.model_name:
                    continue
                fscore = float(score)
                if fscore > best_score:
                    best_score = fscore
                    best_model = name
                if fscore >= self.threshold:
                    detected = True
        return detected, best_score, best_model

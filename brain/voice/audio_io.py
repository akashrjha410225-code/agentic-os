"""OS Audio I/O wrapper using sounddevice with interruptible playback queue & diagnostics."""

from __future__ import annotations

import logging
import queue
import threading
from collections.abc import Callable
from typing import Any

import numpy as np

logger = logging.getLogger(__name__)


class AudioDeviceIO:
    """Manages local microphone capture and interruptible speaker playback."""

    def __init__(self, sample_rate: int = 16000, frame_samples: int = 512) -> None:
        self.sample_rate = sample_rate
        self.frame_samples = frame_samples
        self._input_stream = None
        self._output_stream = None
        self._play_queue: queue.Queue[np.ndarray] = queue.Queue()
        self._play_lock = threading.Lock()
        self._current_chunk: np.ndarray | None = None
        self._current_offset = 0
        self._mic_open = False
        self._on_mic_frame: Callable[[np.ndarray], None] | None = None

    @staticmethod
    def get_diagnostics() -> dict[str, Any]:
        """Inspect host audio devices cleanly without crashing in headless environments."""
        try:
            import sounddevice as sd

            devices = sd.query_devices()
            inputs = [d["name"] for d in devices if d.get("max_input_channels", 0) > 0]
            outputs = [d["name"] for d in devices if d.get("max_output_channels", 0) > 0]
            return {
                "available": True,
                "input_devices": inputs,
                "output_devices": outputs,
                "default_device": str(sd.default.device),
            }
        except Exception as exc:
            return {
                "available": False,
                "error": str(exc),
                "input_devices": [],
                "output_devices": [],
            }

    @property
    def is_mic_open(self) -> bool:
        return self._mic_open

    def open_mic(self, on_frame: Callable[[np.ndarray], None]) -> bool:
        """Open OS microphone stream; returns False if no physical mic device exists."""
        if self._mic_open:
            self._on_mic_frame = on_frame
            return True
        self._on_mic_frame = on_frame
        try:
            import sounddevice as sd

            def _callback(indata: np.ndarray, frames: int, time_info: Any, status: Any) -> None:
                if status:
                    logger.debug("Audio input status: %s", status)
                if self._on_mic_frame is not None:
                    mono = indata[:, 0].copy()
                    self._on_mic_frame(mono)

            self._input_stream = sd.InputStream(
                samplerate=self.sample_rate,
                channels=1,
                dtype="int16",
                blocksize=self.frame_samples,
                callback=_callback,
            )
            self._input_stream.start()
            self._mic_open = True
            logger.info("OS microphone stream opened (%d Hz)", self.sample_rate)
            return True
        except Exception as exc:
            logger.info("OS microphone stream unavailable (%s); running in virtual/API audio mode", exc)
            self._input_stream = None
            self._mic_open = False
            return False

    def close_mic(self) -> None:
        """Close OS microphone stream completely (used in ListenerState.OFF)."""
        self._on_mic_frame = None
        if self._input_stream is not None:
            try:
                self._input_stream.stop()
                self._input_stream.close()
            except Exception as exc:
                logger.debug("Error closing mic stream: %s", exc)
            finally:
                self._input_stream = None
        self._mic_open = False

    def _ensure_output_stream(self, sample_rate: int) -> bool:
        if self._output_stream is not None:
            return True
        try:
            import sounddevice as sd

            def _out_cb(outdata: np.ndarray, frames: int, time_info: Any, status: Any) -> None:
                outdata.fill(0)
                filled = 0
                with self._play_lock:
                    while filled < frames:
                        if self._current_chunk is None or self._current_offset >= len(self._current_chunk):
                            try:
                                self._current_chunk = self._play_queue.get_nowait()
                                self._current_offset = 0
                            except queue.Empty:
                                self._current_chunk = None
                                break
                        avail = len(self._current_chunk) - self._current_offset
                        take = min(avail, frames - filled)
                        outdata[filled : filled + take, 0] = self._current_chunk[
                            self._current_offset : self._current_offset + take
                        ]
                        self._current_offset += take
                        filled += take

            self._output_stream = sd.OutputStream(
                samplerate=sample_rate,
                channels=1,
                dtype="int16",
                callback=_out_cb,
            )
            self._output_stream.start()
            return True
        except Exception as exc:
            logger.debug("OS speaker stream unavailable (%s); skipping hardware playback", exc)
            self._output_stream = None
            return False

    def enqueue_playback(self, pcm_int16: np.ndarray, sample_rate: int = 24000) -> bool:
        if pcm_int16.size == 0:
            return False
        if not self._ensure_output_stream(sample_rate):
            return False
        self._play_queue.put(pcm_int16.astype(np.int16, copy=False))
        return True

    def clear_playback_queue(self) -> None:
        """Immediately stop active audio playback & drop queued TTS chunks (Barge-In)."""
        with self._play_lock:
            self._current_chunk = None
            self._current_offset = 0
            while not self._play_queue.empty():
                try:
                    self._play_queue.get_nowait()
                except queue.Empty:
                    break

    def close(self) -> None:
        self.close_mic()
        self.clear_playback_queue()
        if self._output_stream is not None:
            try:
                self._output_stream.stop()
                self._output_stream.close()
            except Exception:
                pass
            self._output_stream = None

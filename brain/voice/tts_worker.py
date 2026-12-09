"""Out-of-process speech synthesis.

Kokoro (onnxruntime + phonemizer/espeak via ctypes) and Piper load native libraries and start their own thread
pools. Doing that inside the brain process, next to the asyncio event loop, uvicorn, faster-whisper and code that
forks children (the terminal's PTY uses ``preexec_fn``), can deadlock the whole brain: a fork taken while another
thread holds a native lock (the dynamic-loader lock during ``dlopen``, an allocator or OpenMP lock) leaves the child
stuck before ``exec`` and the parent waiting on it forever.

So the heavy engines run in a separate, freshly exec'd Python process (``python -m brain.voice.tts_worker``; no
fork of the brain), talking over stdin/stdout:

    request  (one JSON line):  {"id": 1, "op": "synth", "text": "...", "primary": "piper", "kokoro_voice": "af_heart"}
    response (one JSON line):  {"id": 1, "ok": true, "sr": 22050, "n": 12345, "backend": "piper_tts"}
                               followed by n int16 little-endian samples (2*n raw bytes)

Every call has a deadline. A worker that stalls or dies is killed, the call falls back to espeak-ng (an exec'd CLI)
and the worker is restarted on a later call after a short back-off.
"""

from __future__ import annotations

import json
import logging
import os
import select
import subprocess
import sys
import threading
import time
from pathlib import Path

import numpy as np

logger = logging.getLogger(__name__)

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
LOAD_TIMEOUT_S = 90.0  # first request loads the model (Kokoro: ~1-2 s on a laptop CPU; generous for slow disks)
RESTART_BACKOFF_S = 20.0


def synth_timeout(text: str) -> float:
    """Deadline for one synthesis call: Kokoro runs ~2x real time on CPU; Piper ~15x."""
    return 6.0 + 0.12 * len(text)


class TtsWorkerError(RuntimeError):
    pass


class TtsWorker:
    """Client for one long-lived synthesis process. Thread-safe; calls are serialised."""

    def __init__(self, models_dir: Path, piper_model: str, python: str | None = None) -> None:
        self.models_dir = Path(models_dir)
        self.piper_model = piper_model
        self.python = python or sys.executable
        self._proc: subprocess.Popen[bytes] | None = None
        self._lock = threading.Lock()
        self._next_id = 0
        self._loaded_engine: str | None = None
        self._failed_at = 0.0
        self.restarts = 0
        self.timeouts = 0
        self.last_backend = "uninitialized"

    # ---- lifecycle ----------------------------------------------------------------------
    @property
    def alive(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    def _start(self) -> None:
        env = dict(os.environ)
        env["PYTHONPATH"] = str(_PROJECT_ROOT) + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
        env.setdefault("OMP_NUM_THREADS", "4")  # leave CPU for speech recognition and the UI
        self._proc = subprocess.Popen(  # exec of a fresh interpreter: no fork of the brain's threads/locks survives
            [self.python, "-m", "brain.voice.tts_worker", "--models-dir", str(self.models_dir), "--piper-model", self.piper_model],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=None, env=env, cwd=str(_PROJECT_ROOT),
            close_fds=True, bufsize=0,
        )
        self._loaded_engine = None
        logger.info("TTS worker started (pid %s)", self._proc.pid)

    def stop(self) -> None:
        proc, self._proc = self._proc, None
        if proc is None:
            return
        try:
            if proc.stdin:
                proc.stdin.close()
            proc.wait(timeout=1.5)
        except Exception:
            proc.kill()
            try:
                proc.wait(timeout=2)
            except Exception:
                pass

    def _fail(self, why: str) -> None:
        self._failed_at = time.monotonic()
        logger.warning("TTS worker failed (%s); killing it and falling back", why)
        proc, self._proc = self._proc, None
        if proc is not None:
            proc.kill()
            try:
                proc.wait(timeout=2)
            except Exception:
                pass

    # ---- I/O -----------------------------------------------------------------------------
    def _read_exact(self, n: int, deadline: float) -> bytes:
        assert self._proc is not None and self._proc.stdout is not None
        fd = self._proc.stdout.fileno()
        buf = bytearray()
        while len(buf) < n:
            left = deadline - time.monotonic()
            if left <= 0:
                raise TimeoutError
            ready, _, _ = select.select([fd], [], [], left)
            if not ready:
                raise TimeoutError
            chunk = os.read(fd, min(1 << 20, n - len(buf)))
            if not chunk:
                raise TtsWorkerError("worker exited")
            buf += chunk
        return bytes(buf)

    def _read_line(self, deadline: float) -> bytes:
        out = bytearray()
        while not out.endswith(b"\n"):
            out += self._read_exact(1, deadline)
            if len(out) > 65536:
                raise TtsWorkerError("malformed worker reply")
        return bytes(out)

    def synthesize(self, text: str, primary: str, kokoro_voice: str, timeout: float | None = None) -> tuple[np.ndarray, int, str]:
        """Synthesize in the worker. Raises TimeoutError / TtsWorkerError (the caller falls back)."""
        with self._lock:
            if not self.alive:
                if self._failed_at and time.monotonic() - self._failed_at < RESTART_BACKOFF_S:
                    raise TtsWorkerError("worker restarting (back-off)")
                if self._failed_at:
                    self.restarts += 1
                self._start()
            assert self._proc is not None and self._proc.stdin is not None
            self._next_id += 1
            rid = self._next_id
            first = self._loaded_engine != primary
            limit = (LOAD_TIMEOUT_S if first else 0.0) + (timeout or synth_timeout(text))
            deadline = time.monotonic() + limit
            try:
                req = {"id": rid, "op": "synth", "text": text, "primary": primary, "kokoro_voice": kokoro_voice}
                self._proc.stdin.write((json.dumps(req) + "\n").encode())
                head = json.loads(self._read_line(deadline))
                if head.get("id") != rid:
                    raise TtsWorkerError("out-of-order worker reply")
                if not head.get("ok"):
                    raise TtsWorkerError(str(head.get("error") or "synthesis failed"))
                n = int(head.get("n") or 0)
                raw = self._read_exact(2 * n, deadline) if n else b""
            except TimeoutError:
                self.timeouts += 1
                self._fail(f"no reply within {limit:.0f} s")
                raise
            except (OSError, ValueError, TtsWorkerError) as exc:
                self._fail(str(exc) or type(exc).__name__)
                raise TtsWorkerError(str(exc)) from exc
            self._loaded_engine = primary
            self.last_backend = str(head.get("backend") or primary)
            return np.frombuffer(raw, dtype="<i2").astype(np.int16), int(head.get("sr") or 22050), self.last_backend


# ---- worker process ------------------------------------------------------------------------------
def _serve(models_dir: Path, piper_model: str) -> int:
    from brain.voice.tts import LocalTTS

    # protocol gets a private copy of stdout; anything native libraries print goes to stderr instead
    proto_fd = os.dup(1)
    os.dup2(2, 1)
    out = os.fdopen(proto_fd, "wb", buffering=0)
    tts: LocalTTS | None = None
    for line in sys.stdin.buffer:
        try:
            req = json.loads(line)
        except ValueError:
            continue
        rid = req.get("id")
        try:
            if req.get("op") == "ping":
                out.write((json.dumps({"id": rid, "ok": True, "n": 0}) + "\n").encode())
                out.flush()
                continue
            primary, voice = str(req.get("primary") or "kokoro"), str(req.get("kokoro_voice") or "af_heart")
            if tts is None:
                tts = LocalTTS(models_dir, primary=primary, kokoro_voice=voice, piper_model=piper_model, isolate=False)
            else:
                tts.set_engine(primary, voice)
            pcm, sr = tts.synthesize_pcm(str(req.get("text") or ""))
            data = np.ascontiguousarray(pcm, dtype="<i2").tobytes()
            out.write((json.dumps({"id": rid, "ok": True, "sr": int(sr), "n": len(data) // 2, "backend": tts.active_backend}) + "\n").encode())
            out.write(data)
            out.flush()
        except Exception as exc:  # report, keep serving
            out.write((json.dumps({"id": rid, "ok": False, "error": f"{type(exc).__name__}: {exc}"[:300]}) + "\n").encode())
            out.flush()
    return 0


def main() -> int:
    import argparse

    ap = argparse.ArgumentParser(description="Agentic OS speech-synthesis worker (stdin/stdout protocol)")
    ap.add_argument("--models-dir", required=True)
    ap.add_argument("--piper-model", default="en_US-lessac-medium")
    a = ap.parse_args()
    logging.basicConfig(level=logging.WARNING, stream=sys.stderr, format="tts-worker %(levelname)s %(name)s: %(message)s")
    return _serve(Path(a.models_dir), a.piper_model)


if __name__ == "__main__":
    raise SystemExit(main())

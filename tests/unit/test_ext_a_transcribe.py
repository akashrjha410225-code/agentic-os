from __future__ import annotations

import numpy as np

from brain.osd import ext_a_transcribe as tr


class StubStt:
    def __init__(self):
        self.calls = []

    def transcribe_pcm(self, pcm, sr):
        self.calls.append((len(pcm), sr))
        return "hello from the stub"


def _audio(osd, name="rec.webm"):
    p = osd.home / "Music" / "Recordings" / name
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(b"fake")
    return str(p)


def test_uses_pipeline_stt(osd, monkeypatch):
    stub = StubStt()
    osd.kernel.voice_pipeline = type("P", (), {"stt": stub})()
    monkeypatch.setattr(tr, "_decode", lambda path: (np.zeros(16000 * 3, dtype=np.int16), 3.0))
    r = osd.client.post("/api/os/transcribe", json={"path": _audio(osd)})
    assert r.status_code == 200, r.text
    assert r.json()["text"] == "hello from the stub" and r.json()["duration"] == 3.0 and stub.calls == [(48000, 16000)]


def test_lazy_fallback_transcriber(osd, monkeypatch):
    stub = StubStt()
    monkeypatch.setattr(tr, "_fallback", stub)
    monkeypatch.setattr(tr, "_decode", lambda path: (np.zeros(16000, dtype=np.int16), 1.0))
    assert osd.client.post("/api/os/transcribe", json={"path": _audio(osd)}).json()["text"] == "hello from the stub"


def test_length_cap_and_validation(osd, monkeypatch):
    osd.kernel.voice_pipeline = type("P", (), {"stt": StubStt()})()
    monkeypatch.setattr(tr, "_decode", lambda path: (np.zeros(10, dtype=np.int16), 601.0))
    assert osd.client.post("/api/os/transcribe", json={"path": _audio(osd)}).status_code == 422
    assert osd.client.post("/api/os/transcribe", json={"path": str(osd.home / "missing.webm")}).status_code == 404
    txt = osd.home / "n.txt"
    txt.write_text("x")
    assert osd.client.post("/api/os/transcribe", json={"path": str(txt)}).status_code == 415
    assert osd.client.post("/api/os/transcribe", json={"path": "/etc/passwd"}).status_code == 403

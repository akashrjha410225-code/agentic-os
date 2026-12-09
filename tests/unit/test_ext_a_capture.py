from __future__ import annotations

import base64
import os

from brain.osd import ext_a_capture as cap

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 32


def test_screenshot_with_stubbed_mss(osd, monkeypatch):
    seen = []
    monkeypatch.setattr(cap, "_grab", lambda m: (seen.append(m) or (PNG, 640, 480)))
    r = osd.client.post("/api/os/screenshot", json={"delay": 0, "monitor": 2})
    assert r.status_code == 200, r.text
    j = r.json()
    assert (j["width"], j["height"]) == (640, 480) and seen == [2]
    assert j["path"].startswith(str(osd.home / "Pictures" / "Screenshots" / "Screenshot-")) and j["path"].endswith(".png")
    assert open(j["path"], "rb").read() == PNG
    n = [e for e in osd.kinds("notification")][-1]["notification"]
    assert n["app"] == "Capture" and n["actions"][0]["action"] == "open_app" and n["actions"][0]["args"]["app"] == "images"
    assert n["actions"][0]["args"]["args"]["path"] == j["path"]
    # same-second second capture never overwrites
    j2 = osd.client.post("/api/os/screenshot", json={}).json()
    assert j2["path"] != j["path"]
    lst = osd.client.get("/api/os/screenshots").json()["screenshots"]
    assert {x["path"] for x in lst} == {j["path"], j2["path"]}


def test_screenshot_errors_and_validation(osd, monkeypatch):
    def boom(m):
        raise RuntimeError("no display")

    monkeypatch.setattr(cap, "_grab", boom)
    assert osd.client.post("/api/os/screenshot", json={}).status_code == 503
    assert osd.client.post("/api/os/screenshot", json={"delay": 999}).status_code == 422
    assert osd.client.get("/api/os/screenshots").json()["screenshots"] == []


def test_write_binary_path_safety(osd):
    c = osd.client
    b64 = base64.b64encode(b"\x00\x01binary").decode()
    p = str(osd.home / "Pictures" / "a.png")
    assert c.post("/api/os/fs/write-binary", json={"path": p, "base64": b64}).status_code == 404  # no parent
    r = c.post("/api/os/fs/write-binary", json={"path": p, "base64": "data:image/png;base64," + b64, "create_parents": True})
    assert r.status_code == 200 and open(p, "rb").read() == b"\x00\x01binary"
    assert c.post("/api/os/fs/write-binary", json={"path": p, "base64": b64}).status_code == 409  # no silent overwrite
    assert c.post("/api/os/fs/write-binary", json={"path": p, "base64": b64, "overwrite": True}).status_code == 200
    assert c.post("/api/os/fs/write-binary", json={"path": p, "base64": "!!notb64"}).status_code == 400
    for bad in ("/etc/evil", str(osd.home / ".ssh" / "authorized_keys")):
        assert c.post("/api/os/fs/write-binary", json={"path": bad, "base64": b64, "create_parents": True}).status_code == 403
    os.symlink("/etc/hostname", osd.home / "lnk")
    assert c.post("/api/os/fs/write-binary", json={"path": str(osd.home / "lnk"), "base64": b64, "overwrite": True}).status_code == 403

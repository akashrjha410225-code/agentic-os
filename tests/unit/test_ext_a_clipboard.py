from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from brain.osd import ext_a_clipboard as cb


@pytest.mark.parametrize("v", [
    "ghp_abcdefghijklmnopqrstuvwxyz0123456789AB", "AKIAIOSFODNN7EXAMPLE", "password: hunter2hunter",
    "sk-abcdefghijklmnopqrstuvwx", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk",
    "-----BEGIN RSA PRIVATE KEY-----\nMII", "Xk9$mQ2!vLp7#zR4wT8@", "Authorization: Bearer abcdefghijklmnopqrstuvwxyz123",
])
def test_secret_detected(v):
    assert cb.looks_secret(v)


@pytest.mark.parametrize("v", [
    "hello world", "https://example.com/a/very/long/path?with=query&and=more", "meeting at 3pm tomorrow",
    "user@example.com", "short", "/home/user/documents/some-file-name.txt", "The quick brown fox jumps over the lazy dog",
])
def test_not_secret(v):
    assert not cb.looks_secret(v)


def test_add_list_pin_dedupe_and_masking(osd):
    c = osd.client
    a = c.post("/api/os/clipboard", json={"content": "hello"}).json()
    assert a["kind"] == "text" and not a["secret"]
    again = c.post("/api/os/clipboard", json={"content": "hello"}).json()
    assert again["id"] == a["id"]
    link = c.post("/api/os/clipboard", json={"content": "https://bloo.io/x"}).json()
    assert link["kind"] == "link"
    sec = c.post("/api/os/clipboard", json={"content": "ghp_abcdefghijklmnopqrstuvwxyz0123456789AB"}).json()
    assert sec["secret"] and sec["content"] is None and "ghp_" not in sec["preview"]
    items = c.get("/api/os/clipboard").json()["items"]
    assert len(items) == 3
    assert all("ghp_" not in str(i) for i in items)
    assert c.get("/api/os/clipboard", params={"q": "ghp_"}).json()["items"] == []  # secrets never searchable
    assert c.get(f"/api/os/clipboard/{sec['id']}").json()["content"].startswith("ghp_")  # explicit reveal
    assert c.post(f"/api/os/clipboard/{a['id']}/pin", json={"pinned": True}).json()["pinned"]
    assert c.get("/api/os/clipboard").json()["items"][0]["id"] == a["id"]  # pinned first
    assert [i["id"] for i in c.get("/api/os/clipboard", params={"q": "bloo"}).json()["items"]] == [link["id"]]


def test_limits_and_validation(osd):
    c = osd.client
    assert c.post("/api/os/clipboard", json={"content": "x" * (cb.MAX_TEXT + 1)}).status_code == 413
    assert c.post("/api/os/clipboard", json={"content": "   "}).status_code == 400
    assert c.post("/api/os/clipboard", json={"content": "abc", "kind": "image"}).status_code == 400
    assert c.post("/api/os/clipboard", json={"content": "data:image/png;base64,AAAA"}).json()["kind"] == "image"
    assert c.get("/api/os/clipboard/nope").status_code == 404


def test_expiry_keeps_pinned(osd):
    c = osd.client
    old = c.post("/api/os/clipboard", json={"content": "old one"}).json()
    keep = c.post("/api/os/clipboard", json={"content": "keep me"}).json()
    c.post(f"/api/os/clipboard/{keep['id']}/pin", json={"pinned": True})
    past = (datetime.now(UTC) - timedelta(days=30)).isoformat()
    for cid in (old["id"], keep["id"]):
        osd.kernel.store._conn.execute("UPDATE os_clipboard SET used_at=? WHERE id=?", (past, cid))
    osd.kernel.store._conn.commit()
    assert c.put("/api/os/clipboard/settings", json={"expire_days": 7, "capture": True}).status_code == 200
    ids = [i["id"] for i in c.get("/api/os/clipboard").json()["items"]]
    assert ids == [keep["id"]]


def test_expire_zero_means_never_and_clear(osd):
    c = osd.client
    c.put("/api/os/clipboard/settings", json={"expire_days": 0})
    a = c.post("/api/os/clipboard", json={"content": "one"}).json()
    osd.kernel.store._conn.execute("UPDATE os_clipboard SET used_at='2000-01-01T00:00:00+00:00'")
    osd.kernel.store._conn.commit()
    assert len(c.get("/api/os/clipboard").json()["items"]) == 1
    c.post(f"/api/os/clipboard/{a['id']}/pin", json={"pinned": True})
    c.post("/api/os/clipboard", json={"content": "two"})
    assert c.delete("/api/os/clipboard").json()["removed"] == 1  # pinned kept
    assert c.delete("/api/os/clipboard", params={"keep_pinned": 0}).json()["removed"] == 1
    assert c.delete(f"/api/os/clipboard/{a['id']}").status_code == 404

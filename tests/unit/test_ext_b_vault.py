"""Vault: crypto round-trip, wrong password, auto-lock, rate limit, TOTP RFC 6238 vectors, import/export."""

from __future__ import annotations

import base64
import hashlib

import pytest

from brain.osd import ext_b_vault as v

PW = "correct horse battery"


@pytest.fixture(autouse=True)
def fast(monkeypatch):
    monkeypatch.setattr(v, "KDF_N", 2**10)
    clock = {"t": 1000.0}
    st = v.VaultState(clock=lambda: clock["t"])
    monkeypatch.setattr(v, "STATE", st)
    v._ensured.clear()
    yield clock


def _setup(osd):
    r = osd.client.post("/api/os/vault/setup", json={"password": PW})
    assert r.status_code == 200, r.text
    return {"X-Vault-Session": r.json()["token"]}


def test_seal_roundtrip_and_tamper():
    key = hashlib.sha256(b"k").digest()
    blob = v.seal(key, b"secret", b"aad")
    assert v.unseal(key, blob, b"aad") == b"secret" and b"secret" not in blob
    with pytest.raises(ValueError):
        v.unseal(key, blob, b"other-aad")
    with pytest.raises(ValueError):
        v.unseal(hashlib.sha256(b"x").digest(), blob, b"aad")
    bad = bytearray(blob)
    bad[-1] ^= 1
    with pytest.raises(ValueError):
        v.unseal(key, bytes(bad), b"aad")


def test_totp_rfc6238_vectors():
    sha1 = b"12345678901234567890"
    sha256 = b"12345678901234567890123456789012"
    sha512 = b"1234567890123456789012345678901234567890123456789012345678901234"
    for t, c1, c256, c512 in [(59, "94287082", "46119246", "90693936"), (1111111109, "07081804", "68084774", "25091201"), (20000000000, "65353130", "77737706", "47863826")]:
        assert v.totp(sha1, t, 8) == c1
        assert v.totp(sha256, t, 8, algo="sha256") == c256
        assert v.totp(sha512, t, 8, algo="sha512") == c512
    key, algo, digits, period = v.parse_totp_secret(base64.b32encode(sha1).decode())
    assert (key, algo, digits, period) == (sha1, "sha1", 6, 30)
    k2, _, d2, p2 = v.parse_totp_secret("otpauth://totp/x?secret=GEZDGNBVGY3TQOJQ&digits=8&period=60")
    assert d2 == 8 and p2 == 60 and k2 == b"1234567890"
    with pytest.raises(ValueError):
        v.parse_totp_secret("!!notbase32!!")


def test_setup_unlock_crud_and_ciphertext_only(osd):
    c = osd.client
    assert c.get("/api/os/vault/status").json() == {**c.get("/api/os/vault/status").json(), "initialized": False, "unlocked": False}
    assert c.post("/api/os/vault/setup", json={"password": "short"}).status_code == 422
    h = _setup(osd)
    assert c.post("/api/os/vault/setup", json={"password": PW}).status_code == 409
    it = c.post("/api/os/vault/items", headers=h, json={"type": "login", "name": "GitHub", "site": "github.com", "username": "me", "password": "Sup3r$ecret-pw!", "totp": "JBSWY3DPEHPK3PXP", "tags": ["dev"], "favorite": True}).json()
    c.post("/api/os/vault/items", headers=h, json={"type": "note", "name": "Wifi", "notes": "hunter2"})
    items = c.get("/api/os/vault/items", headers=h).json()["items"]
    assert [i["name"] for i in items] == ["GitHub", "Wifi"] and items[0]["has_totp"] and "password" not in items[0]
    full = c.get(f"/api/os/vault/items/{it['id']}", headers=h).json()
    assert full["password"] == "Sup3r$ecret-pw!" and full["strength"]["score"] >= 3
    code = c.get(f"/api/os/vault/items/{it['id']}/totp", headers=h).json()
    assert len(code["code"]) == 6 and 1 <= code["remaining"] <= 30
    assert c.put(f"/api/os/vault/items/{it['id']}", headers=h, json={"name": "GH2", "password": "x"}).json()["name"] == "GH2"
    assert c.post("/api/os/vault/items", headers=h, json={"name": "bad", "totp": "!!"}).status_code == 422
    # database holds only ciphertext
    raw = " ".join(r["blob"] + r["updated_at"] for r in osd.kernel.store._conn.execute("SELECT * FROM os_vault_items").fetchall())
    meta = " ".join(r["value"] for r in osd.kernel.store._conn.execute("SELECT * FROM os_vault_meta").fetchall())
    for secret in ("Sup3r", "hunter2", "GitHub", "github.com", PW, "JBSWY3DP"):
        assert secret not in raw and secret not in meta
    assert c.delete(f"/api/os/vault/items/{it['id']}", headers=h).status_code == 200
    assert c.get(f"/api/os/vault/items/{it['id']}", headers=h).status_code == 404


def test_lock_wrong_password_and_missing_session(osd):
    c = osd.client
    h = _setup(osd)
    assert c.get("/api/os/vault/items").status_code == 423 or c.get("/api/os/vault/items").status_code == 422
    assert c.get("/api/os/vault/items", headers={"X-Vault-Session": "nope"}).status_code == 423
    c.post("/api/os/vault/lock")
    assert c.get("/api/os/vault/items", headers=h).status_code == 423
    assert c.post("/api/os/vault/unlock", json={"password": "wrong password"}).status_code == 401
    r = c.post("/api/os/vault/unlock", json={"password": PW})
    assert r.status_code == 200 and r.json()["token"] != h["X-Vault-Session"]
    assert c.get("/api/os/vault/items", headers={"X-Vault-Session": r.json()["token"]}).status_code == 200


def test_auto_lock_after_idle(osd, fast):
    c = osd.client
    h = _setup(osd)
    assert c.put("/api/os/vault/settings", headers=h, json={"timeout_min": 2}).status_code == 200
    fast["t"] += 100
    assert c.get("/api/os/vault/items", headers=h).status_code == 200  # activity resets the timer
    fast["t"] += 100
    assert c.get("/api/os/vault/items", headers=h).status_code == 200
    fast["t"] += 125
    assert c.get("/api/os/vault/items", headers=h).status_code == 423
    assert c.get("/api/os/vault/status").json()["unlocked"] is False
    assert v.vault_key_if_unlocked() is None


def test_unlock_rate_limit(osd, fast):
    c = osd.client
    _setup(osd)
    c.post("/api/os/vault/lock")
    for _ in range(5):
        assert c.post("/api/os/vault/unlock", json={"password": "bad-bad-bad"}).status_code == 401
    r = c.post("/api/os/vault/unlock", json={"password": PW})  # even the right one is refused while locked out
    assert r.status_code == 429
    fast["t"] += 20
    assert c.post("/api/os/vault/unlock", json={"password": PW}).status_code == 200


def test_change_master_password_reencrypts(osd):
    c = osd.client
    h = _setup(osd)
    c.post("/api/os/vault/items", headers=h, json={"name": "A", "password": "pw-A-123456"})
    assert c.post("/api/os/vault/change-password", headers=h, json={"old_password": "nope-nope", "new_password": "new password 99"}).status_code == 401
    assert c.post("/api/os/vault/change-password", headers=h, json={"old_password": PW, "new_password": "new password 99"}).json()["reencrypted"] == 1
    c.post("/api/os/vault/lock")
    assert c.post("/api/os/vault/unlock", json={"password": PW}).status_code == 401
    t = c.post("/api/os/vault/unlock", json={"password": "new password 99"}).json()["token"]
    items = c.get("/api/os/vault/items", headers={"X-Vault-Session": t}).json()["items"]
    assert [i["name"] for i in items] == ["A"]


def test_export_import_and_weak_reused(osd):
    c = osd.client
    h = _setup(osd)
    for n in ("A", "B"):
        c.post("/api/os/vault/items", headers=h, json={"name": n, "password": "samepassword"})
    c.post("/api/os/vault/items", headers=h, json={"name": "C", "password": "xK9#mQ2$vL7!pR4&"})
    listing = c.get("/api/os/vault/items", headers=h).json()
    assert listing["reused"] == 2 and listing["weak"] == 2
    exp = c.get("/api/os/vault/export", headers=h).json()
    assert "samepassword" not in str(exp)
    assert c.post("/api/os/vault/import", headers=h, json={"data": exp, "password": "wrong"}).status_code == 401
    assert c.post("/api/os/vault/import", headers=h, json={"data": {"format": "x"}, "password": PW}).status_code == 422
    r = c.post("/api/os/vault/import", headers=h, json={"data": exp, "password": PW}).json()
    assert r["imported"] == 3
    assert len(c.get("/api/os/vault/items", headers=h).json()["items"]) == 6


def test_generator_and_strength(osd):
    c = osd.client
    g = c.post("/api/os/vault/generate", json={"length": 24, "symbols": False}).json()
    assert len(g["password"]) == 24 and g["password"].isalnum() and g["strength"]["score"] >= 3
    p = c.post("/api/os/vault/generate", json={"passphrase": True, "words": 6}).json()
    assert p["password"].count("-") == 5 and p["strength"]["score"] >= 3
    assert v.strength("password")["score"] == 0 and v.strength("aaaaaaaaaaaa")["score"] <= 1
    assert v.strength("")["label"] == "empty"
    assert c.post("/api/os/vault/generate", json={"length": 2}).status_code == 422


def test_erase_requires_confirmation(osd):
    c = osd.client
    _setup(osd)
    assert c.post("/api/os/vault/erase", json={"confirm": "yes"}).status_code == 422
    assert c.post("/api/os/vault/erase", json={"confirm": "ERASE VAULT"}).status_code == 200
    assert c.get("/api/os/vault/status").json()["initialized"] is False

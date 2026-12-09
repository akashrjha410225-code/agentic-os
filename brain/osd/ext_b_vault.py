"""Password Vault: local encrypted vault.

Crypto: master password -> 32-byte key via scrypt (cryptography's Scrypt, N=2^15 r=8 p=1 by default; the KDF
parameters and a random 16-byte salt are stored next to the data). Every item is sealed with AES-256-GCM
(random 96-bit nonce, item id as associated data) - SQLite only ever holds ciphertext + salt + KDF params,
so item names, sites and tags are encrypted too. A "verifier" blob (AES-GCM of a constant) tells a right
master password from a wrong one without storing the password or the key.

Unlock returns an opaque session token; the derived key lives ONLY in process memory and is dropped on lock,
after the idle timeout (default 5 min, checked on every request and by a background loop) and on restart.
Unlock attempts are rate limited (exponential back-off after 5 failures). Secrets are never logged.

If `cryptography` is ever missing the module falls back to a stdlib-only encrypt-then-MAC construction:
hashlib.scrypt for the key, a SHA-256-HMAC counter-mode keystream for confidentiality and HMAC-SHA256 over
(version|nonce|aad|ciphertext) as the tag. It is the same blob layout (`nonce || ct || tag`), flagged by the
vault's `cipher` meta key.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import re
import secrets
import string
import struct
import time
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel, Field

from brain.osd.common import audit, db_all, db_exec, db_one, kernel_of, new_id

try:  # pragma: no cover - exercised implicitly
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

    HAVE_AEAD = True
except Exception:  # pragma: no cover
    HAVE_AEAD = False

logger = logging.getLogger("openagent.osd.vault")
router = APIRouter()

KDF_N, KDF_R, KDF_P = 2**15, 8, 1
DEFAULT_TIMEOUT_MIN = 5
MAX_ITEMS = 5000
MAX_FIELD = 10000
EXPORT_FORMAT = "agenticos-vault-v1"
_VERIFY_PLAIN = b"agenticos-vault-ok"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS os_vault_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS os_vault_items (id TEXT PRIMARY KEY, blob TEXT NOT NULL, updated_at TEXT NOT NULL);
"""

# --------------------------------------------------------------------------- crypto primitives


def _b64(b: bytes) -> str:
    return base64.b64encode(b).decode()


def _unb64(s: str) -> bytes:
    return base64.b64decode(s.encode(), validate=True)


def derive_key(password: str, salt: bytes, n: int, r: int, p: int) -> bytes:
    pw = password.encode()
    if HAVE_AEAD:
        return Scrypt(salt=salt, length=32, n=n, r=r, p=p).derive(pw)
    return hashlib.scrypt(pw, salt=salt, n=n, r=r, p=p, dklen=32, maxmem=256 * 1024 * 1024)  # pragma: no cover


def _stream(key: bytes, nonce: bytes, n: int) -> bytes:  # pragma: no cover - fallback path
    out = bytearray()
    ctr = 0
    while len(out) < n:
        out += hmac.new(key, b"enc" + nonce + struct.pack(">Q", ctr), hashlib.sha256).digest()
        ctr += 1
    return bytes(out[:n])


def seal(key: bytes, plain: bytes, aad: bytes = b"") -> bytes:
    nonce = secrets.token_bytes(12)
    if HAVE_AEAD:
        return nonce + AESGCM(key).encrypt(nonce, plain, aad)
    ct = bytes(a ^ b for a, b in zip(plain, _stream(key, nonce, len(plain)), strict=True))  # pragma: no cover
    tag = hmac.new(key, b"mac" + nonce + aad + ct, hashlib.sha256).digest()  # pragma: no cover
    return nonce + ct + tag  # pragma: no cover


def unseal(key: bytes, blob: bytes, aad: bytes = b"") -> bytes:
    """Raises ValueError on a wrong key / tampered data."""
    if len(blob) < 12 + 16:
        raise ValueError("blob too short")
    nonce, rest = blob[:12], blob[12:]
    if HAVE_AEAD:
        try:
            return AESGCM(key).decrypt(nonce, rest, aad)
        except Exception:
            raise ValueError("decryption failed") from None
    ct, tag = rest[:-32], rest[-32:]  # pragma: no cover
    if not hmac.compare_digest(tag, hmac.new(key, b"mac" + nonce + aad + ct, hashlib.sha256).digest()):  # pragma: no cover
        raise ValueError("decryption failed")
    return bytes(a ^ b for a, b in zip(ct, _stream(key, nonce, len(ct)), strict=True))  # pragma: no cover


# --------------------------------------------------------------------------- TOTP (RFC 6238 / 4226)


def parse_totp_secret(raw: str) -> tuple[bytes, str, int, int]:
    """Accept a base32 secret or an otpauth:// URI. Returns (key, algorithm, digits, period)."""
    raw = (raw or "").strip()
    algo, digits, period = "sha1", 6, 30
    if raw.lower().startswith("otpauth://"):
        q = parse_qs(urlparse(raw).query)
        raw = unquote((q.get("secret") or [""])[0])
        algo = (q.get("algorithm") or ["SHA1"])[0].lower()
        digits = int((q.get("digits") or ["6"])[0])
        period = int((q.get("period") or ["30"])[0])
    s = re.sub(r"[\s-]", "", raw).upper()
    if not s or algo not in ("sha1", "sha256", "sha512") or digits not in (6, 7, 8) or not 5 <= period <= 120:
        raise ValueError("invalid TOTP secret")
    try:
        key = base64.b32decode(s + "=" * (-len(s) % 8))
    except Exception:
        raise ValueError("TOTP secret must be base32") from None
    return key, algo, digits, period


def totp(key: bytes, t: float, digits: int = 6, period: int = 30, algo: str = "sha1") -> str:
    counter = struct.pack(">Q", int(t // period))
    h = hmac.new(key, counter, getattr(hashlib, algo)).digest()
    off = h[-1] & 0x0F
    code = (struct.unpack(">I", h[off : off + 4])[0] & 0x7FFFFFFF) % (10**digits)
    return str(code).zfill(digits)


# --------------------------------------------------------------------------- strength + generator

_COMMON = {
    "password", "123456", "12345678", "123456789", "qwerty", "abc123", "letmein", "111111", "iloveyou", "admin", "welcome",
    "monkey", "dragon", "football", "login", "passw0rd", "master", "hello", "freedom", "whatever", "qwertyuiop", "1q2w3e4r",
    "trustno1", "sunshine", "princess", "password1", "123123", "000000", "changeme", "secret",
}
_WORDS = (
    "able acid also area army atom aunt back bake ball band bank barn base bath beam bean bear beat bell belt bend bike bird "
    "blue boat body bold bolt bone book boot born boss bowl brad bulb burn cafe cage cake calm camp card care cart cash cave "
    "cell chef chip city clay clip club coal coat code coin cold comb cook cool copy cord core corn cost crew crop crow cube "
    "curl dark dash data dawn deal deer desk dial dice diet dish dock door dove down draw drum duck dust duty each earn east "
    "easy edge echo epic fair farm fast fern file fill film find fire fish five flag flat flow foam fold folk food ford fork "
    "form fort four frog fuel full gain game gate gear gift glad glow goat gold golf good gray grid grow gulf hair half hall "
    "hand hard harp hawk heat help herb hill hold home hope horn host hour hunt idea inch iron isle jade jazz join jump just "
    "keen keep kind king kite knit lake lamp land lane lark last lawn leaf lean lens life lime line lion list loan lock loft "
    "long loop lump lunar mail main make mall mango maple mask mate meal mesh mild milk mind mint mist moon moss moth nail "
    "name navy near neat nest nine node note oak oasis oboe open oral otter oval pace pack page palm park pass path peak pear "
    "pine pink plan play plum pond pool port quiz race rail rain ramp reed rice ride ring rock roof room rope rose ruby rule "
    "sage sail salt sand seal seed ship silk silo snow soap song soul star stem swan tape team tide tile tree true tune twig "
    "vale vast verb vest view vine wake walk wall warm wave west wind wing wolf wood wool yard yarn zero zinc zone"
).split()


def strength(pw: str) -> dict[str, Any]:
    """Local, offline estimate: score 0-4 plus entropy bits and hints."""
    if not pw:
        return {"score": 0, "label": "empty", "bits": 0.0, "hints": ["Enter a password"]}
    low = pw.lower()
    hints: list[str] = []
    pool = 0
    for cls, size in ((string.ascii_lowercase, 26), (string.ascii_uppercase, 26), (string.digits, 10)):
        if any(c in cls for c in pw):
            pool += size
    if any(c not in string.ascii_letters + string.digits for c in pw):
        pool += 33
    import math

    bits = len(pw) * math.log2(max(pool, 2))
    uniq = len(set(pw))
    if uniq <= max(2, len(pw) // 4):
        bits *= 0.4
        hints.append("Too many repeated characters")
    if low in _COMMON or low.rstrip("0123456789!") in _COMMON:
        bits = min(bits, 10)
        hints.append("This is a very common password")
    if re.search(r"(abc|bcd|cde|123|234|345|456|567|678|789|qwe|asd|zxc)", low):
        bits *= 0.8
        hints.append("Avoid keyboard or alphabet sequences")
    if len(pw) < 12:
        hints.append("Use at least 12 characters")
    if pw.isalpha() or pw.isdigit():
        hints.append("Mix letters, digits and symbols")
        if len(pw) <= 16:
            bits = min(bits, 38)  # single-class strings of this length fall to dictionary/brute force
    if " " in pw.strip() and len(pw.split()) >= 4:
        bits = max(bits, 8.5 * len(pw.split()) * 0.9)  # passphrase estimate
    score = 0 if bits < 28 else 1 if bits < 40 else 2 if bits < 60 else 3 if bits < 80 else 4
    return {"score": score, "label": ["very weak", "weak", "fair", "strong", "very strong"][score], "bits": round(bits, 1), "hints": hints[:3]}


def generate(length: int = 20, upper: bool = True, lower: bool = True, digits: bool = True, symbols: bool = True,
             passphrase: bool = False, words: int = 5, separator: str = "-") -> str:
    if passphrase:
        ws = [secrets.choice(_WORDS) for _ in range(max(3, min(words, 12)))]
        out = separator.join(w.capitalize() if secrets.randbelow(2) else w for w in ws)
        return out + (str(secrets.randbelow(100)) if digits else "")
    pools = [p for ok, p in ((lower, string.ascii_lowercase), (upper, string.ascii_uppercase), (digits, string.digits), (symbols, "!@#$%^&*()-_=+[]{};:,.?")) if ok]
    if not pools:
        pools = [string.ascii_lowercase]
    length = max(max(8, len(pools)), min(length, 128))
    chars = [secrets.choice(p) for p in pools]  # at least one of every chosen class
    allc = "".join(pools)
    chars += [secrets.choice(allc) for _ in range(length - len(chars))]
    secrets.SystemRandom().shuffle(chars)
    return "".join(chars)


# --------------------------------------------------------------------------- state


class VaultState:
    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self.clock = clock
        self.key: bytes | None = None
        self.token: str | None = None
        self.last = 0.0
        self.timeout_s = DEFAULT_TIMEOUT_MIN * 60
        self.fails = 0
        self.locked_until = 0.0

    def lock(self) -> None:
        self.key = None
        self.token = None

    def expire_if_idle(self) -> bool:
        if self.key is not None and self.clock() - self.last > self.timeout_s:
            self.lock()
            return True
        return False

    def unlocked(self) -> bool:
        self.expire_if_idle()
        return self.key is not None

    def remaining(self) -> int:
        return max(0, int(self.timeout_s - (self.clock() - self.last))) if self.unlocked() else 0

    def open(self, key: bytes) -> str:
        self.key, self.token = key, secrets.token_urlsafe(32)
        self.touch()
        return self.token

    def touch(self) -> None:
        self.last = self.clock()


STATE = VaultState()
_ensured: set[int] = set()
_loop_task: asyncio.Task[None] | None = None


def _ensure(kernel: Any) -> None:
    if id(kernel.store) not in _ensured:
        kernel.store._conn.executescript(_SCHEMA)
        kernel.store._conn.commit()
        _ensured.add(id(kernel.store))


async def _meta(kernel: Any, key: str) -> str | None:
    r = await db_one(kernel, "SELECT value FROM os_vault_meta WHERE key=?", (key,))
    return r["value"] if r else None


async def _set_meta(kernel: Any, key: str, value: str) -> None:
    await db_exec(kernel, "INSERT INTO os_vault_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))


async def _kdf_params(kernel: Any) -> dict[str, Any] | None:
    raw = await _meta(kernel, "kdf")
    return json.loads(raw) if raw else None


def require(session: str | None) -> bytes:
    if not STATE.unlocked():
        raise HTTPException(423, "Vault is locked")
    if not session or not STATE.token or not hmac.compare_digest(session, STATE.token):
        raise HTTPException(423, "Vault session invalid or expired")
    STATE.touch()
    assert STATE.key is not None
    return STATE.key


def vault_key_if_unlocked() -> bytes | None:
    """For other modules (mail): the live key, or None when locked."""
    return STATE.key if STATE.unlocked() else None


async def start(kernel: Any) -> None:
    global _loop_task

    async def loop() -> None:
        while True:
            await asyncio.sleep(15)
            STATE.expire_if_idle()

    _ensure(kernel)
    _loop_task = asyncio.get_running_loop().create_task(loop())


async def stop(kernel: Any) -> None:
    STATE.lock()
    if _loop_task:
        _loop_task.cancel()


# --------------------------------------------------------------------------- models


class PwBody(BaseModel):
    password: str = Field(min_length=1, max_length=1024)


class ChangePw(BaseModel):
    old_password: str = Field(min_length=1, max_length=1024)
    new_password: str = Field(min_length=8, max_length=1024)


class CardIn(BaseModel):
    holder: str = Field(default="", max_length=200)
    number: str = Field(default="", max_length=40)
    expiry: str = Field(default="", max_length=10)
    cvv: str = Field(default="", max_length=8)


class ItemIn(BaseModel):
    type: str = Field(default="login", pattern="^(login|note|card)$")
    name: str = Field(min_length=1, max_length=200)
    site: str = Field(default="", max_length=500)
    username: str = Field(default="", max_length=500)
    password: str = Field(default="", max_length=MAX_FIELD)
    notes: str = Field(default="", max_length=MAX_FIELD * 4)
    totp: str = Field(default="", max_length=500)
    tags: list[str] = Field(default_factory=list, max_length=20)
    favorite: bool = False
    card: CardIn | None = None


class GenBody(BaseModel):
    length: int = Field(default=20, ge=4, le=128)
    upper: bool = True
    lower: bool = True
    digits: bool = True
    symbols: bool = True
    passphrase: bool = False
    words: int = Field(default=5, ge=3, le=12)
    separator: str = Field(default="-", max_length=3)


class SettingsBody(BaseModel):
    timeout_min: int = Field(ge=1, le=240)


class ImportBody(BaseModel):
    data: dict[str, Any]
    password: str = Field(min_length=1, max_length=1024)


class EraseBody(BaseModel):
    confirm: str


# --------------------------------------------------------------------------- items


def _enc_item(key: bytes, iid: str, item: dict[str, Any]) -> str:
    return _b64(seal(key, json.dumps(item, separators=(",", ":")).encode(), iid.encode()))


def _dec_item(key: bytes, iid: str, blob: str) -> dict[str, Any]:
    return json.loads(unseal(key, _unb64(blob), iid.encode()))


async def _load_all(kernel: Any, key: bytes) -> list[dict[str, Any]]:
    out = []
    for r in await db_all(kernel, "SELECT id, blob, updated_at FROM os_vault_items"):
        try:
            it = _dec_item(key, r["id"], r["blob"])
        except Exception:
            logger.warning("vault item %s failed to decrypt", r["id"])
            continue
        it["id"], it["updated_at"] = r["id"], r["updated_at"]
        out.append(it)
    return out


def _summaries(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    counts: dict[str, int] = {}
    for it in items:
        if it.get("type") == "login" and it.get("password"):
            counts[it["password"]] = counts.get(it["password"], 0) + 1
    res = []
    for it in items:
        pw = it.get("password", "")
        st = strength(pw) if it.get("type") == "login" and pw else None
        res.append({
            "id": it["id"], "type": it["type"], "name": it["name"], "site": it.get("site", ""), "username": it.get("username", ""),
            "tags": it.get("tags", []), "favorite": bool(it.get("favorite")), "has_totp": bool(it.get("totp")),
            "weak": bool(st and st["score"] <= 1), "reused": bool(pw and counts.get(pw, 0) > 1),
            "strength": st["score"] if st else None, "updated_at": it["updated_at"],
        })  # fmt: skip
    return res


def _clean_item(body: ItemIn) -> dict[str, Any]:
    d = body.model_dump()
    d["tags"] = sorted({t.strip()[:40] for t in d["tags"] if t.strip()})
    if d["totp"].strip():
        try:
            parse_totp_secret(d["totp"])
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
    return d


# --------------------------------------------------------------------------- routes


@router.get("/vault/status")
async def status(request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    kdf = await _kdf_params(kernel)
    n = await db_one(kernel, "SELECT COUNT(*) AS n FROM os_vault_items")
    return {
        "initialized": kdf is not None, "unlocked": STATE.unlocked(), "timeout_min": round(STATE.timeout_s / 60),
        "remaining_s": STATE.remaining(), "items": n["n"] if n and STATE.unlocked() else None,
        "cipher": "aes-256-gcm" if HAVE_AEAD else "hmac-sha256-etm", "kdf": "scrypt" if kdf else None,
        "retry_after": max(0, int(STATE.locked_until - STATE.clock())),
    }  # fmt: skip


@router.post("/vault/setup")
async def setup(body: PwBody, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    if await _kdf_params(kernel):
        raise HTTPException(409, "Vault already exists")
    if len(body.password) < 8:
        raise HTTPException(422, "Master password must be at least 8 characters")
    salt = secrets.token_bytes(16)
    params = {"salt": _b64(salt), "n": KDF_N, "r": KDF_R, "p": KDF_P}
    key = await asyncio.to_thread(derive_key, body.password, salt, KDF_N, KDF_R, KDF_P)
    await _set_meta(kernel, "kdf", json.dumps(params))
    await _set_meta(kernel, "verifier", _b64(seal(key, _VERIFY_PLAIN, b"verifier")))
    await _set_meta(kernel, "timeout_min", str(DEFAULT_TIMEOUT_MIN))
    await audit(kernel, "os.vault_setup", "executed", "vault created", tier=1)
    return {"ok": True, "token": STATE.open(key)}


@router.post("/vault/unlock")
async def unlock(body: PwBody, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    params = await _kdf_params(kernel)
    if not params:
        raise HTTPException(404, "Vault is not set up yet")
    wait = STATE.locked_until - STATE.clock()
    if wait > 0:
        raise HTTPException(429, f"Too many attempts. Try again in {int(wait) + 1}s")
    key = await asyncio.to_thread(derive_key, body.password, _unb64(params["salt"]), params["n"], params["r"], params["p"])
    try:
        ok = unseal(key, _unb64(await _meta(kernel, "verifier") or ""), b"verifier") == _VERIFY_PLAIN
    except ValueError:
        ok = False
    if not ok:
        STATE.fails += 1
        if STATE.fails >= 5:
            STATE.locked_until = STATE.clock() + min(900, 15 * 2 ** (STATE.fails - 5))
        await audit(kernel, "os.vault_unlock", "denied", "wrong master password", tier=1)
        raise HTTPException(401, "Wrong master password")
    STATE.fails, STATE.locked_until = 0, 0.0
    tm = await _meta(kernel, "timeout_min")
    STATE.timeout_s = int(tm or DEFAULT_TIMEOUT_MIN) * 60
    return {"ok": True, "token": STATE.open(key)}


@router.post("/vault/lock")
async def lock() -> dict[str, Any]:
    STATE.lock()
    return {"ok": True}


@router.put("/vault/settings")
async def settings(body: SettingsBody, request: Request, x_vault_session: str | None = Header(default=None)) -> dict[str, Any]:
    require(x_vault_session)
    STATE.timeout_s = body.timeout_min * 60
    await _set_meta(kernel_of(request), "timeout_min", str(body.timeout_min))
    return {"ok": True, "timeout_min": body.timeout_min}


@router.get("/vault/items")
async def list_items(request: Request, x_vault_session: str | None = Header(default=None)) -> dict[str, Any]:
    key = require(x_vault_session)
    items = _summaries(await _load_all(kernel_of(request), key))
    items.sort(key=lambda i: (not i["favorite"], i["name"].lower()))
    return {"items": items, "weak": sum(i["weak"] for i in items), "reused": sum(i["reused"] for i in items)}


@router.post("/vault/items")
async def create_item(body: ItemIn, request: Request, x_vault_session: str | None = Header(default=None)) -> dict[str, Any]:
    key = require(x_vault_session)
    kernel = kernel_of(request)
    n = await db_one(kernel, "SELECT COUNT(*) AS n FROM os_vault_items")
    if n and n["n"] >= MAX_ITEMS:
        raise HTTPException(409, "Vault is full")
    iid = new_id()
    item = _clean_item(body)
    now = datetime.now(UTC).isoformat()
    await db_exec(kernel, "INSERT INTO os_vault_items(id, blob, updated_at) VALUES (?,?,?)", (iid, _enc_item(key, iid, item), now))
    await audit(kernel, "os.vault_item", "executed", "created", {"type": item["type"]}, tier=1)
    return {**item, "id": iid, "updated_at": now}


@router.get("/vault/items/{iid}")
async def get_item(iid: str, request: Request, x_vault_session: str | None = Header(default=None)) -> dict[str, Any]:
    key = require(x_vault_session)
    r = await db_one(kernel_of(request), "SELECT id, blob, updated_at FROM os_vault_items WHERE id=?", (iid,))
    if not r:
        raise HTTPException(404, "Item not found")
    it = _dec_item(key, iid, r["blob"])
    return {**it, "id": iid, "updated_at": r["updated_at"], "strength": strength(it.get("password", "")) if it.get("password") else None}


@router.put("/vault/items/{iid}")
async def update_item(iid: str, body: ItemIn, request: Request, x_vault_session: str | None = Header(default=None)) -> dict[str, Any]:
    key = require(x_vault_session)
    kernel = kernel_of(request)
    item, now = _clean_item(body), datetime.now(UTC).isoformat()
    if not await db_exec(kernel, "UPDATE os_vault_items SET blob=?, updated_at=? WHERE id=?", (_enc_item(key, iid, item), now, iid)):
        raise HTTPException(404, "Item not found")
    await audit(kernel, "os.vault_item", "executed", "updated", {"type": item["type"]}, tier=1)
    return {**item, "id": iid, "updated_at": now}


@router.delete("/vault/items/{iid}")
async def delete_item(iid: str, request: Request, x_vault_session: str | None = Header(default=None)) -> dict[str, Any]:
    require(x_vault_session)
    kernel = kernel_of(request)
    if not await db_exec(kernel, "DELETE FROM os_vault_items WHERE id=?", (iid,)):
        raise HTTPException(404, "Item not found")
    await audit(kernel, "os.vault_item", "executed", "deleted", tier=1)
    return {"ok": True}


@router.get("/vault/items/{iid}/totp")
async def item_totp(iid: str, request: Request, x_vault_session: str | None = Header(default=None)) -> dict[str, Any]:
    key = require(x_vault_session)
    r = await db_one(kernel_of(request), "SELECT blob FROM os_vault_items WHERE id=?", (iid,))
    if not r:
        raise HTTPException(404, "Item not found")
    secret = _dec_item(key, iid, r["blob"]).get("totp", "")
    if not secret:
        raise HTTPException(404, "This item has no TOTP secret")
    k, algo, digits, period = parse_totp_secret(secret)
    now = time.time()
    return {"code": totp(k, now, digits, period, algo), "remaining": int(period - now % period), "period": period, "digits": digits}


@router.post("/vault/generate")
async def gen(body: GenBody) -> dict[str, Any]:
    pw = generate(body.length, body.upper, body.lower, body.digits, body.symbols, body.passphrase, body.words, body.separator)
    return {"password": pw, "strength": strength(pw)}


@router.post("/vault/strength")
async def check_strength(body: PwBody) -> dict[str, Any]:
    return strength(body.password)


@router.get("/vault/export")
async def export(request: Request, x_vault_session: str | None = Header(default=None)) -> dict[str, Any]:
    """Encrypted export: ciphertext + salt/KDF params + verifier only. Import needs the master password."""
    require(x_vault_session)
    kernel = kernel_of(request)
    rows = await db_all(kernel, "SELECT id, blob, updated_at FROM os_vault_items")
    await audit(kernel, "os.vault_export", "executed", f"{len(rows)} items", tier=1)
    return {
        "format": EXPORT_FORMAT, "kdf": await _kdf_params(kernel), "verifier": await _meta(kernel, "verifier"),
        "items": [{"id": r["id"], "blob": r["blob"], "updated_at": r["updated_at"]} for r in rows],
        "exported_at": datetime.now(UTC).isoformat(),
    }  # fmt: skip


@router.post("/vault/import")
async def import_items(body: ImportBody, request: Request, x_vault_session: str | None = Header(default=None)) -> dict[str, Any]:
    key = require(x_vault_session)
    kernel = kernel_of(request)
    d = body.data
    if d.get("format") != EXPORT_FORMAT or not isinstance(d.get("kdf"), dict) or not isinstance(d.get("items"), list) or len(d["items"]) > MAX_ITEMS:
        raise HTTPException(422, "Not a valid vault export")
    try:
        k = d["kdf"]
        src = await asyncio.to_thread(derive_key, body.password, _unb64(k["salt"]), int(k["n"]), int(k["r"]), int(k["p"]))
        if unseal(src, _unb64(d["verifier"]), b"verifier") != _VERIFY_PLAIN:
            raise ValueError
    except (ValueError, KeyError, TypeError):
        raise HTTPException(401, "Wrong password for this export") from None
    n = 0
    for it in d["items"]:
        try:
            plain = _dec_item(src, it["id"], it["blob"])
            ItemIn(**{k2: v for k2, v in plain.items() if k2 in ItemIn.model_fields})
        except Exception:
            continue
        iid = new_id()  # new id: never overwrite existing entries
        await db_exec(kernel, "INSERT INTO os_vault_items(id, blob, updated_at) VALUES (?,?,?)", (iid, _enc_item(key, iid, plain), datetime.now(UTC).isoformat()))
        n += 1
    await audit(kernel, "os.vault_import", "executed", f"{n} items", tier=1)
    return {"ok": True, "imported": n, "skipped": len(d["items"]) - n}


@router.post("/vault/change-password")
async def change_password(body: ChangePw, request: Request, x_vault_session: str | None = Header(default=None)) -> dict[str, Any]:
    key = require(x_vault_session)
    kernel = kernel_of(request)
    params = await _kdf_params(kernel)
    assert params
    old = await asyncio.to_thread(derive_key, body.old_password, _unb64(params["salt"]), params["n"], params["r"], params["p"])
    if not hmac.compare_digest(old, key):
        raise HTTPException(401, "Current master password is wrong")
    salt = secrets.token_bytes(16)
    new = await asyncio.to_thread(derive_key, body.new_password, salt, KDF_N, KDF_R, KDF_P)
    items = await _load_all(kernel, key)
    async with kernel.store._lock:  # one transaction: all items + meta, or nothing
        c = kernel.store._conn
        try:
            for it in items:
                iid = it.pop("id")
                upd = it.pop("updated_at")
                c.execute("UPDATE os_vault_items SET blob=? WHERE id=?", (_enc_item(new, iid, it), iid))
                del upd
            for k, v in (("kdf", json.dumps({"salt": _b64(salt), "n": KDF_N, "r": KDF_R, "p": KDF_P})), ("verifier", _b64(seal(new, _VERIFY_PLAIN, b"verifier")))):
                c.execute("INSERT INTO os_vault_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, v))
            c.commit()
        except Exception:
            c.rollback()
            raise
    STATE.key = new
    await audit(kernel, "os.vault_change_password", "executed", f"re-encrypted {len(items)} items", tier=1)
    return {"ok": True, "reencrypted": len(items)}


@router.post("/vault/erase")
async def erase(body: EraseBody, request: Request) -> dict[str, Any]:
    """Forgot the master password: destroy the vault (items are unrecoverable by design)."""
    if body.confirm != "ERASE VAULT":
        raise HTTPException(422, 'Type "ERASE VAULT" to confirm')
    kernel = kernel_of(request)
    STATE.lock()
    await db_exec(kernel, "DELETE FROM os_vault_items")
    await db_exec(kernel, "DELETE FROM os_vault_meta")
    STATE.fails, STATE.locked_until = 0, 0.0
    await audit(kernel, "os.vault_erase", "executed", "vault erased", tier=1)
    return {"ok": True}

"""Contacts: address book (SQLite `os_contacts`), groups, birthdays, duplicate merge, strict vCard import/export."""

from __future__ import annotations

import json
import re
from datetime import UTC, date, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

from brain.osd.common import db_all, db_exec, db_one, jloads, kernel_of, like_escape, new_id

router = APIRouter()

MAX_VCF_BYTES = 2 * 1024 * 1024
MAX_VCF_CARDS = 2000
MAX_VCF_LINES_PER_CARD = 200
MAX_LINE = 4000
MAX_CONTACTS = 20000
_EMAIL = re.compile(r"^[^@\s]{1,128}@[^@\s]{1,255}$")
_BDAY = re.compile(r"^(\d{4}|-)-?(\d{2})-?(\d{2})$")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS os_contacts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    first_name TEXT NOT NULL DEFAULT '',
    last_name TEXT NOT NULL DEFAULT '',
    emails_json TEXT NOT NULL DEFAULT '[]',
    phones_json TEXT NOT NULL DEFAULT '[]',
    org TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    birthday TEXT,
    address TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    groups_json TEXT NOT NULL DEFAULT '[]',
    favorite INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
"""
_ensured: set[int] = set()


def _ensure(kernel: Any) -> None:
    if id(kernel.store) not in _ensured:
        kernel.store._conn.executescript(_SCHEMA)
        kernel.store._conn.commit()
        _ensured.add(id(kernel.store))


class ContactIn(BaseModel):
    name: str = Field(default="", max_length=200)
    first_name: str = Field(default="", max_length=100)
    last_name: str = Field(default="", max_length=100)
    emails: list[str] = Field(default_factory=list, max_length=10)
    phones: list[str] = Field(default_factory=list, max_length=10)
    org: str = Field(default="", max_length=200)
    title: str = Field(default="", max_length=200)
    birthday: str | None = Field(default=None, max_length=12)
    address: str = Field(default="", max_length=500)
    notes: str = Field(default="", max_length=5000)
    groups: list[str] = Field(default_factory=list, max_length=20)
    favorite: bool = False


class ImportBody(BaseModel):
    vcf: str


class MergeBody(BaseModel):
    keep: str
    merge: list[str] = Field(min_length=1, max_length=50)


def norm_birthday(b: str | None) -> str | None:
    """-> 'YYYY-MM-DD' or '--MM-DD' (year unknown) or None."""
    if not b or not b.strip():
        return None
    m = _BDAY.match(b.strip())
    if not m:
        raise ValueError("birthday must be YYYY-MM-DD or --MM-DD")
    y, mo, d = m.groups()
    try:
        date(2000 if y == "-" else int(y), int(mo), int(d))
    except ValueError:
        raise ValueError("invalid birthday date") from None
    return f"--{mo}-{d}" if y == "-" else f"{y}-{mo}-{d}"


def _clean(c: ContactIn) -> dict[str, Any]:
    emails = []
    for e in c.emails:
        e = e.strip()
        if e:
            if not _EMAIL.match(e):
                raise HTTPException(422, f"Invalid email: {e[:60]}")
            if e.lower() not in [x.lower() for x in emails]:
                emails.append(e)
    phones = []
    for p in c.phones:
        p = p.strip()
        if p:
            if len(p) > 40 or not re.match(r"^[\d+()\-.\s*#xX]+$", p):
                raise HTTPException(422, f"Invalid phone number: {p[:40]}")
            phones.append(p)
    try:
        bday = norm_birthday(c.birthday)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    first, last = c.first_name.strip(), c.last_name.strip()
    name = c.name.strip() or f"{first} {last}".strip() or (emails[0] if emails else "")
    if not name:
        raise HTTPException(422, "A contact needs a name, email or phone")
    if not name and phones:
        name = phones[0]
    return {
        "name": name, "first_name": first, "last_name": last, "emails": emails, "phones": phones, "org": c.org.strip(), "title": c.title.strip(),
        "birthday": bday, "address": c.address.strip(), "notes": c.notes.strip(), "favorite": c.favorite,
        "groups": sorted({g.strip()[:50] for g in c.groups if g.strip()}),
    }  # fmt: skip


def _row(r: Any) -> dict[str, Any]:
    return {
        "id": r["id"], "name": r["name"], "first_name": r["first_name"], "last_name": r["last_name"],
        "emails": jloads(r["emails_json"], []), "phones": jloads(r["phones_json"], []), "org": r["org"], "title": r["title"],
        "birthday": r["birthday"], "address": r["address"], "notes": r["notes"], "groups": jloads(r["groups_json"], []),
        "favorite": bool(r["favorite"]), "created_at": r["created_at"], "updated_at": r["updated_at"],
    }  # fmt: skip


async def _insert(kernel: Any, d: dict[str, Any]) -> str:
    cid, now = new_id(), datetime.now(UTC).isoformat()
    await db_exec(
        kernel,
        "INSERT INTO os_contacts(id,name,first_name,last_name,emails_json,phones_json,org,title,birthday,address,notes,groups_json,favorite,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (cid, d["name"], d["first_name"], d["last_name"], json.dumps(d["emails"]), json.dumps(d["phones"]), d["org"], d["title"], d["birthday"], d["address"], d["notes"], json.dumps(d["groups"]), int(d["favorite"]), now, now),
    )
    return cid


# --------------------------------------------------------------------------- vCard


def _unescape(v: str) -> str:
    return re.sub(r"\\([nN,;\\])", lambda m: "\n" if m.group(1) in "nN" else m.group(1), v)


def _escape(v: str) -> str:
    return v.replace("\\", "\\\\").replace("\n", "\\n").replace(",", "\\,").replace(";", "\\;")


def _split_unescaped(v: str, sep: str) -> list[str]:
    return [p for p in re.split(r"(?<!\\)" + re.escape(sep), v)]


def parse_vcf(text: str) -> tuple[list[dict[str, Any]], list[str]]:
    """Strict, bounded vCard parser. Returns (contacts as ContactIn-like dicts, warnings). Never raises on bad cards."""
    if len(text.encode("utf-8", errors="ignore")) > MAX_VCF_BYTES:
        raise ValueError(f"vCard file too large (max {MAX_VCF_BYTES // 1024} KB)")
    # unfold continuation lines
    lines: list[str] = []
    for raw in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        if raw[:1] in (" ", "\t") and lines:
            lines[-1] += raw[1:]
        else:
            lines.append(raw)
    cards: list[dict[str, Any]] = []
    warns: list[str] = []
    cur: dict[str, Any] | None = None
    n_lines = 0
    skipped = 0
    for line in lines:
        if not line.strip():
            continue
        if len(line) > MAX_LINE:
            warns.append("A very long line was ignored")
            continue
        up = line.strip().upper()
        if up == "BEGIN:VCARD":
            if len(cards) >= MAX_VCF_CARDS:
                warns.append(f"Stopped after {MAX_VCF_CARDS} contacts")
                break
            cur, n_lines = {"emails": [], "phones": [], "groups": []}, 0
            continue
        if up == "END:VCARD":
            if cur is not None:
                if cur.get("name") or cur.get("emails") or cur.get("phones") or cur.get("first_name") or cur.get("last_name"):
                    cards.append(cur)
                else:
                    skipped += 1
            cur = None
            continue
        if cur is None:
            continue
        n_lines += 1
        if n_lines > MAX_VCF_LINES_PER_CARD:
            cur = None
            skipped += 1
            warns.append("A contact with too many properties was skipped")
            continue
        head, sep, val = line.partition(":")
        if not sep:
            continue
        parts = head.split(";")
        prop = parts[0].split(".")[-1].upper()
        params = " ".join(parts[1:]).upper()
        if "QUOTED-PRINTABLE" in params:
            try:
                import quopri

                val = quopri.decodestring(val.encode()).decode("utf-8", errors="replace")
            except Exception:
                pass
        if prop == "FN":
            cur["name"] = _unescape(val)[:200]
        elif prop == "N":
            f = _split_unescaped(val, ";")
            cur["last_name"] = _unescape(f[0])[:100] if f else ""
            cur["first_name"] = _unescape(f[1])[:100] if len(f) > 1 else ""
        elif prop == "EMAIL":
            e = _unescape(val).strip()
            if _EMAIL.match(e) and len(cur["emails"]) < 10:
                cur["emails"].append(e)
        elif prop == "TEL":
            t = _unescape(val).strip().removeprefix("tel:")
            if t and len(t) <= 40 and re.match(r"^[\d+()\-.\s*#xX]+$", t) and len(cur["phones"]) < 10:
                cur["phones"].append(t)
        elif prop == "ORG":
            cur["org"] = _unescape(_split_unescaped(val, ";")[0])[:200]
        elif prop == "TITLE":
            cur["title"] = _unescape(val)[:200]
        elif prop == "BDAY":
            try:
                cur["birthday"] = norm_birthday(val.split("T")[0])
            except ValueError:
                pass
        elif prop == "ADR":
            cur["address"] = ", ".join(x for x in (_unescape(p).strip() for p in _split_unescaped(val, ";")) if x)[:500]
        elif prop == "NOTE":
            cur["notes"] = _unescape(val)[:5000]
        elif prop == "CATEGORIES":
            cur["groups"] = [_unescape(g).strip()[:50] for g in _split_unescaped(val, ",") if g.strip()][:20]
        # everything else (PHOTO, X-*, KEY, ...) is deliberately ignored
    if skipped:
        warns.append(f"{skipped} empty or oversized card(s) skipped")
    return cards, warns


def to_vcf(c: dict[str, Any]) -> str:
    out = ["BEGIN:VCARD", "VERSION:3.0", f"FN:{_escape(c['name'])}", f"N:{_escape(c['last_name'])};{_escape(c['first_name'])};;;"]
    out += [f"EMAIL;TYPE=INTERNET:{_escape(e)}" for e in c["emails"]]
    out += [f"TEL:{_escape(p)}" for p in c["phones"]]
    if c["org"]:
        out.append(f"ORG:{_escape(c['org'])}")
    if c["title"]:
        out.append(f"TITLE:{_escape(c['title'])}")
    if c["birthday"]:
        out.append("BDAY:" + (c["birthday"] if not c["birthday"].startswith("--") else c["birthday"].replace("--", "--")))
    if c["address"]:
        out.append(f"ADR:;;{_escape(c['address'])};;;;")
    if c["notes"]:
        out.append(f"NOTE:{_escape(c['notes'])}")
    if c["groups"]:
        out.append("CATEGORIES:" + ",".join(_escape(g) for g in c["groups"]))
    out.append("END:VCARD")
    return "\r\n".join(out) + "\r\n"


# --------------------------------------------------------------------------- routes


@router.get("/contacts")
async def list_contacts(request: Request, q: str = "", group: str | None = None, favorites: int = 0, limit: int = 2000) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    sql, params = "SELECT * FROM os_contacts WHERE 1=1", []
    if q.strip():
        like = like_escape(q.strip())
        sql += " AND (name LIKE ? ESCAPE '\\' OR emails_json LIKE ? ESCAPE '\\' OR phones_json LIKE ? ESCAPE '\\' OR org LIKE ? ESCAPE '\\' OR notes LIKE ? ESCAPE '\\')"
        params += [like] * 5
    if favorites:
        sql += " AND favorite=1"
    rows = await db_all(kernel, sql + " ORDER BY LOWER(name) LIMIT ?", (*params, max(1, min(limit, 5000))))
    items = [_row(r) for r in rows]
    if group:
        items = [c for c in items if group in c["groups"]]
    return {"contacts": items, "total": len(items)}


@router.get("/contacts/groups")
async def groups(request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    counts: dict[str, int] = {}
    for r in await db_all(kernel, "SELECT groups_json FROM os_contacts"):
        for g in jloads(r["groups_json"], []):
            counts[g] = counts.get(g, 0) + 1
    return {"groups": [{"name": k, "count": v} for k, v in sorted(counts.items(), key=lambda kv: kv[0].lower())]}


@router.get("/contacts/birthdays")
async def birthdays(request: Request, days: int = 60) -> dict[str, Any]:
    """Upcoming birthdays (read-only feed for the calendar app)."""
    kernel = kernel_of(request)
    _ensure(kernel)
    today = date.today()
    out = []
    for r in await db_all(kernel, "SELECT id, name, birthday FROM os_contacts WHERE birthday IS NOT NULL"):
        b = r["birthday"]
        mo, d = int(b[-5:-3]), int(b[-2:])
        year_known = not b.startswith("--")
        for yr in (today.year, today.year + 1):
            try:
                nxt = date(yr, mo, d)
            except ValueError:  # Feb 29 in a non-leap year
                nxt = date(yr, 3, 1)
            if nxt >= today:
                break
        delta = (nxt - today).days
        if delta <= max(1, min(days, 366)):
            out.append({"id": r["id"], "name": r["name"], "date": nxt.isoformat(), "in_days": delta, "turning": nxt.year - int(b[:4]) if year_known else None})
    out.sort(key=lambda x: x["in_days"])
    return {"birthdays": out}


def _digits(p: str) -> str:
    return re.sub(r"\D", "", p)[-9:]


@router.get("/contacts/duplicates")
async def duplicates(request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    cs = [_row(r) for r in await db_all(kernel, "SELECT * FROM os_contacts")]
    parent = {c["id"]: c["id"] for c in cs}

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    seen: dict[str, str] = {}
    for c in cs:
        keys = [f"e:{e.lower()}" for e in c["emails"]] + [f"p:{_digits(p)}" for p in c["phones"] if len(_digits(p)) >= 6]
        if len(c["name"].strip()) > 2:
            keys.append(f"n:{' '.join(c['name'].lower().split())}")
        for k in keys:
            if k in seen:
                parent[find(c["id"])] = find(seen[k])
            else:
                seen[k] = c["id"]
    buckets: dict[str, list[dict[str, Any]]] = {}
    for c in cs:
        buckets.setdefault(find(c["id"]), []).append(c)
    return {"groups": [g for g in buckets.values() if len(g) > 1]}


@router.post("/contacts/merge")
async def merge(body: MergeBody, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    keep_row = await db_one(kernel, "SELECT * FROM os_contacts WHERE id=?", (body.keep,))
    if not keep_row:
        raise HTTPException(404, "Contact not found")
    keep = _row(keep_row)
    for mid in dict.fromkeys(body.merge):
        if mid == body.keep:
            continue
        r = await db_one(kernel, "SELECT * FROM os_contacts WHERE id=?", (mid,))
        if not r:
            continue
        o = _row(r)
        for f in ("emails", "phones", "groups"):
            for v in o[f]:
                if v.lower() not in [x.lower() for x in keep[f]]:
                    keep[f].append(v)
        for f in ("first_name", "last_name", "org", "title", "address", "birthday"):
            keep[f] = keep[f] or o[f]
        if o["notes"] and o["notes"] not in keep["notes"]:
            keep["notes"] = (keep["notes"] + "\n" + o["notes"]).strip()
        keep["favorite"] = keep["favorite"] or o["favorite"]
        await db_exec(kernel, "DELETE FROM os_contacts WHERE id=?", (mid,))
    keep["emails"], keep["phones"] = keep["emails"][:10], keep["phones"][:10]
    await db_exec(
        kernel,
        "UPDATE os_contacts SET first_name=?,last_name=?,emails_json=?,phones_json=?,org=?,title=?,birthday=?,address=?,notes=?,groups_json=?,favorite=?,updated_at=? WHERE id=?",
        (keep["first_name"], keep["last_name"], json.dumps(keep["emails"]), json.dumps(keep["phones"]), keep["org"], keep["title"], keep["birthday"], keep["address"], keep["notes"][:5000], json.dumps(sorted(keep["groups"])), int(keep["favorite"]), datetime.now(UTC).isoformat(), body.keep),
    )
    return _row(await db_one(kernel, "SELECT * FROM os_contacts WHERE id=?", (body.keep,)))  # type: ignore[arg-type]


@router.post("/contacts/import")
async def import_vcf(body: ImportBody, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    try:
        cards, warns = parse_vcf(body.vcf)
    except ValueError as exc:
        raise HTTPException(413, str(exc)) from None
    n = await db_one(kernel, "SELECT COUNT(*) AS n FROM os_contacts")
    if n and n["n"] + len(cards) > MAX_CONTACTS:
        raise HTTPException(409, "Too many contacts")
    existing = {(e.lower()) for r in await db_all(kernel, "SELECT emails_json FROM os_contacts") for e in jloads(r["emails_json"], [])}
    imported = dup = 0
    for c in cards:
        try:
            d = _clean(ContactIn(**c))
        except (HTTPException, ValueError):
            warns.append("A contact with invalid data was skipped")
            continue
        if d["emails"] and all(e.lower() in existing for e in d["emails"]):
            dup += 1
            continue
        existing.update(e.lower() for e in d["emails"])
        await _insert(kernel, d)
        imported += 1
    return {"ok": True, "imported": imported, "duplicates_skipped": dup, "warnings": warns[:20]}


@router.get("/contacts/export")
async def export_vcf(request: Request, group: str | None = None) -> PlainTextResponse:
    kernel = kernel_of(request)
    _ensure(kernel)
    cs = [_row(r) for r in await db_all(kernel, "SELECT * FROM os_contacts ORDER BY LOWER(name)")]
    if group:
        cs = [c for c in cs if group in c["groups"]]
    return PlainTextResponse("".join(to_vcf(c) for c in cs), media_type="text/vcard; charset=utf-8", headers={"Content-Disposition": 'attachment; filename="contacts.vcf"'})


@router.post("/contacts")
async def create_contact(body: ContactIn, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    n = await db_one(kernel, "SELECT COUNT(*) AS n FROM os_contacts")
    if n and n["n"] >= MAX_CONTACTS:
        raise HTTPException(409, "Too many contacts")
    cid = await _insert(kernel, _clean(body))
    return _row(await db_one(kernel, "SELECT * FROM os_contacts WHERE id=?", (cid,)))  # type: ignore[arg-type]


@router.get("/contacts/{cid}")
async def get_contact(cid: str, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    r = await db_one(kernel, "SELECT * FROM os_contacts WHERE id=?", (cid,))
    if not r:
        raise HTTPException(404, "Contact not found")
    return _row(r)


@router.put("/contacts/{cid}")
async def update_contact(cid: str, body: ContactIn, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    d = _clean(body)
    n = await db_exec(
        kernel,
        "UPDATE os_contacts SET name=?,first_name=?,last_name=?,emails_json=?,phones_json=?,org=?,title=?,birthday=?,address=?,notes=?,groups_json=?,favorite=?,updated_at=? WHERE id=?",
        (d["name"], d["first_name"], d["last_name"], json.dumps(d["emails"]), json.dumps(d["phones"]), d["org"], d["title"], d["birthday"], d["address"], d["notes"], json.dumps(d["groups"]), int(d["favorite"]), datetime.now(UTC).isoformat(), cid),
    )
    if not n:
        raise HTTPException(404, "Contact not found")
    return _row(await db_one(kernel, "SELECT * FROM os_contacts WHERE id=?", (cid,)))  # type: ignore[arg-type]


@router.delete("/contacts/{cid}")
async def delete_contact(cid: str, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    _ensure(kernel)
    if not await db_exec(kernel, "DELETE FROM os_contacts WHERE id=?", (cid,)):
        raise HTTPException(404, "Contact not found")
    return {"ok": True}


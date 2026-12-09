"""Contacts: CRUD, search, groups, birthdays, strict vCard parsing limits, export round-trip, duplicates/merge."""

from __future__ import annotations

from datetime import date, timedelta

import pytest

from brain.osd import ext_b_contacts as cts

VCF = (
    "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ada Lovelace\r\nN:Lovelace;Ada;;;\r\nEMAIL;TYPE=INTERNET:ada@example.com\r\nTEL;TYPE=CELL:+44 20 7946 0000\r\n"
    "ORG:Analytical\\, Inc.;R&D\r\nBDAY:1815-12-10\r\nNOTE:Line one\\nLine two\r\n with folded part\r\nCATEGORIES:Friends,Work\r\nPHOTO:AAAA\r\nEND:VCARD\r\n"
    "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Bad Mail\r\nEMAIL:not-an-email\r\nEND:VCARD\r\n"
    "BEGIN:VCARD\r\nVERSION:3.0\r\nEND:VCARD\r\n"
)


def test_parse_vcf_basic_and_ignores_unknown():
    cards, warns = cts.parse_vcf(VCF)
    assert len(cards) == 2 and warns
    a = cards[0]
    assert a["name"] == "Ada Lovelace" and a["first_name"] == "Ada" and a["emails"] == ["ada@example.com"]
    assert a["org"] == "Analytical, Inc." and a["birthday"] == "1815-12-10" and a["groups"] == ["Friends", "Work"]
    assert a["notes"].startswith("Line one\nLine two") and "folded part" in a["notes"]
    assert cards[1]["emails"] == []  # invalid email dropped, name kept


def test_parse_vcf_limits():
    with pytest.raises(ValueError):
        cts.parse_vcf("x" * (cts.MAX_VCF_BYTES + 1))
    many = "BEGIN:VCARD\nFN:A\nEND:VCARD\n" * (cts.MAX_VCF_CARDS + 50)
    cards, warns = cts.parse_vcf(many)
    assert len(cards) == cts.MAX_VCF_CARDS and any("Stopped" in w for w in warns)
    heavy = "BEGIN:VCARD\nFN:Heavy\n" + "NOTE:x\n" * (cts.MAX_VCF_LINES_PER_CARD + 5) + "END:VCARD\n"
    assert cts.parse_vcf(heavy)[0] == []
    longline = "BEGIN:VCARD\nFN:Z\nNOTE:" + "y" * (cts.MAX_LINE + 10) + "\nEND:VCARD\n"
    cards, warns = cts.parse_vcf(longline)
    assert cards[0].get("notes", "") == "" and any("long line" in w for w in warns)


def test_crud_search_groups(osd):
    c = osd.client
    a = c.post("/api/os/contacts", json={"first_name": "Grace", "last_name": "Hopper", "emails": ["grace@navy.mil"], "phones": ["+1 555 0100"], "groups": ["Work"], "birthday": "1906-12-09"}).json()
    assert a["name"] == "Grace Hopper" and a["groups"] == ["Work"]
    c.post("/api/os/contacts", json={"name": "Alan Turing", "emails": ["alan@bletchley.uk"], "groups": ["Friends", "Work"], "favorite": True})
    assert c.post("/api/os/contacts", json={}).status_code == 422
    assert c.post("/api/os/contacts", json={"name": "x", "emails": ["bad"]}).status_code == 422
    assert c.post("/api/os/contacts", json={"name": "x", "phones": ["<script>"]}).status_code == 422
    assert c.post("/api/os/contacts", json={"name": "x", "birthday": "13-45"}).status_code == 422
    assert [x["name"] for x in c.get("/api/os/contacts").json()["contacts"]] == ["Alan Turing", "Grace Hopper"]
    assert [x["name"] for x in c.get("/api/os/contacts", params={"q": "navy"}).json()["contacts"]] == ["Grace Hopper"]
    assert c.get("/api/os/contacts", params={"q": "%"}).json()["total"] == 0  # LIKE-escaped
    assert [x["name"] for x in c.get("/api/os/contacts", params={"group": "Friends"}).json()["contacts"]] == ["Alan Turing"]
    assert [x["name"] for x in c.get("/api/os/contacts", params={"favorites": 1}).json()["contacts"]] == ["Alan Turing"]
    assert {g["name"]: g["count"] for g in c.get("/api/os/contacts/groups").json()["groups"]} == {"Friends": 1, "Work": 2}
    u = c.put(f"/api/os/contacts/{a['id']}", json={"name": "Grace B. Hopper", "emails": ["grace@navy.mil"]}).json()
    assert u["name"] == "Grace B. Hopper" and u["groups"] == []
    assert c.get("/api/os/contacts/nope").status_code == 404
    assert c.delete(f"/api/os/contacts/{a['id']}").status_code == 200
    assert c.delete(f"/api/os/contacts/{a['id']}").status_code == 404


def test_birthdays_feed(osd):
    c = osd.client
    t = date.today()
    soon = t + timedelta(days=3)
    far = t + timedelta(days=200)
    c.post("/api/os/contacts", json={"name": "Soon", "birthday": f"1990-{soon.month:02d}-{soon.day:02d}"})
    c.post("/api/os/contacts", json={"name": "NoYear", "birthday": f"--{soon.month:02d}-{soon.day:02d}"})
    c.post("/api/os/contacts", json={"name": "Far", "birthday": f"1990-{far.month:02d}-{far.day:02d}"})
    b = c.get("/api/os/contacts/birthdays", params={"days": 30}).json()["birthdays"]
    assert {x["name"] for x in b} == {"Soon", "NoYear"} and all(x["in_days"] == 3 for x in b)
    assert next(x for x in b if x["name"] == "Soon")["turning"] == soon.year - 1990
    assert next(x for x in b if x["name"] == "NoYear")["turning"] is None


def test_import_export_roundtrip_and_dedupe(osd):
    c = osd.client
    r = c.post("/api/os/contacts/import", json={"vcf": VCF}).json()
    assert r["imported"] == 2
    assert c.post("/api/os/contacts/import", json={"vcf": VCF}).json()["duplicates_skipped"] == 1  # same email not re-imported
    assert c.post("/api/os/contacts/import", json={"vcf": "x" * (cts.MAX_VCF_BYTES + 5)}).status_code == 413
    out = c.get("/api/os/contacts/export")
    assert out.headers["content-type"].startswith("text/vcard") and "FN:Ada Lovelace" in out.text and "Analytical\\, Inc." in out.text
    cards, _ = cts.parse_vcf(out.text)
    assert {x["name"] for x in cards} >= {"Ada Lovelace"}


def test_duplicates_and_merge(osd):
    c = osd.client
    a = c.post("/api/os/contacts", json={"name": "Bob Smith", "emails": ["bob@x.com"], "phones": ["555-1234-567"]}).json()
    b = c.post("/api/os/contacts", json={"name": "Robert Smith", "emails": ["BOB@x.com", "rob@y.com"], "org": "ACME", "groups": ["Work"]}).json()
    c.post("/api/os/contacts", json={"name": "Carol", "phones": ["+1 (555) 1234-567"]})  # same digits as Bob
    c.post("/api/os/contacts", json={"name": "Unrelated", "emails": ["u@z.com"]})
    g = c.get("/api/os/contacts/duplicates").json()["groups"]
    assert len(g) == 1 and len(g[0]) == 3
    m = c.post("/api/os/contacts/merge", json={"keep": a["id"], "merge": [b["id"]]}).json()
    assert sorted(x.lower() for x in m["emails"]) == ["bob@x.com", "rob@y.com"] and m["org"] == "ACME" and m["groups"] == ["Work"]
    assert c.get(f"/api/os/contacts/{b['id']}").status_code == 404
    assert c.post("/api/os/contacts/merge", json={"keep": "nope", "merge": ["x"]}).status_code == 404

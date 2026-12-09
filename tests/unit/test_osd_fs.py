"""File-system API: path security, CRUD, trash/restore, search, raw/upload."""

from __future__ import annotations

import os

from fastapi.testclient import TestClient

from tests.unit.conftest import TOKEN


def _mkfile(env, rel: str, content: str = "hello") -> str:
    p = env.home / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(content)
    return str(p)


def test_outside_allowed_roots_denied(osd):
    c = osd.client
    for path in ("/etc", "/etc/passwd", "/proc/self/environ", "/", str(osd.home) + "/.." * 12 + "/etc"):
        assert c.get("/api/os/fs/list", params={"path": path}).status_code == 403, path
        assert c.get("/api/os/fs/read", params={"path": path}).status_code == 403, path
    r = c.post("/api/os/fs/write", json={"path": "/etc/evil.conf", "content": "x"})
    assert r.status_code == 403
    assert c.post("/api/os/fs/mkdir", json={"path": "/usr/evil"}).status_code == 403
    assert c.post("/api/os/fs/delete", json={"paths": ["/etc/hostname"], "permanent": True}).status_code == 403
    assert c.get("/api/os/fs/raw", params={"path": "/etc/passwd"}).status_code == 403


def test_symlink_escape_denied(osd):
    os.symlink("/etc", osd.home / "etc_link")
    os.symlink("/etc/passwd", osd.home / "passwd_link")
    c = osd.client
    assert c.get("/api/os/fs/list", params={"path": str(osd.home / "etc_link")}).status_code == 403
    assert c.get("/api/os/fs/read", params={"path": str(osd.home / "etc_link" / "passwd")}).status_code == 403
    assert c.get("/api/os/fs/read", params={"path": str(osd.home / "passwd_link")}).status_code == 403
    assert c.post("/api/os/fs/write", json={"path": str(osd.home / "etc_link" / "x"), "content": "x"}).status_code == 403
    # the link itself is listed as a link (not followed), and deleting the link is allowed
    listing = c.get("/api/os/fs/list", params={"path": str(osd.home), "hidden": 1}).json()
    link = next(e for e in listing["entries"] if e["name"] == "etc_link")
    assert link["type"] == "link"
    r = c.post("/api/os/fs/delete", json={"paths": [str(osd.home / "etc_link")], "permanent": True})
    assert r.status_code == 200
    assert os.path.isdir("/etc")


def test_symlink_inside_roots_is_fine(osd):
    real = _mkfile(osd, "docs/a.txt", "inside")
    os.symlink(real, osd.home / "alias.txt")
    r = osd.client.get("/api/os/fs/read", params={"path": str(osd.home / "alias.txt")})
    assert r.status_code == 200 and r.json()["content"] == "inside"


def test_protected_dirs(osd):
    _mkfile(osd, ".ssh/id_rsa", "SECRET")
    assert osd.client.get("/api/os/fs/read", params={"path": str(osd.home / ".ssh" / "id_rsa")}).status_code == 403


def test_crud_list_stat_rename_copy_move(osd):
    c = osd.client
    d = str(osd.home / "proj")
    assert c.post("/api/os/fs/mkdir", json={"path": d}).status_code == 200
    assert c.post("/api/os/fs/mkdir", json={"path": d}).status_code == 409
    for n in ("file10.txt", "file2.txt", "file1.txt"):
        r = c.post("/api/os/fs/write", json={"path": f"{d}/{n}", "content": f"data {n}"})
        assert r.status_code == 200, r.text
    c.post("/api/os/fs/mkdir", json={"path": f"{d}/zdir"})
    c.post("/api/os/fs/write", json={"path": f"{d}/.hidden", "content": "h"})

    lst = c.get("/api/os/fs/list", params={"path": d}).json()
    names = [e["name"] for e in lst["entries"]]
    assert names == ["zdir", "file1.txt", "file2.txt", "file10.txt"]  # dirs first, natural sort, hidden omitted
    assert lst["parent"] == str(osd.home)
    entry = lst["entries"][1]
    assert set(entry) >= {"name", "path", "type", "size", "mtime", "mode", "mime", "hidden", "is_image", "is_text"}
    assert entry["is_text"] and entry["mime"] == "text/plain" and entry["size"] == len("data file1.txt")
    assert ".hidden" in [e["name"] for e in c.get("/api/os/fs/list", params={"path": d, "hidden": 1}).json()["entries"]]

    st = c.get("/api/os/fs/stat", params={"path": f"{d}/file1.txt"}).json()
    assert st["type"] == "file"
    rd = c.get("/api/os/fs/read", params={"path": f"{d}/file1.txt"}).json()
    assert rd["content"] == "data file1.txt" and rd["truncated"] is False and rd["encoding"] == "utf-8"
    small = c.get("/api/os/fs/read", params={"path": f"{d}/file1.txt", "max": 4}).json()
    assert small["truncated"] is True and small["content"] == "data"

    # write without create_parents into a missing dir -> 404; with -> ok
    assert c.post("/api/os/fs/write", json={"path": f"{d}/a/b/c.txt", "content": "x"}).status_code == 404
    assert c.post("/api/os/fs/write", json={"path": f"{d}/a/b/c.txt", "content": "x", "create_parents": True}).status_code == 200

    assert c.post("/api/os/fs/rename", json={"path": f"{d}/file1.txt", "new_name": "renamed.txt"}).status_code == 200
    assert c.post("/api/os/fs/rename", json={"path": f"{d}/renamed.txt", "new_name": "file2.txt"}).status_code == 409
    assert c.post("/api/os/fs/rename", json={"path": f"{d}/renamed.txt", "new_name": "../evil"}).status_code == 400

    cp = c.post("/api/os/fs/copy", json={"src": f"{d}/renamed.txt", "dest": f"{d}/renamed.txt"}).json()
    assert cp["path"].endswith("renamed (copy).txt") and os.path.exists(cp["path"])
    assert c.post("/api/os/fs/copy", json={"src": d, "dest": f"{d}/zdir"}).status_code == 400  # into itself

    mv = c.post("/api/os/fs/move", json={"src": f"{d}/file2.txt", "dest": f"{d}/zdir"}).json()
    assert mv["path"] == f"{d}/zdir/file2.txt" and not os.path.exists(f"{d}/file2.txt")
    assert c.post("/api/os/fs/move", json={"src": f"{d}/file10.txt", "dest": f"{d}/zdir/file2.txt"}).status_code == 409


def test_binary_and_directory_reads(osd):
    p = osd.home / "blob.bin"
    p.write_bytes(b"\x00\x01\x02binary")
    assert osd.client.get("/api/os/fs/read", params={"path": str(p)}).status_code == 415
    assert osd.client.get("/api/os/fs/read", params={"path": str(osd.home)}).status_code == 400
    assert osd.client.get("/api/os/fs/read", params={"path": str(osd.home / "nope")}).status_code == 404


def test_trash_restore_empty_and_permanent(osd):
    c = osd.client
    a = _mkfile(osd, "t/a.txt", "AAA")
    b = _mkfile(osd, "t/b.txt", "BBB")
    r = c.post("/api/os/fs/delete", json={"paths": [a, b]}).json()
    assert r["ok"] and len(r["deleted"]) == 2 and not os.path.exists(a)
    trash = osd.home / ".local/share/Trash"
    assert (trash / "info" / "a.txt.trashinfo").exists()
    info = (trash / "info" / "a.txt.trashinfo").read_text()
    assert info.startswith("[Trash Info]") and "Path=" in info and "DeletionDate=" in info

    ent = c.get("/api/os/fs/trash").json()["entries"]
    assert {e["name"] for e in ent} == {"a.txt", "b.txt"}
    assert next(e for e in ent if e["name"] == "a.txt")["original_path"] == a

    # same name again -> unique trash name, restore into an occupied location -> not overwritten
    _mkfile(osd, "t/a.txt", "NEW")
    res = c.post("/api/os/fs/trash/restore", json={"names": ["a.txt"]}).json()
    assert res["ok"] and res["restored"][0]["path"].endswith("a (restored).txt")
    assert open(a).read() == "NEW" and open(res["restored"][0]["path"]).read() == "AAA"
    assert c.post("/api/os/fs/trash/restore", json={"names": ["ghost"]}).json()["errors"]

    c.post("/api/os/fs/delete", json={"paths": [a]})
    assert c.post("/api/os/fs/trash/empty").json()["ok"]
    assert c.get("/api/os/fs/trash").json()["entries"] == []

    perm = _mkfile(osd, "t/p.txt")
    r = c.post("/api/os/fs/delete", json={"paths": [perm], "permanent": True}).json()
    assert r["deleted"][0]["permanent"] and not os.path.exists(perm)
    assert c.post("/api/os/fs/delete", json={"paths": [perm]}).status_code == 404
    assert c.post("/api/os/fs/delete", json={"paths": [str(osd.home)]}).status_code == 403

    audits = [a_["tool_name"] for a_ in c.get("/api/os/agent/audit", params={"limit": 100}).json()["audit"]]
    assert "os.fs_trash_empty" in audits and "os.fs_delete_permanent" in audits


def test_places_usage_search_grep(osd):
    c = osd.client
    (osd.home / "Documents").mkdir()
    (osd.home / "Downloads").mkdir()
    _mkfile(osd, "Documents/report-2026.txt", "quarterly NEEDLE value")
    _mkfile(osd, "Documents/notes.md", "nothing here")
    places = {p["id"]: p for p in c.get("/api/os/fs/places").json()}
    assert {"home", "documents", "downloads", "workspace", "trash"} <= set(places)
    assert "music" not in places  # only existing dirs
    assert places["trash"]["path"].endswith("Trash/files") and os.path.isdir(places["trash"]["path"])

    u = c.get("/api/os/fs/usage", params={"path": str(osd.home)}).json()
    assert u["total"] > 0 and {"total", "used", "free"} <= set(u)

    s = c.get("/api/os/fs/search", params={"q": "report", "root": str(osd.home)}).json()
    assert [e["name"] for e in s["results"]] == ["report-2026.txt"]
    s = c.get("/api/os/fs/search", params={"q": "*.md", "root": str(osd.home)}).json()
    assert [e["name"] for e in s["results"]] == ["notes.md"]
    g = c.get("/api/os/fs/grep", params={"q": "needle", "root": str(osd.home)}).json()
    assert g["count"] == 1 and g["results"][0]["line"] == 1 and "NEEDLE" in g["results"][0]["text"]


def test_raw_range_token_and_download(osd):
    p = _mkfile(osd, "media/data.txt", "0123456789")
    anon = TestClient(osd.app)
    assert anon.get("/api/os/fs/raw", params={"path": p}).status_code == 401
    assert anon.get("/api/os/fs/raw", params={"path": p, "token": "wrong"}).status_code == 401
    r = anon.get("/api/os/fs/raw", params={"path": p, "token": TOKEN})
    assert r.status_code == 200 and r.content == b"0123456789"
    assert r.headers["content-type"].startswith("text/plain")
    assert r.headers["x-content-type-options"] == "nosniff"
    part = osd.client.get("/api/os/fs/raw", params={"path": p}, headers={"Range": "bytes=2-5"})
    assert part.status_code == 206 and part.content == b"2345"
    dl = osd.client.get("/api/os/fs/download", params={"path": p})
    assert "attachment" in dl.headers["content-disposition"] and "data.txt" in dl.headers["content-disposition"]
    assert osd.client.get("/api/os/fs/raw", params={"path": str(osd.home)}).status_code == 400


def test_upload(osd):
    c = osd.client
    d = osd.home / "up"
    d.mkdir()
    r = c.post("/api/os/fs/upload", data={"path": str(d)}, files={"file": ("../../sneaky.txt", b"payload")})
    assert r.status_code == 200, r.text
    assert r.json()["path"] == str(d / "sneaky.txt") and (d / "sneaky.txt").read_bytes() == b"payload"
    again = c.post("/api/os/fs/upload", data={"path": str(d)}, files={"file": ("sneaky.txt", b"x")})
    assert again.status_code == 409
    out = c.post("/api/os/fs/upload", data={"path": "/etc"}, files={"file": ("x.txt", b"x")})
    assert out.status_code == 403


def test_watcher_emits_fs_change(osd):
    import asyncio
    import time

    from brain.osd.fs import FsWatcher

    async def run() -> None:
        w = FsWatcher(osd.kernel)
        w.start(asyncio.get_running_loop())
        try:
            await asyncio.sleep(0.4)
            (osd.kernel.settings.workspace_dir / "watched.txt").write_text("hi")
            deadline = time.monotonic() + 4
            while time.monotonic() < deadline and not osd.kinds("fs_change"):
                await asyncio.sleep(0.1)
        finally:
            w.stop()

    asyncio.run(run())
    ev = osd.kinds("fs_change")
    assert ev and ev[0]["event"] in ("created", "modified") and ev[0]["path"].endswith("watched.txt")

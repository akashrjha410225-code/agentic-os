from __future__ import annotations

import os
import time

from brain.osd import ext_a_diskusage as du


def _mk(root, rel, size):
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(b"x" * size)


def _wait(c, jid):
    for _ in range(200):
        j = c.get(f"/api/os/diskusage/jobs/{jid}").json()
        if j["state"] != "running":
            return j
        time.sleep(0.05)
    raise AssertionError("scan did not finish")


def test_scan_tree_correct_and_symlinks_not_followed(tmp_path):
    _mk(tmp_path, "a/big.bin", 200_000)
    _mk(tmp_path, "a/small.txt", 10)
    _mk(tmp_path, "b/c/mid.bin", 50_000)
    os.symlink(tmp_path / "a", tmp_path / "b" / "loop")  # would double count / loop if followed
    os.symlink("/etc", tmp_path / "etc_link")
    res = du.scan_tree(str(tmp_path))
    t = res["tree"]
    names = {c["name"]: c for c in t["children"]}
    assert names["a"]["size"] >= 200_010 and names["b"]["size"] >= 50_000
    assert names["a"]["size"] < 300_000 and names["b"]["size"] < 100_000  # the symlink added nothing
    assert t["size"] == sum(c["size"] for c in t["children"]) + t.get("other", {}).get("size", 0)
    assert res["largest"][0]["path"].endswith("big.bin") and not res["partial"]
    assert names["etc_link"]["size"] == 0


def test_top_n_other_bucket_and_budget(tmp_path):
    for i in range(12):
        _mk(tmp_path, f"f{i}.bin", 1000 * (i + 1))
    res = du.scan_tree(str(tmp_path), top=5)
    assert len(res["tree"]["children"]) == 5 and res["tree"]["other"]["count"] == 7
    for i in range(3000):
        (tmp_path / f"s{i}").write_bytes(b"1")
    res2 = du.scan_tree(str(tmp_path), max_seconds=1e-9)
    assert res2["partial"] is True


def test_api_scan_cancel_and_safety(osd):
    c = osd.client
    _mk(osd.home, "docs/a.bin", 30_000)
    jid = c.post("/api/os/diskusage/scan", json={"path": str(osd.home)}).json()["job"]
    j = _wait(c, jid)
    assert j["state"] == "done" and j["result"]["tree"]["size"] >= 30_000
    assert c.post("/api/os/diskusage/scan", json={"path": "/etc"}).status_code == 403
    assert c.post("/api/os/diskusage/scan", json={"path": str(osd.home / "docs" / "a.bin")}).status_code == 400
    assert c.get("/api/os/diskusage/jobs/nope").status_code == 404
    assert c.post(f"/api/os/diskusage/jobs/{jid}/cancel").json() == {"ok": True}
    assert c.post("/api/os/diskusage/scan", json={"path": str(osd.home), "max_seconds": 9999}).status_code == 422

"""Security center: mocked command outputs, scoring, bounded walk, autostart edits on a temp HOME."""

from __future__ import annotations

import os
import stat
from types import SimpleNamespace

import pytest

from brain.osd import ext_b_security as sec

UFW_ACTIVE = (0, "Status: active\n\nTo   Action  From\n22   ALLOW   Anywhere\n", "")
LSBLK_PLAIN = '{"blockdevices":[{"name":"sda","type":"disk","fstype":null,"mountpoints":[null],"children":[{"name":"sda1","type":"part","fstype":"ext4","mountpoints":["/"]}]}]}'
LSBLK_LUKS = '{"blockdevices":[{"name":"nvme0n1","type":"disk","children":[{"name":"p3","type":"part","fstype":"crypto_LUKS","children":[{"name":"root","type":"crypt","fstype":"ext4","mountpoints":["/"]}]}]}]}'
APT = "Listing...\nopenssl/jammy-security 3.0.2 amd64 [upgradable from: 3.0.1]\nlibc6/jammy-updates 2.35 amd64 [upgradable from: 2.34]\n"
LAST = "alice    pts/0        10.0.0.5         Mon Mar  2 10:00   still logged in\nreboot   system boot  6.8.0            Mon Mar  2 09:00   still running\n\nwtmp begins Mon Mar  2 09:00:00 2026\n"


def fake_env(monkeypatch, outputs: dict[str, tuple[int, str, str]], have_tools=None):
    async def fake_run(*cmd, **kw):
        key = " ".join(cmd[:2]) if cmd[0] in ("systemctl",) else cmd[0]
        for k, v in outputs.items():
            if " ".join(cmd).startswith(k):
                return v
        return 127, "", f"{cmd[0]}: not found"

    monkeypatch.setattr(sec, "run_cmd", fake_run)
    tools = set(have_tools if have_tools is not None else {"ufw", "apt", "last", "lsblk", "journalctl", "systemctl"})
    monkeypatch.setattr(sec, "have", lambda b: b in tools)


def conn(ip, port, status="LISTEN", pid=None, raddr=None):
    return SimpleNamespace(laddr=SimpleNamespace(ip=ip, port=port), raddr=SimpleNamespace(ip=raddr[0], port=raddr[1]) if raddr else None, status=status, pid=pid)


async def test_firewall_variants(monkeypatch):
    fake_env(monkeypatch, {"ufw status": UFW_ACTIVE})
    r = await sec.check_firewall()
    assert r["tool"] == "ufw" and r["active"] is True and r["findings"] == []
    fake_env(monkeypatch, {"ufw status": (0, "Status: inactive\n", "")})
    r = await sec.check_firewall()
    assert r["active"] is False and r["findings"][0]["id"] == "firewall-off" and r["findings"][0]["severity"] == "high"
    # needs root: says so, falls back to service state, never sudo
    seen = []

    async def fr(*cmd, **kw):
        seen.append(cmd)
        if cmd[0] == "ufw":
            return 1, "", "ERROR: You need to be root to run this script"
        if cmd[0] == "systemctl":
            return 0, "active\n", ""
        return 127, "", ""

    monkeypatch.setattr(sec, "run_cmd", fr)
    r = await sec.check_firewall()
    assert r["needs_root"] is True and r["active"] is True and not any("sudo" in c for c in seen)
    fake_env(monkeypatch, {}, have_tools=set())
    r = await sec.check_firewall()
    assert r["tool"] is None and r["findings"][0]["id"] == "firewall-none"


async def test_updates_and_logins(monkeypatch):
    fake_env(monkeypatch, {"apt list": (0, APT, ""), "last": (0, LAST, ""), "journalctl": (0, "Failed password for x\n" * 60, "")})
    u = await sec.check_updates()
    assert u["pending"] == 2 and u["security"] == 1 and u["findings"][0]["id"] == "updates-security"
    lg = await sec.check_logins()
    assert [x["user"] for x in lg["recent"]] == ["alice"] and lg["failed_24h"] == 60 and lg["findings"][0]["severity"] == "high"
    fake_env(monkeypatch, {"journalctl": (1, "", "Hint: You are currently not seeing messages from other users")}, have_tools={"journalctl"})
    lg = await sec.check_logins()
    assert lg["failed_24h"] is None and "journal" in lg["failed_note"]
    fake_env(monkeypatch, {}, have_tools=set())
    assert (await sec.check_updates())["status"] == "unavailable"


async def test_disk_encryption(monkeypatch):
    fake_env(monkeypatch, {"lsblk": (0, LSBLK_PLAIN, "")})
    r = await sec.check_disk_encryption()
    assert r["root_encrypted"] is False and r["findings"][0]["id"] == "disk-unencrypted"
    fake_env(monkeypatch, {"lsblk": (0, LSBLK_LUKS, "")})
    r = await sec.check_disk_encryption()
    assert r["root_encrypted"] is True and r["findings"] == []
    fake_env(monkeypatch, {"lsblk": (0, "garbage", "")})
    assert (await sec.check_disk_encryption())["status"] == "unavailable"


async def test_network_ports(monkeypatch):
    cs = [conn("0.0.0.0", 23, pid=11), conn("127.0.0.1", 5432, pid=12), conn("::", 8080, pid=None), conn("10.0.0.2", 5555, "ESTABLISHED", 13, ("1.2.3.4", 443)), conn("0.0.0.0", 23, pid=11)]
    monkeypatch.setattr(sec.psutil, "net_connections", lambda kind="inet": cs)
    monkeypatch.setattr(sec, "_proc_name", lambda pid: {11: "telnetd", 12: "postgres", 13: "curl"}.get(pid))
    r = await sec.check_network()
    assert [p["port"] for p in r["ports"]] == [23, 8080, 5432]  # exposed first, de-duplicated
    assert r["ports"][0]["process"] == "telnetd" and r["ports"][2]["exposed"] is False
    assert r["restricted"] is True  # a pid we cannot see
    assert r["connections"][0]["remote"] == "1.2.3.4:443" and r["connections"][0]["process"] == "curl"
    assert r["findings"][0]["id"] == "port-23"

    def denied(kind="inet"):
        raise sec.psutil.AccessDenied()

    monkeypatch.setattr(sec.psutil, "net_connections", denied)
    r = await sec.check_network()
    assert r["ports"] == [] and r["restricted"] is True and r["status"] == "ok"


def test_ssh_checks(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    assert sec.check_ssh_sync() == {"status": "ok", "present": False, "findings": []}
    ssh = tmp_path / ".ssh"
    ssh.mkdir(mode=0o755)
    os.chmod(ssh, 0o755)
    (ssh / "id_ed25519").write_text("KEY")
    os.chmod(ssh / "id_ed25519", 0o644)
    (ssh / "id_ed25519.pub").write_text("pub")
    (ssh / "config").write_text("Host *\n  StrictHostKeyChecking no\n  ForwardAgent yes\n  # PasswordAuthentication yes\n")
    ids = {f["id"] for f in sec.check_ssh_sync()["findings"]}
    assert ids == {"ssh-dir-perms", "ssh-key-perms", "ssh-hostkey", "ssh-forwardagent"}
    os.chmod(ssh, 0o700)
    os.chmod(ssh / "id_ed25519", 0o600)
    (ssh / "config").write_text("Host *\n  StrictHostKeyChecking accept-new\n")
    assert sec.check_ssh_sync()["findings"] == []


def test_world_writable_bounded(tmp_path):
    (tmp_path / "ok.txt").write_text("x")
    os.chmod(tmp_path / "ok.txt", 0o644)
    bad = tmp_path / "bad.txt"
    bad.write_text("x")
    os.chmod(bad, 0o666)
    (tmp_path / "node_modules").mkdir()
    skipped = tmp_path / "node_modules" / "w.txt"
    skipped.write_text("x")
    os.chmod(skipped, 0o666)
    deep = tmp_path / "a" / "b" / "c" / "d" / "e"
    deep.mkdir(parents=True)
    (deep / "deep.txt").write_text("x")
    os.chmod(deep / "deep.txt", 0o666)
    link = tmp_path / "link"
    link.symlink_to(bad)
    r = sec.world_writable_sync(tmp_path)
    assert r["files"] == [str(bad)] and r["count"] == 1 and not r["truncated"]
    for i in range(30):
        (tmp_path / f"f{i}").write_text("")
    assert sec.world_writable_sync(tmp_path, max_files=10)["truncated"] is True
    ticks = iter(range(0, 1000))
    assert sec.world_writable_sync(tmp_path, max_seconds=3, clock=lambda: next(ticks))["truncated"] is True


def test_score_and_scan_endpoint(osd, monkeypatch):
    assert sec.score_of([]) == 100 and sec.grade_of(100) == "A"
    fs = [{"severity": "high"}, {"severity": "medium"}, {"severity": "low"}, {"severity": "info"}]
    assert sec.score_of(fs) == 100 - 15 - 8 - 3 and sec.score_of([{"severity": "critical"}] * 9) == 0 and sec.grade_of(0) == "F"
    fake_env(monkeypatch, {"ufw status": (0, "Status: inactive\n", ""), "apt list": (0, APT, ""), "lsblk": (0, LSBLK_PLAIN, "")})
    monkeypatch.setattr(sec.psutil, "net_connections", lambda kind="inet": [conn("0.0.0.0", 23, pid=1)])
    monkeypatch.setattr(sec, "_proc_name", lambda p: "telnetd")
    r = osd.client.get("/api/os/security/scan").json()
    ids = [f["id"] for f in r["findings"]]
    assert {"firewall-off", "updates-security", "disk-unencrypted", "port-23"} <= set(ids)
    assert r["score"] == sec.score_of(r["findings"]) and r["score"] < 100 and r["grade"] in "ABCDF"
    assert all(f["prompt"] and f["fix"] and f["explanation"] for f in r["findings"])
    assert r["findings"] == sorted(r["findings"], key=lambda f: ["critical", "high", "medium", "low", "info"].index(f["severity"]))
    assert r["checks"]["firewall"]["status"] == "ok" and r["firewall"]["active"] is False
    assert osd.client.get("/api/os/security/ports").json()["ports"][0]["port"] == 23


def test_scan_survives_a_crashing_check(osd, monkeypatch):
    async def boom():
        raise RuntimeError("kaboom")

    monkeypatch.setitem(sec.CHECKS, "updates", boom)
    fake_env(monkeypatch, {})
    r = osd.client.get("/api/os/security/scan").json()
    assert r["checks"]["updates"]["status"] == "unavailable" and "RuntimeError" in r["checks"]["updates"]["reason"]


DESKTOP = "[Desktop Entry]\nType=Application\nName=Dropbox\nExec=dropbox start\nComment=Sync\n\n[Desktop Action x]\nName=Other\n"


def _mk(home, name="dropbox.desktop", text=DESKTOP):
    d = home / ".config" / "autostart"
    d.mkdir(parents=True, exist_ok=True)
    (d / name).write_text(text)
    return d / name


def test_autostart_list_toggle_roundtrip(osd):
    c = osd.client
    p = _mk(osd.home)
    _mk(osd.home, "gnome.desktop", "[Desktop Entry]\nName=G\nExec=g\nX-GNOME-Autostart-enabled=false\n")
    os.chmod(p, 0o640)
    items = {e["id"]: e for e in c.get("/api/os/security/startup").json()["autostart"] if e["source"] == "user"}
    assert items["dropbox.desktop"]["enabled"] is True and items["gnome.desktop"]["enabled"] is False and items["dropbox.desktop"]["exec"] == "dropbox start"
    r = c.put("/api/os/security/startup/autostart/dropbox.desktop", json={"enabled": False})
    assert r.status_code == 200 and r.json()["enabled"] is False
    text = p.read_text()
    assert "Hidden=true" in text and "X-GNOME-Autostart-enabled=false" in text
    assert text.index("Hidden=true") < text.index("[Desktop Action x]")  # inserted inside [Desktop Entry]
    assert "Name=Dropbox" in text and "Exec=dropbox start" in text and "[Desktop Action x]" in text  # nothing else touched
    assert stat.S_IMODE(p.stat().st_mode) == 0o640 and not list(p.parent.glob(".autostart-*"))
    assert c.put("/api/os/security/startup/autostart/dropbox.desktop", json={"enabled": True}).json()["enabled"] is True
    assert p.read_text().count("Hidden=") == 1 and "Hidden=false" in p.read_text()
    assert c.put("/api/os/security/startup/autostart/gnome.desktop", json={"enabled": True}).json()["enabled"] is True


def test_autostart_rejects_bad_names_and_symlinks(osd, tmp_path):
    c = osd.client
    d = _mk(osd.home).parent
    assert c.put("/api/os/security/startup/autostart/..%2F..%2Fevil.desktop", json={"enabled": False}).status_code in (404, 422)
    assert c.put("/api/os/security/startup/autostart/notdesktop.txt", json={"enabled": False}).status_code == 422
    assert c.put("/api/os/security/startup/autostart/missing.desktop", json={"enabled": False}).status_code == 404
    outside = tmp_path / "outside.desktop"
    outside.write_text(DESKTOP)
    (d / "link.desktop").symlink_to(outside)
    assert c.put("/api/os/security/startup/autostart/link.desktop", json={"enabled": False}).status_code == 404
    assert outside.read_text() == DESKTOP


def test_set_autostart_appends_missing_keys_and_handles_trailing_group():
    import tempfile
    from pathlib import Path

    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / "a.desktop"
        p.write_text("[Desktop Entry]\nName=A\nExec=a")
        sec.set_autostart_enabled(p, False)
        assert p.read_text() == "[Desktop Entry]\nName=A\nExec=a\nHidden=true\nX-GNOME-Autostart-enabled=false\n"
        p.write_text("[Other]\nx=1\n")
        with pytest.raises(ValueError):
            sec.set_autostart_enabled(p, False)


async def test_user_services(monkeypatch):
    fake_env(monkeypatch, {"systemctl --user": (0, "pipewire.service enabled enabled\nfoo.timer enabled enabled\nsyncthing.service enabled enabled\n", "")})
    r = await sec.list_user_services()
    assert [s["name"] for s in r["services"]] == ["pipewire.service", "syncthing.service"]
    fake_env(monkeypatch, {"systemctl --user": (1, "", "Failed to connect to bus")})
    assert (await sec.list_user_services())["available"] is False
    fake_env(monkeypatch, {}, have_tools=set())
    assert (await sec.list_user_services())["available"] is False

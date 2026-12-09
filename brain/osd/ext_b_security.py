"""Security Center: read-only host checks with bounded subprocesses + Startup Manager.

Every check degrades gracefully (missing tool, no permission -> `status: "unavailable"` with the reason, never a 500).
Nothing here escalates privileges: if a check needs root we say so (no sudo). The only write in this module is the
Startup Manager flipping the `Hidden` / `X-GNOME-Autostart-enabled` keys of a user's own ~/.config/autostart/*.desktop
file (atomic replace). Fixes are never applied here: each finding carries an "ask the agent" prompt, and anything that
needs privilege goes through the normal agent + Tier-2 approval flow.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import stat
import tempfile
import time
from pathlib import Path
from typing import Any

import psutil
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from brain.osd.common import audit, have, kernel_of, run_cmd

logger = logging.getLogger("openagent.osd.security")
router = APIRouter()

CMD_TIMEOUT = 8.0
MAX_PORTS = 200
MAX_CONNS = 150
WALK_MAX_FILES = 20000
WALK_MAX_SECONDS = 4.0
WALK_MAX_DEPTH = 4
SEVERITY_COST = {"critical": 25, "high": 15, "medium": 8, "low": 3, "info": 0}
_SKIP_DIRS = {".cache", "node_modules", ".git", ".venv", "venv", "__pycache__", ".npm", ".cargo", ".rustup", "snap", ".local", ".mozilla", ".var", ".steam"}


def _home() -> Path:
    return Path(os.path.expanduser("~"))


def finding(fid: str, title: str, severity: str, category: str, explanation: str, fix: str, evidence: list[str] | None = None) -> dict[str, Any]:
    ev = f"\nDetails: {'; '.join((evidence or [])[:5])}" if evidence else ""
    return {
        "id": fid, "title": title, "severity": severity, "category": category, "explanation": explanation, "fix": fix, "evidence": (evidence or [])[:10],
        "prompt": f"Security finding on my computer: \"{title}\". {explanation}{ev}\nExplain the risk in plain language and propose the safest fix. "
        "Do not change anything yet: list the exact commands and ask me before running anything that needs administrator rights.",
    }  # fmt: skip


def unavailable(name: str, reason: str) -> dict[str, Any]:
    return {"status": "unavailable", "reason": reason, "name": name, "findings": []}


# --------------------------------------------------------------------------- network


def _proc_name(pid: int | None) -> str | None:
    if not pid:
        return None
    try:
        return psutil.Process(pid).name()
    except (psutil.Error, OSError):
        return None


def _conns() -> tuple[list[dict[str, Any]], list[dict[str, Any]], bool]:
    restricted = False
    try:
        cs = psutil.net_connections(kind="inet")
    except (psutil.AccessDenied, PermissionError, OSError):
        return [], [], True
    listening: dict[tuple[str, int, str], dict[str, Any]] = {}
    est: list[dict[str, Any]] = []
    for c in cs:
        if c.status == psutil.CONN_LISTEN and c.laddr:
            proto = "tcp6" if ":" in c.laddr.ip else "tcp"
            key = (c.laddr.ip, c.laddr.port, proto)
            if key not in listening:
                name = _proc_name(c.pid)
                restricted = restricted or (c.pid is None)
                listening[key] = {
                    "port": c.laddr.port, "address": c.laddr.ip, "proto": proto, "pid": c.pid, "process": name,
                    "exposed": c.laddr.ip in ("0.0.0.0", "::", ""),
                }  # fmt: skip
        elif c.status == psutil.CONN_ESTABLISHED and c.raddr:
            est.append({"local": f"{c.laddr.ip}:{c.laddr.port}", "remote": f"{c.raddr.ip}:{c.raddr.port}", "pid": c.pid, "process": _proc_name(c.pid)})
    ports = sorted(listening.values(), key=lambda p: (not p["exposed"], p["port"]))
    return ports[:MAX_PORTS], est[:MAX_CONNS], restricted


async def check_network() -> dict[str, Any]:
    ports, est, restricted = await asyncio.to_thread(_conns)
    findings = []
    risky = {23: "Telnet", 21: "FTP", 512: "rexec", 513: "rlogin", 514: "rsh", 445: "SMB", 139: "NetBIOS", 3389: "RDP", 5900: "VNC", 2375: "Docker (unencrypted API)", 6379: "Redis", 27017: "MongoDB", 9200: "Elasticsearch", 11211: "Memcached"}
    for p in ports:
        if p["exposed"] and p["port"] in risky:
            findings.append(finding(f"port-{p['port']}", f"{risky[p['port']]} is listening on all network interfaces (port {p['port']})", "high", "network",
                f"Process {p['process'] or 'unknown'} accepts connections from other machines on port {p['port']}.",
                f"Stop the service if you do not need it, or bind it to 127.0.0.1 / block port {p['port']} in the firewall.", [f"{p['address']}:{p['port']}"]))
    exposed = [p for p in ports if p["exposed"] and p["port"] not in risky]
    if len(exposed) > 8:
        findings.append(finding("many-exposed-ports", f"{len(exposed)} services listen on all network interfaces", "low", "network",
            "Each reachable service is extra attack surface.", "Review the ports table and bind services you only use locally to 127.0.0.1.", [f"{p['port']}/{p['process']}" for p in exposed[:8]]))
    return {"status": "ok", "ports": ports, "connections": est, "restricted": restricted, "findings": findings}


# --------------------------------------------------------------------------- firewall


async def check_firewall() -> dict[str, Any]:
    info: dict[str, Any] = {"tool": None, "active": None, "needs_root": False, "detail": ""}

    async def active(unit: str) -> bool | None:
        if not have("systemctl"):
            return None
        rc, out, _ = await run_cmd("systemctl", "is-active", unit, timeout=3)
        return out.strip() == "active" if rc in (0, 3) else None

    if have("ufw"):
        info["tool"] = "ufw"
        rc, out, err = await run_cmd("ufw", "status", timeout=CMD_TIMEOUT)
        text = out + err
        if rc == 0 and "Status:" in out:
            info["active"] = "Status: active" in out
            info["detail"] = out.strip().splitlines()[0]
        elif "root" in text.lower() or rc in (1, 126):
            info["needs_root"] = True
            info["active"] = await active("ufw")
            info["detail"] = "ufw status needs administrator rights; service state used instead"
    if info["tool"] is None and have("firewall-cmd"):
        info["tool"] = "firewalld"
        rc, out, _ = await run_cmd("firewall-cmd", "--state", timeout=CMD_TIMEOUT)
        info["active"] = out.strip() == "running" if rc in (0, 252) else await active("firewalld")
        info["detail"] = out.strip()
    if info["tool"] is None and have("nft"):
        info["tool"] = "nftables"
        rc, out, err = await run_cmd("nft", "list", "ruleset", timeout=CMD_TIMEOUT)
        if rc == 0:
            info["active"] = "chain" in out
            info["detail"] = f"{out.count('chain ')} chain(s)"
        else:
            info["needs_root"] = "permitted" in err.lower() or "root" in err.lower() or rc in (1, 126)
            info["active"] = await active("nftables")
            info["detail"] = "nft needs administrator rights" if info["needs_root"] else err.strip()[:100]
    findings = []
    if info["tool"] is None:
        findings.append(finding("firewall-none", "No firewall tool found", "medium", "firewall", "Neither ufw, firewalld nor nftables is installed, so incoming connections are not filtered.",
                                "Install and enable a firewall, for example: sudo apt install ufw && sudo ufw enable (needs administrator rights)."))
        return {"status": "ok", **info, "findings": findings}
    if info["active"] is False:
        findings.append(finding("firewall-off", f"The firewall ({info['tool']}) is not active", "high", "firewall", "Incoming connections to listening services are not filtered.",
                                "Enable it, e.g. sudo ufw enable (needs administrator rights)."))
    elif info["active"] is None:
        findings.append(finding("firewall-unknown", "Could not determine firewall status", "info", "firewall", "Reading the firewall state needs administrator rights on this system.",
                                "Run the status command yourself with sudo, for example: sudo ufw status."))
    return {"status": "ok", **info, "findings": findings}


# --------------------------------------------------------------------------- updates / logins


async def check_updates() -> dict[str, Any]:
    if not have("apt"):
        return unavailable("updates", "apt is not available on this system")
    rc, out, _ = await run_cmd("apt", "list", "--upgradable", timeout=15)
    if rc != 0:
        return unavailable("updates", "could not read the apt package list")
    lines = [ln for ln in out.splitlines() if "/" in ln and "upgradable" in ln]
    sec = [ln for ln in lines if "-security" in ln]
    findings = []
    if sec:
        findings.append(finding("updates-security", f"{len(sec)} security update(s) pending", "high" if len(sec) >= 5 else "medium", "updates",
                                "Security updates fix known vulnerabilities that attackers can exploit.", "Install them: sudo apt update && sudo apt upgrade (needs administrator rights).", [ln.split("/")[0] for ln in sec[:8]]))
    elif len(lines) >= 20:
        findings.append(finding("updates-many", f"{len(lines)} package updates pending", "low", "updates", "Outdated packages may contain known bugs.", "Run: sudo apt update && sudo apt upgrade.", [ln.split("/")[0] for ln in lines[:8]]))
    return {"status": "ok", "pending": len(lines), "security": len(sec), "packages": [ln.split("/")[0] for ln in lines[:50]], "findings": findings}


async def check_logins() -> dict[str, Any]:
    res: dict[str, Any] = {"status": "ok", "recent": [], "failed_24h": None, "findings": []}
    if have("last"):
        rc, out, _ = await run_cmd("last", "-n", "10", "-w", timeout=CMD_TIMEOUT)
        if rc == 0:
            for ln in out.splitlines():
                if not ln.strip() or ln.startswith(("wtmp", "btmp", "reboot")):
                    continue
                p = ln.split(None, 3)
                if len(p) >= 3:
                    res["recent"].append({"user": p[0], "tty": p[1], "line": ln.strip()[:160]})
    else:
        res["status"] = "unavailable"
        res["reason"] = "the `last` command is not available"
    if have("journalctl"):
        rc, out, err = await run_cmd("journalctl", "--no-pager", "-q", "--since", "24 hours ago", "-n", "5000", "_COMM=sshd", timeout=CMD_TIMEOUT)
        if rc == 0 and "not seeing messages" not in err.lower():
            n = sum(1 for ln in out.splitlines() if "Failed password" in ln or "authentication failure" in ln or "Invalid user" in ln)
            res["failed_24h"] = n
            if n >= 50:
                res["findings"].append(finding("failed-logins", f"{n} failed SSH logins in the last 24 hours", "high", "logins", "Someone is probably guessing passwords against SSH.",
                                               "Disable password logins, use SSH keys, and consider fail2ban."))
            elif n >= 10:
                res["findings"].append(finding("failed-logins", f"{n} failed SSH logins in the last 24 hours", "medium", "logins", "Repeated failed logins can indicate password guessing.", "Use SSH keys only and consider fail2ban."))
        else:
            res["failed_note"] = "the system journal is not readable by this user (add the user to the systemd-journal group)"
    return res


# --------------------------------------------------------------------------- disk encryption, ssh, files


def _lsblk_encrypted(data: dict[str, Any]) -> tuple[bool | None, bool]:
    luks_present = False
    root_enc: bool | None = None

    def walk(node: dict[str, Any], under_crypt: bool) -> None:
        nonlocal luks_present, root_enc
        is_crypt = node.get("type") == "crypt" or node.get("fstype") == "crypto_LUKS"
        luks_present = luks_present or is_crypt
        mps = node.get("mountpoints") or [node.get("mountpoint")]
        if "/" in [m for m in mps if m]:
            root_enc = bool(under_crypt or node.get("type") == "crypt")
        for ch in node.get("children") or []:
            walk(ch, under_crypt or is_crypt)

    for dev in data.get("blockdevices", []):
        walk(dev, False)
    return root_enc, luks_present


async def check_disk_encryption() -> dict[str, Any]:
    if not have("lsblk"):
        return unavailable("disk_encryption", "lsblk is not available")
    rc, out, _ = await run_cmd("lsblk", "-J", "-o", "NAME,TYPE,FSTYPE,MOUNTPOINTS", timeout=CMD_TIMEOUT)
    if rc != 0:
        rc, out, _ = await run_cmd("lsblk", "-J", "-o", "NAME,TYPE,FSTYPE,MOUNTPOINT", timeout=CMD_TIMEOUT)
    try:
        data = json.loads(out)
    except ValueError:
        return unavailable("disk_encryption", "could not read block devices")
    root_enc, luks = _lsblk_encrypted(data)
    findings = []
    if root_enc is False:
        findings.append(finding("disk-unencrypted", "The system disk is not encrypted (no LUKS)", "medium", "disk", "If the computer is lost or stolen, anyone can read the files by removing the drive.",
                                "Encrypting an existing install needs a reinstall or advanced steps; for sensitive folders consider an encrypted home (fscrypt/gocryptfs) or the Password Vault."))
    return {"status": "ok", "root_encrypted": root_enc, "luks_present": luks, "findings": findings}


_SSH_BAD = [
    (re.compile(r"^\s*StrictHostKeyChecking\s+(no|off)\b", re.I | re.M), "ssh-hostkey", "SSH host key checking is disabled", "medium", "Connections can be silently redirected to an impostor server (man-in-the-middle).", "Remove `StrictHostKeyChecking no` or use `accept-new`."),
    (re.compile(r"^\s*UserKnownHostsFile\s+/dev/null\b", re.I | re.M), "ssh-knownhosts", "SSH known-hosts file is discarded", "low", "Server identities are never remembered, so changed keys go unnoticed.", "Remove `UserKnownHostsFile /dev/null` for real hosts."),
    (re.compile(r"^\s*ForwardAgent\s+yes\b", re.I | re.M), "ssh-forwardagent", "SSH agent forwarding is enabled", "low", "A compromised remote host could use your SSH keys while you are connected.", "Enable ForwardAgent only for hosts you fully trust (or use ProxyJump)."),
    (re.compile(r"^\s*PasswordAuthentication\s+yes\b", re.I | re.M), "ssh-password", "SSH password authentication is enabled in your client config", "low", "Passwords are weaker than keys.", "Prefer key-based login: `PasswordAuthentication no`."),
    (re.compile(r"^\s*PermitRootLogin\s+yes\b", re.I | re.M), "ssh-rootlogin", "PermitRootLogin yes found in your SSH config", "high", "Direct root logins over SSH are a prime brute-force target.", "Set `PermitRootLogin no` (or `prohibit-password`)."),
]


def check_ssh_sync() -> dict[str, Any]:
    ssh = _home() / ".ssh"
    findings: list[dict[str, Any]] = []
    if not ssh.is_dir():
        return {"status": "ok", "present": False, "findings": []}
    try:
        mode = stat.S_IMODE(ssh.stat().st_mode)
        if mode & 0o077:
            findings.append(finding("ssh-dir-perms", "~/.ssh is accessible by other users", "medium", "ssh", f"Directory permissions are {oct(mode)}; they should be 700.", "Run: chmod 700 ~/.ssh", [oct(mode)]))
    except OSError:
        pass
    loose = []
    for f in ssh.glob("id_*"):
        if f.suffix == ".pub" or not f.is_file():
            continue
        try:
            if stat.S_IMODE(f.stat().st_mode) & 0o077:
                loose.append(f.name)
        except OSError:
            continue
    if loose:
        findings.append(finding("ssh-key-perms", "Private SSH key(s) readable by other users", "high", "ssh", "OpenSSH refuses such keys and other users on this machine could copy them.", "Run: chmod 600 ~/.ssh/" + " ~/.ssh/".join(loose), loose))
    cfg = ssh / "config"
    try:
        text = cfg.read_text(errors="replace")[:200_000] if cfg.is_file() else ""
    except OSError:
        text = ""
    for rx, fid, title, sev, why, fix in _SSH_BAD:
        if rx.search(text):
            findings.append(finding(fid, title, sev, "ssh", why, fix))
    return {"status": "ok", "present": True, "config_present": bool(text), "findings": findings}


async def check_ssh() -> dict[str, Any]:
    return await asyncio.to_thread(check_ssh_sync)


def world_writable_sync(root: Path, max_files: int = WALK_MAX_FILES, max_seconds: float = WALK_MAX_SECONDS, max_depth: int = WALK_MAX_DEPTH, clock: Any = time.monotonic) -> dict[str, Any]:
    start, seen, hits, truncated = clock(), 0, [], False
    for dirpath, dirs, files in os.walk(root, followlinks=False):
        depth = len(Path(dirpath).relative_to(root).parts)
        dirs[:] = [d for d in dirs if d not in _SKIP_DIRS and depth < max_depth and not os.path.islink(os.path.join(dirpath, d))]
        for name in files:
            seen += 1
            if seen > max_files or clock() - start > max_seconds:
                truncated = True
                break
            p = os.path.join(dirpath, name)
            try:
                st = os.lstat(p)
            except OSError:
                continue
            if stat.S_ISREG(st.st_mode) and st.st_mode & 0o002:
                hits.append(p)
        if truncated:
            break
    return {"files": hits[:50], "count": len(hits), "scanned": min(seen, max_files), "truncated": truncated}


async def check_world_writable() -> dict[str, Any]:
    res = await asyncio.to_thread(world_writable_sync, _home())
    findings = []
    if res["count"]:
        findings.append(finding("world-writable", f"{res['count']} world-writable file(s) in your home folder", "medium" if res["count"] > 5 else "low", "files",
                                "Any user or program on this computer can modify these files.", "Remove the write bit for others: chmod o-w <file>.", res["files"][:5]))
    return {"status": "ok", **res, "findings": findings}


# --------------------------------------------------------------------------- scan


CHECKS = {
    "network": check_network, "firewall": check_firewall, "updates": check_updates, "logins": check_logins,
    "disk_encryption": check_disk_encryption, "ssh": check_ssh, "files": check_world_writable,
}  # fmt: skip


def score_of(findings: list[dict[str, Any]]) -> int:
    return max(0, 100 - sum(SEVERITY_COST.get(f["severity"], 0) for f in findings))


def grade_of(score: int) -> str:
    return "A" if score >= 90 else "B" if score >= 75 else "C" if score >= 60 else "D" if score >= 40 else "F"


async def run_scan() -> dict[str, Any]:
    t0 = time.monotonic()
    names = list(CHECKS)

    async def safe(name: str) -> dict[str, Any]:
        try:
            return await asyncio.wait_for(CHECKS[name](), timeout=30)
        except Exception as exc:
            logger.warning("security check %s failed: %s", name, exc)
            return unavailable(name, f"check failed: {type(exc).__name__}")

    results = dict(zip(names, await asyncio.gather(*(safe(n) for n in names)), strict=True))
    findings = [f for r in results.values() for f in r.get("findings", [])]
    order = {"critical": 0, "high": 1, "medium": 2, "low": 3, "info": 4}
    findings.sort(key=lambda f: order.get(f["severity"], 9))
    score = score_of(findings)
    return {
        "score": score, "grade": grade_of(score), "findings": findings, "took_ms": int((time.monotonic() - t0) * 1000), "generated_at": time.time(),
        "checks": {n: {"status": r.get("status", "ok"), "reason": r.get("reason", ""), "findings": len(r.get("findings", []))} for n, r in results.items()},
        "ports": results["network"].get("ports", []), "connections": results["network"].get("connections", []), "ports_restricted": results["network"].get("restricted", False),
        "firewall": {k: results["firewall"].get(k) for k in ("tool", "active", "needs_root", "detail")},
        "updates": {k: results["updates"].get(k) for k in ("pending", "security", "status", "reason")},
        "logins": {k: results["logins"].get(k) for k in ("recent", "failed_24h", "failed_note")},
        "disk_encryption": {k: results["disk_encryption"].get(k) for k in ("root_encrypted", "luks_present", "status", "reason")},
        "world_writable": {k: results["files"].get(k) for k in ("count", "files", "scanned", "truncated")},
    }  # fmt: skip


@router.get("/security/scan")
async def scan() -> dict[str, Any]:
    return await run_scan()


@router.get("/security/ports")
async def ports() -> dict[str, Any]:
    r = await check_network()
    return {"ports": r["ports"], "connections": r["connections"], "restricted": r["restricted"]}


@router.get("/security/process/{pid}")
async def process_info(pid: int) -> dict[str, Any]:
    def go() -> dict[str, Any]:
        try:
            p = psutil.Process(pid)
            with p.oneshot():
                return {
                    "pid": pid, "name": p.name(), "user": p.username(), "started": p.create_time(), "cmdline": " ".join(p.cmdline())[:400],
                    "exe": (p.exe() if _safe(p.exe) else None), "cpu": p.cpu_percent(None), "mem_mb": round(p.memory_info().rss / 1048576, 1),
                }  # fmt: skip
        except psutil.NoSuchProcess:
            raise HTTPException(404, "Process not found") from None
        except psutil.AccessDenied:
            raise HTTPException(403, "Not permitted to inspect this process") from None

    return await asyncio.to_thread(go)


def _safe(fn: Any) -> bool:
    try:
        fn()
        return True
    except Exception:
        return False


# --------------------------------------------------------------------------- startup manager


_FN = re.compile(r"^[A-Za-z0-9_.@+\-]{1,150}\.desktop$")


def _parse_desktop(text: str) -> dict[str, str]:
    d: dict[str, str] = {}
    in_entry = False
    for ln in text.splitlines():
        s = ln.strip()
        if s.startswith("["):
            in_entry = s == "[Desktop Entry]"
            continue
        if in_entry and "=" in s and not s.startswith("#"):
            k, _, v = s.partition("=")
            d.setdefault(k.strip(), v.strip())
    return d


def _entry(path: Path, source: str, editable: bool) -> dict[str, Any] | None:
    try:
        text = path.read_text(errors="replace")[:20000]
    except OSError:
        return None
    d = _parse_desktop(text)
    hidden = d.get("Hidden", "false").lower() == "true"
    gnome_off = d.get("X-GNOME-Autostart-enabled", "true").lower() == "false"
    return {
        "id": path.name, "name": d.get("Name") or path.stem, "comment": d.get("Comment", ""), "exec": d.get("Exec", "")[:300],
        "enabled": not (hidden or gnome_off), "source": source, "editable": editable, "path": str(path),
    }  # fmt: skip


def set_autostart_enabled(path: Path, enabled: bool) -> None:
    """Atomically rewrite `path`, changing only Hidden and X-GNOME-Autostart-enabled in [Desktop Entry]."""
    text = path.read_text(errors="replace")
    want = {"Hidden": "false" if enabled else "true", "X-GNOME-Autostart-enabled": "true" if enabled else "false"}
    lines = text.splitlines()
    start = next((i for i, ln in enumerate(lines) if ln.strip() == "[Desktop Entry]"), None)
    if start is None:
        raise ValueError("not a desktop entry")
    end = next((i for i in range(start + 1, len(lines)) if lines[i].strip().startswith("[")), len(lines))
    ins = end
    while ins > start + 1 and not lines[ins - 1].strip():
        ins -= 1
    for k, v in want.items():
        idx = next((i for i in range(start + 1, end) if lines[i].partition("=")[0].strip() == k and not lines[i].lstrip().startswith("#")), None)
        if idx is not None:
            lines[idx] = f"{k}={v}"
        else:
            lines.insert(ins, f"{k}={v}")
            ins += 1
            end += 1
    new = "\n".join(lines) + "\n"
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=".autostart-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w") as f:
            f.write(new)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, stat.S_IMODE(path.stat().st_mode))
        os.replace(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


class StartupBody(BaseModel):
    enabled: bool


def _user_autostart() -> Path:
    return _home() / ".config" / "autostart"


async def list_user_services() -> dict[str, Any]:
    if not have("systemctl"):
        return {"available": False, "services": [], "reason": "systemctl is not available"}
    rc, out, err = await run_cmd("systemctl", "--user", "list-unit-files", "--type=service", "--state=enabled", "--no-legend", "--no-pager", timeout=CMD_TIMEOUT)
    if rc != 0:
        return {"available": False, "services": [], "reason": (err.strip() or "user systemd is not running")[:120]}
    svcs = []
    for ln in out.splitlines():
        p = ln.split()
        if p and p[0].endswith(".service"):
            svcs.append({"name": p[0], "state": p[1] if len(p) > 1 else "enabled"})
    return {"available": True, "services": svcs}


@router.get("/security/startup")
async def startup() -> dict[str, Any]:
    def go() -> list[dict[str, Any]]:
        res: list[dict[str, Any]] = []
        seen: set[str] = set()
        for d, src, ed in ((_user_autostart(), "user", True), (Path("/etc/xdg/autostart"), "system", False)):
            try:
                files = sorted(d.glob("*.desktop"))[:300]
            except OSError:
                files = []
            for f in files:
                if f.name in seen or not f.is_file():
                    continue
                e = _entry(f, src, ed)
                if e:
                    seen.add(f.name)
                    res.append(e)
        return res

    return {"autostart": await asyncio.to_thread(go), "user_services": await list_user_services()}


@router.put("/security/startup/autostart/{filename}")
async def set_startup(filename: str, body: StartupBody, request: Request) -> dict[str, Any]:
    if not _FN.match(filename):
        raise HTTPException(422, "Invalid autostart entry name")
    base = _user_autostart()
    path = base / filename
    if path.is_symlink() or not path.is_file() or path.resolve().parent != base.resolve():
        raise HTTPException(404, "Autostart entry not found (only entries in ~/.config/autostart can be changed)")
    try:
        await asyncio.to_thread(set_autostart_enabled, path, body.enabled)
    except (OSError, ValueError) as exc:
        raise HTTPException(500, f"Could not update the entry: {exc}") from None
    await audit(kernel_of(request), "os.startup_entry", "executed", f"{filename} -> {'enabled' if body.enabled else 'disabled'}", {"entry": filename}, tier=1)
    return _entry(path, "user", True) or {"id": filename, "enabled": body.enabled}  # type: ignore[return-value]

"""productivity_dev_mcp — Local Git, Docker, IMAP/SMTP email, ICS calendar & CSV/JSON/SQLite tools."""

from __future__ import annotations

import csv
import email
import imaplib
import json
import os
import shutil
import smtplib
import sqlite3
import subprocess
from datetime import UTC, datetime
from email.message import EmailMessage
from pathlib import Path
from typing import Any
from uuid import uuid4

from icalendar import Calendar, Event
from mcp.server.mcpserver import MCPServer

mcp = MCPServer("productivity_dev_mcp")

_WORKSPACE = Path(os.environ.get("OPENAGENT_WORKSPACE", "./workspace")).expanduser().resolve()
_WORKSPACE.mkdir(parents=True, exist_ok=True)
_DEFAULT_ICS = _WORKSPACE / "openagent_calendar.ics"


def _run_cmd(cmd: list[str], cwd: str | None = None, timeout: int = 20) -> dict[str, Any]:
    proc = subprocess.run(
        cmd,
        cwd=cwd or str(_WORKSPACE),
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    return {
        "exit_code": proc.returncode,
        "stdout": proc.stdout[:16000],
        "stderr": proc.stderr[:8000],
    }


@mcp.tool()
def git_status(repo_path: str = ".") -> str:
    """Return git status --short --branch for a local repository."""
    target = Path(repo_path).expanduser().resolve()
    return json.dumps(_run_cmd(["git", "status", "--short", "--branch"], cwd=str(target)))


@mcp.tool()
def git_diff(repo_path: str = ".", staged: bool = False) -> str:
    """Return git diff for a local repository."""
    target = Path(repo_path).expanduser().resolve()
    cmd = ["git", "diff", "--cached"] if staged else ["git", "diff"]
    return json.dumps(_run_cmd(cmd, cwd=str(target)))


@mcp.tool()
def git_commit(repo_path: str, message: str) -> str:
    """Stage all changes and commit in a local git repository."""
    target = Path(repo_path).expanduser().resolve()
    add_res = _run_cmd(["git", "add", "-A"], cwd=str(target))
    if add_res["exit_code"] != 0:
        return json.dumps(add_res)
    return json.dumps(_run_cmd(["git", "commit", "-m", message], cwd=str(target)))


@mcp.tool()
def git_push(repo_path: str, remote: str = "origin", branch: str = "") -> str:
    """Push commits to remote (Tier-2 human approval enforced by SafetyGate)."""
    target = Path(repo_path).expanduser().resolve()
    cmd = ["git", "push", remote] + ([branch] if branch else [])
    return json.dumps(_run_cmd(cmd, cwd=str(target)))


@mcp.tool()
def docker_ps(all_containers: bool = False) -> str:
    """List local Docker containers."""
    if not shutil.which("docker"):
        return json.dumps({"error": "docker CLI not found"})
    cmd = ["docker", "ps", "--format", "json"]
    if all_containers:
        cmd.append("-a")
    return json.dumps(_run_cmd(cmd))


@mcp.tool()
def docker_control(action: str, container: str) -> str:
    """Control a Docker container: action in ('start', 'stop', 'restart', 'logs')."""
    if action not in ("start", "stop", "restart", "logs"):
        return json.dumps({"error": f"Unsupported docker action: {action}"})
    if not shutil.which("docker"):
        return json.dumps({"error": "docker CLI not found"})
    cmd = ["docker", action, "--tail", "50", container] if action == "logs" else ["docker", action, container]
    return json.dumps(_run_cmd(cmd))


@mcp.tool()
def list_emails(limit: int = 10, folder: str = "INBOX") -> str:
    """Fetch recent email headers via local .env IMAP configuration."""
    host = os.environ.get("IMAP_HOST", "")
    port = int(os.environ.get("IMAP_PORT", "993"))
    user = os.environ.get("EMAIL_USER", "")
    password = os.environ.get("EMAIL_PASSWORD", "")
    if not (host and user and password):
        return json.dumps({"error": "IMAP_HOST, EMAIL_USER, and EMAIL_PASSWORD must be configured in .env"})

    with imaplib.IMAP4_SSL(host, port) as mail:
        mail.login(user, password)
        mail.select(folder, readonly=True)
        _, data = mail.search(None, "ALL")
        ids = (data[0] or b"").split()[-limit:]
        emails = []
        for eid in reversed(ids):
            _, msg_data = mail.fetch(eid, "(BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)])")
            raw_hdr = msg_data[0][1] if msg_data and msg_data[0] else b""
            parsed = email.message_from_bytes(raw_hdr)
            emails.append(
                {
                    "id": eid.decode(),
                    "from": parsed.get("From", ""),
                    "subject": parsed.get("Subject", ""),
                    "date": parsed.get("Date", ""),
                }
            )
    return json.dumps({"folder": folder, "count": len(emails), "emails": emails})


@mcp.tool()
def send_email(to: str, subject: str, body: str) -> str:
    """Send an email via local .env SMTP configuration (Tier-2 approval required)."""
    host = os.environ.get("SMTP_HOST", "")
    port = int(os.environ.get("SMTP_PORT", "587"))
    user = os.environ.get("EMAIL_USER", "")
    password = os.environ.get("EMAIL_PASSWORD", "")
    if not (host and user and password):
        return json.dumps({"error": "SMTP_HOST, EMAIL_USER, and EMAIL_PASSWORD must be configured in .env"})

    msg = EmailMessage()
    msg["From"] = user
    msg["To"] = to
    msg["Subject"] = subject
    msg.set_content(body)

    with smtplib.SMTP(host, port, timeout=15) as smtp:
        smtp.starttls()
        smtp.login(user, password)
        smtp.send_message(msg)
    return json.dumps({"status": "sent", "to": to, "subject": subject})


@mcp.tool()
def add_calendar_event(
    title: str,
    start_iso: str,
    end_iso: str,
    description: str = "",
    ics_path: str | None = None,
) -> str:
    """Add an event to a local ICS calendar file."""
    target = Path(ics_path).expanduser().resolve() if ics_path else _DEFAULT_ICS
    if target.exists():
        cal = Calendar.from_ical(target.read_bytes())
    else:
        cal = Calendar()
        cal.add("prodid", "-//OpenAgentOS//Calendar//EN")
        cal.add("version", "2.0")

    ev = Event()
    ev.add("uid", str(uuid4()))
    ev.add("summary", title)
    ev.add("dtstart", datetime.fromisoformat(start_iso))
    ev.add("dtend", datetime.fromisoformat(end_iso))
    if description:
        ev.add("description", description)
    ev.add("dtstamp", datetime.now(UTC))
    cal.add_component(ev)

    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(cal.to_ical())
    return json.dumps({"status": "added", "title": title, "ics_path": str(target)})


@mcp.tool()
def list_calendar_events(ics_path: str | None = None) -> str:
    """List events from a local ICS calendar file."""
    target = Path(ics_path).expanduser().resolve() if ics_path else _DEFAULT_ICS
    if not target.exists():
        return json.dumps({"events": [], "ics_path": str(target)})
    cal = Calendar.from_ical(target.read_bytes())
    events = []
    for comp in cal.walk():
        if comp.name == "VEVENT":
            events.append(
                {
                    "summary": str(comp.get("summary", "")),
                    "start": str(comp.decoded("dtstart")),
                    "end": str(comp.decoded("dtend")) if comp.get("dtend") else "",
                    "description": str(comp.get("description", "")),
                }
            )
    return json.dumps({"ics_path": str(target), "events": events})


@mcp.tool()
def transform_data(input_path: str, output_format: str = "json", output_path: str | None = None) -> str:
    """Convert local CSV <-> JSON or export a SQLite table to JSON/CSV."""
    src = Path(input_path).expanduser()
    if not src.is_absolute():
        src = (_WORKSPACE / src).resolve()
    if not src.exists():
        return json.dumps({"error": f"Input file not found: {src}"})

    records: list[dict[str, Any]] = []
    suffix = src.suffix.lower()
    if suffix == ".csv":
        with src.open("r", encoding="utf-8", newline="") as fh:
            records = list(csv.DictReader(fh))
    elif suffix == ".json":
        loaded = json.loads(src.read_text(encoding="utf-8"))
        records = loaded if isinstance(loaded, list) else [loaded]
    elif suffix in (".db", ".sqlite", ".sqlite3"):
        conn = sqlite3.connect(str(src))
        conn.row_factory = sqlite3.Row
        tbl = conn.execute("SELECT name FROM sqlite_master WHERE type='table' LIMIT 1").fetchone()
        if tbl:
            rows = conn.execute(f"SELECT * FROM {tbl['name']} LIMIT 500").fetchall()
            records = [dict(r) for r in rows]
        conn.close()
    else:
        return json.dumps({"error": f"Unsupported input format: {suffix}"})

    dest = Path(output_path).expanduser().resolve() if output_path else src.with_suffix(f".{output_format}")
    if output_format == "json":
        dest.write_text(json.dumps(records, indent=2), encoding="utf-8")
    elif output_format == "csv":
        fieldnames = list(records[0].keys()) if records else []
        with dest.open("w", encoding="utf-8", newline="") as fh:
            writer = csv.DictWriter(fh, fieldnames=fieldnames)
            writer.writeheader()
            writer.writerows(records)
    else:
        return json.dumps({"error": f"Unsupported output_format: {output_format}"})

    return json.dumps({"status": "converted", "records": len(records), "output_path": str(dest)})


if __name__ == "__main__":
    mcp.run(transport="stdio")

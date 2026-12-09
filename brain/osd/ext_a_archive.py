"""Archive manager: list / extract / create zip, tar, tar.gz, tar.bz2, tar.xz inside the allowed roots.

Security model (see tests/unit/test_ext_a_archive.py):
  * every member name is validated (no absolute paths, no `..`, no NUL, no drive letters / backslash tricks)
  * the final target's real parent must stay inside the chosen destination (symlink-escape check)
  * symlinks, hardlinks, devices and fifos in archives are never created (reported as skipped)
  * decompression bombs: caps on file count, total uncompressed bytes, compression ratio, and the *actual*
    number of bytes written (headers are not trusted)
  * files are opened with O_NOFOLLOW; existing files are only replaced when `overwrite` is true
"""

from __future__ import annotations

import asyncio
import os
import posixpath
import stat as statmod
import tarfile
import threading
import time
import uuid
import zipfile
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from brain.osd import fs
from brain.osd.common import audit, emit, kernel_of

router = APIRouter()

MAX_FILES = 20_000
MAX_TOTAL = 4 * 1024**3
MAX_RATIO = 200.0
RATIO_MIN_BYTES = 64 * 1024 * 1024  # ratio only matters once the output is big
MAX_LIST = 5000
CHUNK = 1024 * 1024

FORMATS = {"zip": ".zip", "tar": ".tar", "tar.gz": ".tar.gz", "tar.bz2": ".tar.bz2", "tar.xz": ".tar.xz"}
_EXT_KIND = [(".tar.gz", "tar"), (".tgz", "tar"), (".tar.bz2", "tar"), (".tbz2", "tar"), (".tar.xz", "tar"), (".txz", "tar"),
             (".tar", "tar"), (".zip", "zip")]  # fmt: skip


class ArchiveError(Exception):
    def __init__(self, msg: str, status: int = 400) -> None:
        super().__init__(msg)
        self.status = status


def kind_of(path: str) -> str:
    low = path.lower()
    for ext, kind in _EXT_KIND:
        if low.endswith(ext):
            return kind
    raise ArchiveError("Unsupported archive type (zip, tar, tar.gz, tar.bz2, tar.xz)", 415)


def safe_member(name: str) -> str | None:
    """Normalised relative POSIX path for an archive member, or None when it is unsafe."""
    if not name or "\x00" in name:
        return None
    n = name.replace("\\", "/")
    if n.startswith("/") or (len(n) > 1 and n[1] == ":") or n.startswith("~"):
        return None
    parts = [p for p in n.split("/") if p not in ("", ".")]
    if not parts or any(p == ".." for p in parts):
        return None
    return "/".join(parts)


# --------------------------------------------------------------------------- jobs

_jobs: dict[str, dict[str, Any]] = {}
_jobs_lock = threading.Lock()


def _new_job(kind: str) -> dict[str, Any]:
    job = {"id": uuid.uuid4().hex[:12], "kind": kind, "state": "running", "done": 0, "total": 0, "message": "", "result": None,
           "cancel": False, "created": time.time()}  # fmt: skip
    with _jobs_lock:
        _jobs[job["id"]] = job
        for jid in sorted(_jobs, key=lambda k: _jobs[k]["created"])[:-50]:
            if _jobs[jid]["state"] != "running":
                _jobs.pop(jid, None)
    return job


def _pub(job: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in job.items() if k != "cancel"} | {"cancelled": job["cancel"]}


def _check_cancel(job: dict[str, Any]) -> None:
    if job["cancel"]:
        raise ArchiveError("Cancelled", 499)


# --------------------------------------------------------------------------- reading


def list_entries(real: str, password: str | None = None) -> list[dict[str, Any]]:
    """Entries with safety flags. Raises ArchiveError for bombs."""
    kind = kind_of(real)
    out: list[dict[str, Any]] = []
    total = 0
    if kind == "zip":
        try:
            zf = zipfile.ZipFile(real)
        except (zipfile.BadZipFile, OSError) as exc:
            raise ArchiveError(f"Not a valid zip file: {exc}", 422) from None
        with zf:
            infos = zf.infolist()
            if len(infos) > MAX_FILES:
                raise ArchiveError(f"Archive has too many entries (> {MAX_FILES})", 413)
            for i in infos:
                mode = (i.external_attr >> 16) & 0xFFFF
                link = statmod.S_ISLNK(mode)
                special = bool(statmod.S_IFMT(mode)) and not (statmod.S_ISREG(mode) or statmod.S_ISDIR(mode) or link)
                total += i.file_size
                out.append({"name": i.filename, "safe": safe_member(i.filename), "size": i.file_size, "csize": i.compress_size,
                            "dir": i.is_dir(), "mtime": time.mktime(i.date_time + (0, 0, -1)) if i.date_time[0] >= 1980 else 0,
                            "link": link, "special": special, "encrypted": bool(i.flag_bits & 1)})  # fmt: skip
    else:
        try:
            tf = tarfile.open(real, "r:*")
        except (tarfile.TarError, OSError, EOFError) as exc:
            raise ArchiveError(f"Not a valid tar archive: {exc}", 422) from None
        with tf:
            try:
                for m in tf:
                    if len(out) >= MAX_FILES:
                        raise ArchiveError(f"Archive has too many entries (> {MAX_FILES})", 413)
                    total += max(m.size, 0) if m.isreg() else 0
                    if total > MAX_TOTAL:
                        break
                    out.append({"name": m.name, "safe": safe_member(m.name), "size": m.size if m.isreg() else 0, "csize": 0,
                                "dir": m.isdir(), "mtime": m.mtime, "link": m.issym() or m.islnk(),
                                "special": not (m.isreg() or m.isdir() or m.issym() or m.islnk()), "encrypted": False})  # fmt: skip
            except (tarfile.TarError, EOFError, OSError) as exc:
                raise ArchiveError(f"Corrupt archive: {exc}", 422) from None
    if total > MAX_TOTAL:
        raise ArchiveError("Archive expands to more than the allowed size", 413)
    csize = os.path.getsize(real) or 1
    if total > RATIO_MIN_BYTES and total / csize > MAX_RATIO:
        raise ArchiveError("Archive compression ratio is suspiciously high (possible decompression bomb)", 413)
    return out


def _wanted(safe: str, selected: list[str] | None) -> bool:
    if not selected:
        return True
    for s in selected:
        s2 = safe_member(s)
        if s2 and (safe == s2 or safe.startswith(s2 + "/")):
            return True
    return False


def _open_out(target: str, overwrite: bool) -> int:
    flags = os.O_WRONLY | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)
    if overwrite:
        try:
            st = os.lstat(target)
            if statmod.S_ISDIR(st.st_mode):
                raise ArchiveError("Refusing to overwrite a directory with a file", 409)
            os.unlink(target)
        except FileNotFoundError:
            pass
    flags |= os.O_EXCL
    return os.open(target, flags, 0o644)


def extract(real: str, dest: str, selected: list[str] | None, overwrite: bool, password: str | None, job: dict[str, Any]) -> dict[str, Any]:
    entries = list_entries(real, password)
    dest_real = os.path.realpath(dest)
    todo = [e for e in entries if e["safe"] and _wanted(e["safe"], selected)]
    skipped_unsafe = sum(1 for e in entries if not e["safe"] and _wanted(e["name"], selected))
    job["total"] = sum(max(e["size"], 1) for e in todo)
    written = files = skipped_links = skipped_existing = 0
    kind = kind_of(real)
    os.makedirs(dest_real, exist_ok=True)

    def target_for(safe: str) -> str | None:
        path = os.path.join(dest_real, *safe.split("/"))
        parent_real = os.path.realpath(os.path.dirname(path))
        if parent_real != dest_real and not parent_real.startswith(dest_real + os.sep):
            return None  # a pre-existing symlink inside dest points outside
        return os.path.join(parent_real, os.path.basename(path))

    def write_stream(src: Any, target: str, expected: int) -> int:
        nonlocal written
        n = 0
        fd = _open_out(target, overwrite)
        try:
            with os.fdopen(fd, "wb") as out:
                while chunk := src.read(CHUNK):
                    n += len(chunk)
                    written += len(chunk)
                    if written > MAX_TOTAL or n > max(expected, 0) + CHUNK * 4:
                        raise ArchiveError("Archive expanded beyond its declared size (possible decompression bomb)", 413)
                    out.write(chunk)
                    job["done"] += len(chunk)
                    _check_cancel(job)
        except BaseException:
            try:
                os.unlink(target)
            except OSError:
                pass
            raise
        return n

    zf = tf = None
    try:
        if kind == "zip":
            zf = zipfile.ZipFile(real)
            if password:
                zf.setpassword(password.encode())
            by_name: dict[str, zipfile.ZipInfo] = {}
            for i in zf.infolist():
                by_name.setdefault(i.filename, i)
        else:
            tf = tarfile.open(real, "r:*")
        wanted = {e["name"]: e for e in todo}
        members_iter: Any = (zf.infolist() if zf else tf)  # type: ignore[union-attr]
        for m in members_iter:
            _check_cancel(job)
            name = m.filename if zf else m.name
            e = wanted.get(name)
            if e is None or e.get("_done"):
                continue
            e["_done"] = True
            safe = e["safe"]
            if e["link"] or e["special"]:
                skipped_links += 1
                continue
            tgt = target_for(safe)
            if tgt is None:
                skipped_unsafe += 1
                continue
            if e["dir"]:
                if os.path.islink(tgt):
                    skipped_unsafe += 1
                    continue
                os.makedirs(tgt, exist_ok=True)
                continue
            os.makedirs(os.path.dirname(tgt), exist_ok=True)
            if os.path.dirname(os.path.realpath(tgt)) != os.path.dirname(tgt) and not os.path.realpath(os.path.dirname(tgt)).startswith(dest_real):
                skipped_unsafe += 1
                continue
            if os.path.lexists(tgt) and not overwrite:
                skipped_existing += 1
                continue
            if files >= MAX_FILES:
                raise ArchiveError("Too many files", 413)
            try:
                if zf:
                    if e["encrypted"] and not password:
                        raise ArchiveError("This archive is password protected", 401)
                    with zf.open(m) as src:  # type: ignore[arg-type]
                        write_stream(src, tgt, e["size"])
                else:
                    src = tf.extractfile(m)  # type: ignore[union-attr]
                    if src is None:
                        skipped_links += 1
                        continue
                    with src:
                        write_stream(src, tgt, e["size"])
            except (RuntimeError, zipfile.BadZipFile) as exc:
                msg = str(exc)
                raise ArchiveError("Wrong password" if "password" in msg.lower() else f"Corrupt archive: {msg}", 401 if "password" in msg.lower() else 422) from None
            files += 1
    except (tarfile.TarError, EOFError, OSError) as exc:
        if isinstance(exc, PermissionError):
            raise ArchiveError("Permission denied", 403) from None
        raise ArchiveError(f"Extraction failed: {exc}", 422) from None
    finally:
        if zf:
            zf.close()
        if tf:
            tf.close()
    return {"dest": dest_real, "files": files, "bytes": written, "skipped_unsafe": skipped_unsafe,
            "skipped_links": skipped_links, "skipped_existing": skipped_existing}  # fmt: skip


# --------------------------------------------------------------------------- creating


def _walk(sources: list[str], skip: str) -> list[tuple[str, str, bool]]:
    """(abs path, arcname, is_dir). Symlinks are not followed or stored."""
    items: list[tuple[str, str, bool]] = []
    used: set[str] = set()
    for src in sources:
        base = os.path.basename(src.rstrip(os.sep)) or "root"
        arc0 = base
        n = 2
        while arc0 in used:
            arc0 = f"{base}-{n}"
            n += 1
        used.add(arc0)
        if os.path.islink(src):
            continue
        if os.path.isdir(src):
            items.append((src, arc0, True))
            for root, dirs, files in os.walk(src, followlinks=False):
                dirs[:] = [d for d in dirs if not os.path.islink(os.path.join(root, d))]
                for d in dirs:
                    items.append((os.path.join(root, d), posixpath.join(arc0, os.path.relpath(os.path.join(root, d), src).replace(os.sep, "/")), True))
                for f in files:
                    p = os.path.join(root, f)
                    if os.path.islink(p) or p == skip or not os.path.isfile(p):
                        continue
                    items.append((p, posixpath.join(arc0, os.path.relpath(p, src).replace(os.sep, "/")), False))
                if len(items) > MAX_FILES:
                    raise ArchiveError(f"Too many files (> {MAX_FILES})", 413)
        elif os.path.isfile(src) and src != skip:
            items.append((src, arc0, False))
    return items


def create(sources: list[str], dest: str, fmt: str, job: dict[str, Any]) -> dict[str, Any]:
    items = _walk(sources, dest)
    if not items:
        raise ArchiveError("Nothing to archive", 400)
    total = sum(os.path.getsize(p) for p, _, d in items if not d)
    if total > MAX_TOTAL:
        raise ArchiveError("Selection is larger than the allowed size", 413)
    job["total"] = max(total, 1)
    tmp = f"{dest}.{uuid.uuid4().hex[:6]}.part"
    try:
        if fmt == "zip":
            with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, allowZip64=True) as zf:
                for p, arc, d in items:
                    _check_cancel(job)
                    if d:
                        zf.writestr(arc.rstrip("/") + "/", b"")
                    else:
                        zf.write(p, arc)
                        job["done"] += os.path.getsize(p)
        else:
            mode = {"tar": "w", "tar.gz": "w:gz", "tar.bz2": "w:bz2", "tar.xz": "w:xz"}[fmt]
            with tarfile.open(tmp, mode) as tf:  # type: ignore[call-overload]
                for p, arc, d in items:
                    _check_cancel(job)
                    tf.add(p, arcname=arc, recursive=False)
                    if not d:
                        job["done"] += os.path.getsize(p)
        os.replace(tmp, dest)
    except PermissionError:
        raise ArchiveError("Permission denied", 403) from None
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
    return {"path": dest, "files": sum(1 for _, _, d in items if not d), "size": os.path.getsize(dest)}


# --------------------------------------------------------------------------- routes


def _real_file(kernel: Any, path: str) -> str:
    real = fs.resolve_path(kernel, path)
    if not os.path.isfile(real):
        raise HTTPException(404, "Archive not found")
    return real


@router.get("/archive/list")
async def archive_list(request: Request, path: str, password: str = "") -> dict[str, Any]:
    kernel = kernel_of(request)
    real = _real_file(kernel, path)
    try:
        entries = await asyncio.to_thread(list_entries, real, password or None)
    except ArchiveError as exc:
        raise HTTPException(exc.status, str(exc)) from None
    files = [e for e in entries if not e["dir"]]
    shown = [{k: e[k] for k in ("name", "size", "csize", "dir", "mtime", "link", "special", "encrypted")} | {"safe": bool(e["safe"])}
             for e in entries[:MAX_LIST]]  # fmt: skip
    return {"path": real, "kind": kind_of(real), "entries": shown, "truncated": len(entries) > MAX_LIST, "count": len(files),
            "total_size": sum(e["size"] for e in files), "archive_size": os.path.getsize(real),
            "encrypted": any(e["encrypted"] for e in entries)}  # fmt: skip


class ExtractIn(BaseModel):
    path: str
    dest: str = ""
    members: list[str] | None = Field(default=None, max_length=5000)
    overwrite: bool = False
    password: str | None = Field(default=None, max_length=256)


class CreateIn(BaseModel):
    sources: list[str] = Field(min_length=1, max_length=500)
    dest: str
    format: Literal["zip", "tar", "tar.gz", "tar.bz2", "tar.xz"] = "zip"


_tasks: set[asyncio.Task[Any]] = set()


def _spawn(coro: Any) -> None:
    t = asyncio.create_task(coro)
    _tasks.add(t)
    t.add_done_callback(_tasks.discard)


async def _run(kernel: Any, job: dict[str, Any], call: Any, event_path: str) -> None:
    try:
        job["result"] = await asyncio.to_thread(call, job)
        job["state"] = "done"
        job["done"] = job["total"]
        await emit(kernel, "fs_change", path=event_path, event="created")
    except ArchiveError as exc:
        job["state"] = "cancelled" if exc.status == 499 else "error"
        job["message"] = str(exc)
        job["status"] = exc.status
    except Exception as exc:  # pragma: no cover - defensive
        job["state"] = "error"
        job["message"] = f"Unexpected error: {str(exc)[:200]}"


@router.post("/archive/extract")
async def archive_extract(body: ExtractIn, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    real = _real_file(kernel, body.path)
    try:
        kind_of(real)
    except ArchiveError as exc:
        raise HTTPException(exc.status, str(exc)) from None
    if body.dest:
        dest = fs.resolve_path(kernel, body.dest, follow_leaf=False)
    else:
        stem = os.path.basename(real)
        for ext, _ in _EXT_KIND:
            if stem.lower().endswith(ext):
                stem = stem[: -len(ext)]
                break
        dest = fs.resolve_path(kernel, os.path.join(os.path.dirname(real), stem or "extracted"), follow_leaf=False)
    if fs._is_root_itself(kernel, dest):  # noqa: SLF001
        raise HTTPException(403, "Refusing to extract into a root directory")
    if os.path.lexists(dest) and not os.path.isdir(dest):
        raise HTTPException(409, "Destination exists and is not a folder")
    await audit(kernel, "os.archive_extract", "executed", "", {"path": real, "dest": dest}, tier=2)
    job = _new_job("extract")
    _spawn(_run(kernel, job, lambda j: extract(real, dest, body.members, body.overwrite, body.password, j), dest))
    return {"job": job["id"], "dest": dest}


@router.post("/archive/create")
async def archive_create(body: CreateIn, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    srcs = [fs.resolve_path(kernel, s, follow_leaf=False) for s in body.sources]
    for s in srcs:
        if fs._is_root_itself(kernel, s):  # noqa: SLF001
            raise HTTPException(403, "Refusing to archive a root directory")
        if not os.path.lexists(s):
            raise HTTPException(404, f"Not found: {os.path.basename(s)}")
    dest = body.dest
    ext = FORMATS[body.format]
    if not dest.lower().endswith(ext):
        dest += ext
    dest = fs.resolve_path(kernel, dest, follow_leaf=False)
    if os.path.lexists(dest):
        raise HTTPException(409, "A file with that name already exists")
    if not os.path.isdir(os.path.dirname(dest)):
        raise HTTPException(404, "Destination folder does not exist")
    await audit(kernel, "os.archive_create", "executed", "", {"dest": dest, "n": len(srcs)}, tier=2)
    job = _new_job("create")
    _spawn(_run(kernel, job, lambda j: create(srcs, dest, body.format, j), dest))
    return {"job": job["id"], "dest": dest}


@router.get("/archive/jobs/{jid}")
async def archive_job(jid: str) -> dict[str, Any]:
    job = _jobs.get(jid)
    if not job:
        raise HTTPException(404, "Job not found")
    return _pub(job)


@router.post("/archive/jobs/{jid}/cancel")
async def archive_cancel(jid: str) -> dict[str, Any]:
    job = _jobs.get(jid)
    if not job:
        raise HTTPException(404, "Job not found")
    job["cancel"] = True
    return {"ok": True}

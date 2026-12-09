"""Virtual file system API: strict allowed roots, symlink-safe, trash, search, upload/download, watcher."""

from __future__ import annotations

import asyncio
import codecs
import fnmatch
import mimetypes
import os
import re
import shutil
import stat as statmod
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from brain.osd.common import audit, bearer_or_query, emit, kernel_of

router = APIRouter()
media_router = APIRouter()  # raw/download: bearer header OR ?token=

MAX_WRITE_BYTES = 20 * 1024 * 1024
MAX_UPLOAD_BYTES = 1024 * 1024 * 1024
MAX_READ_BYTES = 10 * 1024 * 1024

TEXT_EXT = {
    ".txt", ".md", ".markdown", ".rst", ".log", ".csv", ".tsv", ".json", ".jsonl", ".yaml", ".yml", ".toml",
    ".ini", ".cfg", ".conf", ".env", ".xml", ".html", ".htm", ".css", ".scss", ".js", ".mjs", ".cjs", ".ts",
    ".tsx", ".jsx", ".py", ".rb", ".go", ".rs", ".c", ".h", ".cpp", ".hpp", ".cc", ".java", ".kt", ".sh",
    ".bash", ".zsh", ".fish", ".sql", ".lua", ".php", ".pl", ".swift", ".vue", ".svelte", ".desktop",
    ".service", ".gitignore", ".properties", ".tex", ".bib", ".diff", ".patch", ".svg",
}  # fmt: skip
TEXT_NAMES = {"makefile", "dockerfile", "readme", "license", "changelog", "authors", "todo", ".bashrc", ".profile", ".zshrc"}
TEXT_MIMES = {"application/json", "application/xml", "application/javascript", "application/x-sh", "application/yaml",
              "application/toml", "application/x-yaml", "image/svg+xml", "application/sql"}  # fmt: skip
SKIP_DIRS = {"node_modules", "__pycache__", ".git", ".cache", ".venv", "venv", ".npm", ".cargo", ".rustup"}


# --------------------------------------------------------------------------- path security


def _real(p: str | os.PathLike[str]) -> str:
    return os.path.realpath(p)


def _within(path: str, root: str) -> bool:
    return path == root or path.startswith(root.rstrip(os.sep) + os.sep)


def allowed_roots(kernel: Any) -> list[str]:
    roots = [_real(Path.home()), _real(kernel.settings.workspace_dir), _real("/tmp")]
    return sorted(set(roots))


def _protected(kernel: Any) -> list[str]:
    home = Path.home()
    return [_real(home / ".ssh"), _real(home / ".gnupg")]


def trash_base() -> Path:
    return Path.home() / ".local" / "share" / "Trash"


def resolve_path(kernel: Any, raw: str, follow_leaf: bool = True) -> str:
    """Resolve to a real absolute path or raise 4xx. Symlinks are resolved *before* the root check."""
    if not isinstance(raw, str) or not raw.strip():
        raise HTTPException(400, "Missing path")
    if "\x00" in raw:
        raise HTTPException(400, "Invalid path")
    p = Path(raw).expanduser()
    if not p.is_absolute():
        p = Path.home() / p
    leaf = p.name
    if follow_leaf or leaf in ("", ".", ".."):
        real = _real(p)
    else:
        real = os.path.join(_real(p.parent), leaf)
    if not any(_within(real, r) for r in allowed_roots(kernel)):
        raise HTTPException(403, "Path is outside the allowed roots")
    if any(_within(real, pr) for pr in _protected(kernel)):
        raise HTTPException(403, "Path is protected")
    return real


def _is_root_itself(kernel: Any, real: str) -> bool:
    return real in allowed_roots(kernel) or real == _real(trash_base()) or real == _real(Path.home() / ".local/share")


# --------------------------------------------------------------------------- entries


def _natural(name: str) -> list[Any]:
    return [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", name.lower())]


def _is_text(name: str, mime: str | None) -> bool:
    ext = os.path.splitext(name)[1].lower()
    if ext in TEXT_EXT or name.lower() in TEXT_NAMES:
        return True
    return bool(mime and (mime.startswith("text/") or mime in TEXT_MIMES))


def _entry(path: str, name: str | None = None) -> dict[str, Any] | None:
    try:
        st = os.lstat(path)
    except OSError:
        return None
    name = name or os.path.basename(path)
    is_link = statmod.S_ISLNK(st.st_mode)
    target_dir = False
    link_target = None
    if is_link:
        try:
            link_target = os.readlink(path)
            target_dir = os.path.isdir(path)
            st = os.stat(path)
        except OSError:
            pass  # broken link: keep lstat info
    is_dir = statmod.S_ISDIR(st.st_mode)
    mime = "inode/directory" if is_dir else (mimetypes.guess_type(name)[0])
    typ = "link" if is_link else ("dir" if is_dir else "file")
    ent: dict[str, Any] = {
        "name": name,
        "path": path,
        "type": typ,
        "size": 0 if is_dir else st.st_size,
        "mtime": st.st_mtime,
        "mode": statmod.filemode(st.st_mode),
        "mime": mime,
        "hidden": name.startswith("."),
        "is_image": bool(mime and mime.startswith("image/")),
        "is_text": (not is_dir) and _is_text(name, mime),
    }
    if is_link:
        ent["link_target"] = link_target
        ent["target_is_dir"] = target_dir
    return ent


def _unique(path: str, suffix: str = " (copy)") -> str:
    if not os.path.lexists(path):
        return path
    stem, ext = os.path.splitext(path)
    if os.path.isdir(path) and not os.path.islink(path):
        stem, ext = path, ""
    n = 1
    while True:
        cand = f"{stem}{suffix}{'' if n == 1 else f' {n}'}{ext}"
        if not os.path.lexists(cand):
            return cand
        n += 1


# --------------------------------------------------------------------------- places / list / stat


def _xdg_dirs() -> dict[str, Path]:
    home = Path.home()
    out = {
        "desktop": home / "Desktop", "documents": home / "Documents", "downloads": home / "Downloads",
        "pictures": home / "Pictures", "music": home / "Music", "videos": home / "Videos",
    }  # fmt: skip
    cfg = home / ".config" / "user-dirs.dirs"
    try:
        for line in cfg.read_text().splitlines():
            m = re.match(r'XDG_(\w+)_DIR="?(.*?)"?\s*$', line.strip())
            if m and m.group(1).lower() in out:
                out[m.group(1).lower()] = Path(m.group(2).replace("$HOME", str(home)))
    except OSError:
        pass
    return out


@router.get("/fs/places")
async def fs_places(request: Request) -> list[dict[str, Any]]:
    kernel = kernel_of(request)

    def build() -> list[dict[str, Any]]:
        home = Path.home()
        tb = trash_base()
        (tb / "files").mkdir(parents=True, exist_ok=True)
        (tb / "info").mkdir(parents=True, exist_ok=True)
        icons = {"desktop": "monitor", "documents": "file-text", "downloads": "download", "pictures": "image",
                 "music": "music", "videos": "video"}  # fmt: skip
        places = [{"id": "home", "name": "Home", "path": _real(home), "icon": "home"}]
        for pid, p in _xdg_dirs().items():
            if p.is_dir():
                places.append({"id": pid, "name": pid.capitalize(), "path": _real(p), "icon": icons[pid]})
        ws = Path(kernel.settings.workspace_dir)
        if ws.is_dir():
            places.append({"id": "workspace", "name": "Workspace", "path": _real(ws), "icon": "briefcase"})
        places.append({"id": "trash", "name": "Trash", "path": str(tb / "files"), "icon": "trash-2"})
        return places

    return await asyncio.to_thread(build)


@router.get("/fs/list")
async def fs_list(request: Request, path: str = "", hidden: int = 0) -> dict[str, Any]:
    kernel = kernel_of(request)
    real = resolve_path(kernel, path or str(Path.home()))

    def work() -> dict[str, Any]:
        if not os.path.isdir(real):
            raise HTTPException(400 if os.path.exists(real) else 404, "Not a directory" if os.path.exists(real) else "Not found")
        entries: list[dict[str, Any]] = []
        try:
            with os.scandir(real) as it:
                for de in it:
                    if not hidden and de.name.startswith("."):
                        continue
                    e = _entry(de.path, de.name)
                    if e:
                        entries.append(e)
                    if len(entries) >= 20000:
                        break
        except PermissionError:
            raise HTTPException(403, "Permission denied") from None

        def key(e: dict[str, Any]) -> Any:
            is_d = e["type"] == "dir" or e.get("target_is_dir")
            return (0 if is_d else 1, _natural(e["name"]))

        entries.sort(key=key)
        parent = os.path.dirname(real)
        in_roots = any(_within(parent, r) for r in allowed_roots(kernel)) and real not in allowed_roots(kernel)
        return {"path": real, "parent": parent if in_roots else None, "entries": entries}

    return await asyncio.to_thread(work)


@router.get("/fs/stat")
async def fs_stat(request: Request, path: str) -> dict[str, Any]:
    kernel = kernel_of(request)
    real = resolve_path(kernel, path, follow_leaf=False)

    def work() -> dict[str, Any]:
        e = _entry(real)
        if e is None:
            raise HTTPException(404, "Not found")
        try:
            st = os.lstat(real)
            e.update({"ctime": st.st_ctime, "atime": st.st_atime, "uid": st.st_uid, "gid": st.st_gid})
        except OSError:
            pass
        return e

    return await asyncio.to_thread(work)


# --------------------------------------------------------------------------- read / raw / download


@router.get("/fs/read")
async def fs_read(request: Request, path: str, max: int = Query(2097152, ge=1)) -> dict[str, Any]:
    kernel = kernel_of(request)
    real = resolve_path(kernel, path)
    limit = min(max, MAX_READ_BYTES)

    def work() -> dict[str, Any]:
        try:
            st = os.stat(real)
        except FileNotFoundError:
            raise HTTPException(404, "Not found") from None
        if statmod.S_ISDIR(st.st_mode):
            raise HTTPException(400, "Is a directory")
        if not statmod.S_ISREG(st.st_mode):
            raise HTTPException(400, "Not a regular file")
        try:
            with open(real, "rb") as fh:
                data = fh.read(limit + 1)
        except PermissionError:
            raise HTTPException(403, "Permission denied") from None
        truncated = len(data) > limit
        data = data[:limit]
        if b"\x00" in data[:8192]:
            raise HTTPException(415, "Binary file")
        try:
            text = codecs.getincrementaldecoder("utf-8")().decode(data, final=not truncated)
        except UnicodeDecodeError:
            raise HTTPException(415, "File is not valid UTF-8 text") from None
        return {
            "path": real, "content": text, "encoding": "utf-8",
            "truncated": truncated, "size": st.st_size, "mtime": st.st_mtime,
        }  # fmt: skip

    return await asyncio.to_thread(work)


def _file_for_response(kernel: Any, path: str) -> tuple[str, str]:
    real = resolve_path(kernel, path)
    if not os.path.isfile(real):
        raise HTTPException(404 if not os.path.exists(real) else 400, "Not a file")
    return real, (mimetypes.guess_type(real)[0] or "application/octet-stream")


@media_router.get("/fs/raw", dependencies=[Depends(bearer_or_query)])
async def fs_raw(request: Request, path: str) -> FileResponse:
    real, mime = _file_for_response(kernel_of(request), path)
    # untrusted content is served from the brain origin: forbid script execution / sniffing
    return FileResponse(
        real, media_type=mime,
        headers={"Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff"},
    )  # fmt: skip


@media_router.get("/fs/download", dependencies=[Depends(bearer_or_query)])
async def fs_download(request: Request, path: str) -> FileResponse:
    real, mime = _file_for_response(kernel_of(request), path)
    return FileResponse(
        real, media_type=mime, filename=os.path.basename(real),
        headers={"X-Content-Type-Options": "nosniff"},
    )  # fmt: skip


# --------------------------------------------------------------------------- mutations


class WriteBody(BaseModel):
    path: str
    content: str
    create_parents: bool = False


class PathBody(BaseModel):
    path: str


class RenameBody(BaseModel):
    path: str
    new_name: str


class SrcDest(BaseModel):
    src: str
    dest: str


class DeleteBody(BaseModel):
    paths: list[str] = Field(min_length=1, max_length=500)
    permanent: bool = False


class RestoreBody(BaseModel):
    names: list[str] = Field(min_length=1, max_length=500)


def _atomic_write(real: str, data: bytes) -> None:
    parent = os.path.dirname(real)
    tmp = os.path.join(parent, f".{os.path.basename(real)}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        with open(tmp, "wb") as fh:
            fh.write(data)
        try:
            os.chmod(tmp, statmod.S_IMODE(os.stat(real).st_mode))
        except OSError:
            pass
        os.replace(tmp, real)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


@router.post("/fs/write")
async def fs_write(body: WriteBody, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    real = resolve_path(kernel, body.path)
    data = body.content.encode("utf-8")
    if len(data) > MAX_WRITE_BYTES:
        raise HTTPException(413, "Content too large")

    def work() -> dict[str, Any]:
        if _is_root_itself(kernel, real) or os.path.isdir(real):
            raise HTTPException(409, "Target is a directory")
        parent = os.path.dirname(real)
        if not os.path.isdir(parent):
            if not body.create_parents:
                raise HTTPException(404, "Parent directory does not exist")
            os.makedirs(parent, exist_ok=True)
        try:
            _atomic_write(real, data)
        except PermissionError:
            raise HTTPException(403, "Permission denied") from None
        st = os.stat(real)
        return {"ok": True, "path": real, "size": st.st_size, "mtime": st.st_mtime}

    return await asyncio.to_thread(work)


@router.post("/fs/mkdir")
async def fs_mkdir(body: PathBody, request: Request) -> dict[str, Any]:
    real = resolve_path(kernel_of(request), body.path)

    def work() -> dict[str, Any]:
        if os.path.lexists(real):
            raise HTTPException(409, "Already exists")
        try:
            os.makedirs(real)
        except PermissionError:
            raise HTTPException(403, "Permission denied") from None
        return {"ok": True, "path": real}

    return await asyncio.to_thread(work)


@router.post("/fs/rename")
async def fs_rename(body: RenameBody, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    src = resolve_path(kernel, body.path, follow_leaf=False)
    name = body.new_name.strip()
    if not name or name in (".", "..") or "/" in name or "\x00" in name:
        raise HTTPException(400, "Invalid new name")

    def work() -> dict[str, Any]:
        if not os.path.lexists(src):
            raise HTTPException(404, "Not found")
        if _is_root_itself(kernel, src):
            raise HTTPException(403, "Refusing to rename a root directory")
        dest = os.path.join(os.path.dirname(src), name)
        if os.path.lexists(dest):
            raise HTTPException(409, "A file with that name already exists")
        try:
            os.rename(src, dest)
        except PermissionError:
            raise HTTPException(403, "Permission denied") from None
        return {"ok": True, "path": dest}

    return await asyncio.to_thread(work)


def _dest_for(kernel: Any, src: str, dest_raw: str) -> str:
    dest = resolve_path(kernel, dest_raw, follow_leaf=False)
    if os.path.isdir(dest) and not os.path.islink(dest):
        dest = os.path.join(dest, os.path.basename(src))
    return dest


@router.post("/fs/copy")
async def fs_copy(body: SrcDest, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    src = resolve_path(kernel, body.src, follow_leaf=False)
    dest = _dest_for(kernel, src, body.dest)

    def work() -> dict[str, Any]:
        if not os.path.lexists(src):
            raise HTTPException(404, "Source not found")
        is_dir = os.path.isdir(src) and not os.path.islink(src)
        if is_dir and (_within(dest, src)):
            raise HTTPException(400, "Cannot copy a directory into itself")
        final = _unique(dest)
        try:
            if is_dir:
                shutil.copytree(src, final, symlinks=True)
            else:
                shutil.copy2(src, final, follow_symlinks=False)
        except PermissionError:
            raise HTTPException(403, "Permission denied") from None
        return {"ok": True, "path": final}

    return await asyncio.to_thread(work)


@router.post("/fs/move")
async def fs_move(body: SrcDest, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    src = resolve_path(kernel, body.src, follow_leaf=False)
    dest = _dest_for(kernel, src, body.dest)

    def work() -> dict[str, Any]:
        if not os.path.lexists(src):
            raise HTTPException(404, "Source not found")
        if _is_root_itself(kernel, src):
            raise HTTPException(403, "Refusing to move a root directory")
        if os.path.isdir(src) and not os.path.islink(src) and _within(dest, src):
            raise HTTPException(400, "Cannot move a directory into itself")
        if os.path.lexists(dest):
            raise HTTPException(409, "Destination already exists")
        try:
            shutil.move(src, dest)
        except PermissionError:
            raise HTTPException(403, "Permission denied") from None
        return {"ok": True, "path": dest}

    return await asyncio.to_thread(work)


def _trash_one(real: str) -> str:
    tb = trash_base()
    files, info = tb / "files", tb / "info"
    files.mkdir(parents=True, exist_ok=True)
    info.mkdir(parents=True, exist_ok=True)
    base = os.path.basename(real)
    name, n = base, 1
    while (files / name).exists() or os.path.lexists(files / name) or (info / f"{name}.trashinfo").exists():
        n += 1
        stem, ext = os.path.splitext(base)
        name = f"{stem}.{n}{ext}"
    (info / f"{name}.trashinfo").write_text(
        f"[Trash Info]\nPath={quote(real)}\nDeletionDate={datetime.now().strftime('%Y-%m-%dT%H:%M:%S')}\n",
        encoding="utf-8",
    )
    try:
        shutil.move(real, str(files / name))
    except Exception:
        (info / f"{name}.trashinfo").unlink(missing_ok=True)
        raise
    return name


def _rm(real: str) -> None:
    if os.path.isdir(real) and not os.path.islink(real):
        shutil.rmtree(real)
    else:
        os.unlink(real)


@router.post("/fs/delete")
async def fs_delete(body: DeleteBody, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)
    tb_files = _real(trash_base() / "files")
    deleted: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []
    first_status = 400
    for raw in body.paths:
        try:
            real = resolve_path(kernel, raw, follow_leaf=False)
            if _is_root_itself(kernel, real):
                raise HTTPException(403, "Refusing to delete a root directory")
            if not os.path.lexists(real):
                raise HTTPException(404, "Not found")
            in_trash = _within(real, tb_files)
            if body.permanent or in_trash:
                await asyncio.to_thread(_rm, real)
                await audit(kernel, "os.fs_delete_permanent", "executed", "", {"path": real})
                deleted.append({"path": real, "permanent": True})
            else:
                name = await asyncio.to_thread(_trash_one, real)
                await audit(kernel, "os.fs_trash", "executed", "", {"path": real, "trash_name": name}, tier=1)
                deleted.append({"path": real, "permanent": False, "trash_name": name})
        except HTTPException as exc:
            if not errors:
                first_status = exc.status_code
            errors.append({"path": raw, "error": exc.detail})
        except PermissionError:
            if not errors:
                first_status = 403
            errors.append({"path": raw, "error": "Permission denied"})
        except OSError as exc:
            if not errors:
                first_status = 500
            errors.append({"path": raw, "error": str(exc)})
    if errors and not deleted:
        raise HTTPException(first_status, errors[0]["error"])
    return {"ok": not errors, "deleted": deleted, "errors": errors}


@router.post("/fs/upload")
async def fs_upload(request: Request, path: str = Form(...), file: UploadFile = File(...)) -> dict[str, Any]:
    kernel = kernel_of(request)
    target = resolve_path(kernel, path)
    fname = os.path.basename((file.filename or "").replace("\\", "/")) or "upload.bin"
    if os.path.isdir(target):
        target = resolve_path(kernel, os.path.join(target, fname), follow_leaf=False)
    elif not os.path.isdir(os.path.dirname(target)):
        raise HTTPException(404, "Destination directory does not exist")
    if os.path.lexists(target):
        raise HTTPException(409, "A file with that name already exists")
    tmp = os.path.join(os.path.dirname(target), f".{os.path.basename(target)}.{uuid.uuid4().hex[:8]}.part")
    size = 0
    try:
        with open(tmp, "wb") as out:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    raise HTTPException(413, "Upload too large")
                await asyncio.to_thread(out.write, chunk)
        os.replace(tmp, target)
    except PermissionError:
        raise HTTPException(403, "Permission denied") from None
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
    return {"ok": True, "path": target, "size": size}


# --------------------------------------------------------------------------- search / grep


def search_names(roots: list[str], q: str, limit: int, budget: float) -> list[dict[str, Any]]:
    q = q.strip()
    if not q:
        return []
    deadline = time.monotonic() + budget
    glob = any(c in q for c in "*?[")
    ql = q.lower()
    out: list[dict[str, Any]] = []
    stack = list(roots)
    while stack and len(out) < limit and time.monotonic() < deadline:
        d = stack.pop(0)
        try:
            with os.scandir(d) as it:
                for de in it:
                    nm = de.name
                    lower = nm.lower()
                    hit = fnmatch.fnmatch(lower, ql) if glob else ql in lower
                    if hit and not nm.startswith("."):
                        e = _entry(de.path, nm)
                        if e:
                            out.append(e)
                            if len(out) >= limit:
                                break
                    try:
                        if de.is_dir(follow_symlinks=False) and not nm.startswith(".") and nm not in SKIP_DIRS:
                            stack.append(de.path)
                    except OSError:
                        pass
        except OSError:
            continue
    return out


@router.get("/fs/search")
async def fs_search(request: Request, q: str, root: str = "", limit: int = Query(100, ge=1, le=1000)) -> dict[str, Any]:
    kernel = kernel_of(request)
    real = resolve_path(kernel, root or str(Path.home()))
    res = await asyncio.to_thread(search_names, [real], q, limit, 2.0)
    return {"query": q, "root": real, "results": res, "count": len(res)}


def _grep(root: str, q: str, limit: int, budget: float) -> list[dict[str, Any]]:
    ql = q.lower()
    deadline = time.monotonic() + budget
    out: list[dict[str, Any]] = []
    stack = [root]
    while stack and len(out) < limit and time.monotonic() < deadline:
        d = stack.pop()
        try:
            with os.scandir(d) as it:
                for de in it:
                    if time.monotonic() > deadline or len(out) >= limit:
                        break
                    nm = de.name
                    try:
                        if de.is_dir(follow_symlinks=False):
                            if not nm.startswith(".") and nm not in SKIP_DIRS:
                                stack.append(de.path)
                            continue
                        if not de.is_file(follow_symlinks=False):
                            continue
                        if not _is_text(nm, mimetypes.guess_type(nm)[0]) or de.stat().st_size > 1024 * 1024:
                            continue
                        with open(de.path, encoding="utf-8", errors="strict") as fh:
                            for i, line in enumerate(fh, 1):
                                if ql in line.lower():
                                    out.append({"path": de.path, "line": i, "text": line.rstrip("\n")[:300]})
                                    if len(out) >= limit:
                                        break
                    except (OSError, UnicodeDecodeError):
                        continue
        except OSError:
            continue
    return out


@router.get("/fs/grep")
async def fs_grep(request: Request, q: str, root: str = "", limit: int = Query(50, ge=1, le=500)) -> dict[str, Any]:
    kernel = kernel_of(request)
    if not q.strip():
        raise HTTPException(400, "Empty query")
    real = resolve_path(kernel, root or str(Path.home()))
    res = await asyncio.to_thread(_grep, real, q, limit, 3.0)
    return {"query": q, "root": real, "results": res, "count": len(res)}


# --------------------------------------------------------------------------- trash


def _trash_entries() -> list[dict[str, Any]]:
    tb = trash_base()
    files, info = tb / "files", tb / "info"
    if not files.is_dir():
        return []
    out = []
    for f in sorted(files.iterdir(), key=lambda p: p.name.lower()):
        orig, when = None, None
        try:
            for line in (info / f"{f.name}.trashinfo").read_text(encoding="utf-8").splitlines():
                if line.startswith("Path="):
                    orig = unquote(line[5:].strip())
                elif line.startswith("DeletionDate="):
                    when = line[13:].strip()
        except OSError:
            pass
        e = _entry(str(f), f.name) or {}
        e.update({"original_path": orig, "deleted_at": when, "trash_path": str(f)})
        out.append(e)
    return out


@router.get("/fs/trash")
async def fs_trash_list() -> dict[str, Any]:
    entries = await asyncio.to_thread(_trash_entries)
    return {"entries": entries, "count": len(entries)}


@router.post("/fs/trash/restore")
async def fs_trash_restore(body: RestoreBody, request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)

    def work() -> dict[str, Any]:
        tb = trash_base()
        restored: list[dict[str, str]] = []
        errors: list[dict[str, str]] = []
        for name in body.names:
            if not name or "/" in name or name in (".", ".."):
                errors.append({"name": name, "error": "Invalid name"})
                continue
            src, infof = tb / "files" / name, tb / "info" / f"{name}.trashinfo"
            if not os.path.lexists(src):
                errors.append({"name": name, "error": "Not in trash"})
                continue
            orig = None
            try:
                for line in infof.read_text(encoding="utf-8").splitlines():
                    if line.startswith("Path="):
                        orig = unquote(line[5:].strip())
            except OSError:
                pass
            if not orig:
                errors.append({"name": name, "error": "Original location unknown"})
                continue
            try:
                target = resolve_path(kernel, orig, follow_leaf=False)
            except HTTPException:
                errors.append({"name": name, "error": "Original location is not restorable"})
                continue
            try:
                os.makedirs(os.path.dirname(target), exist_ok=True)
                final = _unique(target, " (restored)")
                shutil.move(str(src), final)
                infof.unlink(missing_ok=True)
                restored.append({"name": name, "path": final})
            except OSError as exc:
                errors.append({"name": name, "error": str(exc)})
        return {"ok": not errors, "restored": restored, "errors": errors}

    return await asyncio.to_thread(work)


@router.post("/fs/trash/empty")
async def fs_trash_empty(request: Request) -> dict[str, Any]:
    kernel = kernel_of(request)

    def work() -> int:
        tb = trash_base()
        n = 0
        for sub in ("files", "info"):
            d = tb / sub
            if not d.is_dir():
                continue
            for item in list(d.iterdir()):
                try:
                    _rm(str(item))
                    n += sub == "files"
                except OSError:
                    pass
        return n

    count = await asyncio.to_thread(work)
    await audit(kernel, "os.fs_trash_empty", "executed", f"{count} items", {})
    return {"ok": True, "removed": count}


@router.get("/fs/usage")
async def fs_usage(request: Request, path: str = "") -> dict[str, Any]:
    real = resolve_path(kernel_of(request), path or str(Path.home()))
    try:
        u = await asyncio.to_thread(shutil.disk_usage, real)
    except OSError:
        raise HTTPException(404, "Not found") from None
    return {"path": real, "total": u.total, "used": u.used, "free": u.free}


# --------------------------------------------------------------------------- watcher (watchdog -> os_event fs_change)


class FsWatcher:
    def __init__(self, kernel: Any) -> None:
        self.kernel = kernel
        self._observer: Any = None
        self._recent: dict[tuple[str, str], float] = {}
        self._tasks: set[asyncio.Task[Any]] = set()
        self._lock = threading.Lock()

    def start(self, loop: asyncio.AbstractEventLoop) -> None:
        try:
            from watchdog.events import FileSystemEventHandler
            from watchdog.observers import Observer
        except Exception:  # pragma: no cover
            return
        watcher = self

        class Handler(FileSystemEventHandler):
            def on_any_event(self, event: Any) -> None:
                kind = {"created": "created", "modified": "modified", "deleted": "deleted", "moved": "moved"}.get(
                    event.event_type
                )
                if not kind or (event.is_directory and kind == "modified"):
                    return
                path = str(getattr(event, "dest_path", "") or event.src_path) if kind == "moved" else str(event.src_path)
                base = os.path.basename(path)
                if base.endswith((".tmp", ".part")) and base.startswith("."):
                    return
                now = time.monotonic()
                with watcher._lock:
                    if now - watcher._recent.get((path, kind), 0) < 0.3:
                        return
                    watcher._recent[(path, kind)] = now
                    if len(watcher._recent) > 2000:
                        watcher._recent = {k: v for k, v in watcher._recent.items() if now - v < 5}
                payload: dict[str, Any] = {"path": path, "event": kind}
                if kind == "moved":
                    payload["src"] = str(event.src_path)
                loop.call_soon_threadsafe(watcher._spawn, payload)

        try:
            obs = Observer()
            handler = Handler()
            targets: list[tuple[str, bool]] = [(_real(self.kernel.settings.workspace_dir), True)]
            for p in [Path.home(), *_xdg_dirs().values()]:
                if p.is_dir():
                    targets.append((_real(p), False))
            seen: set[str] = set()
            for t, rec in targets:
                if t in seen:
                    continue
                seen.add(t)
                try:
                    obs.schedule(handler, t, recursive=rec)
                except OSError:
                    continue
            obs.daemon = True
            obs.start()
            self._observer = obs
        except Exception:  # inotify limits etc. -> degrade silently
            self._observer = None

    def _spawn(self, payload: dict[str, Any]) -> None:
        task = asyncio.get_running_loop().create_task(emit(self.kernel, "fs_change", **payload))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def stop(self) -> None:
        obs, self._observer = self._observer, None
        if obs is not None:
            try:
                obs.stop()
                obs.join(timeout=2)
            except Exception:  # pragma: no cover
                pass

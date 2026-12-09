"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, ChevronRight, Clipboard, Copy, Download, Eye, EyeOff, File as FileIcn,
  FilePlus, FolderOpen, FolderPlus, Grid3x3, Home, Info, List, Loader2, PanelLeft, Pencil, RefreshCw, Scissors, Search, Trash2, Undo2, X,
  Monitor, FileText, Image as ImageIcn, Music2, Video, Download as DlIcon, Briefcase, Code2,
} from "lucide-react";
import type { AppProps } from "@/os/types";
import { api, useApi } from "@/os/api";
import { useOsEvents } from "@/os/events";
import { useWm } from "@/os/wm";
import { toast } from "@/os/toast";
import { AUDIO_EXT, IMAGE_EXT, VIDEO_EXT, basename, dirname, errMsg, extOf, fmtBytes, fmtDate, joinPath, rawUrl } from "../_shared/util";
import { FileIcon, kindOf, type Entry } from "./icons";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { QuickLook } from "./QuickLook";
import { getDefaultApp } from "@/os/defaults";

interface Place { id: string; name: string; path: string; icon?: string }
const TRASH = "trash://";
type SortKey = "name" | "size" | "mtime" | "type";
type ViewMode = "list" | "grid";

// module-level clipboard shared across Files windows
let clip: { paths: string[]; cut: boolean } | null = null;

const PLACE_ICON: Record<string, typeof Home> = {
  home: Home, desktop: Monitor, documents: FileText, downloads: DlIcon, pictures: ImageIcn, music: Music2, videos: Video, workspace: Briefcase, trash: Trash2,
};

function normalizeList(r: unknown): Entry[] {
  const arr: unknown[] = Array.isArray(r)
    ? r
    : r && typeof r === "object"
      ? ((r as any).entries ?? (r as any).results ?? (r as any).files ?? (r as any).items ?? [])
      : [];
  return arr
    .map((x): Entry | null => {
      if (typeof x === "string") return { name: basename(x), path: x, type: "file" };
      if (x && typeof x === "object") {
        const o = x as any;
        const path: string = o.path ?? o.original_path ?? o.name;
        if (!path && !o.name) return null;
        return { ...o, name: o.name ?? basename(path), path: o.path ?? path, type: o.type ?? (o.is_dir ? "dir" : "file") } as Entry;
      }
      return null;
    })
    .filter((x): x is Entry => !!x);
}

export default function FilesApp({ win, args }: AppProps) {
  useApi();
  const initial = typeof args?.path === "string" ? (args.path as string) : "";
  const [path, setPath] = useState<string>(initial);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [places, setPlaces] = useState<Place[]>([]);
  const [hist, setHist] = useState<{ stack: string[]; i: number }>({ stack: [], i: -1 });
  const [view, setView] = useState<ViewMode>("list");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "name", dir: 1 });
  const [hidden, setHidden] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [ctx, setCtx] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [editPath, setEditPath] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Entry[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [usage, setUsage] = useState<{ total: number; used: number; free: number } | null>(null);
  const [props, setProps] = useState<{ entry: Entry; stat: any | null; err?: string } | null>(null);
  const [confirm, setConfirm] = useState<{ title: string; body: string; ok: string; run: () => void } | null>(null);
  const [dropFiles, setDropFiles] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [narrow, setNarrow] = useState(false);
  const [sideOpen, setSideOpen] = useState(true);
  const [clipTick, setClipTick] = useState(0);
  const [quick, setQuick] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const pathInputRef = useRef<HTMLInputElement>(null);
  const reqId = useRef(0);

  const inTrash = path === TRASH;

  /* persisted prefs */
  useEffect(() => {
    try {
      const v = localStorage.getItem("oa.files.view");
      if (v === "grid" || v === "list") setView(v);
      setHidden(localStorage.getItem("oa.files.hidden") === "1");
    } catch { /* ignore */ }
  }, []);
  const setViewP = (v: ViewMode) => { setView(v); try { localStorage.setItem("oa.files.view", v); } catch { /* */ } };
  const toggleHidden = () => setHidden((h) => { try { localStorage.setItem("oa.files.hidden", h ? "0" : "1"); } catch { /* */ } return !h; });
  // voice: "show hidden files" / "hide hidden files" opens Files with args.hidden
  useEffect(() => {
    if (typeof args?.hidden !== "boolean") return;
    const v = args.hidden as boolean;
    setHidden(v);
    try { localStorage.setItem("oa.files.hidden", v ? "1" : "0"); } catch { /* */ }
  }, [args?.hidden, args?.nonce]);

  /* responsive */
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth < 560));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* places + initial path */
  useEffect(() => {
    let alive = true;
    api.get<Place[] | { places: Place[] }>("/api/os/fs/places")
      .then((r) => {
        if (!alive) return;
        const list = Array.isArray(r) ? r : r.places ?? [];
        setPlaces(list);
        if (!initial) {
          const home = list.find((p) => p.id === "home") ?? list[0];
          if (home) navigate(home.path, true);
          else setLoading(false);
        }
      })
      .catch((e) => {
        if (!alive) return;
        setError(errMsg(e));
        setLoading(false);
      });
    if (initial) navigate(initial, true);
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = useCallback(async (p: string, silent = false) => {
    if (!p) return;
    const id = ++reqId.current;
    if (!silent) { setLoading(true); setError(null); }
    try {
      let list: Entry[];
      let resolved = p;
      if (p === TRASH) {
        const r = await api.get("/api/os/fs/trash");
        list = normalizeList(r);
      } else {
        const r = await api.get<{ path: string; entries: Entry[] }>(`/api/os/fs/list?path=${encodeURIComponent(p)}&hidden=${hidden ? 1 : 0}`);
        list = r.entries ?? [];
        resolved = r.path || p;
      }
      if (id !== reqId.current) return;
      setEntries(list);
      setError(null);
      if (resolved !== p) setPath(resolved);
      setSel((s) => new Set([...s].filter((x) => list.some((e) => e.path === x))));
    } catch (e) {
      if (id !== reqId.current) return;
      setError(errMsg(e));
      if (!silent) setEntries([]);
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [hidden]);

  const navigate = useCallback((p: string, replace = false) => {
    setPath(p);
    setSel(new Set());
    setAnchor(null);
    setCursor(null);
    setRenaming(null);
    setQuery("");
    setResults(null);
    setHist((h) => {
      if (replace && h.i < 0) return { stack: [p], i: 0 };
      const stack = [...h.stack.slice(0, h.i + 1), p];
      return { stack, i: stack.length - 1 };
    });
  }, []);

  useEffect(() => { if (path) load(path); }, [path, load]);

  /* usage */
  useEffect(() => {
    if (!path || inTrash) { setUsage(null); return; }
    api.get(`/api/os/fs/usage?path=${encodeURIComponent(path)}`).then(setUsage).catch(() => setUsage(null));
  }, [path, inTrash, entries.length]);

  /* title */
  useEffect(() => {
    if (path) useWm.getState().setTitle(win.id, inTrash ? "Trash" : `${basename(path) || "/"} — Files`);
  }, [path, inTrash, win.id]);

  /* live refresh */
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pathRef = useRef(path);
  pathRef.current = path;
  const onEv = useCallback((ev: { kind: string; [k: string]: unknown }) => {
    if (ev.kind !== "fs_change") return;
    const p = String(ev.path ?? "");
    const cur = pathRef.current;
    if (!cur) return;
    if (cur === TRASH ? p.includes("/Trash") : p === cur || dirname(p) === cur) {
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
      refreshTimer.current = setTimeout(() => load(cur, true), 250);
    }
  }, [load]);
  useOsEvents(onEv);
  useEffect(() => () => { if (refreshTimer.current) clearTimeout(refreshTimer.current); }, []);

  /* search */
  useEffect(() => {
    if (!query.trim() || inTrash) { setResults(null); setSearching(false); return; }
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const r = await api.get(`/api/os/fs/search?q=${encodeURIComponent(query.trim())}&root=${encodeURIComponent(path)}&limit=100`);
        setResults(normalizeList(r));
      } catch (e) {
        setResults([]);
        toast("Search failed", errMsg(e), "error");
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [query, path, inTrash]);

  /* sorted/visible */
  const shown = useMemo(() => {
    const base = results ?? entries.filter((e) => hidden || !(e.hidden ?? e.name.startsWith(".")));
    const k = sort.key;
    const cmp = (a: Entry, b: Entry) => {
      if ((a.type === "dir") !== (b.type === "dir")) return a.type === "dir" ? -1 : 1;
      let r = 0;
      if (k === "name") r = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
      else if (k === "size") r = (a.size ?? 0) - (b.size ?? 0);
      else if (k === "mtime") r = (a.mtime ?? 0) - (b.mtime ?? 0);
      else r = extOf(a.name).localeCompare(extOf(b.name)) || a.name.localeCompare(b.name);
      return r * sort.dir;
    };
    return [...base].sort(cmp);
  }, [entries, results, sort, hidden]);

  const byPath = useMemo(() => new Map(shown.map((e) => [e.path, e])), [shown]);
  const selected = useMemo(() => shown.filter((e) => sel.has(e.path)), [shown, sel]);
  const selSize = selected.reduce((a, e) => a + (e.type === "file" ? e.size ?? 0 : 0), 0);

  /* ---------- actions ---------- */
  const refresh = useCallback(() => path && load(path), [path, load]);

  const openEntry = useCallback((e: Entry, withApp?: "editor" | "media" | "images") => {
    if (inTrash) return;
    const wm = useWm.getState();
    if (e.type === "dir" && !withApp) return navigate(e.path);
    if (withApp) return void wm.open(withApp, { path: e.path });
    // user / built-in default app for this extension (the in-browser "browser" app takes URLs, not paths)
    const def = e.type !== "dir" ? getDefaultApp(e.name) : undefined;
    if (def && def !== "browser") return void wm.open(def, { path: e.path });
    const k = kindOf(e);
    if (k === "image") wm.open("images", { path: e.path });
    else if (k === "audio" || k === "video") wm.open("media", { path: e.path });
    else if (k === "text" || k === "code" || e.is_text) wm.open("editor", { path: e.path });
    else {
      const x = extOf(e.name);
      if (IMAGE_EXT.has(x)) wm.open("images", { path: e.path });
      else if (AUDIO_EXT.has(x) || VIDEO_EXT.has(x)) wm.open("media", { path: e.path });
      else if (e.type === "link") wm.open("editor", { path: e.path });
      else download([e]);
    }
  }, [inTrash, navigate]);

  function download(list: Entry[]) {
    list.filter((e) => e.type === "file").forEach((e) => {
      const a = document.createElement("a");
      a.href = api.url(`/api/os/fs/download?path=${encodeURIComponent(e.path)}`);
      a.download = e.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    });
  }

  const doClipboard = (cut: boolean, list: Entry[] = selected) => {
    if (!list.length || inTrash) return;
    clip = { paths: list.map((e) => e.path), cut };
    setClipTick((n) => n + 1);
    toast(cut ? "Cut" : "Copied", `${list.length} item${list.length > 1 ? "s" : ""}`);
  };

  const uniqueName = (dir: string, name: string): string => {
    const names = new Set(entries.map((e) => e.name));
    if (!names.has(name)) return name;
    const i = name.lastIndexOf(".");
    const stem = i > 0 ? name.slice(0, i) : name;
    const ext = i > 0 ? name.slice(i) : "";
    for (let n = 1; n < 1000; n++) {
      const c = `${stem} (${n})${ext}`;
      if (!names.has(c)) return c;
    }
    return name;
  };

  const doPaste = async (into = path) => {
    if (!clip || inTrash || !into) return;
    const c = clip;
    let fail = 0;
    for (const src of c.paths) {
      const dest = joinPath(into, uniqueName(into, basename(src)));
      try {
        await api.post(c.cut ? "/api/os/fs/move" : "/api/os/fs/copy", { src, dest });
      } catch (e) {
        fail++;
        toast("Paste failed", `${basename(src)}: ${errMsg(e)}`, "error");
      }
    }
    if (c.cut && !fail) clip = null;
    setClipTick((n) => n + 1);
    refresh();
  };

  const moveInto = async (paths: string[], dir: string) => {
    for (const src of paths) {
      if (src === dir || dir.startsWith(src + "/") || dirname(src) === dir) continue;
      try {
        await api.post("/api/os/fs/move", { src, dest: joinPath(dir, basename(src)) });
      } catch (e) {
        toast("Move failed", `${basename(src)}: ${errMsg(e)}`, "error");
      }
    }
    refresh();
  };

  const doTrash = async (list: Entry[]) => {
    if (!list.length) return;
    try {
      await api.post("/api/os/fs/delete", { paths: list.map((e) => e.path), permanent: false });
      toast("Moved to Trash", list.length === 1 ? list[0].name : `${list.length} items`);
      setSel(new Set());
    } catch (e) {
      toast("Could not delete", errMsg(e), "error");
    }
    refresh();
  };

  const doRename = async (e: Entry, name: string) => {
    setRenaming(null);
    const n = name.trim();
    if (!n || n === e.name) return;
    if (n.includes("/")) return toast("Invalid name", "Names cannot contain /", "warning");
    try {
      await api.post("/api/os/fs/rename", { path: e.path, new_name: n });
      setSel(new Set([joinPath(dirname(e.path), n)]));
    } catch (er) {
      toast("Rename failed", errMsg(er), "error");
    }
    refresh();
  };

  const newItem = async (kind: "dir" | "file") => {
    if (inTrash || !path) return;
    const name = uniqueName(path, kind === "dir" ? "New Folder" : "untitled.txt");
    const p = joinPath(path, name);
    try {
      if (kind === "dir") await api.post("/api/os/fs/mkdir", { path: p });
      else await api.post("/api/os/fs/write", { path: p, content: "" });
      await load(path, true);
      setSel(new Set([p]));
      setRenaming(p);
    } catch (e) {
      toast("Could not create", errMsg(e), "error");
    }
  };

  const showProps = async (e: Entry) => {
    setProps({ entry: e, stat: null });
    try {
      const st = await api.get(`/api/os/fs/stat?path=${encodeURIComponent(e.path)}`);
      setProps({ entry: e, stat: st });
    } catch (er) {
      setProps({ entry: e, stat: null, err: errMsg(er) });
    }
  };

  const restore = async (list: Entry[]) => {
    try {
      await api.post("/api/os/fs/trash/restore", { names: list.map((e) => e.name) });
      toast("Restored", `${list.length} item${list.length > 1 ? "s" : ""}`, "success");
    } catch (e) {
      toast("Restore failed", errMsg(e), "error");
    }
    refresh();
  };

  const emptyTrash = () =>
    setConfirm({
      title: "Empty Trash?", body: "All items in the Trash will be permanently deleted. This cannot be undone.", ok: "Empty Trash",
      run: async () => {
        try { await api.post("/api/os/fs/trash/empty", {}); toast("Trash emptied", undefined, "success"); } catch (e) { toast("Failed", errMsg(e), "error"); }
        refresh();
      },
    });

  const deletePermanently = (list: Entry[]) =>
    setConfirm({
      title: "Delete permanently?", body: `${list.length === 1 ? list[0].name : list.length + " items"} will be permanently deleted.`, ok: "Delete",
      run: async () => {
        try { await api.post("/api/os/fs/delete", { paths: list.map((e) => e.path), permanent: true }); } catch (e) { toast("Failed", errMsg(e), "error"); }
        refresh();
      },
    });

  /* ---------- selection ---------- */
  const select = (e: Entry, ev: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }) => {
    setCursor(e.path);
    if (ev.shiftKey && anchor) {
      const a = shown.findIndex((x) => x.path === anchor);
      const b = shown.findIndex((x) => x.path === e.path);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      setSel(new Set(shown.slice(lo, hi + 1).map((x) => x.path)));
    } else if (ev.ctrlKey || ev.metaKey) {
      setSel((s) => { const n = new Set(s); n.has(e.path) ? n.delete(e.path) : n.add(e.path); return n; });
      setAnchor(e.path);
    } else {
      setSel(new Set([e.path]));
      setAnchor(e.path);
    }
  };

  const gridCols = () => {
    const g = listRef.current?.querySelector<HTMLElement>("[data-grid]");
    if (!g) return 1;
    return getComputedStyle(g).gridTemplateColumns.split(" ").length || 1;
  };

  const onKey = (ev: React.KeyboardEvent) => {
    const t = ev.target as HTMLElement;
    if (t.tagName === "INPUT" || t.tagName === "TEXTAREA") return;
    const mod = ev.ctrlKey || ev.metaKey;
    const idx = cursor ? shown.findIndex((e) => e.path === cursor) : -1;
    const move = (d: number) => {
      ev.preventDefault();
      if (!shown.length) return;
      const ni = Math.max(0, Math.min(shown.length - 1, idx < 0 ? (d > 0 ? 0 : shown.length - 1) : idx + d));
      select(shown[ni], ev);
      listRef.current?.querySelector(`[data-path="${CSS.escape(shown[ni].path)}"]`)?.scrollIntoView({ block: "nearest" });
    };
    if (ev.key === "ArrowDown") move(view === "grid" ? gridCols() : 1);
    else if (ev.key === "ArrowUp") move(view === "grid" ? -gridCols() : -1);
    else if (ev.key === "ArrowRight" && view === "grid") move(1);
    else if (ev.key === "ArrowLeft" && view === "grid") move(-1);
    else if (ev.key === " " && !mod && !inTrash) { ev.preventDefault(); if (quick) setQuick(false); else if (selected.length >= 1) setQuick(true); }
    else if (ev.key === "Enter") { if (selected.length === 1) { ev.preventDefault(); openEntry(selected[0]); } else selected.forEach((e) => openEntry(e)); }
    else if (ev.key === "Delete") { ev.preventDefault(); inTrash ? deletePermanently(selected) : doTrash(selected); }
    else if (ev.key === "F2") { if (selected.length === 1 && !inTrash) { ev.preventDefault(); setRenaming(selected[0].path); } }
    else if (ev.key === "Backspace") { ev.preventDefault(); goUp(); }
    else if (mod && ev.key.toLowerCase() === "c") { ev.preventDefault(); doClipboard(false); }
    else if (mod && ev.key.toLowerCase() === "x") { ev.preventDefault(); doClipboard(true); }
    else if (mod && ev.key.toLowerCase() === "v") { ev.preventDefault(); doPaste(); }
    else if (mod && ev.key.toLowerCase() === "a") { ev.preventDefault(); setSel(new Set(shown.map((e) => e.path))); }
    else if (mod && ev.key.toLowerCase() === "l") { ev.preventDefault(); setEditPath(path); setTimeout(() => pathInputRef.current?.select(), 0); }
    else if (mod && ev.key.toLowerCase() === "f") { ev.preventDefault(); searchRef.current?.focus(); }
    else if (ev.key === "Escape") { setSel(new Set()); setQuery(""); }
    else if (mod && ev.shiftKey && ev.key.toLowerCase() === "n") { ev.preventDefault(); newItem("dir"); }
    else if (ev.altKey && ev.key === "ArrowLeft") goBack();
    else if (ev.altKey && ev.key === "ArrowRight") goFwd();
  };

  const goUp = () => {
    if (inTrash || !path || path === "/") return;
    navigate(dirname(path));
  };
  const goBack = () => {
    if (hist.i <= 0) return;
    const i = hist.i - 1;
    setHist({ ...hist, i });
    setPath(hist.stack[i]);
    setSel(new Set()); setQuery(""); setResults(null);
  };
  const goFwd = () => {
    if (hist.i >= hist.stack.length - 1) return;
    const i = hist.i + 1;
    setHist({ ...hist, i });
    setPath(hist.stack[i]);
    setSel(new Set()); setQuery(""); setResults(null);
  };

  /* ---------- context menus ---------- */
  const entryMenu = (e: Entry, selected: Entry[]): MenuItem[] => {
    const many = selected.length > 1;
    if (inTrash) {
      return [
        { label: "Restore", icon: <Undo2 size={14} />, onClick: () => restore(selected.length ? selected : [e]) },
        { label: "Delete permanently", icon: <Trash2 size={14} />, danger: true, onClick: () => deletePermanently(selected.length ? selected : [e]) },
      ];
    }
    const isDir = e.type === "dir";
    return [
      { label: isDir ? "Open" : many ? "Open all" : "Open", icon: <FolderOpen size={14} />, shortcut: "Enter", onClick: () => (many ? selected.forEach((x) => openEntry(x)) : openEntry(e)) },
      ...(!isDir && !many ? [{
        label: "Open with", icon: <ArrowRight size={14} />,
        submenu: [
          { label: "Code Editor", icon: <Code2 size={14} />, onClick: () => openEntry(e, "editor") },
          { label: "Media Player", icon: <Music2 size={14} />, onClick: () => openEntry(e, "media") },
          { label: "Images", icon: <ImageIcn size={14} />, onClick: () => openEntry(e, "images") },
        ] as MenuItem[],
      }] : []),
      ...(isDir && !many ? [{ label: "Open in Terminal", icon: <ChevronRight size={14} />, onClick: () => useWm.getState().open("terminal", { cwd: e.path }) }] : []),
      { sep: true, label: "" },
      { label: "Cut", icon: <Scissors size={14} />, shortcut: "Ctrl+X", onClick: () => doClipboard(true, selected) },
      { label: "Copy", icon: <Copy size={14} />, shortcut: "Ctrl+C", onClick: () => doClipboard(false, selected) },
      ...(isDir && !many ? [{ label: "Paste into folder", icon: <Clipboard size={14} />, disabled: !clip, onClick: () => doPaste(e.path) }] : []),
      { label: "Rename", icon: <Pencil size={14} />, shortcut: "F2", disabled: many, onClick: () => setRenaming(e.path) },
      { sep: true, label: "" },
      { label: "Copy path", icon: <FileIcn size={14} />, disabled: many, onClick: () => navigator.clipboard?.writeText(e.path).then(() => toast("Path copied")).catch(() => toast("Clipboard unavailable", undefined, "warning")) },
      { label: "Download", icon: <Download size={14} />, disabled: !selected.some((x) => x.type === "file"), onClick: () => download(selected) },
      { label: "Properties", icon: <Info size={14} />, disabled: many, onClick: () => showProps(e) },
      { sep: true, label: "" },
      { label: "Move to Trash", icon: <Trash2 size={14} />, shortcut: "Del", danger: true, onClick: () => doTrash(selected) },
    ];
  };
  const bgMenu = (): MenuItem[] => inTrash
    ? [{ label: "Empty Trash", icon: <Trash2 size={14} />, danger: true, disabled: !entries.length, onClick: emptyTrash }, { label: "Refresh", icon: <RefreshCw size={14} />, onClick: refresh }]
    : [
      { label: "New Folder", icon: <FolderPlus size={14} />, shortcut: "Ctrl+Shift+N", onClick: () => newItem("dir") },
      { label: "New File", icon: <FilePlus size={14} />, onClick: () => newItem("file") },
      { sep: true, label: "" },
      { label: "Paste", icon: <Clipboard size={14} />, shortcut: "Ctrl+V", disabled: !clip, onClick: () => doPaste() },
      { label: "Select all", icon: <Check size={14} />, shortcut: "Ctrl+A", onClick: () => setSel(new Set(shown.map((e) => e.path))) },
      { label: hidden ? "Hide hidden files" : "Show hidden files", icon: hidden ? <EyeOff size={14} /> : <Eye size={14} />, onClick: toggleHidden },
      { label: "Refresh", icon: <RefreshCw size={14} />, onClick: refresh },
      { label: "Open in Terminal", icon: <ChevronRight size={14} />, onClick: () => useWm.getState().open("terminal", { cwd: path }) },
    ];
  void clipTick;

  /* ---------- drag & drop ---------- */
  const onDragStartEntry = (ev: React.DragEvent, e: Entry) => {
    const paths = sel.has(e.path) ? [...sel] : [e.path];
    if (!sel.has(e.path)) setSel(new Set([e.path]));
    ev.dataTransfer.setData("application/x-oa-paths", JSON.stringify(paths));
    ev.dataTransfer.setData("text/plain", paths.join("\n"));
    ev.dataTransfer.effectAllowed = "copyMove";
  };
  const hasInternal = (ev: React.DragEvent) => ev.dataTransfer.types.includes("application/x-oa-paths");
  const onDropOn = (ev: React.DragEvent, dir: string) => {
    ev.preventDefault();
    ev.stopPropagation();
    setDropTarget(null);
    setDropFiles(false);
    if (inTrash) return;
    const raw = ev.dataTransfer.getData("application/x-oa-paths");
    if (raw) {
      try { moveInto(JSON.parse(raw) as string[], dir); } catch { /* ignore */ }
      return;
    }
    const files = Array.from(ev.dataTransfer.files);
    if (files.length) uploadFiles(files, dir);
  };
  const uploadFiles = async (files: File[], dir: string) => {
    toast("Uploading", `${files.length} file${files.length > 1 ? "s" : ""}…`);
    let ok = 0;
    for (const f of files) {
      try { await api.upload("/api/os/fs/upload", dir, f); ok++; } catch (e) { toast("Upload failed", `${f.name}: ${errMsg(e)}`, "error"); }
    }
    if (ok) toast("Uploaded", `${ok} file${ok > 1 ? "s" : ""}`, "success");
    refresh();
  };

  /* ---------- rubber band ---------- */
  const [band, setBand] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const onBgMouseDown = (ev: React.MouseEvent) => {
    if (ev.button !== 0 || (ev.target as HTMLElement).closest("[data-path]")) return;
    const host = listRef.current;
    if (!host) return;
    const r = host.getBoundingClientRect();
    const sx = ev.clientX - r.left + host.scrollLeft;
    const sy = ev.clientY - r.top + host.scrollTop;
    const base = ev.ctrlKey || ev.metaKey ? new Set(sel) : new Set<string>();
    if (!base.size) setSel(new Set());
    let moved = false;
    const mv = (m: MouseEvent) => {
      const x = m.clientX - r.left + host.scrollLeft;
      const y = m.clientY - r.top + host.scrollTop;
      if (!moved && Math.abs(x - sx) + Math.abs(y - sy) < 4) return;
      moved = true;
      const b = { x0: Math.min(sx, x), y0: Math.min(sy, y), x1: Math.max(sx, x), y1: Math.max(sy, y) };
      setBand(b);
      const next = new Set(base);
      host.querySelectorAll<HTMLElement>("[data-path]").forEach((el) => {
        const er = el.getBoundingClientRect();
        const ex0 = er.left - r.left + host.scrollLeft, ey0 = er.top - r.top + host.scrollTop;
        if (ex0 < b.x1 && ex0 + er.width > b.x0 && ey0 < b.y1 && ey0 + er.height > b.y0) next.add(el.dataset.path!);
      });
      setSel(next);
    };
    const up = () => { setBand(null); window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", up); };
    window.addEventListener("mousemove", mv);
    window.addEventListener("mouseup", up);
    rootRef.current?.focus();
  };

  /* ---------- UI pieces ---------- */
  const crumbs = useMemo(() => {
    if (inTrash) return [{ name: "Trash", path: TRASH }];
    const parts = path.split("/").filter(Boolean);
    return [{ name: "/", path: "/" }, ...parts.map((p, i) => ({ name: p, path: "/" + parts.slice(0, i + 1).join("/") }))];
  }, [path, inTrash]);

  const sortBtn = (key: SortKey, label: string, cls = "") => (
    <button
      onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : 1 }))}
      className={`flex items-center gap-1 text-left text-[11px] font-medium uppercase tracking-wide opacity-70 hover:opacity-100 ${cls}`}
      aria-label={`Sort by ${label}`}
    >
      {label}
      {sort.key === key && (sort.dir === 1 ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
    </button>
  );

  const iconBtn = "grid h-8 w-8 place-items-center rounded-lg transition-colors hover:bg-white/10 active:bg-white/15 disabled:opacity-30 disabled:hover:bg-transparent focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]";

  const renderName = (e: Entry) =>
    renaming === e.path ? (
      <input
        autoFocus
        defaultValue={e.name}
        aria-label="Rename"
        onFocus={(ev) => { const i = e.name.lastIndexOf("."); ev.currentTarget.setSelectionRange(0, i > 0 && e.type !== "dir" ? i : e.name.length); }}
        onClick={(ev) => ev.stopPropagation()}
        onDoubleClick={(ev) => ev.stopPropagation()}
        onKeyDown={(ev) => {
          ev.stopPropagation();
          if (ev.key === "Enter") doRename(e, ev.currentTarget.value);
          else if (ev.key === "Escape") setRenaming(null);
        }}
        onBlur={(ev) => doRename(e, ev.currentTarget.value)}
        className="w-full min-w-0 rounded border bg-black/40 px-1 py-0.5 text-[13px] outline-none"
        style={{ borderColor: "var(--oa-accent)" }}
      />
    ) : (
      <span className="truncate">{e.name}</span>
    );

  const itemProps = (e: Entry) => ({
    "data-path": e.path,
    draggable: renaming !== e.path && !inTrash,
    onDragStart: (ev: React.DragEvent) => onDragStartEntry(ev, e),
    onClick: (ev: React.MouseEvent) => { ev.stopPropagation(); select(e, ev); rootRef.current?.focus(); },
    onDoubleClick: () => openEntry(e),
    onContextMenu: (ev: React.MouseEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (!sel.has(e.path)) { setSel(new Set([e.path])); setAnchor(e.path); }
      setCursor(e.path);
      const list = sel.has(e.path) ? selected : [e];
      setCtx({ x: ev.clientX, y: ev.clientY, items: entryMenu(e, list) });
    },
    onDragOver: (ev: React.DragEvent) => { if (e.type === "dir" && hasInternal(ev) && !sel.has(e.path)) { ev.preventDefault(); ev.stopPropagation(); setDropTarget(e.path); } },
    onDragLeave: () => setDropTarget((d) => (d === e.path ? null : d)),
    onDrop: (ev: React.DragEvent) => { if (e.type === "dir" && !sel.has(e.path)) onDropOn(ev, e.path); },
  });
  const emptyState = loading ? (
    <div className="flex h-full flex-col items-center justify-center gap-2 opacity-70"><Loader2 className="animate-spin" size={22} /><span className="text-sm">Loading…</span></div>
  ) : error ? (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <AlertTriangle size={28} className="text-amber-400" />
      <div className="text-sm font-medium">Couldn’t load this folder</div>
      <div className="max-w-sm text-xs opacity-70">{error}</div>
      <button onClick={refresh} className="rounded-lg px-3 py-1.5 text-xs" style={{ background: "var(--oa-accent)" }}>Retry</button>
    </div>
  ) : shown.length === 0 ? (
    <div className="flex h-full flex-col items-center justify-center gap-2 opacity-60">
      {inTrash ? <Trash2 size={34} /> : results ? <Search size={34} /> : <FolderOpen size={34} />}
      <span className="text-sm">{inTrash ? "Trash is empty" : results ? "No matches" : "This folder is empty"}</span>
    </div>
  ) : null;

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      onKeyDown={onKey}
      onDragOver={(ev) => { if (ev.dataTransfer.types.includes("Files")) { ev.preventDefault(); setDropFiles(true); } }}
      onDragLeave={(ev) => { if (!ev.currentTarget.contains(ev.relatedTarget as Node)) setDropFiles(false); }}
      onDrop={(ev) => onDropOn(ev, path)}
      className="relative flex h-full min-h-0 w-full flex-col text-[13px] outline-none"
      style={{ color: "var(--oa-text-primary)" }}
      aria-label="File manager"
    >
      {/* toolbar */}
      <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1.5" style={{ borderColor: "var(--oa-border)" }}>
        {narrow && <button className={iconBtn} onClick={() => setSideOpen((s) => !s)} aria-label="Toggle sidebar"><PanelLeft size={16} /></button>}
        <button className={iconBtn} onClick={goBack} disabled={hist.i <= 0} aria-label="Back"><ArrowLeft size={16} /></button>
        <button className={iconBtn} onClick={goFwd} disabled={hist.i >= hist.stack.length - 1} aria-label="Forward"><ArrowRight size={16} /></button>
        <button className={iconBtn} onClick={goUp} disabled={inTrash || path === "/"} aria-label="Up one level"><ArrowUp size={16} /></button>

        <div
          className="mx-1 flex h-8 min-w-0 flex-1 items-center rounded-lg px-1"
          style={{ background: "rgba(255,255,255,0.06)", border: "1px solid var(--oa-border)" }}
          onClick={(ev) => { if (ev.target === ev.currentTarget && !inTrash) { setEditPath(path); setTimeout(() => pathInputRef.current?.select(), 0); } }}
        >
          {editPath !== null ? (
            <input
              ref={pathInputRef}
              autoFocus
              value={editPath}
              aria-label="Path"
              onChange={(e) => setEditPath(e.target.value)}
              onBlur={() => setEditPath(null)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") { const v = editPath.trim(); setEditPath(null); if (v) navigate(v); rootRef.current?.focus(); }
                else if (e.key === "Escape") { setEditPath(null); rootRef.current?.focus(); }
              }}
              className="h-full w-full bg-transparent px-2 font-mono text-xs outline-none"
            />
          ) : (
            <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center overflow-x-auto whitespace-nowrap [scrollbar-width:none]" ref={(el) => { if (el) el.scrollLeft = el.scrollWidth; }}>
              {crumbs.map((c, i) => (
                <span key={c.path} className="flex items-center">
                  {i > 0 && <ChevronRight size={12} className="opacity-40" />}
                  <button
                    onClick={() => navigate(c.path)}
                    onDragOver={(ev) => { if (hasInternal(ev) && !inTrash) { ev.preventDefault(); setDropTarget(c.path); } }}
                    onDragLeave={() => setDropTarget(null)}
                    onDrop={(ev) => onDropOn(ev, c.path)}
                    className={`rounded-md px-1.5 py-0.5 text-xs hover:bg-white/10 ${dropTarget === c.path ? "bg-white/20" : ""} ${i === crumbs.length - 1 ? "font-semibold" : "opacity-80"}`}
                  >
                    {c.name}
                  </button>
                </span>
              ))}
            </nav>
          )}
        </div>

        {!narrow && (
          <div className="relative">
            <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 opacity-50" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") { setQuery(""); rootRef.current?.focus(); } }}
              placeholder="Search"
              aria-label="Search files"
              className="h-8 w-36 rounded-lg bg-white/[0.06] pl-7 pr-6 text-xs outline-none transition-all focus:w-48"
              style={{ border: "1px solid var(--oa-border)" }}
            />
            {searching ? <Loader2 size={12} className="absolute right-2 top-1/2 -translate-y-1/2 animate-spin opacity-60" /> : query && (
              <button onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-1.5 top-1/2 -translate-y-1/2 opacity-60 hover:opacity-100"><X size={12} /></button>
            )}
          </div>
        )}
        <button className={iconBtn} onClick={() => setViewP(view === "list" ? "grid" : "list")} aria-label={view === "list" ? "Switch to grid view" : "Switch to list view"} title="Toggle view">
          {view === "list" ? <Grid3x3 size={16} /> : <List size={16} />}
        </button>
        <button className={iconBtn} onClick={toggleHidden} aria-label="Toggle hidden files" aria-pressed={hidden} title="Hidden files">
          {hidden ? <Eye size={16} /> : <EyeOff size={16} />}
        </button>
        <button className={iconBtn} onClick={refresh} aria-label="Refresh"><RefreshCw size={15} className={loading ? "animate-spin" : ""} /></button>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* sidebar */}
        <AnimatePresence initial={false}>
          {(!narrow || sideOpen) && (
            <motion.aside
              initial={narrow ? { width: 0, opacity: 0 } : false}
              animate={{ width: narrow ? 168 : 176, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={{ duration: 0.15 }}
              className={`shrink-0 overflow-y-auto overflow-x-hidden border-r p-2 ${narrow ? "absolute bottom-0 left-0 top-[45px] z-20" : ""}`}
              style={{ borderColor: "var(--oa-border)", background: narrow ? "var(--oa-bg-elevated)" : "transparent" }}
              aria-label="Places"
            >
              <div className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wider opacity-50">Places</div>
              {places.filter((p) => p.id !== "trash").map((p) => {
                const Ico = PLACE_ICON[p.id] ?? FolderOpen;
                const active = path === p.path;
                return (
                  <button
                    key={p.id}
                    onClick={() => { navigate(p.path); if (narrow) setSideOpen(false); }}
                    onDragOver={(ev) => { if (hasInternal(ev)) { ev.preventDefault(); setDropTarget(p.path); } }}
                    onDragLeave={() => setDropTarget(null)}
                    onDrop={(ev) => onDropOn(ev, p.path)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-white/10 ${active ? "bg-white/15 font-medium" : ""} ${dropTarget === p.path ? "ring-1 ring-[var(--oa-accent)]" : ""}`}
                    aria-current={active ? "page" : undefined}
                  >
                    <Ico size={15} style={{ color: active ? "var(--oa-accent)" : undefined }} className={active ? "" : "opacity-70"} />
                    <span className="truncate">{p.name}</span>
                  </button>
                );
              })}
              <div className="my-2 h-px" style={{ background: "var(--oa-border)" }} />
              <button
                onClick={() => { navigate(TRASH); if (narrow) setSideOpen(false); }}
                className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-white/10 ${inTrash ? "bg-white/15 font-medium" : ""}`}
              >
                <Trash2 size={15} className="opacity-70" />
                <span>Trash</span>
              </button>
              {error && !places.length && <div className="mt-3 px-2 text-[11px] text-amber-400">Backend unreachable</div>}
            </motion.aside>
          )}
        </AnimatePresence>

        {/* content */}
        <div className="relative flex min-w-0 flex-1 flex-col">
          {inTrash && (
            <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5" style={{ borderColor: "var(--oa-border)", background: "rgba(255,255,255,0.03)" }}>
              <Trash2 size={14} className="opacity-70" />
              <span className="flex-1 text-xs opacity-80">Items in Trash</span>
              <button disabled={!selected.length} onClick={() => restore(selected)} className="flex items-center gap-1 rounded-md px-2 py-1 text-xs hover:bg-white/10 disabled:opacity-30"><Undo2 size={13} />Restore</button>
              <button disabled={!entries.length} onClick={emptyTrash} className="flex items-center gap-1 rounded-md px-2 py-1 text-xs text-red-400 hover:bg-red-500/15 disabled:opacity-30"><Trash2 size={13} />Empty</button>
            </div>
          )}
          {view === "list" && !emptyState && (
            <div className="grid shrink-0 items-center gap-2 border-b px-3 py-1.5" style={{ borderColor: "var(--oa-border)", gridTemplateColumns: narrow ? "minmax(0,1fr) 72px" : "minmax(0,1fr) 84px 110px 90px" }}>
              {sortBtn("name", results ? "Name / Location" : "Name")}
              {sortBtn("size", "Size", "justify-end")}
              {!narrow && sortBtn("mtime", inTrash ? "Deleted" : "Modified")}
              {!narrow && sortBtn("type", "Type")}
            </div>
          )}
          <div
            ref={listRef}
            className="relative min-h-0 flex-1 overflow-auto"
            onMouseDown={onBgMouseDown}
            onContextMenu={(ev) => { ev.preventDefault(); setSel(new Set()); setCtx({ x: ev.clientX, y: ev.clientY, items: bgMenu() }); }}
            onDragOver={(ev) => { if (hasInternal(ev)) ev.preventDefault(); }}
            role="listbox"
            aria-multiselectable
            aria-label="Files"
          >
            {emptyState ?? (view === "list" ? (
              <div className="p-1">
                {shown.map((e) => {
                  const on = sel.has(e.path);
                  return (
                    <div
                      key={e.path}
                      {...itemProps(e)}
                      role="option"
                      aria-selected={on}
                      className={`grid cursor-default select-none items-center gap-2 rounded-lg px-2 py-1 transition-colors ${on ? "bg-[color-mix(in_srgb,var(--oa-accent)_35%,transparent)]" : "hover:bg-white/[0.07]"} ${dropTarget === e.path ? "ring-1 ring-[var(--oa-accent)] bg-white/10" : ""} ${cursor === e.path ? "outline outline-1 -outline-offset-1 outline-white/20" : ""} ${clip?.cut && clip.paths.includes(e.path) ? "opacity-50" : ""}`}
                      style={{ gridTemplateColumns: narrow ? "minmax(0,1fr) 72px" : "minmax(0,1fr) 84px 110px 90px" }}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="grid h-7 w-7 shrink-0 place-items-center">
                          {kindOf(e) === "image" && e.type !== "dir" && !inTrash && (e.size ?? 0) < 8_000_000 ? (
                            <Thumb path={e.path} size={26} />
                          ) : <FileIcon entry={e} size={18} />}
                        </div>
                        <div className="min-w-0 flex-1">
                          {renderName(e)}
                          {results && <div className="truncate text-[10px] opacity-50">{dirname(e.path)}</div>}
                          {inTrash && e.original_path && <div className="truncate text-[10px] opacity-50">{e.original_path}</div>}
                        </div>
                      </div>
                      <div className="text-right text-xs opacity-70">{e.type === "dir" ? "—" : fmtBytes(e.size)}</div>
                      {!narrow && <div className="truncate text-xs opacity-70">{fmtDate(inTrash ? e.deleted_at : e.mtime)}</div>}
                      {!narrow && <div className="truncate text-xs opacity-70">{e.type === "dir" ? "Folder" : extOf(e.name).toUpperCase() || "File"}</div>}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div data-grid className="grid gap-1 p-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))" }}>
                {shown.map((e) => {
                  const on = sel.has(e.path);
                  return (
                    <div
                      key={e.path}
                      {...itemProps(e)}
                      role="option"
                      aria-selected={on}
                      title={e.name}
                      className={`flex cursor-default select-none flex-col items-center gap-1 rounded-xl p-2 text-center transition-colors ${on ? "bg-[color-mix(in_srgb,var(--oa-accent)_35%,transparent)]" : "hover:bg-white/[0.07]"} ${dropTarget === e.path ? "ring-1 ring-[var(--oa-accent)] bg-white/10" : ""} ${clip?.cut && clip.paths.includes(e.path) ? "opacity-50" : ""}`}
                    >
                      <div className="grid h-16 w-full place-items-center overflow-hidden rounded-lg">
                        {kindOf(e) === "image" && !inTrash ? <Thumb path={e.path} size={64} fill /> : <FileIcon entry={e} size={44} />}
                      </div>
                      <div className="w-full text-xs leading-tight [overflow-wrap:anywhere] line-clamp-2">{renderName(e)}</div>
                    </div>
                  );
                })}
              </div>
            ))}
            {band && (
              <div className="pointer-events-none absolute z-10 rounded-sm border" style={{ left: band.x0, top: band.y0, width: band.x1 - band.x0, height: band.y1 - band.y0, borderColor: "var(--oa-accent)", background: "color-mix(in srgb, var(--oa-accent) 20%, transparent)" }} />
            )}
          </div>

          {/* status */}
          <div className="flex shrink-0 items-center gap-3 border-t px-3 py-1 text-[11px] opacity-80" style={{ borderColor: "var(--oa-border)" }}>
            <span>{shown.length} item{shown.length === 1 ? "" : "s"}{results ? " found" : ""}</span>
            {selected.length > 0 && <span>{selected.length} selected{selSize ? ` · ${fmtBytes(selSize)}` : ""}</span>}
            <span className="flex-1" />
            {clip && <span className="opacity-70">{clip.cut ? "Cut" : "Copied"}: {clip.paths.length}</span>}
            {usage && !narrow && <span>{fmtBytes(usage.free)} free of {fmtBytes(usage.total)}</span>}
          </div>
        </div>
      </div>

      <AnimatePresence>
        {dropFiles && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="pointer-events-none absolute inset-2 z-30 grid place-items-center rounded-2xl border-2 border-dashed" style={{ borderColor: "var(--oa-accent)", background: "color-mix(in srgb, var(--oa-accent) 14%, transparent)" }}>
            <div className="flex flex-col items-center gap-2"><Download size={30} /><span className="text-sm font-medium">Drop to upload to {basename(path) || "/"}</span></div>
          </motion.div>
        )}
      </AnimatePresence>

      {ctx && <ContextMenu x={ctx.x} y={ctx.y} items={ctx.items} onClose={() => setCtx(null)} />}

      <AnimatePresence>
        {quick && selected[0] && <QuickLook key={selected[0].path} entry={selected[0]} onClose={() => { setQuick(false); rootRef.current?.focus(); }} onOpen={() => openEntry(selected[0])} />}
        {props && (
          <Modal onClose={() => setProps(null)} title="Properties">
            <div className="flex items-center gap-3 pb-3">
              <FileIcon entry={props.entry} size={36} />
              <div className="min-w-0"><div className="truncate font-medium">{props.entry.name}</div><div className="text-xs opacity-60">{props.entry.type === "dir" ? "Folder" : props.entry.mime || "File"}</div></div>
            </div>
            <dl className="grid grid-cols-[90px_1fr] gap-x-3 gap-y-1.5 text-xs">
              {(() => {
                const s = { ...props.entry, ...(props.stat ?? {}) } as any;
                const rows: [string, string][] = [
                  ["Location", dirname(s.path ?? props.entry.path)],
                  ["Size", s.size != null ? `${fmtBytes(s.size)} (${s.size.toLocaleString()} bytes)` : "—"],
                  ["Modified", s.mtime ? new Date(s.mtime * (s.mtime < 1e12 ? 1000 : 1)).toLocaleString() : "—"],
                  ["Permissions", s.mode != null ? (typeof s.mode === "number" ? (s.mode & 0o777).toString(8) : String(s.mode)) : "—"],
                  ["Type", s.mime || s.type || "—"],
                ];
                if (s.owner || s.user) rows.push(["Owner", String(s.owner ?? s.user)]);
                return rows.map(([k, v]) => (<div key={k} className="contents"><dt className="opacity-60">{k}</dt><dd className="break-all">{v}</dd></div>));
              })()}
            </dl>
            {props.err && <div className="mt-3 text-xs text-amber-400">{props.err}</div>}
          </Modal>
        )}
        {confirm && (
          <Modal onClose={() => setConfirm(null)} title={confirm.title}>
            <p className="text-sm opacity-80">{confirm.body}</p>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setConfirm(null)} className="rounded-lg px-3 py-1.5 text-xs hover:bg-white/10">Cancel</button>
              <button autoFocus onClick={() => { const c = confirm; setConfirm(null); c.run(); }} className="rounded-lg bg-red-500/80 px-3 py-1.5 text-xs font-medium hover:bg-red-500">{confirm.ok}</button>
            </div>
          </Modal>
        )}
      </AnimatePresence>
    </div>
  );
}

function Thumb({ path, size, fill }: { path: string; size: number; fill?: boolean }) {
  const [bad, setBad] = useState(false);
  if (bad) return <ImageIcn size={size * 0.6} color="#f472b6" />;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={rawUrl(api, path)}
      alt=""
      loading="lazy"
      draggable={false}
      onError={() => setBad(true)}
      className={fill ? "h-full w-full object-cover" : "rounded object-cover"}
      style={fill ? undefined : { width: size, height: size }}
    />
  );
}

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 z-40 grid place-items-center bg-black/40 p-4" onMouseDown={onClose}>
      <motion.div
        role="dialog" aria-label={title}
        initial={{ scale: 0.95, y: 8 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.95 }}
        onMouseDown={(e) => e.stopPropagation()}
        className="oa-glass w-full max-w-sm p-4" style={{ background: "var(--oa-bg-elevated)", borderRadius: 16 }}
      >
        <div className="mb-3 flex items-center justify-between"><h2 className="text-sm font-semibold">{title}</h2><button onClick={onClose} aria-label="Close" className="opacity-60 hover:opacity-100"><X size={15} /></button></div>
        {children}
      </motion.div>
    </motion.div>
  );
}

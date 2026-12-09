"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, ChevronDown, ChevronRight, File as FileIcon, Folder, FolderOpen, Link2, Loader2, Lock, PackagePlus, PackageOpen, Plus, ShieldAlert, X } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { useWm } from "@/os/wm";
import { toast } from "@/os/toast";
import { Empty, ErrorBox } from "../_ui";
import { basename, dirname, errMsg, fmtBytes } from "../_shared/util";
import { btn, card, cx, input, muted, IconBtn } from "../_ax/kit";

interface Ent { name: string; size: number; csize: number; dir: boolean; mtime: number; link: boolean; special: boolean; encrypted: boolean; safe: boolean }
interface Listing { path: string; kind: string; entries: Ent[]; truncated: boolean; count: number; total_size: number; archive_size: number; encrypted: boolean }
interface Job { id: string; kind: string; state: "running" | "done" | "error" | "cancelled"; done: number; total: number; message: string; result: Record<string, any> | null }
interface Node { key: string; name: string; dir: boolean; size: number; ent?: Ent; children: Node[]; depth: number }

const FORMATS = [["zip", ".zip"], ["tar.gz", ".tar.gz"], ["tar.bz2", ".tar.bz2"], ["tar.xz", ".tar.xz"], ["tar", ".tar"]] as const;
const norm = (n: string) => n.replace(/\\/g, "/").split("/").filter((p) => p && p !== ".").join("/");

function buildTree(entries: Ent[]): Node[] {
  const root: Node = { key: "", name: "", dir: true, size: 0, children: [], depth: -1 };
  const map = new Map<string, Node>([["", root]]);
  const ensure = (key: string, dir: boolean): Node => {
    let n = map.get(key);
    if (n) return n;
    const i = key.lastIndexOf("/");
    const parent = ensure(i < 0 ? "" : key.slice(0, i), true);
    n = { key, name: key.slice(i + 1), dir, size: 0, children: [], depth: parent.depth + 1 };
    parent.children.push(n); map.set(key, n);
    return n;
  };
  for (const e of entries) {
    const key = norm(e.name);
    if (!key) continue;
    const n = ensure(key, e.dir);
    n.ent = e; n.dir = n.dir || e.dir;
  }
  const sum = (n: Node): number => { n.size = n.dir ? n.children.reduce((a, c) => a + sum(c), 0) : n.ent?.size ?? 0; n.children.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true })); return n.size; };
  sum(root);
  return root.children;
}

export default function ArchivesApp({ args }: AppProps) {
  const [tab, setTab] = useState<"open" | "create">(Array.isArray(args?.sources) ? "create" : "open");
  const [path, setPath] = useState<string>(typeof args?.path === "string" ? (args.path as string) : "");
  const [pathInput, setPathInput] = useState("");
  const [list, setList] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [dest, setDest] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const [password, setPassword] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const [sources, setSources] = useState<string[]>(Array.isArray(args?.sources) ? (args!.sources as string[]) : []);
  const [srcInput, setSrcInput] = useState("");
  const [fmt, setFmt] = useState<(typeof FORMATS)[number][0]>("zip");
  const [outName, setOutName] = useState("");
  const [drag, setDrag] = useState(false);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPoll = () => { if (poll.current) clearInterval(poll.current); poll.current = null; };
  useEffect(() => stopPoll, []);

  const track = useCallback((id: string, onDone?: (j: Job) => void) => {
    stopPoll();
    const tick = async () => {
      try {
        const j = await api.get<Job>(`/api/os/archive/jobs/${id}`);
        setJob(j);
        if (j.state !== "running") { stopPoll(); onDone?.(j); }
      } catch (e) { stopPoll(); setJob({ id, kind: "", state: "error", done: 0, total: 0, message: errMsg(e), result: null }); }
    };
    void tick();
    poll.current = setInterval(tick, 400);
  }, []);

  const load = useCallback(async (p: string) => {
    if (!p) return;
    setLoading(true); setError(""); setList(null); setSel(new Set()); setOpen(new Set()); setJob(null);
    try {
      const r = await api.get<Listing>(`/api/os/archive/list?path=${encodeURIComponent(p)}`);
      setList(r);
      const stem = basename(r.path).replace(/\.(tar\.(gz|bz2|xz)|tgz|tbz2|txz|tar|zip)$/i, "");
      setDest(`${dirname(r.path)}/${stem}`);
      const roots = new Set<string>(); buildTree(r.entries).forEach((n) => n.dir && roots.add(n.key)); setOpen(roots);
    } catch (e) { setError(errMsg(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { if (path) void load(path); }, [path, load]);

  const tree = useMemo(() => (list ? buildTree(list.entries) : []), [list]);
  const rows = useMemo(() => {
    const out: Node[] = [];
    const walk = (ns: Node[]) => ns.forEach((n) => { out.push(n); if (n.dir && open.has(n.key)) walk(n.children); });
    walk(tree);
    return out;
  }, [tree, open]);

  const toggleSel = (n: Node) => setSel((s) => { const x = new Set(s); x.has(n.key) ? x.delete(n.key) : x.add(n.key); return x; });
  const extract = (members: string[] | null) => {
    if (!list) return;
    setJob({ id: "", kind: "extract", state: "running", done: 0, total: 1, message: "", result: null });
    api.post<{ job: string; dest: string }>("/api/os/archive/extract", { path: list.path, dest, members, overwrite, password: password || null })
      .then((r) => track(r.job, (j) => {
        if (j.state === "done" && j.result) {
          const x = j.result;
          toast("Extracted", `${x.files} file(s) to ${basename(x.dest)}${x.skipped_unsafe || x.skipped_links ? ` · ${x.skipped_unsafe + x.skipped_links} unsafe entries skipped` : ""}`, "success");
        } else if (j.state === "error") toast("Extraction failed", j.message, "error");
      }))
      .catch((e) => { setJob(null); toast("Could not start extraction", errMsg(e), "error"); });
  };
  const create = () => {
    if (!sources.length || !outName.trim()) return;
    const ext = FORMATS.find((f) => f[0] === fmt)![1];
    const base = outName.trim();
    const full = base.startsWith("/") || base.startsWith("~") ? base : `${dirname(sources[0])}/${base}`;
    setJob({ id: "", kind: "create", state: "running", done: 0, total: 1, message: "", result: null });
    api.post<{ job: string; dest: string }>("/api/os/archive/create", { sources, dest: full.endsWith(ext) ? full : full + ext, format: fmt })
      .then((r) => track(r.job, (j) => {
        if (j.state === "done" && j.result) { toast("Archive created", `${basename(j.result.path)} · ${fmtBytes(j.result.size)}`, "success"); setPath(j.result.path); setTab("open"); }
        else if (j.state === "error") toast("Could not create archive", j.message, "error");
      }))
      .catch((e) => { setJob(null); toast("Could not create archive", errMsg(e), "error"); });
  };
  const addSources = (ps: string[]) => { setSources((s) => [...new Set([...s, ...ps])]); setTab("create"); if (!outName && ps[0]) setOutName(basename(ps[0]).replace(/\.[^.]+$/, "") || "archive"); };
  useEffect(() => { if (sources.length && !outName) setOutName(basename(sources[0]).replace(/\.[^.]+$/, "") || "archive"); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setDrag(false);
    try {
      const raw = e.dataTransfer.getData("application/x-oa-paths"); if (!raw) return;
      const ps = JSON.parse(raw) as string[];
      if (tab === "open" && ps.length === 1 && /\.(zip|tar|tgz|tbz2|txz|tar\.(gz|bz2|xz))$/i.test(ps[0])) setPath(ps[0]); else addSources(ps);
    } catch { /* ignore */ }
  };

  const pct = job && job.total ? Math.min(100, Math.round((job.done / job.total) * 100)) : 0;
  const busy = job?.state === "running";

  return (
    <div className={cx("relative flex h-full min-h-0 flex-col text-[var(--oa-text-primary)]", drag && "outline outline-2 -outline-offset-2 outline-[var(--oa-accent)]")}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("application/x-oa-paths")) { e.preventDefault(); setDrag(true); } }} onDragLeave={() => setDrag(false)} onDrop={onDrop}>
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--oa-border)] p-2.5">
        <div role="tablist" aria-label="Mode" className="inline-flex rounded-lg border border-[var(--oa-border)] bg-[var(--oa-sunken)] p-0.5">
          {([["open", "Open archive", PackageOpen], ["create", "Create archive", PackagePlus]] as const).map(([id, l, I]) => (
            <button key={id} role="tab" type="button" aria-selected={tab === id} onClick={() => setTab(id)} className={cx("inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]", tab === id ? "bg-[var(--oa-accent)] text-[var(--oa-accent-text)]" : muted)}><I className="h-3.5 w-3.5" />{l}</button>
          ))}
        </div>
        {tab === "open" && (
          <form className="flex min-w-0 flex-1 gap-1.5" onSubmit={(e) => { e.preventDefault(); if (pathInput.trim()) setPath(pathInput.trim()); }}>
            <input value={pathInput} onChange={(e) => setPathInput(e.target.value)} placeholder={path || "Path to a .zip, .tar, .tar.gz, .tar.bz2 or .tar.xz archive"} aria-label="Archive path" className={cx(input, "py-1 text-xs")} />
            <button type="submit" className={btn.base} disabled={!pathInput.trim()}>Open</button>
          </form>
        )}
      </div>

      {busy || job ? (
        <div role="status" className={cx(card, "m-2.5 mb-0 px-3 py-2 text-xs")}>
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5">{busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{job!.kind === "create" ? "Creating archive" : "Extracting"} · {job!.state === "running" ? `${pct}%` : job!.state}</span>
            <span className="flex items-center gap-1">
              {busy && job!.id && <button type="button" className={btn.base} onClick={() => api.post(`/api/os/archive/jobs/${job!.id}/cancel`).catch(() => undefined)}>Cancel</button>}
              {!busy && <IconBtn label="Dismiss" onClick={() => setJob(null)}><X className="h-3.5 w-3.5" /></IconBtn>}
            </span>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--oa-sunken)]"><div className={cx("h-full rounded-full transition-all", job!.state === "error" ? "bg-[var(--oa-danger)]" : "bg-[var(--oa-accent)]")} style={{ width: `${job!.state === "done" ? 100 : pct}%` }} /></div>
          {job!.state === "error" && <div className="mt-1.5 text-[var(--oa-danger)]">{job!.message}</div>}
          {job!.state === "done" && job!.kind === "extract" && job!.result && (
            <div className="mt-1.5 flex flex-wrap items-center gap-2"><span>{job!.result.files} files · {fmtBytes(job!.result.bytes)}{job!.result.skipped_existing ? ` · ${job!.result.skipped_existing} existing skipped` : ""}{job!.result.skipped_unsafe + job!.result.skipped_links ? ` · ${job!.result.skipped_unsafe + job!.result.skipped_links} unsafe entries skipped` : ""}</span>
              <button type="button" className={btn.base} onClick={() => useWm.getState().open("files", { path: job!.result!.dest })}><FolderOpen className="h-3.5 w-3.5" />Show in Files</button></div>
          )}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-hidden">
        {tab === "open" && (
          <>
            {!path && <Empty icon={<Archive className="h-9 w-9" />} title="Open an archive" hint="Enter a path above or drag an archive here from the Files app. Zip, tar, tar.gz, tar.bz2 and tar.xz are supported." />}
            {path && loading && <div className="flex h-full items-center justify-center gap-2 text-xs"><Loader2 className="h-4 w-4 animate-spin" />Reading {basename(path)}…</div>}
            {path && error && <ErrorBox error={error} onRetry={() => void load(path)} />}
            {list && (
              <div className="flex h-full min-h-0 flex-col">
                <div className={cx("flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 px-3 py-1.5 text-[11px]", muted)}>
                  <span className="font-medium text-[var(--oa-text-primary)]">{basename(list.path)}</span><span>{list.count} files</span><span>{fmtBytes(list.total_size)} unpacked</span><span>{fmtBytes(list.archive_size)} on disk</span>
                  {list.encrypted && <span className="inline-flex items-center gap-1 text-amber-500"><Lock className="h-3 w-3" />password protected</span>}
                  {list.truncated && <span className="text-amber-500">listing truncated</span>}
                </div>
                <div className="min-h-0 flex-1 overflow-auto px-2" role="tree" aria-label="Archive contents">
                  {!rows.length && <Empty title="This archive is empty" />}
                  {rows.map((n) => {
                    const checked = sel.has(n.key);
                    const warn = n.ent && (!n.ent.safe || n.ent.link || n.ent.special);
                    return (
                      <div key={n.key} role="treeitem" aria-selected={checked} aria-expanded={n.dir ? open.has(n.key) : undefined} className="flex items-center gap-1.5 rounded-md py-0.5 pr-2 text-xs hover:bg-[var(--oa-hover)]" style={{ paddingLeft: 4 + n.depth * 16 }}>
                        <input type="checkbox" checked={checked} onChange={() => toggleSel(n)} aria-label={`Select ${n.name}`} className="h-3.5 w-3.5 accent-[var(--oa-accent)]" />
                        {n.dir ? <button type="button" aria-label={open.has(n.key) ? "Collapse" : "Expand"} onClick={() => setOpen((o) => { const x = new Set(o); x.has(n.key) ? x.delete(n.key) : x.add(n.key); return x; })} className="flex h-4 w-4 items-center justify-center">{open.has(n.key) ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}</button> : <span className="w-4" />}
                        {n.dir ? <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" /> : n.ent?.link ? <Link2 className="h-3.5 w-3.5 shrink-0" /> : <FileIcon className={cx("h-3.5 w-3.5 shrink-0", muted)} />}
                        <span className="min-w-0 flex-1 truncate" title={n.ent?.name ?? n.name}>{n.name}</span>
                        {warn && <span title={!n.ent!.safe ? "Unsafe path: will be skipped" : "Links and special files are never extracted"} className="inline-flex items-center gap-0.5 text-[10px] text-amber-500"><ShieldAlert className="h-3 w-3" />skipped</span>}
                        {n.ent?.encrypted && <Lock className="h-3 w-3 text-amber-500" aria-label="Encrypted" />}
                        <span className={cx("w-16 text-right tabular-nums", muted)}>{fmtBytes(n.size)}</span>
                      </div>
                    );
                  })}
                </div>
                <div className="shrink-0 space-y-2 border-t border-[var(--oa-border)] p-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex min-w-[220px] flex-1 items-center gap-2 text-xs"><span className={muted}>Extract to</span><input value={dest} onChange={(e) => setDest(e.target.value)} aria-label="Destination folder" className={cx(input, "py-1 text-xs")} /></label>
                    {list.encrypted && <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" aria-label="Archive password" className={cx(input, "!w-32 py-1 text-xs")} />}
                    <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} className="accent-[var(--oa-accent)]" />Overwrite existing</label>
                  </div>
                  <div className="flex items-center gap-2">
                    <button type="button" className={btn.primary} disabled={busy || !dest.trim()} onClick={() => extract(null)}><PackageOpen className="h-3.5 w-3.5" />Extract all</button>
                    <button type="button" className={btn.base} disabled={busy || !sel.size || !dest.trim()} onClick={() => extract([...sel])}>Extract selected ({sel.size})</button>
                    <button type="button" className={btn.base} disabled={!rows.length} onClick={() => setSel(sel.size ? new Set() : new Set(tree.map((n) => n.key)))}>{sel.size ? "Clear selection" : "Select all"}</button>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
        {tab === "create" && (
          <div className="flex h-full min-h-0 flex-col">
            <div className="min-h-0 flex-1 overflow-auto p-3">
              <div className={cx("mb-1.5 text-[11px] font-semibold uppercase tracking-wide", muted)}>Items to archive</div>
              {!sources.length && <Empty icon={<PackagePlus className="h-8 w-8" />} title="Nothing selected yet" hint="Drag files or folders here from the Files app, or type a path below." />}
              <ul className="space-y-1">
                {sources.map((s) => (
                  <li key={s} className={cx(card, "flex items-center gap-2 px-2.5 py-1.5 text-xs")}><Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" /><span className="min-w-0 flex-1 truncate" title={s}>{s}</span><IconBtn label={`Remove ${basename(s)}`} onClick={() => setSources((l) => l.filter((x) => x !== s))}><X className="h-3.5 w-3.5" /></IconBtn></li>
                ))}
              </ul>
              <form className="mt-2 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (srcInput.trim()) { addSources([srcInput.trim()]); setSrcInput(""); } }}>
                <input value={srcInput} onChange={(e) => setSrcInput(e.target.value)} placeholder="/path/to/file-or-folder" aria-label="Add a path" className={cx(input, "py-1 text-xs")} />
                <button type="submit" className={btn.base} disabled={!srcInput.trim()}><Plus className="h-3.5 w-3.5" />Add</button>
              </form>
              <p className={cx("mt-3 text-[11px] leading-relaxed", muted)}>Symbolic links are never stored. Password-protected zips cannot be created (the Python standard library cannot encrypt); extracting encrypted zips is supported.</p>
            </div>
            <div className="shrink-0 space-y-2 border-t border-[var(--oa-border)] p-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex min-w-[200px] flex-1 items-center gap-2 text-xs"><span className={muted}>Name</span><input value={outName} onChange={(e) => setOutName(e.target.value)} aria-label="Archive name" className={cx(input, "py-1 text-xs")} /></label>
                <select value={fmt} onChange={(e) => setFmt(e.target.value as typeof fmt)} aria-label="Format" className={cx(input, "w-auto py-1 text-xs")}>{FORMATS.map(([f, ext]) => <option key={f} value={f}>{ext}</option>)}</select>
                <button type="button" className={btn.primary} disabled={busy || !sources.length || !outName.trim()} onClick={create}><PackagePlus className="h-3.5 w-3.5" />Create archive</button>
              </div>
              <div className={cx("text-[11px]", muted)}>Saved next to the first item unless the name is a full path.</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

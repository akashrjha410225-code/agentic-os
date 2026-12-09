"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, FolderOpen, HardDrive, List as ListIcon, Loader2, PieChart, RefreshCw, Scan, Square, Trash2, LayoutGrid, File as FileIcon, Folder } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { useWm } from "@/os/wm";
import { toast } from "@/os/toast";
import { Empty, ErrorBox } from "../_ui";
import { basename, dirname, errMsg, fmtBytes } from "../_shared/util";
import { Confirm, IconBtn, btn, card, cx, input, muted } from "../_ax/kit";
import { hue, removeNode, squarify, sunburst, type DNode } from "./layout";

interface Job { id: string; state: "running" | "done" | "partial" | "error"; entries: number; bytes: number; message: string; elapsed: number; result?: { tree: DNode; largest: { path: string; size: number }[]; partial: boolean; entries: number; errors: number } }
interface Usage { total: number; used: number; free: number }
type View = "treemap" | "sunburst" | "list";

const findNode = (root: DNode, path: string): DNode | null => {
  if (root.path === path) return root;
  for (const c of root.children ?? []) if (c.dir && (path === c.path || path.startsWith(c.path + "/"))) { const r = findNode(c, path); if (r) return r; }
  return null;
};

export default function DiskUsageApp({ args }: AppProps) {
  const [pathIn, setPathIn] = useState(typeof args?.path === "string" ? (args.path as string) : "~");
  const [job, setJob] = useState<Job | null>(null);
  const [tree, setTree] = useState<DNode | null>(null);
  const [largest, setLargest] = useState<{ path: string; size: number }[]>([]);
  const [partial, setPartial] = useState(false);
  const [cur, setCur] = useState<string>("");
  const [view, setView] = useState<View>("treemap");
  const [hover, setHover] = useState<DNode | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [usage, setUsage] = useState<Usage | null>(null);
  const [del, setDel] = useState<{ path: string; name: string; size: number } | null>(null);
  const [box, setBox] = useState({ w: 600, h: 360 });
  const holder = useRef<HTMLDivElement>(null);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);
  const stop = () => { if (poll.current) clearInterval(poll.current); poll.current = null; };
  useEffect(() => stop, []);

  useEffect(() => {
    const el = holder.current; if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el); setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, [tree, view]);

  const scan = useCallback(async (p: string) => {
    stop(); setError(""); setJob({ id: "", state: "running", entries: 0, bytes: 0, message: "", elapsed: 0 });
    try {
      const start = await api.post<{ job: string; path: string }>("/api/os/diskusage/scan", { path: p, max_seconds: 45 });
      api.get<Usage>(`/api/os/fs/usage?path=${encodeURIComponent(start.path)}`).then(setUsage).catch(() => setUsage(null));
      const tick = async () => {
        try {
          const j = await api.get<Job>(`/api/os/diskusage/jobs/${start.job}`);
          setJob(j);
          if (j.state !== "running") {
            stop();
            if (j.result) { setTree(j.result.tree); setLargest(j.result.largest); setPartial(j.result.partial); setCur(j.result.tree.path); setSelected(null); setPathIn(j.result.tree.path); }
            else if (j.state === "error") setError(j.message || "Scan failed");
          }
        } catch (e) { stop(); setError(errMsg(e)); setJob(null); }
      };
      poll.current = setInterval(tick, 350); void tick();
    } catch (e) { setError(errMsg(e)); setJob(null); }
  }, []);
  useEffect(() => { void scan(pathIn); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const node = useMemo(() => (tree ? findNode(tree, cur) ?? tree : null), [tree, cur]);
  const crumbs = useMemo(() => {
    if (!tree || !node) return [];
    const out: DNode[] = [tree];
    let n = tree;
    while (n.path !== node.path) { const nx = (n.children ?? []).find((c) => c.dir && (node.path === c.path || node.path.startsWith(c.path + "/"))); if (!nx) break; out.push(nx); n = nx; }
    return out;
  }, [tree, node]);

  const drill = (n: DNode) => { if (n.dir) { setCur(n.path); setSelected(null); } else setSelected(n.path); };
  const cancel = () => { if (job?.id) api.post(`/api/os/diskusage/jobs/${job.id}/cancel`).catch(() => undefined); };
  const moveToTrash = async () => {
    if (!del || !tree) return;
    const d = del; setDel(null);
    try {
      await api.post("/api/os/fs/delete", { paths: [d.path] });
      setTree(removeNode(tree, d.path)); setLargest((l) => l.filter((x) => x.path !== d.path && !x.path.startsWith(d.path + "/")));
      if (cur === d.path || cur.startsWith(d.path + "/")) setCur(dirname(d.path));
      setSelected(null);
      toast("Moved to Trash", `${d.name} (${fmtBytes(d.size)})`, "success");
      api.get<Usage>(`/api/os/fs/usage?path=${encodeURIComponent(tree.path)}`).then(setUsage).catch(() => undefined);
    } catch (e) { toast("Could not move to Trash", errMsg(e), "error"); }
  };

  const kids = node?.children ?? [];
  const tiles = useMemo(() => (view === "treemap" && node ? squarify(node.other ? [...kids, { name: "other (small items)", path: "", size: node.other.size, files: node.other.count, dir: false }] : kids, { x: 0, y: 0, w: box.w, h: box.h }) : []), [view, node, kids, box]);
  const arcs = useMemo(() => (view === "sunburst" && node ? sunburst(node, 3) : []), [view, node]);
  const selNode = selected && tree ? findNode(tree, selected) ?? (node?.children ?? []).find((c) => c.path === selected) ?? null : null;
  const scanning = job?.state === "running";
  const pctUsed = usage ? Math.round((usage.used / usage.total) * 100) : 0;
  const total = node?.size || 1;

  return (
    <div className="relative flex h-full min-h-0 flex-col text-[var(--oa-text-primary)]">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--oa-border)] p-2.5">
        <form className="flex min-w-[200px] flex-1 gap-1.5" onSubmit={(e) => { e.preventDefault(); void scan(pathIn); }}>
          <input value={pathIn} onChange={(e) => setPathIn(e.target.value)} aria-label="Folder to analyze" className={cx(input, "py-1 text-xs")} />
          <button type="submit" className={btn.primary} disabled={scanning}>{scanning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Scan className="h-3.5 w-3.5" />}Scan</button>
        </form>
        <div role="tablist" aria-label="View" className="inline-flex rounded-lg border border-[var(--oa-border)] bg-[var(--oa-sunken)] p-0.5">
          {([["treemap", "Treemap", LayoutGrid], ["sunburst", "Sunburst", PieChart], ["list", "List", ListIcon]] as const).map(([id, l, I]) => (
            <button key={id} role="tab" type="button" aria-selected={view === id} onClick={() => setView(id)} className={cx("inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]", view === id ? "bg-[var(--oa-accent)] text-[var(--oa-accent-text)]" : muted)}><I className="h-3.5 w-3.5" /><span className="hidden sm:inline">{l}</span></button>
          ))}
        </div>
      </div>
      {usage && (
        <div className="flex shrink-0 items-center gap-3 px-3 py-1.5 text-[11px]" aria-label="Disk usage">
          <HardDrive className="h-3.5 w-3.5 text-[var(--oa-accent)]" />
          <div className="h-1.5 w-40 overflow-hidden rounded-full bg-[var(--oa-sunken)]" role="progressbar" aria-valuenow={pctUsed} aria-valuemin={0} aria-valuemax={100}><div className={cx("h-full rounded-full", pctUsed > 90 ? "bg-[var(--oa-danger)]" : "bg-[var(--oa-accent)]")} style={{ width: `${pctUsed}%` }} /></div>
          <span className={muted}>{fmtBytes(usage.used)} used of {fmtBytes(usage.total)} · <span className="text-[var(--oa-text-primary)]">{fmtBytes(usage.free)} free</span></span>
        </div>
      )}
      {scanning && (
        <div role="status" className="mx-2.5 mb-1 flex items-center gap-2 rounded-lg border border-[var(--oa-border)] bg-[var(--oa-hover)] px-3 py-1.5 text-xs">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />Scanning… {job!.entries.toLocaleString()} items · {fmtBytes(job!.bytes)}
          <button type="button" className={cx(btn.base, "ml-auto")} onClick={cancel}><Square className="h-3 w-3 fill-current" />Stop</button>
        </div>
      )}
      {error && <ErrorBox error={error} onRetry={() => void scan(pathIn)} />}
      {partial && !scanning && <div className="mx-2.5 mb-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1 text-[11px] text-amber-600">Scan stopped early (time limit or cancelled). Sizes are partial. <button type="button" className="underline" onClick={() => void scan(cur || pathIn)}>Scan again</button></div>}

      {!tree && !scanning && !error && <Empty icon={<HardDrive className="h-9 w-9" />} title="Find what is using your disk space" hint="Choose a folder and press Scan." />}
      {tree && node && (
        <div className="flex min-h-0 flex-1 flex-col">
          <nav aria-label="Folder path" className="flex shrink-0 flex-wrap items-center gap-0.5 px-2.5 py-1 text-xs">
            {crumbs.map((c, i) => (
              <span key={c.path} className="flex items-center">
                {i > 0 && <ChevronRight className={cx("h-3 w-3", muted)} />}
                <button type="button" onClick={() => drill(c)} aria-current={c.path === node.path} className={cx("rounded px-1.5 py-0.5 hover:bg-[var(--oa-hover)]", c.path === node.path && "font-semibold")}>{i === 0 ? c.path : c.name}</button>
              </span>
            ))}
            <span className={cx("ml-2 tabular-nums", muted)}>{fmtBytes(node.size)} · {node.files.toLocaleString()} files</span>
            <span className="ml-auto flex">
              <IconBtn label="Open this folder in Files" onClick={() => useWm.getState().open("files", { path: node.path })}><FolderOpen className="h-4 w-4" /></IconBtn>
              <IconBtn label="Rescan this folder" onClick={() => void scan(node.path)} disabled={scanning}><RefreshCw className="h-4 w-4" /></IconBtn>
            </span>
          </nav>
          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            <div className="relative min-h-[200px] min-w-0 flex-1 p-2.5 pt-0">
              <div ref={holder} className="relative h-full w-full overflow-hidden rounded-xl border border-[var(--oa-border)] bg-[var(--oa-sunken)]">
                {!kids.length && <Empty title={node.size ? "Nothing larger to show here" : "This folder is empty"} hint={node.size ? "Small items are grouped. Rescan this folder for details." : undefined} action={node.size ? <button type="button" className={btn.base} onClick={() => void scan(node.path)}>Scan this folder</button> : undefined} />}
                {view === "treemap" && tiles.map((t) => {
                  const real = !!t.node.path;
                  const frac = Math.round((t.node.size / total) * 1000) / 10;
                  return (
                    <button key={`${t.node.path}-${t.idx}`} type="button" disabled={!real} aria-label={`${t.node.name}, ${fmtBytes(t.node.size)}, ${frac}%`} title={`${t.node.name} — ${fmtBytes(t.node.size)}`}
                      onClick={() => real && (t.node.dir ? drill(t.node) : setSelected(t.node.path))} onDoubleClick={() => t.node.dir && drill(t.node)} onMouseEnter={() => setHover(t.node)} onMouseLeave={() => setHover(null)}
                      className={cx("absolute overflow-hidden border border-black/30 p-1 text-left text-[11px] leading-tight text-white transition hover:brightness-125 focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white", selected === t.node.path && "ring-2 ring-inset ring-white")}
                      style={{ left: t.x, top: t.y, width: t.w, height: t.h, background: real ? `hsl(${hue(t.idx)} ${t.node.dir ? 55 : 35}% ${t.node.dir ? 38 : 34}%)` : "hsl(220 8% 35%)" }}>
                      {t.w > 54 && t.h > 30 && <><div className="truncate font-medium">{t.node.name}</div><div className="opacity-80">{fmtBytes(t.node.size)}</div></>}
                    </button>
                  );
                })}
                {view === "sunburst" && kids.length > 0 && (() => {
                  const s = Math.min(box.w, box.h), c = s / 2, r0 = s * 0.14, rw = (c - r0 - 4) / 3;
                  const pt = (a: number, r: number) => [c + r * Math.sin(a), c - r * Math.cos(a)];
                  return (
                    <svg viewBox={`0 0 ${s} ${s}`} width={s} height={s} className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" role="img" aria-label="Sunburst chart">
                      {arcs.map((a, i) => {
                        const ri = r0 + (a.depth - 1) * rw, ro = ri + rw - 1.5, large = a.a1 - a.a0 > Math.PI ? 1 : 0;
                        const [x0, y0] = pt(a.a0, ro), [x1, y1] = pt(a.a1, ro), [x2, y2] = pt(a.a1, ri), [x3, y3] = pt(a.a0, ri);
                        return <path key={i} tabIndex={0} role="button" aria-label={`${a.node.name}, ${fmtBytes(a.node.size)}`} d={`M${x0} ${y0}A${ro} ${ro} 0 ${large} 1 ${x1} ${y1}L${x2} ${y2}A${ri} ${ri} 0 ${large} 0 ${x3} ${y3}Z`}
                          fill={`hsl(${hue(a.top)} ${a.node.dir ? 55 : 35}% ${34 + a.depth * 5}%)`} stroke="rgba(0,0,0,.35)" strokeWidth={0.8} className="cursor-pointer outline-none transition hover:brightness-125 focus-visible:stroke-white"
                          onClick={() => drill(a.node)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && drill(a.node)} onMouseEnter={() => setHover(a.node)} onMouseLeave={() => setHover(null)}><title>{`${a.node.name} — ${fmtBytes(a.node.size)}`}</title></path>;
                      })}
                      <text x={c} y={c - 2} textAnchor="middle" fontSize={12} fontWeight={600} fill="currentColor">{fmtBytes(node.size)}</text>
                      <text x={c} y={c + 13} textAnchor="middle" fontSize={10} fill="currentColor" opacity={0.7}>{node.name.slice(0, 14)}</text>
                    </svg>
                  );
                })()}
                {view === "list" && kids.length > 0 && (
                  <ul className="h-full overflow-auto py-1">
                    {kids.map((k, i) => (
                      <li key={k.path}>
                        <button type="button" onClick={() => drill(k)} onDoubleClick={() => k.dir && drill(k)} className={cx("flex w-full items-center gap-2 px-2.5 py-1 text-left text-xs hover:bg-[var(--oa-hover)]", selected === k.path && "bg-[var(--oa-accent)]/15")}>
                          {k.dir ? <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" /> : <FileIcon className={cx("h-3.5 w-3.5 shrink-0", muted)} />}
                          <span className="w-40 min-w-0 shrink truncate">{k.name}</span>
                          <span className="relative h-2 min-w-[40px] flex-1 overflow-hidden rounded-full bg-[var(--oa-hover)]"><span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.max(1, (k.size / total) * 100)}%`, background: `hsl(${hue(i)} 55% 45%)` }} /></span>
                          <span className="w-16 text-right tabular-nums">{fmtBytes(k.size)}</span><span className={cx("w-10 text-right tabular-nums", muted)}>{Math.round((k.size / total) * 100)}%</span>
                        </button>
                      </li>
                    ))}
                    {node.other && <li className={cx("px-2.5 py-1 text-xs", muted)}>+ {node.other.count} smaller items · {fmtBytes(node.other.size)}</li>}
                  </ul>
                )}
                {hover && <div className="pointer-events-none absolute bottom-2 left-2 max-w-[90%] truncate rounded-md border border-[var(--oa-border)] px-2 py-1 text-[11px] shadow-lg" style={{ background: "var(--oa-bg-elevated)" }}>{hover.path || hover.name} · <b>{fmtBytes(hover.size)}</b> · {Math.round((hover.size / total) * 1000) / 10}%</div>}
              </div>
            </div>
            <aside className="flex max-h-[44%] min-h-0 shrink-0 flex-col border-t border-[var(--oa-border)] md:max-h-none md:w-64 md:border-l md:border-t-0" aria-label="Details">
              {selected && (
                <div className={cx(card, "m-2.5 mb-0 p-2.5 text-xs")}>
                  <div className="truncate font-medium" title={selected}>{basename(selected)}</div>
                  <div className={cx("mt-0.5 break-all text-[10px]", muted)}>{selected}</div>
                  <div className="mt-1 tabular-nums">{fmtBytes(selNode?.size ?? largest.find((l) => l.path === selected)?.size ?? 0)}</div>
                  <div className="mt-2 flex gap-1.5">
                    <button type="button" className={btn.base} onClick={() => useWm.getState().open("files", { path: dirname(selected) })}><FolderOpen className="h-3.5 w-3.5" />Open in Files</button>
                    <button type="button" className={btn.danger} onClick={() => setDel({ path: selected, name: basename(selected), size: selNode?.size ?? largest.find((l) => l.path === selected)?.size ?? 0 })}><Trash2 className="h-3.5 w-3.5" />Move to Trash</button>
                  </div>
                </div>
              )}
              <div className={cx("px-3 pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-wide", muted)}>Largest files</div>
              <ul className="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
                {!largest.length && <li className={cx("px-2 py-2 text-xs", muted)}>No files found.</li>}
                {largest.map((l) => (
                  <li key={l.path}><button type="button" onClick={() => setSelected(l.path)} className={cx("flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs hover:bg-[var(--oa-hover)]", selected === l.path && "bg-[var(--oa-accent)]/15")} title={l.path}>
                    <FileIcon className={cx("h-3.5 w-3.5 shrink-0", muted)} /><span className="min-w-0 flex-1"><span className="block truncate">{basename(l.path)}</span><span className={cx("block truncate text-[10px]", muted)}>{dirname(l.path)}</span></span><span className="tabular-nums">{fmtBytes(l.size)}</span></button></li>
                ))}
              </ul>
            </aside>
          </div>
        </div>
      )}
      <Confirm open={!!del} title="Move to Trash?" body={del ? `${del.name} (${fmtBytes(del.size)}) will be moved to the Trash. You can restore it from Files.` : ""} ok="Move to Trash" onOk={() => void moveToTrash()} onCancel={() => setDel(null)} />
    </div>
  );
}

"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, ArrowDown, ArrowUp, ChevronDown, ChevronRight, GitBranch, Loader2, Pause, Play, Search, Skull, X, XCircle } from "lucide-react";
import { api } from "@/os/api";
import { toast } from "@/os/toast";
import { errMsg, fmtBytes, fmtDate } from "../_shared/util";

export interface Proc { pid: number; ppid: number; name: string; user: string; status: string; cpu: number; mem_percent: number; rss: number; threads: number; cmdline: string | string[]; started: number | string; nice: number }
type Key = "name" | "pid" | "user" | "cpu" | "mem_percent" | "rss" | "status";
const cmdOf = (p: Proc) => (Array.isArray(p.cmdline) ? p.cmdline.join(" ") : p.cmdline || "");

export default function Processes({ visible, initialQuery = "" }: { visible: boolean; initialQuery?: string }) {
  const [procs, setProcs] = useState<Proc[]>([]);
  const [total, setTotal] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sort, setSort] = useState<{ key: Key; dir: 1 | -1 }>({ key: "cpu", dir: -1 });
  const [q, setQ] = useState(initialQuery);
  useEffect(() => { if (initialQuery) setQ(initialQuery); }, [initialQuery]);
  const [tree, setTree] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const [sel, setSel] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<{ pid: number; name: string; signal: string } | null>(null);
  const [renice, setRenice] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  const poll = useCallback(async () => {
    try {
      const r = await api.get<{ processes: Proc[]; total: number }>("/api/os/processes?sort=cpu&limit=500");
      if (!alive.current) return;
      setProcs(r.processes ?? []);
      setTotal(r.total ?? r.processes?.length ?? 0);
      setErr(null);
    } catch (e) {
      if (alive.current) setErr(errMsg(e));
    } finally {
      if (alive.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    if (!visible) return;
    poll();
    const t = setInterval(poll, 2000);
    return () => { alive.current = false; clearInterval(t); };
  }, [visible, poll]);

  const rows = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const match = (p: Proc) => !ql || p.name.toLowerCase().includes(ql) || String(p.pid) === ql || p.user.toLowerCase().includes(ql) || cmdOf(p).toLowerCase().includes(ql);
    const cmp = (a: Proc, b: Proc) => {
      const k = sort.key;
      const av = a[k] as any, bv = b[k] as any;
      const r = typeof av === "string" ? av.localeCompare(bv) : (av ?? 0) - (bv ?? 0);
      return r * sort.dir || a.pid - b.pid;
    };
    if (!tree) return procs.filter(match).sort(cmp).map((p) => ({ p, depth: 0, kids: 0 }));
    const by = new Map<number, Proc[]>();
    const ids = new Set(procs.map((p) => p.pid));
    procs.forEach((p) => { const par = ids.has(p.ppid) && p.ppid !== p.pid ? p.ppid : 0; by.set(par, [...(by.get(par) ?? []), p]); });
    const out: { p: Proc; depth: number; kids: number }[] = [];
    const matchesDeep = (p: Proc): boolean => match(p) || (by.get(p.pid) ?? []).some(matchesDeep);
    const walk = (par: number, depth: number) => {
      (by.get(par) ?? []).filter(matchesDeep).sort(cmp).forEach((p) => {
        const kids = (by.get(p.pid) ?? []).length;
        out.push({ p, depth, kids });
        if (kids && !collapsed.has(p.pid)) walk(p.pid, depth + 1);
      });
    };
    walk(0, 0);
    return out;
  }, [procs, q, sort, tree, collapsed]);

  const selected = procs.find((p) => p.pid === sel) ?? null;

  const send = async (pid: number, signal: string) => {
    setBusy(true);
    try {
      await api.post(`/api/os/processes/${pid}/signal`, { signal });
      toast(`SIG${signal} sent`, `PID ${pid}`, "success");
      setTimeout(poll, 400);
    } catch (e: any) {
      toast(e?.status === 403 ? "Not permitted" : "Signal failed", errMsg(e), "error");
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };
  const doRenice = async () => {
    if (!selected) return;
    const n = Number(renice);
    if (!Number.isInteger(n) || n < -20 || n > 19) return toast("Invalid priority", "Nice must be an integer from -20 to 19", "warning");
    try {
      await api.post(`/api/os/processes/${selected.pid}/renice`, { nice: n });
      toast("Priority changed", `PID ${selected.pid} → nice ${n}`, "success");
      poll();
    } catch (e) { toast("Renice failed", errMsg(e), "error"); }
  };

  const th = (key: Key, label: string, cls = "") => (
    <button onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : key === "name" || key === "user" ? 1 : -1 }))} className={`flex items-center gap-0.5 text-[11px] font-medium uppercase tracking-wide opacity-70 hover:opacity-100 ${cls}`}>
      {label}{sort.key === key && (sort.dir === 1 ? <ArrowUp size={10} /> : <ArrowDown size={10} />)}
    </button>
  );
  const grid = "minmax(120px,1fr) 64px 72px 58px 58px 80px";
  const btn = "flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs transition-colors hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent";

  if (err && !procs.length) {
    return (
      <div className="grid h-full place-items-center p-6 text-center"><div className="max-w-xs"><AlertTriangle className="mx-auto mb-2 text-amber-400" size={26} />
        <div className="text-sm font-medium">Can’t list processes</div><div className="mt-1 text-xs opacity-60">{err}</div>
        <button onClick={poll} className="mt-3 rounded-lg px-3 py-1.5 text-xs text-white" style={{ background: "var(--oa-accent)" }}>Retry</button></div></div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-2" style={{ borderColor: "var(--oa-border)" }}>
        <div className="relative min-w-[140px] flex-1">
          <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 opacity-50" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter processes" aria-label="Filter processes" className="h-8 w-full rounded-lg bg-white/[0.06] pl-7 pr-2 text-xs outline-none focus:ring-1 focus:ring-[var(--oa-accent)]" style={{ border: "1px solid var(--oa-border)" }} />
        </div>
        <button onClick={() => setTree((t) => !t)} aria-pressed={tree} className={`${btn} ${tree ? "bg-white/15" : ""}`}><GitBranch size={13} />Tree</button>
        <span className="mx-1 h-5 w-px" style={{ background: "var(--oa-border)" }} />
        <button disabled={!selected || busy} onClick={() => selected && setConfirm({ pid: selected.pid, name: selected.name, signal: "TERM" })} className={btn}><XCircle size={13} />End</button>
        <button disabled={!selected || busy} onClick={() => selected && setConfirm({ pid: selected.pid, name: selected.name, signal: "KILL" })} className={`${btn} text-red-400`}><Skull size={13} />Kill</button>
        <button disabled={!selected || busy} onClick={() => selected && setConfirm({ pid: selected.pid, name: selected.name, signal: "STOP" })} className={btn}><Pause size={13} />Stop</button>
        <button disabled={!selected || busy} onClick={() => selected && setConfirm({ pid: selected.pid, name: selected.name, signal: "CONT" })} className={btn}><Play size={13} />Continue</button>
      </div>

      <div className="grid shrink-0 items-center gap-2 border-b px-3 py-1" style={{ borderColor: "var(--oa-border)", gridTemplateColumns: grid }}>
        {th("name", "Name")}{th("pid", "PID", "justify-end")}{th("user", "User")}{th("cpu", "CPU", "justify-end")}{th("mem_percent", "Mem", "justify-end")}{th("rss", "RSS", "justify-end")}
      </div>
      <div className="min-h-0 flex-1 overflow-auto" role="grid" aria-label="Processes">
        {loading && !procs.length && <div className="flex items-center justify-center gap-2 p-6 text-xs opacity-70"><Loader2 size={14} className="animate-spin" />Loading processes…</div>}
        {rows.map(({ p, depth, kids }) => (
          <div
            key={p.pid}
            role="row"
            aria-selected={sel === p.pid}
            tabIndex={0}
            onClick={() => { setSel(p.pid); setRenice(String(p.nice)); }}
            onKeyDown={(e) => { if (e.key === "Delete") setConfirm({ pid: p.pid, name: p.name, signal: "TERM" }); }}
            className={`grid cursor-default items-center gap-2 px-3 py-[3px] text-xs outline-none transition-colors ${sel === p.pid ? "bg-[color-mix(in_srgb,var(--oa-accent)_35%,transparent)]" : "hover:bg-white/[0.06]"} ${p.status === "stopped" ? "opacity-50" : ""}`}
            style={{ gridTemplateColumns: grid }}
          >
            <div className="flex min-w-0 items-center" style={{ paddingLeft: depth * 14 }}>
              {tree && (kids ? (
                <button onClick={(e) => { e.stopPropagation(); setCollapsed((s) => { const n = new Set(s); n.has(p.pid) ? n.delete(p.pid) : n.add(p.pid); return n; }); }} aria-label="Toggle children" className="mr-0.5 shrink-0 opacity-60">
                  {collapsed.has(p.pid) ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                </button>) : <span className="mr-0.5 w-3 shrink-0" />)}
              <span className="truncate">{p.name}</span>
            </div>
            <span className="text-right tabular-nums opacity-70">{p.pid}</span>
            <span className="truncate opacity-70">{p.user}</span>
            <span className="text-right tabular-nums" style={{ color: p.cpu > 50 ? "#fbbf24" : undefined }}>{p.cpu.toFixed(1)}</span>
            <span className="text-right tabular-nums">{p.mem_percent.toFixed(1)}</span>
            <span className="text-right tabular-nums opacity-70">{fmtBytes(p.rss, 0)}</span>
          </div>
        ))}
        {!loading && !rows.length && <div className="p-8 text-center text-xs opacity-60">No processes match “{q}”.</div>}
      </div>

      <AnimatePresence>
        {selected && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="shrink-0 overflow-hidden border-t" style={{ borderColor: "var(--oa-border)" }}>
            <div className="flex flex-col gap-1.5 p-3 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold">{selected.name}</span><span className="opacity-60">PID {selected.pid} · PPID {selected.ppid}</span>
                <span className="flex-1" />
                <button onClick={() => setSel(null)} aria-label="Close details" className="opacity-60 hover:opacity-100"><X size={14} /></button>
              </div>
              <div className="grid gap-x-4 gap-y-0.5 [grid-template-columns:repeat(auto-fit,minmax(120px,1fr))] opacity-80">
                <span>User: {selected.user}</span><span>Status: {selected.status}</span><span>Threads: {selected.threads}</span><span>Nice: {selected.nice}</span><span>Started: {fmtDate(selected.started)}</span><span>RSS: {fmtBytes(selected.rss)}</span>
              </div>
              <div className="max-h-16 overflow-auto rounded-md bg-black/30 p-1.5 font-mono text-[11px] [overflow-wrap:anywhere]">{cmdOf(selected) || "(no command line)"}</div>
              <div className="flex items-center gap-1.5">
                <label className="opacity-70" htmlFor="renice">Priority (nice)</label>
                <input id="renice" value={renice} onChange={(e) => setRenice(e.target.value)} onKeyDown={(e) => e.key === "Enter" && doRenice()} className="h-7 w-16 rounded-md bg-white/[0.06] px-2 text-center outline-none focus:ring-1 focus:ring-[var(--oa-accent)]" style={{ border: "1px solid var(--oa-border)" }} />
                <button onClick={doRenice} className={btn}>Apply</button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <div className="shrink-0 border-t px-3 py-1 text-[11px] opacity-70" style={{ borderColor: "var(--oa-border)" }}>
        {rows.length} shown · {total} total{err ? <span className="ml-2 text-amber-400">connection issue — retrying</span> : null}
      </div>

      <AnimatePresence>
        {confirm && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 z-40 grid place-items-center bg-black/40 p-4" onMouseDown={() => setConfirm(null)}>
            <motion.div role="alertdialog" aria-label="Confirm signal" initial={{ scale: 0.95 }} animate={{ scale: 1 }} exit={{ scale: 0.95 }} onMouseDown={(e) => e.stopPropagation()} className="oa-glass w-full max-w-sm p-4" style={{ background: "var(--oa-bg-elevated)", borderRadius: 16 }}>
              <div className="text-sm font-semibold">{confirm.signal === "KILL" ? "Force kill" : confirm.signal === "TERM" ? "End" : confirm.signal === "STOP" ? "Pause" : "Resume"} “{confirm.name}”?</div>
              <p className="mt-1 text-xs opacity-70">Sends SIG{confirm.signal} to PID {confirm.pid}.{confirm.signal === "KILL" ? " The process cannot clean up and unsaved data may be lost." : confirm.signal === "TERM" ? " Unsaved work in this process may be lost." : ""}</p>
              <div className="mt-4 flex justify-end gap-2 text-xs">
                <button onClick={() => setConfirm(null)} className="rounded-lg px-3 py-1.5 hover:bg-white/10">Cancel</button>
                <button autoFocus onClick={() => send(confirm.pid, confirm.signal)} className="rounded-lg px-3 py-1.5 font-medium text-white" style={{ background: confirm.signal === "KILL" || confirm.signal === "TERM" ? "#ef4444" : "var(--oa-accent)" }}>{busy ? "…" : "Confirm"}</button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

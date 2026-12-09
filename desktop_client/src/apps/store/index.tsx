"use client";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Bot, Download, Package, PackageCheck, Search, Trash2, Wrench, Sparkles } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { toast } from "@/os/toast";
import { asList, btnCls, cx, Empty, ErrorBox, errMsg, inputCls, Segmented, Spinner, useGet } from "../_ui";

type Source = "apt" | "flatpak" | "snap";
interface Pkg { name: string; version?: string; description?: string; summary?: string; source?: string; installed?: boolean }
type Tab = "discover" | "installed" | "agent";

const TIER_CLS = ["bg-emerald-500/20 text-emerald-300", "bg-amber-500/20 text-amber-300", "bg-rose-500/20 text-rose-300"];

export default function StoreApp(_: AppProps) {
  const [tab, setTab] = useState<Tab>("discover");
  const [source, setSource] = useState<Source>("apt");
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 350); return () => clearTimeout(t); }, [q]);

  const [results, setResults] = useState<Pkg[]>([]);
  const [rLoading, setRLoading] = useState(false);
  const [rErr, setRErr] = useState("");
  const [installed, setInstalled] = useState<Pkg[]>([]);
  const [iLoading, setILoading] = useState(false);
  const [iErr, setIErr] = useState("");
  const [iq, setIq] = useState("");
  const [waiting, setWaiting] = useState<Record<string, string>>({});

  useEffect(() => {
    if (tab !== "discover") return;
    if (dq.length < 2) { setResults([]); setRErr(""); return; }
    let live = true;
    setRLoading(true);
    api.get(`/api/os/packages/search?q=${encodeURIComponent(dq)}&source=${source}`)
      .then((d) => { if (live) { setResults(asList<Pkg>(d, "packages", "results")); setRErr(""); } })
      .catch((e) => live && setRErr(errMsg(e)))
      .finally(() => live && setRLoading(false));
    return () => { live = false; };
  }, [dq, source, tab]);

  const loadInstalled = useCallback(async () => {
    setILoading(true);
    try { setInstalled(asList<Pkg>(await api.get(`/api/os/packages/installed${iq ? `?q=${encodeURIComponent(iq)}` : ""}`), "packages", "installed")); setIErr(""); }
    catch (e) { setIErr(errMsg(e)); } finally { setILoading(false); }
  }, [iq]);
  useEffect(() => { if (tab === "installed") { const t = setTimeout(() => void loadInstalled(), 250); return () => clearTimeout(t); } }, [tab, loadInstalled]);

  const act = async (kind: "install" | "remove", p: Pkg) => {
    const src = (p.source as Source) || source;
    const key = `${src}:${p.name}`;
    setWaiting((w) => ({ ...w, [key]: kind }));
    try {
      await api.post(`/api/os/packages/${kind}`, { name: p.name, source: src });
      toast(`Waiting for approval…`, `${kind === "install" ? "Install" : "Remove"} ${p.name} needs your approval.`, "agent");
    } catch (e) {
      setWaiting((w) => { const n = { ...w }; delete n[key]; return n; });
      toast(`${kind === "install" ? "Install" : "Remove"} failed`, errMsg(e), "error");
    }
  };
  useEffect(() => { // clear "waiting" state after a while and refresh installed list
    const keys = Object.keys(waiting);
    if (!keys.length) return;
    const t = setTimeout(() => { setWaiting({}); if (tab === "installed") void loadInstalled(); }, 45000);
    return () => clearTimeout(t);
  }, [waiting, tab, loadInstalled]);

  const installedNames = useMemo(() => new Set(installed.map((p) => p.name)), [installed]);

  const PkgRow = ({ p, mode }: { p: Pkg; mode: "install" | "remove" }) => {
    const key = `${(p.source as Source) || source}:${p.name}`;
    const w = waiting[key];
    const isInst = mode === "remove" || p.installed || installedNames.has(p.name);
    return (
      <li className="flex items-center gap-3 rounded-xl border border-[var(--oa-border)] bg-white/5 px-3 py-2.5">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-indigo-700 text-white"><Package className="h-5 w-5" /></div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2"><span className="truncate text-sm font-medium">{p.name}</span>{p.version && <span className="shrink-0 text-[11px] text-[var(--oa-text-secondary)]">{p.version}</span>}{p.source && <span className="shrink-0 rounded bg-white/10 px-1.5 text-[10px] uppercase">{p.source}</span>}</div>
          <div className="truncate text-xs text-[var(--oa-text-secondary)]">{p.description || p.summary || "No description"}</div>
        </div>
        {w ? <span className="flex shrink-0 items-center gap-1.5 text-xs text-amber-300" role="status"><Spinner className="h-3.5 w-3.5" />Waiting for approval…</span>
          : mode === "remove" || isInst ? <button type="button" onClick={() => void act("remove", p)} className={btnCls.danger}><Trash2 className="h-3.5 w-3.5" />Remove</button>
          : <button type="button" onClick={() => void act("install", p)} className={btnCls.primary}><Download className="h-3.5 w-3.5" />Install</button>}
      </li>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col text-[var(--oa-text-primary)]">
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--oa-border)] p-2.5">
        <Segmented<Tab> label="Software sections" value={tab} onChange={setTab} options={[{ id: "discover", label: "Discover" }, { id: "installed", label: "Installed" }, { id: "agent", label: "Agent Skills & Tools" }]} />
        {tab === "discover" && <Segmented<Source> label="Package source" value={source} onChange={setSource} options={[{ id: "apt", label: "apt" }, { id: "flatpak", label: "Flatpak" }, { id: "snap", label: "Snap" }]} />}
      </div>

      {tab === "discover" && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="relative p-3 pb-0"><Search className="pointer-events-none absolute left-5 top-1/2 mt-[6px] h-4 w-4 -translate-y-1/2 text-[var(--oa-text-secondary)]" /><input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${source} packages…`} aria-label="Search packages" className={cx(inputCls, "pl-8")} /></div>
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {rLoading ? <div className="flex justify-center p-8"><Spinner /></div> : rErr ? <ErrorBox error={rErr} onRetry={() => setDq((d) => d + " ")} />
              : dq.length < 2 ? <Empty icon={<Package className="h-10 w-10" />} title="Find software" hint="Type at least two characters. Installs always ask for your approval first." />
              : results.length === 0 ? <Empty title={`No ${source} packages match “${dq}”`} />
              : <ul className="space-y-2">{results.map((p) => <PkgRow key={`${p.source}${p.name}`} p={p} mode="install" />)}</ul>}
          </div>
        </div>
      )}

      {tab === "installed" && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="p-3 pb-0"><input value={iq} onChange={(e) => setIq(e.target.value)} placeholder="Filter installed…" aria-label="Filter installed packages" className={inputCls} /></div>
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {iLoading && installed.length === 0 ? <div className="flex justify-center p-8"><Spinner /></div> : iErr ? <ErrorBox error={iErr} onRetry={() => void loadInstalled()} />
              : installed.length === 0 ? <Empty icon={<PackageCheck className="h-10 w-10" />} title="Nothing found" />
              : <ul className="space-y-2">{installed.slice(0, 300).map((p) => <PkgRow key={`${p.source}${p.name}`} p={p} mode="remove" />)}{installed.length > 300 && <li className="p-2 text-center text-xs text-[var(--oa-text-secondary)]">Showing 300 of {installed.length}. Refine the filter.</li>}</ul>}
          </div>
        </div>
      )}

      {tab === "agent" && <AgentTab />}
    </div>
  );
}

interface Skill { name: string; description?: string; steps?: unknown[]; parameters?: unknown; created_at?: string }
interface Overview { mcp_servers?: { name: string; tools: unknown; status: string; tool_list?: unknown[] }[] }
function AgentTab() {
  const skills = useGet<Skill[]>("/api/skills");
  const ov = useGet<Overview>("/api/os/agent/overview");
  const [open, setOpen] = useState<string | null>(null);
  const servers = ov.data?.mcp_servers ?? [];
  const toolNames = (t: unknown): string[] => Array.isArray(t) ? t.map((x) => (typeof x === "string" ? x : (x as { name?: string }).name ?? "?")) : [];
  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 gap-0 overflow-y-auto md:grid-cols-2 md:overflow-hidden">
      <div className="flex min-h-0 flex-col border-b border-[var(--oa-border)] md:border-b-0 md:border-r">
        <h2 className="flex items-center gap-2 px-3 pt-3 text-sm font-semibold"><Sparkles className="h-4 w-4 text-[var(--oa-accent)]" />Skills <span className="text-xs font-normal text-[var(--oa-text-secondary)]">{skills.data?.length ?? ""}</span></h2>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {skills.loading && !skills.data ? <div className="flex justify-center p-6"><Spinner /></div> : skills.error ? <ErrorBox error={skills.error} onRetry={() => void skills.reload()} /> : (skills.data ?? []).length === 0 ? <Empty icon={<Sparkles className="h-8 w-8" />} title="No skills yet" hint="Ask the agent to learn a routine and it will appear here." /> : (
            <ul className="space-y-2">{(skills.data ?? []).map((s) => (
              <li key={s.name} className="rounded-xl border border-[var(--oa-border)] bg-white/5">
                <button type="button" className="w-full px-3 py-2 text-left" aria-expanded={open === s.name} onClick={() => setOpen(open === s.name ? null : s.name)}>
                  <div className="text-sm font-medium">{s.name}</div><div className="text-xs text-[var(--oa-text-secondary)]">{s.description}</div>
                </button>
                {open === s.name && <ol className="list-decimal space-y-0.5 border-t border-[var(--oa-border)] px-6 py-2 text-xs text-[var(--oa-text-secondary)]">{(s.steps ?? []).map((st, i) => <li key={i}>{typeof st === "string" ? st : <code>{JSON.stringify(st)}</code>}</li>)}</ol>}
              </li>))}</ul>)}
        </div>
      </div>
      <div className="flex min-h-0 flex-col">
        <h2 className="flex items-center gap-2 px-3 pt-3 text-sm font-semibold"><Wrench className="h-4 w-4 text-[var(--oa-accent)]" />MCP servers & tools</h2>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {ov.loading && !ov.data ? <div className="flex justify-center p-6"><Spinner /></div> : ov.error ? <ErrorBox error={ov.error} onRetry={() => void ov.reload()} /> : servers.length === 0 ? <Empty icon={<Bot className="h-8 w-8" />} title="No MCP servers reported" /> : (
            <ul className="space-y-2">{servers.map((s) => { const names = toolNames(s.tools); return (
              <li key={s.name} className="rounded-xl border border-[var(--oa-border)] bg-white/5 px-3 py-2">
                <div className="flex items-center justify-between"><span className="text-sm font-medium">{s.name}</span><span className={cx("rounded px-1.5 text-[10px]", /ok|run|up|ready|connected/i.test(s.status) ? "bg-emerald-500/20 text-emerald-300" : "bg-amber-500/20 text-amber-300")}>{s.status}</span></div>
                <div className="text-[11px] text-[var(--oa-text-secondary)]">{names.length || (typeof s.tools === "number" ? s.tools : 0)} tools</div>
                {names.length > 0 && <div className="mt-1.5 flex flex-wrap gap-1">{names.map((n) => <span key={n} className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px]">{n}</span>)}</div>}
              </li>); })}</ul>)}
        </div>
      </div>
    </div>
  );
}

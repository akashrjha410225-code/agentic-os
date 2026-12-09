"use client";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, BrainCircuit, CalendarClock, Check, Compass, Cpu, ListChecks, RefreshCw, Search, ShieldAlert, Sparkles, Wrench, X, Plus } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { toast } from "@/os/toast";
import { asList, btnCls, cx, Empty, ErrorBox, errMsg, inputCls, Spinner, Switch, useGet } from "../_ui";

type Tab = "overview" | "activity" | "approvals" | "tools" | "skills" | "memory" | "scheduler";
const TABS: { id: Tab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "overview", label: "Overview", icon: Compass }, { id: "activity", label: "Activity", icon: Activity }, { id: "approvals", label: "Approvals", icon: ShieldAlert },
  { id: "tools", label: "Tools", icon: Wrench }, { id: "skills", label: "Skills", icon: Sparkles }, { id: "memory", label: "Memory", icon: BrainCircuit }, { id: "scheduler", label: "Scheduler", icon: CalendarClock },
];
const TIER = [
  { label: "Tier 0", cls: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30" },
  { label: "Tier 1", cls: "bg-amber-500/20 text-amber-300 border-amber-500/30" },
  { label: "Tier 2", cls: "bg-rose-500/20 text-rose-300 border-rose-500/30" },
];
const TierBadge = ({ tier }: { tier?: number | string | null }) => {
  const n = Math.max(0, Math.min(2, Number(tier ?? -1)));
  if (tier == null || Number.isNaN(Number(tier))) return <span className="rounded border border-[var(--oa-border)] px-1.5 text-[10px] text-[var(--oa-text-secondary)]">—</span>;
  return <span className={cx("rounded border px-1.5 text-[10px] font-semibold", TIER[n].cls)}>{TIER[n].label}</span>;
};
const when = (s?: string) => { if (!s) return ""; const d = new Date(s.includes("T") || s.includes("Z") ? s : s.replace(" ", "T") + "Z"); return isNaN(+d) ? s : d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }); };

interface Audit { request_id?: string; tool_name: string; tier?: number; decision?: string; reason?: string; args?: unknown; args_json?: string; device_id?: string; created_at?: string }
interface Approval { request_id: string; tool_name: string; tier: number; reason: string; args?: Record<string, unknown>; device_id?: string; untrusted_origin?: boolean }
interface Overview { tasks?: unknown; approvals_pending?: unknown; audit_recent?: Audit[]; mcp_servers?: { name: string; tools: unknown; status: string }[]; skills?: unknown[]; models?: unknown[]; memory_count?: number }

const Stat = ({ icon: I, label, value, tone }: { icon: React.ComponentType<{ className?: string }>; label: string; value: React.ReactNode; tone?: string }) => (
  <div className="oa-glass-subtle flex items-center gap-3 p-3"><div className={cx("flex h-9 w-9 items-center justify-center rounded-xl bg-white/10", tone)}><I className="h-4 w-4" /></div><div><div className="text-xl font-semibold leading-none">{value}</div><div className="mt-1 text-[11px] text-[var(--oa-text-secondary)]">{label}</div></div></div>
);
const count = (v: unknown) => (typeof v === "number" ? v : Array.isArray(v) ? v.length : v && typeof v === "object" ? Object.values(v).reduce<number>((a, x) => a + (typeof x === "number" ? x : 0), 0) : 0);
const modelName = (m: unknown) => (typeof m === "string" ? m : (m as { name?: string; id?: string })?.name ?? (m as { id?: string })?.id ?? JSON.stringify(m));

function OverviewTab({ go }: { go: (t: Tab) => void }) {
  const { data, error, loading, reload } = useGet<Overview>("/api/os/agent/overview", { poll: 10000 });
  if (loading && !data) return <div className="flex justify-center p-10"><Spinner /></div>;
  if (error && !data) return <ErrorBox error={error} onRetry={() => void reload()} />;
  const d = data!;
  const t = d.tasks as Record<string, unknown> | unknown[] | number | undefined;
  const running = t && !Array.isArray(t) && typeof t === "object" ? Number(t.running ?? 0) : Array.isArray(t) ? t.filter((x) => (x as { status?: string }).status === "running").length : 0;
  const finished = t && !Array.isArray(t) && typeof t === "object" ? Number(t.finished ?? t.completed ?? t.done ?? 0) : Array.isArray(t) ? t.filter((x) => ["done", "completed", "finished"].includes((x as { status?: string }).status ?? "")).length : 0;
  const pending = count(d.approvals_pending);
  return (
    <div className="space-y-4 p-4">
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <Stat icon={Cpu} label="Models" value={d.models?.length ?? 0} tone="text-sky-300" />
        <Stat icon={BrainCircuit} label="Memories" value={d.memory_count ?? 0} tone="text-violet-300" />
        <Stat icon={ListChecks} label={`Tasks running · ${finished} finished`} value={running} tone="text-emerald-300" />
        <button type="button" onClick={() => go("approvals")} className="text-left"><Stat icon={ShieldAlert} label="Pending approvals" value={pending} tone={pending ? "text-rose-300" : "text-[var(--oa-text-secondary)]"} /></button>
      </div>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="oa-glass-subtle p-3"><h3 className="mb-2 text-sm font-semibold">Models</h3>{(d.models ?? []).length === 0 ? <div className="text-xs text-[var(--oa-text-secondary)]">None reported.</div> : <ul className="space-y-1">{d.models!.map((m, i) => <li key={i} className="truncate font-mono text-xs">{modelName(m)}</li>)}</ul>}</div>
        <div className="oa-glass-subtle p-3"><div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold">Recent activity</h3><button type="button" className="text-xs text-[var(--oa-accent)] hover:underline" onClick={() => go("activity")}>See all</button></div>
          {(d.audit_recent ?? []).length === 0 ? <div className="text-xs text-[var(--oa-text-secondary)]">No activity yet.</div> : <ul className="space-y-1.5">{d.audit_recent!.slice(0, 6).map((a, i) => <li key={i} className="flex items-center gap-2 text-xs"><TierBadge tier={a.tier} /><span className="min-w-0 flex-1 truncate font-mono">{a.tool_name}</span><span className="shrink-0 text-[10px] text-[var(--oa-text-secondary)]">{when(a.created_at)}</span></li>)}</ul>}</div>
      </div>
    </div>
  );
}

function ActivityTab() {
  const [q, setQ] = useState(""); const [dq, setDq] = useState(""); const [auto, setAuto] = useState(true); const [tier, setTier] = useState<number | null>(null); const [open, setOpen] = useState<number | null>(null);
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  const { data, error, loading, reload } = useGet<Audit[] | { audit: Audit[] }>(`/api/os/agent/audit?limit=200${dq ? `&q=${encodeURIComponent(dq)}` : ""}`, { poll: auto ? 5000 : 0 });
  const rows = asList<Audit>(data, "audit", "entries", "logs").filter((a) => tier == null || Number(a.tier) === tier);
  const parseArgs = (a: Audit) => { if (a.args !== undefined) return a.args; try { return a.args_json ? JSON.parse(a.args_json) : undefined; } catch { return a.args_json; } };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--oa-border)] p-2.5">
        <div className="relative min-w-[140px] flex-1"><Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--oa-text-secondary)]" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tool, reason, args…" aria-label="Search audit log" className={cx(inputCls, "pl-7")} /></div>
        {[null, 0, 1, 2].map((t) => <button key={String(t)} type="button" aria-pressed={tier === t} onClick={() => setTier(t)} className={cx("rounded-lg px-2 py-1 text-xs transition", tier === t ? "bg-[var(--oa-accent)] text-white" : "bg-white/10 text-[var(--oa-text-secondary)] hover:bg-white/15")}>{t == null ? "All" : `T${t}`}</button>)}
        <label className="flex items-center gap-1.5 text-xs text-[var(--oa-text-secondary)]">Live<Switch checked={auto} onChange={setAuto} label="Auto refresh" /></label>
        <button type="button" className={btnCls.icon} aria-label="Refresh" onClick={() => void reload()}><RefreshCw className={cx("h-4 w-4", loading && "animate-spin")} /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {error && !data ? <ErrorBox error={error} onRetry={() => void reload()} /> : loading && !data ? <div className="flex justify-center p-8"><Spinner /></div> : rows.length === 0 ? <Empty icon={<Activity className="h-9 w-9" />} title="No activity" hint="Agent tool calls will be recorded here." /> : (
          <ul>{rows.map((a, i) => (
            <li key={`${a.request_id}${i}`} className="border-b border-[var(--oa-border)]">
              <button type="button" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i} className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-white/5">
                <TierBadge tier={a.tier} />
                <span className="min-w-0 flex-1"><span className="block truncate font-mono text-xs">{a.tool_name}</span>{a.reason && <span className="block truncate text-[11px] text-[var(--oa-text-secondary)]">{a.reason}</span>}</span>
                {a.decision && <span className={cx("rounded px-1.5 text-[10px]", /allow|approv|ok/i.test(a.decision) ? "bg-emerald-500/20 text-emerald-300" : /den|block|reject/i.test(a.decision) ? "bg-rose-500/20 text-rose-300" : "bg-white/10")}>{a.decision}</span>}
                <span className="hidden shrink-0 text-[10px] text-[var(--oa-text-secondary)] sm:block">{when(a.created_at)}</span>
              </button>
              {open === i && <pre className="mx-3 mb-2 max-h-48 overflow-auto rounded-lg bg-black/30 p-2 font-mono text-[11px]">{JSON.stringify({ device: a.device_id, request_id: a.request_id, args: parseArgs(a) }, null, 2)}</pre>}
            </li>))}</ul>)}
      </div>
    </div>
  );
}

function ApprovalsTab() {
  const { data, error, loading, reload } = useGet<Approval[]>("/api/approvals", { poll: 4000 });
  const [busy, setBusy] = useState("");
  const decide = async (id: string, approved: boolean) => {
    setBusy(id);
    try { await api.post(`/api/approvals/${id}`, { approved, reason: approved ? "approved in Agent Studio" : "denied in Agent Studio" }); toast(approved ? "Approved" : "Denied", undefined, approved ? "success" : "info"); await reload(true); }
    catch (e) { toast("Decision failed", errMsg(e), "error"); } finally { setBusy(""); }
  };
  const list = asList<Approval>(data, "approvals");
  if (error && !data) return <ErrorBox error={error} onRetry={() => void reload()} />;
  if (loading && !data) return <div className="flex justify-center p-10"><Spinner /></div>;
  if (list.length === 0) return <Empty icon={<ShieldAlert className="h-9 w-9" />} title="No pending approvals" hint="Tier-2 actions the agent wants to take will show up here." />;
  return (
    <ul className="space-y-3 p-3">{list.map((a) => (
      <li key={a.request_id} className="oa-glass-subtle p-3">
        <div className="flex items-start gap-2"><TierBadge tier={a.tier} /><div className="min-w-0 flex-1"><div className="font-mono text-sm font-semibold">{a.tool_name}</div><div className="text-xs text-[var(--oa-text-secondary)]">{a.reason}</div></div></div>
        {a.untrusted_origin && <div className="mt-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-200">Triggered while processing untrusted data — verify the arguments.</div>}
        <pre className="mt-2 max-h-36 overflow-auto rounded-lg bg-black/30 p-2 font-mono text-[11px]">{JSON.stringify(a.args ?? {}, null, 2)}</pre>
        <div className="mt-2 flex justify-end gap-2"><button type="button" disabled={busy === a.request_id} className={btnCls.danger} onClick={() => void decide(a.request_id, false)}><X className="h-3.5 w-3.5" />Deny</button><button type="button" disabled={busy === a.request_id} className={btnCls.primary} onClick={() => void decide(a.request_id, true)}>{busy === a.request_id ? <Spinner className="h-3 w-3" /> : <Check className="h-3.5 w-3.5" />}Approve</button></div>
      </li>))}</ul>
  );
}

function ToolsTab() {
  const { data, error, loading, reload } = useGet<Overview>("/api/os/agent/overview");
  const [q, setQ] = useState("");
  if (loading && !data) return <div className="flex justify-center p-10"><Spinner /></div>;
  if (error && !data) return <ErrorBox error={error} onRetry={() => void reload()} />;
  const servers = data?.mcp_servers ?? [];
  const norm = (t: unknown) => (Array.isArray(t) ? t.map((x) => (typeof x === "string" ? { name: x } : (x as { name: string; tier?: number; description?: string }))) : []);
  return (
    <div className="p-3">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter tools…" aria-label="Filter tools" className={cx(inputCls, "mb-3")} />
      {servers.length === 0 ? <Empty icon={<Wrench className="h-9 w-9" />} title="No MCP servers reported" /> : servers.map((s) => {
        const tools = norm(s.tools).filter((t) => t.name?.toLowerCase().includes(q.toLowerCase()));
        return (
          <div key={s.name} className="oa-glass-subtle mb-3 p-3">
            <div className="mb-2 flex items-center gap-2"><span className={cx("h-2 w-2 rounded-full", /ok|run|up|ready|connected/i.test(s.status) ? "bg-emerald-400" : "bg-amber-400")} /><span className="text-sm font-semibold">{s.name}</span><span className="text-[11px] text-[var(--oa-text-secondary)]">{s.status} · {Array.isArray(s.tools) ? s.tools.length : String(s.tools)} tools</span></div>
            <div className="flex flex-wrap gap-1.5">{tools.map((t) => <span key={t.name} title={t.description} className={cx("rounded-md border px-2 py-0.5 font-mono text-[11px]", t.tier != null ? TIER[Math.min(2, Number(t.tier))].cls : "border-[var(--oa-border)] bg-white/5")}>{t.name}</span>)}{tools.length === 0 && <span className="text-xs text-[var(--oa-text-secondary)]">{Array.isArray(s.tools) ? "No match" : "Tool list not provided"}</span>}</div>
          </div>);
      })}
      <div className="flex items-center gap-3 text-[11px] text-[var(--oa-text-secondary)]">{TIER.map((t) => <span key={t.label} className={cx("rounded border px-1.5", t.cls)}>{t.label}</span>)}<span>colour = risk tier (when reported)</span></div>
    </div>
  );
}

function SkillsTab() {
  const { data, error, loading, reload } = useGet<{ name: string; description?: string; steps?: unknown[]; parameters?: unknown }[]>("/api/skills");
  const [open, setOpen] = useState<string | null>(null);
  if (loading && !data) return <div className="flex justify-center p-10"><Spinner /></div>;
  if (error && !data) return <ErrorBox error={error} onRetry={() => void reload()} />;
  const list = data ?? [];
  if (!list.length) return <Empty icon={<Sparkles className="h-9 w-9" />} title="No skills yet" hint="Skills are routines the agent has learned." />;
  return <ul className="space-y-2 p-3">{list.map((s) => (
    <li key={s.name} className="oa-glass-subtle"><button type="button" className="w-full p-3 text-left" aria-expanded={open === s.name} onClick={() => setOpen(open === s.name ? null : s.name)}><div className="text-sm font-semibold">{s.name}</div><div className="text-xs text-[var(--oa-text-secondary)]">{s.description}</div></button>
      {open === s.name && <div className="border-t border-[var(--oa-border)] p-3"><ol className="list-decimal space-y-1 pl-4 text-xs">{(s.steps ?? []).map((st, i) => <li key={i}>{typeof st === "string" ? st : <code className="break-all">{JSON.stringify(st)}</code>}</li>)}</ol></div>}</li>))}</ul>;
}

function MemoryTab() {
  const [q, setQ] = useState(""); const [res, setRes] = useState<unknown[] | null>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const [fact, setFact] = useState(""); const [cat, setCat] = useState("preference"); const [adding, setAdding] = useState(false);
  const search = async (e?: React.FormEvent) => { e?.preventDefault(); if (!q.trim()) return; setBusy(true); setErr(""); try { setRes(asList(await api.get(`/api/memory/search?q=${encodeURIComponent(q)}&limit=20`), "results", "memories")); } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); } };
  const add = async (e: React.FormEvent) => { e.preventDefault(); if (!fact.trim()) return; setAdding(true); try { await api.post("/api/memory", { text: fact.trim(), category: cat }); toast("Memory saved", undefined, "success"); setFact(""); } catch (x) { toast("Could not save memory", errMsg(x), "error"); } finally { setAdding(false); } };
  const text = (m: unknown) => typeof m === "string" ? m : (m as { text?: string; memory?: string; content?: string }).text ?? (m as { memory?: string }).memory ?? (m as { content?: string }).content ?? JSON.stringify(m);
  return (
    <div className="space-y-4 p-3">
      <form onSubmit={add} className="oa-glass-subtle space-y-2 p-3"><h3 className="text-sm font-semibold">Teach the agent something</h3>
        <textarea value={fact} onChange={(e) => setFact(e.target.value)} rows={2} placeholder="e.g. I prefer dark themes and metric units" aria-label="New memory" className={inputCls} />
        <div className="flex gap-2"><select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category" className={cx(inputCls, "w-40")}>{["preference", "fact", "routine", "person"].map((c) => <option key={c}>{c}</option>)}</select><button type="submit" disabled={adding || !fact.trim()} className={cx(btnCls.primary, "ml-auto")}><Plus className="h-3.5 w-3.5" />Save memory</button></div></form>
      <form onSubmit={search} className="flex gap-2"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search memory…" aria-label="Search memory" className={inputCls} /><button type="submit" disabled={busy || !q.trim()} className={btnCls.ghost}>{busy ? <Spinner className="h-3 w-3" /> : <Search className="h-3.5 w-3.5" />}Search</button></form>
      {err && <ErrorBox error={err} />}
      {res && (res.length === 0 ? <Empty title="No matching memories" /> : <ul className="space-y-1.5">{res.map((m, i) => <li key={i} className="rounded-xl border border-[var(--oa-border)] bg-white/5 px-3 py-2 text-sm">{text(m)}{(m as { category?: string })?.category && <span className="ml-2 rounded bg-white/10 px-1.5 text-[10px]">{(m as { category: string }).category}</span>}</li>)}</ul>)}
    </div>
  );
}

function SchedulerTab() {
  const [paths] = useState(["/api/os/scheduler/jobs", "/api/scheduler/jobs"]);
  const [jobs, setJobs] = useState<Record<string, unknown>[] | null>(null); const [loading, setLoading] = useState(true); const [none, setNone] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    for (const p of paths) { try { setJobs(asList(await api.get(p), "jobs")); setNone(false); setLoading(false); return; } catch { /* try next */ } }
    setNone(true); setLoading(false);
  }, [paths]);
  useEffect(() => { void load(); }, [load]);
  if (loading) return <div className="flex justify-center p-10"><Spinner /></div>;
  if (none) return <Empty icon={<CalendarClock className="h-9 w-9" />} title="Scheduler not available" hint="This brain doesn't expose a job list yet. Ask the agent to schedule routines and they'll run automatically." />;
  if (!jobs?.length) return <Empty icon={<CalendarClock className="h-9 w-9" />} title="No scheduled jobs" />;
  return <ul className="space-y-2 p-3">{jobs.map((j, i) => <li key={i} className="oa-glass-subtle p-3"><div className="text-sm font-medium">{String(j.name ?? j.id ?? `Job ${i + 1}`)}</div><div className="text-xs text-[var(--oa-text-secondary)]">{String(j.schedule ?? j.cron ?? j.trigger ?? "")}</div>{j.description ? <div className="mt-1 text-xs">{String(j.description)}</div> : null}</li>)}</ul>;
}

export default function AgentStudioApp({ args }: AppProps) {
  const initial = (args?.tab as Tab) ?? "overview";
  const [tab, setTab] = useState<Tab>(TABS.some((t) => t.id === initial) ? initial : "overview");
  const want = args?.tab as Tab | undefined;
  useEffect(() => { if (want && TABS.some((t) => t.id === want)) setTab(want); }, [want]);
  const pending = useGet<unknown[]>("/api/approvals", { poll: 5000 });
  const nPending = useMemo(() => asList(pending.data).length, [pending.data]);
  return (
    <div className="flex h-full min-h-0 flex-col text-[var(--oa-text-primary)] sm:flex-row">
      <nav aria-label="Agent Studio sections" className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-[var(--oa-border)] p-1.5 sm:w-44 sm:flex-col sm:border-b-0 sm:border-r">
        {TABS.map((t) => (
          <button key={t.id} type="button" onClick={() => setTab(t.id)} aria-current={tab === t.id ? "page" : undefined}
            className={cx("flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-sm transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]", tab === t.id ? "bg-[var(--oa-accent)] text-white" : "text-[var(--oa-text-secondary)] hover:bg-white/10 hover:text-[var(--oa-text-primary)]")}>
            <t.icon className="h-4 w-4" />{t.label}{t.id === "approvals" && nPending > 0 && <span className="ml-auto rounded-full bg-rose-500 px-1.5 text-[10px] font-bold text-white">{nPending}</span>}
          </button>))}
      </nav>
      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        {tab === "overview" && <OverviewTab go={setTab} />}
        {tab === "activity" && <ActivityTab />}
        {tab === "approvals" && <ApprovalsTab />}
        {tab === "tools" && <ToolsTab />}
        {tab === "skills" && <SkillsTab />}
        {tab === "memory" && <MemoryTab />}
        {tab === "scheduler" && <SchedulerTab />}
      </main>
    </div>
  );
}

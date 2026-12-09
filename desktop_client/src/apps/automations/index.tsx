"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { History, LayoutTemplate, Play, Plus, Save, Sparkles, TestTube2, Trash2, Wand2, X, Zap } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { toast } from "@/os/toast";
import { useOsEvents } from "@/os/events";
import { btnCls, cx, Empty, ErrorBox, errMsg, inputCls, Modal, Spinner, Switch, useGet } from "../_ui";
import { emptyRule, Rule, RuleBuilder } from "./builder";

interface Auto extends Rule {
  id: string;
  enabled: boolean;
  last_run: string | null;
  run_count: number;
  last_status: string | null;
  summary: string;
}
interface Template extends Rule { id: string; description: string; summary: string }
interface Run { id: string; ts: number; status: string; source: string; output: string }

const STATUS_CLS: Record<string, string> = {
  ok: "bg-emerald-500/20", error: "bg-rose-500/25", running: "bg-sky-500/25", skipped: "bg-amber-500/25", "dry-run": "bg-violet-500/25",
};
function Badge({ s }: { s: string | null }) {
  if (!s) return null;
  return <span className={cx("rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[var(--oa-text-primary)]", STATUS_CLS[s] ?? "bg-[var(--oa-hover)]")}>{s}</span>;
}

/** first balanced {...} object in free text (agent replies may wrap JSON in prose or code fences) */
export function extractJson(text: string): unknown {
  for (let i = text.indexOf("{"); i >= 0; i = text.indexOf("{", i + 1)) {
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < text.length; j++) {
      const c = text[j];
      if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        try { return JSON.parse(text.slice(i, j + 1)); } catch { break; }
      }
    }
  }
  return null;
}

const PROMPT = (d: string) =>
  `Design an OS automation rule for this request: "${d}".\nReply with ONLY one JSON object (no prose, no code fence) shaped like:\n` +
  `{"name": string, "trigger": T, "actions": [A, ...], "cooldown_s": number, "max_per_hour": number}\n` +
  `T is one of: {"type":"schedule","mode":"interval","every":15,"unit":"minutes|hours"} | {"type":"schedule","mode":"daily","at":"09:00","weekdays_only":true} | ` +
  `{"type":"system","metric":"cpu|memory|disk","op":">|<","value":90,"minutes":5} | {"type":"system","metric":"battery","op":"<","value":20,"unplugged":true} | ` +
  `{"type":"system","metric":"process","op":"running|not_running","name":"firefox"} | {"type":"system","metric":"network","op":"connected|disconnected"} | ` +
  `{"type":"file","folder":"~/Downloads","event":"created|modified","pattern":"*.pdf"} | {"type":"calendar","minutes_before":10} | {"type":"notification","keyword":"..."} | {"type":"manual"}.\n` +
  `A is one of: {"type":"agent","text":"..."} | {"type":"open_app","app":"notes"} | {"type":"notify","title":"...","body":"...","level":"info|warning"} | ` +
  `{"type":"task","title":"..."} | {"type":"note","title":"...","body":"..."} | {"type":"skill","name":"...","args":"..."}. Placeholders {{file}}, {{event}}, {{condition}} may be used in text.`;

export default function AutomationsApp(_: AppProps) {
  const list = useGet<{ automations: Auto[] }>("/api/os/automations");
  const [sel, setSel] = useState<string | "new" | null>(null);
  const [draft, setDraft] = useState<Rule>(emptyRule());
  const [dirty, setDirty] = useState(false);
  const [summary, setSummary] = useState("");
  const [vErr, setVErr] = useState("");
  const [busy, setBusy] = useState("");
  const [showTpl, setShowTpl] = useState(false);
  const [hist, setHist] = useState<string | null>(null);
  const [desc, setDesc] = useState("");
  const [aiErr, setAiErr] = useState("");
  const autos = list.data?.automations ?? [];

  useOsEvents(useCallback((ev) => { if (ev.kind === "automation_run") { void list.reload(true); setHistTick((t) => t + 1); } }, [list]));
  const [histTick, setHistTick] = useState(0);

  // debounced plain-English preview from the server
  const seq = useRef(0);
  useEffect(() => {
    if (sel === null) return;
    const id = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const r = await api.post<{ summary: string }>("/api/os/automations/validate", { name: draft.name || "Untitled", trigger: draft.trigger, actions: draft.actions, cooldown_s: draft.cooldown_s, max_per_hour: draft.max_per_hour });
        if (id === seq.current) { setSummary(r.summary); setVErr(""); }
      } catch (e) { if (id === seq.current) { setSummary(""); setVErr(errMsg(e)); } }
    }, 400);
    return () => clearTimeout(t);
  }, [draft, sel]);

  const open = (a: Auto | "new") => {
    if (a === "new") { setDraft(emptyRule()); setSel("new"); } else { setDraft({ id: a.id, name: a.name, trigger: a.trigger, actions: a.actions, enabled: a.enabled, cooldown_s: a.cooldown_s, max_per_hour: a.max_per_hour }); setSel(a.id); }
    setDirty(false);
  };
  const edit = (r: Rule) => { setDraft(r); setDirty(true); };

  const save = async () => {
    setBusy("save");
    try {
      const body = { name: draft.name, trigger: draft.trigger, actions: draft.actions, cooldown_s: draft.cooldown_s, max_per_hour: draft.max_per_hour };
      const r = draft.id ? await api.put<Auto>(`/api/os/automations/${draft.id}`, body) : await api.post<Auto>("/api/os/automations", body);
      toast("Automation saved", draft.id ? undefined : "It is off until you switch it on.", "success");
      await list.reload(true);
      setSel(r.id); setDraft({ ...draft, id: r.id, enabled: r.enabled }); setDirty(false);
    } catch (e) { toast("Could not save", errMsg(e), "error"); } finally { setBusy(""); }
  };
  const toggle = async (a: Auto, v: boolean) => {
    list.setData({ automations: autos.map((x) => (x.id === a.id ? { ...x, enabled: v } : x)) });
    try { await api.put(`/api/os/automations/${a.id}`, { enabled: v }); } catch (e) { toast("Could not change", errMsg(e), "error"); }
    void list.reload(true);
  };
  const remove = async (a: Auto) => {
    if (!window.confirm(`Delete "${a.name}"?`)) return;
    try { await api.del(`/api/os/automations/${a.id}`); if (sel === a.id) setSel(null); void list.reload(true); } catch (e) { toast("Delete failed", errMsg(e), "error"); }
  };
  const run = async (id: string, dry: boolean) => {
    setBusy(dry ? "dry" : "run");
    try {
      const r = await api.post<{ status: string; output: string }>(`/api/os/automations/${id}/run`, { dry_run: dry });
      toast(dry ? "Dry run (nothing executed)" : `Run ${r.status}`, r.output.slice(0, 220), r.status === "error" ? "error" : "success");
      setHist(id);
    } catch (e) { toast("Run failed", errMsg(e), "error"); } finally { setBusy(""); void list.reload(true); }
  };
  const useTemplate = (t: Template) => { setDraft({ name: t.name, trigger: t.trigger, actions: t.actions, cooldown_s: t.cooldown_s, max_per_hour: t.max_per_hour }); setSel("new"); setDirty(true); setShowTpl(false); };

  const ask = async () => {
    if (!desc.trim()) return;
    setBusy("ai"); setAiErr("");
    try {
      const r = await api.post<{ reply: string }>("/api/prompt", { text: PROMPT(desc.trim()), session_id: "automations-builder", mode: "auto" });
      const obj = extractJson(r.reply ?? "") as Record<string, unknown> | null;
      if (!obj || typeof obj !== "object") throw new Error("The agent did not return a rule I could read. Try rephrasing.");
      const v = await api.post<{ rule: Rule }>("/api/os/automations/validate", obj).catch((e) => { throw new Error(`The proposed rule is invalid: ${errMsg(e)}`); });
      setDraft({ ...v.rule }); setSel("new"); setDirty(true); setDesc("");
      toast("Rule drafted", "Review it, then save. It stays off until you enable it.", "agent");
    } catch (e) { setAiErr(errMsg(e)); } finally { setBusy(""); }
  };

  const cur = sel && sel !== "new" ? autos.find((a) => a.id === sel) : null;
  return (
    <div className="relative flex h-full min-h-0 flex-col text-[var(--oa-text-primary)]">
      <header className="flex flex-wrap items-center gap-2 border-b border-[var(--oa-border)] p-2.5">
        <form className="flex min-w-[240px] flex-1 items-center gap-2" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
          <Wand2 className="h-4 w-4 shrink-0 text-[var(--oa-accent)]" aria-hidden />
          <input aria-label="Describe an automation and let the agent build it" className={inputCls} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Describe it and let the agent build it… e.g. “when battery is under 15%, warn me”" disabled={busy === "ai"} />
          <button type="submit" className={btnCls.primary} disabled={busy === "ai" || !desc.trim()}>{busy === "ai" ? <Spinner className="text-white" /> : <Sparkles className="h-3.5 w-3.5" />} Build</button>
        </form>
        <button type="button" className={btnCls.ghost} onClick={() => setShowTpl(true)}><LayoutTemplate className="h-3.5 w-3.5" /> Templates</button>
        <button type="button" className={btnCls.primary} onClick={() => open("new")}><Plus className="h-3.5 w-3.5" /> New</button>
      </header>
      {aiErr && <ErrorBox error={aiErr} />}
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Automations" className="w-[300px] shrink-0 overflow-y-auto border-r border-[var(--oa-border)] p-2">
          {list.loading && !list.data && <div className="flex justify-center p-6"><Spinner /></div>}
          {list.error && <ErrorBox error={list.error} onRetry={() => void list.reload()} />}
          {list.data && autos.length === 0 && (
            <Empty icon={<Zap className="h-8 w-8" />} title="No automations yet" hint="Automate the OS: pick a template or describe what you want and the agent drafts it." action={<button className={btnCls.primary} onClick={() => setShowTpl(true)}>Browse templates</button>} />
          )}
          <ul className="flex flex-col gap-1.5">
            {autos.map((a) => (
              <li key={a.id}>
                <div className={cx("rounded-xl border p-2.5 transition", sel === a.id ? "border-[var(--oa-accent)] bg-[var(--oa-hover)]" : "border-[var(--oa-border)] hover:bg-[var(--oa-hover)]")}>
                  <div className="flex items-start gap-2">
                    <button type="button" onClick={() => open(a)} className="min-w-0 flex-1 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]" aria-label={`Edit ${a.name}`}>
                      <div className="truncate text-sm font-semibold">{a.name}</div>
                      <div className="mt-0.5 line-clamp-2 text-[11px] text-[var(--oa-text-secondary)]">{a.summary}</div>
                    </button>
                    <Switch checked={a.enabled} onChange={(v) => void toggle(a, v)} label={`${a.enabled ? "Disable" : "Enable"} ${a.name}`} />
                  </div>
                  <div className="mt-1.5 flex items-center gap-2 text-[10px] text-[var(--oa-text-secondary)]">
                    <Badge s={a.last_status} />
                    <span>{a.run_count} run{a.run_count === 1 ? "" : "s"}</span>
                    <span className="flex-1" />
                    <button type="button" aria-label={`History of ${a.name}`} className={btnCls.icon} onClick={() => setHist(a.id)}><History className="h-3.5 w-3.5" /></button>
                    <button type="button" aria-label={`Delete ${a.name}`} className={btnCls.icon} onClick={() => void remove(a)}><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </nav>
        <main className="flex min-w-0 flex-1 flex-col">
          {sel === null ? (
            <div className="flex-1 overflow-y-auto p-4"><Empty icon={<Zap className="h-10 w-10" />} title="Select or create an automation" hint="Each rule is a trigger (what happens) followed by actions (what the OS or agent does). Agent actions still ask for approval on risky steps." /></div>
          ) : (
            <>
            <div className="flex-1 overflow-y-auto p-4"><div className="mx-auto flex max-w-2xl flex-col gap-3">
              <div className="rounded-xl border border-[var(--oa-accent)]/40 bg-[var(--oa-accent)]/10 p-3 text-sm" aria-live="polite">
                <div className="mb-0.5 text-[10px] font-bold uppercase tracking-wide text-[var(--oa-text-secondary)]">In plain English</div>
                {vErr ? <span className="text-[var(--oa-danger)]">{vErr}</span> : summary || <Spinner />}
              </div>
              <RuleBuilder rule={draft} onChange={edit} />
            </div></div>
              <div className="flex flex-wrap items-center gap-2 border-t border-[var(--oa-border)] p-3">
                <button type="button" className={btnCls.primary} onClick={() => void save()} disabled={!!vErr || !draft.name.trim() || busy === "save" || (!dirty && sel !== "new")}><Save className="h-3.5 w-3.5" /> {sel === "new" ? "Create" : "Save changes"}</button>
                {cur && (
                  <>
                    <button type="button" className={btnCls.ghost} onClick={() => void run(cur.id, true)} disabled={!!busy || dirty} title="Shows what would happen without doing anything"><TestTube2 className="h-3.5 w-3.5" /> Test (dry run)</button>
                    <button type="button" className={btnCls.ghost} onClick={() => void run(cur.id, false)} disabled={!!busy || dirty}><Play className="h-3.5 w-3.5" /> Run now</button>
                  </>
                )}
                {dirty && cur && <span className="text-[11px] text-[var(--oa-text-secondary)]">Save before testing</span>}
              </div>
            </>
          )}
        </main>
        {hist && <HistoryDrawer id={hist} name={autos.find((a) => a.id === hist)?.name ?? "Automation"} tick={histTick} onClose={() => setHist(null)} />}
      </div>
      <TemplatesModal open={showTpl} onClose={() => setShowTpl(false)} onPick={useTemplate} />
    </div>
  );
}

function HistoryDrawer({ id, name, tick, onClose }: { id: string; name: string; tick: number; onClose: () => void }) {
  const { data, error, loading, reload } = useGet<{ runs: Run[] }>(`/api/os/automations/${id}/runs`);
  useEffect(() => { if (tick) void reload(true); }, [tick, reload]);
  return (
    <aside aria-label={`Run history of ${name}`} className="absolute inset-y-0 right-0 z-20 flex w-[340px] max-w-full flex-col border-l border-[var(--oa-border)] shadow-xl" style={{ background: "var(--oa-bg-elevated)" }}>
      <div className="flex items-center gap-2 border-b border-[var(--oa-border)] p-3">
        <History className="h-4 w-4" aria-hidden />
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">History: {name}</h2>
        <button type="button" aria-label="Close history" className={btnCls.icon} onClick={onClose}><X className="h-4 w-4" /></button>
      </div>
      <div className="flex-1 overflow-y-auto p-2">
        {loading && !data && <div className="flex justify-center p-6"><Spinner /></div>}
        {error && <ErrorBox error={error} onRetry={() => void reload()} />}
        {data && data.runs.length === 0 && <Empty title="Never ran" hint="Runs from triggers, Run now and dry runs appear here (last 50)." />}
        <ul className="flex flex-col gap-1.5">
          {data?.runs.map((r) => (
            <li key={r.id} className="rounded-lg border border-[var(--oa-border)] p-2 text-xs">
              <div className="flex items-center gap-2"><Badge s={r.status} /><span className="text-[var(--oa-text-secondary)]">{r.source}</span><span className="flex-1" /><time className="text-[10px] text-[var(--oa-text-secondary)]">{new Date(r.ts * 1000).toLocaleString()}</time></div>
              {r.output && <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-words font-sans text-[11px] text-[var(--oa-text-secondary)]">{r.output}</pre>}
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}

function TemplatesModal({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (t: Template) => void }) {
  const { data, error, loading, reload } = useGet<{ templates: Template[] }>(open ? "/api/os/automations/templates" : null);
  return (
    <Modal open={open} onClose={onClose} title="Templates" width="max-w-2xl">
      {loading && <div className="flex justify-center p-6"><Spinner /></div>}
      {error && <ErrorBox error={error} onRetry={() => void reload()} />}
      <div className="grid gap-2 sm:grid-cols-2">
        {data?.templates.map((t) => (
          <button key={t.id} type="button" onClick={() => onPick(t)} className="rounded-xl border border-[var(--oa-border)] p-3 text-left transition hover:border-[var(--oa-accent)] hover:bg-[var(--oa-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]">
            <div className="text-sm font-semibold">{t.name}</div>
            <div className="mt-1 text-[11px] text-[var(--oa-text-secondary)]">{t.description}</div>
          </button>
        ))}
      </div>
    </Modal>
  );
}

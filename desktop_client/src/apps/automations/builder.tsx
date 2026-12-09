"use client";
import React from "react";
import { ArrowDown, Plus, Trash2 } from "lucide-react";
import { APPS } from "@/os/registry";
import { btnCls, cx, inputCls } from "../_ui";

export type Obj = Record<string, any>;
export interface Rule {
  id?: string;
  name: string;
  trigger: Obj;
  actions: Obj[];
  enabled?: boolean;
  cooldown_s: number;
  max_per_hour: number;
}

export const TRIGGER_LABELS: Record<string, string> = {
  schedule: "On a schedule", system: "System condition", file: "File event", calendar: "Calendar event", notification: "Notification", manual: "Manual (Run button)",
};
export const ACTION_LABELS: Record<string, string> = {
  agent: "Ask the agent", open_app: "Open an app", ui_command: "UI command", notify: "Send notification", task: "Create task", note: "Create note", skill: "Run agent skill",
};

export function defaultTrigger(type: string): Obj {
  switch (type) {
    case "schedule": return { type, mode: "daily", at: "09:00", weekdays_only: true };
    case "system": return { type, metric: "cpu", op: ">", value: 90, minutes: 5 };
    case "file": return { type, folder: "~/Downloads", event: "created", pattern: "*" };
    case "calendar": return { type, minutes_before: 10 };
    case "notification": return { type, keyword: "" };
    default: return { type: "manual" };
  }
}
export function defaultAction(type: string): Obj {
  switch (type) {
    case "agent": return { type, text: "" };
    case "open_app": return { type, app: "notes" };
    case "ui_command": return { type, action: "toast", text: "" };
    case "notify": return { type, title: "", body: "", level: "info" };
    case "task": return { type, title: "" };
    case "note": return { type, title: "", body: "" };
    default: return { type: "skill", name: "", args: "" };
  }
}
export const emptyRule = (): Rule => ({ name: "", trigger: defaultTrigger("schedule"), actions: [defaultAction("notify")], cooldown_s: 60, max_per_hour: 6 });

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={cx("flex flex-col gap-1 text-[11px] font-medium text-[var(--oa-text-secondary)]", className)}>
      {label}
      {children}
    </label>
  );
}
const sel = cx(inputCls, "pr-6");
const num = (v: string) => (v === "" ? "" : Number(v));

function Card({ tone, title, children, onRemove, index }: { tone: "trigger" | "action"; title: string; children: React.ReactNode; onRemove?: () => void; index?: number }) {
  return (
    <section aria-label={title} className="rounded-xl border border-[var(--oa-border)] bg-[var(--oa-bg-secondary)] p-3">
      <div className="mb-2 flex items-center gap-2">
        <span className={cx("rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide", tone === "trigger" ? "bg-amber-500/20 text-[var(--oa-text-primary)]" : "bg-[var(--oa-accent)]/20 text-[var(--oa-text-primary)]")}>
          {tone === "trigger" ? "If" : `Then${index ? ` ${index + 1}` : ""}`}
        </span>
        <span className="flex-1 text-xs font-semibold">{title}</span>
        {onRemove && (
          <button type="button" aria-label={`Remove ${title}`} onClick={onRemove} className={btnCls.icon}>
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {children}
    </section>
  );
}

function TriggerForm({ t, set }: { t: Obj; set: (t: Obj) => void }) {
  const u = (p: Obj) => set({ ...t, ...p });
  const g = "grid grid-cols-2 gap-2 sm:grid-cols-4";
  if (t.type === "schedule")
    return (
      <div className={g}>
        <Field label="Repeat">
          <select className={sel} value={t.mode} onChange={(e) => set(e.target.value === "daily" ? { type: "schedule", mode: "daily", at: "09:00", weekdays_only: false } : { type: "schedule", mode: "interval", every: 15, unit: "minutes" })}>
            <option value="interval">Repeating</option>
            <option value="daily">At a time</option>
          </select>
        </Field>
        {t.mode === "interval" ? (
          <>
            <Field label="Every"><input className={inputCls} type="number" min={1} value={t.every ?? ""} onChange={(e) => u({ every: num(e.target.value) })} /></Field>
            <Field label="Unit">
              <select className={sel} value={t.unit} onChange={(e) => u({ unit: e.target.value })}><option value="minutes">minutes</option><option value="hours">hours</option></select>
            </Field>
          </>
        ) : (
          <>
            <Field label="At"><input className={inputCls} type="time" value={t.at ?? "09:00"} onChange={(e) => u({ at: e.target.value })} /></Field>
            <label className="flex items-end gap-2 pb-1.5 text-xs">
              <input type="checkbox" checked={!!t.weekdays_only} onChange={(e) => u({ weekdays_only: e.target.checked })} /> Weekdays only
            </label>
          </>
        )}
      </div>
    );
  if (t.type === "system") {
    const m = t.metric;
    const level = ["cpu", "memory", "disk", "battery"].includes(m);
    return (
      <div className={g}>
        <Field label="What">
          <select className={sel} value={m} onChange={(e) => {
            const metric = e.target.value;
            set(["cpu", "memory", "disk"].includes(metric) ? { type: "system", metric, op: ">", value: 90, minutes: 5 }
              : metric === "battery" ? { type: "system", metric, op: "<", value: 20, minutes: 0, unplugged: true }
              : metric === "process" ? { type: "system", metric, op: "running", name: "", minutes: 0 }
              : { type: "system", metric, op: "disconnected", minutes: 1 });
          }}>
            <option value="cpu">CPU usage</option><option value="memory">Memory usage</option><option value="disk">Disk usage</option>
            <option value="battery">Battery</option><option value="process">A process</option><option value="network">Network</option>
          </select>
        </Field>
        {level && (
          <>
            <Field label="Is"><select className={sel} value={t.op} onChange={(e) => u({ op: e.target.value })}><option value=">">above</option><option value="<">below</option></select></Field>
            <Field label="Percent"><input className={inputCls} type="number" min={0} max={100} value={t.value ?? ""} onChange={(e) => u({ value: num(e.target.value) })} /></Field>
          </>
        )}
        {m === "process" && (
          <>
            <Field label="Is"><select className={sel} value={t.op} onChange={(e) => u({ op: e.target.value })}><option value="running">running</option><option value="not_running">not running</option></select></Field>
            <Field label="Process name"><input className={inputCls} value={t.name ?? ""} placeholder="firefox" onChange={(e) => u({ name: e.target.value })} /></Field>
          </>
        )}
        {m === "network" && (
          <Field label="Is"><select className={sel} value={t.op} onChange={(e) => u({ op: e.target.value })}><option value="connected">connected</option><option value="disconnected">disconnected</option></select></Field>
        )}
        {m !== "battery" && <Field label="For (minutes)"><input className={inputCls} type="number" min={0} value={t.minutes ?? 0} onChange={(e) => u({ minutes: num(e.target.value) })} /></Field>}
        {m === "battery" && (
          <label className="flex items-end gap-2 pb-1.5 text-xs"><input type="checkbox" checked={!!t.unplugged} onChange={(e) => u({ unplugged: e.target.checked })} /> Only when unplugged</label>
        )}
      </div>
    );
  }
  if (t.type === "file")
    return (
      <div className={g}>
        <Field label="Folder" className="col-span-2"><input className={inputCls} value={t.folder ?? ""} onChange={(e) => u({ folder: e.target.value })} /></Field>
        <Field label="Event"><select className={sel} value={t.event} onChange={(e) => u({ event: e.target.value })}><option value="created">created</option><option value="modified">modified</option></select></Field>
        <Field label="Pattern"><input className={inputCls} value={t.pattern ?? "*"} placeholder="*.pdf" onChange={(e) => u({ pattern: e.target.value })} /></Field>
      </div>
    );
  if (t.type === "calendar")
    return <div className={g}><Field label="Minutes before start"><input className={inputCls} type="number" min={0} value={t.minutes_before ?? 10} onChange={(e) => u({ minutes_before: num(e.target.value) })} /></Field></div>;
  if (t.type === "notification")
    return <div className={g}><Field label="Contains keyword" className="col-span-2"><input className={inputCls} value={t.keyword ?? ""} onChange={(e) => u({ keyword: e.target.value })} /></Field></div>;
  return <p className="text-xs text-[var(--oa-text-secondary)]">Runs only when you press Run.</p>;
}

function ActionForm({ a, set }: { a: Obj; set: (a: Obj) => void }) {
  const u = (p: Obj) => set({ ...a, ...p });
  const hint = <span className="font-normal opacity-80">Use {"{{file}}"}, {"{{event}}"}, {"{{condition}}"} to insert trigger details.</span>;
  switch (a.type) {
    case "agent":
      return (
        <Field label="Task for the agent">
          <textarea className={cx(inputCls, "min-h-[64px] resize-y")} value={a.text ?? ""} placeholder="e.g. Summarize today's calendar and tasks" onChange={(e) => u({ text: e.target.value })} />
          {hint}
          <span className="font-normal opacity-80">Risky steps still wait for your approval.</span>
        </Field>
      );
    case "open_app":
      return (
        <Field label="App">
          <select className={sel} value={a.app} onChange={(e) => u({ app: e.target.value })}>
            {APPS.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </Field>
      );
    case "ui_command":
      return (
        <div className="grid grid-cols-2 gap-2">
          <Field label="Command">
            <select className={sel} value={a.action} onChange={(e) => u({ action: e.target.value })}>
              {["toast", "lock", "open_app", "close_app", "focus_app", "snap", "switch_workspace"].map((x) => <option key={x}>{x}</option>)}
            </select>
          </Field>
          <Field label="App or text"><input className={inputCls} value={a.app ?? a.text ?? ""} onChange={(e) => (["toast"].includes(a.action) ? u({ text: e.target.value, app: undefined }) : u({ app: e.target.value, text: undefined }))} /></Field>
        </div>
      );
    case "notify":
      return (
        <div className="grid grid-cols-2 gap-2">
          <Field label="Title"><input className={inputCls} value={a.title ?? ""} onChange={(e) => u({ title: e.target.value })} /></Field>
          <Field label="Level"><select className={sel} value={a.level ?? "info"} onChange={(e) => u({ level: e.target.value })}>{["info", "success", "warning", "error", "agent"].map((x) => <option key={x}>{x}</option>)}</select></Field>
          <Field label="Message" className="col-span-2"><input className={inputCls} value={a.body ?? ""} onChange={(e) => u({ body: e.target.value })} /></Field>
        </div>
      );
    case "task":
      return <Field label="Task title"><input className={inputCls} value={a.title ?? ""} onChange={(e) => u({ title: e.target.value })} /></Field>;
    case "note":
      return (
        <div className="grid gap-2">
          <Field label="Note title"><input className={inputCls} value={a.title ?? ""} onChange={(e) => u({ title: e.target.value })} /></Field>
          <Field label="Body"><textarea className={cx(inputCls, "min-h-[48px]")} value={a.body ?? ""} onChange={(e) => u({ body: e.target.value })} /></Field>
        </div>
      );
    default:
      return (
        <div className="grid grid-cols-2 gap-2">
          <Field label="Skill name"><input className={inputCls} value={a.name ?? ""} placeholder="my-saved-skill" onChange={(e) => u({ name: e.target.value })} /></Field>
          <Field label="Arguments"><input className={inputCls} value={a.args ?? ""} onChange={(e) => u({ args: e.target.value })} /></Field>
        </div>
      );
  }
}

export function RuleBuilder({ rule, onChange }: { rule: Rule; onChange: (r: Rule) => void }) {
  const setAction = (i: number, a: Obj) => onChange({ ...rule, actions: rule.actions.map((x, j) => (j === i ? a : x)) });
  return (
    <div className="flex flex-col gap-1">
      <Field label="Name"><input className={inputCls} value={rule.name} placeholder="Name this automation" onChange={(e) => onChange({ ...rule, name: e.target.value })} /></Field>
      <div className="mt-2" />
      <Card tone="trigger" title={TRIGGER_LABELS[rule.trigger.type] ?? "Trigger"}>
        <Field label="Trigger type" className="mb-2 max-w-xs">
          <select className={sel} value={rule.trigger.type} onChange={(e) => onChange({ ...rule, trigger: defaultTrigger(e.target.value) })}>
            {Object.entries(TRIGGER_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        <TriggerForm t={rule.trigger} set={(t) => onChange({ ...rule, trigger: t })} />
      </Card>
      {rule.actions.map((a, i) => (
        <React.Fragment key={i}>
          <ArrowDown className="mx-auto h-4 w-4 text-[var(--oa-text-secondary)]" aria-hidden />
          <Card tone="action" index={rule.actions.length > 1 ? i : undefined} title={ACTION_LABELS[a.type] ?? "Action"} onRemove={rule.actions.length > 1 ? () => onChange({ ...rule, actions: rule.actions.filter((_, j) => j !== i) }) : undefined}>
            <Field label="Action type" className="mb-2 max-w-xs">
              <select className={sel} value={a.type} onChange={(e) => setAction(i, defaultAction(e.target.value))}>
                {Object.entries(ACTION_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </Field>
            <ActionForm a={a} set={(x) => setAction(i, x)} />
          </Card>
        </React.Fragment>
      ))}
      <button type="button" className={cx(btnCls.ghost, "mt-2 self-start")} onClick={() => onChange({ ...rule, actions: [...rule.actions, defaultAction("notify")] })} disabled={rule.actions.length >= 8}>
        <Plus className="h-3.5 w-3.5" /> Add action
      </button>
      <details className="mt-3 text-xs">
        <summary className="cursor-pointer text-[var(--oa-text-secondary)]">Safety limits (loop guards)</summary>
        <div className="mt-2 grid max-w-md grid-cols-2 gap-2">
          <Field label="Cooldown (seconds)"><input className={inputCls} type="number" min={0} value={rule.cooldown_s} onChange={(e) => onChange({ ...rule, cooldown_s: Number(e.target.value) })} /></Field>
          <Field label="Max runs per hour"><input className={inputCls} type="number" min={1} max={120} value={rule.max_per_hour} onChange={(e) => onChange({ ...rule, max_per_hour: Number(e.target.value) })} /></Field>
        </div>
      </details>
    </div>
  );
}

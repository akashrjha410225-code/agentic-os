"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlarmClock, CalendarDays, Check, CheckCircle2, ChevronDown, Flag, ListTodo, Plus, Trash2, Calendar as CalIcon } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { toast } from "@/os/toast";
import { useOsEvents } from "@/os/events";
import { btnCls, cx, Empty, ErrorBox, errMsg, inputCls, Spinner } from "../_ui";
import { parseQuickAdd } from "./parse";

interface Task {
  id: string;
  title: string;
  notes: string;
  done: boolean;
  priority: number;
  due_at: string | null;
  list: string;
  created_at: string;
  completed_at: string | null;
}

type View = "today" | "upcoming" | "overdue" | "done" | "all";
const PRI = [
  { label: "None", cls: "text-[var(--oa-text-secondary)]", color: "#94a3b8" },
  { label: "Low", cls: "text-sky-300", color: "#38bdf8" },
  { label: "Medium", cls: "text-amber-300", color: "#fbbf24" },
  { label: "High", cls: "text-rose-400", color: "#fb7185" },
];

const sod = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
function fmtDue(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  const today = sod(new Date());
  const diff = Math.round((+sod(d) - +today) / 86400000);
  const time = d.getHours() === 9 && d.getMinutes() === 0 ? "" : ` ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  const day = diff === 0 ? "Today" : diff === 1 ? "Tomorrow" : diff === -1 ? "Yesterday" : d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  return day + time;
}
const toLocalInput = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

function Ring({ pct }: { pct: number }) {
  const r = 16;
  const c = 2 * Math.PI * r;
  return (
    <svg width="44" height="44" viewBox="0 0 40 40" role="img" aria-label={`${Math.round(pct * 100)}% complete`}>
      <circle cx="20" cy="20" r={r} fill="none" stroke="rgba(255,255,255,.12)" strokeWidth="4" />
      <motion.circle cx="20" cy="20" r={r} fill="none" stroke="var(--oa-accent)" strokeWidth="4" strokeLinecap="round" strokeDasharray={c} animate={{ strokeDashoffset: c * (1 - pct) }} transition={{ type: "spring", stiffness: 80, damping: 18 }} transform="rotate(-90 20 20)" />
      <text x="20" y="24" textAnchor="middle" fontSize="10" fontWeight="600" fill="currentColor">{Math.round(pct * 100)}</text>
    </svg>
  );
}

export default function TasksApp(_: AppProps) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [view, setView] = useState<View>("today");
  const [list, setList] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.get<Task[] | { tasks: Task[] }>("/api/os/tasks");
      setTasks(Array.isArray(r) ? r : r.tasks ?? []);
      setError("");
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useOsEvents(useCallback((ev) => { if (ev.kind === "reminder" && ev.kind_of === "task") void load(); }, [load]));

  const parsed = useMemo(() => (input.trim() ? parseQuickAdd(input) : null), [input]);

  const add = async () => {
    if (!parsed || !parsed.title) return;
    const body = { title: parsed.title, notes: "", done: false, priority: parsed.priority, due_at: parsed.due_at, list: parsed.list || list || "Inbox" };
    setInput("");
    try {
      const t = await api.post<Task>("/api/os/tasks", body);
      setTasks((ts) => [t, ...ts]);
    } catch (e) {
      toast("Could not add task", errMsg(e), "error");
      setInput(input);
    }
  };

  const update = async (id: string, patch: Partial<Task>) => {
    const prev = tasks.find((t) => t.id === id);
    setTasks((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));
    try {
      const saved = await api.put<Task>(`/api/os/tasks/${id}`, patch);
      if (saved && typeof saved === "object" && "id" in saved) setTasks((ts) => ts.map((t) => (t.id === id ? { ...t, ...saved } : t)));
    } catch (e) {
      if (prev) setTasks((ts) => ts.map((t) => (t.id === id ? prev : t)));
      toast("Update failed", errMsg(e), "error");
    }
  };
  const remove = async (t: Task) => {
    setTasks((ts) => ts.filter((x) => x.id !== t.id));
    try {
      await api.del(`/api/os/tasks/${t.id}`);
    } catch (e) {
      setTasks((ts) => [t, ...ts]);
      toast("Delete failed", errMsg(e), "error");
    }
  };

  const now = new Date();
  const todayStart = sod(now);
  const tomorrowStart = new Date(+todayStart + 86400000);
  const inView = (t: Task, v: View) => {
    const due = t.due_at ? new Date(t.due_at) : null;
    switch (v) {
      case "done": return t.done;
      case "all": return !t.done;
      case "overdue": return !t.done && !!due && due < todayStart;
      case "today": return !t.done && !!due && due >= todayStart && due < tomorrowStart;
      case "upcoming": return !t.done && (!due || due >= tomorrowStart);
    }
  };
  const lists = useMemo(() => Array.from(new Set(tasks.map((t) => t.list || "Inbox"))).sort(), [tasks]);
  const scoped = tasks.filter((t) => !list || (t.list || "Inbox") === list);
  const counts = (v: View) => scoped.filter((t) => inView(t, v)).length;
  const shown = scoped
    .filter((t) => inView(t, view))
    .sort((a, b) => (view === "done" ? +new Date(b.completed_at ?? 0) - +new Date(a.completed_at ?? 0) : (a.due_at ? +new Date(a.due_at) : Infinity) - (b.due_at ? +new Date(b.due_at) : Infinity) || b.priority - a.priority));
  const total = scoped.length;
  const doneCount = scoped.filter((t) => t.done).length;

  const views: { id: View; label: string; icon: React.ReactNode }[] = [
    { id: "today", label: "Today", icon: <CalendarDays className="h-3.5 w-3.5" /> },
    { id: "upcoming", label: "Upcoming", icon: <CalIcon className="h-3.5 w-3.5" /> },
    { id: "overdue", label: "Overdue", icon: <AlarmClock className="h-3.5 w-3.5" /> },
    { id: "done", label: "Done", icon: <CheckCircle2 className="h-3.5 w-3.5" /> },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col text-[var(--oa-text-primary)]">
      <div className="flex items-center gap-3 border-b border-[var(--oa-border)] p-3">
        <Ring pct={total ? doneCount / total : 0} />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">{view === "done" ? "Completed" : views.find((v) => v.id === view)?.label}</div>
          <div className="text-xs text-[var(--oa-text-secondary)]">{doneCount} of {total} tasks done{list ? ` in ${list}` : ""}</div>
        </div>
        <select aria-label="List filter" value={list ?? ""} onChange={(e) => setList(e.target.value || null)} className={cx(inputCls, "w-auto max-w-[9rem]")}>
          <option value="">All lists</option>
          {lists.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
      </div>

      <form onSubmit={(e) => { e.preventDefault(); void add(); }} className="border-b border-[var(--oa-border)] p-3">
        <div className="flex gap-2">
          <input ref={inputRef} value={input} onChange={(e) => setInput(e.target.value)} placeholder="Add task…  e.g. call mom tomorrow 5pm !high #family" aria-label="Quick add task" className={inputCls} />
          <button type="submit" disabled={!parsed?.title} className={btnCls.primary} aria-label="Add task"><Plus className="h-4 w-4" /></button>
        </div>
        {parsed && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--oa-text-secondary)]">
            <span className="text-[var(--oa-text-primary)]">{parsed.title}</span>
            {parsed.due_at && <span className="rounded-full bg-white/10 px-2 py-0.5">{fmtDue(parsed.due_at)}</span>}
            {parsed.priority > 0 && <span className={cx("rounded-full bg-white/10 px-2 py-0.5", PRI[parsed.priority].cls)}>{PRI[parsed.priority].label}</span>}
            {parsed.list && <span className="rounded-full bg-white/10 px-2 py-0.5">#{parsed.list}</span>}
          </div>
        )}
      </form>

      <div className="flex gap-1 overflow-x-auto border-b border-[var(--oa-border)] px-2 py-1.5" role="tablist" aria-label="Task views">
        {views.map((v) => (
          <button key={v.id} role="tab" aria-selected={view === v.id} type="button" onClick={() => setView(v.id)}
            className={cx("flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition", view === v.id ? "bg-[var(--oa-accent)] text-white" : "text-[var(--oa-text-secondary)] hover:bg-white/10")}>
            {v.icon}{v.label}
            <span className={cx("rounded-full px-1.5 text-[10px]", v.id === "overdue" && counts("overdue") > 0 ? "bg-rose-500 text-white" : "bg-black/25")}>{counts(v.id)}</span>
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {loading ? (
          <div className="flex justify-center p-8"><Spinner /></div>
        ) : error ? (
          <ErrorBox error={error} onRetry={() => void load()} />
        ) : shown.length === 0 ? (
          <Empty icon={<ListTodo className="h-9 w-9" />} title={view === "today" ? "Nothing due today" : view === "overdue" ? "You're all caught up" : view === "done" ? "No completed tasks yet" : "No upcoming tasks"} hint="Type above to add a task. Natural phrases like “tomorrow 5pm” work." />
        ) : (
          <ul>
            <AnimatePresence initial={false}>
              {shown.map((t) => {
                const overdue = !t.done && t.due_at && new Date(t.due_at) < now;
                const open = expanded === t.id;
                return (
                  <motion.li layout key={t.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: 24 }} transition={{ duration: 0.18 }} className="mb-1 rounded-xl border border-transparent px-2 py-1.5 hover:border-[var(--oa-border)] hover:bg-white/5">
                    <div className="flex items-start gap-2.5">
                      <button type="button" role="checkbox" aria-checked={t.done} aria-label={`Mark ${t.title} ${t.done ? "not done" : "done"}`}
                        onClick={() => void update(t.id, { done: !t.done, completed_at: !t.done ? new Date().toISOString() : null })}
                        className="mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border-2 transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]"
                        style={{ borderColor: t.done ? "var(--oa-accent)" : PRI[t.priority].color, background: t.done ? "var(--oa-accent)" : "transparent" }}>
                        <AnimatePresence>{t.done && <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} exit={{ scale: 0 }}><Check className="h-3 w-3 text-white" strokeWidth={3} /></motion.span>}</AnimatePresence>
                      </button>
                      <div className="min-w-0 flex-1">
                        {editing === t.id ? (
                          <input autoFocus defaultValue={t.title} aria-label="Edit title" className={inputCls}
                            onBlur={(e) => { const v = e.target.value.trim(); setEditing(null); if (v && v !== t.title) void update(t.id, { title: v }); }}
                            onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setEditing(null); }} />
                        ) : (
                          <button type="button" onDoubleClick={() => setEditing(t.id)} onClick={() => setExpanded(open ? null : t.id)} title="Double-click to edit"
                            className={cx("block w-full truncate text-left text-sm transition", t.done && "text-[var(--oa-text-secondary)] line-through")}>{t.title}</button>
                        )}
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-[var(--oa-text-secondary)]">
                          {t.due_at && <span className={cx("inline-flex items-center gap-1", overdue && "font-medium text-rose-400")}><CalendarDays className="h-3 w-3" />{fmtDue(t.due_at)}</span>}
                          {t.priority > 0 && <span className={cx("inline-flex items-center gap-0.5", PRI[t.priority].cls)}><Flag className="h-3 w-3" />{PRI[t.priority].label}</span>}
                          <span>{t.list || "Inbox"}</span>
                        </div>
                      </div>
                      <button type="button" aria-label="Details" aria-expanded={open} onClick={() => setExpanded(open ? null : t.id)} className={btnCls.icon}><ChevronDown className={cx("h-4 w-4 transition", open && "rotate-180")} /></button>
                      <button type="button" aria-label={`Delete ${t.title}`} onClick={() => void remove(t)} className={cx(btnCls.icon, "hover:!text-rose-300")}><Trash2 className="h-3.5 w-3.5" /></button>
                    </div>
                    {open && (
                      <div className="mt-2 grid grid-cols-1 gap-2 pl-7 sm:grid-cols-2">
                        <label className="text-[11px] text-[var(--oa-text-secondary)]">Due
                          <input type="datetime-local" defaultValue={toLocalInput(t.due_at)} className={inputCls}
                            onBlur={(e) => { const v = e.target.value ? new Date(e.target.value).toISOString() : null; if (v !== t.due_at) void update(t.id, { due_at: v }); }} />
                        </label>
                        <label className="text-[11px] text-[var(--oa-text-secondary)]">Priority
                          <select value={t.priority} onChange={(e) => void update(t.id, { priority: Number(e.target.value) })} className={inputCls}>
                            {PRI.map((p, i) => <option key={p.label} value={i}>{p.label}</option>)}
                          </select>
                        </label>
                        <label className="text-[11px] text-[var(--oa-text-secondary)]">List
                          <input defaultValue={t.list || "Inbox"} className={inputCls} onBlur={(e) => { const v = e.target.value.trim() || "Inbox"; if (v !== t.list) void update(t.id, { list: v }); }} />
                        </label>
                        <label className="text-[11px] text-[var(--oa-text-secondary)] sm:col-span-2">Notes
                          <textarea defaultValue={t.notes} rows={2} className={inputCls} onBlur={(e) => { if (e.target.value !== t.notes) void update(t.id, { notes: e.target.value }); }} />
                        </label>
                      </div>
                    )}
                  </motion.li>
                );
              })}
            </AnimatePresence>
          </ul>
        )}
      </div>
    </div>
  );
}

"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Bell, CalendarDays, ChevronLeft, ChevronRight, MapPin, Plus, Repeat, Trash2 } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { toast } from "@/os/toast";
import { useOsEvents } from "@/os/events";
import { btnCls, cx, Empty, ErrorBox, errMsg, inputCls, Modal, Segmented, Spinner } from "../_ui";
import { addDays, addMonths, CalEvent, expand, fmtTime, Occ, sameDay, sod, startOfWeek, toDateInput, toInput } from "./dates";

type View = "month" | "week" | "day" | "agenda";
const COLORS = ["#6366f1", "#38bdf8", "#34d399", "#fbbf24", "#fb923c", "#f43f5e", "#a78bfa", "#94a3b8"];
const HOUR_H = 48;
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

interface Draft { id?: string; title: string; description: string; start: Date; end: Date; all_day: boolean; color: string; location: string; remind: string; recurrence: string }
const blank = (start: Date, end: Date, all = false): Draft => ({ title: "", description: "", start, end, all_day: all, color: COLORS[0], location: "", remind: "10", recurrence: "" });

export default function CalendarApp(_: AppProps) {
  const [view, setView] = useState<View>("month");
  const [cursor, setCursor] = useState(() => sod(new Date()));
  const [events, setEvents] = useState<CalEvent[]>([]);
  const [recurring, setRecurring] = useState<CalEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [now, setNow] = useState(new Date());
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(t); }, []);

  const range = useMemo(() => {
    if (view === "month") { const f = startOfWeek(new Date(cursor.getFullYear(), cursor.getMonth(), 1)); return { from: f, to: addDays(f, 42) }; }
    if (view === "week") { const f = startOfWeek(cursor); return { from: f, to: addDays(f, 7) }; }
    if (view === "day") return { from: sod(cursor), to: addDays(sod(cursor), 1) };
    return { from: sod(cursor), to: addDays(sod(cursor), 60) };
  }, [view, cursor]);

  const load = useCallback(async () => {
    try {
      const q = `?start=${encodeURIComponent(range.from.toISOString())}&end=${encodeURIComponent(range.to.toISOString())}`;
      const unwrap = (r: CalEvent[] | { events: CalEvent[] }) => (Array.isArray(r) ? r : r.events ?? []);
      const r = unwrap(await api.get(`/api/os/calendar/events${q}`));
      setEvents(r);
      setError("");
      // recurring base events may start before the range; fetch them separately (best effort)
      try { setRecurring(unwrap(await api.get("/api/os/calendar/events")).filter((e) => e.recurrence)); } catch { /* ignore */ }
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, [range]);
  useEffect(() => { void load(); }, [load]);
  useOsEvents(useCallback((ev) => {
    if (ev.kind === "reminder" && ev.kind_of === "event") { toast(`Reminder: ${String(ev.title ?? "event")}`, undefined, "info"); void load(); }
  }, [load]));

  const occs = useMemo(() => {
    const byId = new Map<string, CalEvent>();
    [...events, ...recurring].forEach((e) => byId.set(e.id, e));
    return expand(Array.from(byId.values()), range.from, range.to);
  }, [events, recurring, range]);
  const occsOn = (d: Date) => occs.filter((o) => +o.start < +addDays(d, 1) && +o.end >= +d && !(o.end.getTime() === d.getTime() && o.start < o.end));

  const nav = (dir: number) => {
    if (view === "month") setCursor(addMonths(cursor, dir));
    else if (view === "week") setCursor(addDays(cursor, 7 * dir));
    else if (view === "day") setCursor(addDays(cursor, dir));
    else setCursor(addDays(cursor, 30 * dir));
  };
  const title = view === "month" ? cursor.toLocaleDateString([], { month: "long", year: "numeric" })
    : view === "week" ? `${startOfWeek(cursor).toLocaleDateString([], { month: "short", day: "numeric" })} – ${addDays(startOfWeek(cursor), 6).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}`
    : view === "day" ? cursor.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: "numeric" })
    : "Upcoming";

  useEffect(() => {
    if ((view === "week" || view === "day") && scroller.current) scroller.current.scrollTop = Math.max(0, (new Date().getHours() - 2) * HOUR_H);
  }, [view]);

  const openEvent = (o: Occ) => setDraft({ id: o.ev.id, title: o.ev.title, description: o.ev.description ?? "", start: new Date(o.ev.start), end: new Date(o.ev.end || o.ev.start), all_day: !!o.ev.all_day, color: o.ev.color || COLORS[0], location: o.ev.location ?? "", remind: o.ev.remind_minutes == null ? "" : String(o.ev.remind_minutes), recurrence: o.ev.recurrence ?? "" });

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    let { start, end } = draft;
    if (draft.all_day) { start = sod(start); end = sod(end); }
    if (end < start) end = new Date(+start + 3600000);
    const body = { title: draft.title.trim() || "Untitled event", description: draft.description, start: start.toISOString(), end: end.toISOString(), all_day: draft.all_day, color: draft.color, location: draft.location, remind_minutes: draft.remind === "" ? null : Number(draft.remind), recurrence: draft.recurrence || null };
    try {
      if (draft.id) await api.put(`/api/os/calendar/events/${draft.id}`, body);
      else await api.post("/api/os/calendar/events", body);
      setDraft(null);
      await load();
    } catch (e) { toast("Could not save event", errMsg(e), "error"); }
    finally { setSaving(false); }
  };
  const del = async () => {
    if (!draft?.id) return;
    try { await api.del(`/api/os/calendar/events/${draft.id}`); setDraft(null); await load(); toast("Event deleted"); }
    catch (e) { toast("Delete failed", errMsg(e), "error"); }
  };

  /* ---------- drag to create ---------- */
  const [dragSel, setDragSel] = useState<{ day: Date; a: number; b: number } | null>(null);
  const [monthSel, setMonthSel] = useState<{ a: Date; b: Date } | null>(null);
  useEffect(() => {
    const up = () => {
      if (dragSel) {
        const lo = Math.min(dragSel.a, dragSel.b), hi = Math.max(dragSel.a, dragSel.b) + 15;
        const s = new Date(+dragSel.day + lo * 60000), e = new Date(+dragSel.day + (hi - lo < 30 ? lo + 60 : hi) * 60000);
        setDragSel(null);
        setDraft(blank(s, e));
      }
      if (monthSel) {
        const [lo, hi] = +monthSel.a <= +monthSel.b ? [monthSel.a, monthSel.b] : [monthSel.b, monthSel.a];
        setMonthSel(null);
        setDraft(blank(lo, hi, true));
      }
    };
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, [dragSel, monthSel]);

  const minuteAt = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1425, Math.floor(((e.clientY - r.top) / HOUR_H) * 4) * 15));
  };

  /* ---------- views ---------- */
  const chip = (o: Occ, compact = false) => (
    <button key={o.key} type="button" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); openEvent(o); }}
      className="block w-full truncate rounded px-1.5 py-[1px] text-left text-[11px] font-medium text-white hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
      style={{ background: o.ev.color || COLORS[0] }} title={o.ev.title}>
      {!compact && !o.ev.all_day && <span className="opacity-80">{fmtTime(o.start)} </span>}{o.ev.title}
    </button>
  );

  const MonthView = () => {
    const first = range.from;
    const days = Array.from({ length: 42 }, (_, i) => addDays(first, i));
    return (
      <div className="flex min-h-0 flex-1 flex-col select-none">
        <div className="grid grid-cols-7 border-b border-[var(--oa-border)] text-center text-[11px] text-[var(--oa-text-secondary)]">{WD.map((d) => <div key={d} className="py-1">{d}</div>)}</div>
        <div className="grid min-h-0 flex-1 grid-cols-7 grid-rows-6">
          {days.map((d) => {
            const inMonth = d.getMonth() === cursor.getMonth();
            const list = occsOn(d);
            const selected = monthSel && +d >= Math.min(+monthSel.a, +monthSel.b) && +d <= Math.max(+monthSel.a, +monthSel.b);
            return (
              <div key={+d} onMouseDown={() => setMonthSel({ a: d, b: d })} onMouseEnter={() => monthSel && setMonthSel({ ...monthSel, b: d })} onDoubleClick={() => { setCursor(d); setView("day"); }}
                className={cx("min-h-0 overflow-hidden border-b border-r border-[var(--oa-border)] p-1 transition-colors", !inMonth && "opacity-45", selected && "bg-[var(--oa-accent)]/25")}>
                <div className="mb-0.5 flex justify-end"><span className={cx("flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px]", sameDay(d, now) && "bg-[var(--oa-accent)] font-bold text-white")}>{d.getDate()}</span></div>
                <div className="space-y-px">
                  {list.slice(0, 3).map((o) => chip(o))}
                  {list.length > 3 && <div className="px-1 text-[10px] text-[var(--oa-text-secondary)]">+{list.length - 3} more</div>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const TimeGrid = ({ days }: { days: Date[] }) => (
    <div className="flex min-h-0 flex-1 flex-col select-none">
      <div className="flex border-b border-[var(--oa-border)] pl-12 pr-[7px]">
        {days.map((d) => (
          <div key={+d} className="flex-1 py-1.5 text-center">
            <div className="text-[10px] uppercase text-[var(--oa-text-secondary)]">{WD[d.getDay()]}</div>
            <div className={cx("mx-auto flex h-6 w-6 items-center justify-center rounded-full text-sm", sameDay(d, now) && "bg-[var(--oa-accent)] font-bold text-white")}>{d.getDate()}</div>
            <div className="mt-0.5 space-y-px px-0.5">{occsOn(d).filter((o) => o.ev.all_day).map((o) => chip(o, true))}</div>
          </div>
        ))}
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        <div className="relative flex" style={{ height: HOUR_H * 24 }}>
          <div className="w-12 shrink-0">{Array.from({ length: 24 }, (_, h) => <div key={h} style={{ height: HOUR_H }} className="pr-1.5 text-right text-[10px] text-[var(--oa-text-secondary)]"><span className="relative -top-1.5">{h === 0 ? "" : new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: "numeric" })}</span></div>)}</div>
          {days.map((d) => {
            const list = occsOn(d).filter((o) => !o.ev.all_day);
            // simple column packing
            const cols: Occ[][] = [];
            const placed = list.map((o) => { let c = cols.findIndex((col) => +col[col.length - 1].end <= +o.start); if (c < 0) { cols.push([]); c = cols.length - 1; } cols[c].push(o); return { o, c }; });
            return (
              <div key={+d} className="relative flex-1 border-l border-[var(--oa-border)]" style={{ backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${HOUR_H - 1}px, var(--oa-border) ${HOUR_H - 1}px, var(--oa-border) ${HOUR_H}px)` }}
                onMouseDown={(e) => { const m = minuteAt(e); setDragSel({ day: d, a: m, b: m }); }}
                onMouseMove={(e) => dragSel && +dragSel.day === +d && setDragSel({ ...dragSel, b: minuteAt(e) })}>
                {dragSel && +dragSel.day === +d && <div className="pointer-events-none absolute inset-x-0.5 rounded bg-[var(--oa-accent)]/40 ring-1 ring-[var(--oa-accent)]" style={{ top: (Math.min(dragSel.a, dragSel.b) / 60) * HOUR_H, height: ((Math.abs(dragSel.b - dragSel.a) + 15) / 60) * HOUR_H }} />}
                {placed.map(({ o, c }) => {
                  const top = ((Math.max(+o.start, +d) - +d) / 3600000) * HOUR_H;
                  const h = Math.max(18, ((Math.min(+o.end, +addDays(d, 1)) - Math.max(+o.start, +d)) / 3600000) * HOUR_H - 1);
                  return (
                    <button key={o.key} type="button" onMouseDown={(e) => e.stopPropagation()} onClick={() => openEvent(o)} className="absolute overflow-hidden rounded-md px-1.5 py-0.5 text-left text-[11px] text-white shadow hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
                      style={{ top, height: h, left: `${(c / cols.length) * 100}%`, width: `${100 / cols.length - 1}%`, background: o.ev.color || COLORS[0] }}>
                      <div className="truncate font-semibold">{o.ev.title}</div>{h > 30 && <div className="truncate opacity-80">{fmtTime(o.start)}</div>}
                    </button>
                  );
                })}
                {sameDay(d, now) && <div className="pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-rose-500" style={{ top: ((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR_H }}><span className="absolute -left-1 -top-[3px] h-2 w-2 rounded-full bg-rose-500" /></div>}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );

  const Agenda = () => {
    const groups: [string, Occ[]][] = [];
    occs.filter((o) => +o.end >= +sod(now) || sameDay(o.start, now)).forEach((o) => {
      const k = o.start.toDateString();
      const g = groups.find((x) => x[0] === k);
      if (g) g[1].push(o); else groups.push([k, [o]]);
    });
    if (!groups.length) return <Empty icon={<CalendarDays className="h-9 w-9" />} title="Nothing scheduled" hint="Drag on the month or week view, or press New event." />;
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {groups.map(([k, list]) => (
          <div key={k} className="mb-4">
            <div className={cx("mb-1 text-xs font-semibold uppercase tracking-wide", sameDay(new Date(k), now) ? "text-[var(--oa-accent)]" : "text-[var(--oa-text-secondary)]")}>{sameDay(new Date(k), now) ? "Today · " : ""}{new Date(k).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</div>
            {list.map((o) => (
              <button key={o.key} type="button" onClick={() => openEvent(o)} className="mb-1 flex w-full items-center gap-3 rounded-xl border border-[var(--oa-border)] bg-white/5 px-3 py-2 text-left transition hover:bg-white/10">
                <span className="h-8 w-1 shrink-0 rounded-full" style={{ background: o.ev.color }} />
                <span className="w-24 shrink-0 text-xs text-[var(--oa-text-secondary)]">{o.ev.all_day ? "All day" : `${fmtTime(o.start)} – ${fmtTime(o.end)}`}</span>
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{o.ev.title}</span>{o.ev.location && <span className="flex items-center gap-1 truncate text-[11px] text-[var(--oa-text-secondary)]"><MapPin className="h-3 w-3" />{o.ev.location}</span>}</span>
                {o.ev.recurrence && <Repeat className="h-3.5 w-3.5 text-[var(--oa-text-secondary)]" />}
              </button>
            ))}
          </div>
        ))}
      </div>
    );
  };

  /* mini month */
  const Mini = () => {
    const m = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const days = Array.from({ length: 42 }, (_, i) => addDays(startOfWeek(m), i));
    return (
      <div className="p-3">
        <div className="mb-1 flex items-center justify-between text-xs font-semibold">
          {m.toLocaleDateString([], { month: "short", year: "numeric" })}
          <span><button type="button" aria-label="Previous month" className={btnCls.icon} onClick={() => setCursor(addMonths(cursor, -1))}><ChevronLeft className="h-3.5 w-3.5" /></button><button type="button" aria-label="Next month" className={btnCls.icon} onClick={() => setCursor(addMonths(cursor, 1))}><ChevronRight className="h-3.5 w-3.5" /></button></span>
        </div>
        <div className="grid grid-cols-7 gap-y-0.5 text-center text-[10px]">
          {WD.map((d) => <div key={d} className="text-[var(--oa-text-secondary)]">{d[0]}</div>)}
          {days.map((d) => (
            <button key={+d} type="button" onClick={() => { setCursor(d); if (view === "month") setView("day"); }} className={cx("mx-auto flex h-6 w-6 items-center justify-center rounded-full transition hover:bg-white/10", d.getMonth() !== m.getMonth() && "opacity-40", sameDay(d, cursor) && "ring-1 ring-[var(--oa-accent)]", sameDay(d, now) && "bg-[var(--oa-accent)] font-bold text-white hover:bg-[var(--oa-accent)]")}>{d.getDate()}</button>
          ))}
        </div>
      </div>
    );
  };

  const upcoming = occs.filter((o) => +o.end >= +now).slice(0, 4);

  return (
    <div className="relative flex h-full min-h-0 text-[var(--oa-text-primary)]">
      <aside className="hidden w-52 shrink-0 flex-col border-r border-[var(--oa-border)] md:flex">
        <div className="p-3 pb-0"><button type="button" onClick={() => { const s = new Date(now); s.setMinutes(0, 0, 0); s.setHours(s.getHours() + 1); setDraft(blank(s, new Date(+s + 3600000))); }} className={cx(btnCls.primary, "w-full")}><Plus className="h-4 w-4" />New event</button></div>
        <Mini />
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--oa-text-secondary)]">Next up</div>
          {upcoming.length === 0 ? <div className="text-xs text-[var(--oa-text-secondary)]">Nothing soon.</div> : upcoming.map((o) => (
            <button key={o.key} type="button" onClick={() => openEvent(o)} className="mb-1 flex w-full items-start gap-2 rounded-lg p-1.5 text-left hover:bg-white/10"><span className="mt-1 h-2 w-2 shrink-0 rounded-full" style={{ background: o.ev.color }} /><span className="min-w-0"><span className="block truncate text-xs font-medium">{o.ev.title}</span><span className="text-[10px] text-[var(--oa-text-secondary)]">{o.start.toLocaleDateString([], { month: "short", day: "numeric" })} {o.ev.all_day ? "" : fmtTime(o.start)}</span></span></button>
          ))}
        </div>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--oa-border)] p-2">
          <button type="button" className={btnCls.ghost} onClick={() => setCursor(sod(new Date()))}>Today</button>
          <button type="button" aria-label="Previous" className={btnCls.icon} onClick={() => nav(-1)}><ChevronLeft className="h-4 w-4" /></button>
          <button type="button" aria-label="Next" className={btnCls.icon} onClick={() => nav(1)}><ChevronRight className="h-4 w-4" /></button>
          <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h1>
          {loading && <Spinner />}
          <button type="button" className={cx(btnCls.primary, "md:hidden")} aria-label="New event" onClick={() => { const s = new Date(now); s.setMinutes(0, 0, 0); s.setHours(s.getHours() + 1); setDraft(blank(s, new Date(+s + 3600000))); }}><Plus className="h-4 w-4" /></button>
          <Segmented<View> label="Calendar view" value={view} onChange={setView} options={[{ id: "month", label: "Month" }, { id: "week", label: "Week" }, { id: "day", label: "Day" }, { id: "agenda", label: "Agenda" }]} />
        </div>
        {error && <ErrorBox error={error} onRetry={() => void load()} />}
        <AnimatePresence mode="wait">
          <motion.div key={view} className="flex min-h-0 flex-1 flex-col" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }}>
            {view === "month" && MonthView()}
            {view === "week" && TimeGrid({ days: Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(cursor), i)) })}
            {view === "day" && TimeGrid({ days: [sod(cursor)] })}
            {view === "agenda" && Agenda()}
          </motion.div>
        </AnimatePresence>
      </section>

      <Modal open={!!draft} onClose={() => setDraft(null)} title={draft?.id ? "Edit event" : "New event"} width="max-w-md">
        {draft && (
          <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="space-y-2.5">
            <input autoFocus value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="Event title" aria-label="Title" className={cx(inputCls, "text-base font-medium")} />
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={draft.all_day} onChange={(e) => setDraft({ ...draft, all_day: e.target.checked })} className="accent-[var(--oa-accent)]" />All day</label>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-[var(--oa-text-secondary)]">Starts
                <input type={draft.all_day ? "date" : "datetime-local"} required value={draft.all_day ? toDateInput(draft.start) : toInput(draft.start)} onChange={(e) => e.target.value && setDraft({ ...draft, start: new Date(draft.all_day ? `${e.target.value}T00:00` : e.target.value) })} className={inputCls} /></label>
              <label className="text-[11px] text-[var(--oa-text-secondary)]">Ends
                <input type={draft.all_day ? "date" : "datetime-local"} required value={draft.all_day ? toDateInput(draft.end) : toInput(draft.end)} onChange={(e) => e.target.value && setDraft({ ...draft, end: new Date(draft.all_day ? `${e.target.value}T00:00` : e.target.value) })} className={inputCls} /></label>
            </div>
            <div className="flex items-center gap-1.5" role="radiogroup" aria-label="Color">{COLORS.map((c) => <button key={c} type="button" role="radio" aria-checked={draft.color === c} aria-label={c} onClick={() => setDraft({ ...draft, color: c })} className={cx("h-5 w-5 rounded-full transition hover:scale-110", draft.color === c && "ring-2 ring-white ring-offset-1 ring-offset-black/50")} style={{ background: c }} />)}</div>
            <div className="relative"><MapPin className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-[var(--oa-text-secondary)]" /><input value={draft.location} onChange={(e) => setDraft({ ...draft, location: e.target.value })} placeholder="Location" aria-label="Location" className={cx(inputCls, "pl-7")} /></div>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-[var(--oa-text-secondary)]"><span className="flex items-center gap-1"><Bell className="h-3 w-3" />Reminder</span>
                <select value={draft.remind} onChange={(e) => setDraft({ ...draft, remind: e.target.value })} className={inputCls}><option value="">None</option>{[0, 5, 10, 15, 30, 60, 1440].map((m) => <option key={m} value={m}>{m === 0 ? "At time of event" : m === 1440 ? "1 day before" : m >= 60 ? `${m / 60} hour before` : `${m} min before`}</option>)}</select></label>
              <label className="text-[11px] text-[var(--oa-text-secondary)]"><span className="flex items-center gap-1"><Repeat className="h-3 w-3" />Repeat</span>
                <select value={draft.recurrence} onChange={(e) => setDraft({ ...draft, recurrence: e.target.value })} className={inputCls}><option value="">Never</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>
            </div>
            <textarea value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} rows={2} placeholder="Notes" aria-label="Description" className={inputCls} />
            <div className="flex items-center justify-between pt-1">
              {draft.id ? <button type="button" onClick={() => void del()} className={btnCls.danger}><Trash2 className="h-3.5 w-3.5" />Delete</button> : <span />}
              <div className="flex gap-2"><button type="button" className={btnCls.ghost} onClick={() => setDraft(null)}>Cancel</button><button type="submit" disabled={saving} className={btnCls.primary}>{saving ? "Saving…" : "Save"}</button></div>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}

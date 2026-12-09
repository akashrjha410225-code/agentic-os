"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlarmClock, Bell, Flag, Globe2, Pause, Play, Plus, RotateCcw, Timer, Trash2, Hourglass } from "lucide-react";
import type { AppProps } from "@/os/types";
import { notify, toast } from "@/os/toast";
import { btnCls, cx, Empty, inputCls, Segmented, Switch, useLocalState, pad } from "../_ui";

type Tab = "world" | "stopwatch" | "timer" | "alarms";

/* ---------- audio ---------- */
let actx: AudioContext | null = null;
function beep(times = 3) {
  try {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    actx = actx ?? new AC();
    for (let i = 0; i < times; i++) {
      const o = actx.createOscillator();
      const g = actx.createGain();
      o.type = "sine";
      o.frequency.value = 880;
      o.connect(g);
      g.connect(actx.destination);
      const t = actx.currentTime + i * 0.45;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.35, t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      o.start(t);
      o.stop(t + 0.4);
    }
  } catch { /* audio unavailable */ }
}

const ZONES = (() => {
  try {
    const f = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
    if (f) return f("timeZone");
  } catch { /* ignore */ }
  return ["UTC", "America/New_York", "America/Los_Angeles", "Europe/London", "Europe/Paris", "Asia/Kolkata", "Asia/Tokyo", "Australia/Sydney"];
})();
const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

function useNow(ms = 1000) {
  const [n, setN] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setN(new Date()), ms); return () => clearInterval(t); }, [ms]);
  return n;
}

function Analog({ date, tz, size = 64 }: { date: Date; tz: string; size?: number }) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "numeric", second: "numeric", hour12: false }).formatToParts(date);
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0) % 24;
  const h = g("hour"), m = g("minute"), s = g("second");
  const hand = (deg: number, len: number, w: number, c: string) => <line x1="50" y1="50" x2={50 + len * Math.sin((deg * Math.PI) / 180)} y2={50 - len * Math.cos((deg * Math.PI) / 180)} stroke={c} strokeWidth={w} strokeLinecap="round" />;
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden>
      <circle cx="50" cy="50" r="47" fill="rgba(0,0,0,.25)" stroke="var(--oa-border)" strokeWidth="2" />
      {Array.from({ length: 12 }, (_, i) => <line key={i} x1="50" y1="6" x2="50" y2={i % 3 === 0 ? 14 : 10} stroke="var(--oa-text-secondary)" strokeWidth={i % 3 === 0 ? 2.5 : 1.2} transform={`rotate(${i * 30} 50 50)`} />)}
      {hand(((h % 12) + m / 60) * 30, 24, 3.5, "currentColor")}
      {hand((m + s / 60) * 6, 34, 2.5, "currentColor")}
      {hand(s * 6, 38, 1.2, "var(--oa-accent)")}
      <circle cx="50" cy="50" r="3" fill="var(--oa-accent)" />
    </svg>
  );
}

/* ---------- World ---------- */
function World() {
  const now = useNow();
  const [zones, setZones] = useLocalState<string[]>("agenticos_clock_zones", [LOCAL_TZ, "UTC", "America/New_York", "Europe/London", "Asia/Tokyo"]);
  const [pick, setPick] = useState("");
  const [filter, setFilter] = useState("");
  const list = zones.filter((z, i) => zones.indexOf(z) === i);
  const offset = (tz: string) => {
    const f = (z: string) => new Date(now.toLocaleString("en-US", { timeZone: z })).getTime();
    const d = Math.round((f(tz) - f(LOCAL_TZ)) / 3600000 * 2) / 2;
    return d === 0 ? "Same time" : `${Math.abs(d)}h ${d > 0 ? "ahead" : "behind"}`;
  };
  const opts = ZONES.filter((z) => !list.includes(z) && z.toLowerCase().includes(filter.toLowerCase())).slice(0, 80);
  return (
    <div className="space-y-3 p-3">
      <div className="flex gap-2">
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search timezone (e.g. Tokyo)" aria-label="Filter timezones" className={inputCls} />
        <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Timezone" className={cx(inputCls, "max-w-[45%]")}>
          <option value="">Select…</option>{opts.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
        </select>
        <button type="button" disabled={!pick} className={btnCls.primary} onClick={() => { setZones([...list, pick]); setPick(""); setFilter(""); }} aria-label="Add clock"><Plus className="h-4 w-4" /></button>
      </div>
      {list.length === 0 && <Empty icon={<Globe2 className="h-8 w-8" />} title="No clocks" hint="Add a timezone above." />}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {list.map((z) => {
          const city = z.split("/").pop()!.replace(/_/g, " ");
          const day = new Intl.DateTimeFormat([], { timeZone: z, weekday: "short", month: "short", day: "numeric" }).format(now);
          return (
            <div key={z} className="oa-glass-subtle group flex items-center gap-3 p-3">
              <Analog date={now} tz={z} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{city}{z === LOCAL_TZ && <span className="ml-1.5 rounded bg-[var(--oa-accent)]/30 px-1 text-[10px]">Local</span>}</div>
                <div className="font-mono text-xl tabular-nums">{new Intl.DateTimeFormat([], { timeZone: z, hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(now)}</div>
                <div className="text-[11px] text-[var(--oa-text-secondary)]">{day} · {offset(z)}</div>
              </div>
              <button type="button" aria-label={`Remove ${city}`} onClick={() => setZones(list.filter((x) => x !== z))} className={cx(btnCls.icon, "opacity-0 focus:opacity-100 group-hover:opacity-100")}><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ---------- Stopwatch ---------- */
const fmtMs = (ms: number) => { const t = Math.floor(ms / 10); return `${pad(Math.floor(t / 6000))}:${pad(Math.floor(t / 100) % 60)}.${pad(t % 100)}`; };
function Stopwatch() {
  const [running, setRunning] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [laps, setLaps] = useState<number[]>([]);
  const base = useRef(0);
  useEffect(() => {
    if (!running) return;
    const start = performance.now() - base.current;
    let raf = 0;
    const tick = () => { base.current = performance.now() - start; setElapsed(base.current); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [running]);
  const reset = () => { setRunning(false); base.current = 0; setElapsed(0); setLaps([]); };
  const lap = () => setLaps((l) => [elapsed, ...l]);
  const splits = laps.map((t, i) => t - (laps[i + 1] ?? 0));
  const best = Math.min(...splits), worst = Math.max(...splits);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if ((e.target as HTMLElement).tagName === "INPUT" || (e.target as HTMLElement).tagName === "SELECT") return; if (e.code === "Space") { e.preventDefault(); setRunning((r) => !r); } };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
  return (
    <div className="flex h-full min-h-0 flex-col items-center p-4">
      <div className="font-mono text-5xl font-light tabular-nums sm:text-6xl" role="timer" aria-live="off">{fmtMs(elapsed)}</div>
      <div className="mt-4 flex gap-2">
        <button type="button" onClick={() => setRunning(!running)} className={btnCls.primary}>{running ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}{running ? "Pause" : elapsed ? "Resume" : "Start"}</button>
        <button type="button" disabled={!running} onClick={lap} className={btnCls.ghost}><Flag className="h-4 w-4" />Lap</button>
        <button type="button" disabled={!elapsed} onClick={reset} className={btnCls.ghost}><RotateCcw className="h-4 w-4" />Reset</button>
      </div>
      <div className="mt-1 text-[11px] text-[var(--oa-text-secondary)]">Press Space to start/pause</div>
      <ul className="mt-4 min-h-0 w-full max-w-sm flex-1 overflow-y-auto">
        {laps.map((t, i) => (
          <li key={laps.length - i} className={cx("flex justify-between border-b border-[var(--oa-border)] px-2 py-1.5 font-mono text-sm tabular-nums", laps.length > 2 && splits[i] === best && "text-emerald-400", laps.length > 2 && splits[i] === worst && "text-rose-400")}>
            <span className="text-[var(--oa-text-secondary)]">Lap {laps.length - i}</span><span>{fmtMs(splits[i])}</span><span className="text-[var(--oa-text-secondary)]">{fmtMs(t)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------- Timer ---------- */
const PRESETS = [{ l: "1 min", s: 60 }, { l: "5 min", s: 300 }, { l: "10 min", s: 600 }, { l: "Focus 25", s: 1500, k: "focus" }, { l: "Short break 5", s: 300, k: "break" }, { l: "Long break 15", s: 900, k: "break" }];
function TimerTab() {
  const [dur, setDur] = useState(300);
  const [endAt, setEndAt] = useState<number | null>(null);
  const [left, setLeft] = useState(300 * 1000);
  const [label, setLabel] = useState("Timer");
  const [poms, setPoms] = useState(0);
  const [custom, setCustom] = useState({ h: 0, m: 5, s: 0 });
  const leftRef = useRef(left);
  leftRef.current = left;
  useEffect(() => {
    if (endAt === null) return;
    const t = setInterval(() => {
      const l = endAt - Date.now();
      if (l <= 0) {
        clearInterval(t);
        setEndAt(null);
        setLeft(0);
        beep(4);
        void notify(`${label} finished`, "Time is up.", "success", "clock");
        if (label.startsWith("Focus")) setPoms((p) => p + 1);
      } else setLeft(l);
    }, 100);
    return () => clearInterval(t);
  }, [endAt, label]);
  const set = (s: number, l = "Timer") => { setEndAt(null); setDur(s); setLeft(s * 1000); setLabel(l); };
  const start = () => { try { void actx?.resume(); } catch { /* */ } setEndAt(Date.now() + (left > 0 ? left : dur * 1000)); if (left <= 0) setLeft(dur * 1000); };
  const pause = () => { if (endAt) setLeft(Math.max(0, endAt - Date.now())); setEndAt(null); };
  const secs = Math.ceil(left / 1000);
  const R = 70, C = 2 * Math.PI * R;
  const frac = dur ? Math.max(0, Math.min(1, left / (dur * 1000))) : 0;
  return (
    <div className="flex flex-col items-center gap-3 p-4">
      <div className="relative" style={{ width: 180, height: 180 }}>
        <svg width="180" height="180" viewBox="0 0 180 180" aria-hidden>
          <circle cx="90" cy="90" r={R} fill="none" stroke="rgba(255,255,255,.1)" strokeWidth="8" />
          <circle cx="90" cy="90" r={R} fill="none" stroke="var(--oa-accent)" strokeWidth="8" strokeLinecap="round" strokeDasharray={C} strokeDashoffset={C * (1 - frac)} transform="rotate(-90 90 90)" style={{ transition: "stroke-dashoffset .12s linear" }} />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center" role="timer">
          <div className="font-mono text-3xl tabular-nums">{secs >= 3600 ? `${pad(Math.floor(secs / 3600))}:` : ""}{pad(Math.floor(secs / 60) % 60)}:{pad(secs % 60)}</div>
          <div className="text-[11px] text-[var(--oa-text-secondary)]">{label}</div>
        </div>
      </div>
      <div className="flex gap-2">
        {endAt ? <button type="button" onClick={pause} className={btnCls.primary}><Pause className="h-4 w-4" />Pause</button> : <button type="button" onClick={start} disabled={dur === 0} className={btnCls.primary}><Play className="h-4 w-4" />{left > 0 && left < dur * 1000 ? "Resume" : "Start"}</button>}
        <button type="button" className={btnCls.ghost} onClick={() => set(dur, label)}><RotateCcw className="h-4 w-4" />Reset</button>
      </div>
      <div className="flex flex-wrap justify-center gap-1.5">
        {PRESETS.map((p) => <button key={p.l} type="button" onClick={() => set(p.s, p.k ? (p.k === "focus" ? "Focus" : "Break") : "Timer")} className={cx(btnCls.ghost, dur === p.s && label !== "Timer" && "!border-[var(--oa-accent)]")}>{p.l}</button>)}
      </div>
      <div className="flex items-end gap-1.5 text-[11px] text-[var(--oa-text-secondary)]">
        {(["h", "m", "s"] as const).map((k) => <label key={k}>{k === "h" ? "Hours" : k === "m" ? "Min" : "Sec"}<input type="number" min={0} max={k === "h" ? 99 : 59} value={custom[k]} onChange={(e) => setCustom({ ...custom, [k]: Math.max(0, Number(e.target.value) || 0) })} className={cx(inputCls, "w-16")} /></label>)}
        <button type="button" className={btnCls.ghost} onClick={() => set(custom.h * 3600 + custom.m * 60 + custom.s)}>Set</button>
      </div>
      <div className="text-xs text-[var(--oa-text-secondary)]">Pomodoros completed: <span className="font-semibold text-[var(--oa-text-primary)]">{poms}</span> {"🍅".repeat(Math.min(poms, 8))}</div>
    </div>
  );
}

/* ---------- Alarms ---------- */
interface Alarm { id: string; time: string; label: string; days: number[]; on: boolean; lastFired?: string }
const DOW = ["S", "M", "T", "W", "T", "F", "S"];
function Alarms() {
  const [alarms, setAlarms] = useLocalState<Alarm[]>("agenticos_clock_alarms", []);
  const [time, setTime] = useState("07:00");
  const [label, setLabel] = useState("");
  const [days, setDays] = useState<number[]>([]);
  const [ringing, setRinging] = useState<Alarm | null>(null);
  const now = useNow(1000);
  const ref = useRef(alarms);
  ref.current = alarms;
  useEffect(() => {
    const hm = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const stamp = `${now.toDateString()} ${hm}`;
    const hit = ref.current.find((a) => a.on && a.time === hm && a.lastFired !== stamp && (a.days.length === 0 || a.days.includes(now.getDay())));
    if (hit) {
      setAlarms((as) => as.map((a) => (a.id === hit.id ? { ...a, lastFired: stamp, on: a.days.length === 0 ? false : a.on } : a)));
      setRinging(hit);
      beep(5);
      void notify(hit.label || "Alarm", hit.time, "warning", "clock");
      toast(hit.label || "Alarm", hit.time, "warning");
    }
  }, [now, setAlarms]);
  useEffect(() => { if (!ringing) return; const t = setInterval(() => beep(3), 3500); return () => clearInterval(t); }, [ringing]);
  const add = () => { setAlarms([...alarms, { id: Math.random().toString(36).slice(2), time, label, days, on: true }]); setLabel(""); setDays([]); };
  const sorted = useMemo(() => [...alarms].sort((a, b) => a.time.localeCompare(b.time)), [alarms]);
  return (
    <div className="space-y-3 p-3">
      {ringing && (
        <div role="alertdialog" className="flex items-center gap-3 rounded-xl border border-amber-400/50 bg-amber-400/15 p-3">
          <Bell className="h-5 w-5 animate-bounce text-amber-300" />
          <div className="flex-1"><div className="text-sm font-semibold">{ringing.label || "Alarm"}</div><div className="text-xs text-[var(--oa-text-secondary)]">{ringing.time}</div></div>
          <button type="button" className={btnCls.primary} onClick={() => setRinging(null)}>Dismiss</button>
        </div>
      )}
      <form onSubmit={(e) => { e.preventDefault(); add(); }} className="oa-glass-subtle space-y-2 p-3">
        <div className="flex gap-2"><input type="time" value={time} onChange={(e) => setTime(e.target.value)} required aria-label="Alarm time" className={cx(inputCls, "w-32")} /><input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label (optional)" aria-label="Alarm label" className={inputCls} /></div>
        <div className="flex items-center gap-1" role="group" aria-label="Repeat days">{DOW.map((d, i) => <button key={i} type="button" aria-pressed={days.includes(i)} onClick={() => setDays(days.includes(i) ? days.filter((x) => x !== i) : [...days, i])} className={cx("h-7 w-7 rounded-full text-[11px] font-medium transition", days.includes(i) ? "bg-[var(--oa-accent)] text-white" : "bg-white/10 text-[var(--oa-text-secondary)] hover:bg-white/15")}>{d}</button>)}<span className="ml-2 text-[11px] text-[var(--oa-text-secondary)]">{days.length ? "Repeats" : "Once"}</span><button type="submit" className={cx(btnCls.primary, "ml-auto")}><Plus className="h-3.5 w-3.5" />Add alarm</button></div>
      </form>
      {sorted.length === 0 ? <Empty icon={<AlarmClock className="h-8 w-8" />} title="No alarms" hint="Alarms ring while this app/tab is open." /> : sorted.map((a) => (
        <div key={a.id} className="oa-glass-subtle flex items-center gap-3 p-3">
          <div className={cx("font-mono text-2xl tabular-nums", !a.on && "opacity-50")}>{a.time}</div>
          <div className="min-w-0 flex-1 text-xs"><div className="truncate font-medium">{a.label || "Alarm"}</div><div className="text-[var(--oa-text-secondary)]">{a.days.length === 0 ? "Once" : a.days.length === 7 ? "Every day" : a.days.map((d) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d]).join(" ")}</div></div>
          <Switch checked={a.on} label={`Toggle alarm ${a.time}`} onChange={(v) => setAlarms(alarms.map((x) => (x.id === a.id ? { ...x, on: v } : x)))} />
          <button type="button" aria-label="Delete alarm" className={btnCls.icon} onClick={() => setAlarms(alarms.filter((x) => x.id !== a.id))}><Trash2 className="h-4 w-4" /></button>
        </div>
      ))}
    </div>
  );
}

export default function ClockApp(_: AppProps) {
  const [tab, setTab] = useState<Tab>("world");
  const now = useNow();
  const set = useCallback((t: Tab) => setTab(t), []);
  return (
    <div className="flex h-full min-h-0 flex-col text-[var(--oa-text-primary)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--oa-border)] p-2">
        <Segmented<Tab> label="Clock sections" value={tab} onChange={set} options={[
          { id: "world", label: <span className="flex items-center gap-1"><Globe2 className="h-3.5 w-3.5" />World</span> },
          { id: "stopwatch", label: <span className="flex items-center gap-1"><Timer className="h-3.5 w-3.5" />Stopwatch</span> },
          { id: "timer", label: <span className="flex items-center gap-1"><Hourglass className="h-3.5 w-3.5" />Timer</span> },
          { id: "alarms", label: <span className="flex items-center gap-1"><AlarmClock className="h-3.5 w-3.5" />Alarms</span> },
        ]} />
        <span className="font-mono text-sm tabular-nums text-[var(--oa-text-secondary)]">{now.toLocaleTimeString()}</span>
      </div>
      {/* keep all mounted so timers/alarms keep running while switching tabs */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div hidden={tab !== "world"}><World /></div>
        <div hidden={tab !== "stopwatch"} className="h-full"><Stopwatch /></div>
        <div hidden={tab !== "timer"}><TimerTab /></div>
        <div hidden={tab !== "alarms"}><Alarms /></div>
      </div>
    </div>
  );
}

"use client";
import React, { useMemo, useState } from "react";
import { Download, Flame, Hourglass, Lock, ShieldCheck, Sparkles, Trash2 } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { toast } from "@/os/toast";
import { getApp } from "@/os/registry";
import { AppIcon } from "@/shell/AppIcon";
import { btnCls, cx, Empty, ErrorBox, errMsg, Modal, Segmented, Spinner, Switch, useGet } from "../_ui";

interface Summary {
  enabled: boolean;
  retention_days: number;
  now: number;
  days: { day: string; total: number; apps: Record<string, number> }[];
  today: { day: string; total: number; apps: { app: string; seconds: number }[]; hourly: number[]; switches: number; longest_streak: { app: string; seconds: number } | null; current_app: string | null };
  range: { days: number; total: number; apps: { app: string; seconds: number }[] };
}

const PALETTE = ["#6366f1", "#10b981", "#f59e0b", "#ec4899", "#06b6d4", "#8b5cf6", "#ef4444", "#84cc16"];
const appName = (id: string) => getApp(id)?.name ?? id;
function fmt(s: number): string {
  s = Math.round(s);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function Stat({ icon, label, value, sub }: { icon: React.ReactNode; label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-[var(--oa-border)] bg-[var(--oa-bg-secondary)] p-3">
      <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--oa-text-secondary)]">{icon}{label}</div>
      <div className="mt-1 text-xl font-semibold">{value}</div>
      {sub && <div className="truncate text-[11px] text-[var(--oa-text-secondary)]">{sub}</div>}
    </div>
  );
}

function HourlyChart({ hourly }: { hourly: number[] }) {
  const max = Math.max(60, ...hourly);
  const W = 480, H = 120, bw = W / 24;
  return (
    <svg viewBox={`0 0 ${W} ${H + 18}`} role="img" aria-label="Active minutes per hour today" className="w-full">
      {[0.5, 1].map((f) => <line key={f} x1="0" x2={W} y1={H - H * f} y2={H - H * f} stroke="var(--oa-border)" strokeDasharray="3 3" />)}
      {hourly.map((s, h) => {
        const bh = (s / max) * H;
        return (
          <g key={h}>
            <rect x={h * bw + 2} y={H - bh} width={bw - 4} height={Math.max(bh, s > 0 ? 2 : 0)} rx="3" fill="var(--oa-accent)" opacity={s ? 0.9 : 0}>
              <title>{`${String(h).padStart(2, "0")}:00 - ${fmt(s)}`}</title>
            </rect>
            {h % 3 === 0 && <text x={h * bw + bw / 2} y={H + 13} textAnchor="middle" fontSize="9" fill="var(--oa-text-secondary)">{h}</text>}
          </g>
        );
      })}
    </svg>
  );
}

function WeekChart({ days, colorOf }: { days: Summary["days"]; colorOf: (a: string) => string }) {
  const max = Math.max(3600, ...days.map((d) => d.total));
  const W = 480, H = 130, bw = W / days.length;
  return (
    <svg viewBox={`0 0 ${W} ${H + 20}`} role="img" aria-label="Screen time per day, stacked by app" className="w-full">
      {[0.5, 1].map((f) => <line key={f} x1="0" x2={W} y1={H - H * f} y2={H - H * f} stroke="var(--oa-border)" strokeDasharray="3 3" />)}
      {days.map((d, i) => {
        let y = H;
        const label = new Date(d.day + "T12:00:00").toLocaleDateString([], { weekday: "short" });
        return (
          <g key={d.day}>
            {Object.entries(d.apps).map(([app, s]) => {
              const h = (s / max) * H;
              y -= h;
              return <rect key={app} x={i * bw + bw * 0.18} y={y} width={bw * 0.64} height={Math.max(h, 1)} fill={colorOf(app)}><title>{`${appName(app)}: ${fmt(s)}`}</title></rect>;
            })}
            <text x={i * bw + bw / 2} y={H + 14} textAnchor="middle" fontSize="10" fill="var(--oa-text-secondary)">{label}</text>
            {d.total > 0 && <text x={i * bw + bw / 2} y={y - 4} textAnchor="middle" fontSize="9" fill="var(--oa-text-primary)">{fmt(d.total)}</text>}
          </g>
        );
      })}
    </svg>
  );
}

export default function ActivityApp(_: AppProps) {
  const [range, setRange] = useState<"today" | "week">("today");
  const { data, error, loading, reload } = useGet<Summary>("/api/os/activity/summary?days=7", { poll: 30000 });
  const [busy, setBusy] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [insight, setInsight] = useState("");

  const colorOf = useMemo(() => {
    const order = (data?.range.apps ?? []).map((a) => a.app);
    return (app: string) => PALETTE[Math.max(0, order.indexOf(app)) % PALETTE.length];
  }, [data]);

  const put = async (body: Record<string, unknown>) => {
    setBusy("settings");
    try { await api.put("/api/os/activity/settings", body); await reload(true); } catch (e) { toast("Could not change setting", errMsg(e), "error"); } finally { setBusy(""); }
  };
  const exportData = async () => {
    try {
      const d = await api.get("/api/os/activity/export");
      const url = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url; a.download = "screen-time.json"; a.click();
      URL.revokeObjectURL(url);
    } catch (e) { toast("Export failed", errMsg(e), "error"); }
  };
  const wipe = async () => {
    setBusy("wipe");
    try { await api.del("/api/os/activity"); toast("Activity data deleted", undefined, "success"); setConfirm(false); await reload(true); } catch (e) { toast("Delete failed", errMsg(e), "error"); } finally { setBusy(""); }
  };
  const ask = async () => {
    if (!data) return;
    setBusy("ai"); setInsight("");
    try {
      const payload = { today: data.today, last_days: data.days, apps_range: data.range.apps.map((a) => ({ app: appName(a.app), seconds: a.seconds })) };
      const r = await api.post<{ reply: string }>("/api/prompt", { session_id: "screen-time", mode: "auto", text: `Here is my local Screen Time data (seconds of window focus per app). Give 3-5 short, practical productivity insights and one suggestion. Do not take any actions.\n${JSON.stringify(payload)}` });
      setInsight(r.reply);
    } catch (e) { toast("The agent could not answer", errMsg(e), "error"); } finally { setBusy(""); }
  };

  if (loading && !data) return <div className="flex h-full items-center justify-center"><Spinner /></div>;
  if (error && !data) return <ErrorBox error={error} onRetry={() => void reload()} />;
  if (!data) return null;

  const apps = range === "today" ? data.today.apps : data.range.apps;
  const total = range === "today" ? data.today.total : data.range.total;
  const topMax = Math.max(1, ...apps.map((a) => a.seconds));
  const empty = data.range.total === 0;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto p-4 text-[var(--oa-text-primary)]">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
        <section className="flex items-start gap-3 rounded-xl border border-[var(--oa-border)] bg-[var(--oa-bg-secondary)] p-3.5" aria-label="Privacy">
          {data.enabled ? <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[var(--oa-success)]" /> : <Lock className="mt-0.5 h-5 w-5 shrink-0 text-[var(--oa-text-secondary)]" />}
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold">{data.enabled ? "Tracking is on" : "Screen Time is off"}</h2>
            <p className="mt-0.5 text-xs text-[var(--oa-text-secondary)]">
              Records only which app window had focus and for how long, never window titles or content. Data stays on this computer; while off, nothing is stored.
            </p>
          </div>
          <Switch checked={data.enabled} onChange={(v) => void put({ enabled: v })} label="Track screen time" disabled={busy === "settings"} />
        </section>

        {!data.enabled && empty ? (
          <Empty icon={<Hourglass className="h-10 w-10" />} title="Turn on tracking to see your usage" hint="Once enabled, charts for today and the last 7 days appear here as you use apps." action={<button className={btnCls.primary} onClick={() => void put({ enabled: true })}>Turn on Screen Time</button>} />
        ) : (
          <>
            <div className="flex items-center justify-between">
              <Segmented label="Range" value={range} onChange={setRange} options={[{ id: "today", label: "Today" }, { id: "week", label: "Last 7 days" }]} />
              <span className="text-xs text-[var(--oa-text-secondary)]">Total <b className="text-[var(--oa-text-primary)]">{fmt(total)}</b></span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Stat icon={<Hourglass className="h-3.5 w-3.5" />} label="Active today" value={fmt(data.today.total)} sub={data.today.current_app ? `Now: ${appName(data.today.current_app)}` : undefined} />
              <Stat icon={<Flame className="h-3.5 w-3.5" />} label="Longest focus streak" value={data.today.longest_streak ? fmt(data.today.longest_streak.seconds) : "–"} sub={data.today.longest_streak ? `in ${appName(data.today.longest_streak.app)}` : "No streak yet"} />
              <Stat icon={<Sparkles className="h-3.5 w-3.5" />} label="App switches today" value={String(data.today.switches)} />
            </div>
            <section className="rounded-xl border border-[var(--oa-border)] bg-[var(--oa-bg-secondary)] p-3.5">
              <h3 className="mb-2 text-xs font-semibold">{range === "today" ? "Today by hour" : "Last 7 days"}</h3>
              {empty ? <p className="py-6 text-center text-xs text-[var(--oa-text-secondary)]">No activity recorded yet. Use some apps and check back.</p> : range === "today" ? <HourlyChart hourly={data.today.hourly} /> : <WeekChart days={data.days} colorOf={colorOf} />}
            </section>
            <section className="rounded-xl border border-[var(--oa-border)] bg-[var(--oa-bg-secondary)] p-3.5" aria-label="Per-app breakdown">
              <h3 className="mb-2 text-xs font-semibold">By app</h3>
              {apps.length === 0 ? <p className="py-3 text-center text-xs text-[var(--oa-text-secondary)]">Nothing yet for this range.</p> : (
                <ul className="flex flex-col gap-2">
                  {apps.map((a) => (
                    <li key={a.app} className="flex items-center gap-2.5">
                      {getApp(a.app) ? <AppIcon appId={a.app} size={24} /> : <span className="h-6 w-6 rounded-md bg-[var(--oa-hover)]" />}
                      <span className="w-28 shrink-0 truncate text-xs font-medium">{appName(a.app)}</span>
                      <div className="h-2 flex-1 overflow-hidden rounded-full bg-[var(--oa-sunken)]" role="presentation"><div className="h-full rounded-full" style={{ width: `${(a.seconds / topMax) * 100}%`, background: colorOf(a.app) }} /></div>
                      <span className="w-14 shrink-0 text-right text-xs tabular-nums text-[var(--oa-text-secondary)]">{fmt(a.seconds)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="rounded-xl border border-[var(--oa-border)] bg-[var(--oa-bg-secondary)] p-3.5">
              <div className="flex items-center gap-2">
                <h3 className="flex-1 text-xs font-semibold">Productivity insights</h3>
                <button type="button" className={btnCls.primary} onClick={() => void ask()} disabled={busy === "ai" || empty}>{busy === "ai" ? <Spinner className="text-white" /> : <Sparkles className="h-3.5 w-3.5" />} Ask the agent</button>
              </div>
              {insight ? <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed">{insight}</p> : <p className="mt-1 text-xs text-[var(--oa-text-secondary)]">{empty ? "Needs some recorded activity first." : "The agent reads your summary (app names and durations only) and suggests improvements."}</p>}
            </section>
          </>
        )}

        <section className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--oa-border)] p-3.5" aria-label="Data settings">
          <label className="flex items-center gap-2 text-xs">
            Keep data for
            <select className="rounded-lg border border-[var(--oa-border)] bg-[var(--oa-sunken)] px-2 py-1 text-xs text-[var(--oa-text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]" value={data.retention_days} onChange={(e) => void put({ retention_days: Number(e.target.value) })} aria-label="Retention in days">
              {[7, 14, 30, 90, 365].map((d) => <option key={d} value={d}>{d} days</option>)}
            </select>
          </label>
          <span className="flex-1" />
          <button type="button" className={btnCls.ghost} onClick={() => void exportData()}><Download className="h-3.5 w-3.5" /> Export</button>
          <button type="button" className={btnCls.danger} onClick={() => setConfirm(true)}><Trash2 className="h-3.5 w-3.5" /> Delete all data</button>
        </section>
      </div>
      <Modal open={confirm} onClose={() => setConfirm(false)} title="Delete all Screen Time data?">
        <p className="text-xs text-[var(--oa-text-secondary)]">This permanently removes every recorded day, hour and session. It cannot be undone.</p>
        <div className="mt-4 flex justify-end gap-2">
          <button className={btnCls.ghost} onClick={() => setConfirm(false)} autoFocus>Cancel</button>
          <button className={btnCls.danger} onClick={() => void wipe()} disabled={busy === "wipe"}>Delete everything</button>
        </div>
      </Modal>
    </div>
  );
}

"use client";
import React, { useMemo } from "react";
import { X } from "lucide-react";
import { useAppearance } from "@/os/appearance";
import { useSystemStream } from "@/os/events";
import { BUILTIN_DEFAULTS, FILE_TYPE_GROUPS, getDefaultApp, setDefaultApp } from "@/os/defaults";
import { resolveIcon } from "@/os/icons";
import { usePrefs } from "@/os/prefs";
import { APPS } from "@/os/registry";
import { toast, useToasts } from "@/os/toast";
import { useUi } from "@/os/ui";
import { useClockFmt, useNow } from "@/os/time";
import { AppIcon } from "@/shell/AppIcon";
import { fmtBytes } from "../_shared/util";
import { btnCls, cx, inputCls, useGet } from "../_ui";
import { Card, PageHead, Row, SegRow, SelectRow, SliderRow, Sub, ToggleRow } from "./parts";

/* ----------------------------- Date & time ----------------------------- */
function zones(): string[] {
  try {
    const f = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
    if (f) return f("timeZone");
  } catch { /* ignore */ }
  return ["UTC", "America/New_York", "America/Los_Angeles", "Europe/London", "Europe/Berlin", "Asia/Kolkata", "Asia/Tokyo", "Australia/Sydney"];
}
export function DateTimePage() {
  const dt = useAppearance((s) => s.a.datetime);
  const upd = useAppearance((s) => s.update);
  const now = useNow(1000);
  const fmt = useClockFmt();
  const info = useGet<Record<string, unknown>>("/api/os/system/info");
  const zs = useMemo(() => ["auto", ...zones()], []);
  const sys = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <>
      <PageHead title="Date & time" desc="Applies to the panel clock, lock screen and widgets." />
      <div className="oa-glass-subtle mb-3 p-4 text-center">
        <div className="text-4xl font-extralight tabular-nums">{fmt.time(now, true)}</div>
        <div className="text-sm text-[var(--oa-text-secondary)]">{fmt.date(now, { weekday: "long", year: "numeric", month: "long", day: "numeric" })}</div>
      </div>
      <Card>
        <SegRow label="Time format" value={dt.hour12} onChange={(v) => upd("datetime", { hour12: v })} options={[{ id: "auto", label: "Auto" }, { id: "12", label: "12 hour" }, { id: "24", label: "24 hour" }]} />
        <SelectRow label="Time zone" hint={dt.timezone === "auto" ? `Automatic (${sys})` : undefined} value={dt.timezone} onChange={(v) => upd("datetime", { timezone: v })} options={zs.map((z) => ({ id: z, label: z === "auto" ? `Automatic — ${sys}` : z }))} />
      </Card>
      <Sub>Clock source</Sub>
      <Card>
        <Row label="Time synchronisation" hint="Reported by the host, if available"><span className="text-sm text-[var(--oa-text-secondary)]">{info.data && "ntp" in info.data ? String(info.data.ntp) : "Managed by the host system clock"}</span></Row>
        {info.data?.uptime_s != null && <Row label="Uptime"><span className="text-sm text-[var(--oa-text-secondary)]">{Math.floor(Number(info.data.uptime_s) / 3600)} h {Math.floor((Number(info.data.uptime_s) % 3600) / 60)} m</span></Row>}
      </Card>
    </>
  );
}

/* ----------------------------- Language & region ----------------------------- */
const LANGS: [string, string][] = [["en-US", "English (US)"], ["en-GB", "English (UK)"], ["de-DE", "Deutsch"], ["fr-FR", "Français"], ["es-ES", "Español"], ["it-IT", "Italiano"], ["pt-BR", "Português (Brasil)"], ["nl-NL", "Nederlands"], ["ru-RU", "Русский"], ["ja-JP", "日本語"], ["ko-KR", "한국어"], ["zh-CN", "中文 (简体)"], ["hi-IN", "हिन्दी"], ["ar", "العربية"]];
export function RegionPage() {
  const r = useAppearance((s) => s.a.region);
  const upd = useAppearance((s) => s.update);
  const set = usePrefs((s) => s.set);
  const u = (p: Partial<typeof r>) => {
    upd("region", p);
    // mirror for apps that read prefs directly (Calendar uses first_day_of_week)
    set({ ...(p.firstDay !== undefined ? { first_day_of_week: p.firstDay } : {}), ...(p.language ? { language: p.language } : {}), ...(p.units ? { units: p.units } : {}) });
  };
  const sample = new Date();
  return (
    <>
      <PageHead title="Language & region" desc="UI language preference, units and calendar." />
      <Card>
        <SelectRow label="Language" hint="Stored preference; apps that support translation read it" value={r.language} onChange={(v) => u({ language: v })} options={LANGS.map(([id, label]) => ({ id, label }))} />
        <SegRow label="Units" value={r.units} onChange={(v) => u({ units: v })} options={[{ id: "metric", label: "Metric" }, { id: "imperial", label: "Imperial" }]} />
        <SelectRow label="First day of week" value={r.firstDay} onChange={(v) => u({ firstDay: Number(v) })} options={[{ id: 0, label: "Sunday" }, { id: 1, label: "Monday" }, { id: 6, label: "Saturday" }]} />
        <Row label="Format preview"><span className="text-sm text-[var(--oa-text-secondary)]">{sample.toLocaleDateString(r.language, { dateStyle: "full" })} · {(1234567.89).toLocaleString(r.language)}</span></Row>
      </Card>
    </>
  );
}

/* ----------------------------- Default apps ----------------------------- */
export function DefaultsPage() {
  const user = usePrefs((s) => s.prefs.default_apps) as Record<string, string> | undefined;
  const openers = APPS.filter((a) => ["editor", "notes", "images", "media", "browser", "files", "terminal", "calendar"].includes(a.id));
  void user;
  return (
    <>
      <PageHead title="Default apps" desc="Which app opens each file type from Files and the palette." />
      {FILE_TYPE_GROUPS.map((g) => (
        <div key={g.label}>
          <Sub>{g.label}</Sub>
          <Card>
            {g.exts.map((e) => {
              const cur = getDefaultApp(e) ?? "";
              return (
                <Row key={e} label={<span className="font-mono text-xs">.{e}</span>} hint={user?.[e] ? "Custom" : BUILTIN_DEFAULTS[e] ? "Default" : "Not set"}>
                  <select aria-label={`Default app for .${e}`} className={cx(inputCls, "max-w-[12rem]")} value={cur} onChange={(ev) => setDefaultApp(e, ev.target.value || null)}>
                    <option value="">Ask each time</option>
                    {openers.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </Row>
              );
            })}
          </Card>
        </div>
      ))}
    </>
  );
}

/* ----------------------------- Startup apps ----------------------------- */
export function StartupPage() {
  const a = useAppearance((s) => s.a);
  const upd = useAppearance((s) => s.update);
  const list = a.startup.apps;
  return (
    <>
      <PageHead title="Startup apps" desc="Opened automatically each time the desktop starts." />
      <Card>
        {list.length === 0 && <div className="px-3.5 py-4 text-sm text-[var(--oa-text-secondary)]">No startup apps. Add one below.</div>}
        {list.map((id) => (
          <div key={id} className="flex items-center gap-3 px-3.5 py-2"><AppIcon appId={id} size={28} /><span className="flex-1 text-sm">{resolveIcon(a, id).name}</span>
            <button type="button" aria-label={`Remove ${id}`} className={btnCls.icon} onClick={() => upd("startup", { apps: list.filter((x) => x !== id) })}><X className="h-4 w-4" /></button></div>
        ))}
        <div className="px-3.5 py-2.5">
          <select aria-label="Add startup app" className={cx(inputCls, "max-w-[14rem]")} value="" onChange={(e) => e.target.value && upd("startup", { apps: [...list, e.target.value] })}>
            <option value="">Add an app…</option>
            {APPS.filter((x) => !list.includes(x.id)).map((x) => <option key={x.id} value={x.id}>{resolveIcon(a, x.id).name}</option>)}
          </select>
        </div>
      </Card>
    </>
  );
}

/* ----------------------------- Notifications ----------------------------- */
export function NotificationsPage() {
  const n = useAppearance((s) => s.a.notifications);
  const a = useAppearance((s) => s.a);
  const upd = useAppearance((s) => s.update);
  const reset = useAppearance((s) => s.resetGroup);
  const dnd = useUi((s) => s.dnd);
  const setDnd = useUi((s) => s.setDnd);
  const u = (p: Partial<typeof n>) => upd("notifications", p);
  const apps = [{ id: "system", name: "System" }, { id: "agent", name: "Agent" }, { id: "pulse", name: "Pulse suggestions" }, ...APPS.filter((x) => ["calendar", "tasks", "store", "monitor", "files"].includes(x.id)).map((x) => ({ id: x.id, name: resolveIcon(a, x.id).name }))];
  return (
    <>
      <PageHead title="Notifications" desc="Do Not Disturb, quiet hours and how alerts appear." onReset={() => { reset("notifications"); setDnd(false); }} />
      <Card>
        <ToggleRow label="Do Not Disturb" hint="Silences toasts; notifications still collect in the centre" checked={dnd} onChange={setDnd} />
        <ToggleRow label="Quiet hours" hint="Automatically silence toasts on a schedule" checked={n.schedule.enabled} onChange={(v) => u({ schedule: { ...n.schedule, enabled: v } })} />
        {n.schedule.enabled && <Row label="From – until"><span className="flex items-center gap-1.5"><input type="time" aria-label="Quiet from" className={inputCls} value={n.schedule.from} onChange={(e) => u({ schedule: { ...n.schedule, from: e.target.value } })} />–<input type="time" aria-label="Quiet until" className={inputCls} value={n.schedule.to} onChange={(e) => u({ schedule: { ...n.schedule, to: e.target.value } })} /></span></Row>}
      </Card>
      <Sub>Toasts</Sub>
      <Card>
        <SliderRow label="Toast duration" min={2} max={30} value={n.toastSec} suffix=" s" onChange={(v) => u({ toastSec: v })} />
        <SelectRow label="Position" value={n.toastPos} onChange={(v) => u({ toastPos: v })} options={[{ id: "top-right", label: "Top right" }, { id: "top-left", label: "Top left" }, { id: "bottom-right", label: "Bottom right" }, { id: "bottom-left", label: "Bottom left" }]} />
        <SliderRow label="History length" hint="Notifications kept in the centre" min={10} max={500} step={10} value={n.history} onChange={(v) => u({ history: v })} />
        <Row label="Preview"><button type="button" className={btnCls.ghost} onClick={() => useToasts.getState().push({ title: "Test notification", body: "This is how toasts look.", level: "info" }, n.toastSec * 1000)}>Show a toast</button></Row>
      </Card>
      <Sub>Per-app mute</Sub>
      <Card>
        {apps.map((x) => <ToggleRow key={x.id} label={x.name} hint={n.mutedApps.includes(x.id) ? "Muted — no toasts" : undefined} checked={!n.mutedApps.includes(x.id)} onChange={(on) => u({ mutedApps: on ? n.mutedApps.filter((m) => m !== x.id) : [...n.mutedApps, x.id] })} />)}
      </Card>
      <span className="hidden">{String(!!toast)}</span>
    </>
  );
}

/* ----------------------------- Storage ----------------------------- */
export function StoragePage() {
  const { snap } = useSystemStream();
  const places = useGet<{ id: string; path: string }[] | { places: { id: string; path: string }[] }>("/api/os/fs/places");
  const pl = Array.isArray(places.data) ? places.data : places.data?.places ?? [];
  const home = pl.find((p) => p.id === "home")?.path;
  const usage = useGet<{ total: number; used: number; free: number }>(home ? `/api/os/fs/usage?path=${encodeURIComponent(home)}` : null);
  const bar = (pct: number) => <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--oa-hover)]"><div className={cx("h-full rounded-full", pct > 90 ? "bg-red-500" : pct > 75 ? "bg-amber-400" : "bg-[var(--oa-accent)]")} style={{ width: `${Math.min(100, pct)}%` }} /></div>;
  return (
    <>
      <PageHead title="Storage" desc="Disk usage of this computer." />
      {usage.data && (
        <>
          <Sub>Home folder volume</Sub>
          <Card><Row label={`${fmtBytes(usage.data.used)} used of ${fmtBytes(usage.data.total)}`} hint={`${fmtBytes(usage.data.free)} free`} stack>{bar((usage.data.used / Math.max(1, usage.data.total)) * 100)}</Row></Card>
        </>
      )}
      <Sub>Partitions</Sub>
      <Card>
        {!snap && <div className="px-3.5 py-4 text-sm text-[var(--oa-text-secondary)]">Waiting for the live system stream…</div>}
        {snap?.disk.partitions.map((p) => (
          <Row key={p.mount + p.device} label={<span>{p.mount} <span className="text-[11px] text-[var(--oa-text-secondary)]">{p.device} · {p.fstype}</span></span>} hint={`${fmtBytes(p.used)} of ${fmtBytes(p.total)} (${p.percent.toFixed(0)}%)`} stack>{bar(p.percent)}</Row>
        ))}
        {snap && <Row label="Disk activity"><span className="text-sm tabular-nums text-[var(--oa-text-secondary)]">read {fmtBytes(snap.disk.io.read_bps)}/s · write {fmtBytes(snap.disk.io.write_bps)}/s</span></Row>}
      </Card>
    </>
  );
}

"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Bell, BellOff, Check, ChevronLeft, ChevronRight, Trash2, X } from "lucide-react";
import { api } from "@/os/api";
import { useOsEvents } from "@/os/events";
import { useToasts } from "@/os/toast";
import type { Notification } from "@/os/types";
import { useUi } from "@/os/ui";
import { useBrain } from "@/os/brain";
import { useAppearance, appearance } from "@/os/appearance";
import { playSound } from "@/os/sounds";
import { useWm, workArea, workspaceCount } from "@/os/wm";
import { inWindow } from "@/theme/compute";
import { setThemeMode } from "@/theme/mode";
import { usePanelOffset } from "./panelPos";
import { useNotifications } from "./notifications";

const LEVEL_DOT: Record<string, string> = { info: "bg-sky-400", success: "bg-emerald-400", warning: "bg-amber-400", error: "bg-red-500", agent: "bg-violet-400" };

/** wires os_events -> store + toasts (render once) */
export function NotificationBridge() {
  const { add, patch, clear, load } = useNotifications();
  const push = useToasts((s) => s.push);
  const wm = useWm();
  useEffect(() => { load(); }, [load]);
  useOsEvents(React.useCallback((ev) => {
    if (ev.kind === "notification") {
      const n = ev.notification as Notification;
      add(n);
      const nc = appearance().notifications;
      const quiet = useUi.getState().dnd || (nc.schedule.enabled && inWindow(new Date(), nc.schedule.from, nc.schedule.to));
      if (!quiet && !nc.mutedApps.includes(n.app)) {
        push({ title: n.title, body: n.body, level: n.level }, Math.max(1, nc.toastSec) * 1000);
        playSound(n.level === "error" ? "error" : "notify");
      }
    } else if (ev.kind === "notification_update") {
      if (ev.cleared) clear();
      else patch(String(ev.id), { ...(ev.read !== undefined ? { read: Boolean(ev.read) } : {}), ...(ev.dismissed !== undefined ? { dismissed: Boolean(ev.dismissed) } : {}) });
    } else if (ev.kind === "ui_command") {
      const a = String(ev.action);
      const args = (ev.args ?? {}) as Record<string, unknown>;
      const w = useWm.getState();
      const ui = useUi.getState();
      const fid = w.focusedId();
      const win = fid ? w.windows.find((x) => x.id === fid) : undefined;
      if (a === "open_app" && ev.app) w.open(String(ev.app), Object.keys(args).length ? args : undefined);
      else if (a === "close_app" && ev.app) w.closeApp(String(ev.app));
      else if (a === "focus_app" && ev.app) w.open(String(ev.app), Object.keys(args).length ? args : undefined);
      else if (a === "toast") push({ title: String(ev.text ?? ""), level: (ev.level as Notification["level"]) ?? "agent" });
      else if (a === "lock") ui.lock();
      else if (a === "switch_workspace") w.switchWorkspace(Number(args.index ?? 0));
      else if (a === "switch_workspace_rel") {
        const n = workspaceCount();
        w.switchWorkspace(((w.workspace + Number(args.delta ?? 1)) % n + n) % n);
      }
      else if (a === "close_focused") { if (fid) w.close(fid); }
      else if (a === "close_all") { w.windows.slice().forEach((x) => w.close(x.id)); }
      else if (a === "minimize_all") w.minimizeAll();
      else if (a === "minimize_focused") { if (fid) w.minimize(fid); }
      else if (a === "maximize_focused") { if (fid && win && !win.maximized) w.toggleMaximize(fid); }
      else if (a === "snap_focused") { if (fid && (args.zone === "left" || args.zone === "right")) w.snap(fid, args.zone); }
      else if (a === "set_theme_mode") { if (args.mode === "dark" || args.mode === "light") setThemeMode(args.mode); }
      else if (a === "toggle_dnd") ui.setDnd(!ui.dnd);
      else if (a === "open_launcher") ui.setLauncher(true);
      else if (a === "open_palette") ui.setPalette(true);
      else if (a === "snap" && ev.app) {
        const id = w.open(String(ev.app));
        if (id && args.zone) w.snap(id, args.zone as never);
      }
    }
  }, [add, patch, clear, push, wm]));
  return null;
}

export function Toasts() {
  const { toasts, dismiss } = useToasts();
  const pos = useAppearance((a) => a.a.notifications.toastPos);
  const pp = usePanelOffset(8);
  const ncOpen = useUi((st) => st.popover === "notifications");
  const bottom = pos.startsWith("bottom");
  if (ncOpen) return null; // the notification centre already lists everything; avoid covering it
  const st: React.CSSProperties = { [pos.endsWith("left") ? "left" : "right"]: 12 };
  // keep clear of the panel / dock edge
  if (bottom) st.bottom = 16 + (!pp.top ? pp.offset : 0) + 70; else st.top = pp.top ? pp.offset : 48;
  return (
    <div className={`pointer-events-none fixed z-[9800] flex w-80 gap-2 ${bottom ? "flex-col-reverse" : "flex-col"}`} style={st}>
      {toasts.map((t) => (
        <div key={t.id} className="oa-glass oa-pop pointer-events-auto flex items-start gap-3 p-3" style={{ borderRadius: 14 }}>
          <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${LEVEL_DOT[t.level]}`} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{t.title}</div>
            {t.body && <div className="line-clamp-3 text-xs text-[var(--oa-text-secondary)]">{t.body}</div>}
          </div>
          <button onClick={() => dismiss(t.id)} aria-label="Dismiss notification" className="text-[var(--oa-text-secondary)] hover:text-[var(--oa-text-primary)]"><X className="h-3.5 w-3.5" /></button>
        </div>
      ))}
    </div>
  );
}

function MiniCalendar() {
  const fdow = useAppearance((a) => a.a.region.firstDay);
  const [cursor, setCursor] = useState(() => new Date());
  const wm = useWm();
  const days = useMemo(() => {
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const start = new Date(first); start.setDate(1 - ((first.getDay() - fdow + 7) % 7));
    return Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
  }, [cursor]);
  const today = new Date();
  return (
    <div className="oa-glass-subtle p-3">
      <div className="mb-2 flex items-center justify-between">
        <button className="rounded p-1 hover:bg-white/10" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))} aria-label="Previous month"><ChevronLeft className="h-4 w-4" /></button>
        <button className="text-sm font-semibold hover:underline" onClick={() => wm.open("calendar")}>{cursor.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</button>
        <button className="rounded p-1 hover:bg-white/10" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))} aria-label="Next month"><ChevronRight className="h-4 w-4" /></button>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center text-[11px]">
        {["S", "M", "T", "W", "T", "F", "S"].map((_, i) => ["S", "M", "T", "W", "T", "F", "S"][(i + fdow) % 7]).map((d, i) => <div key={i} className="py-1 text-[var(--oa-text-secondary)]">{d}</div>)}
        {days.map((d) => {
          const isToday = d.toDateString() === today.toDateString();
          return <div key={d.toISOString()} className={`rounded-md py-1 ${isToday ? "bg-[var(--oa-accent)] font-bold text-white" : d.getMonth() === cursor.getMonth() ? "text-[var(--oa-text-primary)]" : "text-[var(--oa-text-secondary)]"}`}>{d.getDate()}</div>;
        })}
      </div>
    </div>
  );
}

export function NotificationCenter() {
  const open = useUi((s) => s.popover === "notifications");
  const setPopover = useUi((s) => s.setPopover);
  const dnd = useUi((s) => s.dnd);
  const setDnd = useUi((s) => s.setDnd);
  const { items, patch, clear } = useNotifications();
  const wm = useWm();
  const { sendPrompt } = useBrain();
  const pp = usePanelOffset();
  const list = items.filter((n) => !n.dismissed);
  if (!open) return null;

  const dismiss = (id: string) => { patch(id, { dismissed: true }); api.post(`/api/os/notifications/${id}/dismiss`).catch(() => undefined); };
  const runAction = (n: Notification, a: Notification["actions"][number]) => {
    const args = (a.args ?? {}) as Record<string, unknown>;
    if (a.action === "open_app") {
      const { app, ...rest } = args;
      wm.open(String(app ?? ""), Object.keys(rest).length ? rest : undefined);
    } else if (a.action === "ask_agent") {
      wm.open("agent");
      sendPrompt(String(args.text ?? ""));
    } else if (a.action.startsWith("/")) api.post(a.action, args).catch(() => undefined);
    patch(n.id, { read: true });
    api.post(`/api/os/notifications/${n.id}/read`).catch(() => undefined);
    dismiss(n.id);
    useUi.getState().setPopover(null);
  };
  return (
    <div data-popover role="dialog" aria-label="Notifications and calendar" className="oa-glass oa-pop fixed right-3 z-[8800] flex w-[380px] max-w-[calc(100vw-24px)] flex-col gap-3 overflow-hidden p-3" style={{ ...pp.style, maxHeight: Math.max(240, workArea().h - 8) }}>
      <MiniCalendar />
      <div className="flex items-center justify-between px-1">
        <h3 className="text-sm font-semibold">Notifications</h3>
        <div className="flex items-center gap-1 whitespace-nowrap">
          <button className="oa-btn flex items-center gap-1" aria-pressed={dnd} title={dnd ? "Do Not Disturb is on. Click to turn it off" : "Turn on Do Not Disturb"} onClick={() => setDnd(!dnd)}>{dnd ? <BellOff className="h-3.5 w-3.5" /> : <Bell className="h-3.5 w-3.5" />} {dnd ? "DND on" : "DND"}</button>
          <button className="oa-btn flex items-center gap-1" onClick={() => { items.filter((n) => !n.read).forEach((n) => patch(n.id, { read: true })); api.post("/api/os/notifications/read-all").catch(() => undefined); }}><Check className="h-3.5 w-3.5" /> Mark read</button>
          <button className="oa-btn flex items-center gap-1" onClick={() => { clear(); api.del("/api/os/notifications").catch(() => undefined); }}><Trash2 className="h-3.5 w-3.5" /> Clear all</button>
        </div>
      </div>
      <ul className="min-h-[60px] flex-1 space-y-2 overflow-auto pr-0.5">
        {list.length === 0 && <li className="py-8 text-center text-sm text-[var(--oa-text-secondary)]">You’re all caught up</li>}
        {list.map((n) => (
          <li key={n.id} className={`oa-glass-subtle group relative p-3 ${n.read ? "opacity-70" : ""}`} onMouseEnter={() => !n.read && (patch(n.id, { read: true }), api.post(`/api/os/notifications/${n.id}/read`).catch(() => undefined))}>
            <div className="flex items-start gap-2.5">
              <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${LEVEL_DOT[n.level] ?? LEVEL_DOT.info}`} />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="line-clamp-2 text-sm font-medium">{n.title}</span>
                  <span className="shrink-0 text-[10px] text-[var(--oa-text-secondary)]">{new Date(n.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                </div>
                {n.body && <p className="mt-0.5 line-clamp-4 text-xs text-[var(--oa-text-secondary)]">{n.body}</p>}
                <div className="mt-1 text-[10px] uppercase tracking-wider text-[var(--oa-text-secondary)]">{n.app}</div>
                {n.actions?.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{n.actions.map((a, i) => <button key={i} className="oa-btn whitespace-nowrap" onClick={() => runAction(n, a)}>{a.label}</button>)}</div>}
              </div>
              <button className="opacity-0 transition focus-visible:opacity-100 group-hover:opacity-100" onClick={() => dismiss(n.id)} aria-label="Dismiss notification"><X className="h-3.5 w-3.5 text-[var(--oa-text-secondary)] hover:text-[var(--oa-text-primary)]" /></button>
            </div>
          </li>
        ))}
      </ul>
      <button className="sr-only" onClick={() => setPopover(null)}>Close</button>
    </div>
  );
}

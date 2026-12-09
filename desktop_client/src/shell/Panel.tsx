"use client";

import React, { useEffect, useRef, useState } from "react";
import { Battery, BatteryCharging, Bell, BellOff, LayoutGrid, Power, Search, Volume2, Wifi, WifiOff } from "lucide-react";
import { useBrain } from "@/os/brain";
import { useAppearance } from "@/os/appearance";
import { useSystemStream } from "@/os/events";
import { useAppName } from "@/os/icons";
import { useClockFmt, useNow } from "@/os/time";
import { useUi } from "@/os/ui";
import { useWm, workspaceCount } from "@/os/wm";
import { AppGlyph } from "./AppIcon";
import { useNotifications } from "./notifications";

function PanelApp({ appId }: { appId: string }) {
  const name = useAppName(appId);
  return <span className="hidden max-w-[220px] items-center gap-1.5 truncate text-[var(--oa-text-primary)] sm:flex"><AppGlyph appId={appId} size={14} />{name}</span>;
}

export function Panel() {
  const { connected, listenerState, tasks } = useBrain();
  const { snap } = useSystemStream();
  const p = useAppearance((s) => s.a.panel);
  const now = useNow(p.seconds ? 1000 : 5000);
  const fmt = useClockFmt();
  const ui = useUi();
  const unread = useNotifications((s) => s.items.filter((n) => !n.read && !n.dismissed).length);
  const wm = useWm();
  const focused = wm.windows.find((w) => w.id === wm.focusedId());
  const running = tasks.filter((t) => ["running", "planning", "queued", "started"].includes(String(t.status))).length;
  const [shown, setShown] = useState(true);
  const hideT = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reveal = (v: boolean) => { if (hideT.current) clearTimeout(hideT.current); if (v) setShown(true); else hideT.current = setTimeout(() => setShown(false), 500); };
  useEffect(() => { setShown(!p.autoHide); }, [p.autoHide]);
  // keep the panel up while a popover from it is open
  const hidden = p.autoHide && !shown && !ui.popover;

  const bat = snap?.battery;
  const BatIcon = bat?.plugged ? BatteryCharging : Battery;
  const top = p.position === "top";
  const dateOpts: Record<string, Intl.DateTimeFormatOptions> = {
    short: { ...(p.weekday ? { weekday: "short" } : {}), month: "short", day: "numeric" },
    long: { ...(p.weekday ? { weekday: "long" } : {}), month: "long", day: "numeric", year: "numeric" },
    numeric: { ...(p.weekday ? { weekday: "short" } : {}), day: "2-digit", month: "2-digit", year: "numeric" },
  };
  const dateStr = p.dateFormat === "none" || now.getTime() === 0 ? "" : fmt.date(now, dateOpts[p.dateFormat]);
  const clock = (
    <button data-popover-toggle aria-label="Calendar and notifications" className={p.clockPos === "center" ? "absolute left-1/2 -translate-x-1/2 rounded-lg px-3 py-1 hover:bg-[var(--oa-hover)]" : "rounded-lg px-2 py-1 hover:bg-[var(--oa-hover)]"} onClick={() => ui.togglePopover("notifications")}>
      {dateStr && <span className="font-medium">{dateStr}</span>}
      <span className={`${dateStr ? "ml-2 " : ""}tabular-nums`}>{now.getTime() > 0 ? fmt.time(now, p.seconds) : ""}</span>
    </button>
  );
  const t = p.tray;
  return (
    <>
      {p.autoHide && <div className="fixed inset-x-0 z-[8001] h-1.5" style={{ [top ? "top" : "bottom"]: 0 }} onPointerEnter={() => reveal(true)} aria-hidden />}
      <div onPointerEnter={() => p.autoHide && reveal(true)} onPointerLeave={() => p.autoHide && reveal(false)}
        className="fixed inset-x-0 z-[8000] flex items-center justify-between px-2 text-[13px] text-[var(--oa-text-primary)]"
        style={{
          height: p.height, [top ? "top" : "bottom"]: 0, background: "var(--oa-panel-bg)", backdropFilter: "blur(var(--oa-panel-blur))", WebkitBackdropFilter: "blur(var(--oa-panel-blur))",
          borderBottom: top ? "1px solid var(--oa-border)" : undefined, borderTop: top ? undefined : "1px solid var(--oa-border)",
          transform: hidden ? `translateY(${top ? "-100%" : "100%"})` : undefined, transition: "transform calc(.22s * var(--oa-dur)) ease",
        }}>
        <div className="flex items-center gap-1">
          <button className="flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-semibold hover:bg-[var(--oa-hover)]" onClick={() => ui.setLauncher(!ui.launcher)} aria-label="Activities">
            <LayoutGrid className="h-4 w-4 text-[var(--oa-accent)]" /> Activities
          </button>
          {p.showAppName && (
            <>
              <span className="mx-1 hidden text-[var(--oa-text-secondary)] sm:inline">|</span>
              {focused ? <PanelApp appId={focused.appId} /> : <span className="hidden text-[var(--oa-text-secondary)] sm:inline">Desktop</span>}
            </>
          )}
          {p.clockPos === "left" && clock}
        </div>

        {p.clockPos === "center" && clock}

        <div className="flex items-center gap-1">
          {t.workspaces && workspaceCount() > 1 && (
            <div className="mr-1 hidden items-center gap-0.5 md:flex" aria-label="Workspaces">
              {Array.from({ length: workspaceCount() }).map((_, i) => (
                <button key={i} aria-label={`Workspace ${i + 1}`} onClick={() => wm.switchWorkspace(i)}
                  className={`h-2 rounded-full transition-all ${wm.workspace === i ? "w-5 bg-[var(--oa-accent)]" : "w-2 bg-[var(--oa-text-secondary)]/40 hover:bg-[var(--oa-text-secondary)]/70"}`} />
              ))}
            </div>
          )}
          {t.agent && running > 0 && (
            <button onClick={() => wm.open("workspace")} className="flex items-center gap-1.5 rounded-lg bg-[var(--oa-accent)]/25 px-2 py-1 text-xs">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--oa-accent)]" /> {running} running
            </button>
          )}
          {t.search && (
            <button className="rounded-lg p-1.5 hover:bg-[var(--oa-hover)]" onClick={() => ui.setPalette(true)} aria-label="Search (Ctrl+K)">
              <Search className="h-4 w-4" />
            </button>
          )}
          <button className="flex items-center gap-2 rounded-lg px-2 py-1 hover:bg-[var(--oa-hover)]" onClick={() => ui.togglePopover("quick")} aria-label="Quick settings" aria-expanded={ui.popover === "quick"} data-popover-toggle>
            {t.agent && <span title={connected ? "Brain connected" : "Brain offline"} className={`h-2 w-2 rounded-full ${connected ? "bg-emerald-400" : "bg-red-500"}`} />}
            {t.voice && <span className={`text-[10px] font-semibold uppercase tracking-wider ${listenerState === "LIVE" ? "text-emerald-400" : "text-[var(--oa-text-secondary)]"}`}>{listenerState === "LIVE" ? "Live" : listenerState === "STANDBY" ? "Voice" : "Mic off"}</span>}
            {t.network && (connected ? <Wifi className="h-4 w-4" /> : <WifiOff className="h-4 w-4 text-red-400" />)}
            {t.volume && <Volume2 className="h-4 w-4" />}
            {t.battery && bat && (
              <span className="flex items-center gap-1 tabular-nums">
                <BatIcon className="h-4 w-4" /> {Math.round(bat.percent)}%
              </span>
            )}
          </button>
          <button className="relative rounded-lg p-1.5 hover:bg-[var(--oa-hover)]" onClick={() => ui.togglePopover("notifications")} aria-label={unread ? `Notifications (${unread} unread)` : "Notifications"} aria-expanded={ui.popover === "notifications"} data-popover-toggle>
            {ui.dnd ? <BellOff className="h-4 w-4 text-[var(--oa-text-secondary)]" /> : <Bell className="h-4 w-4" />}
            {unread > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">{unread > 9 ? "9+" : unread}</span>}
          </button>
          <button className="rounded-lg p-1.5 hover:bg-[var(--oa-hover)]" onClick={() => ui.togglePopover("power")} aria-label="Power" aria-expanded={ui.popover === "power"} data-popover-toggle>
            <Power className="h-4 w-4" />
          </button>
        </div>
      </div>
    </>
  );
}

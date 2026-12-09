"use client";
import { useEffect, useState } from "react";
import { Activity, HardDrive, ListTree, Network, Server } from "lucide-react";
import type { AppProps } from "@/os/types";
import { useWm } from "@/os/wm";
import Performance from "./Performance";
import Processes from "./Processes";
import Services from "./Services";
import { Disks, NetworkTab } from "./Misc";

const TABS = [
  { id: "perf", label: "Performance", icon: Activity },
  { id: "proc", label: "Processes", icon: ListTree },
  { id: "svc", label: "Services", icon: Server },
  { id: "disk", label: "Disks", icon: HardDrive },
  { id: "net", label: "Network", icon: Network },
] as const;
type TabId = (typeof TABS)[number]["id"];

/** accepts the tab ids plus the longer names used by notifications / the agent ("processes", "services", …) */
const ALIAS: Record<string, TabId> = { performance: "perf", processes: "proc", process: "proc", services: "svc", service: "svc", disks: "disk", storage: "disk", network: "net" };
const tabOf = (v: unknown): TabId | undefined => {
  const s = String(v ?? "").toLowerCase();
  return (TABS.find((t) => t.id === s)?.id as TabId | undefined) ?? ALIAS[s];
};

export default function MonitorApp({ win, args }: AppProps) {
  const [tab, setTab] = useState<TabId>(tabOf(args?.tab) ?? "perf");
  // re-opening the (already open) monitor with another tab switches to it
  useEffect(() => { const t = tabOf(args?.tab); if (t) setTab(t); }, [args]);
  const query = typeof args?.q === "string" ? args.q : "";
  useEffect(() => { useWm.getState().setTitle(win.id, `System Monitor — ${TABS.find((t) => t.id === tab)?.label}`); }, [tab, win.id]);
  return (
    <div className="relative flex h-full min-h-0 w-full flex-col" style={{ color: "var(--oa-text-primary)" }}>
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b px-2 py-1.5 [scrollbar-width:none]" style={{ borderColor: "var(--oa-border)" }} role="tablist">
        {TABS.map((t) => {
          const Ico = t.icon;
          const on = t.id === tab;
          return (
            <button key={t.id} role="tab" aria-selected={on} onClick={() => setTab(t.id)}
              className={`flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition-colors ${on ? "bg-white/15 font-medium" : "opacity-70 hover:bg-white/10 hover:opacity-100"}`}
              style={on ? { boxShadow: "inset 0 0 0 1px var(--oa-border)" } : undefined}>
              <Ico size={14} style={on ? { color: "var(--oa-accent)" } : undefined} />{t.label}
            </button>
          );
        })}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {tab === "perf" && <Performance />}
        {tab === "proc" && <Processes visible initialQuery={query} />}
        {tab === "svc" && <Services visible />}
        {tab === "disk" && <Disks />}
        {tab === "net" && <NetworkTab />}
      </div>
    </div>
  );
}

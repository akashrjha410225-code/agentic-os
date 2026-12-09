"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { api } from "@/os/api";
import { APPS, getApp } from "@/os/registry";
import { useUi } from "@/os/ui";
import { useAppearance } from "@/os/appearance";
import { resolveIcon } from "@/os/icons";
import { useWm, workspaceCount } from "@/os/wm";
import { AppIcon } from "./AppIcon";

interface HostApp { name: string; exec: string; category?: string; comment?: string }

export function Launcher() {
  const open = useUi((s) => s.launcher);
  const setLauncher = useUi((s) => s.setLauncher);
  const wm = useWm();
  const ap = useAppearance((s2) => s2.a);
  const lsize = ap.icons.launcherSize;
  const [q, setQ] = useState("");
  const [host, setHost] = useState<HostApp[]>([]);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQ("");
    setTimeout(() => ref.current?.focus(), 30);
    api.get<HostApp[] | { apps: HostApp[] }>("/api/os/apps")
      .catch(() => api.get<HostApp[] | { apps: HostApp[] }>("/api/apps/installed"))
      .then((r) => setHost(Array.isArray(r) ? r : r.apps ?? []))
      .catch(() => setHost([]));
  }, [open]);

  const needle = q.trim().toLowerCase();
  const apps = useMemo(
    () => APPS.filter((a) => !ap.icons.overrides[a.id]?.hidden).filter((a) => !needle || [a.name, resolveIcon(ap, a.id).name, a.category, ...(a.keywords ?? [])].join(" ").toLowerCase().includes(needle)),
    [needle, ap]
  );
  const hostMatches = useMemo(
    () => (needle ? host.filter((h) => h.name.toLowerCase().includes(needle)).slice(0, 24) : host.slice(0, 48)),
    [host, needle]
  );

  if (!open) return null;
  const launch = (id: string) => {
    wm.open(id);
    setLauncher(false);
  };
  const launchHost = (h: HostApp) => {
    api.post("/api/apps/launch", { exec: h.exec }).catch(() => undefined);
    setLauncher(false);
  };
  const first = apps[0];

  return (
    <div className="oa-fade fixed inset-0 z-[8500] overflow-auto bg-[var(--oa-bg-base)]/70 pt-12 backdrop-blur-2xl" onMouseDown={(e) => e.target === e.currentTarget && setLauncher(false)}>
      <div className="mx-auto flex max-w-5xl flex-col gap-6 px-6 pb-28">
        <div className="relative mx-auto w-full max-w-xl">
          <Search className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--oa-text-secondary)]" />
          <input ref={ref} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search apps, or type to launch…"
            onKeyDown={(e) => { if (e.key === "Enter" && first) launch(first.id); if (e.key === "Escape") setLauncher(false); }}
            className="oa-input w-full rounded-2xl py-3 pl-11 text-base" />
        </div>

        {!needle && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {Array.from({ length: workspaceCount() }).map((_, i) => {
              const ws = wm.windows.filter((w) => w.workspace === i);
              const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
              const vh = typeof window !== "undefined" ? window.innerHeight : 900;
              return (
                <button key={i} onClick={() => { wm.switchWorkspace(i); setLauncher(false); }}
                  className={`oa-glass-subtle relative aspect-video overflow-hidden text-left transition hover:scale-[1.03] ${wm.workspace === i ? "ring-2 ring-[var(--oa-accent)]" : ""}`}>
                  <span className="absolute left-2 top-1.5 z-10 text-[10px] font-semibold uppercase tracking-wider text-[var(--oa-text-secondary)]">Workspace {i + 1}</span>
                  {ws.map((w) => {
                    const a = getApp(w.appId);
                    return (
                      <div key={w.id} className="absolute overflow-hidden rounded-[3px] border border-white/25 bg-white/10"
                        style={{ left: `${(w.x / vw) * 100}%`, top: `${(w.y / vh) * 100}%`, width: `${(w.w / vw) * 100}%`, height: `${(w.h / vh) * 100}%`, opacity: w.minimized ? 0.3 : 1 }}
                        onClick={(e) => { e.stopPropagation(); wm.moveToWorkspace(w.id, i); wm.switchWorkspace(i); wm.focus(w.id); setLauncher(false); }}>
                        {a && <span className="m-0.5 inline-flex"><AppIcon appId={a.id} size={12} /></span>}
                      </div>
                    );
                  })}
                </button>
              );
            })}
          </div>
        )}

        <div className="grid grid-cols-3 gap-4 sm:grid-cols-5 md:grid-cols-6">
          {apps.map((a) => (
            <button key={a.id} onClick={() => launch(a.id)} className="group flex flex-col items-center gap-2 rounded-2xl p-3 transition hover:bg-[var(--oa-hover)]">
              <span className="transition group-hover:scale-110"><AppIcon appId={a.id} size={lsize} /></span>
              <span className="max-w-full truncate text-xs font-medium text-[var(--oa-text-primary)]">{resolveIcon(ap, a.id).name}</span>
            </button>
          ))}
        </div>

        {hostMatches.length > 0 && (
          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--oa-text-secondary)]">Installed on this computer</h3>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 md:grid-cols-4">
              {hostMatches.map((h) => (
                <button key={h.name + h.exec} onClick={() => launchHost(h)} className="truncate rounded-xl px-3 py-2 text-left text-sm text-[var(--oa-text-primary)] hover:bg-[var(--oa-hover)]">{h.name}</button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

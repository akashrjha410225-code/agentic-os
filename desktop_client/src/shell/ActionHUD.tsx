"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { MousePointer2, Sparkles } from "lucide-react";
import { useBrain } from "@/os/brain";
import { useOsEvents } from "@/os/events";
import { getApp } from "@/os/registry";
import { useWm } from "@/os/wm";

interface Step { id: number; text: string; at: number }
const LABEL: Record<string, (e: Record<string, unknown>) => string> = {
  open_app: (e) => `Opening ${getApp(String(e.app))?.name ?? e.app}`,
  close_app: (e) => `Closing ${getApp(String(e.app))?.name ?? e.app}`,
  close_focused: () => "Closing the window",
  close_all: () => "Closing all windows",
  minimize_all: () => "Showing the desktop",
  maximize_focused: () => "Maximizing the window",
  minimize_focused: () => "Minimizing the window",
  snap_focused: (e) => `Snapping window ${(e.args as { zone?: string })?.zone ?? ""}`,
  switch_workspace: (e) => `Going to workspace ${Number((e.args as { index?: number })?.index ?? 0) + 1}`,
  switch_workspace_rel: () => "Switching workspace",
  set_theme_mode: (e) => `Switching to ${(e.args as { mode?: string })?.mode} mode`,
  lock: () => "Locking the screen",
  toggle_dnd: () => "Toggling Do Not Disturb",
  open_launcher: () => "Showing your apps",
};

/** Live action theatre: shows what the agent is doing, as it does it, with a ghost cursor flying to the target window. */
export function ActionHUD() {
  const { lastToolEvent, tasks } = useBrain();
  const [steps, setSteps] = useState<Step[]>([]);
  const [cursor, setCursor] = useState<{ id: number; x: number; y: number } | null>(null);
  const seq = useRef(0);
  const enabled = useRef(true);

  useEffect(() => {
    try {
      const p = JSON.parse(localStorage.getItem("agenticos_prefs") || "{}");
      enabled.current = p.show_action_hud !== false;
    } catch { /* ignore */ }
    const onStorage = () => { try { enabled.current = JSON.parse(localStorage.getItem("agenticos_prefs") || "{}").show_action_hud !== false; } catch { /* ignore */ } };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const push = useCallback((text: string) => {
    if (!enabled.current) return;
    const id = ++seq.current;
    setSteps((s) => [...s.slice(-3), { id, text, at: Date.now() }]);
    setTimeout(() => setSteps((s) => s.filter((x) => x.id !== id)), 4200);
  }, []);

  useOsEvents(useCallback((ev) => {
    if (ev.kind !== "ui_command") return;
    const label = LABEL[String(ev.action)]?.(ev as Record<string, unknown>);
    if (label) push(label);
    if (enabled.current && (ev.action === "open_app" || ev.action === "snap_focused")) {
      // fly the ghost cursor to where the window lands
      setTimeout(() => {
        const wm = useWm.getState();
        const win = ev.action === "open_app"
          ? [...wm.windows].reverse().find((w) => w.appId === ev.app)
          : wm.windows.find((w) => w.id === wm.focusedId());
        if (!win) return;
        const id = ++seq.current;
        setCursor({ id, x: win.x + win.w / 2, y: win.y + 20 });
        setTimeout(() => setCursor((c) => (c?.id === id ? null : c)), 1400);
      }, 140);
    }
  }, [push]));

  useEffect(() => { if (lastToolEvent) push(`🔧 ${lastToolEvent.replace("__", " › ")}`); }, [lastToolEvent, push]);

  const working = tasks.some((t) => ["running", "planning", "started", "queued"].includes(String(t.status)));

  return (
    <>
      <div className="pointer-events-none fixed bottom-[104px] left-1/2 z-[8600] flex -translate-x-1/2 flex-col items-center gap-1.5" aria-live="polite">
        <AnimatePresence>
          {steps.map((s) => (
            <motion.div key={s.id} initial={{ opacity: 0, y: 10, scale: 0.95 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -6 }}
              className="flex items-center gap-2 rounded-full border border-[var(--oa-accent)]/40 bg-black/60 px-3.5 py-1.5 text-xs text-slate-100 shadow-lg backdrop-blur-xl">
              <Sparkles className="h-3.5 w-3.5 text-[var(--oa-accent)]" /> {s.text}
            </motion.div>
          ))}
        </AnimatePresence>
        {working && steps.length === 0 && (
          <div className="flex items-center gap-2 rounded-full bg-black/50 px-3 py-1 text-[11px] text-slate-300 backdrop-blur-xl">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--oa-accent)]" /> Agent is working…
          </div>
        )}
      </div>
      <AnimatePresence>
        {cursor && (
          <motion.div key={cursor.id} className="pointer-events-none fixed z-[9700]"
            initial={{ left: window.innerWidth / 2, top: window.innerHeight - 60, opacity: 0, scale: 0.6 }}
            animate={{ left: cursor.x, top: cursor.y, opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 1.4 }}
            transition={{ type: "spring", stiffness: 90, damping: 16 }}>
            <MousePointer2 className="h-6 w-6 fill-[var(--oa-accent)] text-white drop-shadow-[0_0_10px_var(--oa-accent)]" />
            <span className="absolute left-5 top-5 whitespace-nowrap rounded-md bg-[var(--oa-accent)] px-1.5 py-0.5 text-[10px] font-semibold text-white">Agent</span>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

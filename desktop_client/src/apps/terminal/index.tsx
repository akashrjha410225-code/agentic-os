"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Minus, Plus, TerminalSquare, X } from "lucide-react";
import type { AppProps } from "@/os/types";
import { useWm } from "@/os/wm";
import TermPane, { termBaseSize } from "./TermPane";

interface Tab { id: number; title: string; custom: boolean; cwd?: string }
let seq = 1;

export default function TerminalApp({ win, args }: AppProps) {
  const initCwd = typeof args?.cwd === "string" ? (args.cwd as string) : undefined;
  const [tabs, setTabs] = useState<Tab[]>(() => [{ id: seq++, title: "Terminal", custom: false, cwd: initCwd }]);
  const [active, setActive] = useState<number>(() => tabs[0]?.id ?? 0);
  const [font, setFont] = useState(() => termBaseSize());
  const [editing, setEditing] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const lastArgs = useRef(initCwd);

  // reuse of the window with new args.cwd (singleton open) -> new tab
  useEffect(() => {
    if (initCwd && initCwd !== lastArgs.current) {
      lastArgs.current = initCwd;
      addTab(initCwd);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initCwd]);

  useEffect(() => {
    try { const f = Number(localStorage.getItem("oa.term.font")); if (f >= 8 && f <= 32) setFont(f); } catch { /* ignore */ }
  }, []);

  const addTab = useCallback((cwd?: string) => {
    const t: Tab = { id: seq++, title: "Terminal", custom: false, cwd };
    setTabs((ts) => [...ts, t]);
    setActive(t.id);
  }, []);

  const closeTab = useCallback((id: number) => {
    setTabs((ts) => {
      const i = ts.findIndex((t) => t.id === id);
      const next = ts.filter((t) => t.id !== id);
      if (!next.length) {
        setTimeout(() => useWm.getState().close(win.id), 0);
        return ts;
      }
      setActive((a) => (a === id ? next[Math.min(i, next.length - 1)].id : a));
      return next;
    });
  }, [win.id]);

  const zoom = useCallback((d: number) => {
    setFont((f) => {
      const n = d === 0 ? termBaseSize() : Math.max(8, Math.min(32, f + d));
      try { localStorage.setItem("oa.term.font", String(n)); } catch { /* ignore */ }
      return n;
    });
  }, []);

  useEffect(() => {
    const t = tabs.find((x) => x.id === active);
    if (t) useWm.getState().setTitle(win.id, tabs.length > 1 ? `${t.title} (${tabs.length})` : t.title);
  }, [active, tabs, win.id]);

  const onKey = (e: React.KeyboardEvent) => {
    const k = e.key.toLowerCase();
    if (e.ctrlKey && e.shiftKey && k === "t") { e.preventDefault(); addTab(); }
    else if (e.ctrlKey && e.shiftKey && k === "w") { e.preventDefault(); closeTab(active); }
    else if (e.ctrlKey && !e.shiftKey && (k === "=" || k === "+")) { e.preventDefault(); zoom(1); }
    else if (e.ctrlKey && !e.shiftKey && k === "-") { e.preventDefault(); zoom(-1); }
    else if (e.ctrlKey && !e.shiftKey && k === "0") { e.preventDefault(); zoom(0); }
    else if (e.ctrlKey && e.key === "Tab") {
      e.preventDefault();
      const i = tabs.findIndex((t) => t.id === active);
      setActive(tabs[(i + (e.shiftKey ? tabs.length - 1 : 1)) % tabs.length].id);
    }
  };

  return (
    <div ref={rootRef} onKeyDown={onKey} className="oa-term flex h-full min-h-0 w-full flex-col" style={{ background: "var(--oa-sunken)", color: "var(--oa-text-primary)" }}>
      {/* xterm paints the viewport with an opaque copy of theme.background (alpha dropped -> black); let the themed window show through */}
      <style>{".oa-term .xterm-viewport, .oa-term .xterm .xterm-screen { background-color: transparent !important; }"}</style>
      <div className="flex shrink-0 items-center gap-1 border-b px-1.5 pt-1.5" style={{ borderColor: "var(--oa-border)" }} role="tablist" aria-label="Terminal tabs">
        <div className="flex min-w-0 flex-1 items-end gap-0.5 overflow-x-auto [scrollbar-width:none]">
          <AnimatePresence initial={false}>
            {tabs.map((t) => {
              const on = t.id === active;
              return (
                <motion.div
                  key={t.id}
                  layout
                  initial={{ opacity: 0, scale: 0.9 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.9 }}
                  transition={{ duration: 0.12 }}
                  role="tab"
                  aria-selected={on}
                  tabIndex={0}
                  onClick={() => setActive(t.id)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setActive(t.id); }}
                  onDoubleClick={() => setEditing(t.id)}
                  onAuxClick={(e) => { if (e.button === 1) closeTab(t.id); }}
                  className={`group flex h-7 min-w-[90px] max-w-[180px] shrink-0 cursor-default items-center gap-1.5 rounded-t-lg px-2.5 text-xs ${on ? "bg-[var(--oa-hover)]" : "opacity-60 hover:bg-[var(--oa-hover)] hover:opacity-100"}`}
                  style={on ? { boxShadow: "inset 0 -2px 0 var(--oa-accent)" } : undefined}
                >
                  <TerminalSquare size={12} className="shrink-0" />
                  {editing === t.id ? (
                    <input
                      autoFocus
                      defaultValue={t.title}
                      aria-label="Tab name"
                      onClick={(e) => e.stopPropagation()}
                      onBlur={(e) => { const v = e.currentTarget.value.trim(); setTabs((ts) => ts.map((x) => (x.id === t.id ? { ...x, title: v || x.title, custom: !!v || x.custom } : x))); setEditing(null); }}
                      onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") e.currentTarget.blur(); else if (e.key === "Escape") setEditing(null); }}
                      className="w-full min-w-0 rounded bg-[var(--oa-sunken)] px-1 outline-none"
                    />
                  ) : (
                    <span className="min-w-0 flex-1 truncate">{t.title}</span>
                  )}
                  <button
                    onClick={(e) => { e.stopPropagation(); closeTab(t.id); }}
                    aria-label={`Close ${t.title}`}
                    className="grid h-4 w-4 shrink-0 place-items-center rounded opacity-0 hover:bg-[var(--oa-hover-strong)] group-hover:opacity-100 focus-visible:opacity-100"
                  >
                    <X size={11} />
                  </button>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
        <button onClick={() => addTab()} aria-label="New tab (Ctrl+Shift+T)" title="New tab (Ctrl+Shift+T)" className="mb-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg hover:bg-[var(--oa-hover)]"><Plus size={15} /></button>
        <div className="mb-0.5 flex shrink-0 items-center">
          <button onClick={() => zoom(-1)} aria-label="Decrease font size" className="grid h-7 w-6 place-items-center rounded-lg hover:bg-[var(--oa-hover)]"><Minus size={12} /></button>
          <button onClick={() => zoom(0)} aria-label="Reset font size" className="px-1 text-[11px] opacity-70 hover:opacity-100">{font}</button>
          <button onClick={() => zoom(1)} aria-label="Increase font size" className="grid h-7 w-6 place-items-center rounded-lg hover:bg-[var(--oa-hover)]"><Plus size={12} /></button>
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        {tabs.map((t) => (
          <div key={t.id} className="absolute inset-0">
            <TermPane
              active={t.id === active}
              cwd={t.cwd}
              fontSize={font}
              onTitle={(title) => setTabs((ts) => ts.map((x) => (x.id === t.id && !x.custom ? { ...x, title: title.slice(0, 40) } : x)))}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

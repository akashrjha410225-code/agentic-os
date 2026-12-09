"use client";

import React, { useEffect, useState } from "react";
import { Bot } from "lucide-react";
import { useUi } from "@/os/ui";

export function BootSplash({ ready }: { ready: boolean }) {
  const booted = useUi((s) => s.booted);
  const setBooted = useUi((s) => s.setBooted);
  const [pct, setPct] = useState(0);
  const [hide, setHide] = useState(false);

  useEffect(() => {
    const t = setInterval(() => setPct((p) => Math.min(ready ? 100 : 88, p + (ready ? 12 : 4))), 90);
    return () => clearInterval(t);
  }, [ready]);
  useEffect(() => {
    if (pct >= 100) { const t = setTimeout(() => { setHide(true); setBooted(); }, 250); return () => clearTimeout(t); }
  }, [pct, setBooted]);
  // never block the user longer than 4s if the brain is slow/offline
  useEffect(() => { const t = setTimeout(() => { setHide(true); setBooted(); }, 4000); return () => clearTimeout(t); }, [setBooted]);

  if (booted || hide) return null;
  return (
    <div className="fixed inset-0 z-[11000] flex flex-col items-center justify-center gap-8 bg-[#05060d] transition-opacity duration-500" style={{ opacity: pct >= 100 ? 0 : 1 }}>
      <div className="flex h-24 w-24 items-center justify-center rounded-[28px] bg-gradient-to-br from-indigo-500 via-violet-600 to-cyan-500 shadow-[0_0_80px_rgba(99,102,241,.55)]">
        <Bot className="h-12 w-12 text-white" />
      </div>
      <div className="text-center">
        <div className="text-2xl font-semibold tracking-tight">Agentic OS</div>
        <div className="mt-1 text-xs text-slate-500">{pct < 100 ? (ready ? "Starting desktop…" : "Connecting to brain…") : "Welcome"}</div>
      </div>
      <div className="h-1 w-56 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-[var(--oa-accent)] transition-all" style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

"use client";

import React, { useEffect, useState } from "react";
import { Bot, Cpu, HardDrive, MemoryStick, Network } from "lucide-react";
import { useBrain } from "@/os/brain";
import { useSystemStream } from "@/os/events";
import { insets, useAppearance } from "@/os/appearance";
import { useClockFmt, useNow } from "@/os/time";
import { useWm } from "@/os/wm";

function Spark({ data, color }: { data: number[]; color: string }) {
  if (data.length < 2) return <svg className="h-8 w-full" />;
  const max = Math.max(100, ...data);
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * 100},${30 - (v / max) * 28}`).join(" ");
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="h-8 w-full">
      <polyline points={`0,30 ${pts} 100,30`} fill={color} fillOpacity={0.18} stroke="none" />
      <polyline points={pts} fill="none" stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
const fmtRate = (b: number) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB/s` : b > 1e3 ? `${(b / 1e3).toFixed(0)} KB/s` : `${Math.round(b)} B/s`);

/** desktop widgets: greeting + live system + agent activity */
export function Widgets() {
  const { snap, history } = useSystemStream();
  const { tasks, messages, connected } = useBrain();
  const wm = useWm();
  const dk = useAppearance((a) => a.a.desktop);
  const ap = useAppearance((a) => a.a);
  const now = useNow(15000);
  const fmt = useClockFmt();
  const h = fmt.hour(now);
  const greet = h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
  const last = [...messages].reverse().find((m) => m.role === "assistant");
  const recent = tasks.slice(-3).reverse();

  if (!dk.widgets) return null;
  const ready = now.getTime() > 0;
  const ins = insets(ap);
  const pos: React.CSSProperties = {
    ...(dk.position.includes("left") ? { left: ins.left + 20 } : { right: ins.right + 20 }),
    ...(dk.position.includes("top") ? { top: ins.top + 14 } : { bottom: ins.bottom + 14 }),
  };
  const right = dk.position.includes("right");
  return (
    <div className={`pointer-events-none fixed z-[1] hidden w-64 gap-3 lg:flex ${dk.position.includes("top") ? "flex-col" : "flex-col-reverse"} ${right ? "items-end text-right" : ""}`} style={pos}>
      {dk.clock && <div className="pointer-events-auto">
        <div className="text-5xl font-extralight tabular-nums tracking-tight drop-shadow" style={{ color: "rgba(255,255,255,.92)", textShadow: "0 1px 12px rgba(0,0,0,.5)" }}>{ready ? fmt.time(now) : "\u00a0"}</div>
        <div className="mt-1 text-sm" style={{ color: "rgba(255,255,255,.82)", textShadow: "0 1px 8px rgba(0,0,0,.6)" }}>{ready ? `${greet} · ${fmt.date(now, { weekday: "long", month: "long", day: "numeric" })}` : "\u00a0"}</div>
      </div>}
      {dk.system && <button onClick={() => wm.open("monitor")} className="oa-glass-subtle pointer-events-auto w-full space-y-2 p-3 text-left transition hover:bg-[var(--oa-hover)]">
        <div className="flex items-center justify-between text-xs text-[var(--oa-text-secondary)]"><span className="flex items-center gap-1.5"><Cpu className="h-3.5 w-3.5 text-emerald-400" /> CPU</span><span className="tabular-nums">{snap ? `${snap.cpu.percent.toFixed(0)}%` : "—"}</span></div>
        <Spark data={history.map((s) => s.cpu.percent)} color="#34d399" />
        <div className="flex items-center justify-between text-xs text-[var(--oa-text-secondary)]"><span className="flex items-center gap-1.5"><MemoryStick className="h-3.5 w-3.5 text-sky-400" /> Memory</span><span className="tabular-nums">{snap ? `${snap.mem.percent.toFixed(0)}%` : "—"}</span></div>
        <Spark data={history.map((s) => s.mem.percent)} color="#38bdf8" />
        <div className="flex items-center justify-between text-xs text-[var(--oa-text-secondary)]">
          <span className="flex items-center gap-1.5"><Network className="h-3.5 w-3.5" /> ↓{snap ? fmtRate(snap.net.rx_bps) : "—"} ↑{snap ? fmtRate(snap.net.tx_bps) : "—"}</span>
          <span className="flex items-center gap-1.5"><HardDrive className="h-3.5 w-3.5" />{snap?.disk.partitions[0] ? `${snap.disk.partitions[0].percent.toFixed(0)}%` : "—"}</span>
        </div>
      </button>}
      {dk.agent && <button onClick={() => wm.open("agent")} className="oa-glass-subtle pointer-events-auto w-full space-y-1.5 p-3 text-left transition hover:bg-[var(--oa-hover)]">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--oa-text-primary)]"><Bot className="h-3.5 w-3.5 text-[var(--oa-accent)]" /> Agent <span className={`ml-auto h-2 w-2 rounded-full ${connected ? "bg-emerald-400" : "bg-red-500"}`} /></div>
        {recent.length === 0 && !last && <div className="text-xs text-[var(--oa-text-secondary)]">Idle. Press <kbd className="rounded bg-white/10 px-1">Ctrl</kbd>+<kbd className="rounded bg-white/10 px-1">K</kbd> and ask me anything.</div>}
        {recent.map((t) => (
          <div key={t.task_id} className="flex items-center gap-2 text-xs text-[var(--oa-text-secondary)]">
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${t.status === "completed" ? "bg-emerald-400" : t.status === "aborted" ? "bg-red-400" : "animate-pulse bg-amber-400"}`} />
            <span className="truncate">{t.prompt || (typeof t.result === "string" && t.result ? t.result : t.status === "completed" ? "Task finished" : "Working…")}</span>
          </div>
        ))}
        {last && recent.length === 0 && <div className="line-clamp-3 text-xs text-[var(--oa-text-secondary)]">{last.content}</div>}
      </button>}
    </div>
  );
}

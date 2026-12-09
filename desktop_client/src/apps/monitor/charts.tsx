"use client";
import { useId } from "react";

export interface Series { data: number[]; color: string; label?: string }

/** Crisp SVG area/line chart. All series share the y scale. `max` fixes the scale (e.g. 100 for percent). */
export function AreaChart({ series, max, height = 80, points = 60, fill = true }: { series: Series[]; max?: number; height?: number; points?: number; fill?: boolean }) {
  const id = useId().replace(/:/g, "");
  const W = 300;
  const H = 100;
  const peak = max ?? Math.max(1, ...series.flatMap((s) => s.data.slice(-points))) * 1.15;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block w-full" style={{ height }} role="img" aria-hidden>
      {[0.25, 0.5, 0.75].map((f) => (
        <line key={f} x1={0} x2={W} y1={H * f} y2={H * f} stroke="currentColor" strokeOpacity={0.08} strokeWidth={1} vectorEffect="non-scaling-stroke" />
      ))}
      {series.map((s, si) => {
        const d = s.data.slice(-points);
        if (d.length < 2) return null;
        const step = W / (points - 1);
        const off = (points - d.length) * step;
        const pts = d.map((v, i) => `${(off + i * step).toFixed(1)},${(H - Math.min(1, Math.max(0, v / peak)) * (H - 2) - 1).toFixed(1)}`);
        const line = pts.join(" ");
        return (
          <g key={si}>
            <defs>
              <linearGradient id={`${id}-${si}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={s.color} stopOpacity={0.4} />
                <stop offset="100%" stopColor={s.color} stopOpacity={0} />
              </linearGradient>
            </defs>
            {fill && <polygon points={`${off},${H} ${line} ${off + (d.length - 1) * step},${H}`} fill={`url(#${id}-${si})`} />}
            <polyline points={line} fill="none" stroke={s.color} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </g>
        );
      })}
    </svg>
  );
}

export function Bar({ percent, color = "var(--oa-accent)", height = 6 }: { percent: number; color?: string; height?: number }) {
  const p = Math.max(0, Math.min(100, percent || 0));
  const c = p > 90 ? "#f87171" : p > 75 ? "#fbbf24" : color;
  return (
    <div className="w-full overflow-hidden rounded-full" style={{ height, background: "rgba(255,255,255,0.08)" }} role="progressbar" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${p}%`, background: c }} />
    </div>
  );
}

export function Card({ title, right, children, className = "" }: { title: string; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`oa-glass-subtle flex min-w-0 flex-col gap-2 p-3 ${className}`} style={{ borderRadius: 14, boxShadow: "none" }}>
      <header className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider opacity-60">{title}</h3>
        <div className="text-xs font-medium tabular-nums">{right}</div>
      </header>
      {children}
    </section>
  );
}

"use client";
import React from "react";
import { cx, inputCls, Segmented, Switch } from "../_ui";

export function Section({ title, desc, children }: { title: string; desc?: string; children: React.ReactNode }) {
  return (
    <section className="mb-5">
      <h2 className="text-lg font-semibold">{title}</h2>
      {desc && <p className="mb-3 text-xs text-[var(--oa-text-secondary)]">{desc}</p>}
      <div className={desc ? "" : "mt-3"}>{children}</div>
    </section>
  );
}
export function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cx("oa-glass-subtle mb-3 divide-y divide-[var(--oa-border)] overflow-hidden", className)}>{children}</div>;
}
export function Row({ label, hint, children, stack }: { label: React.ReactNode; hint?: React.ReactNode; children?: React.ReactNode; stack?: boolean }) {
  return (
    <div className={cx("flex gap-3 px-3.5 py-2.5", stack ? "flex-col" : "items-center justify-between")}>
      <div className="min-w-0">
        <div className="text-sm">{label}</div>
        {hint && <div className="text-[11px] text-[var(--oa-text-secondary)]">{hint}</div>}
      </div>
      {children !== undefined && <div className={cx("shrink-0", stack && "w-full")}>{children}</div>}
    </div>
  );
}
export function Slider({ value, onChange, onCommit, min = 0, max = 100, step = 1, label, disabled, suffix }: { value: number; onChange: (v: number) => void; onCommit?: (v: number) => void; min?: number; max?: number; step?: number; label: string; disabled?: boolean; suffix?: string }) {
  return (
    <div className="flex w-full items-center gap-2">
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        onMouseUp={(e) => onCommit?.(Number((e.target as HTMLInputElement).value))}
        onTouchEnd={(e) => onCommit?.(Number((e.target as HTMLInputElement).value))}
        onKeyUp={(e) => onCommit?.(Number((e.target as HTMLInputElement).value))}
        className="h-1.5 w-full min-w-[120px] cursor-pointer appearance-none rounded-full bg-white/20 accent-[var(--oa-accent)] disabled:opacity-50" />
      <span className="w-12 text-right font-mono text-xs tabular-nums text-[var(--oa-text-secondary)]">{Number.isInteger(value) ? value : value.toFixed(2)}{suffix}</span>
    </div>
  );
}
export function Unavailable({ what }: { what: string }) {
  return <div className="oa-glass-subtle p-4 text-sm text-[var(--oa-text-secondary)]">{what} isn&apos;t available on this system (the required tool or service wasn&apos;t found).</div>;
}
export function Signal({ pct }: { pct: number }) {
  const n = pct >= 75 ? 4 : pct >= 50 ? 3 : pct >= 25 ? 2 : 1;
  return (
    <span className="flex h-4 items-end gap-[2px]" aria-label={`Signal ${pct}%`}>
      {[1, 2, 3, 4].map((i) => <span key={i} className={cx("w-[3px] rounded-sm", i <= n ? "bg-[var(--oa-text-primary)]" : "bg-white/20")} style={{ height: 4 + i * 3 }} />)}
    </span>
  );
}

export function Sub({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-1.5 mt-4 text-xs font-semibold uppercase tracking-wide text-[var(--oa-text-secondary)] first:mt-0">{children}</h3>;
}
export function ToggleRow({ label, hint, checked, onChange }: { label: React.ReactNode; hint?: React.ReactNode; checked: boolean; onChange: (v: boolean) => void }) {
  return <Row label={label} hint={hint}><Switch checked={checked} onChange={onChange} label={typeof label === "string" ? label : "toggle"} /></Row>;
}
export function SliderRow({ label, hint, value, onChange, min, max, step, suffix, onReset }: { label: string; hint?: React.ReactNode; value: number; onChange: (v: number) => void; min: number; max: number; step?: number; suffix?: string; onReset?: () => void }) {
  return (
    <Row label={<span className="flex items-center gap-2">{label}{onReset && <button type="button" onClick={onReset} className="text-[10px] text-[var(--oa-accent)] hover:underline">auto</button>}</span>} hint={hint} stack>
      <Slider label={label} min={min} max={max} step={step} value={value} onChange={onChange} suffix={suffix} />
    </Row>
  );
}
export function SelectRow<T extends string | number>({ label, hint, value, options, onChange }: { label: React.ReactNode; hint?: React.ReactNode; value: T; options: { id: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <Row label={label} hint={hint}>
      <select aria-label={typeof label === "string" ? label : "select"} value={String(value)} onChange={(e) => { const o = options.find((x) => String(x.id) === e.target.value); if (o) onChange(o.id); }} className={cx(inputCls, "max-w-[14rem]")}>
        {options.map((o) => <option key={String(o.id)} value={String(o.id)}>{o.label}</option>)}
      </select>
    </Row>
  );
}
export function SegRow<T extends string>({ label, hint, value, options, onChange }: { label: string; hint?: React.ReactNode; value: T; options: { id: T; label: React.ReactNode }[]; onChange: (v: T) => void }) {
  return <Row label={label} hint={hint}><Segmented label={label} value={value} options={options} onChange={onChange} /></Row>;
}
export function ColorField({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <label className="flex items-center gap-1.5 text-[11px] text-[var(--oa-text-secondary)]">
      <input type="color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : "#000000"} onChange={(e) => onChange(e.target.value)} aria-label={label} className="h-7 w-9 cursor-pointer rounded border border-[var(--oa-border)] bg-transparent p-0" />
      <span className="font-mono">{value}</span>
    </label>
  );
}
export function PageHead({ title, desc, onReset }: { title: string; desc?: string; onReset?: () => void }) {
  return (
    <div className="mb-3 flex items-start justify-between gap-3">
      <div><h2 className="text-lg font-semibold">{title}</h2>{desc && <p className="text-xs text-[var(--oa-text-secondary)]">{desc}</p>}</div>
      {onReset && <button type="button" onClick={onReset} className="shrink-0 rounded-lg border border-[var(--oa-border)] px-2.5 py-1 text-xs hover:bg-[var(--oa-hover)]">Reset page</button>}
    </div>
  );
}

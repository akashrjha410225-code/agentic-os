"use client";
/** Small shared UI kit for the productivity/system apps (local to src/apps). */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, X } from "lucide-react";
import { api, ApiError } from "@/os/api";

export const cx = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join(" ");

export const inputCls =
  "w-full rounded-lg border border-[var(--oa-border)] bg-black/25 px-2.5 py-1.5 text-sm text-[var(--oa-text-primary)] placeholder:text-[var(--oa-text-secondary)]/70 outline-none transition focus:border-[var(--oa-accent)] focus:ring-1 focus:ring-[var(--oa-accent)]";

export const btnCls = {
  primary:
    "inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--oa-accent)] px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:brightness-110 active:scale-[0.97] disabled:opacity-50 disabled:pointer-events-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--oa-accent)]",
  ghost:
    "inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--oa-border)] bg-white/5 px-3 py-1.5 text-xs font-medium text-[var(--oa-text-primary)] transition hover:bg-white/10 active:scale-[0.97] disabled:opacity-50 disabled:pointer-events-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--oa-accent)]",
  danger:
    "inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25 active:scale-[0.97] disabled:opacity-50 disabled:pointer-events-none",
  icon: "inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--oa-text-secondary)] transition hover:bg-white/10 hover:text-[var(--oa-text-primary)] active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]",
};

export function errMsg(e: unknown): string {
  if (e instanceof ApiError) return `${e.message} (${e.status})`;
  if (e instanceof Error) return e.message === "Failed to fetch" ? "Cannot reach the brain (offline?)" : e.message;
  return String(e);
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx("h-4 w-4 animate-spin text-[var(--oa-text-secondary)]", className)} aria-label="Loading" />;
}

export function Empty({ icon, title, hint, action }: { icon?: React.ReactNode; title: string; hint?: string; action?: React.ReactNode }) {
  return (
    <div className="flex h-full min-h-[120px] flex-col items-center justify-center gap-1.5 p-6 text-center">
      {icon && <div className="mb-1 text-[var(--oa-text-secondary)] opacity-70">{icon}</div>}
      <div className="text-sm font-medium text-[var(--oa-text-primary)]">{title}</div>
      {hint && <div className="max-w-xs text-xs text-[var(--oa-text-secondary)]">{hint}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="m-3 flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="min-w-0 flex-1 break-words">{error}</div>
      {onRetry && (
        <button type="button" onClick={onRetry} className="shrink-0 rounded-md bg-white/10 px-2 py-0.5 font-medium hover:bg-white/20">
          Retry
        </button>
      )}
    </div>
  );
}

/** GET helper with loading/error/refresh and optional polling. */
export function useGet<T>(path: string | null, opts: { poll?: number } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(!!path);
  const seq = useRef(0);
  const load = useCallback(
    async (silent = false) => {
      if (!path) return;
      const id = ++seq.current;
      if (!silent) setLoading(true);
      try {
        const d = await api.get<T>(path);
        if (id === seq.current) {
          setData(d);
          setError("");
        }
      } catch (e) {
        if (id === seq.current) setError(errMsg(e));
      } finally {
        if (id === seq.current) setLoading(false);
      }
    },
    [path]
  );
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!opts.poll || !path) return;
    const t = setInterval(() => void load(true), opts.poll);
    return () => clearInterval(t);
  }, [opts.poll, load, path]);
  return { data, setData, error, loading, reload: load };
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        "relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--oa-accent)]",
        checked ? "bg-[var(--oa-accent)]" : "bg-white/20"
      )}
    >
      <span className={cx("absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all", checked ? "left-[18px]" : "left-0.5")} />
    </button>
  );
}

export function Modal({ open, onClose, title, children, width = "max-w-sm" }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; width?: string }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), onClose());
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/50 p-3 backdrop-blur-[2px]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className={cx("oa-glass max-h-full w-full overflow-auto p-4", width)} style={{ background: "var(--oa-bg-elevated)" }}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold">{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className={btnCls.icon}>
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: React.ReactNode }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex rounded-lg border border-[var(--oa-border)] bg-black/20 p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="tab"
          aria-selected={value === o.id}
          onClick={() => onChange(o.id)}
          className={cx(
            "rounded-md px-2.5 py-1 text-xs font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]",
            value === o.id ? "bg-[var(--oa-accent)] text-white shadow-sm" : "text-[var(--oa-text-secondary)] hover:text-[var(--oa-text-primary)]"
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function useLocalState<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
  const [v, setV] = useState<T>(initial);
  const loaded = useRef(false);
  useEffect(() => {
    try {
      const s = localStorage.getItem(key);
      if (s) setV(JSON.parse(s) as T);
    } catch {
      /* ignore */
    }
    loaded.current = true;
  }, [key]);
  useEffect(() => {
    if (!loaded.current) return;
    try {
      localStorage.setItem(key, JSON.stringify(v));
    } catch {
      /* ignore */
    }
  }, [key, v]);
  return [v, setV];
}

export const pad = (n: number) => String(n).padStart(2, "0");

/** Accept `[...]` or `{key:[...]}` (first array-valued key among `keys`). */
export function asList<T = any>(d: unknown, ...keys: string[]): T[] {
  if (Array.isArray(d)) return d as T[];
  if (d && typeof d === "object") {
    for (const k of keys) {
      const v = (d as Record<string, unknown>)[k];
      if (Array.isArray(v)) return v as T[];
    }
    for (const v of Object.values(d as Record<string, unknown>)) if (Array.isArray(v)) return v as T[];
  }
  return [];
}

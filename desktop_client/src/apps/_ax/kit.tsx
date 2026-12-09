"use client";
/** Tiny theme-safe UI helpers shared by the wave-2 utility apps (all colours come from --oa-* variables). */
import React from "react";

export const cx = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join(" ");
const focus = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--oa-accent)]";

export const btn = {
  base: cx("inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--oa-border)] bg-[var(--oa-hover)] px-2.5 py-1.5 text-xs font-medium text-[var(--oa-text-primary)] transition hover:bg-[var(--oa-hover-strong)] active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45", focus),
  primary: cx("inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--oa-accent)] px-3 py-1.5 text-xs font-semibold text-[var(--oa-accent-text)] shadow-sm transition hover:brightness-110 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45", focus),
  danger: cx("inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--oa-danger)]/50 bg-[var(--oa-danger)]/15 px-2.5 py-1.5 text-xs font-semibold text-[var(--oa-danger)] transition hover:bg-[var(--oa-danger)]/25 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45", focus),
  icon: cx("inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--oa-text-secondary)] transition hover:bg-[var(--oa-hover)] hover:text-[var(--oa-text-primary)] active:scale-95 disabled:pointer-events-none disabled:opacity-40", focus),
};
export const input = cx("w-full rounded-lg border border-[var(--oa-border)] bg-[var(--oa-sunken)] px-2.5 py-1.5 text-sm text-[var(--oa-text-primary)] placeholder:text-[var(--oa-text-secondary)] outline-none transition focus:border-[var(--oa-accent)] focus:ring-1 focus:ring-[var(--oa-accent)]");
export const card = "rounded-xl border border-[var(--oa-border)] bg-[var(--oa-hover)]";
export const muted = "text-[var(--oa-text-secondary)]";

export function IconBtn({ label, onClick, children, disabled, active, className }: { label: string; onClick?: (e: React.MouseEvent) => void; children: React.ReactNode; disabled?: boolean; active?: boolean; className?: string }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} aria-pressed={active}
      className={cx(btn.icon, active && "bg-[var(--oa-accent)]/20 text-[var(--oa-accent)]", className)}>
      {children}
    </button>
  );
}

export function Confirm({ open, title, body, ok, danger = true, onOk, onCancel }: { open: boolean; title: string; body: string; ok: string; danger?: boolean; onOk: () => void; onCancel: () => void }) {
  React.useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), onCancel());
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [open, onCancel]);
  if (!open) return null;
  return (
    <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/50 p-4" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div role="alertdialog" aria-modal="true" aria-label={title} className="w-full max-w-sm rounded-xl border border-[var(--oa-border)] p-4 shadow-2xl" style={{ background: "var(--oa-bg-elevated)" }}>
        <div className="text-sm font-semibold">{title}</div>
        <div className={cx("mt-1 break-words text-xs", muted)}>{body}</div>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className={btn.base} onClick={onCancel}>Cancel</button>
          <button type="button" autoFocus className={danger ? btn.danger : btn.primary} onClick={onOk}>{ok}</button>
        </div>
      </div>
    </div>
  );
}

export function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded border border-[var(--oa-border)] bg-[var(--oa-sunken)] px-1 py-0.5 font-mono text-[10px] text-[var(--oa-text-secondary)]">{children}</kbd>;
}

/** read a Blob as a base64 string (no data: prefix) */
export function blobToBase64(b: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(",", 2)[1] ?? "");
    r.onerror = () => rej(r.error);
    r.readAsDataURL(b);
  });
}
export function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(r.error);
    r.readAsDataURL(b);
  });
}
export const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};
export function timeAgo(t: string | number): string {
  const ms = typeof t === "number" ? t * 1000 : Date.parse(t);
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
/** download a blob via an <a download> */
export function saveBlob(b: Blob, name: string) {
  const u = URL.createObjectURL(b);
  const a = document.createElement("a");
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 2000);
}

/* ---- shared file helpers (backend path rules apply; ~ is expanded server side) ---- */
import { api } from "@/os/api";
export async function ensureDir(path: string) {
  try { await api.post("/api/os/fs/mkdir", { path }); } catch { /* exists or parent missing: upload reports real errors */ }
}
/** ~/A/B -> ensures each level */
export async function ensureDirs(path: string) {
  const parts = path.replace(/^~\/?/, "").split("/").filter(Boolean);
  let cur = path.startsWith("~") ? "~" : "";
  for (const p of parts) { cur = `${cur}/${p}`; await ensureDir(cur); }
}
export async function saveBlobToDir(dir: string, blob: Blob, name: string): Promise<string> {
  await ensureDirs(dir);
  const r = await api.upload("/api/os/fs/upload", dir, new File([blob], name, { type: blob.type }));
  return r.path as string;
}
export async function notifyOpen(title: string, body: string, app: string, openApp: string, path: string, label: string, appName = "Capture") {
  try {
    await api.post("/api/os/notifications", { title, body, app: appName, level: "success", actions: [{ label, action: "open_app", args: { app: openApp, args: { path } } }] });
  } catch { /* toast fallback handled by callers */ }
  void app;
}

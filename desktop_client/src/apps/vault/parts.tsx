"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, RefreshCw } from "lucide-react";
import { errMsg } from "../_ui";
import { btnCls, cx, Segmented, Spinner } from "../_ui";
import { LockedError, vreq } from "./api";
import { toast } from "@/os/toast";

const COLORS = ["#ef4444", "#f97316", "#eab308", "#22c55e", "#10b981"];

export function StrengthMeter({ score, label, hints }: { score: number; label: string; hints?: string[] }) {
  return (
    <div aria-live="polite">
      <div className="flex gap-1" role="img" aria-label={`Password strength: ${label}`}>
        {[0, 1, 2, 3, 4].map((i) => (
          <span key={i} className="h-1.5 flex-1 rounded-full" style={{ background: i <= score && label !== "empty" ? COLORS[score] : "var(--oa-border)" }} />
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-[var(--oa-text-secondary)]">
        <span className="capitalize">{label === "empty" ? "" : label}</span>
        <span className="truncate pl-2">{hints?.[0] ?? ""}</span>
      </div>
    </div>
  );
}

/** debounced server-side strength check */
export function useStrength(pw: string) {
  const [s, setS] = useState<{ score: number; label: string; hints: string[] }>({ score: 0, label: "empty", hints: [] });
  useEffect(() => {
    if (!pw) return setS({ score: 0, label: "empty", hints: [] });
    const t = setTimeout(() => {
      vreq("POST", "/api/os/vault/strength", { password: pw }, false).then(setS).catch(() => undefined);
    }, 200);
    return () => clearTimeout(t);
  }, [pw]);
  return s;
}

export function Generator({ onUse }: { onUse?: (pw: string) => void }) {
  const [mode, setMode] = useState<"random" | "passphrase">("random");
  const [length, setLength] = useState(20);
  const [words, setWords] = useState(5);
  const [symbols, setSymbols] = useState(true);
  const [digits, setDigits] = useState(true);
  const [upper, setUpper] = useState(true);
  const [out, setOut] = useState<{ password: string; strength: { score: number; label: string; hints: string[] } } | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const gen = useCallback(async () => {
    setBusy(true);
    try {
      setOut(await vreq("POST", "/api/os/vault/generate", { length, words, symbols, digits, upper, passphrase: mode === "passphrase" }, false));
      setErr("");
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }, [length, words, symbols, digits, upper, mode]);
  useEffect(() => {
    void gen();
  }, [gen]);
  const Chk = ({ v, set, label }: { v: boolean; set: (b: boolean) => void; label: string }) => (
    <label className="flex cursor-pointer items-center gap-1.5 text-xs">
      <input type="checkbox" checked={v} onChange={(e) => set(e.target.checked)} className="accent-[var(--oa-accent)]" /> {label}
    </label>
  );
  return (
    <div className="space-y-3">
      <Segmented label="Generator mode" value={mode} onChange={setMode} options={[{ id: "random", label: "Random" }, { id: "passphrase", label: "Passphrase" }]} />
      <div className="flex items-center gap-2">
        <output aria-label="Generated password" className="min-h-[2.25rem] flex-1 break-all rounded-lg border border-[var(--oa-border)] bg-[var(--oa-sunken)] px-2.5 py-1.5 font-mono text-sm">
          {busy && !out ? <Spinner /> : out?.password}
        </output>
        <button type="button" className={btnCls.icon} aria-label="Regenerate" onClick={() => void gen()}><RefreshCw className={cx("h-4 w-4", busy && "animate-spin")} /></button>
      </div>
      {out && <StrengthMeter {...out.strength} />}
      {mode === "random" ? (
        <>
          <label className="block text-xs">
            <span className="flex justify-between"><span>Length</span><span className="tabular-nums">{length}</span></span>
            <input type="range" min={8} max={64} value={length} onChange={(e) => setLength(+e.target.value)} className="w-full accent-[var(--oa-accent)]" />
          </label>
          <div className="flex flex-wrap gap-x-4 gap-y-1"><Chk v={upper} set={setUpper} label="A-Z" /><Chk v={digits} set={setDigits} label="0-9" /><Chk v={symbols} set={setSymbols} label="Symbols" /></div>
        </>
      ) : (
        <label className="block text-xs">
          <span className="flex justify-between"><span>Words</span><span className="tabular-nums">{words}</span></span>
          <input type="range" min={3} max={10} value={words} onChange={(e) => setWords(+e.target.value)} className="w-full accent-[var(--oa-accent)]" />
        </label>
      )}
      {err && <div role="alert" className="text-xs text-rose-400">{err}</div>}
      <div className="flex gap-2">
        {onUse && <button type="button" className={btnCls.primary} disabled={!out} onClick={() => out && onUse(out.password)}><Check className="h-3.5 w-3.5" /> Use this password</button>}
        <CopyBtn text={out?.password ?? ""} label="password" />
      </div>
    </div>
  );
}

/* ---------- clipboard with auto-clear ---------- */
let clipTimer: ReturnType<typeof setInterval> | null = null;
const clipListeners = new Set<(n: number) => void>();
export function useClipCountdown() {
  const [n, setN] = useState(0);
  useEffect(() => {
    clipListeners.add(setN);
    return () => {
      clipListeners.delete(setN);
    };
  }, []);
  return n;
}
export async function copySecret(text: string, label: string, clearAfter = 30) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    toast("Copy failed", "The browser blocked clipboard access.", "error");
    return;
  }
  toast(`${label} copied`, `Clipboard clears in ${clearAfter}s`, "success");
  if (clipTimer) clearInterval(clipTimer);
  let left = clearAfter;
  clipListeners.forEach((l) => l(left));
  clipTimer = setInterval(() => {
    left -= 1;
    clipListeners.forEach((l) => l(left));
    if (left <= 0) {
      if (clipTimer) clearInterval(clipTimer);
      clipTimer = null;
      void navigator.clipboard.writeText("").catch(() => undefined);
      clipListeners.forEach((l) => l(0));
    }
  }, 1000);
}

export function CopyBtn({ text, label, plain }: { text: string; label: string; plain?: boolean }) {
  return (
    <button type="button" disabled={!text} className={btnCls.ghost} aria-label={`Copy ${label}`} onClick={() => void (plain ? navigator.clipboard.writeText(text).then(() => toast(`${label} copied`)).catch(() => undefined) : copySecret(text, label))}>
      <Copy className="h-3.5 w-3.5" /> Copy
    </button>
  );
}

export function TotpRing({ id, onLocked }: { id: string; onLocked: () => void }) {
  const [d, setD] = useState<{ code: string; remaining: number; period: number } | null>(null);
  const [err, setErr] = useState("");
  const [left, setLeft] = useState(0);
  const load = useCallback(async () => {
    try {
      const r = await vreq("GET", `/api/os/vault/items/${id}/totp`);
      setD(r);
      setLeft(r.remaining);
      setErr("");
    } catch (e: any) {
      if (e instanceof LockedError) return onLocked();
      setErr(errMsg(e));
    }
  }, [id, onLocked]);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    setD(null);
    void load();
  }, [load]);
  useEffect(() => {
    const t = setInterval(() => setLeft((l) => (l <= 1 ? (void loadRef.current(), 0) : l - 1)), 1000);
    return () => clearInterval(t);
  }, []);
  if (err) return <div role="alert" className="text-xs text-rose-400">{err}</div>;
  if (!d) return <Spinner />;
  const r = 15, c = 2 * Math.PI * r, frac = left / d.period;
  const spaced = d.code.length === 6 ? `${d.code.slice(0, 3)} ${d.code.slice(3)}` : d.code;
  return (
    <div className="flex items-center gap-3">
      <svg width="40" height="40" viewBox="0 0 40 40" role="img" aria-label={`Code expires in ${left} seconds`}>
        <circle cx="20" cy="20" r={r} fill="none" stroke="var(--oa-border)" strokeWidth="4" />
        <circle cx="20" cy="20" r={r} fill="none" stroke={left <= 5 ? "#ef4444" : "var(--oa-accent)"} strokeWidth="4" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - frac)} transform="rotate(-90 20 20)" style={{ transition: "stroke-dashoffset 1s linear" }} />
        <text x="20" y="24" textAnchor="middle" fontSize="11" fontWeight="600" fill="currentColor">{left}</text>
      </svg>
      <span className="font-mono text-xl font-semibold tracking-widest" aria-live="off">{spaced}</span>
      <CopyBtn text={d.code} label="One-time code" />
    </div>
  );
}

export const Field = ({ label, children, htmlFor }: { label: string; children: React.ReactNode; htmlFor?: string }) => (
  <label htmlFor={htmlFor} className="block text-xs font-medium text-[var(--oa-text-secondary)]">
    <span className="mb-1 block">{label}</span>
    {children}
  </label>
);

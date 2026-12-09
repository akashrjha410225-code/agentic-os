"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Delete, LockKeyhole } from "lucide-react";
import { api, ApiError } from "@/os/api";
import { usePrefs } from "@/os/prefs";
import { useUi } from "@/os/ui";
import { useAppearance } from "@/os/appearance";
import { useClockFmt } from "@/os/time";
import { Avatar } from "./Avatar";
import { useNotifications } from "./notifications";
import { Wallpaper } from "./Wallpaper";

export function LockScreen() {
  const locked = useUi((s) => s.locked);
  const unlock = useUi((s) => s.unlock);
  const name = usePrefs((s) => s.prefs.user_name) || "User";
  const avatar = usePrefs((s) => s.prefs.avatar);
  const showContent = useAppearance((s) => s.a.privacy.lockNotifContent);
  const allNotes = useNotifications((s) => s.items);
  const notes = React.useMemo(() => allNotes.filter((n) => !n.read && !n.dismissed), [allNotes]);
  const fmt = useClockFmt();
  const [pinSet, setPinSet] = useState<boolean | null>(null);
  const [pin, setPin] = useState("");
  const [err, setErr] = useState("");
  const [now, setNow] = useState(() => new Date());
  const [shake, setShake] = useState(false);
  const busy = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!locked) return;
    setPin(""); setErr("");
    // nothing behind the lock screen may keep keyboard focus (typed PIN digits must not land in an app)
    (document.activeElement as HTMLElement | null)?.blur?.();
    setTimeout(() => rootRef.current?.focus({ preventScroll: true }), 0);
    api.get<{ pin_set: boolean }>("/api/os/auth/status").then((r) => setPinSet(r.pin_set)).catch(() => setPinSet(false));
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, [locked]);

  const submit = useCallback(async (value: string) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const r = await api.post<{ ok: boolean }>("/api/os/auth/verify", { pin: value });
      if (r.ok) unlock(); else throw new Error("Incorrect PIN");
    } catch (e: any) {
      setErr(e instanceof ApiError && e.status === 429 ? "Too many attempts. Wait a minute and try again."
        : e instanceof ApiError || e?.message === "Incorrect PIN" ? "Incorrect PIN"
        : "Can't reach the brain to check your PIN. Make sure it is running, then try again.");
      setShake(true); setTimeout(() => setShake(false), 400); setPin("");
    } finally { busy.current = false; }
  }, [unlock]);

  useEffect(() => {
    if (!locked) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab") return; // let keyboard users move between the keypad buttons
      // swallow everything else so shortcuts/apps behind the lock never see it
      e.preventDefault(); e.stopPropagation();
      if (pinSet === false) { if (e.key === "Enter" || e.key === " ") unlock(); return; }
      if (/^\d$/.test(e.key)) { setErr(""); setPin((p) => (p.length < 12 ? p + e.key : p)); }
      else if (e.key === "Backspace") setPin((p) => p.slice(0, -1));
      else if (e.key === "Escape") { setPin(""); setErr(""); }
      else if (e.key === "Enter") setPin((p) => { if (p.length >= 4) submit(p); return p; });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [locked, pinSet, submit, unlock]);

  if (!locked) return null;
  return (
    <div ref={rootRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Lock screen" className="oa-lock fixed inset-0 z-[10000] outline-none flex flex-col items-center justify-between gap-4 overflow-y-auto py-6 text-center text-white [@media(min-height:760px)]:py-16" onClick={() => pinSet === false && unlock()}>
      <Wallpaper lock />
      <div className="absolute inset-0 backdrop-blur-xl" />
      <div className="relative">
        <div className="text-7xl font-extralight tabular-nums tracking-tight [@media(max-height:700px)]:text-5xl">{fmt.time(now)}</div>
        <div className="mt-2 text-lg text-slate-200">{fmt.date(now, { weekday: "long", month: "long", day: "numeric" })}</div>
      </div>
      <div className="relative flex flex-col items-center gap-4 [@media(max-height:700px)]:gap-2">
        {notes.length > 0 && (
          <div className="oa-glass-subtle mb-2 w-72 space-y-1 p-3 text-left text-xs" aria-label="Notifications">
            {showContent
              ? notes.slice(0, 3).map((n) => <div key={n.id}><div className="truncate font-medium">{n.title}</div>{n.body && <div className="truncate text-[var(--oa-text-secondary)]">{n.body}</div>}</div>)
              : <div className="text-[var(--oa-text-secondary)]">{notes.length} new notification{notes.length > 1 ? "s" : ""}</div>}
          </div>
        )}
        <span className="[@media(max-height:700px)]:hidden"><Avatar value={avatar} size={80} /></span>
        <div className="text-xl font-medium">{name}</div>
        {pinSet === false ? (
          <button className="oa-btn oa-btn-primary px-6 py-2.5 text-sm" onClick={unlock}>Click or press Enter to unlock</button>
        ) : (
          <>
            <div className={`flex h-4 items-center gap-2 ${shake ? "animate-[oa-shake_.4s]" : ""}`} role="status" aria-label={`PIN: ${pin.length} digit${pin.length === 1 ? "" : "s"} entered`}>
              {Array.from({ length: Math.max(4, pin.length) }).map((_, i) => <span key={i} className={`h-3 w-3 rounded-full border border-white/50 ${i < pin.length ? "bg-white" : ""}`} />)}
            </div>
            <div className="min-h-4 max-w-xs text-xs text-red-300" role="alert">{err || (pin.length === 0 ? <span className="text-white/70">Enter your PIN</span> : null)}</div>
            <div className="grid grid-cols-3 gap-3">
              {["1","2","3","4","5","6","7","8","9","","0","⌫"].map((k, i) => k === "" ? <span key={i} /> : (
                <button key={i} aria-label={k === "⌫" ? "Backspace" : k} onClick={() => k === "⌫" ? setPin((p) => p.slice(0, -1)) : setPin((p) => (p.length < 12 ? p + k : p))}
                  className="flex h-14 w-14 items-center justify-center rounded-full bg-white/10 [@media(max-height:700px)]:h-11 [@media(max-height:700px)]:w-11 text-lg transition hover:bg-white/20 active:scale-95">{k === "⌫" ? <Delete className="h-5 w-5" /> : k}</button>
              ))}
            </div>
            <button className="oa-btn oa-btn-primary flex items-center gap-2 px-6 py-2 disabled:cursor-not-allowed disabled:opacity-50" disabled={pin.length < 4} onClick={() => submit(pin)}><LockKeyhole className="h-4 w-4" /> Unlock</button>
          </>
        )}
      </div>
      <div className="relative text-xs text-slate-400">Agentic OS · locked</div>
      <style>{`@keyframes oa-shake{0%,100%{transform:translateX(0)}20%,60%{transform:translateX(-8px)}40%,80%{transform:translateX(8px)}}`}</style>
    </div>
  );
}

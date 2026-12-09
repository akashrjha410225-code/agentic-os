"use client";
import { useEffect, useRef } from "react";
import { api } from "@/os/api";
import { useWm } from "@/os/wm";

/**
 * Reports which app window has focus to the brain (Screen Time). Renders nothing.
 * Mount once inside the Shell. The brain discards reports unless the user turned on `activity_tracking`,
 * so this is safe to leave mounted. Focus changes are debounced (600 ms); a heartbeat every 60 s keeps long
 * sessions counted; reports pause while the tab is hidden.
 */
export default function ActivityReporter() {
  const last = useRef<string | null | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const send = (app: string | null) => {
      if (typeof document !== "undefined" && document.hidden) app = null;
      void api.post("/api/os/activity/focus", { app }).catch(() => undefined);
    };
    const current = (): string | null => {
      const s = useWm.getState();
      const id = s.focusedId();
      return id ? s.windows.find((w) => w.id === id)?.appId ?? null : null;
    };
    const check = () => {
      const app = current();
      if (app === last.current) return;
      last.current = app;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => send(last.current ?? null), 600);
    };
    const unsub = useWm.subscribe(check);
    const beat = setInterval(() => send(current()), 60_000);
    const vis = () => send(current());
    document.addEventListener("visibilitychange", vis);
    check();
    return () => {
      unsub();
      clearInterval(beat);
      document.removeEventListener("visibilitychange", vis);
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);
  return null;
}

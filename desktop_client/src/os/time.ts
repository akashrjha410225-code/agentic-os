"use client";
import { useEffect, useState } from "react";
import { useAppearance } from "./appearance";

export interface ClockOpts { seconds?: boolean }

/** resolved IANA zone (undefined = browser default) */
export function useTz(): string | undefined {
  const tz = useAppearance((s) => s.a.datetime.timezone);
  return tz && tz !== "auto" ? tz : undefined;
}
export function hour12Of(h: "auto" | "12" | "24"): boolean | undefined {
  return h === "auto" ? undefined : h === "12";
}
export function fmtTimeA(d: Date, hour12: "auto" | "12" | "24", tz?: string, seconds = false) {
  try {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hour12: hour12Of(hour12), timeZone: tz });
  } catch {
    return d.toLocaleTimeString();
  }
}
export function fmtDateA(d: Date, o: Intl.DateTimeFormatOptions, tz?: string) {
  try {
    return d.toLocaleDateString(undefined, { ...o, timeZone: tz });
  } catch {
    return d.toLocaleDateString();
  }
}
/** ticking Date honoring the configured timezone/12-24h via helper functions */
export function useNow(intervalMs = 1000): Date {
  const [now, setNow] = useState<Date>(() => new Date(0));
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}
export function useClockFmt() {
  const hour12 = useAppearance((s) => s.a.datetime.hour12);
  const tz = useTz();
  return {
    time: (d: Date, seconds = false) => fmtTimeA(d, hour12, tz, seconds),
    date: (d: Date, o: Intl.DateTimeFormatOptions) => fmtDateA(d, o, tz),
    hour: (d: Date) => {
      try { return Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: false, timeZone: tz }).format(d)) % 24; } catch { return d.getHours(); }
    },
  };
}

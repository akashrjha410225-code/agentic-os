"use client";
import { useAppearance } from "@/os/appearance";
import { findTheme } from "./compute";

const LAST_DARK = "agenticos_last_dark_theme";

export function currentMode(): "dark" | "light" {
  const a = useAppearance.getState().a;
  return findTheme(a, a.theme.id).mode;
}
/** switch between light and dark themes (turns auto-schedule off); remembers the last dark theme */
export function setThemeMode(mode: "dark" | "light") {
  const root = document.documentElement;
  root.classList.add("oa-theme-fade");
  setTimeout(() => root.classList.remove("oa-theme-fade"), 450);
  const st = useAppearance.getState();
  const a = st.a;
  const cur = findTheme(a, a.theme.id);
  if (cur.mode === mode && a.theme.schedule.mode === "off") return;
  let id: string;
  if (mode === "light") {
    if (cur.mode === "dark") { try { localStorage.setItem(LAST_DARK, cur.id); } catch { /* ignore */ } }
    id = a.theme.schedule.lightId && findTheme(a, a.theme.schedule.lightId).mode === "light" ? a.theme.schedule.lightId : "light";
  } else {
    let last = "aurora_glass";
    try { last = localStorage.getItem(LAST_DARK) || last; } catch { /* ignore */ }
    id = findTheme(a, last).mode === "dark" ? last : "aurora_glass";
  }
  st.update("theme", { id, schedule: { ...a.theme.schedule, mode: "off" } });
}

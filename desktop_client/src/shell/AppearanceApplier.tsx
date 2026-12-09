"use client";

import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { insets, useAppearance } from "@/os/appearance";
import { useUi } from "@/os/ui";
import { useWm } from "@/os/wm";
import { compute } from "@/theme/compute";

export const CSS_CACHE_KEY = "agenticos_css_cache";

function useMedia(q: string) {
  const [v, setV] = useState(false);
  useEffect(() => {
    const m = window.matchMedia(q);
    setV(m.matches);
    const h = () => setV(m.matches);
    m.addEventListener("change", h);
    return () => m.removeEventListener("change", h);
  }, [q]);
  return v;
}

/** Writes appearance -> CSS variables / data attributes on <html>. Render once inside the Shell. */
export function AppearanceApplier() {
  const a = useAppearance((s) => s.a);
  const hydrate = useAppearance((s) => s.hydrate);
  const prefersDark = useMedia("(prefers-color-scheme: dark)");
  const reduceMotion = useMedia("(prefers-reduced-motion: reduce)");
  const [minute, setMinute] = useState(0);
  useLayoutEffect(() => { hydrate(); }, [hydrate]);
  useEffect(() => {
    if (a.theme.schedule.mode !== "schedule") return;
    const t = setInterval(() => setMinute((m) => m + 1), 30_000);
    return () => clearInterval(t);
  }, [a.theme.schedule.mode]);

  const c = useMemo(
    () => compute(a, { prefersDark, prefersReduceMotion: reduceMotion }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [a, prefersDark, reduceMotion, minute]
  );

  useLayoutEffect(() => {
    const root = document.documentElement;
    for (const [k, v] of Object.entries(c.vars)) root.style.setProperty(k, v);
    if (!c.vars["--oa-cursor"]) { root.style.removeProperty("--oa-cursor"); root.style.removeProperty("--oa-cursor-hand"); }
    for (const [k, v] of Object.entries(c.attrs)) { if (v) root.setAttribute(k, v); else root.removeAttribute(k); }
    root.style.fontSize = `${c.fontSize}px`;
    root.style.colorScheme = c.attrs["data-mode"];
    root.lang = a.region.language.split("-")[0] || "en";
    try { localStorage.setItem(CSS_CACHE_KEY, JSON.stringify({ vars: c.vars, attrs: c.attrs, fs: c.fontSize })); } catch { /* ignore */ }
  }, [c, a.region.language]);

  // dock/panel/workspace geometry changed -> keep maximized/snapped windows inside the work area
  const geo = JSON.stringify([insets(a), a.windows.workspaces]);
  useEffect(() => { useWm.getState().relayout(); }, [geo]);
  useEffect(() => {
    const h = () => useWm.getState().relayout();
    window.addEventListener("resize", h);
    return () => window.removeEventListener("resize", h);
  }, []);

  // persisted DND <-> ui store
  const hydrated = useAppearance((s) => s.hydrated);
  useEffect(() => { if (hydrated) useUi.setState({ dnd: a.notifications.dnd }); }, [hydrated, a.notifications.dnd]);

  return <NoiseLayer />;
}

function NoiseLayer() {
  const n = useAppearance((s) => s.a.theme.noise);
  if (n <= 0) return null;
  const svg = "<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .55 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>";
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-[12000] mix-blend-overlay"
      style={{ opacity: n / 100, backgroundImage: `url("data:image/svg+xml;utf8,${svg}")` }} />
  );
}

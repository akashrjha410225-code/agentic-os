"use client";

/**
 * Legacy compatibility layer. The real source of truth is `useAppearance` (src/os/appearance.ts) and the
 * CSS variables are written by <AppearanceApplier/>. This keeps the old `useTheme()` API working for
 * src/components/*.
 */
import React, { createContext, useContext, useMemo, useState } from "react";
import { useAppearance } from "@/os/appearance";
import { AppearanceSettings, DEFAULT_APPEARANCE, THEME_PRESETS, ThemeId, ThemePreset } from "./presets";

interface ThemeContextValue {
  settings: AppearanceSettings;
  activeTheme: ThemePreset;
  updateSettings: (patch: Partial<AppearanceSettings>) => void;
  resetDefaults: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const a = useAppearance((s) => s.a);
  const [extra, setExtra] = useState({ layoutId: DEFAULT_APPEARANCE.layoutId, showTelemetry: DEFAULT_APPEARANCE.showTelemetry });
  const themeId = (a.theme.id in THEME_PRESETS ? a.theme.id : "aurora_glass") as ThemeId;
  const value = useMemo<ThemeContextValue>(() => {
    const settings: AppearanceSettings = {
      themeId, layoutId: extra.layoutId, accentOverride: a.theme.accent ?? THEME_PRESETS[themeId].tokens.accent,
      blurIntensity: a.theme.blur, cornerRadius: a.theme.radius, density: a.theme.density, showTelemetry: extra.showTelemetry,
    };
    return {
      settings,
      activeTheme: THEME_PRESETS[themeId],
      updateSettings: (p) => {
        const st = useAppearance.getState();
        const t: Partial<typeof a.theme> = {};
        if (p.themeId) { t.id = p.themeId; t.accent = null; }
        if (p.accentOverride) t.accent = p.accentOverride;
        if (p.blurIntensity !== undefined) t.blur = p.blurIntensity;
        if (p.cornerRadius !== undefined) t.radius = p.cornerRadius;
        if (p.density) t.density = p.density;
        if (Object.keys(t).length) st.update("theme", t);
        setExtra((e) => ({ layoutId: p.layoutId ?? e.layoutId, showTelemetry: p.showTelemetry ?? e.showTelemetry }));
      },
      resetDefaults: () => useAppearance.getState().resetGroup("theme"),
    };
  }, [a, themeId, extra]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside ThemeProvider");
  return ctx;
}

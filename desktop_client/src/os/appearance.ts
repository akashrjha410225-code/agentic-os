"use client";

/**
 * Central appearance store. Everything customisable in the shell lives here.
 * - persisted to localStorage (`agenticos_appearance_v1`) and mirrored into usePrefs key `appearance` (backend)
 * - shallow/deep-merge safe: unknown or wrongly-typed saved values fall back to defaults
 * - applied by <AppearanceApplier/> (src/shell/AppearanceApplier.tsx) as CSS vars on <html>
 */
import { create } from "zustand";
import { usePrefs } from "./prefs";
import type { ThemeDef } from "@/theme/themes";

export const APPEARANCE_VERSION = 1;
export const LS_KEY = "agenticos_appearance_v1";

export type IconStyle = "gradient" | "flat" | "outline" | "glass" | "mono" | "glyph";
export type IconShape = "squircle" | "circle" | "rounded" | "square" | "hex";
export type Edge = "top" | "bottom" | "left" | "right";
export interface IconOverride {
  tint?: { from: string; to: string };
  /** "lucide:Name" | "emoji:🙂" | "img:/abs/path" */
  glyph?: string;
  name?: string;
  hidden?: boolean;
}
export interface WallpaperPrefLike {
  type: "gradient" | "aurora" | "image" | "solid" | "slideshow";
  id?: string;
  path?: string;
  color?: string;
  folder?: string;
  /** minutes */
  interval?: number;
}

export interface Appearance {
  v: number;
  icons: {
    style: IconStyle; shape: IconShape; dockSize: number; launcherSize: number; stroke: number; glow: boolean;
    pack: string; overrides: Record<string, IconOverride>;
  };
  dock: {
    position: Edge; magnify: boolean; magnifyStrength: number; autoHide: boolean;
    indicator: "dot" | "underline" | "glow" | "none"; labels: "hover" | "always" | "never";
    showLauncher: boolean; opacity: number | null; spacing: number; radius: number;
  };
  panel: {
    position: "top" | "bottom"; height: number; opacity: number | null; blur: number; autoHide: boolean;
    clockPos: "center" | "left"; dateFormat: "short" | "long" | "numeric" | "none"; weekday: boolean; seconds: boolean;
    showAppName: boolean;
    tray: { network: boolean; volume: boolean; battery: boolean; voice: boolean; workspaces: boolean; agent: boolean; search: boolean };
  };
  datetime: { hour12: "auto" | "12" | "24"; timezone: string };
  windows: {
    buttons: "modern" | "mac" | "windows" | "minimal"; titleHeight: number; radius: number | null; shadow: number; border: boolean;
    opacity: number | null; blur: number | null; animations: boolean; speed: number; focusFollowsMouse: boolean;
    snapEnabled: boolean; snapSensitivity: number; doubleClick: "maximize" | "shade" | "none";
    sizing: "default" | "large" | "maximized"; remember: boolean; workspaces: number; edgeResistance: number;
  };
  theme: {
    id: string; accent: string | null; custom: Record<string, ThemeDef>;
    schedule: { mode: "off" | "system" | "schedule"; lightId: string; darkId: string; from: string; to: string };
    blur: number; radius: number; glass: number; noise: number; density: "comfortable" | "compact";
  };
  fonts: {
    ui: string; size: number; line: "tight" | "normal" | "relaxed"; mono: string; monoSize: number; editorSize: number;
  };
  pointer: { style: "default" | "arrow" | "dot" | "cross"; size: number; scrollbars: "thin" | "classic" | "accent" | "hidden" };
  wallpaper: {
    fit: "cover" | "contain" | "tile" | "center"; blur: number; dim: number;
    lockMode: "same" | "custom"; lock: WallpaperPrefLike;
  };
  desktop: {
    widgets: boolean; clock: boolean; system: boolean; agent: boolean;
    position: "top-left" | "top-right" | "bottom-left" | "bottom-right";
    menu: boolean; menuItems: Record<string, boolean>;
  };
  sounds: { enabled: boolean; volume: number; events: Record<string, boolean> };
  a11y: {
    largeText: boolean; highContrast: boolean; motion: "system" | "reduce" | "full"; reduceTransparency: boolean;
    focusRing: "normal" | "strong"; keyHints: boolean; stickyKeys: boolean;
  };
  shortcuts: Record<string, string[]>;
  notifications: {
    dnd: boolean; schedule: { enabled: boolean; from: string; to: string }; mutedApps: string[];
    toastSec: number; toastPos: "top-right" | "top-left" | "bottom-right" | "bottom-left"; history: number;
  };
  startup: { apps: string[] };
  region: { language: string; units: "metric" | "imperial"; firstDay: number };
  privacy: { lockOnSuspend: boolean; lockNotifContent: boolean };
  agent: {
    wakeWord: string; voiceAtStart: boolean; speechRate: number; voiceName: string; showActionHud: boolean;
    autonomy: "default" | "accept-writes" | "autonomous"; speakReplies: boolean;
  };
}

export const DEFAULT_APPEARANCE: Appearance = {
  v: APPEARANCE_VERSION,
  icons: { style: "gradient", shape: "squircle", dockSize: 48, launcherSize: 64, stroke: 2, glow: false, pack: "aurora", overrides: {} },
  dock: { position: "bottom", magnify: false, magnifyStrength: 60, autoHide: false, indicator: "dot", labels: "hover", showLauncher: true, opacity: null, spacing: 6, radius: 22 },
  panel: {
    position: "top", height: 36, opacity: null, blur: 24, autoHide: false, clockPos: "center", dateFormat: "short", weekday: true,
    seconds: false, showAppName: true,
    tray: { network: true, volume: true, battery: true, voice: true, workspaces: true, agent: true, search: true },
  },
  datetime: { hour12: "auto", timezone: "auto" },
  windows: {
    buttons: "modern", titleHeight: 40, radius: null, shadow: 100, border: true, opacity: null, blur: null, animations: true, speed: 1,
    focusFollowsMouse: false, snapEnabled: true, snapSensitivity: 14, doubleClick: "maximize", sizing: "default", remember: false,
    workspaces: 4, edgeResistance: 0,
  },
  theme: {
    id: "aurora_glass", accent: null, custom: {},
    schedule: { mode: "off", lightId: "light", darkId: "aurora_glass", from: "07:00", to: "19:00" },
    blur: 12, radius: 18, glass: 100, noise: 0, density: "comfortable",
  },
  fonts: { ui: "system", size: 16, line: "normal", mono: "default", monoSize: 13, editorSize: 14 },
  pointer: { style: "default", size: 1, scrollbars: "thin" },
  wallpaper: { fit: "cover", blur: 0, dim: 0, lockMode: "same", lock: { type: "gradient", id: "midnight" } },
  desktop: {
    widgets: true, clock: true, system: true, agent: true, position: "top-left", menu: true,
    menuItems: { ask: true, terminal: true, note: true, files: true, wallpaper: true, activities: true, settings: true, lock: true },
  },
  sounds: { enabled: false, volume: 50, events: { open: true, close: true, notify: true, lock: true, error: true } },
  a11y: { largeText: false, highContrast: false, motion: "system", reduceTransparency: false, focusRing: "normal", keyHints: false, stickyKeys: false },
  shortcuts: {},
  notifications: { dnd: false, schedule: { enabled: false, from: "22:00", to: "07:00" }, mutedApps: [], toastSec: 6, toastPos: "top-right", history: 100 },
  startup: { apps: [] },
  region: { language: "en-US", units: "metric", firstDay: 0 },
  privacy: { lockOnSuspend: false, lockNotifContent: false },
  agent: { wakeWord: "hey agent", voiceAtStart: false, speechRate: 1, voiceName: "", showActionHud: true, autonomy: "default", speakReplies: false },
};

type Plain = Record<string, unknown>;
const isObj = (v: unknown): v is Plain => !!v && typeof v === "object" && !Array.isArray(v);

/** merge `saved` over `def`; wrongly typed values are dropped, record-like groups keep extra keys */
export function mergeDefaults<T>(def: T, saved: unknown): T {
  if (!isObj(def) || !isObj(saved)) return def;
  const out: Plain = { ...def };
  for (const k of Object.keys(saved)) {
    const d = (def as Plain)[k];
    const s = saved[k];
    if (d === undefined) {
      // unknown key: only keep inside record-like (empty-default) objects
      if (Object.keys(def as Plain).length === 0 || k in (def as Plain)) out[k] = s;
      continue;
    }
    if (isObj(d)) {
      if (isObj(s)) out[k] = mergeDefaults(d, s);
    } else if (d === null) {
      if (s === null || typeof s === "number" || typeof s === "string") out[k] = s;
    } else if (Array.isArray(d)) {
      if (Array.isArray(s)) out[k] = s;
    } else if (typeof s === typeof d) out[k] = s;
  }
  return out as T;
}
/** record-like groups where arbitrary keys are legal */
function mergeAppearance(saved: unknown): Appearance {
  const m = mergeDefaults(DEFAULT_APPEARANCE, saved);
  if (isObj(saved)) {
    const s = saved as Partial<Appearance>;
    if (isObj(s.icons?.overrides)) m.icons.overrides = s.icons!.overrides;
    if (isObj(s.theme?.custom)) m.theme.custom = s.theme!.custom;
    if (isObj(s.shortcuts)) m.shortcuts = s.shortcuts;
    if (isObj(s.sounds?.events)) m.sounds.events = { ...m.sounds.events, ...s.sounds!.events };
    if (isObj(s.desktop?.menuItems)) m.desktop.menuItems = { ...m.desktop.menuItems, ...s.desktop!.menuItems };
  }
  m.v = APPEARANCE_VERSION;
  return m;
}

type Group = Exclude<keyof Appearance, "v">;
interface Store {
  a: Appearance;
  hydrated: boolean;
  hydrate: () => void;
  update: <K extends Group>(k: K, patch: Partial<Appearance[K]>) => void;
  replace: (next: Appearance) => void;
  resetGroup: (k: Group) => void;
  reset: () => void;
  exportJson: () => string;
  importJson: (json: string) => { ok: boolean; error?: string };
}

let writingFromStore = false;
function persist(a: Appearance) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(a)); } catch { /* ignore */ }
  writingFromStore = true;
  usePrefs.getState().set({ appearance: a as unknown as Record<string, unknown> });
  writingFromStore = false;
}

export const useAppearance = create<Store>((set, get) => ({
  a: DEFAULT_APPEARANCE,
  hydrated: false,
  hydrate: () => {
    if (get().hydrated) return;
    let a = DEFAULT_APPEARANCE;
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw) a = mergeAppearance(JSON.parse(raw));
    } catch { /* ignore */ }
    set({ a, hydrated: true });
  },
  update: (k, patch) => {
    const a = { ...get().a, [k]: { ...(get().a[k] as object), ...(patch as object) } } as Appearance;
    set({ a, hydrated: true });
    persist(a);
  },
  replace: (next) => {
    const a = mergeAppearance(next);
    set({ a, hydrated: true });
    persist(a);
  },
  resetGroup: (k) => {
    const a = { ...get().a, [k]: DEFAULT_APPEARANCE[k] } as Appearance;
    set({ a });
    persist(a);
  },
  reset: () => {
    set({ a: DEFAULT_APPEARANCE });
    persist(DEFAULT_APPEARANCE);
  },
  exportJson: () => JSON.stringify({ kind: "agenticos-appearance", version: APPEARANCE_VERSION, appearance: get().a }, null, 2),
  importJson: (json) => {
    try {
      const p = JSON.parse(json);
      const src = isObj(p) && isObj(p.appearance) ? p.appearance : p;
      if (!isObj(src)) return { ok: false, error: "Not an appearance object" };
      get().replace(mergeAppearance(src));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "Invalid JSON" };
    }
  },
}));

// backend prefs arrive after boot: adopt `prefs.appearance` once (backend is the cross-device source of truth)
usePrefs.subscribe((s, prev) => {
  if (writingFromStore) return;
  if (s.loaded && !prev.loaded && isObj(s.prefs.appearance)) {
    const a = mergeAppearance(s.prefs.appearance);
    if (JSON.stringify(a) !== JSON.stringify(useAppearance.getState().a)) {
      useAppearance.setState({ a, hydrated: true });
      try { localStorage.setItem(LS_KEY, JSON.stringify(a)); } catch { /* ignore */ }
    }
  }
});

/** non-hook accessor for imperative code (wm, sounds, shortcuts) */
export const appearance = () => useAppearance.getState().a;

/* ------------------------- derived layout metrics (shared by wm + shell) ------------------------- */
export const DOCK_MARGIN = 12;
export function dockThickness(a: Appearance = appearance()): number {
  const pad = 16 + 8; // padding + indicator row
  const label = a.dock.labels === "always" && (a.dock.position === "bottom" || a.dock.position === "top") ? 14 : 0;
  return a.icons.dockSize + pad + label;
}
export interface Insets { top: number; bottom: number; left: number; right: number }
/** space permanently reserved by panel and dock (auto-hide reserves nothing) */
export function insets(a: Appearance = appearance()): Insets {
  const i = { top: 0, bottom: 0, left: 0, right: 0 };
  if (!a.panel.autoHide) i[a.panel.position] += a.panel.height;
  if (!a.dock.autoHide) {
    // the whole dock (icons + padding + indicator + border) plus its margin and a small gap, so maximized/snapped
    // windows end just above it instead of sliding 12px underneath
    i[a.dock.position] += dockThickness(a) + 2 + DOCK_MARGIN + 4;
  }
  return i;
}

"use client";

import { create } from "zustand";
import type { SnapZone, WindowState } from "./types";
import { getApp } from "./registry";
import { appearance, insets } from "./appearance";
import { playSound } from "./sounds";

/** number of workspaces (appearance.windows.workspaces) */
export const workspaceCount = () => Math.max(1, Math.min(9, appearance().windows.workspaces));
/** panel thickness (0 when the panel is auto-hidden) */
export const panelH = () => (appearance().panel.autoHide ? 0 : appearance().panel.height);
/** y coordinate windows may not go above (top inset) */
export const topLimit = () => insets().top;
const STORE_KEY = "agenticos_wm_v2";
const POS_KEY = "agenticos_win_pos";

export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function workArea(): Area {
  const vw = typeof window === "undefined" ? 1440 : window.innerWidth;
  const vh = typeof window === "undefined" ? 900 : window.innerHeight;
  const i = insets();
  return { x: i.left, y: i.top, w: vw - i.left - i.right, h: vh - i.top - i.bottom };
}

export function snapRect(zone: SnapZone, a: Area = workArea()): Area {
  const hw = Math.floor(a.w / 2);
  const hh = Math.floor(a.h / 2);
  switch (zone) {
    case "left":
      return { x: a.x, y: a.y, w: hw, h: a.h };
    case "right":
      return { x: a.x + hw, y: a.y, w: a.w - hw, h: a.h };
    case "top-left":
      return { x: a.x, y: a.y, w: hw, h: hh };
    case "top-right":
      return { x: a.x + hw, y: a.y, w: a.w - hw, h: hh };
    case "bottom-left":
      return { x: a.x, y: a.y + hh, w: hw, h: a.h - hh };
    case "bottom-right":
      return { x: a.x + hw, y: a.y + hh, w: a.w - hw, h: a.h - hh };
  }
}

interface WmStore {
  windows: WindowState[];
  workspace: number;
  zCounter: number;
  overview: boolean;
  open: (appId: string, args?: Record<string, unknown>) => string | null;
  close: (id: string) => void;
  closeApp: (appId: string) => void;
  focus: (id: string) => void;
  minimize: (id: string) => void;
  toggleMaximize: (id: string) => void;
  snap: (id: string, zone: SnapZone | null) => void;
  move: (id: string, x: number, y: number) => void;
  setRect: (id: string, r: Partial<Area>) => void;
  setTitle: (id: string, title: string) => void;
  moveToWorkspace: (id: string, ws: number) => void;
  switchWorkspace: (ws: number) => void;
  setOverview: (v: boolean) => void;
  focusedId: () => string | null;
  cycle: (dir: 1 | -1) => void;
  minimizeAll: () => void;
  toggleShade: (id: string) => void;
  relayout: () => void;
}

let uid = 0;
let posTimer: ReturnType<typeof setTimeout> | null = null;
let posCache: Record<string, { x: number; y: number; w: number; h: number }> | null = null;
function loadPos() {
  if (posCache) return posCache;
  try { posCache = JSON.parse(localStorage.getItem(POS_KEY) || "{}"); } catch { posCache = {}; }
  return posCache!;
}
function remember(w: WindowState) {
  if (!appearance().windows.remember || w.maximized || w.snapped) return;
  loadPos()[w.appId] = { x: w.x, y: w.y, w: w.w, h: w.h };
  if (posTimer) clearTimeout(posTimer);
  posTimer = setTimeout(() => { try { localStorage.setItem(POS_KEY, JSON.stringify(posCache)); } catch { /* ignore */ } }, 500);
}
const newId = (appId: string) => `${appId}-${Date.now().toString(36)}-${uid++}`;

let persistTimer: ReturnType<typeof setTimeout> | null = null;
/** debounced persist for high-frequency changes (drag, resize, focus) */
function persistSoon() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => { const s = useWm.getState(); persist(s.windows, s.workspace); }, 400);
}

/** keep a window reachable: title bar inside the work area and at least `keep` px visible horizontally */
export function clampRect<T extends { x: number; y: number; w: number; h: number }>(r: T, a: Area = workArea(), keep = 120): T {
  const w = Math.max(200, Math.min(r.w, a.w));
  const h = Math.max(120, Math.min(r.h, a.h));
  const x = Math.max(a.x - w + keep, Math.min(r.x, a.x + a.w - keep));
  const y = Math.max(a.y, Math.min(r.y, a.y + a.h - 40));
  return { ...r, x, y, w, h };
}

/** fit a floating window completely inside the work area (shrinking it if needed) — used after the screen changes */
export function fitRect<T extends { x: number; y: number; w: number; h: number }>(r: T, a: Area = workArea()): T {
  const w = Math.min(r.w, a.w);
  const h = Math.min(r.h, a.h);
  const x = Math.max(a.x, Math.min(r.x, a.x + a.w - w));
  const y = Math.max(a.y, Math.min(r.y, a.y + a.h - h));
  return { ...r, x, y, w, h };
}

function persist(windows: WindowState[], workspace: number) {
  try {
    localStorage.setItem(
      STORE_KEY,
      JSON.stringify({ workspace, windows: windows.map(({ args: _a, ...w }) => w) })
    );
  } catch {
    /* ignore */
  }
}

export const useWm = create<WmStore>((set, get) => ({
  windows: [],
  workspace: 0,
  zCounter: 10,
  overview: false,

  open: (appId, args) => {
    const app = getApp(appId);
    if (!app) return null;
    const s = get();
    playSound("open");
    if (app.singleton) {
      const ex = s.windows.find((w) => w.appId === appId);
      if (ex) {
        if (args) set({ windows: s.windows.map((w) => (w.id === ex.id ? { ...w, args } : w)) });
        s.moveToWorkspace(ex.id, s.workspace);
        s.focus(ex.id);
        return ex.id;
      }
    }
    const a = workArea();
    const ws = appearance().windows;
    const k = ws.sizing === "large" ? 0.85 : 1;
    let w = Math.min(ws.sizing === "large" ? Math.max(app.defaultSize.w, a.w * k) : app.defaultSize.w, a.w - 24);
    let h = Math.min(ws.sizing === "large" ? Math.max(app.defaultSize.h, a.h * k) : app.defaultSize.h, a.h - 16);
    const n = s.windows.filter((x) => x.workspace === s.workspace).length;
    // new windows cascade from the centre of the work area (keeps clear of the desktop widgets on the left)
    const cx = a.x + Math.round((a.w - w) / 2) - 3.5 * 32;
    const cy = a.y + Math.max(12, Math.round((a.h - h) / 2) - 3.5 * 28);
    let x = Math.max(a.x + 8, Math.min(cx + (n % 8) * 32, a.x + a.w - w - 8));
    let y = Math.max(a.y + 6, Math.min(cy + (n % 8) * 28, a.y + a.h - h - 6));
    if (ws.remember) {
      const m = loadPos()[appId];
      if (m) {
        w = Math.min(m.w, a.w); h = Math.min(m.h, a.h);
        x = Math.max(a.x, Math.min(m.x, a.x + a.w - 80)); y = Math.max(a.y, Math.min(m.y, a.y + a.h - 40));
      }
    }
    const win: WindowState = {
      id: newId(appId),
      appId,
      title: app.name,
      args,
      x,
      y,
      w,
      h,
      z: s.zCounter + 1,
      workspace: s.workspace,
      minimized: false,
      maximized: ws.sizing === "maximized",
      snapped: null,
      ...(ws.sizing === "maximized" ? { restore: { x, y, w, h }, x: a.x, y: a.y, w: a.w, h: a.h } : {}),
    };
    const windows = [...s.windows, win];
    set({ windows, zCounter: s.zCounter + 1, overview: false });
    persist(windows, s.workspace);
    return win.id;
  },

  close: (id) => {
    playSound("close");
    const windows = get().windows.filter((w) => w.id !== id);
    set({ windows });
    persist(windows, get().workspace);
  },
  closeApp: (appId) => {
    const windows = get().windows.filter((w) => w.appId !== appId);
    set({ windows });
    persist(windows, get().workspace);
  },
  focus: (id) => {
    const s = get();
    const z = s.zCounter + 1;
    set({
      zCounter: z,
      windows: s.windows.map((w) => (w.id === id ? { ...w, z, minimized: false } : w)),
    });
    persistSoon();
  },
  minimize: (id) => { set({ windows: get().windows.map((w) => (w.id === id ? { ...w, minimized: true } : w)) }); persistSoon(); },
  toggleMaximize: (id) => {
    const a = workArea();
    const windows = get().windows.map((w) => {
      if (w.id !== id) return w;
      if (w.maximized || w.snapped) {
        const r = w.restore ?? { x: w.x, y: w.y, w: Math.min(w.w, a.w - 80), h: Math.min(w.h, a.h - 60) };
        return { ...w, ...r, maximized: false, snapped: null, restore: undefined };
      }
      return { ...w, restore: { x: w.x, y: w.y, w: w.w, h: w.h }, ...a, maximized: true };
    });
    set({ windows });
    persist(windows, get().workspace);
  },
  snap: (id, zone) => {
    const windows = get().windows.map((w) => {
      if (w.id !== id) return w;
      if (!zone) return w;
      const r = snapRect(zone);
      return { ...w, restore: w.restore ?? { x: w.x, y: w.y, w: w.w, h: w.h }, ...r, snapped: zone, maximized: false };
    });
    set({ windows });
    persist(windows, get().workspace);
  },
  move: (id, x, y) => {
    const mv = get().windows.find((w) => w.id === id);
    if (mv) remember({ ...mv, x, y });
    set({
      windows: get().windows.map((w) => {
        if (w.id !== id) return w;
        // dragging a maximized/snapped window restores its size
        if ((w.maximized || w.snapped) && w.restore) {
          return { ...w, x, y, w: w.restore.w, h: w.restore.h, maximized: false, snapped: null, restore: undefined };
        }
        return { ...w, x, y };
      }),
    });
    persistSoon();
  },
  setRect: (id, r) => {
    const windows = get().windows.map((w) => (w.id === id ? { ...w, ...r, maximized: false, snapped: null } : w));
    set({ windows });
    const w = windows.find((x) => x.id === id);
    if (w) remember(w);
    persistSoon();
  },
  toggleShade: (id) => { set({ windows: get().windows.map((w) => (w.id === id ? { ...w, shaded: !w.shaded } : w)) }); persistSoon(); },
  relayout: () => {
    const a = workArea();
    const max = workspaceCount() - 1;
    const windows = get().windows.map((w) => {
      const base = w.workspace > max ? { ...w, workspace: max } : w;
      if (base.maximized) return { ...base, ...a };
      if (base.snapped) return { ...base, ...snapRect(base.snapped, a) };
      return fitRect(base, a);
    });
    set({ windows, workspace: Math.min(get().workspace, max) });
  },
  setTitle: (id, title) => set({ windows: get().windows.map((w) => (w.id === id ? { ...w, title } : w)) }),
  moveToWorkspace: (id, ws) => {
    const windows = get().windows.map((w) => (w.id === id ? { ...w, workspace: ws } : w));
    set({ windows });
    persist(windows, get().workspace);
  },
  switchWorkspace: (ws) => {
    const workspace = Math.max(0, Math.min(workspaceCount() - 1, ws));
    set({ workspace, overview: false });
    persist(get().windows, workspace);
  },
  setOverview: (v) => set({ overview: v }),
  focusedId: () => {
    const s = get();
    const vis = s.windows.filter((w) => w.workspace === s.workspace && !w.minimized);
    if (!vis.length) return null;
    return vis.reduce((a, b) => (a.z > b.z ? a : b)).id;
  },
  cycle: (dir) => {
    const s = get();
    const vis = s.windows.filter((w) => w.workspace === s.workspace).sort((a, b) => a.z - b.z);
    if (vis.length < 2) return;
    // dir=1: bring the bottom-most window up; dir=-1: send top to bottom
    if (dir === 1) s.focus(vis[0].id);
    else {
      const top = vis[vis.length - 1];
      set({ windows: s.windows.map((w) => (w.id === top.id ? { ...w, z: vis[0].z - 1 } : w)) });
      s.focus(vis[vis.length - 2].id);
    }
  },
  minimizeAll: () => {
    const s = get();
    set({ windows: s.windows.map((w) => (w.workspace === s.workspace ? { ...w, minimized: true } : w)) });
    persistSoon();
  },
}));

/** restore previous session (called once on boot, after registry is ready) */
export function restoreSession() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return false;
    const { workspace, windows } = JSON.parse(raw) as { workspace: number; windows: WindowState[] };
    const ok = (windows || []).filter((w) => getApp(w.appId));
    if (!ok.length) return false;
    const zMax = Math.max(10, ...ok.map((w) => w.z));
    const max = workspaceCount() - 1;
    useWm.setState({ windows: ok, workspace: Math.max(0, Math.min(max, workspace ?? 0)), zCounter: zMax });
    // the viewport may have shrunk since the session was saved: refit maximized/snapped and pull stray windows back
    useWm.getState().relayout();
    return true;
  } catch {
    return false;
  }
}

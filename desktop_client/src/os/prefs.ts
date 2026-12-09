"use client";

import { create } from "zustand";
import { api } from "./api";

export interface Prefs {
  wallpaper?: { type: "gradient" | "aurora" | "image" | "solid" | "slideshow"; id?: string; path?: string; color?: string; folder?: string; interval?: number };
  avatar?: string;
  default_apps?: Record<string, string>;
  first_day_of_week?: number;
  pulse?: { enabled: boolean; cpu: boolean; memory: boolean; disk: boolean; battery: boolean; services: boolean; calendar: boolean };
  show_action_hud?: boolean;
  dock_pinned?: string[];
  user_name?: string;
  idle_lock_minutes?: number;
  launcher_recent?: string[];
  dnd?: boolean;
  [k: string]: unknown;
}

interface PrefsStore {
  prefs: Prefs;
  loaded: boolean;
  load: () => Promise<void>;
  set: (patch: Prefs) => void;
}

let timer: ReturnType<typeof setTimeout> | null = null;
let pending: Prefs = {};

export const usePrefs = create<PrefsStore>((set, get) => ({
  prefs: {},
  loaded: false,
  load: async () => {
    try {
      const r = await api.get<{ prefs: Prefs }>("/api/os/prefs");
      set({ prefs: { ...r.prefs }, loaded: true });
    } catch {
      try {
        const l = JSON.parse(localStorage.getItem("agenticos_prefs") || "{}");
        set({ prefs: l, loaded: true });
      } catch {
        set({ loaded: true });
      }
    }
  },
  set: (patch) => {
    const prefs = { ...get().prefs, ...patch };
    set({ prefs });
    try {
      localStorage.setItem("agenticos_prefs", JSON.stringify(prefs));
    } catch {
      /* ignore */
    }
    pending = { ...pending, ...patch };
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const body = pending;
      pending = {};
      api.put("/api/os/prefs", { prefs: body }).catch(() => undefined);
    }, 400);
  },
}));

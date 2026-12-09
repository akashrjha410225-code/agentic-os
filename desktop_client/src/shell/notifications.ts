"use client";

import { create } from "zustand";
import { api } from "@/os/api";
import { appearance } from "@/os/appearance";
import type { Notification } from "@/os/types";

interface NStore {
  items: Notification[];
  load: () => Promise<void>;
  add: (n: Notification) => void;
  patch: (id: string, p: Partial<Notification>) => void;
  clear: () => void;
}

export const useNotifications = create<NStore>((set, get) => ({
  items: [],
  load: async () => {
    try {
      const r = await api.get<Notification[] | { notifications: Notification[] }>("/api/os/notifications?limit=100");
      const items = Array.isArray(r) ? r : r.notifications ?? [];
      set({ items: items.slice(0, Math.max(10, appearance().notifications.history)) });
    } catch {
      /* backend offline */
    }
  },
  add: (n) => set({ items: [n, ...get().items.filter((x) => x.id !== n.id)].slice(0, Math.max(10, appearance().notifications.history)) }),
  patch: (id, p) => set({ items: get().items.map((x) => (x.id === id ? { ...x, ...p } : x)) }),
  clear: () => set({ items: [] }),
}));

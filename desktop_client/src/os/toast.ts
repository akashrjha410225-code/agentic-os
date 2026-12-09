"use client";

import { create } from "zustand";
import { api } from "./api";

export interface Toast {
  id: string;
  title: string;
  body?: string;
  level: "info" | "success" | "warning" | "error" | "agent";
}

interface ToastStore {
  toasts: Toast[];
  push: (t: Omit<Toast, "id">, ttl?: number) => void;
  dismiss: (id: string) => void;
}

export const useToasts = create<ToastStore>((set, get) => ({
  toasts: [],
  push: (t, ttl = 5000) => {
    const id = Math.random().toString(36).slice(2);
    set({ toasts: [...get().toasts.slice(-4), { ...t, id }] });
    setTimeout(() => get().dismiss(id), ttl);
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((x) => x.id !== id) }),
}));

/** transient on-screen toast only */
export function toast(title: string, body?: string, level: Toast["level"] = "info") {
  useToasts.getState().push({ title, body, level });
}

/** persistent notification (stored in backend, shows in notification center + toast via os_event) */
export async function notify(title: string, body = "", level: Toast["level"] = "info", app = "system") {
  try {
    await api.post("/api/os/notifications", { title, body, level, app });
  } catch {
    toast(title, body, level);
  }
}

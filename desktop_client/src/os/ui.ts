"use client";

import { create } from "zustand";
import { useAppearance } from "./appearance";
import { playSound } from "./sounds";

export type Popover = "notifications" | "quick" | "power" | null;

interface UiStore {
  palette: boolean;
  launcher: boolean;
  popover: Popover;
  locked: boolean;
  booted: boolean;
  dnd: boolean;
  menu: { x: number; y: number; items: MenuItem[] } | null;
  setPalette: (v: boolean) => void;
  setLauncher: (v: boolean) => void;
  setPopover: (p: Popover) => void;
  togglePopover: (p: Exclude<Popover, null>) => void;
  lock: () => void;
  unlock: () => void;
  setBooted: () => void;
  setDnd: (v: boolean) => void;
  showMenu: (x: number, y: number, items: MenuItem[]) => void;
  hideMenu: () => void;
}

export interface MenuItem {
  label?: string;
  icon?: React.ReactNode;
  onClick?: () => void;
  separator?: boolean;
  danger?: boolean;
  disabled?: boolean;
}

export const useUi = create<UiStore>((set, get) => ({
  palette: false,
  launcher: false,
  popover: null,
  locked: false,
  booted: false,
  dnd: false,
  menu: null,
  setPalette: (palette) => set({ palette, launcher: false, popover: null }),
  setLauncher: (launcher) => set({ launcher, palette: false, popover: null }),
  setPopover: (popover) => set({ popover }),
  togglePopover: (p) => set({ popover: get().popover === p ? null : p }),
  lock: () => { playSound("lock"); set({ locked: true, palette: false, launcher: false, popover: null, menu: null }); },
  unlock: () => { playSound("unlock"); set({ locked: false }); },
  setBooted: () => set({ booted: true }),
  setDnd: (dnd) => { set({ dnd }); useAppearance.getState().update("notifications", { dnd }); },
  showMenu: (x, y, items) => set({ menu: { x, y, items } }),
  hideMenu: () => set({ menu: null }),
}));

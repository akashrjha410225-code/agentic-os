"use client";
import type React from "react";
import { useEffect } from "react";
import { useAppearance } from "@/os/appearance";
import { useUi } from "@/os/ui";

/** style for popovers/toasts so they sit just below (or above) the panel */
export function usePanelOffset(extra = 4): { style: React.CSSProperties; top: boolean; offset: number } {
  const p = useAppearance((s) => s.a.panel);
  const off = (p.autoHide ? 0 : p.height) + extra;
  return { style: p.position === "top" ? { top: off } : { bottom: off }, top: p.position === "top", offset: off };
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * Panel popovers (quick settings, notifications, power): close on outside click, move focus into the
 * popover when it opens, keep Tab inside it, and give focus back to the panel button when it closes.
 * Popovers mark their root with data-popover; the panel buttons that toggle them use data-popover-toggle.
 */
export function usePopoverBehaviour() {
  const popover = useUi((s) => s.popover);
  useEffect(() => {
    if (!popover) return;
    const opener = document.activeElement as HTMLElement | null;
    const root = () => document.querySelector<HTMLElement>("[data-popover]");
    const t = setTimeout(() => root()?.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true }), 30);
    const down = (e: PointerEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("[data-popover],[data-popover-toggle],[role=menu],[role=dialog]")) return;
      useUi.getState().setPopover(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const r = root();
      if (!r) return;
      const f = Array.from(r.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((x) => x.offsetParent !== null || x.classList.contains("sr-only"));
      if (!f.length) return;
      const i = f.indexOf(document.activeElement as HTMLElement);
      if (i === -1) { e.preventDefault(); f[0].focus(); return; }
      if (e.shiftKey && i === 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      clearTimeout(t);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
      // hand focus back to whatever opened the popover (if focus is still inside / on nothing)
      const a = document.activeElement;
      if (opener && opener.isConnected && (!a || a === document.body || a.closest?.("[data-popover]") || !a.isConnected)) opener.focus({ preventScroll: true });
    };
  }, [popover]);
}

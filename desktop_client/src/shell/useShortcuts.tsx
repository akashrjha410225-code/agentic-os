"use client";

import React, { useEffect } from "react";
import { create } from "zustand";
import { useAppearance } from "@/os/appearance";
import { askAboutWindow } from "@/os/lens";
import { actionFor, bindingsOf, eventCombo, prettyCombo, recording } from "@/os/shortcuts";
import { useUi } from "@/os/ui";
import { useWm, workspaceCount } from "@/os/wm";

/** sticky-keys latched modifiers (shown by <StickyKeysHud/>) */
export const useSticky = create<{ latched: string[]; set: (l: string[]) => void }>((set) => ({ latched: [], set: (latched) => set({ latched }) }));
const MOD_NAME: Record<string, string> = { Control: "Ctrl", Alt: "Alt", Shift: "Shift", Meta: "Super", OS: "Super" };

/** runs a shortcut action by id (also used by the command palette / agent). Returns true when handled. */
export function runShortcutAction(id: string, ctx: { triggerPanic?: () => void } = {}): boolean {
  const wm = useWm.getState();
  const ui = useUi.getState();
  const fid = wm.focusedId();
  const win = fid ? wm.windows.find((x) => x.id === fid) : undefined;
  switch (id) {
    case "palette": ui.setPalette(!ui.palette); return true;
    case "launcher": ui.setLauncher(!ui.launcher); return true;
    case "lock": ui.lock(); return true;
    case "show-desktop": wm.minimizeAll(); return true;
    case "terminal": wm.open("terminal"); return true;
    case "clipboard": wm.open("clipboard"); return true;
    case "panic": ctx.triggerPanic?.(); return true;
    case "ask-about-window": askAboutWindow(); return true;
    case "alt-tab": wm.cycle(1); return true;
    case "alt-tab-rev": wm.cycle(-1); return true;
    case "close-window": if (!fid) return false; wm.close(fid); return true;
    case "snap-left": if (!fid) return false; wm.snap(fid, "left"); return true;
    case "snap-right": if (!fid) return false; wm.snap(fid, "right"); return true;
    case "maximize": if (!fid || !win) return false; if (!win.maximized) wm.toggleMaximize(fid); return true;
    case "restore": if (!fid || !win) return false; if (win.maximized || win.snapped) wm.toggleMaximize(fid); else wm.minimize(fid); return true;
    case "ws-next": wm.switchWorkspace(Math.min(workspaceCount() - 1, wm.workspace + 1)); return true;
    case "ws-prev": wm.switchWorkspace(wm.workspace - 1); return true;
    default: {
      const m = /^ws-(\d)$/.exec(id);
      if (m && Number(m[1]) <= workspaceCount()) { wm.switchWorkspace(Number(m[1]) - 1); return true; }
      return false;
    }
  }
}

export function useShortcuts(ctx: { triggerPanic: () => void }) {
  const sticky = useAppearance((s) => s.a.a11y.stickyKeys);
  useEffect(() => {
    let latched = new Set<string>();
    let modAlone: string | null = null;
    const sync = () => useSticky.getState().set([...latched]);
    if (!sticky) { latched = new Set(); sync(); }

    const onKey = (e: KeyboardEvent) => {
      const ui = useUi.getState();
      if (ui.locked || recording.on) return;
      if (sticky && MOD_NAME[e.key]) { modAlone = MOD_NAME[e.key]; return; }
      modAlone = null;
      const combo = eventCombo(e, sticky ? latched : undefined);
      if (!combo) return;
      const typing = (e.target as HTMLElement)?.closest?.("input,textarea,select,[contenteditable=true],.cm-editor,.xterm");
      const hadLatch = latched.size > 0;
      if (hadLatch) { latched = new Set(); sync(); }
      if (combo === "Escape" && (ui.palette || ui.launcher || ui.popover)) { ui.setPalette(false); ui.setLauncher(false); ui.setPopover(null); return; }
      const id = actionFor(combo);
      if (!id) return;
      // plain Ctrl/Shift combos belong to the focused text field; Alt/Super combos are always ours
      const altSuper = /(^|\+)(Alt|Super)(\+|$)/.test(combo);
      const heavy = (e.target as HTMLElement)?.closest?.(".cm-editor,.xterm,[contenteditable=true],[data-oa-keys]");
      // code editor / terminal / rich text own their Ctrl combos; plain inputs (e.g. the Agent box) still let Ctrl+K open search
      if (heavy && !altSuper) return;
      if (typing && !heavy && !altSuper && id !== "palette") return;
      if (runShortcutAction(id, ctx)) { e.preventDefault(); e.stopPropagation(); }
    };
    const onUp = (e: KeyboardEvent) => {
      if (!sticky || !MOD_NAME[e.key]) return;
      if (modAlone === MOD_NAME[e.key]) {
        const n = new Set(latched);
        if (n.has(modAlone)) n.delete(modAlone); else n.add(modAlone);
        latched = n; sync();
      }
      modAlone = null;
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onUp, true);
    return () => { window.removeEventListener("keydown", onKey, true); window.removeEventListener("keyup", onUp, true); useSticky.getState().set([]); };
  }, [sticky, ctx]);
}

export function StickyKeysHud() {
  const l = useSticky((s) => s.latched);
  if (!l.length) return null;
  return (
    <div className="oa-glass pointer-events-none fixed bottom-24 left-1/2 z-[9700] flex -translate-x-1/2 items-center gap-1.5 px-3 py-1.5 text-xs" style={{ borderRadius: 12 }} role="status">
      <span className="text-[var(--oa-text-secondary)]">Sticky:</span>
      {l.map((k) => <kbd key={k} className="rounded bg-[var(--oa-accent)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--oa-accent-text)]">{k}</kbd>)}
    </div>
  );
}

/** keyboard-only hint pill (Accessibility → keyboard hints) */
export function KeyHints() {
  const on = useAppearance((s) => s.a.a11y.keyHints);
  const a = useAppearance((s) => s.a.shortcuts);
  if (!on) return null;
  const items: [string, string][] = [["palette", "Search"], ["launcher", "Apps"], ["alt-tab", "Switch"], ["snap-left", "Snap"], ["lock", "Lock"]];
  return (
    <div className="oa-glass pointer-events-none fixed left-1/2 top-12 z-[7000] hidden -translate-x-1/2 items-center gap-3 px-3 py-1 text-[11px] md:flex" style={{ borderRadius: 999 }} aria-hidden data-k={Object.keys(a).length}>
      {items.map(([id, l]) => <span key={id} className="flex items-center gap-1 text-[var(--oa-text-secondary)]"><kbd className="rounded border border-[var(--oa-border)] px-1 font-mono text-[10px] text-[var(--oa-text-primary)]">{prettyCombo(bindingsOf(id)[0] ?? "—")}</kbd>{l}</span>)}
    </div>
  );
}

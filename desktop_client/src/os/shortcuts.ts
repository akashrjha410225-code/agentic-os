"use client";
import { appearance } from "./appearance";

export interface ShortcutAction { id: string; label: string; group: "General" | "Windows" | "Workspaces" | "Agent"; defaults: string[] }

export const SHORTCUT_ACTIONS: ShortcutAction[] = [
  { id: "palette", label: "Command palette", group: "General", defaults: ["Ctrl+K", "Super+Space", "Ctrl+Alt+K"] },
  { id: "launcher", label: "App launcher", group: "General", defaults: ["Super+A", "Super+Tab", "Ctrl+Alt+Up"] },
  { id: "lock", label: "Lock screen", group: "General", defaults: ["Super+L"] },
  { id: "show-desktop", label: "Show desktop", group: "General", defaults: ["Super+D"] },
  { id: "terminal", label: "Open Terminal", group: "General", defaults: ["Ctrl+Alt+T"] },
  { id: "clipboard", label: "Clipboard history", group: "General", defaults: ["Ctrl+Shift+V"] },
  { id: "panic", label: "Emergency stop (panic)", group: "General", defaults: ["Ctrl+Alt+Escape"] },
  { id: "ask-about-window", label: "Ask the agent about this window", group: "Agent", defaults: ["Alt+Space", "Ctrl+Shift+Space"] },
  { id: "alt-tab", label: "Next window", group: "Windows", defaults: ["Alt+Tab"] },
  { id: "alt-tab-rev", label: "Previous window", group: "Windows", defaults: ["Alt+Shift+Tab"] },
  { id: "close-window", label: "Close window", group: "Windows", defaults: ["Alt+F4"] },
  { id: "snap-left", label: "Snap window left", group: "Windows", defaults: ["Super+Left"] },
  { id: "snap-right", label: "Snap window right", group: "Windows", defaults: ["Super+Right"] },
  { id: "maximize", label: "Maximize window", group: "Windows", defaults: ["Super+Up"] },
  { id: "restore", label: "Restore / minimize window", group: "Windows", defaults: ["Super+Down"] },
  { id: "ws-next", label: "Next workspace", group: "Workspaces", defaults: ["Ctrl+Alt+Right"] },
  { id: "ws-prev", label: "Previous workspace", group: "Workspaces", defaults: ["Ctrl+Alt+Left"] },
  ...Array.from({ length: 9 }, (_, i) => ({ id: `ws-${i + 1}`, label: `Go to workspace ${i + 1}`, group: "Workspaces" as const, defaults: [`Ctrl+Alt+${i + 1}`] })),
];

/** true while the shortcut editor is recording a key combo (shell shortcuts pause) */
export const recording = { on: false };

export const bindingsOf = (id: string): string[] => {
  const ov = appearance().shortcuts[id];
  if (ov) return ov;
  return SHORTCUT_ACTIONS.find((a) => a.id === id)?.defaults ?? [];
};

const KEY_NAMES: Record<string, string> = { " ": "Space", ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down", Esc: "Escape" };
const MODS = ["Control", "Alt", "Shift", "Meta", "OS", "AltGraph"];

/** normalised combo string for a keyboard event, or null when only a modifier is held */
export function eventCombo(e: { key: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }, latched?: Set<string>): string | null {
  if (MODS.includes(e.key)) return null;
  let k = KEY_NAMES[e.key] ?? e.key;
  if (k.length === 1) k = k.toUpperCase();
  const parts: string[] = [];
  if (e.ctrlKey || latched?.has("Ctrl")) parts.push("Ctrl");
  if (e.altKey || latched?.has("Alt")) parts.push("Alt");
  if (e.shiftKey || latched?.has("Shift")) parts.push("Shift");
  if (e.metaKey || latched?.has("Super")) parts.push("Super");
  // shifted digits/symbols: shift is already in the produced char for printable keys
  if (e.shiftKey && k.length === 1 && !/[A-Z0-9]/.test(k)) {
    const i = parts.indexOf("Shift");
    if (i >= 0) parts.splice(i, 1);
  }
  parts.push(k);
  return parts.join("+");
}
export const comboHasMod = (c: string) => /^(Ctrl|Alt|Super)\+/.test(c) || /\+(Alt|Super)\+/.test(c);

export function actionFor(combo: string): string | null {
  const ov = appearance().shortcuts;
  for (const a of SHORTCUT_ACTIONS) {
    const list = ov[a.id] ?? a.defaults;
    if (list.includes(combo)) return a.id;
  }
  return null;
}
/** other action already using this combo (conflict detection) */
export function conflictOf(combo: string, exceptId: string): ShortcutAction | null {
  const ov = appearance().shortcuts;
  for (const a of SHORTCUT_ACTIONS) {
    if (a.id === exceptId) continue;
    if ((ov[a.id] ?? a.defaults).includes(combo)) return a;
  }
  return null;
}
export const prettyCombo = (c: string) => c.replace(/Super/g, "Super").split("+").join(" + ");

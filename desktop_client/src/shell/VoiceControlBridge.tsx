"use client";

import { useCallback } from "react";
import { useOsEvents } from "@/os/events";
import { toast } from "@/os/toast";
import { useWm } from "@/os/wm";

/** Finds the biggest vertically-scrollable element inside the active window. */
function scrollTarget(): HTMLElement | null {
  const win = document.querySelector<HTMLElement>("section.oa-win-active") ?? document.querySelector<HTMLElement>("section.oa-win");
  if (!win) return null;
  let best: HTMLElement | null = null;
  let bestArea = 0;
  const all = win.querySelectorAll<HTMLElement>("*");
  for (const el of Array.from(all)) {
    if (el.scrollHeight <= el.clientHeight + 4) continue;
    const oy = getComputedStyle(el).overflowY;
    if (oy !== "auto" && oy !== "scroll") continue;
    const area = el.clientWidth * el.clientHeight;
    if (area > bestArea) { best = el; bestArea = area; }
  }
  return best;
}

function editable(): HTMLElement | null {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return null;
  if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable) return el;
  return null;
}
const KEYS: Record<string, { key: string; code: string }> = {
  enter: { key: "Enter", code: "Enter" }, escape: { key: "Escape", code: "Escape" }, tab: { key: "Tab", code: "Tab" },
  backspace: { key: "Backspace", code: "Backspace" }, delete: { key: "Delete", code: "Delete" }, space: { key: " ", code: "Space" },
  up: { key: "ArrowUp", code: "ArrowUp" }, down: { key: "ArrowDown", code: "ArrowDown" }, left: { key: "ArrowLeft", code: "ArrowLeft" }, right: { key: "ArrowRight", code: "ArrowRight" },
};
function fireKey(el: Element, key: string, code: string, mods: Partial<KeyboardEventInit> = {}) {
  const init = { key, code, bubbles: true, cancelable: true, ...mods };
  el.dispatchEvent(new KeyboardEvent("keydown", init));
  el.dispatchEvent(new KeyboardEvent("keyup", init));
}

/** Executes voice-driven `scroll` and `browser_op` ui_commands. Mount once in the Shell. */
export function VoiceControlBridge() {
  useOsEvents(useCallback((ev) => {
    if (ev.kind !== "ui_command") return;
    const wm = useWm.getState();
    const args = (ev.args ?? {}) as Record<string, unknown>;
    const focused = wm.windows.find((w) => w.id === wm.focusedId());

    if (ev.action === "type_text") {
      const el = editable();
      const text = String(args.text ?? "");
      if (!el) { toast("Nothing to type into", "Click a text field (or the terminal) first, then say it again.", "warning"); return; }
      el.focus();
      if (!document.execCommand("insertText", false, text) && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
        el.setRangeText(text, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, "end");
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return;
    }
    if (ev.action === "press_key") {
      const el = (document.activeElement as HTMLElement | null) ?? document.body;
      const k = KEYS[String(args.key)] ?? KEYS.enter;
      if (String(args.key) === "enter" && (el instanceof HTMLTextAreaElement || (el.isContentEditable && !el.closest(".xterm")))) {
        document.execCommand(el.isContentEditable ? "insertParagraph" : "insertText", false, "\n");
      } else fireKey(el, k.key, k.code);
      return;
    }
    if (ev.action === "edit_cmd") {
      const el = (document.activeElement as HTMLElement | null) ?? document.body;
      const cmd = String(args.cmd);
      const combo: Record<string, [string, string, Partial<KeyboardEventInit>]> = {
        undo: ["z", "KeyZ", { ctrlKey: true }], redo: ["z", "KeyZ", { ctrlKey: true, shiftKey: true }], save: ["s", "KeyS", { ctrlKey: true }],
        selectAll: ["a", "KeyA", { ctrlKey: true }], copy: ["c", "KeyC", { ctrlKey: true }], cut: ["x", "KeyX", { ctrlKey: true }],
      };
      if (cmd === "paste") {
        navigator.clipboard?.readText().then((t) => { if (t) document.execCommand("insertText", false, t); }).catch(() => toast("Paste blocked", "Allow clipboard access for this site.", "warning"));
        return;
      }
      const c = combo[cmd];
      if (!c) return;
      fireKey(el, c[0], c[1], c[2]);
      if (cmd === "selectAll" || cmd === "copy" || cmd === "cut" || cmd === "undo" || cmd === "redo") document.execCommand(cmd === "selectAll" ? "selectAll" : cmd);
      return;
    }
    if (ev.action === "browser_op") {
      wm.open("browser", { op: args.op, index: args.index, nonce: args.nonce });
      return;
    }
    if (ev.action === "scroll") {
      const direction = String(args.direction ?? "down");
      const amount = String(args.amount ?? "page");
      if (focused?.appId === "browser") {
        wm.open("browser", { op: "scroll", direction, amount, nonce: Date.now() });
        return;
      }
      const el = scrollTarget();
      if (!el) return;
      const page = el.clientHeight * (amount === "small" ? 0.3 : amount === "big" ? 1.6 : 0.85);
      if (direction === "top") el.scrollTo({ top: 0, behavior: "smooth" });
      else if (direction === "bottom") el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
      else el.scrollBy({ top: direction === "up" ? -page : page, behavior: "smooth" });
    }
  }, []));
  return null;
}

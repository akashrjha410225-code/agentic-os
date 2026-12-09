"use client";
/**
 * Clipboard capture: while the OS page is focused, copy/cut (text selection) and paste (images) events are
 * recorded in the backend history. Installed once at startup from registry_extra_a.tsx. Password fields are ignored.
 */
import { api } from "@/os/api";

export const CLIP_EVENT = "oa-clipboard-changed";
let installed = false;
let captureOn = true;
let lastEditable: HTMLElement | null = null;
let last = { text: "", at: 0 };

export const isEditable = (el: Element | null): el is HTMLElement =>
  !!el && (el instanceof HTMLInputElement ? !["checkbox", "radio", "button", "submit", "range", "color", "file"].includes(el.type) : el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable);

export function setCaptureEnabled(v: boolean) { captureOn = v; }

function selectedText(): string {
  const a = document.activeElement;
  if ((a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement)) {
    if (a instanceof HTMLInputElement && a.type === "password") return "";
    const s = a.selectionStart ?? 0, e = a.selectionEnd ?? 0;
    return s !== e ? a.value.slice(s, e) : "";
  }
  return window.getSelection()?.toString() ?? "";
}

export async function addClip(content: string, kind?: "text" | "link" | "image") {
  const now = Date.now();
  if (kind !== "image" && content === last.text && now - last.at < 1500) return;
  last = { text: content, at: now };
  try {
    await api.post("/api/os/clipboard", { content, kind });
    window.dispatchEvent(new Event(CLIP_EVENT));
  } catch { /* history is best-effort */ }
}

export function installClipboardCapture() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  api.get<{ capture: boolean }>("/api/os/clipboard/settings").then((s) => { captureOn = s.capture !== false; }).catch(() => undefined);
  const onCopy = () => {
    if (!captureOn) return;
    const t = selectedText();
    if (t.trim()) void addClip(t);
  };
  document.addEventListener("copy", onCopy, true);
  document.addEventListener("cut", onCopy, true);
  document.addEventListener("paste", (e) => {
    if (!captureOn) return;
    const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith("image/"));
    if (!f || f.size > 3_000_000) return;
    const r = new FileReader();
    r.onload = () => void addClip(String(r.result), "image");
    r.readAsDataURL(f);
  }, true);
  document.addEventListener("focusin", (e) => {
    const t = e.target as HTMLElement;
    if (isEditable(t) && !t.closest("[data-clipboard-app]")) lastEditable = t;
  }, true);
}

/** insert text into the field that was focused before the clipboard window took focus */
export function pasteIntoLastField(text: string): boolean {
  const el = lastEditable;
  if (!el || !document.contains(el)) return false;
  el.focus();
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const s = el.selectionStart ?? el.value.length, e = el.selectionEnd ?? el.value.length;
    el.setRangeText(text, s, e, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }
  return document.execCommand("insertText", false, text);
}
export const hasPasteTarget = () => !!lastEditable && document.contains(lastEditable);

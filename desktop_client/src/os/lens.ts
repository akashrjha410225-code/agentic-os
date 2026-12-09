"use client";

import { create } from "zustand";
import { getApp } from "./registry";
import { useWm } from "./wm";

/** Context Lens: lets the agent know what the user is looking at. */
export interface LensContext {
  appId: string;
  appName: string;
  title: string;
  detail?: string; // file path, url, folder …
  selection?: string;
}

interface LensStore {
  context: LensContext | null;
  draft: string;
  seq: number;
  setContext: (c: LensContext | null) => void;
  setDraft: (d: string) => void;
}

export const useLens = create<LensStore>((set, get) => ({
  context: null,
  draft: "",
  seq: 0,
  setContext: (context) => set({ context, seq: get().seq + 1 }),
  setDraft: (draft) => set({ draft }),
}));

function captureContext(): LensContext | null {
  const wm = useWm.getState();
  const id = wm.focusedId();
  const win = wm.windows.find((w) => w.id === id && w.appId !== "agent");
  if (!win) return null;
  const app = getApp(win.appId);
  const sel = (window.getSelection?.()?.toString() ?? "").trim().slice(0, 2000);
  const a = (win.args ?? {}) as Record<string, unknown>;
  const detail = [a.path, a.url, a.cwd, a.id].find((v) => typeof v === "string" && v) as string | undefined;
  return { appId: win.appId, appName: app?.name ?? win.appId, title: win.title, detail, selection: sel || undefined };
}

/** Open the agent, attach what's on screen, and focus the input. */
export function askAboutWindow(prefill = "") {
  const ctx = captureContext();
  useLens.getState().setContext(ctx);
  useLens.getState().setDraft(prefill);
  useWm.getState().open("agent");
}

export function lensToPrompt(ctx: LensContext | null, text: string): string {
  if (!ctx) return text;
  const lines = [`[Screen context — the user is looking at the "${ctx.appName}" app, window "${ctx.title}"${ctx.detail ? `, target: ${ctx.detail}` : ""}.`];
  if (ctx.selection) lines.push(`Selected text: """${ctx.selection}"""`);
  lines.push("Use it to resolve words like 'this', 'it' or 'here'.]");
  return `${lines.join(" ")}\n${text}`;
}

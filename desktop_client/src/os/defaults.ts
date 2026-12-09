"use client";
import { usePrefs } from "./prefs";
import { getApp } from "./registry";

/** file-type -> app mapping. Stored in prefs `default_apps` ({ext: appId}); built-in fallbacks below. */
export const BUILTIN_DEFAULTS: Record<string, string> = {
  txt: "editor", md: "docs", json: "editor", yml: "editor", yaml: "editor", toml: "editor", ini: "editor", log: "editor", csv: "docs",
  js: "editor", ts: "editor", tsx: "editor", jsx: "editor", py: "editor", rs: "editor", go: "editor", c: "editor", cpp: "editor",
  h: "editor", java: "editor", sh: "editor", css: "editor", html: "browser", xml: "editor", sql: "editor",
  png: "images", jpg: "images", jpeg: "images", gif: "images", webp: "images", bmp: "images", svg: "images", avif: "images",
  mp3: "media", wav: "media", ogg: "media", flac: "media", m4a: "media", mp4: "media", webm: "media", mkv: "media", mov: "media",
  pdf: "docs",
};
export const FILE_TYPE_GROUPS: { label: string; exts: string[] }[] = [
  { label: "Text & notes", exts: ["txt", "md", "log", "csv"] },
  { label: "Code & config", exts: ["json", "yml", "toml", "js", "ts", "py", "sh", "css", "xml", "sql"] },
  { label: "Web", exts: ["html", "pdf"] },
  { label: "Images", exts: ["png", "jpg", "gif", "webp", "svg"] },
  { label: "Audio", exts: ["mp3", "wav", "ogg", "flac", "m4a"] },
  { label: "Video", exts: ["mp4", "webm", "mkv", "mov"] },
];

const norm = (e: string) => e.toLowerCase().replace(/^\./, "");

/** app id that should open files with this extension (user choice > built-in > undefined). Accepts "png", ".png" or a file name. */
export function getDefaultApp(extOrName: string): string | undefined {
  const raw = extOrName.includes(".") && extOrName.lastIndexOf(".") > 0 ? extOrName.slice(extOrName.lastIndexOf(".") + 1) : extOrName;
  const ext = norm(raw);
  const user = usePrefs.getState().prefs.default_apps as Record<string, string> | undefined;
  const id = user?.[ext] ?? BUILTIN_DEFAULTS[ext];
  return id && getApp(id) ? id : undefined;
}
export function setDefaultApp(ext: string, appId: string | null) {
  const cur = { ...((usePrefs.getState().prefs.default_apps as Record<string, string> | undefined) ?? {}) };
  if (appId) cur[norm(ext)] = appId; else delete cur[norm(ext)];
  usePrefs.getState().set({ default_apps: cur });
}

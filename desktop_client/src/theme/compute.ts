import type { Appearance } from "@/os/appearance";
import { clamp, hexToRgb, mixHex, onColor, rgba } from "./color";
import { BUILTIN_THEMES, FONT_STACKS, MONO_STACKS, type ThemeDef } from "./themes";

export const allThemes = (a: Appearance): ThemeDef[] => [...BUILTIN_THEMES, ...Object.values(a.theme.custom)];
export const findTheme = (a: Appearance, id: string): ThemeDef =>
  allThemes(a).find((t) => t.id === id) ?? BUILTIN_THEMES[0];

const toMin = (s: string) => { const [h, m] = s.split(":").map(Number); return (h || 0) * 60 + (m || 0); };
export const inWindow = (now: Date, from: string, to: string) => {
  const n = now.getHours() * 60 + now.getMinutes(), f = toMin(from), t = toMin(to);
  return f <= t ? n >= f && n < t : n >= f || n < t;
};

/** theme id after auto light/dark rules */
export function resolveThemeId(a: Appearance, prefersDark: boolean, now = new Date()): string {
  const s = a.theme.schedule;
  if (s.mode === "system") return prefersDark ? s.darkId : s.lightId;
  if (s.mode === "schedule") return inWindow(now, s.from, s.to) ? s.lightId : s.darkId; // from..to = daytime
  return a.theme.id;
}

export interface Computed { vars: Record<string, string>; attrs: Record<string, string>; fontSize: number }

function cursorSvg(kind: string, size: number, accent: string, light: boolean): string {
  const px = Math.round(24 * size);
  const stroke = light ? "#fff" : "#000";
  const fill = light ? "#111" : "#fff";
  let body: string, hot = "2 2";
  if (kind === "dot") { body = `<circle cx='16' cy='16' r='7' fill='${accent}' stroke='${stroke}' stroke-width='2'/>`; hot = "16 16"; }
  else if (kind === "cross") { body = `<path d='M16 2v28M2 16h28' stroke='${stroke}' stroke-width='4'/><path d='M16 2v28M2 16h28' stroke='${accent}' stroke-width='2'/>`; hot = "16 16"; }
  else body = `<path d='M4 2l0 22 6-6 4 9 4-2-4-9h9z' fill='${kind === "arrow" ? accent : fill}' stroke='${stroke}' stroke-width='1.6' stroke-linejoin='round'/>`;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${px}' height='${px}' viewBox='0 0 32 32'>${body}</svg>`;
  const h = hot.split(" ").map((v) => Math.round((Number(v) / 32) * px)).join(" ");
  return `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}") ${h}`;
}

export function compute(a: Appearance, ctx: { prefersDark: boolean; prefersReduceMotion: boolean; now?: Date }): Computed {
  const id = resolveThemeId(a, ctx.prefersDark, ctx.now);
  const t0 = findTheme(a, id);
  const hc = a.a11y.highContrast;
  const t: ThemeDef = hc ? { ...BUILTIN_THEMES.find((x) => x.id === "high_contrast")!, accent: t0.mode === "light" ? "#0000cc" : "#ffd60a", ...(t0.mode === "light" ? { bg: "#fff", surface: "#fff", surface2: "#fff", elevated: "#fff", border: "#000", text: "#000", textDim: "#111", mode: "light" as const } : {}) } : t0;
  const light = t.mode === "light";
  const accent = (!hc && a.theme.accent) || t.accent;
  const opaque = a.a11y.reduceTransparency || hc;
  const gm = a.theme.glass / 100;
  const al = (x: number) => (opaque ? 1 : clamp(x * gm, 0.05, 1));
  const blur = opaque ? 0 : a.theme.blur;
  const reduce = a.a11y.motion === "reduce" || (a.a11y.motion === "system" && ctx.prefersReduceMotion);
  const w = a.windows;
  const winAlpha = opaque ? 1 : w.opacity != null ? clamp(w.opacity / 100, 0.05, 1) : al(t.alpha.s);
  const winBlur = opaque ? 0 : w.blur ?? blur;
  const shadowK = w.shadow / 100;
  const panelBase = light ? "#ffffff" : "#000000";
  const panelAlpha = opaque ? 0.96 : a.panel.opacity != null ? a.panel.opacity / 100 : 0.35;
  const dockAlpha = opaque ? 1 : a.dock.opacity != null ? clamp(a.dock.opacity / 100, 0.05, 1) : al(t.alpha.s);
  const winRadius = w.radius ?? a.theme.radius;
  const fs = clamp(a.fonts.size * (a.a11y.largeText ? 1.125 : 1), 11, 24);
  const lh = { tight: "1.3", normal: "1.5", relaxed: "1.7" }[a.fonts.line];
  const shadowBase = light ? "30,41,80" : "0,0,0";
  const textRgb = hexToRgb(t.text).join(",");
  const ar = a.pointer;
  const customCursor = ar.style !== "default" || ar.size > 1;

  const vars: Record<string, string> = {
    "--oa-bg-primary": rgba(t.surface, al(t.alpha.s)),
    "--oa-bg-secondary": rgba(t.surface2, al(t.alpha.s2)),
    "--oa-bg-elevated": rgba(t.elevated, al(t.alpha.e)),
    "--oa-border": rgba(t.border, hc ? 0.95 : t.borderAlpha),
    "--oa-text-primary": t.text,
    "--oa-text-secondary": t.textDim,
    "--oa-accent": accent,
    "--oa-accent-glow": a.theme.accent || !t.glow ? rgba(accent, 0.35) : t.glow,
    "--oa-accent-text": onColor(accent),
    "--oa-danger": t.danger,
    "--oa-success": t.success,
    "--oa-bg-base": t.bg,
    "--oa-blur": `${blur}px`,
    "--oa-blur-sub": `${Math.min(blur * 0.67, 12)}px`,
    "--oa-radius": `${a.theme.radius}px`,
    "--oa-shadow": t.shadow,
    "--oa-hover": `rgba(${textRgb},.1)`,
    "--oa-hover-strong": `rgba(${textRgb},.18)`,
    "--oa-sunken": light ? "rgba(15,23,42,.06)" : "rgba(0,0,0,.28)",
    "--oa-win-bg": rgba(t.surface, winAlpha),
    "--oa-win-blur": `${winBlur}px`,
    "--oa-win-radius": `${winRadius}px`,
    "--oa-win-border": w.border || hc ? "1px solid var(--oa-border)" : "1px solid transparent",
    "--oa-win-shadow": `0 ${Math.round(24 * shadowK)}px ${Math.round(64 * shadowK)}px rgba(${shadowBase},${(light ? 0.22 : 0.45) * Math.min(1.6, shadowK)})`,
    "--oa-win-shadow-active": `0 ${Math.round(30 * shadowK)}px ${Math.round(80 * shadowK)}px rgba(${shadowBase},${(light ? 0.3 : 0.55) * Math.min(1.6, shadowK)}), 0 0 0 1px ${rgba(accent, 0.35)}`,
    "--oa-title-h": `${w.titleHeight}px`,
    "--oa-panel-bg": rgba(panelBase, panelAlpha),
    "--oa-panel-blur": `${opaque ? 0 : a.panel.blur}px`,
    "--oa-panel-h": `${a.panel.height}px`,
    "--oa-dock-bg": rgba(t.surface, dockAlpha),
    "--oa-dock-radius": `${a.dock.radius}px`,
    "--oa-font-ui": FONT_STACKS[a.fonts.ui]?.css ?? FONT_STACKS.system.css,
    "--oa-font-mono": MONO_STACKS[a.fonts.mono]?.css ?? MONO_STACKS.default.css,
    "--oa-term-size": `${a.fonts.monoSize}px`,
    "--oa-editor-size": `${a.fonts.editorSize}px`,
    "--oa-line": lh,
    "--oa-dur": reduce || !w.animations ? "0.001" : String(+(1 / clamp(w.speed, 0.25, 4)).toFixed(3)),
    "--oa-noise": String(a.theme.noise / 100),
    "--oa-focus-w": a.a11y.focusRing === "strong" || hc ? "3px" : "2px",
    "--oa-density": a.theme.density === "compact" ? "0.85" : "1",
  };
  if (customCursor) {
    vars["--oa-cursor"] = cursorSvg(ar.style === "default" ? "plain" : ar.style, ar.size, accent, light) + ", auto";
    vars["--oa-cursor-hand"] = cursorSvg("arrow", ar.size, accent, light) + ", pointer";
  }
  const attrs: Record<string, string> = {
    "data-mode": t.mode,
    "data-theme": t.id,
    "data-motion": reduce ? "reduce" : "full",
    "data-contrast": hc ? "high" : "normal",
    "data-scroll": a.pointer.scrollbars,
    "data-focus": a.a11y.focusRing,
    "data-cursor": customCursor ? "custom" : "",
    "data-buttons": w.buttons,
    "data-anim": w.animations && !reduce ? "on" : "off",
  };
  return { vars, attrs, fontSize: fs };
}

export const _mix = mixHex;

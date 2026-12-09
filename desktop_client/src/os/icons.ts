"use client";
import { TW } from "./twcolors";
import { useAppearance, type Appearance, type IconOverride, type IconShape, type IconStyle } from "./appearance";
import { getApp } from "./registry";

/** "from-indigo-500 to-violet-600" -> ["#6366f1", "#7c3aed"] */
export function tintPair(tint: string): [string, string] {
  const f = /from-([a-z]+-\d+)/.exec(tint)?.[1];
  const t = /to-([a-z]+-\d+)/.exec(tint)?.[1];
  const a = (f && TW[f]) || "#6366f1";
  return [a, (t && TW[t]) || a];
}

export interface IconPack { id: string; name: string; style: IconStyle; shape: IconShape; stroke: number; glow: boolean; blurb: string }
export const ICON_PACKS: IconPack[] = [
  { id: "aurora", name: "Aurora gradient", style: "gradient", shape: "squircle", stroke: 2, glow: false, blurb: "Default vivid gradient tiles" },
  { id: "classic", name: "Classic flat", style: "flat", shape: "rounded", stroke: 2.25, glow: false, blurb: "Solid colour, crisp glyphs" },
  { id: "neon", name: "Neon outline", style: "outline", shape: "circle", stroke: 1.75, glow: true, blurb: "Glowing outlines on dark" },
  { id: "mono", name: "Mono", style: "mono", shape: "squircle", stroke: 1.75, glow: false, blurb: "Quiet monochrome glyphs" },
  { id: "glass", name: "Glass", style: "glass", shape: "squircle", stroke: 2, glow: false, blurb: "Frosted translucent tiles" },
];
export const ICON_STYLES: { id: IconStyle; label: string }[] = [
  { id: "gradient", label: "Gradient tiles" }, { id: "flat", label: "Flat" }, { id: "outline", label: "Outline" },
  { id: "glass", label: "Glass" }, { id: "mono", label: "Monochrome" }, { id: "glyph", label: "Glyph only" },
];
export const ICON_SHAPES: { id: IconShape; label: string }[] = [
  { id: "squircle", label: "Squircle" }, { id: "circle", label: "Circle" }, { id: "rounded", label: "Rounded square" },
  { id: "square", label: "Square" }, { id: "hex", label: "Hexagon" },
];
export const GRADIENT_PRESETS: { name: string; from: string; to: string }[] = [
  { name: "Indigo", from: "#6366f1", to: "#7c3aed" }, { name: "Ocean", from: "#06b6d4", to: "#2563eb" },
  { name: "Sunset", from: "#f59e0b", to: "#e11d48" }, { name: "Forest", from: "#84cc16", to: "#059669" },
  { name: "Candy", from: "#ec4899", to: "#8b5cf6" }, { name: "Ember", from: "#fb923c", to: "#dc2626" },
  { name: "Slate", from: "#64748b", to: "#1e293b" }, { name: "Mint", from: "#5eead4", to: "#0ea5e9" },
];

export interface ResolvedIcon {
  name: string; from: string; to: string; style: IconStyle; shape: IconShape; stroke: number; glow: boolean;
  glyph?: string; hidden: boolean;
}
export function resolveIcon(a: Appearance, appId: string): ResolvedIcon {
  const app = getApp(appId);
  const ov: IconOverride = a.icons.overrides[appId] ?? {};
  const [f, t] = tintPair(app?.tint ?? "");
  return {
    name: ov.name?.trim() || app?.name || appId,
    from: ov.tint?.from ?? f, to: ov.tint?.to ?? t,
    style: a.icons.style, shape: a.icons.shape, stroke: a.icons.stroke, glow: a.icons.glow,
    glyph: ov.glyph, hidden: !!ov.hidden,
  };
}
/** custom display name (falls back to registry name) */
export function useAppName(appId: string): string {
  return useAppearance((s) => s.a.icons.overrides[appId]?.name?.trim()) || getApp(appId)?.name || appId;
}
export const isHidden = (a: Appearance, id: string) => !!a.icons.overrides[id]?.hidden;
export const SHAPE_CSS: Record<IconShape, { radius: string; clip?: string }> = {
  squircle: { radius: "29%" },
  circle: { radius: "50%" },
  rounded: { radius: "16%" },
  square: { radius: "4px" },
  hex: { radius: "0", clip: "polygon(50% 0%, 93% 25%, 93% 75%, 50% 100%, 7% 75%, 7% 25%, 50% 0%)" },
};

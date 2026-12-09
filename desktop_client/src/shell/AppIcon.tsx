"use client";

import React from "react";
import { api } from "@/os/api";
import { useAppearance } from "@/os/appearance";
import { ICON_SET } from "@/os/iconset";
import { resolveIcon, SHAPE_CSS } from "@/os/icons";
import { getApp } from "@/os/registry";
import type { IconOverride, IconShape, IconStyle } from "@/os/appearance";

export interface AppIconProps {
  appId: string;
  size?: number;
  /** force a look (used by previews in Settings) */
  look?: { style?: IconStyle; shape?: IconShape; stroke?: number; glow?: boolean };
  className?: string;
  /** ignore per-app overrides (preview of the base icon) */
  plain?: boolean;
  /** preview a draft override instead of the stored one */
  override?: IconOverride;
}

export function GlyphView({ glyph, size, stroke, color }: { glyph: string; size: number; stroke: number; color: string }) {
  if (glyph.startsWith("emoji:")) return <span style={{ fontSize: size * 0.95, lineHeight: 1 }} aria-hidden>{glyph.slice(6)}</span>;
  if (glyph.startsWith("img:")) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={api.url(`/api/os/fs/raw?path=${encodeURIComponent(glyph.slice(4))}`)} alt="" draggable={false} style={{ width: size, height: size, objectFit: "cover" }} />;
  }
  const L = ICON_SET[glyph.replace(/^lucide:/, "")];
  return L ? <L width={size} height={size} strokeWidth={stroke} color={color} aria-hidden /> : null;
}

/** The one place app icons are drawn: honours icon style/shape/size/stroke + per-app overrides. */
export function AppIcon({ appId, size = 48, look, className, plain, override }: AppIconProps) {
  const a0 = useAppearance((s) => s.a);
  const a = override ? { ...a0, icons: { ...a0.icons, overrides: { ...a0.icons.overrides, [appId]: override } } } : a0;
  const app = getApp(appId);
  const r = resolveIcon(plain ? { ...a, icons: { ...a.icons, overrides: {} } } : a, appId);
  const style = look?.style ?? r.style;
  const shape = look?.shape ?? r.shape;
  const stroke = look?.stroke ?? r.stroke;
  const glow = look?.glow ?? r.glow;
  const sh = SHAPE_CSS[shape];
  const glyphSize = Math.round(size * 0.5);
  const Builtin = app?.icon;
  const isImg = r.glyph?.startsWith("img:");
  const grad = `linear-gradient(135deg, ${r.from}, ${r.to})`;
  const shadow = glow ? `0 0 ${Math.round(size * 0.3)}px ${r.from}aa` : style === "glyph" ? "none" : "0 6px 14px rgba(0,0,0,.28)";

  const box: React.CSSProperties = {
    width: size, height: size, borderRadius: sh.radius, clipPath: sh.clip, flex: "none",
    display: "inline-flex", alignItems: "center", justifyContent: "center", position: "relative", overflow: "hidden",
  };
  let bg: string | undefined;
  let glyphColor = "#fff";
  let ring: string | undefined = "inset 0 0 0 1px rgba(255,255,255,.15)";
  let inner: React.ReactNode = null;
  if (isImg) { bg = "transparent"; ring = undefined; }
  else if (style === "gradient") bg = grad;
  else if (style === "flat") { bg = r.from; ring = undefined; }
  else if (style === "outline") { bg = r.from; ring = undefined; glyphColor = r.from; }
  else if (style === "glass") { bg = `linear-gradient(135deg, ${r.from}66, ${r.to}33)`; ring = "inset 0 0 0 1px rgba(255,255,255,.3), inset 0 1px 0 rgba(255,255,255,.35)"; }
  else if (style === "mono") { bg = "rgba(127,127,127,.16)"; glyphColor = "var(--oa-text-primary)"; ring = "inset 0 0 0 1px var(--oa-border)"; }
  else { bg = "transparent"; ring = undefined; glyphColor = r.from; }

  if (style === "outline" && !isImg) {
    const bw = Math.max(2, Math.round(size / 24));
    inner = <span aria-hidden style={{ position: "absolute", inset: bw, borderRadius: sh.radius, clipPath: sh.clip, background: "var(--oa-bg-elevated)", backgroundColor: "color-mix(in srgb, var(--oa-bg-base) 88%, transparent)" }} />;
  }
  const bigGlyph = style === "glyph" && !isImg ? Math.round(size * 0.78) : glyphSize;
  return (
    <span
      className={className}
      style={{ ...box, background: bg, boxShadow: [ring, style === "glass" || style === "outline" || style === "flat" || style === "gradient" || glow ? shadow : ""].filter(Boolean).join(", ") || undefined, backdropFilter: style === "glass" ? "blur(8px)" : undefined, filter: style === "glyph" && glow ? `drop-shadow(0 0 6px ${r.from})` : undefined }}
      data-app-icon={appId}
    >
      {style === "glass" && <span aria-hidden style={{ position: "absolute", inset: 0, background: "linear-gradient(160deg, rgba(255,255,255,.28), transparent 45%)" }} />}
      {inner}
      <span style={{ position: "relative", display: "inline-flex", ...(isImg ? { width: "100%", height: "100%" } : {}) }}>
        {r.glyph ? (
          <GlyphView glyph={r.glyph} size={isImg ? size : bigGlyph} stroke={stroke} color={glyphColor} />
        ) : Builtin ? (
          <Builtin width={bigGlyph} height={bigGlyph} strokeWidth={stroke} color={glyphColor} style={{ filter: style === "gradient" ? "drop-shadow(0 1px 1px rgba(0,0,0,.3))" : undefined }} aria-hidden />
        ) : null}
      </span>
    </span>
  );
}

/** small glyph-only rendering for title bars / panel (no tile) */
export function AppGlyph({ appId, size = 16, className }: { appId: string; size?: number; className?: string }) {
  const a = useAppearance((s) => s.a);
  const r = resolveIcon(a, appId);
  const Builtin = getApp(appId)?.icon;
  const color = "var(--oa-accent)";
  if (r.glyph) return <span className={className} style={{ display: "inline-flex", color }}><GlyphView glyph={r.glyph} size={size} stroke={r.stroke} color={color} /></span>;
  return Builtin ? <Builtin width={size} height={size} strokeWidth={r.stroke} className={className} style={{ color }} aria-hidden /> : null;
}

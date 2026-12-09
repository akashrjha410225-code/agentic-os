"use client";

import React, { Component, useCallback, useRef } from "react";
import { Bot, ChevronsUp, Maximize2, Minimize2, Minus, MoveRight, X } from "lucide-react";
import { create } from "zustand";
import { getApp } from "@/os/registry";
import type { SnapZone, WindowState } from "@/os/types";
import { useAppearance, appearance } from "@/os/appearance";
import { askAboutWindow } from "@/os/lens";
import { useAppName } from "@/os/icons";
import { useUi } from "@/os/ui";
import { clampRect, topLimit, useWm, workArea, workspaceCount } from "@/os/wm";
import { AppGlyph } from "./AppIcon";

export const useSnapPreview = create<{ zone: SnapZone | "max" | null; set: (z: SnapZone | "max" | null) => void }>((set) => ({
  zone: null,
  set: (zone) => set({ zone }),
}));

class AppBoundary extends Component<{ children: React.ReactNode; name: string }, { err: Error | null }> {
  state = { err: null as Error | null };
  static getDerivedStateFromError(err: Error) {
    return { err };
  }
  render() {
    if (this.state.err) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
          <div className="text-sm font-medium text-red-300">{this.props.name} crashed</div>
          <pre className="max-h-32 max-w-full overflow-auto rounded bg-black/30 p-2 text-left text-[11px] text-slate-400">{this.state.err.message}</pre>
          <button className="rounded-lg bg-white/10 px-3 py-1.5 text-xs hover:bg-white/15" onClick={() => this.setState({ err: null })}>
            Restart app
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function zoneAt(x: number, y: number): SnapZone | "max" | null {
  const w = appearance().windows;
  if (!w.snapEnabled) return null;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const E = w.snapSensitivity;
  const C = 90;
  const a = workArea();
  const top = a.y;
  const nearL = x <= E;
  const nearR = x >= vw - E;
  const nearT = y <= top + E - 8;
  const nearB = y >= vh - E;
  if (nearL && y < top + C) return "top-left";
  if (nearR && y < top + C) return "top-right";
  if (nearL && nearB) return "bottom-left";
  if (nearR && nearB) return "bottom-right";
  if (nearL) return "left";
  if (nearR) return "right";
  if (nearT) return "max";
  return null;
}

type Dir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const HANDLES: { dir: Dir; cls: string; cursor: string }[] = [
  { dir: "n", cls: "left-2 right-2 top-0 h-1.5", cursor: "ns-resize" },
  { dir: "s", cls: "left-2 right-2 bottom-0 h-1.5", cursor: "ns-resize" },
  { dir: "e", cls: "top-2 bottom-2 right-0 w-1.5", cursor: "ew-resize" },
  { dir: "w", cls: "top-2 bottom-2 left-0 w-1.5", cursor: "ew-resize" },
  { dir: "ne", cls: "right-0 top-0 h-3 w-3", cursor: "nesw-resize" },
  { dir: "nw", cls: "left-0 top-0 h-3 w-3", cursor: "nwse-resize" },
  { dir: "se", cls: "right-0 bottom-0 h-3 w-3", cursor: "nwse-resize" },
  { dir: "sw", cls: "left-0 bottom-0 h-3 w-3", cursor: "nesw-resize" },
];

export function WindowFrame({ win, active, visible }: { win: WindowState; active: boolean; visible: boolean }) {
  const app = getApp(win.appId);
  const wm = useWm;
  const w = useAppearance((s) => s.a.windows);
  const titleH = w.titleHeight;
  const appName = useAppName(win.appId);
  const drag = useRef<{ dx: number; dy: number; moved: boolean } | null>(null);

  const onTitleDown = useCallback(
    (e: React.PointerEvent) => {
      if ((e.target as HTMLElement).closest("button")) return;
      if (e.button !== 0) return;
      const s = wm.getState();
      s.focus(win.id);
      const cur = s.windows.find((x) => x.id === win.id)!;
      // when maximized, keep the cursor proportionally on the title bar
      const fx = cur.maximized || cur.snapped ? (e.clientX - cur.x) / cur.w : 0;
      const rw = cur.restore?.w ?? cur.w;
      drag.current = {
        dx: cur.maximized || cur.snapped ? fx * rw : e.clientX - cur.x,
        dy: e.clientY - cur.y,
        moved: false,
      };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    },
    [win.id, wm]
  );

  const onTitleMove = useCallback(
    (e: React.PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      d.moved = true;
      const area = workArea();
      const lim = topLimit();
      let x = e.clientX - d.dx;
      let y = Math.max(lim > 0 ? lim - 4 : 0, e.clientY - d.dy);
      const res = appearance().windows.edgeResistance;
      if (res > 0) {
        const cur = wm.getState().windows.find((q) => q.id === win.id);
        const ww = cur?.restore?.w ?? cur?.w ?? 0;
        const hh = cur?.restore?.h ?? cur?.h ?? 0;
        if (Math.abs(x - area.x) < res) x = area.x;
        if (Math.abs(x + ww - (area.x + area.w)) < res) x = area.x + area.w - ww;
        if (Math.abs(y - area.y) < res) y = area.y;
        if (Math.abs(y + hh - (area.y + area.h)) < res) y = area.y + area.h - hh;
      }
      // never let the title bar leave the screen (or slide under the dock/panel)
      const cur2 = wm.getState().windows.find((q) => q.id === win.id);
      const c = clampRect({ x, y, w: cur2?.restore?.w ?? cur2?.w ?? 400, h: cur2?.restore?.h ?? cur2?.h ?? 300 }, area);
      x = c.x;
      y = Math.max(lim > 0 ? lim - 4 : 0, Math.min(y, area.y + area.h - titleH));
      wm.getState().move(win.id, x, y);
      useSnapPreview.getState().set(zoneAt(e.clientX, e.clientY));
    },
    [win.id, wm, titleH]
  );

  const onTitleUp = useCallback(
    (e: React.PointerEvent) => {
      const d = drag.current;
      drag.current = null;
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      const z = useSnapPreview.getState().zone;
      useSnapPreview.getState().set(null);
      if (d?.moved && z) {
        if (z === "max") {
          const cur = wm.getState().windows.find((q) => q.id === win.id);
          if (cur && !cur.maximized) wm.getState().toggleMaximize(win.id);
        } else wm.getState().snap(win.id, z);
      }
    },
    [win.id, wm]
  );

  const startResize = (dir: Dir) => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const s = wm.getState();
    s.focus(win.id);
    const start = { ...s.windows.find((q) => q.id === win.id)!, px: e.clientX, py: e.clientY };
    const min = app?.minSize ?? { w: 300, h: 200 };
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start.px;
      const dy = ev.clientY - start.py;
      let { x, y, w: ww, h } = start;
      if (dir.includes("e")) ww = Math.max(min.w, start.w + dx);
      if (dir.includes("s")) h = Math.max(min.h, start.h + dy);
      if (dir.includes("w")) {
        ww = Math.max(min.w, start.w - dx);
        x = start.x + (start.w - ww);
      }
      if (dir.includes("n")) {
        h = Math.max(min.h, start.h - dy);
        y = Math.max(topLimit(), start.y + (start.h - h));
        h = start.h + (start.y - y);
      }
      // keep the resized window inside the work area
      const a = workArea();
      if (dir.includes("e")) ww = Math.min(ww, a.x + a.w - x);
      if (dir.includes("s")) h = Math.min(h, a.y + a.h - y);
      if (dir.includes("w") && x < a.x) { ww -= a.x - x; x = a.x; }
      wm.getState().setRect(win.id, { x, y, w: ww, h });
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };

  const titleMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const s = wm.getState();
    s.focus(win.id);
    const n = workspaceCount();
    useUi.getState().showMenu(e.clientX, e.clientY, [
      { label: "Ask agent about this window", icon: <Bot className="h-3.5 w-3.5" />, onClick: () => askAboutWindow() },
      { separator: true },
      { label: "Minimize", icon: <Minus className="h-3.5 w-3.5" />, onClick: () => s.minimize(win.id) },
      { label: win.maximized || win.snapped ? "Restore" : "Maximize", icon: <Maximize2 className="h-3.5 w-3.5" />, onClick: () => s.toggleMaximize(win.id) },
      { label: win.shaded ? "Unroll" : "Roll up to title bar", icon: <ChevronsUp className="h-3.5 w-3.5" />, onClick: () => s.toggleShade(win.id) },
      ...Array.from({ length: n }, (_, i) => i).filter((i) => i !== win.workspace).slice(0, 8).map((i) => ({ label: `Move to workspace ${i + 1}`, icon: <MoveRight className="h-3.5 w-3.5" />, onClick: () => s.moveToWorkspace(win.id, i) })),
      { separator: true },
      { label: "Close", icon: <X className="h-3.5 w-3.5" />, danger: true, onClick: () => s.close(win.id) },
    ]);
  };

  const onDouble = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    const a = appearance().windows.doubleClick;
    if (a === "maximize") wm.getState().toggleMaximize(win.id);
    else if (a === "shade") wm.getState().toggleShade(win.id);
  };

  if (!app) return null;
  const Body = app.component;
  const full = win.maximized;
  const style = w.buttons;
  const btn = (kind: "min" | "max" | "close") => {
    const act = () => (kind === "min" ? wm.getState().minimize(win.id) : kind === "max" ? wm.getState().toggleMaximize(win.id) : wm.getState().close(win.id));
    const label = kind === "min" ? "Minimize" : kind === "max" ? (full || win.snapped ? "Restore" : "Maximize") : "Close";
    const Ic = kind === "min" ? Minus : kind === "max" ? (full ? Minimize2 : Maximize2) : X;
    if (style === "mac") {
      const bg = kind === "min" ? "#febc2e" : kind === "max" ? "#28c840" : "#ff5f57";
      return <button key={kind} aria-label={label} title={label} onClick={act} className="oa-wb-mac" style={{ background: bg }}><Ic strokeWidth={3} /></button>;
    }
    if (style === "windows") return <button key={kind} aria-label={label} title={label} onClick={act} className={`oa-wb-win ${kind === "close" ? "oa-wb-close" : ""}`}><Ic className="h-3.5 w-3.5" /></button>;
    if (style === "minimal") return <button key={kind} aria-label={label} title={label} onClick={act} className={`oa-wb-min ${kind === "close" ? "hover:!bg-red-500/80 hover:!text-white" : ""}`}><Ic className="h-3 w-3" /></button>;
    return <button key={kind} aria-label={label} title={label} onClick={act} className={`oa-wbtn ${kind === "close" ? "hover:bg-red-500/80 hover:text-white" : "hover:bg-[var(--oa-hover)]"}`}><Ic className="h-3.5 w-3.5" /></button>;
  };
  const buttons = (
    <div className={`flex items-center ${style === "mac" ? "gap-2" : style === "windows" ? "-mr-3 self-stretch" : "gap-1"}`}>
      {style === "mac" ? [btn("close"), btn("min"), btn("max")] : [btn("min"), btn("max"), btn("close")]}
    </div>
  );

  return (
    <section
      onPointerDownCapture={() => !active && wm.getState().focus(win.id)}
      onPointerEnter={() => { if (w.focusFollowsMouse && !active && !win.minimized) wm.getState().focus(win.id); }}
      aria-label={win.title || appName}
      className={`oa-win oa-glass fixed flex flex-col overflow-hidden ${active ? "oa-win-active" : ""} ${w.animations ? "oa-win-in" : ""}`}
      style={{
        left: win.x,
        top: win.y,
        width: win.w,
        height: win.shaded ? titleH + 2 : win.h,
        zIndex: win.z,
        display: visible && !win.minimized ? "flex" : "none",
        borderRadius: full ? 0 : undefined,
        transition: drag.current ? "none" : "box-shadow .2s, opacity .2s, height calc(.18s * var(--oa-dur))",
        opacity: active ? 1 : 0.97,
      }}
    >
      <header
        className="flex shrink-0 select-none items-center gap-2 border-b border-[var(--oa-border)] bg-[var(--oa-sunken)] px-3"
        style={{ height: titleH, touchAction: "none", cursor: "default" }}
        onPointerDown={onTitleDown}
        onPointerMove={onTitleMove}
        onPointerUp={onTitleUp}
        onDoubleClick={onDouble}
        onContextMenu={titleMenu}
      >
        {style === "mac" && buttons}
        <AppGlyph appId={win.appId} size={16} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--oa-text-primary)]">{win.title}</span>
        {style !== "mac" && buttons}
      </header>
      <div className="relative min-h-0 flex-1 overflow-hidden" style={{ display: win.shaded ? "none" : undefined }}>
        <AppBoundary name={app.name}>
          <Body win={win} args={win.args} />
        </AppBoundary>
        {!active && <div className="absolute inset-0" onPointerDown={() => wm.getState().focus(win.id)} />}
      </div>
      {!full && !win.shaded &&
        HANDLES.map((h) => (
          <div key={h.dir} onPointerDown={startResize(h.dir)} className={`absolute z-10 ${h.cls}`} style={{ cursor: h.cursor, touchAction: "none" }} />
        ))}
    </section>
  );
}

export function SnapPreview() {
  const zone = useSnapPreview((s) => s.zone);
  if (!zone) return null;
  const a = workArea();
  let r = { x: a.x, y: a.y, w: a.w, h: a.h };
  if (zone !== "max") {
    const hw = Math.floor(a.w / 2);
    const hh = Math.floor(a.h / 2);
    const left = zone.includes("left");
    const top = zone.includes("top");
    const quarter = zone.includes("-");
    r = {
      x: left ? a.x : a.x + hw,
      y: quarter ? (top ? a.y : a.y + hh) : a.y,
      w: left ? hw : a.w - hw,
      h: quarter ? hh : a.h,
    };
  }
  return (
    <div
      className="pointer-events-none fixed rounded-2xl border-2 border-[var(--oa-accent)] bg-[var(--oa-accent)]/15 backdrop-blur-sm transition-all duration-150"
      style={{ left: r.x + 6, top: r.y + 6, width: r.w - 12, height: r.h - 12, zIndex: 9000 }}
    />
  );
}

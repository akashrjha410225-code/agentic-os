"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { LayoutGrid, Palette, Pin, PinOff, Plus, X } from "lucide-react";
import { DOCK_MARGIN, useAppearance } from "@/os/appearance";
import { useAppName } from "@/os/icons";
import { usePrefs } from "@/os/prefs";
import { DEFAULT_DOCK, getApp } from "@/os/registry";
import { useUi } from "@/os/ui";
import { useWm } from "@/os/wm";
import { AppIcon } from "./AppIcon";

export const getPinned = (pref?: string[]) => (pref?.length ? pref : DEFAULT_DOCK).filter((id) => getApp(id));
export function reorder<T>(arr: T[], from: number, to: number): T[] {
  const n = [...arr];
  const [x] = n.splice(from, 1);
  n.splice(to, 0, x);
  return n;
}

function DockLabel({ appId }: { appId: string }) {
  return <>{useAppName(appId)}</>;
}

export function Dock() {
  const wm = useWm();
  const ui = useUi();
  const d = useAppearance((s) => s.a.dock);
  const size = useAppearance((s) => s.a.icons.dockSize);
  const panel = useAppearance((s) => s.a.panel);
  const pinnedPref = usePrefs((s) => s.prefs.dock_pinned);
  const setPref = usePrefs((s) => s.set);
  const pinned = getPinned(pinnedPref);
  const runningOnly = Array.from(new Set(wm.windows.map((w) => w.appId))).filter((id) => !pinned.includes(id) && getApp(id));
  const ids = [...pinned, ...runningOnly];
  const horizontal = d.position === "bottom" || d.position === "top";
  const [shown, setShown] = useState(true);
  const [drag, setDrag] = useState<{ id: string; over: number } | null>(null);
  const hideT = useRef<ReturnType<typeof setTimeout> | null>(null);
  const navRef = useRef<HTMLElement>(null);

  const reveal = useCallback((v: boolean) => {
    if (hideT.current) clearTimeout(hideT.current);
    if (v) setShown(true);
    else hideT.current = setTimeout(() => setShown(false), 450);
  }, []);
  useEffect(() => { setShown(!d.autoHide); }, [d.autoHide]);
  const hidden = d.autoHide && !shown;

  const click = (appId: string) => {
    const mine = wm.windows.filter((w) => w.appId === appId);
    const here = mine.filter((w) => w.workspace === wm.workspace);
    if (!mine.length) return void wm.open(appId);
    if (!here.length) {
      wm.moveToWorkspace(mine[0].id, wm.workspace);
      return wm.focus(mine[0].id);
    }
    const top = here.reduce((a, b) => (a.z > b.z ? a : b));
    if (wm.focusedId() === top.id && here.length === 1) wm.minimize(top.id);
    else wm.focus(top.id);
  };

  const menu = (e: React.MouseEvent, appId: string) => {
    e.preventDefault();
    const app = getApp(appId)!;
    const isPinned = pinned.includes(appId);
    const mine = wm.windows.filter((w) => w.appId === appId);
    ui.showMenu(e.clientX, d.position === "bottom" ? e.clientY - 150 : e.clientY, [
      { label: `New ${app.name} window`, icon: <Plus className="h-3.5 w-3.5" />, onClick: () => wm.open(appId) },
      ...(mine.length ? [{ label: "Close all windows", icon: <X className="h-3.5 w-3.5" />, onClick: () => wm.closeApp(appId), danger: true }] : []),
      { separator: true },
      isPinned
        ? { label: "Unpin from dock", icon: <PinOff className="h-3.5 w-3.5" />, onClick: () => setPref({ dock_pinned: pinned.filter((x) => x !== appId) }) }
        : { label: "Pin to dock", icon: <Pin className="h-3.5 w-3.5" />, onClick: () => setPref({ dock_pinned: [...pinned, appId] }) },
      { label: "Customize icon…", icon: <Palette className="h-3.5 w-3.5" />, onClick: () => wm.open("settings", { section: "icons", editApp: appId }) },
      { label: "Dock settings…", icon: <LayoutGrid className="h-3.5 w-3.5" />, onClick: () => wm.open("settings", { section: "dock" }) },
    ]);
  };

  /* magnification: scale icons by distance from the pointer along the dock axis */
  const onMove = (e: React.PointerEvent) => {
    if (!d.magnify || !navRef.current || drag) return;
    const k = d.magnifyStrength / 100;
    const p = horizontal ? e.clientX : e.clientY;
    navRef.current.querySelectorAll<HTMLElement>("[data-dock-item]").forEach((el) => {
      const r = el.getBoundingClientRect();
      const c = horizontal ? r.left + r.width / 2 : r.top + r.height / 2;
      const t = Math.max(0, 1 - Math.abs(p - c) / (size * 2.2));
      const s = 1 + k * t * t * 1.4;
      const lift = (s - 1) * size * 0.5;
      const dx = d.position === "left" ? lift : d.position === "right" ? -lift : 0;
      const dy = d.position === "bottom" ? -lift : d.position === "top" ? lift : 0;
      const ic = el.firstElementChild as HTMLElement;
      ic.style.transform = `translate(${dx}px,${dy}px) scale(${s})`;
      ic.style.transition = "transform 60ms linear";
    });
  };
  const onLeave = () => {
    navRef.current?.querySelectorAll<HTMLElement>("[data-dock-item]").forEach((el) => {
      const ic = el.firstElementChild as HTMLElement;
      ic.style.transform = "";
      ic.style.transition = "transform 180ms ease-out";
    });
    if (d.autoHide) reveal(false);
  };

  // position of the dock container
  const pOff = panel.autoHide ? 0 : panel.height;
  const wrap: React.CSSProperties = { position: "fixed", zIndex: 8000, display: "flex", pointerEvents: "none" };
  if (d.position === "bottom") Object.assign(wrap, { left: 0, right: 0, justifyContent: "center", bottom: DOCK_MARGIN + (panel.position === "bottom" ? pOff : 0) });
  if (d.position === "top") Object.assign(wrap, { left: 0, right: 0, justifyContent: "center", top: DOCK_MARGIN + (panel.position === "top" ? pOff : 0) });
  if (d.position === "left") Object.assign(wrap, { left: DOCK_MARGIN, top: panel.position === "top" ? pOff : 0, bottom: panel.position === "bottom" ? pOff : 0, alignItems: "center" });
  if (d.position === "right") Object.assign(wrap, { right: DOCK_MARGIN, top: panel.position === "top" ? pOff : 0, bottom: panel.position === "bottom" ? pOff : 0, alignItems: "center" });
  const hideShift = { bottom: "translateY(calc(100% + 40px))", top: "translateY(calc(-100% - 40px))", left: "translateX(calc(-100% - 40px))", right: "translateX(calc(100% + 40px))" }[d.position];
  const tip = { bottom: "-top-8 left-1/2 -translate-x-1/2", top: "top-full mt-1 left-1/2 -translate-x-1/2", left: "left-full ml-2 top-1/2 -translate-y-1/2", right: "right-full mr-2 top-1/2 -translate-y-1/2" }[d.position];
  const showLabels = d.labels === "always" && horizontal;
  const hover = { bottom: "0px,-6px", top: "0px,6px", left: "6px,0px", right: "-6px,0px" }[d.position];
  const edgeStrip: React.CSSProperties = { position: "fixed", zIndex: 7999, ...(horizontal ? { left: 0, right: 0, height: 6 } : { top: 0, bottom: 0, width: 6 }), [d.position]: 0 };

  return (
    <>
      {d.autoHide && <div style={edgeStrip} onPointerEnter={() => reveal(true)} aria-hidden />}
      <div style={wrap}>
        <nav ref={navRef} aria-label="Dock" onPointerMove={onMove} onPointerLeave={onLeave} onPointerEnter={() => d.autoHide && reveal(true)}
          className="oa-dock pointer-events-auto flex items-center"
          style={{
            flexDirection: horizontal ? "row" : "column", gap: d.spacing, padding: 8, borderRadius: d.radius,
            background: "var(--oa-dock-bg)", border: "1px solid var(--oa-border)", boxShadow: "var(--oa-shadow)",
            backdropFilter: "blur(var(--oa-blur))", WebkitBackdropFilter: "blur(var(--oa-blur))",
            transform: hidden ? hideShift : undefined, opacity: hidden ? 0 : 1,
            transition: "transform calc(.25s * var(--oa-dur)) ease, opacity calc(.2s * var(--oa-dur))",
            ["--hov" as string]: hover,
          }}>
          {ids.map((id, idx) => {
            const mine = wm.windows.filter((w) => w.appId === id);
            const isFocused = mine.some((w) => w.id === wm.focusedId());
            const canDrag = pinned.includes(id);
            const ind = d.indicator;
            const indStyle: React.CSSProperties = ind === "underline"
              ? { height: 2, width: size * 0.7, background: mine.length ? (isFocused ? "var(--oa-accent)" : "var(--oa-text-secondary)") : "transparent" }
              : ind === "glow"
                ? { height: 4, width: isFocused ? 16 : 6, background: mine.length ? "var(--oa-accent)" : "transparent", boxShadow: mine.length ? "0 0 8px var(--oa-accent)" : undefined, opacity: isFocused ? 1 : 0.6 }
                : { height: 4, width: isFocused ? 12 : 4, background: mine.length ? (isFocused ? "var(--oa-accent)" : "var(--oa-text-secondary)") : "transparent" };
            return (
              <React.Fragment key={id}>
                {drag && drag.over === idx && drag.id !== id && <span className="shrink-0 rounded-full bg-[var(--oa-accent)]" style={horizontal ? { width: 3, height: size * 0.7 } : { height: 3, width: size * 0.7 }} />}
                <button data-dock-item onClick={() => click(id)} onContextMenu={(e) => menu(e, id)} aria-label={getApp(id)?.name}
                  draggable={canDrag}
                  onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", id); setDrag({ id, over: idx }); }}
                  onDragOver={(e) => { if (drag && canDrag) { e.preventDefault(); if (drag.over !== idx) setDrag({ ...drag, over: idx }); } }}
                  onDrop={(e) => { e.preventDefault(); if (drag && canDrag) { const from = pinned.indexOf(drag.id); if (from >= 0) setPref({ dock_pinned: reorder(pinned, from, Math.min(idx, pinned.length - 1)) }); } setDrag(null); }}
                  onDragEnd={() => setDrag(null)}
                  className="oa-dock-item group relative flex items-center"
                  style={{ flexDirection: horizontal ? "column" : "row", opacity: drag?.id === id ? 0.4 : 1 }}>
                  <span className={`oa-dock-icon flex ${d.magnify ? "" : "oa-dock-hover"}`} style={{ transformOrigin: { bottom: "50% 100%", top: "50% 0%", left: "0% 50%", right: "100% 50%" }[d.position], transition: "transform .15s" }}>
                    <AppIcon appId={id} size={size} />
                  </span>
                  {ind !== "none" && (
                    <span className="rounded-full transition-all" style={{ ...indStyle, ...(horizontal ? { marginTop: 4 } : { [d.position === "left" ? "marginLeft" : "marginRight"]: 4, order: d.position === "left" ? -1 : 1, width: indStyle.height, height: typeof indStyle.width === "number" ? indStyle.width : undefined }) }} />
                  )}
                  {showLabels && <span className="mt-0.5 max-w-[72px] truncate text-[10px] leading-3 text-[var(--oa-text-secondary)]"><DockLabel appId={id} /></span>}
                  {d.labels !== "never" && !showLabels && (
                    <span className={`pointer-events-none absolute z-10 whitespace-nowrap rounded-md bg-black/80 px-2 py-0.5 text-[11px] text-white opacity-0 transition-opacity group-hover:opacity-100 ${tip}`}><DockLabel appId={id} /></span>
                  )}
                </button>
              </React.Fragment>
            );
          })}
          {d.showLauncher && (
            <>
              <span className="shrink-0 bg-[var(--oa-border)]" style={horizontal ? { width: 1, height: size * 0.75, margin: "0 4px 6px" } : { height: 1, width: size * 0.75, margin: "4px 0" }} />
              <button onClick={() => ui.setLauncher(true)} aria-label="Show all apps" title="All apps"
                className="oa-dock-item oa-dock-hover mb-[1px] flex shrink-0 items-center justify-center transition hover:bg-[var(--oa-hover-strong)]"
                style={{ width: size, height: size, borderRadius: "29%", background: "var(--oa-hover)", boxShadow: "inset 0 0 0 1px var(--oa-border)", marginBottom: horizontal ? 8 : 0 }}>
                <LayoutGrid style={{ width: size * 0.5, height: size * 0.5 }} />
              </button>
            </>
          )}
        </nav>
      </div>
    </>
  );
}

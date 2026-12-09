"use client";
import React, { useState } from "react";
import { GripVertical, Plus, X } from "lucide-react";
import { useAppearance } from "@/os/appearance";
import { resolveIcon } from "@/os/icons";
import { usePrefs } from "@/os/prefs";
import { APPS, DEFAULT_DOCK } from "@/os/registry";
import { AppIcon } from "@/shell/AppIcon";
import { getPinned, reorder } from "@/shell/Dock";
import { btnCls, cx, inputCls } from "../_ui";
import { Card, PageHead, Row, SegRow, SelectRow, SliderRow, Sub, ToggleRow } from "./parts";

function PinnedEditor() {
  const a = useAppearance((s) => s.a);
  const pref = usePrefs((s) => s.prefs.dock_pinned);
  const set = usePrefs((s) => s.set);
  const pinned = getPinned(pref);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const addable = APPS.filter((x) => !pinned.includes(x.id));
  return (
    <>
      <Sub>Pinned apps</Sub>
      <Card>
        {pinned.map((id, i) => (
          <div key={id} draggable onDragStart={() => setDrag(i)} onDragOver={(e) => { e.preventDefault(); setOver(i); }} onDragEnd={() => { setDrag(null); setOver(null); }}
            onDrop={() => { if (drag !== null && drag !== i) set({ dock_pinned: reorder(pinned, drag, i) }); setDrag(null); setOver(null); }}
            className={cx("flex items-center gap-3 px-3 py-1.5", over === i && drag !== null && drag !== i && "bg-[var(--oa-accent)]/15", drag === i && "opacity-40")}>
            <GripVertical className="h-4 w-4 cursor-grab text-[var(--oa-text-secondary)]" aria-hidden />
            <AppIcon appId={id} size={28} />
            <span className="flex-1 truncate text-sm">{resolveIcon(a, id).name}</span>
            <button type="button" aria-label="Move up" disabled={i === 0} className={btnCls.icon} onClick={() => set({ dock_pinned: reorder(pinned, i, i - 1) })}>↑</button>
            <button type="button" aria-label="Move down" disabled={i === pinned.length - 1} className={btnCls.icon} onClick={() => set({ dock_pinned: reorder(pinned, i, i + 1) })}>↓</button>
            <button type="button" aria-label={`Unpin ${id}`} className={btnCls.icon} onClick={() => set({ dock_pinned: pinned.filter((x) => x !== id) })}><X className="h-4 w-4" /></button>
          </div>
        ))}
        <div className="flex items-center gap-2 px-3 py-2">
          <Plus className="h-4 w-4 text-[var(--oa-text-secondary)]" />
          <select aria-label="Pin an app" className={cx(inputCls, "max-w-[14rem]")} value="" onChange={(e) => e.target.value && set({ dock_pinned: [...pinned, e.target.value] })}>
            <option value="">Add an app…</option>
            {addable.map((x) => <option key={x.id} value={x.id}>{resolveIcon(a, x.id).name}</option>)}
          </select>
          <button type="button" className={cx(btnCls.ghost, "ml-auto")} onClick={() => set({ dock_pinned: [...DEFAULT_DOCK] })}>Restore defaults</button>
        </div>
      </Card>
    </>
  );
}

export function DockPage() {
  const d = useAppearance((s) => s.a.dock);
  const upd = useAppearance((s) => s.update);
  const reset = useAppearance((s) => s.resetGroup);
  const u = (p: Partial<typeof d>) => upd("dock", p);
  const horiz = d.position === "bottom" || d.position === "top";
  return (
    <>
      <PageHead title="Dock" desc="Position, behaviour and look of the dock. Size is under Icons." onReset={() => reset("dock")} />
      <Card>
        <SegRow label="Position" value={d.position} onChange={(v) => u({ position: v })} options={[{ id: "bottom", label: "Bottom" }, { id: "left", label: "Left" }, { id: "right", label: "Right" }, { id: "top", label: "Top" }]} />
        <ToggleRow label="Auto-hide" hint="Slides away; move the pointer to the screen edge to bring it back" checked={d.autoHide} onChange={(v) => u({ autoHide: v })} />
        <ToggleRow label="Magnification" hint="Icons grow near the pointer" checked={d.magnify} onChange={(v) => u({ magnify: v })} />
        {d.magnify && <SliderRow label="Magnification strength" min={10} max={150} value={d.magnifyStrength} suffix="%" onChange={(v) => u({ magnifyStrength: v })} />}
        <SegRow label="Running indicators" value={d.indicator} onChange={(v) => u({ indicator: v })} options={[{ id: "dot", label: "Dot" }, { id: "underline", label: "Line" }, { id: "glow", label: "Glow" }, { id: "none", label: "None" }]} />
        <SegRow label="Labels" hint={d.labels === "always" && !horiz ? "Always-on labels need a top or bottom dock; tooltips are used instead" : undefined} value={d.labels} onChange={(v) => u({ labels: v })} options={[{ id: "hover", label: "On hover" }, { id: "always", label: "Always" }, { id: "never", label: "Never" }]} />
        <ToggleRow label="Show launcher button" checked={d.showLauncher} onChange={(v) => u({ showLauncher: v })} />
        <SliderRow label="Opacity" hint="Reset to follow the theme" min={10} max={100} value={d.opacity ?? 72} suffix="%" onChange={(v) => u({ opacity: v })} onReset={d.opacity != null ? () => u({ opacity: null }) : undefined} />
        <SliderRow label="Icon spacing" min={0} max={24} value={d.spacing} suffix="px" onChange={(v) => u({ spacing: v })} />
        <SliderRow label="Corner radius" min={0} max={40} value={d.radius} suffix="px" onChange={(v) => u({ radius: v })} />
      </Card>
      <PinnedEditor />
    </>
  );
}

export function PanelPage() {
  const p = useAppearance((s) => s.a.panel);
  const dt = useAppearance((s) => s.a.datetime);
  const upd = useAppearance((s) => s.update);
  const reset = useAppearance((s) => s.resetGroup);
  const u = (x: Partial<typeof p>) => upd("panel", x);
  const tray = (k: keyof typeof p.tray, label: string) => <ToggleRow key={k} label={label} checked={p.tray[k]} onChange={(v) => u({ tray: { ...p.tray, [k]: v } })} />;
  return (
    <>
      <PageHead title="Top panel" desc="The system bar: clock, tray and workspace indicators." onReset={() => { reset("panel"); }} />
      <Card>
        <SegRow label="Position" value={p.position} onChange={(v) => u({ position: v })} options={[{ id: "top", label: "Top" }, { id: "bottom", label: "Bottom" }]} />
        <SliderRow label="Height" min={28} max={56} value={p.height} suffix="px" onChange={(v) => u({ height: v })} />
        <SliderRow label="Opacity" hint="Reset to the default frosted look" min={0} max={100} value={p.opacity ?? 35} suffix="%" onChange={(v) => u({ opacity: v })} onReset={p.opacity != null ? () => u({ opacity: null }) : undefined} />
        <SliderRow label="Blur" min={0} max={40} value={p.blur} suffix="px" onChange={(v) => u({ blur: v })} />
        <ToggleRow label="Auto-hide" hint="Reveal by moving the pointer to the screen edge" checked={p.autoHide} onChange={(v) => u({ autoHide: v })} />
        <ToggleRow label="Show active app name" checked={p.showAppName} onChange={(v) => u({ showAppName: v })} />
      </Card>
      <Sub>Clock</Sub>
      <Card>
        <SegRow label="Clock position" value={p.clockPos} onChange={(v) => u({ clockPos: v })} options={[{ id: "center", label: "Centre" }, { id: "left", label: "Left" }]} />
        <SegRow label="Time format" value={dt.hour12} onChange={(v) => upd("datetime", { hour12: v })} options={[{ id: "auto", label: "Auto" }, { id: "12", label: "12 hour" }, { id: "24", label: "24 hour" }]} />
        <ToggleRow label="Show seconds" checked={p.seconds} onChange={(v) => u({ seconds: v })} />
        <SegRow label="Date format" value={p.dateFormat} onChange={(v) => u({ dateFormat: v })} options={[{ id: "short", label: "Short" }, { id: "long", label: "Long" }, { id: "numeric", label: "Numeric" }, { id: "none", label: "Hidden" }]} />
        <ToggleRow label="Show weekday" checked={p.weekday} onChange={(v) => u({ weekday: v })} />
      </Card>
      <Sub>Tray items</Sub>
      <Card>{tray("search", "Search button")}{tray("workspaces", "Workspace dots")}{tray("agent", "Agent status & running tasks")}{tray("voice", "Voice status")}{tray("network", "Network")}{tray("volume", "Volume")}{tray("battery", "Battery percentage")}</Card>
    </>
  );
}

export function WindowsPage() {
  const w = useAppearance((s) => s.a.windows);
  const radius = useAppearance((s) => s.a.theme.radius);
  const upd = useAppearance((s) => s.update);
  const reset = useAppearance((s) => s.resetGroup);
  const u = (x: Partial<typeof w>) => upd("windows", x);
  return (
    <>
      <PageHead title="Windows" desc="Title bars, snapping, animations and workspaces." onReset={() => reset("windows")} />
      <Sub>Appearance</Sub>
      <Card>
        <SelectRow label="Title-bar buttons" value={w.buttons} onChange={(v) => u({ buttons: v })} options={[{ id: "modern", label: "Modern (right)" }, { id: "mac", label: "macOS traffic lights (left)" }, { id: "windows", label: "Windows (right)" }, { id: "minimal", label: "Minimal" }]} />
        <SliderRow label="Title bar height" min={28} max={56} value={w.titleHeight} suffix="px" onChange={(v) => u({ titleHeight: v })} />
        <SliderRow label="Corner radius" hint="Reset to follow the theme radius" min={0} max={32} value={w.radius ?? radius} suffix="px" onChange={(v) => u({ radius: v })} onReset={w.radius != null ? () => u({ radius: null }) : undefined} />
        <SliderRow label="Shadow strength" min={0} max={200} value={w.shadow} suffix="%" onChange={(v) => u({ shadow: v })} />
        <ToggleRow label="Window border" checked={w.border} onChange={(v) => u({ border: v })} />
        <SliderRow label="Translucency (opacity)" hint="Reset to follow the theme" min={20} max={100} value={w.opacity ?? 72} suffix="%" onChange={(v) => u({ opacity: v })} onReset={w.opacity != null ? () => u({ opacity: null }) : undefined} />
        <SliderRow label="Window blur" hint="Reset to follow the theme blur" min={0} max={40} value={w.blur ?? 12} suffix="px" onChange={(v) => u({ blur: v })} onReset={w.blur != null ? () => u({ blur: null }) : undefined} />
      </Card>
      <Sub>Behaviour</Sub>
      <Card>
        <ToggleRow label="Animations" checked={w.animations} onChange={(v) => u({ animations: v })} />
        {w.animations && <SliderRow label="Animation speed" min={0.5} max={3} step={0.25} value={w.speed} suffix="×" onChange={(v) => u({ speed: v })} />}
        <ToggleRow label="Focus follows mouse" hint="Hovering a window focuses it" checked={w.focusFollowsMouse} onChange={(v) => u({ focusFollowsMouse: v })} />
        <SelectRow label="Double-click title bar" value={w.doubleClick} onChange={(v) => u({ doubleClick: v })} options={[{ id: "maximize", label: "Maximize / restore" }, { id: "shade", label: "Roll up (shade)" }, { id: "none", label: "Do nothing" }]} />
        <SelectRow label="Default window size" value={w.sizing} onChange={(v) => u({ sizing: v })} options={[{ id: "default", label: "App default" }, { id: "large", label: "Large (85% of screen)" }, { id: "maximized", label: "Open maximized" }]} />
        <ToggleRow label="Remember window positions" hint="Re-open each app where you left it" checked={w.remember} onChange={(v) => u({ remember: v })} />
        <SliderRow label="Edge resistance" hint="Windows stick to screen edges when dragged near them (0 = off)" min={0} max={60} value={w.edgeResistance} suffix="px" onChange={(v) => u({ edgeResistance: v })} />
      </Card>
      <Sub>Snapping</Sub>
      <Card>
        <ToggleRow label="Snap to edges" hint="Drag to a screen edge or corner to tile" checked={w.snapEnabled} onChange={(v) => u({ snapEnabled: v })} />
        {w.snapEnabled && <SliderRow label="Snap sensitivity" hint="Distance from the edge that triggers snapping" min={4} max={48} value={w.snapSensitivity} suffix="px" onChange={(v) => u({ snapSensitivity: v })} />}
      </Card>
      <Sub>Workspaces</Sub>
      <Card><SliderRow label="Number of workspaces" min={1} max={9} value={w.workspaces} onChange={(v) => u({ workspaces: v })} /></Card>
    </>
  );
}

export function DesktopPage() {
  const d = useAppearance((s) => s.a.desktop);
  const upd = useAppearance((s) => s.update);
  const reset = useAppearance((s) => s.resetGroup);
  const u = (x: Partial<typeof d>) => upd("desktop", x);
  const items: [string, string][] = [["ask", "Ask agent"], ["terminal", "New terminal"], ["note", "New note"], ["files", "Files"], ["wallpaper", "Change wallpaper"], ["activities", "Activities"], ["settings", "Settings"], ["lock", "Lock screen"]];
  return (
    <>
      <PageHead title="Desktop" desc="Widgets and the right-click menu." onReset={() => reset("desktop")} />
      <Sub>Widgets</Sub>
      <Card>
        <ToggleRow label="Show widgets" checked={d.widgets} onChange={(v) => u({ widgets: v })} />
        {d.widgets && (
          <>
            <ToggleRow label="Clock & greeting" checked={d.clock} onChange={(v) => u({ clock: v })} />
            <ToggleRow label="System monitor" checked={d.system} onChange={(v) => u({ system: v })} />
            <ToggleRow label="Agent activity" checked={d.agent} onChange={(v) => u({ agent: v })} />
            <Row label="Position" stack>
              <div className="grid w-40 grid-cols-2 gap-1.5" role="radiogroup" aria-label="Widget position">
                {(["top-left", "top-right", "bottom-left", "bottom-right"] as const).map((p) => (
                  <button key={p} type="button" role="radio" aria-checked={d.position === p} aria-label={p.replace("-", " ")} onClick={() => u({ position: p })}
                    className={cx("relative h-12 rounded-lg border", d.position === p ? "border-[var(--oa-accent)] bg-[var(--oa-accent)]/10" : "border-[var(--oa-border)]")}>
                    <span className={cx("absolute h-3 w-5 rounded-sm bg-[var(--oa-accent)]", p.includes("top") ? "top-1" : "bottom-1", p.includes("left") ? "left-1" : "right-1")} />
                  </button>
                ))}
              </div>
            </Row>
          </>
        )}
      </Card>
      <Sub>Desktop right-click menu</Sub>
      <Card>
        <ToggleRow label="Enable menu" hint="Turn off to disable the menu entirely" checked={d.menu} onChange={(v) => u({ menu: v })} />
        {d.menu && items.map(([k, l]) => <ToggleRow key={k} label={l} checked={d.menuItems[k] !== false} onChange={(v) => u({ menuItems: { ...d.menuItems, [k]: v } })} />)}
      </Card>
    </>
  );
}

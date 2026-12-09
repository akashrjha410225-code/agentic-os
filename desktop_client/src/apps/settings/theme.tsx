"use client";
import React, { useState } from "react";
import { Check, FileImage, Folder, ImageIcon, Moon, Pencil, Sun, Trash2 } from "lucide-react";
import { api } from "@/os/api";
import { useAppearance, type WallpaperPrefLike } from "@/os/appearance";
import { usePrefs } from "@/os/prefs";
import { playSound, type SoundKind } from "@/os/sounds";
import { WALLPAPERS, getWallpaper } from "@/os/wallpapers";
import { onColor, rgba } from "@/theme/color";
import { allThemes, findTheme } from "@/theme/compute";
import { ACCENT_PRESETS, BUILTIN_THEMES, FONT_STACKS, MONO_STACKS, type ThemeDef } from "@/theme/themes";
import { btnCls, cx, inputCls, Segmented } from "../_ui";
import { Card, ColorField, PageHead, Row, SegRow, SelectRow, SliderRow, Sub, ToggleRow } from "./parts";
import { FilePicker } from "./pickers";

function PreviewCard({ t, accent }: { t: ThemeDef; accent?: string }) {
  const ac = accent ?? t.accent;
  const vars = { background: t.bg, color: t.text } as React.CSSProperties;
  return (
    <div className="overflow-hidden rounded-xl border p-2" style={{ ...vars, borderColor: rgba(t.border, t.borderAlpha) }}>
      <div className="flex gap-2">
        <div className="w-16 rounded-lg p-1.5" style={{ background: rgba(t.surface2, 0.9), border: `1px solid ${rgba(t.border, t.borderAlpha)}` }}>
          <div className="mb-1 h-1.5 w-8 rounded" style={{ background: ac }} /><div className="h-1.5 w-10 rounded" style={{ background: t.textDim, opacity: 0.5 }} />
        </div>
        <div className="flex-1 rounded-lg p-2" style={{ background: rgba(t.surface, 0.95), border: `1px solid ${rgba(t.border, t.borderAlpha)}` }}>
          <div className="text-[11px] font-semibold" style={{ color: t.text }}>Window title</div>
          <div className="text-[10px]" style={{ color: t.textDim }}>Secondary text</div>
          <div className="mt-1.5 flex flex-wrap gap-1">
            <span className="rounded px-1.5 py-0.5 text-[9px] font-semibold" style={{ background: ac, color: onColor(ac) }}>Accent</span>
            <span className="rounded px-1.5 py-0.5 text-[9px] font-semibold text-white" style={{ background: t.danger }}>Danger</span>
            <span className="rounded px-1.5 py-0.5 text-[9px] font-semibold text-white" style={{ background: t.success }}>OK</span>
          </div>
        </div>
      </div>
    </div>
  );
}

const COLOR_KEYS: [keyof ThemeDef, string][] = [["bg", "Background"], ["surface", "Surface"], ["surface2", "Secondary surface"], ["elevated", "Elevated (menus)"], ["border", "Border"], ["text", "Text"], ["textDim", "Dim text"], ["accent", "Accent"], ["danger", "Danger"], ["success", "Success"]];

function ThemeEditor({ base, onClose }: { base: ThemeDef; onClose: () => void }) {
  const upd = useAppearance((s) => s.update);
  const a = useAppearance((s) => s.a);
  const [t, setT] = useState<ThemeDef>(base);
  const [name, setName] = useState(base.custom ? base.name : `${base.name} copy`);
  const set = (k: keyof ThemeDef, v: string) => setT({ ...t, [k]: v });
  const save = () => {
    const id = base.custom ? base.id : `custom:${Date.now().toString(36)}`;
    const def: ThemeDef = { ...t, id, name: name.trim() || "My theme", custom: true };
    upd("theme", { custom: { ...a.theme.custom, [id]: def }, id, accent: null });
    onClose();
  };
  return (
    <div className="oa-glass-subtle mb-3 p-3">
      <div className="mb-2 flex items-center gap-2"><Pencil className="h-4 w-4" /><span className="text-sm font-semibold">Theme editor</span></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-2">
          <label className="block text-xs text-[var(--oa-text-secondary)]">Name<input className={cx(inputCls, "mt-1")} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="block text-xs text-[var(--oa-text-secondary)]">Based on
            <select className={cx(inputCls, "mt-1")} value="" onChange={(e) => { const b = findTheme(a, e.target.value); if (e.target.value) setT({ ...b, id: t.id }); }}>
              <option value="">Start from…</option>{allThemes(a).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </label>
          <Segmented label="Mode" value={t.mode} onChange={(m) => setT({ ...t, mode: m })} options={[{ id: "dark", label: "Dark" }, { id: "light", label: "Light" }]} />
          <div className="grid grid-cols-1 gap-1.5">
            {COLOR_KEYS.map(([k, l]) => <div key={k} className="flex items-center justify-between text-xs"><span>{l}</span><ColorField label={l} value={String(t[k])} onChange={(v) => set(k, v)} /></div>)}
          </div>
        </div>
        <div className="space-y-2">
          <div className="text-xs text-[var(--oa-text-secondary)]">Live preview</div>
          <PreviewCard t={t} />
          <div className="rounded-xl p-3 text-xs" style={{ background: t.bg, color: t.text, border: `1px solid ${rgba(t.border, t.borderAlpha)}` }}>
            <div className="mb-1 font-semibold">Typography</div>
            <p style={{ color: t.textDim }}>The quick brown fox jumps over the lazy dog.</p>
            <button type="button" className="mt-2 rounded-lg px-2.5 py-1 font-semibold" style={{ background: t.accent, color: "#fff" }}>Primary action</button>
          </div>
        </div>
      </div>
      <div className="mt-3 flex justify-end gap-2"><button type="button" className={btnCls.ghost} onClick={onClose}>Cancel</button><button type="button" className={btnCls.primary} onClick={save}>Save &amp; apply</button></div>
    </div>
  );
}

export function ThemePage() {
  const a = useAppearance((s) => s.a);
  const upd = useAppearance((s) => s.update);
  const reset = useAppearance((s) => s.resetGroup);
  const th = a.theme;
  const [editing, setEditing] = useState<ThemeDef | null>(null);
  const u = (p: Partial<typeof th>) => upd("theme", p);
  const themes = allThemes(a);
  const active = findTheme(a, th.id);
  const sch = th.schedule;
  const accent = th.accent ?? active.accent;
  return (
    <>
      <PageHead title="Theme & colour" desc="Presets, accent, auto light/dark and glass effects." onReset={() => reset("theme")} />
      <Sub>Theme</Sub>
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {themes.map((t) => {
          const on = th.id === t.id;
          return (
            <div key={t.id} className="relative">
              <button type="button" aria-pressed={on} onClick={() => u({ id: t.id, accent: null })} className={cx("w-full rounded-xl border p-2 text-left transition hover:bg-[var(--oa-hover)]", on ? "border-[var(--oa-accent)] bg-[var(--oa-accent)]/10" : "border-[var(--oa-border)]")}>
                <PreviewCard t={t} />
                <div className="mt-1.5 flex items-center justify-between text-sm font-medium">{t.name}{on && <Check className="h-3.5 w-3.5 text-[var(--oa-accent)]" />}</div>
                <div className="flex items-center gap-1 text-[10px] text-[var(--oa-text-secondary)]">{t.mode === "light" ? <Sun className="h-3 w-3" /> : <Moon className="h-3 w-3" />}{t.custom ? "Custom" : t.mode}</div>
              </button>
              {t.custom && (
                <div className="absolute right-1.5 top-1.5 flex gap-0.5">
                  <button type="button" aria-label={`Edit ${t.name}`} className={btnCls.icon} onClick={() => setEditing(t)}><Pencil className="h-3.5 w-3.5" /></button>
                  <button type="button" aria-label={`Delete ${t.name}`} className={btnCls.icon} onClick={() => { const c = { ...th.custom }; delete c[t.id]; u({ custom: c, id: th.id === t.id ? "aurora_glass" : th.id }); }}><Trash2 className="h-3.5 w-3.5" /></button>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {editing ? <ThemeEditor base={editing} onClose={() => setEditing(null)} /> : <button type="button" className={cx(btnCls.ghost, "mb-3")} onClick={() => setEditing(active)}><Pencil className="h-3.5 w-3.5" />Create custom theme from “{active.name}”</button>}

      <Sub>Accent colour</Sub>
      <Card>
        <Row label="Accent" hint={th.accent ? "Custom accent overrides the theme" : "Using the theme accent"} stack>
          <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Accent colour">
            {ACCENT_PRESETS.map((c) => <button key={c} type="button" role="radio" aria-checked={accent.toLowerCase() === c} aria-label={c} onClick={() => u({ accent: c })} className={cx("h-6 w-6 rounded-full transition hover:scale-110", accent.toLowerCase() === c && "ring-2 ring-[var(--oa-text-primary)] ring-offset-2 ring-offset-transparent")} style={{ background: c }} />)}
            <ColorField label="Custom accent" value={accent} onChange={(v) => u({ accent: v })} />
            {th.accent && <button type="button" className={btnCls.ghost} onClick={() => u({ accent: null })}>Use theme accent</button>}
          </div>
        </Row>
      </Card>

      <Sub>Auto light / dark</Sub>
      <Card>
        <SegRow label="Switch themes" value={sch.mode} onChange={(m) => u({ schedule: { ...sch, mode: m } })} options={[{ id: "off", label: "Off" }, { id: "system", label: "Follow system" }, { id: "schedule", label: "Schedule" }]} />
        {sch.mode !== "off" && (
          <>
            <SelectRow label="Light theme" value={sch.lightId} onChange={(v) => u({ schedule: { ...sch, lightId: v } })} options={themes.filter((t) => t.mode === "light").map((t) => ({ id: t.id, label: t.name }))} />
            <SelectRow label="Dark theme" value={sch.darkId} onChange={(v) => u({ schedule: { ...sch, darkId: v } })} options={themes.filter((t) => t.mode === "dark").map((t) => ({ id: t.id, label: t.name }))} />
          </>
        )}
        {sch.mode === "schedule" && (
          <Row label="Light between" hint="Dark outside this window">
            <span className="flex items-center gap-1.5"><input type="time" aria-label="Light from" className={inputCls} value={sch.from} onChange={(e) => u({ schedule: { ...sch, from: e.target.value } })} />–<input type="time" aria-label="Light until" className={inputCls} value={sch.to} onChange={(e) => u({ schedule: { ...sch, to: e.target.value } })} /></span>
          </Row>
        )}
      </Card>

      <Sub>Glass &amp; effects</Sub>
      <Card>
        <SliderRow label="Blur amount" min={0} max={40} value={th.blur} suffix="px" onChange={(v) => u({ blur: v })} />
        <SliderRow label="Glass opacity" hint="Scales how see-through every panel is" min={40} max={140} value={th.glass} suffix="%" onChange={(v) => u({ glass: v })} />
        <SliderRow label="Corner radius" min={4} max={32} value={th.radius} suffix="px" onChange={(v) => u({ radius: v })} />
        <SliderRow label="Noise / grain" min={0} max={40} value={th.noise} suffix="%" onChange={(v) => u({ noise: v })} />
        <SegRow label="Density" value={th.density} onChange={(v) => u({ density: v })} options={[{ id: "comfortable", label: "Comfortable" }, { id: "compact", label: "Compact" }]} />
      </Card>
      <span className="hidden">{BUILTIN_THEMES.length}</span>
    </>
  );
}

/* ----------------------------- Wallpaper ----------------------------- */
function WpPicker({ pref, onChange, allowSlideshow = true }: { pref: WallpaperPrefLike; onChange: (p: WallpaperPrefLike) => void; allowSlideshow?: boolean }) {
  const [pick, setPick] = useState<null | "image" | "folder">(null);
  const curId = pref.type === "aurora" ? "aurora" : pref.type === "gradient" ? pref.id : undefined;
  return (
    <>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {WALLPAPERS.map((w) => {
          const on = curId === w.id;
          return (
            <button key={w.id} type="button" aria-pressed={on} onClick={() => onChange(w.id === "aurora" ? { type: "aurora" } : { type: "gradient", id: w.id })}
              className={cx("group relative aspect-video overflow-hidden rounded-xl border transition hover:scale-[1.02]", on ? "border-[var(--oa-accent)] ring-2 ring-[var(--oa-accent)]" : "border-[var(--oa-border)]")} style={{ background: w.css }}>
              <span className="absolute inset-x-0 bottom-0 bg-black/45 px-2 py-0.5 text-left text-[11px] text-white">{w.name}{w.animated ? " · animated" : ""}</span>
              {on && <Check className="absolute right-1.5 top-1.5 h-4 w-4 rounded-full bg-[var(--oa-accent)] p-0.5 text-white" />}
            </button>
          );
        })}
        <div className={cx("flex aspect-video flex-col items-center justify-center gap-1 rounded-xl border text-xs", pref.type === "solid" ? "border-[var(--oa-accent)] ring-2 ring-[var(--oa-accent)]" : "border-[var(--oa-border)]")} style={{ background: pref.type === "solid" ? pref.color : "var(--oa-sunken)" }}>
          <span className="rounded bg-black/40 px-1.5 text-white">Solid colour</span>
          <input type="color" aria-label="Solid colour" value={pref.type === "solid" && pref.color ? pref.color : "#101426"} onChange={(e) => onChange({ type: "solid", color: e.target.value })} className="h-6 w-12 cursor-pointer rounded border-0 bg-transparent p-0" />
        </div>
        <button type="button" onClick={() => setPick("image")} className={cx("flex aspect-video flex-col items-center justify-center gap-1 rounded-xl border border-dashed text-xs transition hover:bg-[var(--oa-hover)]", pref.type === "image" ? "border-[var(--oa-accent)] ring-2 ring-[var(--oa-accent)]" : "border-[var(--oa-border)]")}>
          {pref.type === "image" ? <FileImage className="h-5 w-5" /> : <ImageIcon className="h-5 w-5" />}{pref.type === "image" ? "Image set — change" : "Choose from Files…"}
        </button>
        {allowSlideshow && (
          <button type="button" onClick={() => setPick("folder")} className={cx("flex aspect-video flex-col items-center justify-center gap-1 rounded-xl border border-dashed text-xs transition hover:bg-[var(--oa-hover)]", pref.type === "slideshow" ? "border-[var(--oa-accent)] ring-2 ring-[var(--oa-accent)]" : "border-[var(--oa-border)]")}>
            <Folder className="h-5 w-5" />{pref.type === "slideshow" ? "Slideshow — change folder" : "Slideshow from folder…"}
          </button>
        )}
      </div>
      {pref.type === "slideshow" && (
        <div className="mt-2"><SliderRow label="Change every" min={1} max={120} value={pref.interval ?? 5} suffix=" min" onChange={(v) => onChange({ ...pref, interval: v })} /><div className="px-1 text-[11px] text-[var(--oa-text-secondary)]">Folder: {pref.folder}</div></div>
      )}
      <FilePicker open={pick === "image"} onClose={() => setPick(null)} title="Choose wallpaper image" onPick={(p) => { onChange({ type: "image", path: p }); setPick(null); }} />
      <FilePicker open={pick === "folder"} kind="folder" onClose={() => setPick(null)} title="Choose slideshow folder" onPick={(p) => { onChange({ type: "slideshow", folder: p, interval: pref.interval ?? 5 }); setPick(null); }} />
    </>
  );
}

export function WallpaperPage() {
  const wp = (usePrefs((s) => s.prefs.wallpaper) as WallpaperPrefLike | undefined) ?? { type: "aurora" as const };
  const w = useAppearance((s) => s.a.wallpaper);
  const upd = useAppearance((s) => s.update);
  const reset = useAppearance((s) => s.resetGroup);
  const u = (p: Partial<typeof w>) => upd("wallpaper", p);
  const set = (p: WallpaperPrefLike) => usePrefs.getState().set({ wallpaper: p as never });
  const previewCss = wp.type === "image" || wp.type === "slideshow" ? undefined : wp.type === "solid" ? wp.color : getWallpaper(wp.type === "aurora" ? "aurora" : wp.id).css;
  const img = wp.type === "image" ? wp.path : undefined;
  return (
    <>
      <PageHead title="Wallpaper" desc="Desktop background, slideshow and lock-screen picture." onReset={() => reset("wallpaper")} />
      <div className="oa-glass-subtle mb-3 p-3">
        <div className="relative h-32 overflow-hidden rounded-xl border border-[var(--oa-border)]" style={{ background: previewCss }}>
          {img && (/* eslint-disable-next-line @next/next/no-img-element */ <img src={api.url(`/api/os/fs/raw?path=${encodeURIComponent(img)}`)} alt="Wallpaper preview" className="h-full w-full" style={{ objectFit: w.fit === "tile" ? "cover" : w.fit === "center" ? "none" : w.fit, filter: w.blur ? `blur(${w.blur / 3}px)` : undefined }} />)}
          <div className="absolute inset-0 bg-black" style={{ opacity: w.dim / 100 }} />
          <div className="oa-glass absolute bottom-3 left-3 right-3 flex h-9 items-center gap-2 px-3 text-xs"><span className="h-3 w-3 rounded-full bg-[var(--oa-accent)]" />Live preview</div>
        </div>
      </div>
      <Sub>Desktop wallpaper</Sub>
      <WpPicker pref={wp} onChange={set} />
      <Sub>Adjust</Sub>
      <Card>
        <SelectRow label="Fit (images)" value={w.fit} onChange={(v) => u({ fit: v })} options={[{ id: "cover", label: "Cover (fill)" }, { id: "contain", label: "Contain (fit)" }, { id: "center", label: "Centre" }, { id: "tile", label: "Tile" }]} />
        <SliderRow label="Blur" min={0} max={30} value={w.blur} suffix="px" onChange={(v) => u({ blur: v })} />
        <SliderRow label="Dim" min={0} max={80} value={w.dim} suffix="%" onChange={(v) => u({ dim: v })} />
      </Card>
      <Sub>Lock screen</Sub>
      <Card><SegRow label="Lock-screen wallpaper" value={w.lockMode} onChange={(v) => u({ lockMode: v })} options={[{ id: "same", label: "Same as desktop" }, { id: "custom", label: "Different" }]} /></Card>
      {w.lockMode === "custom" && <WpPicker pref={w.lock} allowSlideshow={false} onChange={(p) => u({ lock: p })} />}
    </>
  );
}

/* ----------------------------- Fonts & pointer ----------------------------- */
export function FontsPage() {
  const f = useAppearance((s) => s.a.fonts);
  const p = useAppearance((s) => s.a.pointer);
  const upd = useAppearance((s) => s.update);
  const reset = useAppearance((s) => s.resetGroup);
  const uf = (x: Partial<typeof f>) => upd("fonts", x);
  const up = (x: Partial<typeof p>) => upd("pointer", x);
  return (
    <>
      <PageHead title="Fonts & pointer" desc="Interface font, text size, terminal/editor fonts, cursor and scrollbars." onReset={() => { reset("fonts"); reset("pointer"); }} />
      <Sub>Interface</Sub>
      <Card>
        <Row label="UI font" stack>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {Object.entries(FONT_STACKS).map(([id, s]) => (
              <button key={id} type="button" aria-pressed={f.ui === id} onClick={() => uf({ ui: id })} className={cx("rounded-xl border p-2 text-left transition hover:bg-[var(--oa-hover)]", f.ui === id ? "border-[var(--oa-accent)] bg-[var(--oa-accent)]/10" : "border-[var(--oa-border)]")}>
                <div className="text-lg leading-6" style={{ fontFamily: s.css }}>Aa Gg 123</div><div className="text-[11px] text-[var(--oa-text-secondary)]">{s.label}</div>
              </button>
            ))}
          </div>
        </Row>
        <SliderRow label="Base font size" min={12} max={20} value={f.size} suffix="px" onChange={(v) => uf({ size: v })} />
        <SegRow label="Line density" value={f.line} onChange={(v) => uf({ line: v })} options={[{ id: "tight", label: "Tight" }, { id: "normal", label: "Normal" }, { id: "relaxed", label: "Relaxed" }]} />
      </Card>
      <Sub>Terminal &amp; editor</Sub>
      <Card>
        <SelectRow label="Monospace font" value={f.mono} onChange={(v) => uf({ mono: v })} options={Object.entries(MONO_STACKS).map(([id, s]) => ({ id, label: s.label }))} />
        <SliderRow label="Terminal font size" min={9} max={24} value={f.monoSize} suffix="px" onChange={(v) => uf({ monoSize: v })} />
        <SliderRow label="Editor font size" min={9} max={28} value={f.editorSize} suffix="px" onChange={(v) => uf({ editorSize: v })} />
        <Row label="Preview" stack><pre className="rounded-lg bg-[var(--oa-sunken)] p-2" style={{ fontFamily: MONO_STACKS[f.mono]?.css, fontSize: f.monoSize }}>{"$ echo \"hello, world\"\nhello, world"}</pre></Row>
      </Card>
      <Sub>Cursor &amp; scrollbars</Sub>
      <Card>
        <SegRow label="Cursor style" value={p.style} onChange={(v) => up({ style: v })} options={[{ id: "default", label: "System" }, { id: "arrow", label: "Accent arrow" }, { id: "dot", label: "Dot" }, { id: "cross", label: "Crosshair" }]} />
        <SliderRow label="Cursor size" min={1} max={3} step={0.25} value={p.size} suffix="×" onChange={(v) => up({ size: v })} />
        <SegRow label="Scrollbars" value={p.scrollbars} onChange={(v) => up({ scrollbars: v })} options={[{ id: "thin", label: "Thin" }, { id: "classic", label: "Classic" }, { id: "accent", label: "Accent" }, { id: "hidden", label: "Hidden" }]} />
      </Card>
    </>
  );
}

/* ----------------------------- Sound effects ----------------------------- */
export function SoundsPage() {
  const s = useAppearance((st) => st.a.sounds);
  const upd = useAppearance((st) => st.update);
  const reset = useAppearance((st) => st.resetGroup);
  const u = (x: Partial<typeof s>) => upd("sounds", x);
  const evs: [string, string, SoundKind][] = [["open", "Window opens", "open"], ["close", "Window closes", "close"], ["notify", "Notifications", "notify"], ["lock", "Lock / unlock", "lock"], ["error", "Errors", "error"]];
  return (
    <>
      <PageHead title="Sound effects" desc="Tiny UI blips for windows and notifications (system volume is under Sound)." onReset={() => reset("sounds")} />
      <Card>
        <ToggleRow label="Enable UI sounds" checked={s.enabled} onChange={(v) => { u({ enabled: v }); if (v) setTimeout(() => playSound("notify", true), 50); }} />
        <SliderRow label="Volume" min={0} max={100} value={s.volume} suffix="%" onChange={(v) => u({ volume: v })} />
        {evs.map(([k, l, kind]) => (
          <Row key={k} label={l}>
            <span className="flex items-center gap-2">
              <button type="button" className={btnCls.ghost} onClick={() => playSound(kind, true)}>Test</button>
              <input type="checkbox" aria-label={l} checked={s.events[k] !== false} onChange={(e) => u({ events: { ...s.events, [k]: e.target.checked } })} />
            </span>
          </Row>
        ))}
      </Card>
    </>
  );
}

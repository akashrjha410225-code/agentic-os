"use client";
import React, { useEffect, useMemo, useState } from "react";
import { ImageIcon, RotateCcw, Search, Pencil, EyeOff } from "lucide-react";
import { useAppearance, type IconOverride } from "@/os/appearance";
import { ICON_SET, ICON_NAMES } from "@/os/iconset";
import { GRADIENT_PRESETS, ICON_PACKS, ICON_SHAPES, ICON_STYLES, resolveIcon, tintPair } from "@/os/icons";
import { APPS, getApp } from "@/os/registry";
import { AppIcon } from "@/shell/AppIcon";
import { btnCls, cx, inputCls, Modal, Segmented } from "../_ui";
import { Card, ColorField, PageHead, Row, SliderRow, Sub, ToggleRow } from "./parts";
import { EMOJIS, FilePicker } from "./pickers";

const SAMPLE = ["agent", "files", "terminal", "browser", "notes", "settings", "calendar", "monitor"];

function IconEditor({ appId, onClose }: { appId: string; onClose: () => void }) {
  const a = useAppearance((s) => s.a);
  const upd = useAppearance((s) => s.update);
  const app = getApp(appId)!;
  const saved = a.icons.overrides[appId] ?? {};
  const [d, setD] = useState<IconOverride>(saved);
  const [tab, setTab] = useState<"default" | "icon" | "emoji" | "image">(!saved.glyph ? "default" : saved.glyph.startsWith("emoji:") ? "emoji" : saved.glyph.startsWith("img:") ? "image" : "icon");
  const [q, setQ] = useState("");
  const [pick, setPick] = useState(false);
  const base = tintPair(app.tint);
  const cur = resolveIcon(a, appId);
  const from = d.tint?.from ?? base[0], to = d.tint?.to ?? base[1];
  const names = useMemo(() => ICON_NAMES.filter((n) => n.toLowerCase().includes(q.trim().toLowerCase())), [q]);
  const save = () => {
    const clean: IconOverride = {};
    if (d.tint) clean.tint = d.tint;
    if (d.glyph) clean.glyph = d.glyph;
    if (d.name?.trim()) clean.name = d.name.trim();
    if (d.hidden) clean.hidden = true;
    const next = { ...a.icons.overrides };
    if (Object.keys(clean).length) next[appId] = clean; else delete next[appId];
    upd("icons", { overrides: next });
    onClose();
  };
  return (
    <>
      <Modal open onClose={onClose} title={`Customize ${app.name}`} width="max-w-xl">
        <div className="flex gap-4">
          <div className="flex w-24 shrink-0 flex-col items-center gap-2">
            <AppIcon appId={appId} size={80} override={d} />
            <span className="max-w-full truncate text-xs">{d.name?.trim() || app.name}</span>
          </div>
          <div className="min-w-0 flex-1 space-y-3">
            <label className="block text-xs text-[var(--oa-text-secondary)]">Display name
              <input className={cx(inputCls, "mt-1")} value={d.name ?? ""} placeholder={app.name} onChange={(e) => setD({ ...d, name: e.target.value })} />
            </label>
            <div>
              <div className="mb-1 text-xs text-[var(--oa-text-secondary)]">Colour</div>
              <div className="flex flex-wrap items-center gap-3">
                <ColorField label="From colour" value={from} onChange={(v) => setD({ ...d, tint: { from: v, to: d.tint?.to ?? to } })} />
                <ColorField label="To colour" value={to} onChange={(v) => setD({ ...d, tint: { from: d.tint?.from ?? from, to: v } })} />
                <button type="button" className={btnCls.ghost} onClick={() => setD({ ...d, tint: undefined })}>Default</button>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {GRADIENT_PRESETS.map((g) => (
                  <button key={g.name} type="button" title={g.name} aria-label={`Gradient ${g.name}`} onClick={() => setD({ ...d, tint: { from: g.from, to: g.to } })}
                    className="h-6 w-6 rounded-full ring-1 ring-white/20 transition hover:scale-110" style={{ background: `linear-gradient(135deg, ${g.from}, ${g.to})` }} />
                ))}
              </div>
            </div>
            <div>
              <div className="mb-1 text-xs text-[var(--oa-text-secondary)]">Glyph</div>
              <Segmented label="Glyph source" value={tab} onChange={(t) => { setTab(t); if (t === "default") setD({ ...d, glyph: undefined }); }}
                options={[{ id: "default", label: "Default" }, { id: "icon", label: "Icon" }, { id: "emoji", label: "Emoji" }, { id: "image", label: "Image" }]} />
              {tab === "icon" && (
                <div className="mt-2">
                  <div className="relative mb-2"><Search className="absolute left-2 top-2 h-3.5 w-3.5 text-[var(--oa-text-secondary)]" /><input className={cx(inputCls, "pl-7")} placeholder={`Search ${ICON_NAMES.length} icons…`} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search icons" /></div>
                  <div className="grid max-h-44 grid-cols-8 gap-1 overflow-y-auto pr-1">
                    {names.map((n) => { const I = ICON_SET[n]; const on = d.glyph === `lucide:${n}`; return (
                      <button key={n} type="button" title={n} aria-label={n} onClick={() => setD({ ...d, glyph: `lucide:${n}` })} className={cx("flex h-9 items-center justify-center rounded-lg hover:bg-[var(--oa-hover)]", on && "bg-[var(--oa-accent)] text-[var(--oa-accent-text)]")}><I className="h-4 w-4" /></button>
                    ); })}
                    {names.length === 0 && <div className="col-span-8 py-4 text-center text-xs text-[var(--oa-text-secondary)]">No icon matches</div>}
                  </div>
                </div>
              )}
              {tab === "emoji" && (
                <div className="mt-2">
                  <input className={cx(inputCls, "mb-2 w-24 text-center text-lg")} maxLength={4} aria-label="Emoji" value={d.glyph?.startsWith("emoji:") ? d.glyph.slice(6) : ""} placeholder="🙂" onChange={(e) => setD({ ...d, glyph: e.target.value ? `emoji:${e.target.value}` : undefined })} />
                  <div className="grid max-h-32 grid-cols-10 gap-1 overflow-y-auto">
                    {EMOJIS.map((e) => <button key={e} type="button" onClick={() => setD({ ...d, glyph: `emoji:${e}` })} className="rounded-md p-1 text-lg hover:bg-[var(--oa-hover)]" aria-label={`Emoji ${e}`}>{e}</button>)}
                  </div>
                </div>
              )}
              {tab === "image" && (
                <div className="mt-2 flex items-center gap-2">
                  <button type="button" className={btnCls.ghost} onClick={() => setPick(true)}><ImageIcon className="h-3.5 w-3.5" />Choose from Files…</button>
                  <span className="min-w-0 truncate text-[11px] text-[var(--oa-text-secondary)]">{d.glyph?.startsWith("img:") ? d.glyph.slice(4) : "No image chosen"}</span>
                </div>
              )}
            </div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!d.hidden} onChange={(e) => setD({ ...d, hidden: e.target.checked })} />Hide from launcher</label>
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between">
          <button type="button" className={btnCls.ghost} onClick={() => setD({})}><RotateCcw className="h-3.5 w-3.5" />Reset app</button>
          <div className="flex gap-2"><button type="button" className={btnCls.ghost} onClick={onClose}>Cancel</button><button type="button" className={btnCls.primary} onClick={save}>Save</button></div>
        </div>
        <span className="sr-only">{cur.name}</span>
      </Modal>
      <FilePicker open={pick} onClose={() => setPick(false)} title="Choose icon image" onPick={(p) => { setD({ ...d, glyph: `img:${p}` }); setPick(false); }} />
    </>
  );
}

export function IconsPage({ editApp }: { editApp?: string }) {
  const a = useAppearance((s) => s.a);
  const upd = useAppearance((s) => s.update);
  const reset = useAppearance((s) => s.resetGroup);
  const [edit, setEdit] = useState<string | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => { if (editApp && getApp(editApp)) setEdit(editApp); }, [editApp]);
  const ic = a.icons;
  const list = APPS.filter((x) => !q.trim() || (x.name + " " + resolveIcon(a, x.id).name).toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <PageHead title="Icons" desc="How app icons look in the dock, launcher, palette and window title bars." onReset={() => reset("icons")} />
      <Sub>Icon packs</Sub>
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {ICON_PACKS.map((p) => (
          <button key={p.id} type="button" aria-pressed={ic.pack === p.id} onClick={() => upd("icons", { pack: p.id, style: p.style, shape: p.shape, stroke: p.stroke, glow: p.glow })}
            className={cx("rounded-xl border p-2.5 text-left transition hover:bg-[var(--oa-hover)]", ic.pack === p.id ? "border-[var(--oa-accent)] bg-[var(--oa-accent)]/10" : "border-[var(--oa-border)]")}>
            <div className="mb-2 flex gap-1.5">{["agent", "files", "terminal", "notes"].map((id) => <AppIcon key={id} appId={id} size={28} plain look={{ style: p.style, shape: p.shape, stroke: p.stroke, glow: p.glow }} />)}</div>
            <div className="text-sm font-medium">{p.name}</div><div className="text-[11px] text-[var(--oa-text-secondary)]">{p.blurb}</div>
          </button>
        ))}
      </div>
      <Card className="!overflow-visible">
        <Row label="Live preview" stack><div className="flex flex-wrap items-center gap-3 rounded-xl bg-[var(--oa-sunken)] p-3">{SAMPLE.map((id) => <AppIcon key={id} appId={id} size={Math.min(56, ic.dockSize)} />)}</div></Row>
        <Row label="Style" stack>
          <div className="flex flex-wrap gap-2">
            {ICON_STYLES.map((s) => (
              <button key={s.id} type="button" aria-pressed={ic.style === s.id} onClick={() => upd("icons", { style: s.id, pack: "custom" })}
                className={cx("flex w-[84px] flex-col items-center gap-1.5 rounded-xl border p-2 text-[11px] hover:bg-[var(--oa-hover)]", ic.style === s.id ? "border-[var(--oa-accent)] bg-[var(--oa-accent)]/10" : "border-[var(--oa-border)]")}>
                <AppIcon appId="agent" size={34} plain look={{ style: s.id }} />{s.label}
              </button>
            ))}
          </div>
        </Row>
        <Row label="Shape" stack>
          <div className="flex flex-wrap gap-2">
            {ICON_SHAPES.map((s) => (
              <button key={s.id} type="button" aria-pressed={ic.shape === s.id} onClick={() => upd("icons", { shape: s.id, pack: "custom" })}
                className={cx("flex w-[84px] flex-col items-center gap-1.5 rounded-xl border p-2 text-[11px] hover:bg-[var(--oa-hover)]", ic.shape === s.id ? "border-[var(--oa-accent)] bg-[var(--oa-accent)]/10" : "border-[var(--oa-border)]")}>
                <AppIcon appId="files" size={34} plain look={{ shape: s.id }} />{s.label}
              </button>
            ))}
          </div>
        </Row>
        <SliderRow label="Dock icon size" min={32} max={80} value={ic.dockSize} suffix="px" onChange={(v) => upd("icons", { dockSize: v })} />
        <SliderRow label="Launcher icon size" min={40} max={96} value={ic.launcherSize} suffix="px" onChange={(v) => upd("icons", { launcherSize: v })} />
        <SliderRow label="Glyph stroke width" min={1} max={3} step={0.25} value={ic.stroke} onChange={(v) => upd("icons", { stroke: v, pack: "custom" })} />
        <ToggleRow label="Glow" hint="Neon halo around icons" checked={ic.glow} onChange={(v) => upd("icons", { glow: v, pack: "custom" })} />
      </Card>

      <Sub>Per-app customisation</Sub>
      <div className="relative mb-2"><Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[var(--oa-text-secondary)]" /><input className={cx(inputCls, "pl-8")} placeholder="Filter apps…" aria-label="Filter apps" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <Card>
        {list.map((x) => {
          const r = resolveIcon(a, x.id);
          const customised = !!ic.overrides[x.id];
          return (
            <div key={x.id} className="flex items-center gap-3 px-3.5 py-2">
              <AppIcon appId={x.id} size={34} />
              <div className="min-w-0 flex-1"><div className="truncate text-sm">{r.name}{r.name !== x.name && <span className="ml-1.5 text-[11px] text-[var(--oa-text-secondary)]">({x.name})</span>}</div>
                <div className="flex gap-2 text-[11px] text-[var(--oa-text-secondary)]">{customised ? "Customised" : "Default"}{r.hidden && <span className="inline-flex items-center gap-0.5"><EyeOff className="h-3 w-3" />hidden</span>}</div></div>
              <button type="button" className={btnCls.ghost} onClick={() => setEdit(x.id)}><Pencil className="h-3 w-3" />Edit</button>
            </div>
          );
        })}
      </Card>
      {edit && <IconEditor key={edit} appId={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

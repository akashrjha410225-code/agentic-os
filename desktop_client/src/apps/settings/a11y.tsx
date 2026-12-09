"use client";
import React, { useEffect, useState } from "react";
import { Keyboard, Plus, RotateCcw, ScanSearch, X } from "lucide-react";
import { useAppearance } from "@/os/appearance";
import { SHORTCUT_ACTIONS, bindingsOf, conflictOf, eventCombo, prettyCombo, recording } from "@/os/shortcuts";
import { btnCls, cx } from "../_ui";
import { Card, PageHead, Row, SegRow, SliderRow, Sub, ToggleRow } from "./parts";

/* ----------------------------- Accessibility ----------------------------- */
interface Finding { el: HTMLElement; tag: string; hint: string }
function accName(el: HTMLElement): string {
  const lab = el.getAttribute("aria-labelledby");
  if (lab) { const t = lab.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ").trim(); if (t) return t; }
  const v = el.getAttribute("aria-label")?.trim() || el.getAttribute("title")?.trim();
  if (v) return v;
  if (el instanceof HTMLInputElement && el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l?.textContent?.trim()) return l.textContent.trim(); }
  if (el.closest("label")?.textContent?.trim()) return "label";
  const img = el.querySelector("img[alt]")?.getAttribute("alt")?.trim();
  if (img) return img;
  return (el.textContent ?? "").trim();
}
function audit(): Finding[] {
  const out: Finding[] = [];
  document.querySelectorAll<HTMLElement>('button,a[href],input:not([type=hidden]),select,textarea,[role=button],[role=tab],[role=switch],[role=checkbox]').forEach((el) => {
    if (el.closest("[aria-hidden=true]") || el.offsetParent === null) return;
    if (!accName(el)) out.push({ el, tag: el.tagName.toLowerCase() + (el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : ""), hint: (el.className?.toString() || "").slice(0, 60) });
  });
  return out;
}

export function AccessibilityPage() {
  const a = useAppearance((s) => s.a);
  const upd = useAppearance((s) => s.update);
  const reset = useAppearance((s) => s.resetGroup);
  const ua = (p: Partial<typeof a.a11y>) => upd("a11y", p);
  const [found, setFound] = useState<Finding[] | null>(null);
  const flash = (el: HTMLElement) => { el.scrollIntoView({ block: "center", behavior: "smooth" }); const o = el.style.outline; el.style.outline = "3px solid #f43f5e"; setTimeout(() => (el.style.outline = o), 2500); };
  return (
    <>
      <PageHead title="Accessibility" desc="Make the desktop easier to see, hear and operate." onReset={() => { reset("a11y"); upd("pointer", { size: 1 }); }} />
      <Sub>Vision</Sub>
      <Card>
        <ToggleRow label="Large text" hint="Scales all text by 12.5%" checked={a.a11y.largeText} onChange={(v) => ua({ largeText: v })} />
        <ToggleRow label="High contrast" hint="Pure black/white surfaces, strong borders" checked={a.a11y.highContrast} onChange={(v) => ua({ highContrast: v })} />
        <ToggleRow label="Reduce transparency" hint="Opaque panels and no blur" checked={a.a11y.reduceTransparency} onChange={(v) => ua({ reduceTransparency: v })} />
        <SliderRow label="Cursor size" min={1} max={3} step={0.25} value={a.pointer.size} suffix="×" onChange={(v) => upd("pointer", { size: v })} />
        <SegRow label="Focus ring" value={a.a11y.focusRing} onChange={(v) => ua({ focusRing: v })} options={[{ id: "normal", label: "Normal" }, { id: "strong", label: "Strong" }]} />
      </Card>
      <Sub>Motion</Sub>
      <Card><SegRow label="Reduce motion" hint="System follows your OS setting" value={a.a11y.motion} onChange={(v) => ua({ motion: v })} options={[{ id: "system", label: "System" }, { id: "reduce", label: "Reduce" }, { id: "full", label: "Full" }]} /></Card>
      <Sub>Keyboard</Sub>
      <Card>
        <ToggleRow label="Keyboard hints" hint="Show a bar with the main shortcuts" checked={a.a11y.keyHints} onChange={(v) => ua({ keyHints: v })} />
        <ToggleRow label="Sticky keys" hint="Tap Ctrl / Alt / Shift / Super once to hold it for the next key" checked={a.a11y.stickyKeys} onChange={(v) => ua({ stickyKeys: v })} />
      </Card>
      <Sub>Screen-reader labels</Sub>
      <Card>
        <Row label="Audit visible controls" hint="Finds buttons and inputs that have no accessible name"><button type="button" className={btnCls.ghost} onClick={() => setFound(audit())}><ScanSearch className="h-3.5 w-3.5" />Run audit</button></Row>
        {found && (found.length === 0 ? <div className="px-3.5 py-3 text-sm text-emerald-400">All visible controls have accessible names.</div> : (
          <div className="max-h-52 overflow-y-auto">
            <div className="px-3.5 py-2 text-xs text-amber-400">{found.length} control{found.length > 1 ? "s" : ""} without a name — click to highlight</div>
            {found.map((f, i) => <button key={i} type="button" onClick={() => flash(f.el)} className="block w-full truncate px-3.5 py-1 text-left font-mono text-[11px] hover:bg-[var(--oa-hover)]">&lt;{f.tag}&gt; {f.hint}</button>)}
          </div>
        ))}
      </Card>
    </>
  );
}

/* ----------------------------- Keyboard shortcuts ----------------------------- */
export function ShortcutsPage() {
  const ov = useAppearance((s) => s.a.shortcuts);
  const upd = useAppearance((s) => s.update);
  const [rec, setRec] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ id: string; text: string; combo: string; other: string } | null>(null);
  const setBindings = (id: string, list: string[]) => {
    const def = SHORTCUT_ACTIONS.find((a) => a.id === id)!.defaults;
    const next = { ...ov };
    if (JSON.stringify(list) === JSON.stringify(def)) delete next[id]; else next[id] = list;
    upd("shortcuts", next);
  };
  useEffect(() => {
    if (!rec) return;
    recording.on = true;
    const h = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopPropagation();
      if (e.key === "Escape") { setRec(null); return; }
      const c = eventCombo(e);
      if (!c) return;
      if (!/^(Ctrl|Alt|Super)\+|^F\d+$/.test(c) && !/\+(Ctrl|Alt|Super)\+/.test(c)) { setMsg({ id: rec, text: "Include Ctrl, Alt or Super (or use an F-key).", combo: c, other: "" }); return; }
      const clash = conflictOf(c, rec);
      if (clash) { setMsg({ id: rec, text: `${prettyCombo(c)} is already used by “${clash.label}”.`, combo: c, other: clash.id }); setRec(null); return; }
      setMsg(null);
      const cur = bindingsOf(rec);
      if (!cur.includes(c)) setBindings(rec, [...cur, c]);
      setRec(null);
    };
    window.addEventListener("keydown", h, true);
    return () => { window.removeEventListener("keydown", h, true); recording.on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rec, ov]);
  const reassign = () => {
    if (!msg) return;
    const next = { ...useAppearance.getState().a.shortcuts };
    next[msg.other] = bindingsOf(msg.other).filter((x) => x !== msg.combo);
    next[msg.id] = [...bindingsOf(msg.id), msg.combo];
    upd("shortcuts", next);
    setMsg(null);
  };
  const groups = ["General", "Agent", "Windows", "Workspaces"] as const;
  return (
    <>
      <PageHead title="Keyboard shortcuts" desc="Click “Add” and press the new key combination. Esc cancels." onReset={() => { upd("shortcuts", {}); setMsg(null); }} />
      {msg && (
        <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
          <span className="flex-1">{msg.text}</span>
          {msg.other && <button type="button" className={btnCls.primary} onClick={reassign}>Reassign here</button>}
          <button type="button" className={btnCls.ghost} onClick={() => setMsg(null)}>Dismiss</button>
        </div>
      )}
      {groups.map((g) => (
        <div key={g}>
          <Sub>{g}</Sub>
          <Card>
            {SHORTCUT_ACTIONS.filter((a) => a.group === g).map((a) => {
              const list = bindingsOf(a.id);
              const changed = !!ov[a.id];
              return (
                <Row key={a.id} label={<span>{a.label}{changed && <span className="ml-1.5 text-[10px] text-[var(--oa-accent)]">modified</span>}</span>}>
                  <span className="flex flex-wrap items-center justify-end gap-1">
                    {list.length === 0 && <span className="text-[11px] text-[var(--oa-text-secondary)]">unassigned</span>}
                    {list.map((c) => (
                      <kbd key={c} className="inline-flex items-center gap-1 rounded-md border border-[var(--oa-border)] bg-[var(--oa-sunken)] px-1.5 py-0.5 font-mono text-[11px]">{prettyCombo(c)}
                        <button type="button" aria-label={`Remove ${c}`} className="opacity-60 hover:opacity-100" onClick={() => setBindings(a.id, list.filter((x) => x !== c))}><X className="h-3 w-3" /></button></kbd>
                    ))}
                    <button type="button" aria-label={`Add shortcut for ${a.label}`} onClick={() => { setMsg(null); setRec(rec === a.id ? null : a.id); }} className={cx(btnCls.ghost, "!px-2 !py-0.5", rec === a.id && "!border-[var(--oa-accent)] animate-pulse")}>
                      {rec === a.id ? <><Keyboard className="h-3 w-3" />Press keys…</> : <><Plus className="h-3 w-3" />Add</>}
                    </button>
                    {changed && <button type="button" aria-label={`Reset ${a.label}`} className={btnCls.icon} onClick={() => setBindings(a.id, a.defaults)}><RotateCcw className="h-3.5 w-3.5" /></button>}
                  </span>
                </Row>
              );
            })}
          </Card>
        </div>
      ))}
    </>
  );
}

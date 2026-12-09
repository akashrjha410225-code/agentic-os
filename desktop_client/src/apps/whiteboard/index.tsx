"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Circle, Download, Eraser, FilePlus, FolderOpen, Hand, Highlighter, Minus, MousePointer2, Pencil, Redo2, Sparkles, Square, StickyNote, Type, Undo2, ZoomIn, ZoomOut, Loader2, Check, Maximize } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api, getConn } from "@/os/api";
import { toast } from "@/os/toast";
import { Empty } from "../_ui";
import { basename, errMsg } from "../_shared/util";
import { IconBtn, btn, cx, input, muted, saveBlob, stamp } from "../_ax/kit";
import { AUTO, INK, isShape, isStroke, STICKY_COLORS, arrowHead, bbox, hit, inkCss, move, pathOf, summarize, toSvg, uid, wrapSticky, lines, type Obj, type Pt, type Scene } from "./scene";

type Tool = "select" | "hand" | "pen" | "hl" | "rect" | "ellipse" | "line" | "arrow" | "text" | "sticky" | "eraser";
const DIR = "~/Documents/Whiteboards";
function grow(d: Obj, p: Pt, square: boolean): Obj {
  if (isStroke(d)) return { ...d, pts: [...d.pts, p] };
  if (!isShape(d)) return d;
  if (square && d.t !== "line" && d.t !== "arrow") {
    const m = Math.max(Math.abs(p[0] - d.x), Math.abs(p[1] - d.y));
    return { ...d, x2: d.x + Math.sign(p[0] - d.x) * m, y2: d.y + Math.sign(p[1] - d.y) * m };
  }
  return { ...d, x2: p[0], y2: p[1] };
}
const LAST = "oa.whiteboard.last";
const TOOLS: [Tool, typeof Pencil, string, string][] = [
  ["select", MousePointer2, "Select / move (V)", "v"], ["hand", Hand, "Pan (H or hold Space)", "h"], ["pen", Pencil, "Pen (P)", "p"], ["hl", Highlighter, "Highlighter (M)", "m"],
  ["rect", Square, "Rectangle (R)", "r"], ["ellipse", Circle, "Ellipse (O)", "o"], ["line", Minus, "Line (L)", "l"], ["arrow", ArrowUpRight, "Arrow (A)", "a"],
  ["text", Type, "Text (T)", "t"], ["sticky", StickyNote, "Sticky note (N)", "n"], ["eraser", Eraser, "Eraser (E)", "e"],
];

export default function WhiteboardApp({ args }: AppProps) {
  const [objs, setObjs] = useState<Obj[]>([]);
  const [past, setPast] = useState<Obj[][]>([]);
  const [future, setFuture] = useState<Obj[][]>([]);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState(AUTO);
  const [width, setWidth] = useState(3);
  const [sel, setSel] = useState<string | null>(null);
  const [draft, setDraft] = useState<Obj | null>(null);
  const [edit, setEdit] = useState<{ id: string; x: number; y: number; w: number; s: string; sticky: boolean } | null>(null);
  const [path, setPath] = useState<string>("");
  const [boards, setBoards] = useState<{ name: string; path: string; mtime: number }[]>([]);
  const [showBoards, setShowBoards] = useState(false);
  const [save, setSave] = useState<"idle" | "dirty" | "saving" | "saved" | "error">("idle");
  const [asking, setAsking] = useState<string | null>(null);
  const [answer, setAnswer] = useState<{ q: string; text: string } | null>(null);
  const [space, setSpace] = useState(false);
  const [name, setName] = useState("Untitled board");
  const box = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ kind: "draw" | "pan" | "move" | "erase"; sx: number; sy: number; vx: number; vy: number; last?: Pt; moved?: boolean; before?: Obj[] } | null>(null);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const live = useRef({ objs, view, path, name });
  live.current = { objs, view, path, name };

  const toWorld = (cx: number, cy: number): Pt => { const r = svg.current!.getBoundingClientRect(); return [(cx - r.left - view.x) / view.k, (cy - r.top - view.y) / view.k]; };
  const commit = useCallback((next: Obj[], prev?: Obj[]) => { setPast((p) => [...p.slice(-100), prev ?? live.current.objs]); setFuture([]); setObjs(next); dirty.current = true; setSave("dirty"); }, []);
  const undo = useCallback(() => setPast((p) => { if (!p.length) return p; setFuture((f) => [...f, live.current.objs]); setObjs(p[p.length - 1]); dirty.current = true; setSave("dirty"); return p.slice(0, -1); }), []);
  const redo = useCallback(() => setFuture((f) => { if (!f.length) return f; setPast((p) => [...p, live.current.objs]); setObjs(f[f.length - 1]); dirty.current = true; setSave("dirty"); return f.slice(0, -1); }), []);

  /* ---- persistence ---- */
  const listBoards = useCallback(async () => {
    try { const l = await api.get<{ entries: { name: string; path: string; mtime: number; type: string }[] }>(`/api/os/fs/list?path=${encodeURIComponent(DIR)}`); setBoards(l.entries.filter((e) => e.type === "file" && e.name.endsWith(".whiteboard.json")).sort((a, b) => b.mtime - a.mtime)); } catch { setBoards([]); }
  }, []);
  const flush = useCallback(async () => {
    const { objs: o, view: v, path: p, name: n } = live.current;
    if (!dirty.current) return;
    let target = p;
    if (!target) { target = `${DIR}/${n.replace(/[^\w .-]/g, "_").trim() || "board"}-${stamp()}.whiteboard.json`; setPath(target); live.current.path = target; }
    dirty.current = false; setSave("saving");
    try {
      const scene: Scene = { version: 1, objects: o, view: v };
      await api.post("/api/os/fs/write", { path: target, content: JSON.stringify(scene), create_parents: true }).catch(async (e) => { if (/404|Parent/i.test(errMsg(e))) { await ensure(); await api.post("/api/os/fs/write", { path: target, content: JSON.stringify(scene), create_parents: true }); } else throw e; });
      try { localStorage.setItem(LAST, target); } catch { /* ignore */ }
      setSave("saved"); void listBoards();
    } catch (e) { dirty.current = true; setSave("error"); toast("Autosave failed", errMsg(e), "error"); }
  }, [listBoards]);
  async function ensure() { for (const d of ["~/Documents", DIR]) await api.post("/api/os/fs/mkdir", { path: d }).catch(() => undefined); }
  useEffect(() => { if (save !== "dirty") return; if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => void flush(), 1200); return () => { if (timer.current) clearTimeout(timer.current); }; }, [save, objs, flush]);
  useEffect(() => () => { void flush(); }, [flush]);

  const openBoard = useCallback(async (p: string) => {
    await flush();
    try {
      const { brainUrl, token } = getConn();
      const res = await fetch(`${brainUrl}/api/os/fs/raw?path=${encodeURIComponent(p)}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(`Could not open the board (${res.status})`);
      const s = (await res.json()) as Scene;
      if (!Array.isArray(s.objects)) throw new Error("This file is not a whiteboard");
      setObjs(s.objects); setView(s.view ?? { x: 0, y: 0, k: 1 }); setPast([]); setFuture([]); setPath(p); setName(basename(p).replace(/\.whiteboard\.json$/, "")); setSel(null); setSave("saved"); dirty.current = false;
      try { localStorage.setItem(LAST, p); } catch { /* ignore */ }
    } catch (e) { toast("Could not open board", errMsg(e), "error"); }
  }, [flush]);
  const newBoard = async () => { await flush(); setObjs([]); setPast([]); setFuture([]); setPath(""); setName("Untitled board"); setView({ x: 0, y: 0, k: 1 }); setSave("idle"); setSel(null); dirty.current = false; };
  useEffect(() => {
    void listBoards();
    const p = typeof args?.path === "string" ? (args.path as string) : (() => { try { return localStorage.getItem(LAST) || ""; } catch { return ""; } })();
    if (p) void openBoard(p);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---- pointer ---- */
  const startEdit = (o: Obj) => {
    if (o.t !== "text" && o.t !== "sticky") return;
    setEdit({ id: o.id, x: o.x * view.k + view.x, y: o.y * view.k + view.y, w: (o.t === "sticky" ? o.w : 220) * view.k, s: o.s, sticky: o.t === "sticky" });
  };
  const finishEdit = () => {
    if (!edit) return;
    const e = edit; setEdit(null);
    const ex = objs.find((o) => o.id === e.id);
    const s = e.s.replace(/\s+$/, "");
    if (!ex) { if (s) commit([...objs, ...(draft ? [] : [])]); return; }
    if (!s && ex.t === "text") return commit(objs.filter((o) => o.id !== e.id));
    if ((ex as { s: string }).s !== s) commit(objs.map((o) => (o.id === e.id ? ({ ...o, s } as Obj) : o)));
  };
  const onDown = (e: React.PointerEvent) => {
    if (edit) { finishEdit(); return; }
    const p = toWorld(e.clientX, e.clientY);
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const panning = e.button === 1 || tool === "hand" || space;
    if (panning) { drag.current = { kind: "pan", sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y }; return; }
    if (e.button !== 0) return;
    const tol = 6 / view.k;
    if (tool === "select") {
      const h = [...objs].reverse().find((o) => hit(o, p, tol));
      setSel(h?.id ?? null);
      if (h) drag.current = { kind: "move", sx: p[0], sy: p[1], vx: 0, vy: 0, last: p, before: objs };
      return;
    }
    if (tool === "eraser") { drag.current = { kind: "erase", sx: 0, sy: 0, vx: 0, vy: 0, before: objs }; eraseAt(p, objs); return; }
    if (tool === "text") { const o: Obj = { id: uid(), t: "text", x: p[0], y: p[1], s: "", c: color, size: 14 + width * 2 }; setObjs([...objs, o]); setEdit({ id: o.id, x: e.clientX - svg.current!.getBoundingClientRect().left, y: e.clientY - svg.current!.getBoundingClientRect().top, w: 220, s: "", sticky: false }); return; }
    if (tool === "sticky") { const o: Obj = { id: uid(), t: "sticky", x: p[0] - 90, y: p[1] - 70, w: 180, h: 140, s: "", c: STICKY_COLORS[objs.filter((x) => x.t === "sticky").length % STICKY_COLORS.length] }; setObjs([...objs, o]); setSel(o.id); setTool("select"); setEdit({ id: o.id, x: (o.x * view.k) + view.x, y: o.y * view.k + view.y, w: o.w * view.k, s: "", sticky: true }); return; }
    const id = uid();
    setDraft(tool === "pen" || tool === "hl" ? { id, t: tool, pts: [p], c: color, w: width } : { id, t: tool as "rect", x: p[0], y: p[1], x2: p[0], y2: p[1], c: color, w: width });
    drag.current = { kind: "draw", sx: 0, sy: 0, vx: 0, vy: 0 };
  };
  const eraseAt = (p: Pt, base: Obj[]) => { const tol = 8 / view.k; const next = base.filter((o) => !hit(o, p, tol)); if (next.length !== base.length) setObjs(next); };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return;
    if (d.kind === "pan") return setView((v) => ({ ...v, x: d.vx + e.clientX - d.sx, y: d.vy + e.clientY - d.sy }));
    const p = toWorld(e.clientX, e.clientY);
    if (d.kind === "erase") return eraseAt(p, live.current.objs);
    if (d.kind === "move" && d.last && sel) { const dx = p[0] - d.last[0], dy = p[1] - d.last[1]; d.last = p; d.moved = true; setObjs((os) => os.map((o) => (o.id === sel ? move(o, dx, dy) : o))); return; }
    if (d.kind === "draw" && draft) setDraft(grow(draft, p, e.shiftKey));
  };
  const onUp = () => {
    const d = drag.current; drag.current = null;
    if (!d) return;
    if (d.kind === "draw" && draft) {
      const tiny = isShape(draft) && Math.hypot(draft.x2 - draft.x, draft.y2 - draft.y) < 3;
      if (!tiny) commit([...objs, draft]);
      setDraft(null);
    } else if (d.kind === "move" && d.moved) commit(objs, d.before);
    else if (d.kind === "erase" && d.before && d.before.length !== objs.length) commit(objs, d.before);
  };
  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX, e.clientY); } else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
  };
  const zoomAt = (f: number, cx?: number, cy?: number) => setView((v) => {
    const r = svg.current!.getBoundingClientRect(); const px = (cx ?? r.left + r.width / 2) - r.left, py = (cy ?? r.top + r.height / 2) - r.top;
    const k = Math.max(0.1, Math.min(6, v.k * f)); return { k, x: px - ((px - v.x) / v.k) * k, y: py - ((py - v.y) / v.k) * k };
  });
  const fit = () => {
    if (!objs.length || !svg.current) return setView({ x: 0, y: 0, k: 1 });
    const bs = objs.map(bbox); const x0 = Math.min(...bs.map((b) => b.x)), y0 = Math.min(...bs.map((b) => b.y)), x1 = Math.max(...bs.map((b) => b.x + b.w)), y1 = Math.max(...bs.map((b) => b.y + b.h));
    const r = svg.current.getBoundingClientRect(); const k = Math.max(0.1, Math.min(2, Math.min((r.width - 80) / (x1 - x0 || 1), (r.height - 80) / (y1 - y0 || 1))));
    setView({ k, x: (r.width - (x1 - x0) * k) / 2 - x0 * k, y: (r.height - (y1 - y0) * k) / 2 - y0 * k });
  };

  useEffect(() => {
    const el = box.current; if (!el) return;
    const kd = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === "TEXTAREA" || (e.target as HTMLElement).tagName === "INPUT") return;
      if (!el.contains(document.activeElement) && document.activeElement !== el) return;
      if (e.key === " ") { e.preventDefault(); setSpace(true); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
      if ((e.key === "Delete" || e.key === "Backspace") && sel) { e.preventDefault(); commit(objs.filter((o) => o.id !== sel)); setSel(null); return; }
      if (e.key === "Escape") { setSel(null); setTool("select"); return; }
      if (e.key === "+" || e.key === "=") return zoomAt(1.2);
      if (e.key === "-") return zoomAt(1 / 1.2);
      if (e.key === "0") return fit();
      if (!e.ctrlKey && !e.metaKey && !e.altKey) { const t = TOOLS.find((x) => x[3] === e.key.toLowerCase()); if (t) setTool(t[0]); }
    };
    const ku = (e: KeyboardEvent) => e.key === " " && setSpace(false);
    el.addEventListener("keydown", kd); el.addEventListener("keyup", ku);
    return () => { el.removeEventListener("keydown", kd); el.removeEventListener("keyup", ku); };
  });

  /* ---- export / agent ---- */
  const exportSvg = () => { const { svg: s } = toSvg(objs); saveBlob(new Blob([s], { type: "image/svg+xml" }), `${name}.svg`); };
  const exportPng = () => {
    const { svg: s, w, h } = toSvg(objs); const scale = Math.min(3, 8000 / Math.max(w, h));
    const img = new Image();
    img.onload = () => { const c = document.createElement("canvas"); c.width = Math.round(w * scale); c.height = Math.round(h * scale); const g = c.getContext("2d")!; g.scale(scale, scale); g.drawImage(img, 0, 0, w, h); c.toBlob((b) => (b ? saveBlob(b, `${name}.png`) : toast("Export failed", undefined, "error")), "image/png"); };
    img.onerror = () => toast("Export failed", "Could not render the board", "error");
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(s);
  };
  const ask = async (kind: "tidy" | "summarize") => {
    if (!objs.length) return toast("The board is empty", "Add some notes or drawings first.", "info");
    setAsking(kind); setAnswer(null);
    const sum = summarize(objs, name, path || "(unsaved)");
    const q = kind === "tidy" ? `Here is a text description of my whiteboard. Suggest how to tidy and organise it: group related items, propose a layout (columns/sections) and flag duplicates. Reply with a short plan. Do not modify any files.\n\n${sum}` : `Summarize this whiteboard: the main themes, any decisions or action items, and open questions. Be concise.\n\n${sum}`;
    try { const r = await api.post<{ reply?: string }>("/api/prompt", { text: q, session_id: "whiteboard" }); setAnswer({ q: kind === "tidy" ? "Tidy suggestions" : "Summary", text: r.reply || "(no reply)" }); } catch (e) { toast("The agent could not answer", errMsg(e), "error"); } finally { setAsking(null); }
  };

  const render = useMemo(() => [...objs, ...(draft ? [draft] : [])], [objs, draft]);
  const selObj = objs.find((o) => o.id === sel);
  const cursor = tool === "hand" || space ? (drag.current ? "grabbing" : "grab") : tool === "select" ? "default" : tool === "text" ? "text" : tool === "eraser" ? "cell" : "crosshair";

  return (
    <div ref={box} tabIndex={0} className="relative flex h-full min-h-0 flex-col text-[var(--oa-text-primary)] outline-none">
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--oa-border)] px-2 py-1.5">
        <input value={name} onChange={(e) => { setName(e.target.value); }} onBlur={() => { if (path) return; }} aria-label="Board name" className={cx(input, "!w-36 py-1 text-xs")} />
        <IconBtn label="New board" onClick={() => void newBoard()}><FilePlus className="h-4 w-4" /></IconBtn>
        <div className="relative">
          <IconBtn label="Open board" active={showBoards} onClick={() => { setShowBoards((s) => !s); void listBoards(); }}><FolderOpen className="h-4 w-4" /></IconBtn>
          {showBoards && (
            <div className="absolute left-0 top-full z-30 mt-1 max-h-64 w-64 overflow-auto rounded-xl border border-[var(--oa-border)] p-1 shadow-xl" style={{ background: "var(--oa-bg-elevated)" }} role="menu">
              {!boards.length && <div className={cx("p-3 text-xs", muted)}>No saved boards in Documents/Whiteboards yet.</div>}
              {boards.map((b) => <button key={b.path} role="menuitem" type="button" onClick={() => { setShowBoards(false); void openBoard(b.path); }} className={cx("block w-full truncate rounded-lg px-2 py-1.5 text-left text-xs hover:bg-[var(--oa-hover)]", b.path === path && "bg-[var(--oa-accent)]/15")}>{b.name.replace(/\.whiteboard\.json$/, "")}</button>)}
            </div>
          )}
        </div>
        <span className="mx-1 h-5 w-px bg-[var(--oa-border)]" />
        <div role="toolbar" aria-label="Tools" className="flex flex-wrap gap-0.5">{TOOLS.map(([id, I, l]) => <IconBtn key={id} label={l} active={tool === id} onClick={() => setTool(id)}><I className="h-4 w-4" /></IconBtn>)}</div>
        <span className="mx-1 h-5 w-px bg-[var(--oa-border)]" />
        <div className="flex items-center gap-1" role="radiogroup" aria-label="Ink colour">{INK.map((c) => <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={c === AUTO ? "Automatic colour" : `Colour ${c}`} onClick={() => setColor(c)} className={cx("h-4 w-4 rounded-full border transition", color === c ? "scale-125 ring-2 ring-[var(--oa-accent)]" : "border-[var(--oa-border)]")} style={{ background: inkCss(c) }} />)}</div>
        <input type="range" min={1} max={12} value={width} onChange={(e) => setWidth(+e.target.value)} aria-label="Stroke width" className="w-16 accent-[var(--oa-accent)]" />
        <IconBtn label="Undo (Ctrl+Z)" onClick={undo} disabled={!past.length}><Undo2 className="h-4 w-4" /></IconBtn>
        <IconBtn label="Redo (Ctrl+Shift+Z)" onClick={redo} disabled={!future.length}><Redo2 className="h-4 w-4" /></IconBtn>
        <div className="ml-auto flex items-center gap-1">
          <span className={cx("flex items-center gap-1 text-[11px]", save === "error" ? "text-[var(--oa-danger)]" : muted)} aria-live="polite">{save === "saving" ? <Loader2 className="h-3 w-3 animate-spin" /> : save === "saved" ? <Check className="h-3 w-3" /> : null}{save === "dirty" ? "Unsaved…" : save === "saving" ? "Saving…" : save === "saved" ? "Saved" : save === "error" ? "Save failed" : ""}</span>
          <button type="button" className={btn.base} disabled={!!asking} onClick={() => void ask("tidy")}>{asking === "tidy" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}Tidy</button>
          <button type="button" className={btn.base} disabled={!!asking} onClick={() => void ask("summarize")}>{asking === "summarize" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}Summarize</button>
          <button type="button" className={btn.base} onClick={exportPng}><Download className="h-3.5 w-3.5" />PNG</button>
          <button type="button" className={btn.base} onClick={exportSvg}><Download className="h-3.5 w-3.5" />SVG</button>
        </div>
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden bg-[var(--oa-sunken)]" style={{ backgroundImage: "radial-gradient(var(--oa-border) 1px, transparent 1px)", backgroundSize: `${24 * view.k}px ${24 * view.k}px`, backgroundPosition: `${view.x}px ${view.y}px` }}>
        <svg ref={svg} className="absolute inset-0 h-full w-full touch-none select-none" style={{ cursor }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onWheel={onWheel}
          onDoubleClick={(e) => { const p = toWorld(e.clientX, e.clientY); const h = [...objs].reverse().find((o) => hit(o, p, 4)); if (h) startEdit(h); else if (tool === "select") { setTool("text"); } }} aria-label="Whiteboard canvas" role="img">
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            {render.map((o) => {
              const c = inkCss(o.c);
              switch (o.t) {
                case "pen": return <path key={o.id} d={pathOf(o.pts)} fill="none" stroke={c} strokeWidth={o.w} strokeLinecap="round" strokeLinejoin="round" />;
                case "hl": return <path key={o.id} d={pathOf(o.pts)} fill="none" stroke={o.c === AUTO ? "#facc15" : o.c} strokeOpacity={0.4} strokeWidth={o.w * 4} strokeLinecap="round" strokeLinejoin="round" />;
                case "rect": { const b = bbox(o); return <rect key={o.id} x={b.x} y={b.y} width={b.w} height={b.h} rx={3} fill="none" stroke={c} strokeWidth={o.w} />; }
                case "ellipse": { const b = bbox(o); return <ellipse key={o.id} cx={b.x + b.w / 2} cy={b.y + b.h / 2} rx={b.w / 2} ry={b.h / 2} fill="none" stroke={c} strokeWidth={o.w} />; }
                case "line": return <line key={o.id} x1={o.x} y1={o.y} x2={o.x2} y2={o.y2} stroke={c} strokeWidth={o.w} strokeLinecap="round" />;
                case "arrow": return <path key={o.id} d={`M${o.x} ${o.y}L${o.x2} ${o.y2}${arrowHead(o)}`} fill="none" stroke={c} strokeWidth={o.w} strokeLinecap="round" strokeLinejoin="round" />;
                case "text": return edit?.id === o.id ? null : <text key={o.id} fontFamily="system-ui,sans-serif" fontSize={o.size} fill={c}>{lines(o.s).map((l, i) => <tspan key={i} x={o.x} y={o.y + o.size * (1 + i * 1.25) - o.size * 0.2}>{l}</tspan>)}</text>;
                case "sticky": return <g key={o.id}><rect x={o.x} y={o.y} width={o.w} height={o.h} rx={4} fill={o.c} stroke="rgba(0,0,0,.18)" style={{ filter: "drop-shadow(0 3px 5px rgba(0,0,0,.25))" }} />{edit?.id !== o.id && <text fontFamily="system-ui,sans-serif" fontSize={16} fill="#1f2937">{wrapSticky(o.s, o.w).slice(0, Math.floor((o.h - 12) / 20)).map((l, i) => <tspan key={i} x={o.x + 10} y={o.y + 26 + i * 20}>{l}</tspan>)}</text>}</g>;
              }
            })}
            {selObj && tool === "select" && (() => { const b = bbox(selObj); return <rect x={b.x - 4} y={b.y - 4} width={b.w + 8} height={b.h + 8} fill="none" stroke="var(--oa-accent)" strokeWidth={1.5 / view.k} strokeDasharray={`${5 / view.k} ${4 / view.k}`} pointerEvents="none" />; })()}
          </g>
        </svg>
        {edit && (
          <textarea autoFocus value={edit.s} aria-label="Edit text" onChange={(e) => setEdit({ ...edit, s: e.target.value })} onBlur={finishEdit} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); finishEdit(); } }}
            placeholder={edit.sticky ? "Write a note…" : "Type…"} className="absolute z-10 resize-none rounded border border-[var(--oa-accent)] p-1.5 text-base text-neutral-900 outline-none"
            style={{ left: edit.x, top: edit.y, width: Math.max(120, edit.w), height: edit.sticky ? (objs.find((o) => o.id === edit.id) as { h: number } | undefined)!.h * view.k : 70, background: edit.sticky ? (objs.find((o) => o.id === edit.id) as { c: string } | undefined)?.c : "var(--oa-bg-elevated)", color: edit.sticky ? "#1f2937" : "var(--oa-text-primary)", fontSize: 16 * view.k }} />
        )}
        {!objs.length && !draft && !edit && <div className="pointer-events-none absolute inset-0"><Empty icon={<Pencil className="h-9 w-9" />} title="A blank board" hint="Pick a tool and draw. Press N for a sticky note, hold Space to pan, Ctrl+scroll to zoom. Everything autosaves to Documents/Whiteboards." /></div>}
        <div className="absolute bottom-2 left-2 flex items-center gap-0.5 rounded-lg border border-[var(--oa-border)] p-0.5 shadow-lg" style={{ background: "var(--oa-bg-elevated)" }}>
          <IconBtn label="Zoom out" onClick={() => zoomAt(1 / 1.2)}><ZoomOut className="h-4 w-4" /></IconBtn>
          <button type="button" onClick={() => setView({ x: 0, y: 0, k: 1 })} className="w-11 text-center text-[11px] tabular-nums hover:underline" aria-label="Reset zoom">{Math.round(view.k * 100)}%</button>
          <IconBtn label="Zoom in" onClick={() => zoomAt(1.2)}><ZoomIn className="h-4 w-4" /></IconBtn>
          <IconBtn label="Fit content (0)" onClick={fit}><Maximize className="h-4 w-4" /></IconBtn>
        </div>
        {answer && (
          <div className="absolute bottom-2 right-2 z-20 max-h-[60%] w-[min(420px,90%)] overflow-auto rounded-xl border border-[var(--oa-border)] p-3 text-xs shadow-2xl" style={{ background: "var(--oa-bg-elevated)" }} role="region" aria-label={answer.q}>
            <div className="mb-1 flex items-center justify-between font-semibold"><span className="flex items-center gap-1.5"><Sparkles className="h-3.5 w-3.5 text-[var(--oa-accent)]" />{answer.q}</span><button type="button" className={btn.icon} aria-label="Close" onClick={() => setAnswer(null)}>×</button></div>
            <p className="whitespace-pre-wrap leading-relaxed">{answer.text}</p>
          </div>
        )}
      </div>
    </div>
  );
}

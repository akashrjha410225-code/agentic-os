"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Droplets, Loader2, MousePointer2, Pencil, Redo2, Save, Square, Type, Undo2, X, Download } from "lucide-react";
import { api } from "@/os/api";
import { toast } from "@/os/toast";
import { basename, dirname, errMsg } from "../_shared/util";
import { IconBtn, blobToBase64, btn, cx, muted, saveBlob, stamp } from "../_ax/kit";

type Tool = "pen" | "arrow" | "rect" | "text" | "blur";
type Pt = { x: number; y: number };
type Op =
  | { t: "pen"; c: string; w: number; pts: Pt[] }
  | { t: "arrow" | "rect" | "blur"; c: string; w: number; a: Pt; b: Pt }
  | { t: "text"; c: string; w: number; a: Pt; s: string };

const COLORS = ["#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#a855f7", "#111827", "#ffffff"];

function drawOp(ctx: CanvasRenderingContext2D, op: Op, img: HTMLImageElement) {
  ctx.save();
  ctx.strokeStyle = op.c; ctx.fillStyle = op.c; ctx.lineWidth = op.w; ctx.lineCap = "round"; ctx.lineJoin = "round";
  if (op.t === "pen") {
    ctx.beginPath();
    op.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    if (op.pts.length === 1) ctx.lineTo(op.pts[0].x + 0.01, op.pts[0].y);
    ctx.stroke();
  } else if (op.t === "rect") {
    ctx.strokeRect(Math.min(op.a.x, op.b.x), Math.min(op.a.y, op.b.y), Math.abs(op.a.x - op.b.x), Math.abs(op.a.y - op.b.y));
  } else if (op.t === "arrow") {
    const { a, b } = op, ang = Math.atan2(b.y - a.y, b.x - a.x), h = Math.max(12, op.w * 4);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(b.x, b.y);
    ctx.lineTo(b.x - h * Math.cos(ang - Math.PI / 7), b.y - h * Math.sin(ang - Math.PI / 7));
    ctx.lineTo(b.x - h * Math.cos(ang + Math.PI / 7), b.y - h * Math.sin(ang + Math.PI / 7));
    ctx.closePath(); ctx.fill();
  } else if (op.t === "text") {
    const size = Math.max(16, op.w * 6);
    ctx.font = `600 ${size}px system-ui, sans-serif`; ctx.textBaseline = "top";
    op.s.split("\n").forEach((ln, i) => {
      ctx.lineWidth = Math.max(2, size / 8); ctx.strokeStyle = op.c === "#ffffff" ? "#000" : "#fff"; ctx.strokeText(ln, op.a.x, op.a.y + i * size * 1.2);
      ctx.fillText(ln, op.a.x, op.a.y + i * size * 1.2);
    });
  } else if (op.t === "blur") {
    const x = Math.round(Math.min(op.a.x, op.b.x)), y = Math.round(Math.min(op.a.y, op.b.y));
    const w = Math.round(Math.abs(op.a.x - op.b.x)), h = Math.round(Math.abs(op.a.y - op.b.y));
    if (w > 2 && h > 2) {
      const px = Math.max(6, Math.round(Math.min(w, h) / 8));
      const t = document.createElement("canvas"); t.width = Math.max(1, Math.round(w / px)); t.height = Math.max(1, Math.round(h / px));
      t.getContext("2d")!.drawImage(img, x, y, w, h, 0, 0, t.width, t.height);
      ctx.imageSmoothingEnabled = false; ctx.drawImage(t, 0, 0, t.width, t.height, x, y, w, h);
    }
  }
  ctx.restore();
}

export function Annotator({ path, onClose, onSaved }: { path: string; onClose: () => void; onSaved: (p: string) => void }) {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [err, setErr] = useState("");
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState(COLORS[0]);
  const [width, setWidth] = useState(4);
  const [ops, setOps] = useState<Op[]>([]);
  const [redo, setRedo] = useState<Op[]>([]);
  const [draft, setDraft] = useState<Op | null>(null);
  const [textAt, setTextAt] = useState<{ p: Pt; css: Pt } | null>(null);
  const [saving, setSaving] = useState(false);
  const [box, setBox] = useState({ w: 600, h: 400 });
  const cv = useRef<HTMLCanvasElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let url = "";
    let dead = false;
    (async () => {
      try {
        const { brainUrl, token } = (await import("@/os/api")).getConn();
        const res = await fetch(`${brainUrl}/api/os/fs/raw?path=${encodeURIComponent(path)}`, { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) throw new Error(`Could not load image (${res.status})`);
        url = URL.createObjectURL(await res.blob());
        const im = new Image();
        im.onload = () => !dead && setImg(im);
        im.onerror = () => !dead && setErr("This file is not a readable image");
        im.src = url;
      } catch (e) { if (!dead) setErr(errMsg(e)); }
    })();
    return () => { dead = true; if (url) URL.revokeObjectURL(url); };
  }, [path]);

  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth - 16, h: el.clientHeight - 16 }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const render = useCallback(() => {
    const c = cv.current;
    if (!c || !img) return;
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    [...ops, ...(draft ? [draft] : [])].forEach((o) => drawOp(ctx, o, img));
  }, [img, ops, draft]);
  useEffect(render, [render]);

  const scale = img ? Math.min(1, box.w / img.naturalWidth, box.h / img.naturalHeight) : 1;
  const pos = (e: React.PointerEvent): Pt => {
    const r = cv.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * img!.naturalWidth) / r.width, y: ((e.clientY - r.top) * img!.naturalHeight) / r.height };
  };
  const lw = width * Math.max(1, (img?.naturalWidth ?? 1000) / 1000);  // keep strokes visible on big captures

  const commit = (op: Op) => { setOps((o) => [...o, op]); setRedo([]); setDraft(null); };
  const down = (e: React.PointerEvent) => {
    if (!img || e.button !== 0) return;
    if (textAt) { finishText(); return; }
    const p = pos(e);
    if (tool === "text") {
      const r = cv.current!.getBoundingClientRect();
      setTextAt({ p, css: { x: e.clientX - r.left, y: e.clientY - r.top } });
      setTimeout(() => textRef.current?.focus(), 0);
      return;
    }
    (e.target as Element).setPointerCapture(e.pointerId);
    setDraft(tool === "pen" ? { t: "pen", c: color, w: lw, pts: [p] } : { t: tool, c: color, w: lw, a: p, b: p } as Op);
  };
  const move = (e: React.PointerEvent) => {
    if (!draft) return;
    const p = pos(e);
    setDraft(draft.t === "pen" ? { ...draft, pts: [...draft.pts, p] } : draft.t === "text" ? draft : { ...draft, b: p });
  };
  const up = () => { if (draft) commit(draft); };
  const finishText = () => {
    const s = textRef.current?.value.trim();
    if (s && textAt) commit({ t: "text", c: color, w: lw, a: textAt.p, s });
    setTextAt(null);
  };
  const undo = useCallback(() => setOps((o) => { if (!o.length) return o; setRedo((r) => [...r, o[o.length - 1]]); return o.slice(0, -1); }), []);
  const redoFn = useCallback(() => setRedo((r) => { if (!r.length) return r; setOps((o) => [...o, r[r.length - 1]]); return r.slice(0, -1); }), []);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === "TEXTAREA") return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redoFn() : undo(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redoFn(); }
      else if (e.key === "Escape") { e.stopPropagation(); onClose(); }
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [undo, redoFn, onClose]);

  const toBlob = () => new Promise<Blob>((res, rej) => cv.current?.toBlob((b) => (b ? res(b) : rej(new Error("Could not encode image"))), "image/png"));
  const save = async () => {
    setSaving(true);
    try {
      const b = await toBlob();
      const base = basename(path).replace(/\.[^.]+$/, "");
      const out = `${dirname(path)}/${base}-annotated-${stamp()}.png`;
      const r = await api.post<{ path: string }>("/api/os/fs/write-binary", { path: out, base64: await blobToBase64(b) });
      toast("Annotated copy saved", basename(r.path), "success");
      onSaved(r.path);
    } catch (e) { toast("Save failed", errMsg(e), "error"); } finally { setSaving(false); }
  };

  const TOOLS: [Tool, typeof Pencil, string][] = [["pen", Pencil, "Pen"], ["arrow", ArrowUpRight, "Arrow"], ["rect", Square, "Rectangle"], ["text", Type, "Text"], ["blur", Droplets, "Blur / pixelate"]];
  return (
    <div className="absolute inset-0 z-30 flex flex-col" style={{ background: "var(--oa-bg-elevated)" }} role="dialog" aria-label="Annotate screenshot" data-annotator>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--oa-border)] p-2">
        <div role="toolbar" aria-label="Tools" className="flex gap-0.5">
          {TOOLS.map(([id, I, l]) => <IconBtn key={id} label={l} active={tool === id} onClick={() => setTool(id)}><I className="h-4 w-4" /></IconBtn>)}
        </div>
        <span className="mx-1 h-5 w-px bg-[var(--oa-border)]" />
        <div className="flex items-center gap-1" role="radiogroup" aria-label="Colour">
          {COLORS.map((c) => <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={`Colour ${c}`} onClick={() => setColor(c)} className={cx("h-5 w-5 rounded-full border transition", color === c ? "scale-110 border-[var(--oa-text-primary)] ring-2 ring-[var(--oa-accent)]" : "border-[var(--oa-border)]")} style={{ background: c }} />)}
        </div>
        <label className={cx("ml-1 flex items-center gap-1 text-[11px]", muted)}>Size<input type="range" min={2} max={14} value={width} onChange={(e) => setWidth(+e.target.value)} aria-label="Stroke size" className="w-20 accent-[var(--oa-accent)]" /></label>
        <span className="mx-1 h-5 w-px bg-[var(--oa-border)]" />
        <IconBtn label="Undo (Ctrl+Z)" onClick={undo} disabled={!ops.length}><Undo2 className="h-4 w-4" /></IconBtn>
        <IconBtn label="Redo (Ctrl+Shift+Z)" onClick={redoFn} disabled={!redo.length}><Redo2 className="h-4 w-4" /></IconBtn>
        <div className="ml-auto flex items-center gap-1.5">
          <button type="button" className={btn.base} disabled={!img} onClick={async () => saveBlob(await toBlob(), `${basename(path).replace(/\.[^.]+$/, "")}-annotated.png`)}><Download className="h-3.5 w-3.5" />Download</button>
          <button type="button" className={btn.primary} disabled={!img || saving} onClick={() => void save()}>{saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}Save as new file</button>
          <IconBtn label="Close editor" onClick={onClose}><X className="h-4 w-4" /></IconBtn>
        </div>
      </div>
      <div ref={holder} className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[var(--oa-sunken)]">
        {err && <div role="alert" className="text-xs text-[var(--oa-danger)]">{err}</div>}
        {!img && !err && <Loader2 className="h-5 w-5 animate-spin text-[var(--oa-text-secondary)]" aria-label="Loading image" />}
        {img && (
          <div className="relative" style={{ width: img.naturalWidth * scale, height: img.naturalHeight * scale }}>
            <canvas ref={cv} aria-label="Annotation canvas" className="block h-full w-full touch-none rounded shadow-lg" style={{ cursor: tool === "text" ? "text" : "crosshair" }}
              onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
            {textAt && (
              <textarea ref={textRef} aria-label="Annotation text" rows={2} placeholder="Type, then click away" onBlur={finishText}
                onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setTextAt(null); } else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finishText(); } }}
                className="absolute z-10 min-w-[120px] resize rounded border border-[var(--oa-accent)] bg-[var(--oa-bg-elevated)] px-1.5 py-1 text-sm text-[var(--oa-text-primary)] outline-none"
                style={{ left: Math.min(textAt.css.x, img.naturalWidth * scale - 130), top: textAt.css.y }} />
            )}
          </div>
        )}
      </div>
      <div className={cx("shrink-0 border-t border-[var(--oa-border)] px-3 py-1 text-[10px]", muted)}><MousePointer2 className="mr-1 inline h-3 w-3" />{basename(path)} · drag to draw · Enter to place text · saves a new PNG next to the original</div>
    </div>
  );
}

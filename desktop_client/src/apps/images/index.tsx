"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, ChevronLeft, ChevronRight, FolderOpen, GalleryHorizontal, ImageIcon, Info, Loader2, Expand, Maximize2, Minimize2, Monitor, Pause, Play, RotateCcw, RotateCw, Trash2, X, ZoomIn, ZoomOut } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { useWm } from "@/os/wm";
import { toast } from "@/os/toast";
import { IMAGE_EXT, basename, dirname, errMsg, extOf, fmtBytes, rawUrl } from "../_shared/util";

interface Img { path: string; name: string }
const MIN = 0.05, MAX = 32;

export default function ImagesApp({ win, args }: AppProps) {
  const [list, setList] = useState<Img[]>([]);
  const [idx, setIdx] = useState(-1);
  const [view, setView] = useState({ s: 1, x: 0, y: 0, r: 0 });
  const [fit, setFit] = useState(true);
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [listErr, setListErr] = useState<string | null>(null);
  const [strip, setStrip] = useState(true);
  const [info, setInfo] = useState(false);
  const [stat, setStat] = useState<any>(null);
  const [slide, setSlide] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [openPath, setOpenPath] = useState("");
  const [fs, setFs] = useState(false);
  const [short, setShort] = useState(false);

  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const ptrs = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; s: number } | null>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  const cur = list[idx] ?? null;

  /* sizes */
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setShort(el.clientHeight < 340));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitScale = useCallback((r = viewRef.current.r, n = nat) => {
    const st = stage.current;
    if (!st || !n) return 1;
    const rot = Math.abs(r / 90) % 2 === 1;
    const w = rot ? n.h : n.w, h = rot ? n.w : n.h;
    return Math.min(1, (st.clientWidth - 8) / w, (st.clientHeight - 8) / h);
  }, [nat]);

  const doFit = useCallback((r = viewRef.current.r) => { setView((v) => ({ ...v, s: fitScale(r), x: 0, y: 0, r })); setFit(true); }, [fitScale]);
  useEffect(() => {
    const st = stage.current;
    if (!st) return;
    const ro = new ResizeObserver(() => { if (fit) setView((v) => ({ ...v, s: fitScale(v.r), x: 0, y: 0 })); });
    ro.observe(st);
    return () => ro.disconnect();
  }, [fit, fitScale]);

  /* playlist */
  const loadDir = useCallback(async (path: string) => {
    const dir = dirname(path);
    try {
      const r = await api.get<{ entries: { name: string; path: string; type: string; is_image?: boolean }[] }>(`/api/os/fs/list?path=${encodeURIComponent(dir)}&hidden=0`);
      const imgs = (r.entries ?? []).filter((e) => e.type !== "dir" && (e.is_image || IMAGE_EXT.has(extOf(e.name)))).map((e) => ({ path: e.path, name: e.name }));
      const all = imgs.some((i) => i.path === path) ? imgs : [{ path, name: basename(path) }, ...imgs];
      setList(all);
      setIdx(all.findIndex((i) => i.path === path));
      setListErr(null);
    } catch (e) {
      setList([{ path, name: basename(path) }]);
      setIdx(0);
      setListErr(errMsg(e));
    }
  }, []);

  const argPath = typeof args?.path === "string" ? (args.path as string) : null;
  useEffect(() => {
    if (!argPath) return;
    if (IMAGE_EXT.has(extOf(argPath))) loadDir(argPath);
    else {
      // folder: open the first image inside
      api.get<{ entries: { name: string; path: string; type: string; is_image?: boolean }[] }>(`/api/os/fs/list?path=${encodeURIComponent(argPath)}&hidden=0`)
        .then((r) => {
          const imgs = (r.entries ?? []).filter((e) => e.type !== "dir" && (e.is_image || IMAGE_EXT.has(extOf(e.name)))).map((e) => ({ path: e.path, name: e.name }));
          setList(imgs); setIdx(imgs.length ? 0 : -1);
          if (!imgs.length) setListErr("No images in this folder.");
        })
        .catch((e) => setListErr(errMsg(e)));
    }
  }, [argPath, loadDir]);

  /* on image change */
  useEffect(() => {
    if (!cur) return;
    setNat(null); setErr(null); setLoading(true); setStat(null);
    setView({ s: 1, x: 0, y: 0, r: 0 }); setFit(true);
    useWm.getState().setTitle(win.id, `${cur.name} — Images`);
    stripRef.current?.querySelector(`[data-i="${idx}"]`)?.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cur?.path]);

  useEffect(() => {
    if (!info || !cur) return;
    let alive = true;
    api.get(`/api/os/fs/stat?path=${encodeURIComponent(cur.path)}`).then((s) => alive && setStat(s)).catch(() => alive && setStat({ error: true }));
    return () => { alive = false; };
  }, [info, cur?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = useCallback((d: number) => {
    setIdx((i) => (list.length ? (i + d + list.length) % list.length : i));
  }, [list.length]);

  /* slideshow */
  useEffect(() => {
    if (!slide || list.length < 2) return;
    const t = setInterval(() => go(1), 3500);
    return () => clearInterval(t);
  }, [slide, list.length, go, idx]);

  /* zoom */
  const zoomAt = useCallback((factor: number, cx?: number, cy?: number) => {
    const st = stage.current;
    setFit(false);
    setView((v) => {
      const s2 = Math.max(MIN, Math.min(MAX, v.s * factor));
      const k = s2 / v.s;
      let px = 0, py = 0;
      if (st && cx !== undefined && cy !== undefined) {
        const r = st.getBoundingClientRect();
        px = cx - r.left - r.width / 2;
        py = cy - r.top - r.height / 2;
      }
      return { ...v, s: s2, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
    });
  }, []);

  useEffect(() => {
    const st = stage.current;
    if (!st) return;
    const wheel = (e: WheelEvent) => { e.preventDefault(); zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY); };
    st.addEventListener("wheel", wheel, { passive: false });
    return () => st.removeEventListener("wheel", wheel);
  }, [zoomAt, cur?.path]);

  const onPointerDown = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.current.size === 2) {
      const [a, b] = [...ptrs.current.values()];
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), s: viewRef.current.s };
      drag.current = null;
    } else {
      drag.current = { x: e.clientX, y: e.clientY, vx: viewRef.current.x, vy: viewRef.current.y };
      setDragging(true);
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!ptrs.current.has(e.pointerId)) return;
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.current.size === 2 && pinch.current) {
      const [a, b] = [...ptrs.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const target = pinch.current.s * (d / pinch.current.d);
      zoomAt(target / viewRef.current.s, (a.x + b.x) / 2, (a.y + b.y) / 2);
    } else if (drag.current) {
      const d = drag.current;
      setFit(false);
      setView((v) => ({ ...v, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y }));
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    ptrs.current.delete(e.pointerId);
    if (ptrs.current.size < 2) pinch.current = null;
    if (ptrs.current.size === 0) { drag.current = null; setDragging(false); }
  };

  const rotate = (d: 90 | -90) => { const r = viewRef.current.r + d; setView((v) => ({ ...v, r })); if (fit) doFit(r); };
  const actual = () => { setFit(false); setView((v) => ({ ...v, s: 1, x: 0, y: 0 })); };

  /* actions */
  const del = async () => {
    if (!cur) return;
    setConfirmDel(false);
    try {
      await api.post("/api/os/fs/delete", { paths: [cur.path], permanent: false });
      toast("Moved to Trash", cur.name);
      setList((l) => l.filter((x) => x.path !== cur.path));
      setIdx((i) => Math.min(i, list.length - 2));
    } catch (e) { toast("Couldn’t delete", errMsg(e), "error"); }
  };
  const wallpaper = async () => {
    if (!cur) return;
    try {
      await api.put("/api/os/prefs", { prefs: { wallpaper: { type: "image", path: cur.path } } });
      toast("Wallpaper set", cur.name, "success");
    } catch (e) { toast("Couldn’t set wallpaper", errMsg(e), "error"); }
  };
  const toggleFs = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
    else root.current?.requestFullscreen?.().catch(() => undefined);
  };
  useEffect(() => {
    const f = () => setFs(document.fullscreenElement === root.current);
    document.addEventListener("fullscreenchange", f);
    return () => document.removeEventListener("fullscreenchange", f);
  }, []);

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    const k = e.key;
    if (k === "ArrowRight") { e.preventDefault(); go(1); }
    else if (k === "ArrowLeft") { e.preventDefault(); go(-1); }
    else if (k === "+" || k === "=") zoomAt(1.25);
    else if (k === "-") zoomAt(0.8);
    else if (k === "0") doFit();
    else if (k === "1") actual();
    else if (k.toLowerCase() === "r") rotate(e.shiftKey ? -90 : 90);
    else if (k.toLowerCase() === "i") setInfo((v) => !v);
    else if (k.toLowerCase() === "f") toggleFs();
    else if (k === " ") { e.preventDefault(); setSlide((s) => !s); }
    else if (k === "Delete") setConfirmDel(true);
    else if (k === "Escape") { setInfo(false); setConfirmDel(false); setSlide(false); }
  };

  const zoomPct = Math.round(view.s * 100);
  const src = useMemo(() => (cur ? rawUrl(api, cur.path) : ""), [cur?.path]); // eslint-disable-line react-hooks/exhaustive-deps
  const btn = "grid h-8 w-8 place-items-center rounded-lg transition-colors hover:bg-white/10 active:bg-white/15 disabled:opacity-30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]";

  return (
    <div ref={root} tabIndex={0} onKeyDown={onKey} className="relative flex h-full min-h-0 w-full flex-col outline-none" style={{ color: "var(--oa-text-primary)", background: fs ? "#05060a" : undefined }} aria-label="Image viewer">
      {/* toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b px-2 py-1" style={{ borderColor: "var(--oa-border)" }}>
        <button className={btn} onClick={() => go(-1)} disabled={list.length < 2} aria-label="Previous image" title="Previous (←)"><ChevronLeft size={17} /></button>
        <button className={btn} onClick={() => go(1)} disabled={list.length < 2} aria-label="Next image" title="Next (→)"><ChevronRight size={17} /></button>
        <span className="mx-2 min-w-0 flex-1 truncate text-xs opacity-80">{cur ? `${cur.name}  ·  ${idx + 1}/${list.length}` : "No image"}</span>
        <button className={btn} onClick={() => zoomAt(0.8)} disabled={!cur} aria-label="Zoom out" title="Zoom out (-)"><ZoomOut size={16} /></button>
        <button onClick={() => (fit && zoomPct !== 100 ? actual() : doFit())} disabled={!cur} className="h-8 min-w-[52px] rounded-lg px-1.5 text-xs tabular-nums hover:bg-white/10 disabled:opacity-30" aria-label="Toggle fit / actual size" title="Fit (0) / 100% (1)">{zoomPct}%</button>
        <button className={btn} onClick={() => zoomAt(1.25)} disabled={!cur} aria-label="Zoom in" title="Zoom in (+)"><ZoomIn size={16} /></button>
        <span className="mx-1 h-5 w-px" style={{ background: "var(--oa-border)" }} />
        <button className={btn} onClick={() => rotate(-90)} disabled={!cur} aria-label="Rotate left" title="Rotate left (Shift+R)"><RotateCcw size={15} /></button>
        <button className={btn} onClick={() => rotate(90)} disabled={!cur} aria-label="Rotate right" title="Rotate right (R)"><RotateCw size={15} /></button>
        <button className={btn} onClick={() => doFit()} disabled={!cur} aria-label="Fit to window" title="Fit to window (0)"><Minimize2 size={15} /></button>
        <button className={btn} onClick={actual} disabled={!cur} aria-label="Actual size" title="Actual size (1)"><Maximize2 size={15} /></button>
        <span className="mx-1 h-5 w-px" style={{ background: "var(--oa-border)" }} />
        <button className={btn} onClick={() => setSlide((s) => !s)} disabled={list.length < 2} aria-pressed={slide} aria-label="Slideshow" title="Slideshow (Space)" style={slide ? { color: "var(--oa-accent)" } : undefined}>{slide ? <Pause size={15} /> : <Play size={15} />}</button>
        <button className={btn} onClick={() => setStrip((s) => !s)} aria-pressed={strip} aria-label="Toggle thumbnails" title="Thumbnails" style={strip ? { color: "var(--oa-accent)" } : undefined}><GalleryHorizontal size={15} /></button>
        <button className={btn} onClick={() => setInfo((s) => !s)} disabled={!cur} aria-pressed={info} aria-label="Image info" title="Info (I)" style={info ? { color: "var(--oa-accent)" } : undefined}><Info size={15} /></button>
        <button className={btn} onClick={wallpaper} disabled={!cur} aria-label="Set as wallpaper" title="Set as wallpaper"><Monitor size={15} /></button>
        <button className={`${btn} hover:!bg-red-500/20`} onClick={() => setConfirmDel(true)} disabled={!cur} aria-label="Move to Trash" title="Move to Trash (Del)"><Trash2 size={15} /></button>
        <button className={btn} onClick={toggleFs} disabled={!cur} aria-label="Fullscreen" title="Fullscreen (F)"><Expand size={15} /></button>
      </div>

      <div className="relative flex min-h-0 flex-1">
        {/* stage */}
        <div
          ref={stage}
          className={`relative min-w-0 flex-1 touch-none overflow-hidden ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
          style={{ background: "repeating-conic-gradient(rgba(255,255,255,0.03) 0% 25%, transparent 0% 50%) 50% / 20px 20px" }}
          onPointerDown={cur ? onPointerDown : undefined} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          onDoubleClick={() => (fit ? actual() : doFit())}
        >
          {cur && (
            <div className="absolute left-1/2 top-1/2" style={{ transform: `translate(${view.x}px, ${view.y}px) rotate(${view.r}deg) scale(${view.s})`, transformOrigin: "0 0", transition: dragging || ptrs.current.size ? "none" : "transform 0.12s ease-out", willChange: "transform" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                key={cur.path} src={src} alt={cur.name} draggable={false}
                onLoad={(e) => { const n = { w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight }; setNat(n); setLoading(false); setView((v) => ({ ...v, s: fitScale(v.r, n), x: 0, y: 0 })); }}
                onError={() => { setLoading(false); setErr(`Can’t display “${cur.name}”.`); }}
                className="max-w-none select-none"
                style={{ transform: nat ? `translate(${-nat.w / 2}px, ${-nat.h / 2}px)` : undefined, imageRendering: view.s > 3 ? "pixelated" : "auto", opacity: nat ? 1 : 0, transition: "opacity .2s" }}
              />
            </div>
          )}
          {cur && loading && <div className="absolute inset-0 grid place-items-center"><Loader2 className="animate-spin opacity-70" /></div>}
          {err && <div className="absolute inset-0 grid place-items-center"><div className="flex items-center gap-2 text-sm text-amber-300"><AlertTriangle size={16} />{err}</div></div>}
          {!cur && (
            <div className="grid h-full place-items-center p-6">
              <div className="flex w-full max-w-sm flex-col items-center gap-4 text-center" onPointerDown={(e) => e.stopPropagation()}>
                <div className="grid h-16 w-16 place-items-center rounded-3xl bg-gradient-to-br from-pink-500 to-rose-600"><ImageIcon size={30} color="white" /></div>
                <div><div className="text-base font-semibold">Images</div><div className="text-xs opacity-60">{listErr ?? "Open an image to view it."}</div></div>
                <form className="flex w-full gap-2" onSubmit={(e) => { e.preventDefault(); const p = openPath.trim(); if (p) { if (IMAGE_EXT.has(extOf(p))) loadDir(p); else useWm.getState().open("images", { path: p }); setOpenPath(""); } }}>
                  <input value={openPath} onChange={(e) => setOpenPath(e.target.value)} placeholder="/path/to/image" aria-label="Image path" className="h-9 min-w-0 flex-1 rounded-lg bg-white/[0.06] px-3 text-xs outline-none focus:ring-1 focus:ring-[var(--oa-accent)]" style={{ border: "1px solid var(--oa-border)" }} />
                  <button className="h-9 rounded-lg px-3 text-xs font-medium text-white" style={{ background: "var(--oa-accent)" }}>Open</button>
                </form>
                <button onClick={() => useWm.getState().open("files", { path: "" })} className="flex items-center gap-1.5 rounded-lg bg-white/[0.06] px-3 py-2 text-xs hover:bg-white/10"><FolderOpen size={14} />Browse in Files</button>
              </div>
            </div>
          )}
          {cur && list.length > 1 && (
            <>
              <button onPointerDown={(e) => e.stopPropagation()} onClick={() => go(-1)} aria-label="Previous" className="absolute left-2 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-black/40 opacity-40 backdrop-blur transition-opacity hover:bg-black/60 hover:opacity-100 focus-visible:opacity-100"><ChevronLeft /></button>
              <button onPointerDown={(e) => e.stopPropagation()} onClick={() => go(1)} aria-label="Next" className="absolute right-2 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-black/40 opacity-40 backdrop-blur transition-opacity hover:bg-black/60 hover:opacity-100 focus-visible:opacity-100"><ChevronRight /></button>
            </>
          )}
        </div>

        {/* info panel */}
        <AnimatePresence initial={false}>
          {info && cur && (
            <motion.aside initial={{ width: 0, opacity: 0 }} animate={{ width: 230, opacity: 1 }} exit={{ width: 0, opacity: 0 }} transition={{ duration: 0.15 }} className="shrink-0 overflow-hidden border-l" style={{ borderColor: "var(--oa-border)", background: "var(--oa-bg-secondary)" }}>
              <div className="w-[230px] p-3 text-xs">
                <div className="mb-2 flex items-center justify-between"><span className="text-[11px] font-semibold uppercase tracking-wider opacity-60">Info</span><button onClick={() => setInfo(false)} aria-label="Close info"><X size={13} /></button></div>
                <dl className="grid grid-cols-[70px_1fr] gap-x-2 gap-y-1.5">
                  {([
                    ["Name", cur.name],
                    ["Folder", dirname(cur.path)],
                    ["Size", stat?.size != null ? fmtBytes(stat.size) : stat?.error ? "—" : "…"],
                    ["Dimensions", nat ? `${nat.w} × ${nat.h}` : "…"],
                    ["Type", stat?.mime ?? (extOf(cur.name).toUpperCase() || "—")],
                    ["Modified", stat?.mtime ? new Date(stat.mtime * (stat.mtime < 1e12 ? 1000 : 1)).toLocaleString() : "—"],
                  ] as [string, string][]).map(([k, v]) => (<div key={k} className="contents"><dt className="opacity-60">{k}</dt><dd className="break-all">{v}</dd></div>))}
                </dl>
              </div>
            </motion.aside>
          )}
        </AnimatePresence>
      </div>

      {/* thumbnail strip */}
      {strip && list.length > 1 && !short && (
        <div ref={stripRef} className="flex h-[68px] shrink-0 gap-1.5 overflow-x-auto border-t px-2 py-1.5" style={{ borderColor: "var(--oa-border)" }} role="listbox" aria-label="Images in folder">
          {list.map((im, i) => (
            <button key={im.path} data-i={i} role="option" aria-selected={i === idx} onClick={() => setIdx(i)} title={im.name} className={`relative h-full aspect-square shrink-0 overflow-hidden rounded-lg transition-all ${i === idx ? "ring-2 ring-[var(--oa-accent)]" : "opacity-60 hover:opacity-100"}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={rawUrl(api, im.path)} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      )}

      <AnimatePresence>
        {confirmDel && cur && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 z-40 grid place-items-center bg-black/40 p-4" onMouseDown={() => setConfirmDel(false)}>
            <motion.div role="alertdialog" aria-label="Confirm delete" initial={{ scale: 0.95 }} animate={{ scale: 1 }} exit={{ scale: 0.95 }} onMouseDown={(e) => e.stopPropagation()} className="oa-glass w-full max-w-xs p-4" style={{ background: "var(--oa-bg-elevated)", borderRadius: 16 }}>
              <div className="text-sm font-semibold">Move to Trash?</div>
              <p className="mt-1 break-all text-xs opacity-70">{cur.name} will be moved to the Trash.</p>
              <div className="mt-4 flex justify-end gap-2 text-xs">
                <button onClick={() => setConfirmDel(false)} className="rounded-lg px-3 py-1.5 hover:bg-white/10">Cancel</button>
                <button autoFocus onClick={del} className="rounded-lg bg-red-500/80 px-3 py-1.5 font-medium text-white hover:bg-red-500">Move to Trash</button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

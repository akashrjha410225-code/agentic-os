"use client";
/** The live page: draws screencast frames on a HiDPI canvas and forwards mouse, wheel, touch and keyboard input. */
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from "react";
import { modsOf } from "./useBrowserSocket";

export interface SurfaceHandle {
  draw: (data: ArrayBuffer) => Promise<void>;
  focus: () => void;
  clear: () => void;
  /** re-send the viewport size (after a reconnect) */
  resize: () => void;
}

interface Props {
  send: (m: Record<string, unknown>) => boolean;
  cursor: string;
  /** browser-level shortcuts (Ctrl+L, Ctrl+F …); return true when handled so the key is not sent to the page */
  onShortcut: (e: React.KeyboardEvent) => boolean;
  onContextMenu: (clientX: number, clientY: number, x: number, y: number) => void;
  onZoomWheel: (dir: 1 | -1) => void;
  dimmed?: boolean;
  label: string;
}

const BTN = ["left", "middle", "right"] as const;

export const Surface = forwardRef<SurfaceHandle, Props>(function Surface({ send, cursor, onShortcut, onContextMenu, onZoomWheel, dimmed, label }, ref) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const moveRaf = useRef(0);
  const lastMove = useRef<{ x: number; y: number; mods: number } | null>(null);
  const wheel = useRef({ dx: 0, dy: 0, x: 0, y: 0, mods: 0, raf: 0 });
  const touch = useRef<{ id: number; x: number; y: number; sx: number; sy: number; moved: boolean } | null>(null);
  const pushSize = useRef<() => void>(() => undefined);
  const sendRef = useRef(send);
  sendRef.current = send;

  const norm = (clientX: number, clientY: number) => {
    const r = box.current!.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width))), y: Math.max(0, Math.min(1, (clientY - r.top) / Math.max(1, r.height))) };
  };

  useImperativeHandle(ref, () => ({
    async draw(data) {
      const c = canvas.current;
      const b = box.current;
      if (!c || !b) return;
      const bmp = await createImageBitmap(new Blob([data], { type: "image/jpeg" }));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(b.clientWidth * dpr));
      const h = Math.max(1, Math.round(b.clientHeight * dpr));
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      const ctx = c.getContext("2d");
      if (ctx) {
        ctx.imageSmoothingQuality = "high";
        // keep the page's aspect ratio while the viewport catches up with a window resize
        const scale = Math.min(w / bmp.width, h / bmp.height);
        const dw = Math.abs(scale - 1) < 0.04 ? w : bmp.width * scale;
        const dh = Math.abs(scale - 1) < 0.04 ? h : bmp.height * scale;
        ctx.fillStyle = "#fff";
        if (dw < w || dh < h) ctx.fillRect(0, 0, w, h);
        ctx.drawImage(bmp, 0, 0, dw, dh);
      }
      bmp.close();
    },
    focus() { input.current?.focus({ preventScroll: true }); },
    resize() { pushSize.current(); },
    clear() { const c = canvas.current; c?.getContext("2d")?.clearRect(0, 0, c.width, c.height); },
  }), []);

  // tell the brain how big the page viewport is (debounced)
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let t: ReturnType<typeof setTimeout> | null = null;
    const push = () => {
      const r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 40) return;
      sendRef.current({ t: "resize", w: Math.round(r.width), h: Math.round(r.height), dpr: Math.min(2, window.devicePixelRatio || 1) });
    };
    const ro = new ResizeObserver(() => { if (t) clearTimeout(t); t = setTimeout(push, 140); });
    ro.observe(el);
    push();
    pushSize.current = push;
    return () => { ro.disconnect(); if (t) clearTimeout(t); };
  }, []);

  // wheel needs a non-passive listener to stop the shell from scrolling
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey) { if (Math.abs(e.deltaY) > 1) onZoomWheelRef.current(e.deltaY < 0 ? 1 : -1); return; }
      const f = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? el.clientHeight : 1;
      const p = norm(e.clientX, e.clientY);
      const w = wheel.current;
      w.dx += e.deltaX * f; w.dy += e.deltaY * f; w.x = p.x; w.y = p.y; w.mods = modsOf(e);
      if (!w.raf) w.raf = requestAnimationFrame(() => {
        w.raf = 0;
        if (w.dx || w.dy) sendRef.current({ t: "wheel", x: w.x, y: w.y, dx: Math.round(w.dx), dy: Math.round(w.dy), mods: w.mods });
        w.dx = 0; w.dy = 0;
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);
  const onZoomWheelRef = useRef(onZoomWheel);
  onZoomWheelRef.current = onZoomWheel;

  const flushMove = useCallback(() => {
    moveRaf.current = 0;
    const m = lastMove.current;
    if (m) sendRef.current({ t: "mouse", type: "move", ...m });
    lastMove.current = null;
  }, []);

  const onPointerDown = (e: React.PointerEvent) => {
    input.current?.focus({ preventScroll: true });
    if (e.button === 2) return; // right button: our context menu (see onContextMenu)
    e.preventDefault();
    const p = norm(e.clientX, e.clientY);
    if (e.pointerType === "touch") {
      touch.current = { id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false };
      (e.target as Element).setPointerCapture?.(e.pointerId);
      return;
    }
    (e.target as Element).setPointerCapture?.(e.pointerId);
    send({ t: "mouse", type: "down", ...p, button: BTN[e.button] ?? "left", mods: modsOf(e), cc: Math.min(3, Math.max(1, e.detail || 1)) });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (e.pointerType === "touch") {
      const t = touch.current;
      if (!t || t.id !== e.pointerId) return;
      const dx = t.x - e.clientX, dy = t.y - e.clientY;
      if (Math.abs(e.clientX - t.sx) + Math.abs(e.clientY - t.sy) > 8) t.moved = true;
      t.x = e.clientX; t.y = e.clientY;
      if (t.moved) { const p = norm(e.clientX, e.clientY); send({ t: "wheel", ...p, dx: Math.round(dx), dy: Math.round(dy), mods: 0 }); }
      return;
    }
    lastMove.current = { ...norm(e.clientX, e.clientY), mods: modsOf(e) };
    if (!moveRaf.current) moveRaf.current = requestAnimationFrame(flushMove);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (e.pointerType === "touch") {
      const t = touch.current;
      touch.current = null;
      if (t && !t.moved) send({ t: "mouse", type: "click", ...norm(e.clientX, e.clientY), button: "left", mods: 0 });
      return;
    }
    if (e.button === 2) return;
    if (moveRaf.current) { cancelAnimationFrame(moveRaf.current); flushMove(); }
    send({ t: "mouse", type: "up", ...norm(e.clientX, e.clientY), button: BTN[e.button] ?? "left", mods: modsOf(e), cc: Math.min(3, Math.max(1, e.detail || 1)) });
  };

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>, type: "down" | "up") => {
    if (e.nativeEvent.isComposing || e.key === "Process" || e.key === "Dead" || e.key === "Unidentified") return;
    if (type === "down" && onShortcut(e)) { e.preventDefault(); e.stopPropagation(); return; }
    const k = e.key.toLowerCase();
    // let the native paste event deliver the system clipboard (see onPaste)
    if ((e.ctrlKey || e.metaKey) && k === "v" && !e.altKey) return;
    if (e.shiftKey && e.key === "Insert") return;
    e.preventDefault();
    e.stopPropagation();
    send({ t: "key", type, key: e.key, code: e.code, mods: modsOf(e), repeat: e.repeat });
  };

  return (
    <div ref={box} className="absolute inset-0 overflow-hidden bg-white">
      <canvas ref={canvas} aria-hidden className={`absolute inset-0 h-full w-full transition-opacity duration-200 ${dimmed ? "opacity-70" : ""}`} />
      <textarea
        ref={input}
        data-oa-keys
        aria-label={label}
        aria-roledescription="web page"
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        className="absolute inset-0 h-full w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-transparent caret-transparent outline-none selection:bg-transparent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--oa-accent)]/40"
        style={{ cursor, touchAction: "none" }}
        value=""
        onChange={() => undefined}
        onKeyDown={(e) => onKey(e, "down")}
        onKeyUp={(e) => onKey(e, "up")}
        onPaste={(e) => { e.preventDefault(); const t = e.clipboardData.getData("text/plain"); if (t) send({ t: "text", text: t }); }}
        onCompositionEnd={(e) => { if (e.data) send({ t: "text", text: e.data }); }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => { touch.current = null; }}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); const p = norm(e.clientX, e.clientY); onContextMenu(e.clientX, e.clientY, p.x, p.y); }}
        onDragStart={(e) => e.preventDefault()}
      />
    </div>
  );
});

"use client";
/** WebSocket link to the brain's shared browser session (/ws/os/browser): live JPEG frames + JSON state. */
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/os/api";

export interface TabInfo {
  id: number; url: string; title: string; loading: boolean; favicon: string; active: boolean;
  can_back: boolean; can_forward: boolean; zoom: number; error: PageError | null; crashed: boolean;
}
export interface PageError { kind: "network" | "blocked"; message: string; url: string }
export interface BrowserState {
  started: boolean; fatal: string; active: number | null; tabs: TabInfo[]; url: string; title: string; loading: boolean;
  can_back: boolean; can_forward: boolean; zoom: number; error: PageError | null; crashed: boolean;
  viewport: { w: number; h: number; dpr: number }; max_tabs: number;
}
export interface Download { id: string; name: string; path: string; state: "progress" | "done" | "failed"; url: string; error: string }
export interface PageDialog { id: string; kind: "confirm" | "prompt" | "beforeunload" | "alert"; message: string; default: string; host: string }
export interface HitInfo { link?: string; link_text?: string; image?: string; editable?: boolean; selection?: string }
export type Conn = "connecting" | "open" | "closed";

/** modifier bit mask understood by the brain (CDP order) */
export const modsOf = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) =>
  (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);

interface Handlers {
  onFrame: (data: ArrayBuffer) => Promise<void>;
  onNotice?: (level: string, message: string) => void;
  onCopied?: (text: string) => void;
}

export function useBrowserSocket(h: Handlers) {
  const [conn, setConn] = useState<Conn>("connecting");
  const [state, setState] = useState<BrowserState | null>(null);
  const [cursor, setCursor] = useState("default");
  const [downloads, setDownloads] = useState<Download[]>([]);
  const [dialog, setDialog] = useState<PageDialog | null>(null);
  const [find, setFind] = useState<{ found: boolean; count: number } | null>(null);
  const [retryIn, setRetryIn] = useState(0);
  const ws = useRef<WebSocket | null>(null);
  const hand = useRef(h);
  hand.current = h;
  const hits = useRef(new Map<number, (v: HitInfo) => void>());
  const hitSeq = useRef(0);
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tick = useRef<ReturnType<typeof setInterval> | null>(null);
  const alive = useRef(true);
  const openHooks = useRef<(() => void)[]>([]);

  const send = useCallback((msg: Record<string, unknown>) => {
    const s = ws.current;
    if (s && s.readyState === WebSocket.OPEN) { s.send(JSON.stringify(msg)); return true; }
    return false;
  }, []);

  const connect = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    if (tick.current) clearInterval(tick.current);
    setRetryIn(0);
    ws.current?.close();
    setConn("connecting");
    let s: WebSocket;
    try { s = new WebSocket(api.wsUrl("/ws/os/browser")); } catch { setConn("closed"); return; }
    s.binaryType = "arraybuffer";
    ws.current = s;
    let busy = false;
    s.onopen = () => {
      attempt.current = 0;
      setConn("open");
      openHooks.current.forEach((f) => f());
    };
    s.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        if (busy) return;
        busy = true;
        hand.current.onFrame(ev.data).catch(() => undefined).finally(() => {
          busy = false;
          if (s.readyState === WebSocket.OPEN) s.send('{"t":"ack"}');
        });
        return;
      }
      let m: any;
      try { m = JSON.parse(ev.data as string); } catch { return; }
      switch (m.t) {
        case "state": setState(m as BrowserState); break;
        case "cursor": setCursor(String(m.cursor || "default")); break;
        case "notice": hand.current.onNotice?.(String(m.level || "info"), String(m.message || "")); break;
        case "copied": hand.current.onCopied?.(String(m.text || "")); break;
        case "find": setFind({ found: !!m.found, count: Number(m.count) || 0 }); break;
        case "dialog": setDialog(m as PageDialog); break;
        case "download": setDownloads((d) => [m as Download, ...d.filter((x) => x.id !== m.id)].slice(0, 50)); break;
        case "hit": { const r = hits.current.get(Number(m.id)); if (r) { hits.current.delete(Number(m.id)); r(m as HitInfo); } break; }
      }
    };
    s.onclose = () => {
      if (ws.current !== s) return;
      ws.current = null;
      setConn("closed");
      if (!alive.current) return;
      const wait = Math.min(15, 2 ** attempt.current);
      attempt.current += 1;
      setRetryIn(wait);
      tick.current = setInterval(() => setRetryIn((n) => Math.max(0, n - 1)), 1000);
      timer.current = setTimeout(connect, wait * 1000);
    };
  }, []);

  useEffect(() => {
    alive.current = true;
    connect();
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
      if (tick.current) clearInterval(tick.current);
      const s = ws.current;
      ws.current = null;
      s?.close();
    };
  }, [connect]);

  const hitTest = useCallback((x: number, y: number) => new Promise<HitInfo>((resolve) => {
    const id = ++hitSeq.current;
    hits.current.set(id, resolve);
    if (!send({ t: "hit", id, x, y })) { hits.current.delete(id); resolve({}); return; }
    setTimeout(() => { if (hits.current.delete(id)) resolve({}); }, 1500);
  }), [send]);

  /** register a callback run every time the socket (re)opens */
  const onOpen = useCallback((f: () => void) => {
    openHooks.current.push(f);
    return () => { openHooks.current = openHooks.current.filter((x) => x !== f); };
  }, []);

  return { conn, state, cursor, downloads, dialog, setDialog, find, setFind, retryIn, send, retry: connect, hitTest, onOpen };
}

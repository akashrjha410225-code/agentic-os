"use client";

import { useEffect, useState } from "react";
import { api } from "./api";
import type { StreamSnapshot } from "./types";

export type OsEvent = { kind: string; [k: string]: unknown };
type Handler = (ev: OsEvent) => void;

const handlers = new Set<Handler>();
export function emitOsEvent(ev: OsEvent) {
  handlers.forEach((h) => {
    try {
      h(ev);
    } catch {
      /* ignore */
    }
  });
}
export function useOsEvents(handler: Handler) {
  useEffect(() => {
    handlers.add(handler);
    return () => {
      handlers.delete(handler);
    };
  }, [handler]);
}

/* ---- shared /ws/os/stream singleton (ref-counted) ---- */
type StreamListener = (s: StreamSnapshot, hist: StreamSnapshot[]) => void;
const listeners = new Set<StreamListener>();
let ws: WebSocket | null = null;
let hist: StreamSnapshot[] = [];
let retry: ReturnType<typeof setTimeout> | null = null;
let last: StreamSnapshot | null = null;

function ensureStream() {
  if (ws || typeof window === "undefined") return;
  try {
    ws = new WebSocket(api.wsUrl("/ws/os/stream"));
  } catch {
    return;
  }
  ws.onmessage = (m) => {
    try {
      const s = JSON.parse(m.data) as StreamSnapshot;
      last = s;
      hist = [...hist.slice(-119), s];
      listeners.forEach((l) => l(s, hist));
    } catch {
      /* ignore */
    }
  };
  ws.onclose = () => {
    ws = null;
    if (listeners.size > 0) retry = setTimeout(ensureStream, 2000);
  };
  ws.onerror = () => ws?.close();
}

export function useSystemStream(): { snap: StreamSnapshot | null; history: StreamSnapshot[] } {
  const [state, setState] = useState<{ snap: StreamSnapshot | null; history: StreamSnapshot[] }>({ snap: last, history: hist });
  useEffect(() => {
    const l: StreamListener = (s, h) => setState({ snap: s, history: h });
    listeners.add(l);
    ensureStream();
    return () => {
      listeners.delete(l);
      if (listeners.size === 0) {
        if (retry) clearTimeout(retry);
        ws?.close();
        ws = null;
      }
    };
  }, []);
  return state;
}

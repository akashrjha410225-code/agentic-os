"use client";
import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { Loader2, RefreshCw, WifiOff } from "lucide-react";
import { api } from "@/os/api";
import { currentMode } from "@/theme/mode";

function cssVar(name: string, fallback: string): string {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  } catch {
    return fallback;
  }
}

const monoFont = () => cssVar("--oa-font-mono", '"JetBrains Mono", ui-monospace, monospace') + ', "Fira Code", "DejaVu Sans Mono", Menlo, monospace';
/** base size from --oa-term-size (e.g. "13px"); the per-window zoom offsets it */
export const termBaseSize = () => { const n = parseFloat(cssVar("--oa-term-size", "13px")); return Number.isFinite(n) && n >= 8 ? n : 13; };

function buildTheme() {
  const text = cssVar("--oa-text-primary", "#f8fafc");
  const accent = cssVar("--oa-accent", "#6366f1");
  const light = currentMode() === "light";
  return {
    background: "rgba(0,0,0,0)",
    foreground: text,
    cursor: accent,
    cursorAccent: light ? "#ffffff" : "#0b0d14",
    selectionBackground: light ? "rgba(99,102,241,0.28)" : "rgba(99,102,241,0.40)",
    ...(light
      ? { black: "#1f2937", red: "#b91c1c", green: "#15803d", yellow: "#a16207", blue: "#1d4ed8", magenta: "#7e22ce", cyan: "#0e7490", white: "#6b7280",
          brightBlack: "#4b5563", brightRed: "#dc2626", brightGreen: "#16a34a", brightYellow: "#ca8a04", brightBlue: "#2563eb", brightMagenta: "#9333ea", brightCyan: "#0891b2", brightWhite: "#374151" }
      : { black: "#1e2233", red: "#f87171", green: "#4ade80", yellow: "#fbbf24", blue: "#60a5fa", magenta: "#c084fc", cyan: "#22d3ee", white: "#e2e8f0",
          brightBlack: "#64748b", brightRed: "#fca5a5", brightGreen: "#86efac", brightYellow: "#fde68a", brightBlue: "#93c5fd", brightMagenta: "#d8b4fe", brightCyan: "#67e8f9", brightWhite: "#f8fafc" }),
  };
}

type Status = "connecting" | "open" | "closed";

export default function TermPane({
  active, cwd, fontSize, onTitle, onExit,
}: {
  active: boolean;
  cwd?: string;
  fontSize: number;
  onTitle: (t: string) => void;
  onExit?: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const sock = useRef<WebSocket | null>(null);
  const [status, setStatus] = useState<Status>("connecting");
  const [closeInfo, setCloseInfo] = useState("");
  const [gen, setGen] = useState(0); // bump to reconnect
  const activeRef = useRef(active);
  activeRef.current = active;
  const onTitleRef = useRef(onTitle);
  onTitleRef.current = onTitle;
  const onExitRef = useRef(onExit);
  onExitRef.current = onExit;

  // create terminal once
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const t = new Terminal({
      fontFamily: monoFont(),
      fontSize,
      cursorBlink: true,
      allowTransparency: true,
      scrollback: 5000,
      theme: buildTheme(),
      allowProposedApi: true,
    });
    const f = new FitAddon();
    t.loadAddon(f);
    t.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri, "_blank", "noopener")));
    t.open(el);
    term.current = t;
    fit.current = f;
    try { f.fit(); } catch { /* ignore */ }

    t.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      const k = e.key.toLowerCase();
      if (e.ctrlKey && e.shiftKey && k === "c") {
        const s = t.getSelection();
        if (s) navigator.clipboard?.writeText(s).catch(() => undefined);
        return false;
      }
      if (e.ctrlKey && e.shiftKey && k === "v") {
        navigator.clipboard?.readText().then((x) => x && t.paste(x)).catch(() => undefined);
        return false;
      }
      if (e.ctrlKey && e.shiftKey && (k === "t" || k === "w")) return false;
      if (e.ctrlKey && !e.shiftKey && (k === "+" || k === "=" || k === "-" || k === "0")) return false;
      return true;
    });

    t.onTitleChange((s) => s && onTitleRef.current(s));

    const enc = new TextEncoder();
    t.onData((d) => {
      const s = sock.current;
      if (s && s.readyState === WebSocket.OPEN) s.send(enc.encode(d));
    });
    t.onBinary((d) => {
      const s = sock.current;
      if (s && s.readyState === WebSocket.OPEN) {
        const b = new Uint8Array(d.length);
        for (let i = 0; i < d.length; i++) b[i] = d.charCodeAt(i) & 255;
        s.send(b);
      }
    });
    t.onResize(({ cols, rows }) => {
      const s = sock.current;
      if (s && s.readyState === WebSocket.OPEN) s.send(JSON.stringify({ type: "resize", cols, rows }));
    });

    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (!activeRef.current || !el.offsetParent) return;
        try { f.fit(); } catch { /* ignore */ }
      });
    });
    ro.observe(el);

    // theme refresh if CSS vars change (accent/theme switches toggle class/style on <html>)
    const mo = new MutationObserver(() => { t.options.theme = buildTheme(); t.options.fontFamily = monoFont(); });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      const s = sock.current;
      sock.current = null;
      if (s) { s.onclose = null; s.onerror = null; s.onmessage = null; try { s.close(); } catch { /* ignore */ } }
      t.dispose();
      term.current = null;
      fit.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // connect / reconnect
  useEffect(() => {
    const t = term.current;
    if (!t) return;
    setStatus("connecting");
    let dead = false;
    let ws: WebSocket;
    try { fit.current?.fit(); } catch { /* ignore */ }
    const q = new URLSearchParams({ cols: String(t.cols || 80), rows: String(t.rows || 24) });
    if (cwd) q.set("cwd", cwd);
    try {
      ws = new WebSocket(api.wsUrl(`/ws/os/pty?${q.toString()}`));
    } catch (e) {
      setStatus("closed");
      setCloseInfo(String(e));
      return;
    }
    ws.binaryType = "arraybuffer";
    sock.current = ws;
    ws.onopen = () => {
      if (dead) return;
      setStatus("open");
      if (gen > 0) t.write("\r\n\x1b[2m[reconnected — new session]\x1b[0m\r\n");
      ws.send(JSON.stringify({ type: "resize", cols: t.cols, rows: t.rows }));
      if (activeRef.current) t.focus();
    };
    ws.onmessage = (m) => {
      if (typeof m.data === "string") t.write(m.data);
      else t.write(new Uint8Array(m.data as ArrayBuffer));
    };
    ws.onclose = (ev) => {
      if (dead) return;
      setStatus("closed");
      setCloseInfo(ev.reason || (ev.code === 1006 ? "Connection lost or backend unreachable" : `Closed (${ev.code})`));
      onExitRef.current?.();
    };
    ws.onerror = () => { /* onclose follows */ };
    return () => {
      dead = true;
      ws.onclose = null;
      ws.onmessage = null;
      try { ws.close(); } catch { /* ignore */ }
      if (sock.current === ws) sock.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gen]);

  // font zoom
  useEffect(() => {
    const t = term.current;
    if (!t) return;
    t.options.fontSize = fontSize;
    try { fit.current?.fit(); } catch { /* ignore */ }
  }, [fontSize]);

  // focus + fit when becoming active
  useEffect(() => {
    if (!active) return;
    const id = requestAnimationFrame(() => {
      try { fit.current?.fit(); } catch { /* ignore */ }
      term.current?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [active]);

  return (
    <div className="relative h-full w-full" style={{ display: active ? "block" : "none" }}>
      <div ref={host} className="h-full w-full px-2 py-1" />
      {status === "connecting" && (
        <div className="pointer-events-none absolute right-3 top-2 flex items-center gap-1.5 rounded-full bg-black/40 px-2.5 py-1 text-[11px]">
          <Loader2 size={11} className="animate-spin" /> Connecting…
        </div>
      )}
      {status === "closed" && (
        <div className="absolute inset-x-3 bottom-3 flex items-center gap-3 rounded-xl border px-3 py-2 text-xs" style={{ background: "var(--oa-bg-elevated)", borderColor: "var(--oa-border)" }} role="alert">
          <WifiOff size={15} className="shrink-0 text-amber-400" />
          <div className="min-w-0 flex-1">
            <div className="font-medium">Terminal disconnected</div>
            <div className="truncate opacity-70">{closeInfo}</div>
          </div>
          <button onClick={() => setGen((g) => g + 1)} className="flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 font-medium" style={{ background: "var(--oa-accent)", color: "white" }}>
            <RefreshCw size={12} /> Reconnect
          </button>
        </div>
      )}
    </div>
  );
}

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, FolderOpen, ListMusic, Maximize, Minimize, Music2, Pause, Play, Plus, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Volume1, Volume2, VolumeX, X } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { useWm } from "@/os/wm";
import { toast } from "@/os/toast";
import { AUDIO_EXT, VIDEO_EXT, basename, dirname, errMsg, extOf, fmtTime, rawUrl } from "../_shared/util";

interface Track { path: string; name: string; kind: "audio" | "video" }
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

const trackOf = (path: string, name = basename(path)): Track | null => {
  const x = extOf(name);
  return AUDIO_EXT.has(x) ? { path, name, kind: "audio" } : VIDEO_EXT.has(x) ? { path, name, kind: "video" } : null;
};

async function listDir(dir: string): Promise<{ tracks: Track[]; subdirs: number }> {
  const r = await api.get<{ entries: { name: string; path: string; type: string; mime?: string }[] }>(`/api/os/fs/list?path=${encodeURIComponent(dir)}&hidden=0`);
  const tracks = (r.entries ?? []).filter((e) => e.type !== "dir").map((e) => trackOf(e.path, e.name)).filter((t): t is Track => !!t);
  return { tracks, subdirs: (r.entries ?? []).filter((e) => e.type === "dir").length };
}

export default function MediaApp({ win, args }: AppProps) {
  const [list, setList] = useState<Track[]>([]);
  const [idx, setIdx] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [dur, setDur] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [vol, setVol] = useState(0.8);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const [loop, setLoop] = useState<"off" | "all" | "one">("off");
  const [shuffle, setShuffle] = useState(false);
  const [fs, setFs] = useState(false);
  const [panel, setPanel] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [dropHot, setDropHot] = useState(false);
  const [openPath, setOpenPath] = useState("");
  const [hud, setHud] = useState(true);

  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const media = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const actx = useRef<AudioContext | null>(null);
  const analyser = useRef<AnalyserNode | null>(null);
  const sourceNode = useRef<MediaElementAudioSourceNode | null>(null);
  const corsOk = useRef(true);
  const hudTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const history = useRef<number[]>([]);

  const cur = list[idx] ?? null;

  useEffect(() => {
    try {
      const v = Number(localStorage.getItem("oa.media.vol"));
      if (!Number.isNaN(v) && localStorage.getItem("oa.media.vol") !== null) setVol(Math.max(0, Math.min(1, v)));
    } catch { /* ignore */ }
  }, []);
  useEffect(() => { try { localStorage.setItem("oa.media.vol", String(vol)); } catch { /* ignore */ } }, [vol]);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(() => { const n = el.clientWidth < 560; setNarrow(n); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* ---- playlist building ---- */
  const addPaths = useCallback(async (paths: string[], opts?: { replace?: boolean; startAt?: string }) => {
    setLoadingList(true);
    setErr(null);
    try {
      const out: Track[] = [];
      for (const p of paths) {
        const t = trackOf(p);
        if (t) { out.push(t); continue; }
        try {
          const l = await listDir(p);
          out.push(...l.tracks);
        } catch { /* not a dir or unreadable */ }
      }
      if (!out.length) { setErr("No playable audio or video files found."); return; }
      setList((old) => {
        const base = opts?.replace ? [] : old;
        const seen = new Set(base.map((t) => t.path));
        const merged = [...base, ...out.filter((t) => !seen.has(t.path))];
        if (opts?.replace) {
          const start = opts.startAt ? merged.findIndex((t) => t.path === opts.startAt) : 0;
          setIdx(Math.max(0, start));
        } else if (old.length === 0) setIdx(0);
        return merged;
      });
    } finally { setLoadingList(false); }
  }, []);

  const argPath = typeof args?.path === "string" ? (args.path as string) : null;
  useEffect(() => {
    if (!argPath) return;
    (async () => {
      const t = trackOf(argPath);
      if (t) {
        // scan siblings for the playlist
        try {
          const { tracks } = await listDir(dirname(argPath));
          const all = tracks.some((x) => x.path === argPath) ? tracks : [t, ...tracks];
          setList(all);
          setIdx(Math.max(0, all.findIndex((x) => x.path === argPath)));
          setErr(null);
        } catch {
          setList([t]);
          setIdx(0);
        }
      } else addPaths([argPath], { replace: true });
    })();
  }, [argPath, addPaths]);

  /* ---- load current track ---- */
  useEffect(() => {
    const m = media.current;
    if (!m) return;
    if (!cur) { m.removeAttribute("src"); m.load(); setPlaying(false); setTime(0); setDur(0); return; }
    setErr(null);
    corsOk.current = true;
    m.crossOrigin = "anonymous";
    m.src = rawUrl(api, cur.path);
    m.playbackRate = rate;
    m.play().catch(() => undefined);
    useWm.getState().setTitle(win.id, `${cur.name} — Media`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cur?.path]);

  useEffect(() => { if (media.current) { media.current.volume = vol; media.current.muted = muted; } }, [vol, muted]);
  useEffect(() => { if (media.current) media.current.playbackRate = rate; }, [rate]);

  /* ---- navigation ---- */
  const pick = useCallback((dir: 1 | -1, auto = false) => {
    if (!list.length) return;
    if (auto && loop === "one") { const m = media.current; if (m) { m.currentTime = 0; m.play().catch(() => undefined); } return; }
    let n: number;
    if (shuffle && list.length > 1) {
      do { n = Math.floor(Math.random() * list.length); } while (n === idx);
    } else {
      n = idx + dir;
      if (n >= list.length) { if (loop === "all" || !auto) n = 0; else { setPlaying(false); return; } }
      if (n < 0) n = list.length - 1;
    }
    setIdx(n);
  }, [list.length, idx, loop, shuffle]);

  const toggle = useCallback(() => {
    const m = media.current;
    if (!m || !cur) return;
    if (m.paused) m.play().catch((e) => setErr(errMsg(e)));
    else m.pause();
  }, [cur]);
  const seek = useCallback((t: number) => { const m = media.current; if (m && isFinite(m.duration)) m.currentTime = Math.max(0, Math.min(m.duration, t)); }, []);

  /* ---- visualizer ---- */
  const ensureAudioGraph = () => {
    const m = media.current;
    if (!m || sourceNode.current || !corsOk.current) return;
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext;
      const ctx: AudioContext = new Ctx();
      const src = ctx.createMediaElementSource(m);
      const an = ctx.createAnalyser();
      an.fftSize = 256;
      an.smoothingTimeConstant = 0.8;
      src.connect(an);
      an.connect(ctx.destination);
      actx.current = ctx;
      analyser.current = an;
      sourceNode.current = src;
    } catch { /* visualizer unavailable */ }
  };

  useEffect(() => {
    let raf = 0;
    const c = canvas.current;
    if (!c) return;
    const g = c.getContext("2d");
    if (!g) return;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const w = c.clientWidth, h = c.clientHeight;
      if (c.width !== w * devicePixelRatio || c.height !== h * devicePixelRatio) { c.width = w * devicePixelRatio; c.height = h * devicePixelRatio; }
      g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
      g.clearRect(0, 0, w, h);
      const an = analyser.current;
      const bars = Math.max(16, Math.min(64, Math.floor(w / 12)));
      const data = new Uint8Array(an ? an.frequencyBinCount : 0);
      if (an) an.getByteFrequencyData(data);
      const accent = getComputedStyle(root.current ?? document.body).getPropertyValue("--oa-accent").trim() || "#6366f1";
      const bw = w / bars;
      const t = performance.now() / 1000;
      for (let i = 0; i < bars; i++) {
        let v: number;
        if (an && data.length) v = (data[Math.floor((i / bars) * data.length * 0.75)] ?? 0) / 255;
        else v = playing ? 0.15 + 0.12 * (Math.sin(t * 3 + i * 0.5) + 1) : 0.05; // no analyser: gentle idle animation
        history.current[i] = Math.max(v, (history.current[i] ?? 0) - 0.02);
        const bh = Math.max(3, history.current[i] * h * 0.7);
        const grad = g.createLinearGradient(0, h, 0, h - bh);
        grad.addColorStop(0, accent);
        grad.addColorStop(1, "#c084fc");
        g.fillStyle = grad;
        const x = i * bw + bw * 0.15;
        const r = Math.min(bw * 0.35, 4);
        g.beginPath();
        g.roundRect?.(x, h - bh, bw * 0.7, bh, r);
        if (!g.roundRect) g.rect(x, h - bh, bw * 0.7, bh);
        g.fill();
      }
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [playing, cur?.kind]);

  /* ---- fullscreen ---- */
  useEffect(() => {
    const f = () => setFs(document.fullscreenElement === stage.current);
    document.addEventListener("fullscreenchange", f);
    return () => document.removeEventListener("fullscreenchange", f);
  }, []);
  const toggleFs = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
    else (stage.current ?? root.current)?.requestFullscreen?.().catch(() => toast("Fullscreen unavailable", undefined, "warning"));
  };

  /* ---- hud autohide for video ---- */
  const poke = () => {
    setHud(true);
    if (hudTimer.current) clearTimeout(hudTimer.current);
    hudTimer.current = setTimeout(() => setHud(false), 2800);
  };
  useEffect(() => () => { if (hudTimer.current) clearTimeout(hudTimer.current); }, []);
  useEffect(() => { if (!playing) setHud(true); else poke(); }, [playing]);

  /* ---- keyboard ---- */
  const onKey = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.tagName === "INPUT" && (t as HTMLInputElement).type === "text") return;
    const m = media.current;
    const k = e.key;
    if (k === " " || k.toLowerCase() === "k") { e.preventDefault(); toggle(); }
    else if (k === "ArrowRight") { e.preventDefault(); seek((m?.currentTime ?? 0) + (e.shiftKey ? 30 : 5)); }
    else if (k === "ArrowLeft") { e.preventDefault(); seek((m?.currentTime ?? 0) - (e.shiftKey ? 30 : 5)); }
    else if (k === "ArrowUp") { e.preventDefault(); setVol((v) => Math.min(1, +(v + 0.05).toFixed(2))); setMuted(false); }
    else if (k === "ArrowDown") { e.preventDefault(); setVol((v) => Math.max(0, +(v - 0.05).toFixed(2))); }
    else if (k.toLowerCase() === "m") setMuted((x) => !x);
    else if (k.toLowerCase() === "f") toggleFs();
    else if (k.toLowerCase() === "n") pick(1);
    else if (k.toLowerCase() === "p") pick(-1);
    else if (k.toLowerCase() === "l") setLoop((l) => (l === "off" ? "all" : l === "all" ? "one" : "off"));
    else if (k.toLowerCase() === "s") setShuffle((s) => !s);
    else if (k === ">" || k === ".") setRate((r) => SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(r) + 1)] ?? 1);
    else if (k === "<" || k === ",") setRate((r) => SPEEDS[Math.max(0, SPEEDS.indexOf(r) - 1)] ?? 1);
    else if (/^[0-9]$/.test(k) && dur) seek((Number(k) / 10) * dur);
  };

  /* ---- drop from Files ---- */
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDropHot(false);
    const raw = e.dataTransfer.getData("application/x-oa-paths");
    if (!raw) return;
    try { addPaths(JSON.parse(raw) as string[]); } catch { /* ignore */ }
  };

  const isVideo = cur?.kind === "video";
  const VolIcon = muted || vol === 0 ? VolumeX : vol < 0.5 ? Volume1 : Volume2;
  const pct = dur ? (time / dur) * 100 : 0;
  const bufPct = dur ? (buffered / dur) * 100 : 0;
  const btn = "grid h-9 w-9 place-items-center rounded-full transition-colors hover:bg-white/10 active:bg-white/15 disabled:opacity-30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]";
  const showPanel = panel && (list.length > 0 || !narrow);

  const emptyUi = useMemo(() => (
    <div className="grid h-full place-items-center p-6">
      <div className="flex w-full max-w-sm flex-col items-center gap-4 text-center">
        <div className="grid h-16 w-16 place-items-center rounded-3xl bg-gradient-to-br from-rose-500 to-red-600 shadow-lg"><Music2 size={30} color="white" /></div>
        <div><div className="text-base font-semibold">Media Player</div><div className="text-xs opacity-60">Play audio and video from your files. Drop files or folders here.</div></div>
        <form className="flex w-full gap-2" onSubmit={(e) => { e.preventDefault(); const p = openPath.trim(); if (p) { addPaths([p], { replace: true, startAt: p }); setOpenPath(""); } }}>
          <input value={openPath} onChange={(e) => setOpenPath(e.target.value)} placeholder="/path/to/file-or-folder" aria-label="Path to open" className="h-9 min-w-0 flex-1 rounded-lg bg-white/[0.06] px-3 text-xs outline-none focus:ring-1 focus:ring-[var(--oa-accent)]" style={{ border: "1px solid var(--oa-border)" }} />
          <button className="h-9 rounded-lg px-3 text-xs font-medium text-white" style={{ background: "var(--oa-accent)" }}>Open</button>
        </form>
        <button onClick={() => useWm.getState().open("files")} className="flex items-center gap-1.5 rounded-lg bg-white/[0.06] px-3 py-2 text-xs hover:bg-white/10"><FolderOpen size={14} />Browse in Files</button>
      </div>
    </div>
  ), [openPath, addPaths]);

  return (
    <div ref={root} tabIndex={0} onKeyDown={onKey}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("application/x-oa-paths")) { e.preventDefault(); setDropHot(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropHot(false); }}
      onDrop={onDrop}
      className="relative flex h-full min-h-0 w-full text-[13px] outline-none" style={{ color: "var(--oa-text-primary)" }} aria-label="Media player">
      <div className="flex min-w-0 flex-1 flex-col">
        {/* stage */}
        <div ref={stage} className="relative min-h-0 flex-1 bg-black/30" onMouseMove={isVideo ? poke : undefined} onDoubleClick={toggleFs}>
          <video
            ref={media}
            className="absolute inset-0 h-full w-full object-contain"
            style={{ visibility: isVideo ? "visible" : "hidden" }}
            playsInline
            onClick={toggle}
            onPlay={() => { setPlaying(true); ensureAudioGraph(); actx.current?.resume().catch(() => undefined); }}
            onPause={() => setPlaying(false)}
            onEnded={() => pick(1, true)}
            onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
            onDurationChange={(e) => setDur(isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)}
            onProgress={(e) => { const b = e.currentTarget.buffered; if (b.length) setBuffered(b.end(b.length - 1)); }}
            onError={() => {
              const m = media.current;
              if (m && cur && corsOk.current && m.crossOrigin) {
                // CORS-less server: retry without visualizer support
                corsOk.current = false;
                m.removeAttribute("crossorigin");
                m.src = rawUrl(api, cur.path);
                m.play().catch(() => undefined);
              } else setErr(`Can’t play “${cur?.name}”. The format may be unsupported or the backend unreachable.`);
            }}
          />
          {!cur && emptyUi}
          {cur && !isVideo && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6">
              <motion.div animate={playing ? { scale: [1, 1.04, 1] } : { scale: 1 }} transition={{ repeat: Infinity, duration: 2.4 }} className="grid h-28 w-28 place-items-center rounded-[28px] bg-gradient-to-br from-rose-500 to-fuchsia-600 shadow-2xl">
                <Music2 size={48} color="white" />
              </motion.div>
              <div className="max-w-full text-center"><div className="truncate text-base font-semibold">{cur.name.replace(/\.[^.]+$/, "")}</div><div className="truncate text-xs opacity-60">{dirname(cur.path)}</div></div>
              <canvas ref={canvas} className="h-28 w-full max-w-lg" aria-hidden />
            </div>
          )}
          {err && (
            <div className="absolute inset-x-4 top-4 flex items-start gap-2 rounded-xl p-3 text-xs" style={{ background: "var(--oa-bg-elevated)", border: "1px solid var(--oa-border)" }} role="alert">
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-400" /><span className="flex-1">{err}</span>
              <button onClick={() => setErr(null)} aria-label="Dismiss"><X size={13} /></button>
            </div>
          )}
          {loadingList && <div className="absolute right-3 top-3 rounded-full bg-black/50 px-2.5 py-1 text-[11px]">Scanning…</div>}
          {cur && !playing && isVideo && time === 0 && (
            <button onClick={toggle} aria-label="Play" className="absolute left-1/2 top-1/2 grid h-16 w-16 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/50 backdrop-blur hover:bg-black/60"><Play size={28} fill="white" color="white" /></button>
          )}
          <AnimatePresence>{dropHot && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-2xl border-2 border-dashed" style={{ borderColor: "var(--oa-accent)", background: "color-mix(in srgb, var(--oa-accent) 15%, transparent)" }}>
              <span className="flex items-center gap-2 text-sm font-medium"><Plus size={16} />Add to playlist</span>
            </motion.div>)}
          </AnimatePresence>
        </div>

        {/* controls */}
        <div className="shrink-0 border-t px-3 pb-2 pt-2" style={{ borderColor: "var(--oa-border)", opacity: isVideo && fs && !hud ? 0 : 1 }}>
          <div className="flex items-center gap-2">
            <span className="w-11 text-right text-[11px] tabular-nums opacity-70">{fmtTime(time)}</span>
            <div className="group relative h-5 flex-1">
              <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-white/10 transition-all group-hover:h-1.5">
                <div className="absolute inset-y-0 left-0 bg-white/15" style={{ width: `${bufPct}%` }} />
                <div className="absolute inset-y-0 left-0" style={{ width: `${pct}%`, background: "var(--oa-accent)" }} />
              </div>
              <input type="range" min={0} max={dur || 1} step={0.1} value={Math.min(time, dur || 1)} disabled={!cur} onChange={(e) => seek(Number(e.target.value))} aria-label="Seek" className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
            </div>
            <span className="w-11 text-[11px] tabular-nums opacity-70">{fmtTime(dur)}</span>
          </div>
          <div className="mt-1 flex items-center gap-0.5">
            <button className={btn} disabled={!cur} onClick={() => setShuffle((s) => !s)} aria-pressed={shuffle} aria-label="Shuffle" title="Shuffle (S)" style={shuffle ? { color: "var(--oa-accent)" } : undefined}><Shuffle size={16} /></button>
            <button className={btn} disabled={!cur} onClick={() => pick(-1)} aria-label="Previous" title="Previous (P)"><SkipBack size={17} /></button>
            <button onClick={toggle} disabled={!cur} aria-label={playing ? "Pause" : "Play"} className="grid h-11 w-11 place-items-center rounded-full text-white transition-transform active:scale-95 disabled:opacity-30" style={{ background: "var(--oa-accent)" }}>
              {playing ? <Pause size={20} fill="white" /> : <Play size={20} fill="white" className="ml-0.5" />}
            </button>
            <button className={btn} disabled={!cur} onClick={() => pick(1)} aria-label="Next" title="Next (N)"><SkipForward size={17} /></button>
            <button className={btn} disabled={!cur} onClick={() => setLoop((l) => (l === "off" ? "all" : l === "all" ? "one" : "off"))} aria-label={`Repeat: ${loop}`} title="Repeat (L)" style={loop !== "off" ? { color: "var(--oa-accent)" } : undefined}>
              {loop === "one" ? <Repeat1 size={16} /> : <Repeat size={16} />}
            </button>
            <span className="flex-1" />
            <button className="h-8 rounded-lg px-2 text-xs tabular-nums hover:bg-white/10" onClick={() => setRate((r) => SPEEDS[(SPEEDS.indexOf(r) + 1) % SPEEDS.length] ?? 1)} aria-label={`Speed ${rate}x`} title="Playback speed (< >)">{rate}×</button>
            <div className="group flex items-center">
              <button className={btn} onClick={() => setMuted((m) => !m)} aria-label={muted ? "Unmute" : "Mute"} title="Mute (M)"><VolIcon size={17} /></button>
              <input type="range" min={0} max={1} step={0.01} value={muted ? 0 : vol} onChange={(e) => { setVol(Number(e.target.value)); setMuted(false); }} aria-label="Volume" className="h-1 w-0 cursor-pointer appearance-none overflow-hidden rounded-full bg-white/20 accent-[var(--oa-accent)] transition-all group-hover:w-20 focus:w-20" />
            </div>
            {isVideo && <button className={btn} onClick={toggleFs} aria-label="Fullscreen" title="Fullscreen (F)">{fs ? <Minimize size={16} /> : <Maximize size={16} />}</button>}
            <button className={btn} onClick={() => setPanel((p) => !p)} aria-pressed={panel} aria-label="Toggle playlist" title="Playlist" style={panel ? { color: "var(--oa-accent)" } : undefined}><ListMusic size={16} /></button>
          </div>
        </div>
      </div>

      {/* playlist */}
      <AnimatePresence initial={false}>
        {showPanel && !fs && (
          <motion.aside
            initial={{ width: 0, opacity: 0 }} animate={{ width: narrow ? 190 : 240, opacity: 1 }} exit={{ width: 0, opacity: 0 }} transition={{ duration: 0.15 }}
            className={`flex shrink-0 flex-col overflow-hidden border-l ${narrow ? "absolute inset-y-0 right-0 z-10" : ""}`} style={{ borderColor: "var(--oa-border)", background: narrow ? "var(--oa-bg-elevated)" : undefined }} aria-label="Playlist"
          >
            <div className="flex items-center justify-between px-3 py-2"><span className="text-[11px] font-semibold uppercase tracking-wider opacity-60">Playlist · {list.length}</span>
              <div className="flex gap-0.5">
                <button onClick={() => useWm.getState().open("files")} aria-label="Browse files" title="Browse files" className="grid h-6 w-6 place-items-center rounded-md hover:bg-white/10"><Plus size={13} /></button>
                {list.length > 0 && <button onClick={() => { setList([]); setIdx(-1); }} aria-label="Clear playlist" title="Clear" className="grid h-6 w-6 place-items-center rounded-md hover:bg-white/10"><X size={13} /></button>}
              </div></div>
            <div className="min-h-0 flex-1 overflow-auto px-1.5 pb-2" role="listbox">
              {list.map((t, i) => (
                <div key={t.path} role="option" aria-selected={i === idx} onDoubleClick={() => setIdx(i)} onClick={() => setIdx(i)} className={`group flex cursor-default items-center gap-2 rounded-lg px-2 py-1.5 text-xs ${i === idx ? "bg-white/15" : "hover:bg-white/[0.07]"}`}>
                  <span className="grid h-5 w-5 shrink-0 place-items-center" style={i === idx ? { color: "var(--oa-accent)" } : { opacity: 0.5 }}>
                    {i === idx && playing ? <span className="flex h-3 items-end gap-[2px]">{[0, 1, 2].map((b) => <motion.span key={b} className="w-[2px] rounded-sm bg-current" animate={{ height: ["30%", "100%", "50%"] }} transition={{ repeat: Infinity, duration: 0.8, delay: b * 0.15, repeatType: "mirror" }} />)}</span> : <Music2 size={13} />}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{t.name}</span>
                  <button onClick={(e) => { e.stopPropagation(); setList((l) => l.filter((_, j) => j !== i)); if (i < idx) setIdx(idx - 1); else if (i === idx) setIdx(Math.min(i, list.length - 2)); }} aria-label={`Remove ${t.name}`} className="opacity-0 group-hover:opacity-70"><X size={12} /></button>
                </div>
              ))}
              {!list.length && <div className="p-4 text-center text-xs opacity-50">Empty — drag files here from Files.</div>}
            </div>
          </motion.aside>
        )}
      </AnimatePresence>
    </div>
  );
}

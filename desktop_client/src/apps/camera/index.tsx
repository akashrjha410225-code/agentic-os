"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Download, RefreshCw, Sparkles, Trash2, Video, VideoOff } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { toast } from "@/os/toast";
import { btnCls, cx, errMsg } from "../_ui";

interface Shot { id: string; url: string; device?: string; t: number }

export default function CameraApp(_: AppProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [live, setLive] = useState(false);
  const [msg, setMsg] = useState("Starting camera…");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [shots, setShots] = useState<Shot[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(false);
  const [mirror, setMirror] = useState(true);

  const stop = useCallback(() => { streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null; setLive(false); }, []);
  const start = useCallback(async (id?: string) => {
    stop();
    if (!navigator.mediaDevices?.getUserMedia) { setMsg("Live preview unavailable in this webview — use “Take photo” (server camera)."); return; }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: id ? { deviceId: { exact: id } } : true, audio: false });
      streamRef.current = s;
      setLive(true); setSel(null);
      requestAnimationFrame(() => { if (videoRef.current) videoRef.current.srcObject = s; });
      try { setDevices((await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput")); } catch { /* ignore */ }
    } catch (e) { setMsg(`Live preview unavailable (${e instanceof Error ? e.name : "error"}) — use “Take photo” to capture from the server camera.`); }
  }, [stop]);
  useEffect(() => { void start(); return stop; }, [start, stop]);
  useEffect(() => { if (live && videoRef.current && streamRef.current) videoRef.current.srcObject = streamRef.current; }, [live, sel]);

  const add = (url: string, device?: string) => { const s = { id: Math.random().toString(36).slice(2), url, device, t: Date.now() }; setShots((x) => [s, ...x]); setSel(s.id); setFlash(true); setTimeout(() => setFlash(false), 150); };
  const snap = async () => {
    const v = videoRef.current;
    if (live && v && v.videoWidth) {
      const c = document.createElement("canvas"); c.width = v.videoWidth; c.height = v.videoHeight;
      const ctx = c.getContext("2d"); if (!ctx) return;
      if (mirror) { ctx.translate(c.width, 0); ctx.scale(-1, 1); }
      ctx.drawImage(v, 0, 0);
      add(c.toDataURL("image/jpeg", 0.92), "webcam");
      return;
    }
    setBusy(true);
    stop();
    try {
      const d = await api.post<{ data_b64?: string; device?: string; error?: string }>("/api/camera/snap", {});
      if (d.data_b64) add(`data:image/jpeg;base64,${d.data_b64}`, d.device || "/dev/video0");
      else toast("Camera capture failed", d.error || "No image returned", "error");
    } catch (e) { toast("Camera capture failed", errMsg(e), "error"); } finally { setBusy(false); }
  };
  const analyze = async () => {
    try { await api.post("/api/prompt", { text: "Capture my screen and describe what is on it.", session_id: "default" }); toast("Agent is analyzing your screen", undefined, "agent"); }
    catch (e) { toast("Agent request failed", errMsg(e), "error"); }
  };
  const cur = shots.find((s) => s.id === sel);

  return (
    <div className="flex h-full min-h-0 flex-col text-[var(--oa-text-primary)]">
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black/60">
        {cur ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={cur.url} alt="Captured photo" className="h-full w-full object-contain" />
          : live ? <video ref={videoRef} autoPlay playsInline muted className={cx("h-full w-full object-cover", mirror && "-scale-x-100")} />
          : <div className="max-w-xs p-6 text-center text-xs text-[var(--oa-text-secondary)]"><VideoOff className="mx-auto mb-2 h-9 w-9 opacity-70" />{msg}</div>}
        {cur?.device && <span className="absolute left-2 top-2 rounded-md bg-black/70 px-2 py-0.5 font-mono text-[10px] text-emerald-300">{cur.device}</span>}
        {flash && <div className="pointer-events-none absolute inset-0 bg-white/80" />}
      </div>
      {shots.length > 0 && (
        <div className="flex gap-1.5 overflow-x-auto border-t border-[var(--oa-border)] p-1.5">
          {shots.map((s) => /* eslint-disable-next-line @next/next/no-img-element */ <button key={s.id} type="button" onClick={() => setSel(s.id)} aria-label="Select photo" className={cx("h-12 w-16 shrink-0 overflow-hidden rounded-md border-2", sel === s.id ? "border-[var(--oa-accent)]" : "border-transparent")}><img src={s.url} alt="" className="h-full w-full object-cover" /></button>)}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-center gap-2 border-t border-[var(--oa-border)] p-2.5">
        {devices.length > 1 && <select aria-label="Camera" value={deviceId} onChange={(e) => { setDeviceId(e.target.value); void start(e.target.value); }} className="rounded-lg border border-[var(--oa-border)] bg-black/25 px-2 py-1 text-xs">{devices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>)}</select>}
        {cur ? <button type="button" className={btnCls.ghost} onClick={() => { setSel(null); if (!live) void start(); }}><Video className="h-3.5 w-3.5" />Back to camera</button>
          : <button type="button" className={btnCls.ghost} onClick={() => setMirror(!mirror)}>Mirror: {mirror ? "on" : "off"}</button>}
        <button type="button" onClick={() => void snap()} disabled={busy} aria-label="Take photo" className="flex h-12 w-12 items-center justify-center rounded-full border-4 border-white/80 bg-white/20 transition hover:bg-white/40 active:scale-90 disabled:opacity-50"><Camera className="h-5 w-5" /></button>
        {!live && !cur && <button type="button" className={btnCls.ghost} onClick={() => void start()}><RefreshCw className="h-3.5 w-3.5" />Retry live</button>}
        {cur && <><a href={cur.url} download={`photo-${cur.t}.jpg`} className={btnCls.ghost}><Download className="h-3.5 w-3.5" />Save</a><button type="button" className={btnCls.danger} onClick={() => { setShots(shots.filter((s) => s.id !== cur.id)); setSel(null); }}><Trash2 className="h-3.5 w-3.5" />Delete</button></>}
        <button type="button" onClick={() => void analyze()} className={btnCls.primary}><Sparkles className="h-3.5 w-3.5" />Analyze screen</button>
      </div>
    </div>
  );
}

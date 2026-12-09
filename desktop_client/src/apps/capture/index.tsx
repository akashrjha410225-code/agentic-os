"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Circle, Copy, FolderOpen, Image as ImageIcon, Loader2, Pencil, Square, Timer, Trash2, Video, Maximize2 } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { useOsEvents } from "@/os/events";
import { useWm } from "@/os/wm";
import { toast } from "@/os/toast";
import { Empty, ErrorBox, Spinner } from "../_ui";
import { basename, errMsg, fmtBytes, fmtDate, fmtTime } from "../_shared/util";
import { Confirm, IconBtn, btn, card, cx, muted, notifyOpen, saveBlobToDir, stamp } from "../_ax/kit";
import { Annotator } from "./Annotator";

interface Shot { name: string; path: string; size: number; mtime: number }
interface Rec { name: string; path: string; size: number; mtime: number }

const rawUrl = (p: string) => api.url(`/api/os/fs/raw?path=${encodeURIComponent(p)}`);

export default function CaptureApp({ win }: AppProps) {
  const [shots, setShots] = useState<Shot[]>([]);
  const [recs, setRecs] = useState<Rec[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [annotate, setAnnotate] = useState<string | null>(null);
  const [del, setDel] = useState<{ path: string; name: string } | null>(null);
  const [view, setView] = useState<"shots" | "recs">("shots");
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [saving, setSaving] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const cancelled = useRef(false);

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ screenshots: Shot[] }>("/api/os/screenshots");
      setShots(r.screenshots);
      try {
        const l = await api.get<{ entries: (Rec & { type: string })[] }>("/api/os/fs/list?path=" + encodeURIComponent("~/Videos"));
        setRecs(l.entries.filter((e) => e.type === "file" && /\.(webm|mp4|mkv)$/i.test(e.name)).sort((a, b) => b.mtime - a.mtime));
      } catch { setRecs([]); }
      setError("");
    } catch (e) { setError(errMsg(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useOsEvents(useCallback((ev) => { if (ev.kind === "fs_change" && /\/(Pictures\/Screenshots|Videos)(\/|$)/.test(String(ev.path))) void load(); }, [load]));

  const takeShot = async (delay: number) => {
    if (busy) return;
    setBusy(true);
    const wm = useWm.getState();
    try {
      // count down in the UI, then hide this window so it is not in the picture
      for (let i = delay; i > 0; i--) { setCountdown(i); await new Promise((r) => setTimeout(r, 1000)); }
      setCountdown(0);
      wm.minimize(win.id);
      await new Promise((r) => setTimeout(r, 450));
      const r = await api.post<{ path: string; width: number; height: number }>("/api/os/screenshot", { delay: 0 });
      toast("Screenshot saved", `${basename(r.path)} · ${r.width}×${r.height}`, "success");
      void load();
    } catch (e) {
      toast("Screenshot failed", errMsg(e), "error");
    } finally {
      wm.focus(win.id);
      setCountdown(0);
      setBusy(false);
    }
  };

  const copyShot = async (s: Shot) => {
    try {
      const { brainUrl, token } = (await import("@/os/api")).getConn();
      const res = await fetch(`${brainUrl}/api/os/fs/raw?path=${encodeURIComponent(s.path)}`, { headers: { Authorization: `Bearer ${token}` } });
      const blob = await res.blob();
      await navigator.clipboard.write([new ClipboardItem({ [blob.type || "image/png"]: blob })]);
      toast("Copied to clipboard", s.name, "success");
    } catch (e) { toast("Could not copy image", errMsg(e), "error"); }
  };
  const trash = async () => {
    if (!del) return;
    const d = del; setDel(null);
    try { await api.post("/api/os/fs/delete", { paths: [d.path] }); toast("Moved to Trash", d.name, "success"); void load(); } catch (e) { toast("Delete failed", errMsg(e), "error"); }
  };

  /* ---------- screen recording ---------- */
  const startRec = async () => {
    if (!navigator.mediaDevices?.getDisplayMedia || typeof MediaRecorder === "undefined") return void toast("Screen recording is not supported here", "Your browser does not expose getDisplayMedia / MediaRecorder.", "warning");
    try {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: true });
      stream.current = s;
      const mime = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m));
      const mr = new MediaRecorder(s, mime ? { mimeType: mime } : undefined);
      chunks.current = []; cancelled.current = false;
      mr.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      mr.onstop = () => void finishRec();
      s.getVideoTracks()[0].addEventListener("ended", () => mr.state !== "inactive" && mr.stop());
      mr.start(1000);
      recorder.current = mr;
      setRecording(true); setElapsed(0); setView("recs");
      const t0 = Date.now();
      timer.current = setInterval(() => setElapsed((Date.now() - t0) / 1000), 250);
    } catch (e) {
      const n = (e as Error).name;
      if (n !== "NotAllowedError" && n !== "AbortError") toast("Could not start recording", errMsg(e), "error");
      else toast("Recording cancelled", "Screen sharing was not granted.", "info");
    }
  };
  const stopRec = () => { const mr = recorder.current; if (mr && mr.state !== "inactive") mr.stop(); };
  const finishRec = async () => {
    if (timer.current) clearInterval(timer.current);
    stream.current?.getTracks().forEach((t) => t.stop());
    setRecording(false);
    const blob = new Blob(chunks.current, { type: "video/webm" });
    chunks.current = [];
    if (cancelled.current || blob.size < 1000) return void toast("Nothing recorded", undefined, "info");
    setSaving(true);
    try {
      const path = await saveBlobToDir("~/Videos", blob, `Recording-${stamp()}.webm`);
      toast("Recording saved", `${basename(path)} · ${fmtBytes(blob.size)}`, "success");
      await notifyOpen("Screen recording saved", basename(path), "Capture", "media", path, "Open in Media");
      void load();
    } catch (e) { toast("Could not save recording", errMsg(e), "error"); } finally { setSaving(false); }
  };
  useEffect(() => () => { cancelled.current = true; if (timer.current) clearInterval(timer.current); const mr = recorder.current; if (mr && mr.state !== "inactive") { mr.onstop = null; mr.stop(); } stream.current?.getTracks().forEach((t) => t.stop()); }, []);

  const open = (app: string, path: string) => useWm.getState().open(app, { path });

  return (
    <div className="relative flex h-full flex-col text-[var(--oa-text-primary)]">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--oa-border)] p-2.5">
        <button type="button" className={btn.primary} disabled={busy || recording} onClick={() => void takeShot(0)}>{busy && !countdown ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5" />}Capture screen</button>
        {[3, 5, 10].map((n) => <button key={n} type="button" className={btn.base} disabled={busy || recording} onClick={() => void takeShot(n)} aria-label={`Capture in ${n} seconds`}><Timer className="h-3.5 w-3.5" />{n}s</button>)}
        <span className="mx-1 h-5 w-px bg-[var(--oa-border)]" />
        {!recording ? (
          <button type="button" className={btn.base} disabled={busy || saving} onClick={() => void startRec()}><Circle className="h-3.5 w-3.5 fill-[var(--oa-danger)] text-[var(--oa-danger)]" />Record screen</button>
        ) : (
          <button type="button" className={btn.danger} onClick={stopRec}><Square className="h-3.5 w-3.5 fill-current" />Stop · <span className="tabular-nums" aria-live="off">{fmtTime(elapsed)}</span></button>
        )}
        {saving && <span className={cx("flex items-center gap-1.5 text-xs", muted)}><Loader2 className="h-3.5 w-3.5 animate-spin" />Saving…</span>}
        {countdown > 0 && <span role="status" className="ml-1 rounded-full bg-[var(--oa-accent)] px-2.5 py-0.5 text-xs font-semibold text-[var(--oa-accent-text)]">Capturing in {countdown}…</span>}
        <div role="tablist" aria-label="View" className="ml-auto inline-flex rounded-lg border border-[var(--oa-border)] bg-[var(--oa-sunken)] p-0.5">
          {([["shots", `Screenshots (${shots.length})`], ["recs", `Recordings (${recs.length})`]] as const).map(([id, l]) => (
            <button key={id} role="tab" type="button" aria-selected={view === id} onClick={() => setView(id)} className={cx("rounded-md px-2.5 py-1 text-xs font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]", view === id ? "bg-[var(--oa-accent)] text-[var(--oa-accent-text)]" : muted)}>{l}</button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-2.5">
        {error && <ErrorBox error={error} onRetry={() => void load()} />}
        {loading && !error && <div className="flex h-full items-center justify-center gap-2 text-xs"><Spinner />Loading captures…</div>}
        {!loading && view === "shots" && !shots.length && !error && (
          <Empty icon={<ImageIcon className="h-9 w-9" />} title="No screenshots yet" hint="Capture the screen now or with a delay. Screenshots are saved in Pictures/Screenshots." action={<button type="button" className={btn.primary} onClick={() => void takeShot(0)}><Camera className="h-3.5 w-3.5" />Capture screen</button>} />
        )}
        {view === "shots" && shots.length > 0 && (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-2.5">
            {shots.map((s) => (
              <li key={s.path} className={cx(card, "group overflow-hidden")}>
                <button type="button" onClick={() => open("images", s.path)} className="block aspect-video w-full overflow-hidden bg-[var(--oa-sunken)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]" aria-label={`Open ${s.name} in Images`}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={rawUrl(s.path)} alt={s.name} loading="lazy" className="h-full w-full object-cover transition group-hover:scale-105" />
                </button>
                <div className="px-2 pb-1 pt-1.5">
                  <div className="truncate text-[11px] font-medium" title={s.name}>{s.name}</div>
                  <div className={cx("flex items-center justify-between text-[10px]", muted)}><span>{fmtDate(s.mtime)} · {fmtBytes(s.size)}</span></div>
                  <div className="mt-1 flex">
                    <IconBtn label="Open in Images" onClick={() => open("images", s.path)}><Maximize2 className="h-3.5 w-3.5" /></IconBtn>
                    <IconBtn label="Copy image" onClick={() => void copyShot(s)}><Copy className="h-3.5 w-3.5" /></IconBtn>
                    <IconBtn label="Annotate" onClick={() => setAnnotate(s.path)}><Pencil className="h-3.5 w-3.5" /></IconBtn>
                    <IconBtn label="Show in Files" onClick={() => useWm.getState().open("files", { path: s.path.slice(0, s.path.lastIndexOf("/")) })}><FolderOpen className="h-3.5 w-3.5" /></IconBtn>
                    <IconBtn label="Move to Trash" onClick={() => setDel({ path: s.path, name: s.name })} className="ml-auto"><Trash2 className="h-3.5 w-3.5" /></IconBtn>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {!loading && view === "recs" && (
          <div className="space-y-2">
            {recording && <div role="status" className="flex items-center gap-2 rounded-xl border border-[var(--oa-danger)]/40 bg-[var(--oa-danger)]/10 px-3 py-2 text-xs"><span className="h-2 w-2 animate-pulse rounded-full bg-[var(--oa-danger)]" />Recording screen… {fmtTime(elapsed)}</div>}
            {!recs.length && !recording && <Empty icon={<Video className="h-9 w-9" />} title="No recordings yet" hint="Record your screen (with system audio if you share it). Recordings are saved to Videos as .webm." action={<button type="button" className={btn.base} onClick={() => void startRec()}><Circle className="h-3.5 w-3.5 fill-[var(--oa-danger)] text-[var(--oa-danger)]" />Record screen</button>} />}
            {recs.map((r) => (
              <div key={r.path} className={cx(card, "flex items-center gap-3 px-3 py-2")}>
                <Video className="h-5 w-5 shrink-0 text-[var(--oa-accent)]" />
                <div className="min-w-0 flex-1"><div className="truncate text-xs font-medium">{r.name}</div><div className={cx("text-[10px]", muted)}>{fmtDate(r.mtime)} · {fmtBytes(r.size)}</div></div>
                <button type="button" className={btn.base} onClick={() => open("media", r.path)}>Open in Media</button>
                <IconBtn label="Move to Trash" onClick={() => setDel({ path: r.path, name: r.name })}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
              </div>
            ))}
          </div>
        )}
      </div>
      {annotate && <Annotator path={annotate} onClose={() => setAnnotate(null)} onSaved={() => void load()} />}
      <Confirm open={!!del} title="Move to Trash?" body={del ? `${del.name} will be moved to the Trash.` : ""} ok="Move to Trash" onOk={() => void trash()} onCancel={() => setDel(null)} />
    </div>
  );
}

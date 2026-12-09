"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, FileText, Loader2, Mic, MicOff, Pause, Pencil, Play, Square, StickyNote, Trash2, Wand2, X } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { useOsEvents } from "@/os/events";
import { useWm } from "@/os/wm";
import { toast } from "@/os/toast";
import { Empty, ErrorBox, Spinner } from "../_ui";
import { basename, errMsg, fmtBytes, fmtDate, fmtTime } from "../_shared/util";
import { Confirm, IconBtn, btn, card, cx, input, muted, saveBlobToDir, stamp } from "../_ax/kit";

const DIR = "~/Music/Recordings";
interface Rec { name: string; path: string; size: number; mtime: number }
const AUDIO = /\.(webm|ogg|wav|mp3|m4a|opus|flac)$/i;
const rawUrl = (p: string) => api.url(`/api/os/fs/raw?path=${encodeURIComponent(p)}`);

export default function RecorderApp(_: AppProps) {
  const [recs, setRecs] = useState<Rec[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [state, setState] = useState<"idle" | "recording" | "paused" | "saving">("idle");
  const [elapsed, setElapsed] = useState(0);
  const [micErr, setMicErr] = useState("");
  const [playing, setPlaying] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ path: string; name: string } | null>(null);
  const [del, setDel] = useState<Rec | null>(null);
  const [tr, setTr] = useState<Record<string, { busy?: boolean; text?: string; err?: string }>>({});
  const canvas = useRef<HTMLCanvasElement>(null);
  const mr = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const stream = useRef<MediaStream | null>(null);
  const ctx = useRef<AudioContext | null>(null);
  const raf = useRef(0);
  const t0 = useRef(0);
  const acc = useRef(0);
  const tick = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioEl = useRef<HTMLAudioElement | null>(null);
  const discard = useRef(false);

  const load = useCallback(async () => {
    try {
      const l = await api.get<{ entries: (Rec & { type: string })[] }>(`/api/os/fs/list?path=${encodeURIComponent(DIR)}`);
      setRecs(l.entries.filter((e) => e.type === "file" && AUDIO.test(e.name)).sort((a, b) => b.mtime - a.mtime));
      setError("");
    } catch (e) {
      const m = errMsg(e);
      if (/404|not exist|Not found/i.test(m)) setRecs([]); else setError(m);
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useOsEvents(useCallback((ev) => { if (ev.kind === "fs_change" && String(ev.path).includes("/Music/Recordings")) void load(); }, [load]));

  const draw = useCallback((an: AnalyserNode) => {
    const c = canvas.current; if (!c) return;
    const g = c.getContext("2d")!;
    const data = new Uint8Array(an.fftSize);
    const loop = () => {
      raf.current = requestAnimationFrame(loop);
      const dpr = window.devicePixelRatio || 1;
      const w = c.clientWidth * dpr, h = c.clientHeight * dpr;
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      an.getByteTimeDomainData(data);
      g.clearRect(0, 0, w, h);
      const cs = getComputedStyle(c);
      g.strokeStyle = cs.getPropertyValue("--oa-accent").trim() || "#6366f1";
      g.lineWidth = 2 * dpr; g.lineCap = "round"; g.beginPath();
      const step = Math.max(1, Math.floor(data.length / (w / (3 * dpr))));
      for (let i = 0, x = 0; i < data.length; i += step, x += 3 * dpr) {
        const v = (data[i] - 128) / 128; const amp = Math.abs(v) * h * 0.9 + dpr;
        g.moveTo(x, h / 2 - amp / 2); g.lineTo(x, h / 2 + amp / 2);
      }
      g.stroke();
    };
    loop();
  }, []);

  const cleanup = () => {
    cancelAnimationFrame(raf.current);
    if (tick.current) clearInterval(tick.current);
    stream.current?.getTracks().forEach((t) => t.stop());
    void ctx.current?.close().catch(() => undefined);
    ctx.current = null; stream.current = null;
    const c = canvas.current; c?.getContext("2d")?.clearRect(0, 0, c.width, c.height);
  };
  useEffect(() => () => { discard.current = true; if (mr.current && mr.current.state !== "inactive") { mr.current.onstop = null; mr.current.stop(); } cleanup(); }, []);

  const start = async () => {
    setMicErr("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") return setMicErr("Audio recording is not supported in this browser.");
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      stream.current = s;
      const ac = new AudioContext(); ctx.current = ac;
      const an = ac.createAnalyser(); an.fftSize = 1024; ac.createMediaStreamSource(s).connect(an);
      const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find((m) => MediaRecorder.isTypeSupported(m));
      const r = new MediaRecorder(s, mime ? { mimeType: mime } : undefined);
      chunks.current = []; discard.current = false;
      r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      r.onstop = () => void finish(r.mimeType);
      r.start(500); mr.current = r;
      acc.current = 0; t0.current = Date.now(); setElapsed(0); setState("recording");
      tick.current = setInterval(() => setElapsed(acc.current + (Date.now() - t0.current) / 1000), 200);
      draw(an);
    } catch (e) {
      const n = (e as Error).name;
      setMicErr(n === "NotAllowedError" ? "Microphone access was blocked. Allow it in your browser's site settings, then try again." : n === "NotFoundError" ? "No microphone was found." : errMsg(e));
      cleanup();
    }
  };
  const pause = () => { const r = mr.current; if (!r) return; if (r.state === "recording") { r.pause(); acc.current += (Date.now() - t0.current) / 1000; if (tick.current) clearInterval(tick.current); setState("paused"); } else if (r.state === "paused") { r.resume(); t0.current = Date.now(); tick.current = setInterval(() => setElapsed(acc.current + (Date.now() - t0.current) / 1000), 200); setState("recording"); } };
  const stop = () => { const r = mr.current; if (r && r.state !== "inactive") r.stop(); };
  const cancelRec = () => { discard.current = true; stop(); };
  const finish = async (mime: string) => {
    cleanup();
    const blob = new Blob(chunks.current, { type: mime || "audio/webm" });
    chunks.current = [];
    if (discard.current || blob.size < 200) { setState("idle"); return; }
    setState("saving");
    try {
      const ext = /ogg/.test(mime) ? "ogg" : "webm";
      const path = await saveBlobToDir(DIR, blob, `Recording-${stamp()}.${ext}`);
      toast("Recording saved", `${basename(path)} · ${fmtBytes(blob.size)}`, "success");
      await load();
    } catch (e) { toast("Could not save recording", errMsg(e), "error"); } finally { setState("idle"); }
  };

  const play = (r: Rec) => {
    if (playing === r.path) { audioEl.current?.pause(); setPlaying(null); return; }
    audioEl.current?.pause();
    const a = new Audio(rawUrl(r.path));
    a.onended = () => setPlaying((p) => (p === r.path ? null : p));
    a.onerror = () => { setPlaying(null); toast("Cannot play this file", r.name, "error"); };
    audioEl.current = a; setPlaying(r.path);
    a.play().catch(() => setPlaying(null));
  };
  useEffect(() => () => audioEl.current?.pause(), []);

  const rename = async () => {
    if (!renaming) return;
    const { path, name } = renaming; setRenaming(null);
    const n = name.trim();
    if (!n || n === basename(path)) return;
    try { await api.post("/api/os/fs/rename", { path, new_name: n }); await load(); } catch (e) { toast("Rename failed", errMsg(e), "error"); }
  };
  const remove = async () => {
    if (!del) return; const d = del; setDel(null);
    if (playing === d.path) { audioEl.current?.pause(); setPlaying(null); }
    try { await api.post("/api/os/fs/delete", { paths: [d.path] }); toast("Moved to Trash", d.name, "success"); await load(); } catch (e) { toast("Delete failed", errMsg(e), "error"); }
  };
  const transcribe = async (r: Rec) => {
    setTr((t) => ({ ...t, [r.path]: { busy: true } }));
    try {
      const res = await api.post<{ text: string; duration: number }>("/api/os/transcribe", { path: r.path });
      setTr((t) => ({ ...t, [r.path]: { text: res.text || "", err: res.text ? undefined : "No speech was detected in this recording." } }));
    } catch (e) { setTr((t) => ({ ...t, [r.path]: { err: errMsg(e) } })); }
  };
  const saveNote = async (r: Rec, text: string) => {
    try { await api.post("/api/os/notes", { title: `Transcript: ${r.name.replace(/\.[^.]+$/, "")}`, body: text, tags: ["transcript"] }); toast("Saved as a note", undefined, "success"); } catch (e) { toast("Could not save note", errMsg(e), "error"); }
  };

  const rec = state === "recording" || state === "paused";
  return (
    <div className="relative flex h-full min-h-0 flex-col text-[var(--oa-text-primary)]">
      <div className="shrink-0 border-b border-[var(--oa-border)] p-3">
        <div className={cx(card, "relative h-20 overflow-hidden")}>
          <canvas ref={canvas} className="h-full w-full" aria-label="Live audio waveform" role="img" />
          {!rec && state !== "saving" && <div className={cx("absolute inset-0 flex items-center justify-center text-xs", muted)}>Press record to start. The waveform appears here.</div>}
          {state === "saving" && <div className="absolute inset-0 flex items-center justify-center gap-2 text-xs"><Loader2 className="h-4 w-4 animate-spin" />Saving…</div>}
        </div>
        <div className="mt-3 flex items-center justify-center gap-3">
          <span className={cx("w-16 text-right font-mono text-lg tabular-nums", rec ? "" : muted)} aria-live="off">{fmtTime(elapsed)}</span>
          {!rec ? (
            <button type="button" onClick={() => void start()} disabled={state === "saving"} className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--oa-danger)] text-white shadow-lg transition hover:brightness-110 active:scale-95 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--oa-accent)]" aria-label="Start recording"><Mic className="h-5 w-5" /></button>
          ) : (
            <>
              <IconBtn label={state === "paused" ? "Resume" : "Pause"} onClick={pause} className="h-10 w-10 border border-[var(--oa-border)]">{state === "paused" ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}</IconBtn>
              <button type="button" onClick={stop} className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--oa-accent)] text-[var(--oa-accent-text)] shadow-lg transition hover:brightness-110 active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--oa-accent)]" aria-label="Stop and save"><Square className="h-5 w-5 fill-current" /></button>
              <IconBtn label="Discard recording" onClick={cancelRec} className="h-10 w-10 border border-[var(--oa-border)]"><X className="h-4 w-4" /></IconBtn>
            </>
          )}
          <span className="w-16 text-xs">{state === "recording" && <span className="inline-flex items-center gap-1 text-[var(--oa-danger)]"><span className="h-2 w-2 animate-pulse rounded-full bg-[var(--oa-danger)]" />REC</span>}{state === "paused" && <span className={muted}>Paused</span>}</span>
        </div>
        {micErr && <div role="alert" className="mt-3 flex items-start gap-2 rounded-lg border border-[var(--oa-danger)]/40 bg-[var(--oa-danger)]/10 px-3 py-2 text-xs text-[var(--oa-danger)]"><MicOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />{micErr}</div>}
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-3">
        <div className={cx("mb-1.5 text-[11px] font-semibold uppercase tracking-wide", muted)}>Recordings · Music/Recordings</div>
        {error && <ErrorBox error={error} onRetry={() => void load()} />}
        {loading && <div className="flex justify-center p-6"><Spinner /></div>}
        {!loading && !error && !recs.length && <Empty icon={<Mic className="h-9 w-9" />} title="No recordings yet" hint="Your voice memos are saved here. You can play, rename, delete and transcribe them." />}
        <ul className="space-y-2">
          {recs.map((r) => {
            const t = tr[r.path];
            return (
              <li key={r.path} className={cx(card, "p-2.5")}>
                <div className="flex items-center gap-2.5">
                  <IconBtn label={playing === r.path ? "Pause playback" : `Play ${r.name}`} onClick={() => play(r)} className="h-9 w-9 shrink-0 rounded-full bg-[var(--oa-accent)] text-[var(--oa-accent-text)] hover:bg-[var(--oa-accent)] hover:brightness-110 hover:text-[var(--oa-accent-text)]">{playing === r.path ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}</IconBtn>
                  <div className="min-w-0 flex-1">
                    {renaming?.path === r.path ? (
                      <form onSubmit={(e) => { e.preventDefault(); void rename(); }} className="flex gap-1">
                        <input autoFocus value={renaming.name} onChange={(e) => setRenaming({ path: r.path, name: e.target.value })} onKeyDown={(e) => e.key === "Escape" && setRenaming(null)} aria-label="New file name" className={cx(input, "py-0.5 text-xs")} />
                        <IconBtn label="Confirm rename" onClick={() => void rename()}><Check className="h-3.5 w-3.5" /></IconBtn>
                      </form>
                    ) : <div className="truncate text-xs font-medium" title={r.name}>{r.name}</div>}
                    <div className={cx("text-[10px]", muted)}>{fmtDate(r.mtime)} · {fmtBytes(r.size)}</div>
                  </div>
                  <button type="button" className={btn.base} disabled={t?.busy} onClick={() => void transcribe(r)}>{t?.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}Transcribe</button>
                  <IconBtn label="Rename" onClick={() => setRenaming({ path: r.path, name: r.name })}><Pencil className="h-3.5 w-3.5" /></IconBtn>
                  <IconBtn label="Move to Trash" onClick={() => setDel(r)}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
                </div>
                {t?.busy && <div className={cx("mt-2 text-[11px]", muted)}>Transcribing locally… the first run loads the speech model and can take a while.</div>}
                {t?.err && <div role="alert" className="mt-2 text-[11px] text-[var(--oa-danger)]">{t.err}</div>}
                {t?.text && (
                  <div className="mt-2 rounded-lg bg-[var(--oa-sunken)] p-2.5">
                    <p className="whitespace-pre-wrap text-xs leading-relaxed">{t.text}</p>
                    <div className="mt-2 flex gap-1.5">
                      <button type="button" className={btn.base} onClick={() => void saveNote(r, t.text!)}><StickyNote className="h-3.5 w-3.5" />Save as note</button>
                      <button type="button" className={btn.base} onClick={() => { void navigator.clipboard.writeText(t.text!).then(() => toast("Copied", undefined, "success")); }}><FileText className="h-3.5 w-3.5" />Copy</button>
                      <button type="button" className={btn.base} onClick={() => useWm.getState().open("notes")}>Open Notes</button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <p className={cx("mt-3 text-[10px]", muted)}>Transcription runs on this machine (faster-whisper) and is limited to recordings of 10 minutes.</p>
      </div>
      <Confirm open={!!del} title="Move to Trash?" body={del ? `${del.name} will be moved to the Trash.` : ""} ok="Move to Trash" onOk={() => void remove()} onCancel={() => setDel(null)} />
    </div>
  );
}

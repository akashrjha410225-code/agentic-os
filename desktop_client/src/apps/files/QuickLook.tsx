"use client";

import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { File as FileIcn, Folder, Loader2, X } from "lucide-react";
import { api } from "@/os/api";
import { basename, extOf, fmtBytes, fmtDate, rawUrl } from "../_shared/util";
import { PdfFirstPage } from "../docs/PdfView";
import { kindOf, type Entry } from "./icons";

interface Listing { entries: Entry[] }

/** Space-bar preview overlay: image, text, pdf (first page), audio/video, folder summary. */
export function QuickLook({ entry, onClose, onOpen }: { entry: Entry; onClose: () => void; onOpen: () => void }) {
  const kind = kindOf(entry);
  const ext = extOf(entry.name);
  const isPdf = ext === "pdf";
  const [text, setText] = useState<{ body: string; truncated: boolean } | null>(null);
  const [dir, setDir] = useState<{ files: number; dirs: number; size: number; names: string[]; more: number } | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    let dead = false;
    setText(null); setDir(null); setErr("");
    if (kind === "dir") {
      api.get<Listing>(`/api/os/fs/list?path=${encodeURIComponent(entry.path)}&hidden=0`).then((r) => {
        if (dead) return;
        const es = r.entries ?? [];
        setDir({ files: es.filter((e) => e.type !== "dir").length, dirs: es.filter((e) => e.type === "dir").length, size: es.reduce((a, e) => a + (e.type === "file" ? e.size ?? 0 : 0), 0), names: es.slice(0, 12).map((e) => (e.type === "dir" ? `${e.name}/` : e.name)), more: Math.max(0, es.length - 12) });
      }).catch((e) => !dead && setErr(String(e?.message ?? e)));
    } else if ((kind === "text" || kind === "code" || entry.is_text) && !isPdf) {
      api.get<{ content: string; truncated: boolean }>(`/api/os/fs/read?path=${encodeURIComponent(entry.path)}&max=24000`).then((r) => !dead && setText({ body: r.content, truncated: r.truncated })).catch((e) => !dead && setErr(String(e?.message ?? e)));
    }
    return () => { dead = true; };
  }, [entry.path, kind, isPdf, entry.is_text]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === " ") { e.preventDefault(); e.stopPropagation(); onClose(); }
      else if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); onClose(); onOpen(); }
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onClose, onOpen]);

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }} className="absolute inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]" onMouseDown={onClose} role="dialog" aria-label={`Quick Look: ${entry.name}`}>
      <motion.div initial={{ scale: 0.96, y: 6 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96 }} onMouseDown={(e) => e.stopPropagation()} className="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-2xl border shadow-2xl" style={{ background: "var(--oa-bg-elevated)", borderColor: "var(--oa-border)", color: "var(--oa-text-primary)" }}>
        <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2" style={{ borderColor: "var(--oa-border)" }}>
          <div className="min-w-0 flex-1"><div className="truncate text-sm font-medium">{entry.name}</div><div className="text-[11px] opacity-60">{kind === "dir" ? "Folder" : `${entry.mime || ext.toUpperCase() || "File"} · ${fmtBytes(entry.size)}`}{entry.mtime ? ` · ${fmtDate(entry.mtime)}` : ""}</div></div>
          <button onClick={() => { onClose(); onOpen(); }} className="rounded-lg px-2.5 py-1 text-xs font-medium" style={{ background: "var(--oa-accent)", color: "var(--oa-accent-text)" }}>Open</button>
          <button onClick={onClose} aria-label="Close preview" className="grid h-7 w-7 place-items-center rounded-lg hover:bg-[var(--oa-hover)]"><X size={15} /></button>
        </div>
        <div className="flex min-h-[200px] flex-1 items-center justify-center overflow-auto p-3" style={{ background: "var(--oa-sunken)" }}>
          {err && <div className="text-xs opacity-70" role="alert">Preview unavailable: {err}</div>}
          {!err && kind === "image" && /* eslint-disable-next-line @next/next/no-img-element */ <img src={rawUrl(api, entry.path)} alt={entry.name} className="max-h-[60vh] max-w-full rounded object-contain" />}
          {!err && isPdf && <PdfFirstPage url={`${rawUrl(api, entry.path).replace(/[?&]token=[^&]*/, "")}`} />}
          {!err && kind === "video" && <video src={rawUrl(api, entry.path)} controls autoPlay={false} className="max-h-[60vh] max-w-full rounded" />}
          {!err && kind === "audio" && <audio src={rawUrl(api, entry.path)} controls className="w-full" />}
          {!err && !isPdf && (kind === "text" || kind === "code" || entry.is_text) && (text ? <pre className="max-h-[60vh] w-full overflow-auto whitespace-pre-wrap break-words rounded-lg p-3 text-xs leading-relaxed" style={{ fontFamily: "var(--oa-font-mono)", background: "var(--oa-hover)" }}>{text.body}{text.truncated ? "\n\n… (preview truncated)" : ""}</pre> : <Loader2 className="animate-spin" size={18} />)}
          {!err && kind === "dir" && (dir ? (
            <div className="w-full text-xs"><div className="mb-2 flex items-center gap-2 text-sm"><Folder size={18} className="text-amber-500" />{dir.dirs} folders, {dir.files} files · {fmtBytes(dir.size)}</div>
              {dir.names.length ? <ul className="space-y-0.5 opacity-80">{dir.names.map((n) => <li key={n} className="truncate">{n}</li>)}{dir.more > 0 && <li className="opacity-60">… and {dir.more} more</li>}</ul> : <div className="opacity-60">Empty folder</div>}</div>
          ) : <Loader2 className="animate-spin" size={18} />)}
          {!err && !isPdf && !["image", "video", "audio", "dir", "text", "code"].includes(kind) && !entry.is_text && <div className="flex flex-col items-center gap-2 opacity-70"><FileIcn size={42} /><span className="text-xs">{basename(entry.name)}: no preview for this file type</span></div>}
        </div>
        <div className="shrink-0 border-t px-3 py-1 text-[10px] opacity-60" style={{ borderColor: "var(--oa-border)" }}>Space or Esc to close · Enter to open</div>
      </motion.div>
    </motion.div>
  );
}

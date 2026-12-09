"use client";

import { useCallback, useEffect, useState } from "react";
import { FileText, FolderOpen, Loader2 } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api, getConn } from "@/os/api";
import { useWm } from "@/os/wm";
import { Empty, ErrorBox } from "../_ui";
import { basename, errMsg, extOf, fmtBytes } from "../_shared/util";
import { btn, cx, input, muted } from "../_ax/kit";
import { PdfView } from "./PdfView";
import { CsvView, HtmlView, MarkdownView } from "./Preview";

type Kind = "pdf" | "md" | "html" | "csv" | "tsv" | "text";
const KIND: Record<string, Kind> = { pdf: "pdf", md: "md", markdown: "md", html: "html", htm: "html", csv: "csv", tsv: "tsv", txt: "text", log: "text", json: "text", xml: "text" };
const MAX_TEXT = 10 * 1024 * 1024;

export default function DocsApp({ win, args }: AppProps) {
  const [path, setPath] = useState<string>(typeof args?.path === "string" ? (args.path as string) : "");
  const [input_, setInput] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [mode, setMode] = useState<"preview" | "source">("preview");
  const [drag, setDrag] = useState(false);
  const kind: Kind | null = path ? KIND[extOf(path)] ?? "text" : null;

  useEffect(() => { if (typeof args?.path === "string" && args.path !== path) setPath(args.path as string); }, [args?.path]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (path) useWm.getState().setTitle(win.id, `${basename(path)} — Documents`); }, [path, win.id]);

  const loadText = useCallback(async () => {
    if (!path || kind === "pdf") return;
    setLoading(true); setErr(""); setText(null);
    try {
      const st = await api.get<{ size: number }>(`/api/os/fs/stat?path=${encodeURIComponent(path)}`);
      if (st.size > MAX_TEXT) throw new Error(`File is too large to preview (${fmtBytes(st.size)}; limit ${fmtBytes(MAX_TEXT)})`);
      const { brainUrl, token } = getConn();
      const res = await fetch(`${brainUrl}/api/os/fs/raw?path=${encodeURIComponent(path)}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(`Could not read the file (${res.status})`);
      setText(await res.text());
    } catch (e) { setErr(errMsg(e)); } finally { setLoading(false); }
  }, [path, kind]);
  useEffect(() => { void loadText(); }, [loadText]);

  const openPath = (p: string) => { setPath(p.trim()); setMode("preview"); };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setDrag(false);
    try { const raw = e.dataTransfer.getData("application/x-oa-paths"); const l = raw ? (JSON.parse(raw) as string[]) : []; if (l[0]) openPath(l[0]); } catch { /* ignore */ }
  };

  return (
    <div className={cx("relative flex h-full min-h-0 flex-col text-[var(--oa-text-primary)]", drag && "outline outline-2 -outline-offset-2 outline-[var(--oa-accent)]")}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("application/x-oa-paths")) { e.preventDefault(); setDrag(true); } }} onDragLeave={() => setDrag(false)} onDrop={onDrop}>
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--oa-border)] px-2.5 py-1.5">
        <FileText className="h-4 w-4 shrink-0 text-[var(--oa-accent)]" />
        <form className="flex min-w-0 flex-1 items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (input_.trim()) openPath(input_); }}>
          <input value={input_} onChange={(e) => setInput(e.target.value)} placeholder={path || "Open a file: path to .pdf, .md, .csv, .html …"} aria-label="File path" className={cx(input, "py-1 text-xs")} />
          <button type="submit" className={btn.base} disabled={!input_.trim()}>Open</button>
        </form>
        {path && (kind === "md" || kind === "html") && (
          <div role="tablist" aria-label="View" className="inline-flex rounded-lg border border-[var(--oa-border)] bg-[var(--oa-sunken)] p-0.5">
            {(["preview", "source"] as const).map((m) => <button key={m} role="tab" type="button" aria-selected={mode === m} onClick={() => setMode(m)} className={cx("rounded-md px-2 py-0.5 text-xs font-medium capitalize", mode === m ? "bg-[var(--oa-accent)] text-[var(--oa-accent-text)]" : muted)}>{m}</button>)}
          </div>
        )}
        {path && <button type="button" className={btn.base} onClick={() => useWm.getState().open("files", { path: path.slice(0, path.lastIndexOf("/")) })} aria-label="Show in Files"><FolderOpen className="h-3.5 w-3.5" /></button>}
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {!path && <Empty icon={<FileText className="h-9 w-9" />} title="Open a document" hint="Type a path above, press Open in Files on a PDF, Markdown, HTML or CSV file, or drag a file here from the Files app." />}
        {path && kind === "pdf" && <PdfView url={api.url(`/api/os/fs/raw?path=${encodeURIComponent(path)}`).replace(/[?&]token=[^&]*/, "")} name={basename(path)} />}
        {path && kind !== "pdf" && loading && <div className="flex h-full items-center justify-center gap-2 text-xs"><Loader2 className="h-4 w-4 animate-spin" />Loading…</div>}
        {path && kind !== "pdf" && err && <ErrorBox error={err} onRetry={() => void loadText()} />}
        {path && kind !== "pdf" && text !== null && !err && (
          <div className="h-full overflow-auto">
            {kind === "md" && mode === "preview" && <MarkdownView text={text} />}
            {kind === "html" && mode === "preview" && <HtmlView html={text} title={basename(path)} />}
            {(kind === "csv" || kind === "tsv") && <CsvView text={text} delim={kind === "tsv" ? "\t" : ","} />}
            {(kind === "text" || ((kind === "md" || kind === "html") && mode === "source")) && <pre className="whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed" style={{ fontFamily: "var(--oa-font-mono)" }}>{text}</pre>}
          </div>
        )}
      </div>
    </div>
  );
}

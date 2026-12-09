"use client";

import React, { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Search } from "lucide-react";
import { cx, input, muted } from "../_ax/kit";

/* ---------- Markdown (safe: never renders raw HTML; theme-aware) ---------- */
function inline(text: string, key: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(__[^_]+__)|(\*[^*\n]+\*)|(~~[^~]+~~)|(!?\[[^\]]*\]\([^)\s]+\))/g;
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0], k = `${key}-${i++}`;
    if (t.startsWith("`")) out.push(<code key={k} className="rounded bg-[var(--oa-sunken)] px-1 py-0.5 font-mono text-[0.88em]">{t.slice(1, -1)}</code>);
    else if (t.startsWith("**") || t.startsWith("__")) out.push(<strong key={k}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith("~~")) out.push(<del key={k}>{t.slice(2, -2)}</del>);
    else if (t.startsWith("*")) out.push(<em key={k}>{t.slice(1, -1)}</em>);
    else {
      const mm = /(!?)\[([^\]]*)\]\(([^)\s]+)\)/.exec(t)!;
      const safe = /^(https?:\/\/|mailto:|#)/i.test(mm[3]);
      if (mm[1]) out.push(<span key={k} className={muted}>[image: {mm[2] || mm[3]}]</span>);
      else if (safe) out.push(<a key={k} href={mm[3]} target="_blank" rel="noreferrer noopener" className="text-[var(--oa-accent)] underline underline-offset-2">{mm[2] || mm[3]}</a>);
      else out.push(mm[2]);
    }
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function MarkdownView({ text }: { text: string }) {
  const blocks = useMemo(() => {
    const out: React.ReactNode[] = [];
    const lines = text.replace(/\r/g, "").split("\n");
    let i = 0, k = 0;
    while (i < lines.length) {
      const ln = lines[i];
      if (/^```/.test(ln)) {
        const buf: string[] = []; i++;
        while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
        i++;
        out.push(<pre key={k++} className="my-3 overflow-auto rounded-lg border border-[var(--oa-border)] bg-[var(--oa-sunken)] p-3 font-mono text-xs leading-relaxed">{buf.join("\n")}</pre>);
      } else if (/^#{1,6}\s/.test(ln)) {
        const lv = ln.match(/^#+/)![0].length;
        const cls = ["text-2xl font-bold mt-6 mb-3 pb-1 border-b border-[var(--oa-border)]", "text-xl font-bold mt-5 mb-2 pb-1 border-b border-[var(--oa-border)]", "text-lg font-semibold mt-4 mb-2", "text-base font-semibold mt-3 mb-1", "text-sm font-semibold mt-3 mb-1", "text-xs font-semibold mt-3 mb-1"][lv - 1];
        out.push(React.createElement(`h${lv}`, { key: k++, className: cls }, inline(ln.replace(/^#+\s+/, ""), `h${k}`))); i++;
      } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(ln)) { out.push(<hr key={k++} className="my-4 border-[var(--oa-border)]" />); i++; }
      else if (/^>\s?/.test(ln)) {
        const buf: string[] = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ""));
        out.push(<blockquote key={k++} className="my-3 border-l-4 border-[var(--oa-accent)] pl-3 opacity-90">{inline(buf.join(" "), `q${k}`)}</blockquote>);
      } else if (/^\s*([-*+]|\d+\.)\s/.test(ln)) {
        const ordered = /^\s*\d+\./.test(ln); const items: React.ReactNode[] = [];
        while (i < lines.length && /^\s*([-*+]|\d+\.)\s/.test(lines[i])) {
          const t = lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, "");
          const task = /^\[( |x|X)\]\s/.exec(t);
          items.push(<li key={items.length} className={task ? "list-none -ml-5" : ""}>{task && <input type="checkbox" readOnly checked={task[1] !== " "} className="mr-1.5 align-middle accent-[var(--oa-accent)]" />}{inline(task ? t.slice(4) : t, `li${k}-${items.length}`)}</li>);
          i++;
        }
        out.push(React.createElement(ordered ? "ol" : "ul", { key: k++, className: cx("my-2 space-y-1 pl-6", ordered ? "list-decimal" : "list-disc") }, items));
      } else if (/^\|.*\|\s*$/.test(ln) && /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] ?? "")) {
        const row = (s: string) => s.replace(/^\||\|\s*$/g, "").split("|").map((c) => c.trim());
        const head = row(ln); i += 2; const body: string[][] = [];
        while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) body.push(row(lines[i++]));
        out.push(<div key={k++} className="my-3 overflow-auto"><table className="w-full border-collapse text-sm"><thead><tr>{head.map((h, j) => <th key={j} className="border border-[var(--oa-border)] bg-[var(--oa-hover)] px-2 py-1 text-left font-semibold">{inline(h, `th${j}`)}</th>)}</tr></thead><tbody>{body.map((r, a) => <tr key={a}>{r.map((c, b) => <td key={b} className="border border-[var(--oa-border)] px-2 py-1">{inline(c, `td${a}${b}`)}</td>)}</tr>)}</tbody></table></div>);
      } else if (!ln.trim()) i++;
      else {
        const buf: string[] = [];
        while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|>\s?|\s*([-*+]|\d+\.)\s)/.test(lines[i])) buf.push(lines[i++]);
        out.push(<p key={k++} className="my-2 leading-relaxed">{inline(buf.join(" "), `p${k}`)}</p>);
      }
    }
    return out;
  }, [text]);
  return <article className="mx-auto max-w-3xl px-6 py-5 text-sm">{blocks}</article>;
}

/* ---------- HTML: sandboxed iframe, scripts disabled, no network assets ---------- */
export function HtmlView({ html, title }: { html: string; title: string }) {
  const doc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:"><base target="_blank"><style>body{font-family:system-ui,sans-serif;line-height:1.5;margin:16px;color:#111;background:#fff}</style>${html}`;
  return <iframe title={title} sandbox="" srcDoc={doc} className="h-full w-full border-0 bg-white" />;
}

/* ---------- CSV ---------- */
export function parseCsv(text: string, delim: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ""; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); cell = ""; if (row.length > 1 || row[0] !== "") rows.push(row); row = []; }
    else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const MAX_ROWS = 5000;

export function CsvView({ text, delim }: { text: string; delim: string }) {
  const rows = useMemo(() => parseCsv(text, delim), [text, delim]);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ c: number; dir: 1 | -1 } | null>(null);
  const head = rows[0] ?? [];
  const body = useMemo(() => {
    let b = rows.slice(1);
    const ql = q.trim().toLowerCase();
    if (ql) b = b.filter((r) => r.some((c) => c.toLowerCase().includes(ql)));
    if (sort) b = [...b].sort((x, y) => { const a = x[sort.c] ?? "", c = y[sort.c] ?? ""; const na = parseFloat(a), nc = parseFloat(c); return (isNaN(na) || isNaN(nc) ? a.localeCompare(c, undefined, { numeric: true }) : na - nc) * sort.dir; });
    return b;
  }, [rows, q, sort]);
  if (!rows.length) return <div className={cx("p-6 text-center text-sm", muted)}>This file is empty.</div>;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--oa-border)] px-3 py-1.5">
        <div className="relative"><Search className={cx("pointer-events-none absolute left-2 top-2 h-3.5 w-3.5", muted)} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter rows" aria-label="Filter rows" className={cx(input, "!w-52 py-1 pl-7 text-xs")} /></div>
        <span className={cx("text-xs tabular-nums", muted)}>{body.length.toLocaleString()} of {(rows.length - 1).toLocaleString()} rows · {head.length} columns{body.length > MAX_ROWS ? ` · showing first ${MAX_ROWS}` : ""}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="min-w-full border-collapse text-xs">
          <thead className="sticky top-0 z-10" style={{ background: "var(--oa-bg-elevated)" }}>
            <tr><th className={cx("w-10 border-b border-[var(--oa-border)] px-2 py-1 text-right font-normal", muted)}>#</th>
              {head.map((h, c) => (
                <th key={c} className="border-b border-l border-[var(--oa-border)] p-0 text-left font-semibold">
                  <button type="button" onClick={() => setSort((s) => (s?.c === c ? (s.dir === 1 ? { c, dir: -1 } : null) : { c, dir: 1 }))} className="flex w-full items-center gap-1 px-2 py-1 text-left hover:bg-[var(--oa-hover)]" aria-label={`Sort by ${h || `column ${c + 1}`}`}>
                    <span className="truncate">{h || `Column ${c + 1}`}</span>{sort?.c === c && (sort.dir === 1 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                  </button>
                </th>))}
            </tr>
          </thead>
          <tbody>
            {body.slice(0, MAX_ROWS).map((r, i) => (
              <tr key={i} className="odd:bg-[var(--oa-hover)]/40 hover:bg-[var(--oa-hover)]"><td className={cx("border-b border-[var(--oa-border)] px-2 py-0.5 text-right tabular-nums", muted)}>{i + 1}</td>
                {head.map((_, c) => <td key={c} className="max-w-[320px] truncate border-b border-l border-[var(--oa-border)] px-2 py-0.5" title={r[c]}>{r[c]}</td>)}</tr>))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

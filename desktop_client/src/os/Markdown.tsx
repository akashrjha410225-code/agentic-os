"use client";

import React from "react";

/** Minimal, safe markdown -> React (no raw HTML ever rendered). */
function inline(text: string, key: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\n]+\*)|(\[[^\]]+\]\((?:https?:\/\/|\/)[^)\s]+\))/g;
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith("`")) out.push(<code key={`${key}${i}`} className="rounded bg-black/40 px-1 py-0.5 font-mono text-[0.85em] text-amber-200">{t.slice(1, -1)}</code>);
    else if (t.startsWith("**")) out.push(<strong key={`${key}${i}`}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith("*")) out.push(<em key={`${key}${i}`}>{t.slice(1, -1)}</em>);
    else {
      const mm = /\[([^\]]+)\]\(([^)]+)\)/.exec(t)!;
      out.push(<a key={`${key}${i}`} href={mm[2]} target="_blank" rel="noreferrer noopener" className="text-[var(--oa-accent)] underline underline-offset-2 hover:opacity-80">{mm[1]}</a>);
    }
    last = m.index + t.length;
    i++;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text }: { text: string }) {
  const blocks: React.ReactNode[] = [];
  const lines = text.replace(/\r/g, "").split("\n");
  let i = 0, k = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith("```")) {
      const lang = line.slice(3).trim();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) buf.push(lines[i++]);
      i++;
      blocks.push(
        <div key={k++} className="my-2 overflow-hidden rounded-xl border border-white/10 bg-black/40">
          {lang && <div className="border-b border-white/10 px-3 py-1 text-[10px] uppercase tracking-wider text-slate-500">{lang}</div>}
          <pre className="oa-selectable overflow-x-auto p-3 font-mono text-xs leading-relaxed text-slate-200">{buf.join("\n")}</pre>
        </div>
      );
      continue;
    }
    const h = /^(#{1,4})\s+(.*)/.exec(line);
    if (h) { blocks.push(<div key={k++} className={`mt-2 font-semibold ${h[1].length === 1 ? "text-base" : "text-sm"}`}>{inline(h[2], `h${k}`)}</div>); i++; continue; }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*]\s+/, ""));
      blocks.push(<ul key={k++} className="my-1 list-disc space-y-0.5 pl-5">{items.map((t, j) => <li key={j}>{inline(t, `l${k}${j}`)}</li>)}</ul>);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+\.\s+/, ""));
      blocks.push(<ol key={k++} className="my-1 list-decimal space-y-0.5 pl-5">{items.map((t, j) => <li key={j}>{inline(t, `o${k}${j}`)}</li>)}</ol>);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    blocks.push(<p key={k++} className="my-1 leading-relaxed">{inline(line, `p${k}`)}</p>);
    i++;
  }
  return <div className="oa-selectable min-w-0 text-[13px] [overflow-wrap:anywhere]">{blocks}</div>;
}

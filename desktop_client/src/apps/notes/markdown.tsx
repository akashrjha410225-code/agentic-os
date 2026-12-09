"use client";
import React from "react";

/** Tiny safe markdown renderer: builds React elements (never injects HTML). */

function safeHref(u: string): string | null {
  try {
    const url = new URL(u, "https://placeholder.invalid");
    if (["http:", "https:", "mailto:"].includes(url.protocol)) return u;
  } catch {
    /* ignore */
  }
  return null;
}

export function renderInline(text: string, keyBase = "i"): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(__[^_]+__)|(\*[^*\s][^*]*\*)|(_[^_\s][^_]*_)|(~~[^~]+~~)|(\[[^\]]+\]\([^)\s]+\))|(https?:\/\/[^\s<>)]+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    const key = `${keyBase}${n++}`;
    if (m[1]) out.push(<code key={key} className="rounded bg-white/10 px-1 py-0.5 font-mono text-[0.85em]">{t.slice(1, -1)}</code>);
    else if (m[2] || m[3]) out.push(<strong key={key}>{renderInline(t.slice(2, -2), key)}</strong>);
    else if (m[4] || m[5]) out.push(<em key={key}>{renderInline(t.slice(1, -1), key)}</em>);
    else if (m[6]) out.push(<s key={key}>{renderInline(t.slice(2, -2), key)}</s>);
    else if (m[7]) {
      const mm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(t)!;
      const href = safeHref(mm[2]);
      out.push(href ? <a key={key} href={href} target="_blank" rel="noopener noreferrer" className="text-[var(--oa-accent)] underline underline-offset-2">{mm[1]}</a> : mm[1]);
    } else {
      const href = safeHref(t);
      out.push(href ? <a key={key} href={href} target="_blank" rel="noopener noreferrer" className="text-[var(--oa-accent)] underline underline-offset-2">{t}</a> : t);
    }
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ source, onToggleCheck }: { source: string; onToggleCheck?: (line: number) => void }) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      blocks.push(
        <pre key={k++} className="my-2 overflow-x-auto rounded-lg border border-[var(--oa-border)] bg-black/40 p-3 font-mono text-xs leading-relaxed">
          <code>{buf.join("\n")}</code>
        </pre>
      );
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      const lvl = h[1].length;
      const cls = ["text-2xl font-bold mt-4 mb-2", "text-xl font-bold mt-4 mb-2", "text-lg font-semibold mt-3 mb-1.5", "text-base font-semibold mt-3 mb-1", "text-sm font-semibold mt-2 mb-1", "text-xs font-semibold mt-2 mb-1"][lvl - 1];
      blocks.push(React.createElement(`h${lvl}`, { key: k++, className: cls }, renderInline(h[2], `h${k}`)));
      i++;
      continue;
    }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      blocks.push(<hr key={k++} className="my-3 border-[var(--oa-border)]" />);
      i++;
      continue;
    }
    if (/^>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ""));
      blocks.push(
        <blockquote key={k++} className="my-2 border-l-2 border-[var(--oa-accent)] pl-3 text-[var(--oa-text-secondary)]">
          {renderInline(buf.join(" "), `q${k}`)}
        </blockquote>
      );
      continue;
    }
    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: React.ReactNode[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) {
        const raw = lines[i];
        const indent = /^\s*/.exec(raw)![0].length;
        const body = raw.replace(/^\s*([-*+]|\d+\.)\s+/, "");
        const cb = /^\[( |x|X)\]\s+(.*)$/.exec(body);
        const idx = i;
        items.push(
          <li key={i} style={{ marginLeft: Math.min(indent, 8) * 6 }} className={cb ? "flex list-none items-start gap-2" : undefined}>
            {cb ? (
              <>
                <input
                  type="checkbox"
                  checked={cb[1] !== " "}
                  onChange={() => onToggleCheck?.(idx)}
                  disabled={!onToggleCheck}
                  aria-label="Toggle checklist item"
                  className="mt-1 h-3.5 w-3.5 accent-[var(--oa-accent)]"
                />
                <span className={cb[1] !== " " ? "line-through opacity-60" : ""}>{renderInline(cb[2], `c${idx}`)}</span>
              </>
            ) : (
              renderInline(body, `l${idx}`)
            )}
          </li>
        );
        i++;
      }
      blocks.push(
        React.createElement(ordered ? "ol" : "ul", { key: k++, className: `my-2 space-y-0.5 pl-5 ${ordered ? "list-decimal" : "list-disc"}` }, items)
      );
      continue;
    }
    if (line.trim() === "") {
      i++;
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() !== "" && !/^(```|#{1,6}\s|>\s?|\s*([-*+]|\d+\.)\s+)/.test(lines[i])) buf.push(lines[i++]);
    if (buf.length === 0) {
      buf.push(lines[i++]);
    }
    blocks.push(
      <p key={k++} className="my-1.5 leading-relaxed">
        {renderInline(buf.join("\n"), `p${k}`)}
      </p>
    );
  }
  return <div className="text-sm [overflow-wrap:anywhere] whitespace-pre-wrap">{blocks}</div>;
}

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, LayoutGrid, Maximize, Search, X, ZoomIn, ZoomOut, ChevronUp, ChevronDown } from "lucide-react";
import { getConn } from "@/os/api";
import { Empty } from "../_ui";
import { IconBtn, cx, input, muted } from "../_ax/kit";
import { errMsg } from "../_shared/util";

type PDFDoc = import("pdfjs-dist").PDFDocumentProxy;
type PDFPage = import("pdfjs-dist").PDFPageProxy;

let libPromise: Promise<typeof import("pdfjs-dist")> | null = null;
function lib() {
  libPromise ??= import("pdfjs-dist").then((m) => {
    m.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs"; // served from public/, no CDN
    return m;
  });
  return libPromise;
}

const TL_CSS = `
.oa-tl{position:absolute;inset:0;overflow:hidden;line-height:1;text-size-adjust:none;forced-color-adjust:none;transform-origin:0 0;z-index:1}
.oa-tl span,.oa-tl br{color:transparent;position:absolute;white-space:pre;cursor:text;transform-origin:0% 0%}
.oa-tl ::selection{background:rgba(59,130,246,.45)}
.oa-tl .oa-hit{background:rgba(250,204,21,.55);border-radius:2px}
.oa-tl .oa-hit-cur{background:rgba(249,115,22,.7)}
`;

function PageView({ doc, n, scale, query, curHit, onVisible }: { doc: PDFDoc; n: number; scale: number; query: string; curHit: number; onVisible: (n: number) => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const tl = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 600 * scale, h: 800 * scale });
  const [shown, setShown] = useState(false);
  const pageRef = useRef<PDFPage | null>(null);
  const task = useRef<{ cancel: () => void } | null>(null);

  useEffect(() => {
    let dead = false;
    doc.getPage(n).then((p) => {
      if (dead) return;
      pageRef.current = p;
      const v = p.getViewport({ scale });
      setSize({ w: v.width, h: v.height });
    });
    return () => { dead = true; };
  }, [doc, n, scale]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => { setShown(e.isIntersecting); if (e.isIntersecting && e.intersectionRatio > 0.4) onVisible(n); }, { rootMargin: "600px 0px", threshold: [0, 0.4] });
    io.observe(el);
    return () => io.disconnect();
  }, [n, onVisible]);

  useEffect(() => {
    const p = pageRef.current, c = canvas.current, t = tl.current;
    if (!shown || !p || !c || !t) { if (!shown && c) { c.width = 0; c.height = 0; if (t) t.replaceChildren(); } return; }
    let dead = false;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const v = p.getViewport({ scale });
    c.width = Math.floor(v.width * dpr); c.height = Math.floor(v.height * dpr);
    c.style.width = `${v.width}px`; c.style.height = `${v.height}px`;
    const rt = p.render({ canvasContext: c.getContext("2d")!, viewport: v, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
    task.current = rt;
    rt.promise.catch(() => undefined);
    (async () => {
      const pdfjs = await lib();
      const content = await p.getTextContent();
      if (dead) return;
      t.replaceChildren();
      t.style.setProperty("--scale-factor", String(scale));
      const layer = new pdfjs.TextLayer({ textContentSource: content, container: t, viewport: v });
      await layer.render().catch(() => undefined);
    })();
    return () => { dead = true; try { task.current?.cancel(); } catch { /* ignore */ } };
  }, [shown, scale, size.w, size.h]);

  // search highlight
  useEffect(() => {
    const t = tl.current;
    if (!t) return;
    const apply = () => {
      let idx = 0;
      t.querySelectorAll("span").forEach((s) => {
        s.classList.remove("oa-hit", "oa-hit-cur");
        const txt = s.textContent?.toLowerCase() ?? "";
        if (query && txt.includes(query.toLowerCase())) { s.classList.add("oa-hit"); if (idx++ === curHit) s.classList.add("oa-hit-cur"); }
      });
    };
    apply();
    const mo = new MutationObserver(apply);
    mo.observe(t, { childList: true });
    return () => mo.disconnect();
  }, [query, curHit, shown, scale]);

  return (
    <div ref={wrap} data-page={n} className="relative mx-auto my-2 bg-white shadow-lg" style={{ width: size.w, height: size.h }}>
      <canvas ref={canvas} className="block" aria-label={`Page ${n}`} />
      <div ref={tl} className="oa-tl" />
      {!shown && <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-400">Page {n}</div>}
    </div>
  );
}

function Thumb({ doc, n, active, onClick }: { doc: PDFDoc; n: number; active: boolean; onClick: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [vis, setVis] = useState(false);
  const holder = useRef<HTMLButtonElement>(null);
  useEffect(() => { const io = new IntersectionObserver(([e]) => e.isIntersecting && setVis(true), { rootMargin: "200px" }); holder.current && io.observe(holder.current); return () => io.disconnect(); }, []);
  useEffect(() => {
    if (!vis) return;
    let dead = false;
    doc.getPage(n).then((p) => {
      const v0 = p.getViewport({ scale: 1 }); const s = 110 / v0.width; const v = p.getViewport({ scale: s });
      const c = ref.current; if (!c || dead) return;
      c.width = v.width; c.height = v.height;
      p.render({ canvasContext: c.getContext("2d")!, viewport: v }).promise.catch(() => undefined);
    });
    return () => { dead = true; };
  }, [vis, doc, n]);
  return (
    <button ref={holder} type="button" onClick={onClick} aria-label={`Go to page ${n}`} aria-current={active} className={cx("mx-auto mb-2 block rounded border-2 p-0.5 transition", active ? "border-[var(--oa-accent)]" : "border-transparent hover:border-[var(--oa-border)]")}>
      <canvas ref={ref} className="block min-h-[100px] min-w-[80px] bg-white" />
      <div className={cx("mt-0.5 text-center text-[10px]", muted)}>{n}</div>
    </button>
  );
}

export function PdfView({ url, name }: { url: string; name: string }) {
  const [doc, setDoc] = useState<PDFDoc | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const [scale, setScale] = useState(1.1);
  const [fit, setFit] = useState(true);
  const [cur, setCur] = useState(1);
  const [thumbs, setThumbs] = useState(true);
  const [q, setQ] = useState("");
  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<{ page: number; i: number }[]>([]);
  const [hitIdx, setHitIdx] = useState(0);
  const [pageInput, setPageInput] = useState("1");
  const scroller = useRef<HTMLDivElement>(null);
  const texts = useRef<string[]>([]);

  useEffect(() => {
    let dead = false;
    let d: PDFDoc | null = null;
    setLoading(true); setErr(""); setDoc(null); texts.current = [];
    (async () => {
      try {
        const { token } = getConn();
        const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) throw new Error(`Could not load the file (${res.status})`);
        const data = new Uint8Array(await res.arrayBuffer());
        const pdfjs = await lib();
        d = await pdfjs.getDocument({ data }).promise;
        if (dead) return void d.destroy();
        setDoc(d); setCur(1); setPageInput("1");
      } catch (e) {
        const m = (e as Error)?.name === "PasswordException" ? "This PDF is password protected, which is not supported yet." : (e as Error)?.name === "InvalidPDFException" ? "This file is not a valid PDF." : errMsg(e);
        if (!dead) setErr(m);
      } finally { if (!dead) setLoading(false); }
    })();
    return () => { dead = true; d?.destroy(); };
  }, [url]);

  // fit width
  useEffect(() => {
    if (!doc || !fit) return;
    const el = scroller.current; if (!el) return;
    let dead = false;
    const calc = () => doc.getPage(1).then((p) => { if (!dead) setScale(Math.max(0.3, Math.min(4, (el.clientWidth - 32) / p.getViewport({ scale: 1 }).width))); });
    void calc();
    const ro = new ResizeObserver(() => void calc());
    ro.observe(el);
    return () => { dead = true; ro.disconnect(); };
  }, [doc, fit]);

  const goto = useCallback((n: number) => {
    if (!doc) return;
    const p = Math.max(1, Math.min(doc.numPages, n));
    scroller.current?.querySelector(`[data-page="${p}"]`)?.scrollIntoView({ block: "start" });
    setCur(p); setPageInput(String(p));
  }, [doc]);
  const onVisible = useCallback((n: number) => { setCur(n); setPageInput(String(n)); }, []);

  const runSearch = async (term: string) => {
    if (!doc || !term.trim()) { setHits([]); return; }
    setSearching(true);
    try {
      const out: { page: number; i: number }[] = [];
      const t = term.toLowerCase();
      for (let p = 1; p <= doc.numPages; p++) {
        if (texts.current[p] === undefined) {
          const c = await (await doc.getPage(p)).getTextContent();
          texts.current[p] = c.items.map((it) => ("str" in it ? it.str : "")).join("\n");
        }
        // one entry per matching text item (mirrors the highlighting granularity)
        let i = 0;
        for (const line of texts.current[p].split("\n")) if (line.toLowerCase().includes(t)) out.push({ page: p, i: i++ });
      }
      setHits(out); setHitIdx(0);
      if (out[0]) goto(out[0].page);
    } finally { setSearching(false); }
  };
  const stepHit = (d: 1 | -1) => { if (!hits.length) return; const i = (hitIdx + d + hits.length) % hits.length; setHitIdx(i); goto(hits[i].page); };
  const curHitFor = (page: number) => (hits[hitIdx]?.page === page ? hits[hitIdx].i : -1);

  const zoom = (f: number) => { setFit(false); setScale((s) => Math.max(0.3, Math.min(4, +(s * f).toFixed(3)))); };
  const pages = useMemo(() => (doc ? Array.from({ length: doc.numPages }, (_, i) => i + 1) : []), [doc]);

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    if (e.key === "PageDown" || (e.key === "ArrowRight" && !e.ctrlKey)) { e.preventDefault(); goto(cur + 1); }
    else if (e.key === "PageUp" || e.key === "ArrowLeft") { e.preventDefault(); goto(cur - 1); }
    else if (e.key === "Home") { e.preventDefault(); goto(1); }
    else if (e.key === "End" && doc) { e.preventDefault(); goto(doc.numPages); }
    else if ((e.ctrlKey || e.metaKey) && (e.key === "+" || e.key === "=")) { e.preventDefault(); zoom(1.2); }
    else if ((e.ctrlKey || e.metaKey) && e.key === "-") { e.preventDefault(); zoom(1 / 1.2); }
    else if ((e.ctrlKey || e.metaKey) && e.key === "0") { e.preventDefault(); setFit(true); }
  };

  if (loading) return <div className="flex h-full items-center justify-center gap-2 text-xs"><Loader2 className="h-4 w-4 animate-spin" />Opening {name}…</div>;
  if (err || !doc) return <Empty title="Could not open this PDF" hint={err} />;
  return (
    <div className="flex h-full min-h-0 flex-col" onKeyDown={onKey}>
      <style>{TL_CSS}</style>
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--oa-border)] px-2 py-1.5">
        <IconBtn label="Toggle thumbnails" active={thumbs} onClick={() => setThumbs((t) => !t)}><LayoutGrid className="h-4 w-4" /></IconBtn>
        <IconBtn label="Previous page" onClick={() => goto(cur - 1)} disabled={cur <= 1}><ChevronLeft className="h-4 w-4" /></IconBtn>
        <form className="flex items-center gap-1 text-xs" onSubmit={(e) => { e.preventDefault(); goto(parseInt(pageInput) || 1); }}>
          <input value={pageInput} onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ""))} aria-label="Page number" className={cx(input, "!w-12 py-0.5 text-center")} />
          <span className={cx(muted, "whitespace-nowrap")}>/ {doc.numPages}</span>
        </form>
        <IconBtn label="Next page" onClick={() => goto(cur + 1)} disabled={cur >= doc.numPages}><ChevronRight className="h-4 w-4" /></IconBtn>
        <span className="mx-1 h-5 w-px bg-[var(--oa-border)]" />
        <IconBtn label="Zoom out" onClick={() => zoom(1 / 1.2)}><ZoomOut className="h-4 w-4" /></IconBtn>
        <span className="w-10 text-center text-xs tabular-nums">{Math.round(scale * 100)}%</span>
        <IconBtn label="Zoom in" onClick={() => zoom(1.2)}><ZoomIn className="h-4 w-4" /></IconBtn>
        <IconBtn label="Fit width" active={fit} onClick={() => setFit(true)}><Maximize className="h-4 w-4" /></IconBtn>
        <form className="ml-auto flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); void runSearch(q); }}>
          <div className="relative">
            <Search className={cx("pointer-events-none absolute left-2 top-2 h-3.5 w-3.5", muted)} />
            <input value={q} onChange={(e) => { setQ(e.target.value); if (!e.target.value) setHits([]); }} placeholder="Find in document" aria-label="Find in document" className={cx(input, "!w-44 py-1 pl-7 text-xs")} />
          </div>
          {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : q && <span className={cx("min-w-[3.5rem] text-center text-[11px] tabular-nums", muted)}>{hits.length ? `${hitIdx + 1} / ${hits.length}` : "no match"}</span>}
          <IconBtn label="Previous match" onClick={() => stepHit(-1)} disabled={!hits.length}><ChevronUp className="h-4 w-4" /></IconBtn>
          <IconBtn label="Next match" onClick={() => stepHit(1)} disabled={!hits.length}><ChevronDown className="h-4 w-4" /></IconBtn>
          {q && <IconBtn label="Clear search" onClick={() => { setQ(""); setHits([]); }}><X className="h-4 w-4" /></IconBtn>}
        </form>
      </div>
      <div className="flex min-h-0 flex-1">
        {thumbs && <div className="hidden w-[130px] shrink-0 overflow-auto border-r border-[var(--oa-border)] bg-[var(--oa-sunken)] p-2 sm:block" aria-label="Page thumbnails">{pages.map((n) => <Thumb key={n} doc={doc} n={n} active={n === cur} onClick={() => goto(n)} />)}</div>}
        <div ref={scroller} tabIndex={0} aria-label={`${name}, ${doc.numPages} pages`} className="min-w-0 flex-1 overflow-auto bg-[var(--oa-sunken)] px-4 py-2 outline-none">
          {pages.map((n) => <PageView key={n} doc={doc} n={n} scale={scale} query={q} curHit={curHitFor(n)} onVisible={onVisible} />)}
        </div>
      </div>
    </div>
  );
}

/** First page of a PDF drawn into a canvas (used by Files Quick Look). */
export function PdfFirstPage({ url, maxW = 520, maxH = 420 }: { url: string; maxW?: number; maxH?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "ok" | "err">("loading");
  const [pages, setPages] = useState(0);
  useEffect(() => {
    let dead = false;
    let d: PDFDoc | null = null;
    setState("loading");
    (async () => {
      try {
        const res = await fetch(url, { headers: { Authorization: `Bearer ${getConn().token}` } });
        if (!res.ok) throw new Error("fetch");
        const data = new Uint8Array(await res.arrayBuffer());
        d = await (await lib()).getDocument({ data }).promise;
        if (dead) return;
        const p = await d.getPage(1);
        const v0 = p.getViewport({ scale: 1 });
        const s = Math.min(maxW / v0.width, maxH / v0.height, 2);
        const v = p.getViewport({ scale: s * Math.min(2, window.devicePixelRatio || 1) });
        const c = ref.current; if (!c || dead) return;
        c.width = v.width; c.height = v.height; c.style.width = `${v0.width * s}px`; c.style.height = `${v0.height * s}px`;
        await p.render({ canvasContext: c.getContext("2d")!, viewport: v }).promise;
        if (!dead) { setPages(d.numPages); setState("ok"); }
      } catch { if (!dead) setState("err"); }
    })();
    return () => { dead = true; d?.destroy(); };
  }, [url, maxW, maxH]);
  return (
    <div className="flex flex-col items-center gap-1">
      {state === "loading" && <Loader2 className="h-5 w-5 animate-spin" aria-label="Loading preview" />}
      {state === "err" && <div className="text-xs opacity-70">Could not render this PDF</div>}
      <canvas ref={ref} className={cx("bg-white shadow-lg", state !== "ok" && "hidden")} aria-label="First page" />
      {state === "ok" && pages > 0 && <div className={cx("text-[10px]", muted)}>Page 1 of {pages}</div>}
    </div>
  );
}

export type Pt = [number, number];
type MkStroke<T> = T extends string ? { id: string; t: T; pts: Pt[]; c: string; w: number } : never;
type MkShape<T> = T extends string ? { id: string; t: T; x: number; y: number; x2: number; y2: number; c: string; w: number } : never;
export type Obj =
  | MkStroke<"pen" | "hl">
  | MkShape<"rect" | "ellipse" | "line" | "arrow">
  | { id: string; t: "text"; x: number; y: number; s: string; c: string; size: number }
  | { id: string; t: "sticky"; x: number; y: number; w: number; h: number; s: string; c: string };
export type Stroke = Extract<Obj, { pts: Pt[] }>;
export type Shape = Extract<Obj, { x2: number }>;
export const isShape = (o: Obj): o is Shape => "x2" in o;
export const isStroke = (o: Obj): o is Stroke => "pts" in o;
export interface Scene { version: 1; objects: Obj[]; view: { x: number; y: number; k: number } }

export const uid = () => Math.random().toString(36).slice(2, 10);
export const AUTO = "auto";
export const STICKY_COLORS = ["#fde68a", "#fbcfe8", "#bbf7d0", "#bfdbfe", "#ddd6fe"];
export const INK = ["auto", "#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#a855f7"];
export const inkCss = (c: string, exp = false) => (c === AUTO ? (exp ? "#111827" : "var(--oa-text-primary)") : c);

export const lines = (s: string) => s.split("\n");
export function wrapSticky(s: string, w: number, size = 16): string[] {
  const max = Math.max(4, Math.floor((w - 20) / (size * 0.56)));
  const out: string[] = [];
  for (const para of s.split("\n")) {
    let cur = "";
    for (const word of para.split(/\s+/)) {
      if (!word) continue;
      if ((cur + " " + word).trim().length > max) { if (cur) out.push(cur); cur = word.length > max ? (out.push(word.slice(0, max)), word.slice(max)) : word; } else cur = (cur + " " + word).trim();
    }
    out.push(cur);
  }
  return out;
}

export function bbox(o: Obj): { x: number; y: number; w: number; h: number } {
  if (o.t === "pen" || o.t === "hl") {
    const xs = o.pts.map((p) => p[0]), ys = o.pts.map((p) => p[1]); const x = Math.min(...xs), y = Math.min(...ys);
    return { x: x - o.w, y: y - o.w, w: Math.max(...xs) - x + o.w * 2, h: Math.max(...ys) - y + o.w * 2 };
  }
  if (o.t === "text") { const ls = lines(o.s); return { x: o.x, y: o.y, w: Math.max(...ls.map((l) => l.length), 1) * o.size * 0.58, h: ls.length * o.size * 1.25 }; }
  if (o.t === "sticky") return { x: o.x, y: o.y, w: o.w, h: o.h };
  return { x: Math.min(o.x, o.x2), y: Math.min(o.y, o.y2), w: Math.abs(o.x - o.x2), h: Math.abs(o.y - o.y2) };
}
const segDist = (p: Pt, a: Pt, b: Pt) => {
  const dx = b[0] - a[0], dy = b[1] - a[1]; const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
};
export function hit(o: Obj, p: Pt, tol: number): boolean {
  if (o.t === "pen" || o.t === "hl") { for (let i = 0; i < o.pts.length - 1; i++) if (segDist(p, o.pts[i], o.pts[i + 1]) <= tol + o.w) return true; return o.pts.length === 1 && Math.hypot(p[0] - o.pts[0][0], p[1] - o.pts[0][1]) <= tol + o.w; }
  if (o.t === "line" || o.t === "arrow") return segDist(p, [o.x, o.y], [o.x2, o.y2]) <= tol + o.w;
  const b = bbox(o);
  if (o.t === "rect" || o.t === "ellipse") { const inX = p[0] >= b.x - tol && p[0] <= b.x + b.w + tol, inY = p[1] >= b.y - tol && p[1] <= b.y + b.h + tol; const inner = p[0] > b.x + tol && p[0] < b.x + b.w - tol && p[1] > b.y + tol && p[1] < b.y + b.h - tol; return inX && inY && (!inner || b.w < tol * 4 || b.h < tol * 4 || true); }
  return p[0] >= b.x - tol && p[0] <= b.x + b.w + tol && p[1] >= b.y - tol && p[1] <= b.y + b.h + tol;
}
export function move(o: Obj, dx: number, dy: number): Obj {
  if (o.t === "pen" || o.t === "hl") return { ...o, pts: o.pts.map(([x, y]) => [x + dx, y + dy] as Pt) };
  if (o.t === "text" || o.t === "sticky") return { ...o, x: o.x + dx, y: o.y + dy };
  return { ...o, x: o.x + dx, y: o.y + dy, x2: o.x2 + dx, y2: o.y2 + dy };
}
export const pathOf = (pts: Pt[]) => (pts.length === 1 ? `M${pts[0][0]} ${pts[0][1]}l0.01 0` : "M" + pts.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join("L"));
export const arrowHead = (o: { x: number; y: number; x2: number; y2: number; w: number }) => {
  const a = Math.atan2(o.y2 - o.y, o.x2 - o.x), h = 10 + o.w * 2.5;
  return `M${o.x2} ${o.y2}L${o.x2 - h * Math.cos(a - 0.45)} ${o.y2 - h * Math.sin(a - 0.45)}M${o.x2} ${o.y2}L${o.x2 - h * Math.cos(a + 0.45)} ${o.y2 - h * Math.sin(a + 0.45)}`;
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Standalone SVG markup (explicit colours, light background) for PNG/SVG export. */
export function toSvg(objs: Obj[], bg = "#ffffff"): { svg: string; w: number; h: number } {
  const pad = 32;
  const bs = objs.map(bbox);
  const x0 = bs.length ? Math.min(...bs.map((b) => b.x)) - pad : 0, y0 = bs.length ? Math.min(...bs.map((b) => b.y)) - pad : 0;
  const x1 = bs.length ? Math.max(...bs.map((b) => b.x + b.w)) + pad : 400, y1 = bs.length ? Math.max(...bs.map((b) => b.y + b.h)) + pad : 300;
  const w = Math.ceil(x1 - x0), h = Math.ceil(y1 - y0);
  const body = objs.map((o) => {
    const c = inkCss(o.c, true);
    if (o.t === "pen") return `<path d="${pathOf(o.pts)}" fill="none" stroke="${c}" stroke-width="${o.w}" stroke-linecap="round" stroke-linejoin="round"/>`;
    if (o.t === "hl") return `<path d="${pathOf(o.pts)}" fill="none" stroke="${c === "#111827" ? "#facc15" : c}" stroke-opacity=".4" stroke-width="${o.w * 4}" stroke-linecap="round" stroke-linejoin="round"/>`;
    if (o.t === "rect") { const b = bbox(o); return `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="3" fill="none" stroke="${c}" stroke-width="${o.w}"/>`; }
    if (o.t === "ellipse") { const b = bbox(o); return `<ellipse cx="${b.x + b.w / 2}" cy="${b.y + b.h / 2}" rx="${b.w / 2}" ry="${b.h / 2}" fill="none" stroke="${c}" stroke-width="${o.w}"/>`; }
    if (o.t === "line") return `<line x1="${o.x}" y1="${o.y}" x2="${o.x2}" y2="${o.y2}" stroke="${c}" stroke-width="${o.w}" stroke-linecap="round"/>`;
    if (o.t === "arrow") return `<path d="M${o.x} ${o.y}L${o.x2} ${o.y2}${arrowHead(o)}" fill="none" stroke="${c}" stroke-width="${o.w}" stroke-linecap="round" stroke-linejoin="round"/>`;
    if (o.t === "text") return `<text font-family="system-ui,sans-serif" font-size="${o.size}" fill="${c}">${lines(o.s).map((l, i) => `<tspan x="${o.x}" y="${o.y + o.size * (1 + i * 1.25) - o.size * 0.2}">${esc(l)}</tspan>`).join("")}</text>`;
    const wl = wrapSticky(o.s, o.w);
    return `<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="4" fill="${o.c}" stroke="rgba(0,0,0,.15)"/><text font-family="system-ui,sans-serif" font-size="16" fill="#1f2937">${wl.map((l, i) => `<tspan x="${o.x + 10}" y="${o.y + 26 + i * 20}">${esc(l)}</tspan>`).join("")}</text>`;
  }).join("");
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${x0} ${y0} ${w} ${h}"><rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="${bg}"/>${body}</svg>`, w, h };
}

/** Plain-text description of the board for the agent (no image). */
export function summarize(objs: Obj[], name: string, path: string): string {
  const count: Record<string, number> = {};
  objs.forEach((o) => (count[o.t] = (count[o.t] ?? 0) + 1));
  const label: Record<string, string> = { pen: "pen strokes", hl: "highlighter strokes", rect: "rectangles", ellipse: "ellipses", line: "lines", arrow: "arrows", text: "text labels", sticky: "sticky notes" };
  const parts = Object.entries(count).map(([k, n]) => `${n} ${label[k]}`);
  const items = objs.filter((o) => o.t === "sticky" || o.t === "text").slice(0, 80).map((o) => {
    const b = bbox(o); const s = (o as { s: string }).s.replace(/\s+/g, " ").slice(0, 160);
    return `- ${o.t === "sticky" ? "sticky note" : "text"} at (${Math.round(b.x)}, ${Math.round(b.y)}): "${s}"`;
  });
  return `Whiteboard "${name}" (${path}) contains ${objs.length} objects: ${parts.join(", ") || "nothing"}.\n${items.length ? "Text content (position in board pixels, y grows downward):\n" + items.join("\n") : "It has no text or sticky notes."}`;
}

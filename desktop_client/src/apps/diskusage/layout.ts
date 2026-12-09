export interface DNode { name: string; path: string; size: number; files: number; dir: boolean; link?: boolean; children?: DNode[]; other?: { size: number; count: number } }
export interface Rect { x: number; y: number; w: number; h: number }
export interface Tile extends Rect { node: DNode; idx: number }

/** Squarified treemap (Bruls et al.). items must be sorted descending by size. */
export function squarify(items: DNode[], box: Rect): Tile[] {
  const list = items.filter((n) => n.size > 0);
  const total = list.reduce((a, n) => a + n.size, 0);
  const out: Tile[] = [];
  if (!total || box.w < 1 || box.h < 1) return out;
  const scale = (box.w * box.h) / total;
  let { x, y, w, h } = box;
  let row: { n: DNode; area: number; i: number }[] = [];
  const worst = (r: typeof row, side: number) => {
    const s = r.reduce((a, c) => a + c.area, 0);
    const mx = Math.max(...r.map((c) => c.area)), mn = Math.min(...r.map((c) => c.area));
    return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
  };
  const flush = () => {
    if (!row.length) return;
    const s = row.reduce((a, c) => a + c.area, 0);
    if (w >= h) {
      const rw = s / h; let cy = y;
      row.forEach((c) => { const ch = c.area / rw; out.push({ x, y: cy, w: rw, h: ch, node: c.n, idx: c.i }); cy += ch; });
      x += rw; w -= rw;
    } else {
      const rh = s / w; let cx = x;
      row.forEach((c) => { const cw = c.area / rh; out.push({ x: cx, y, w: cw, h: rh, node: c.n, idx: c.i }); cx += cw; });
      y += rh; h -= rh;
    }
    row = [];
  };
  list.forEach((n, i) => {
    const it = { n, area: n.size * scale, i };
    const side = Math.min(w, h);
    if (!row.length || worst([...row, it], side) <= worst(row, side)) row.push(it);
    else { flush(); row.push(it); }
  });
  flush();
  return out;
}

export interface Arc { node: DNode; depth: number; a0: number; a1: number; top: number }
/** Sunburst arcs for `root` down to `maxDepth` rings. Angles in radians. */
export function sunburst(root: DNode, maxDepth = 3): Arc[] {
  const arcs: Arc[] = [];
  const rec = (n: DNode, depth: number, a0: number, a1: number, top: number) => {
    if (depth > maxDepth || !n.children?.length || !n.size) return;
    let a = a0;
    n.children.forEach((c, i) => {
      if (c.size <= 0) return;
      const span = ((a1 - a0) * c.size) / n.size;
      if (span < 0.012) { a += span; return; }
      const t = depth === 1 ? i : top;
      arcs.push({ node: c, depth, a0: a, a1: a + span, top: t });
      if (c.dir) rec(c, depth + 1, a, a + span, t);
      a += span;
    });
  };
  rec(root, 1, 0, Math.PI * 2 - 0.0001, 0);
  return arcs;
}

export const hue = (i: number) => (i * 47 + 12) % 360;
export function removeNode(root: DNode, path: string): DNode {
  const walk = (n: DNode): { n: DNode; removed: number } => {
    if (!n.children) return { n, removed: 0 };
    let removed = 0;
    const kids: DNode[] = [];
    for (const c of n.children) {
      if (c.path === path) { removed += c.size; continue; }
      if (c.dir && path.startsWith(c.path + "/")) { const r = walk(c); kids.push(r.n); removed += r.removed; } else kids.push(c);
    }
    return { n: { ...n, children: kids, size: n.size - removed }, removed };
  };
  return walk(root).n;
}

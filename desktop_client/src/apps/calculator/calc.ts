/** Safe recursive-descent evaluator (no eval/Function). */
export function evaluate(src: string, deg = true): number {
  const s = src.replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-").replace(/π/g, "pi").replace(/√/g, "sqrt").replace(/\s+/g, "");
  let i = 0;
  const toRad = (x: number) => (deg ? (x * Math.PI) / 180 : x);
  const fromRad = (x: number) => (deg ? (x * 180) / Math.PI : x);
  const fns: Record<string, (x: number) => number> = {
    sin: (x) => Math.sin(toRad(x)), cos: (x) => Math.cos(toRad(x)), tan: (x) => Math.tan(toRad(x)),
    asin: (x) => fromRad(Math.asin(x)), acos: (x) => fromRad(Math.acos(x)), atan: (x) => fromRad(Math.atan(x)),
    ln: Math.log, log: Math.log10, sqrt: Math.sqrt, abs: Math.abs, exp: Math.exp, cbrt: Math.cbrt,
  };
  const peek = () => s[i];
  function expr(): number {
    let v = term();
    while (peek() === "+" || peek() === "-") { const o = s[i++]; const r = term(); v = o === "+" ? v + r : v - r; }
    return v;
  }
  function term(): number {
    let v = unary();
    while (peek() === "*" || peek() === "/" || peek() === "%" || peek() === "(" || /[a-z]/.test(peek() ?? "")) {
      if (peek() === "(" || /[a-z]/.test(peek() ?? "")) { v *= unary(); continue; } // implicit multiplication
      const o = s[i++];
      if (o === "%" && !/[\d(.a-z]/.test(peek() ?? "")) { v /= 100; continue; }
      const r = unary();
      v = o === "*" ? v * r : o === "/" ? v / r : v % r;
    }
    return v;
  }
  function unary(): number {
    if (peek() === "-") { i++; return -unary(); }
    if (peek() === "+") { i++; return unary(); }
    return power();
  }
  function power(): number {
    const b = postfix();
    if (peek() === "^") { i++; return Math.pow(b, unary()); }
    return b;
  }
  function postfix(): number {
    let v = primary();
    for (;;) {
      if (peek() === "!") { i++; v = fact(v); }
      else if (peek() === "%" && !/[\d(.a-z]/.test(s[i + 1] ?? "")) { i++; v /= 100; }
      else break;
    }
    return v;
  }
  function primary(): number {
    const c = peek();
    if (c === "(") { i++; const v = expr(); if (peek() === ")") i++; return v; }
    if (c && /[\d.]/.test(c)) {
      const m = /^\d*\.?\d*(e[+-]?\d+)?/.exec(s.slice(i))!;
      i += m[0].length; const n = parseFloat(m[0]); if (Number.isNaN(n)) throw new Error("num"); return n;
    }
    if (c && /[a-z]/.test(c)) {
      const m = /^[a-z]+/.exec(s.slice(i))![0]; i += m.length;
      if (m === "pi") return Math.PI;
      if (m === "e") return Math.E;
      const f = fns[m]; if (!f) throw new Error("fn");
      if (peek() === "(") { i++; const v = expr(); if (peek() === ")") i++; return f(v); }
      return f(unary());
    }
    throw new Error("syntax");
  }
  const v = expr();
  if (i < s.length) throw new Error("syntax");
  return v;
}
function fact(n: number): number {
  if (n < 0 || !Number.isInteger(n) || n > 170) return NaN;
  let r = 1; for (let k = 2; k <= n; k++) r *= k; return r;
}
export function fmt(n: number): string {
  if (!Number.isFinite(n)) return "Error";
  const r = Number(n.toPrecision(12));
  const a = Math.abs(r);
  if (a !== 0 && (a >= 1e15 || a < 1e-9)) return r.toExponential(8).replace(/\.?0+e/, "e");
  return String(r);
}

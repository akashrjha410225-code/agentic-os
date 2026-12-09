"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Delete, History, Trash2 } from "lucide-react";
import type { AppProps } from "@/os/types";
import { cx, useLocalState } from "../_ui";
import { evaluate, fmt } from "./calc";

interface Hist { expr: string; result: string }

const BASIC: { k: string; v?: string; cls?: string }[][] = [
  [{ k: "AC", cls: "fn" }, { k: "(", cls: "fn" }, { k: ")", cls: "fn" }, { k: "÷", cls: "op" }],
  [{ k: "7" }, { k: "8" }, { k: "9" }, { k: "×", cls: "op" }],
  [{ k: "4" }, { k: "5" }, { k: "6" }, { k: "−", cls: "op" }],
  [{ k: "1" }, { k: "2" }, { k: "3" }, { k: "+", cls: "op" }],
  [{ k: "0" }, { k: "." }, { k: "⌫", cls: "fn" }, { k: "=", cls: "eq" }],
];
const SCI = [
  ["sin(", "cos(", "tan(", "^"], ["asin(", "acos(", "atan(", "!"], ["ln(", "log(", "√(", "%"], ["π", "e", "exp(", "ANS"],
];

export default function CalculatorApp(_: AppProps) {
  const [expr, setExpr] = useState("");
  const [result, setResult] = useState("0");
  const [justEval, setJustEval] = useState(false);
  const [sci, setSci] = useLocalState("agenticos_calc_sci", false);
  const [deg, setDeg] = useLocalState("agenticos_calc_deg", true);
  const [hist, setHist] = useLocalState<Hist[]>("agenticos_calc_hist", []);
  const [showHist, setShowHist] = useState(false);
  const [err, setErr] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  const live = useCallback((e: string) => {
    if (!e) return setResult("0");
    try { setResult(fmt(evaluate(e, deg))); setErr(false); } catch { /* keep last */ }
  }, [deg]);
  useEffect(() => live(expr), [expr, live]);

  const press = useCallback((k: string) => {
    setErr(false);
    if (k === "AC") { setExpr(""); setResult("0"); setJustEval(false); return; }
    if (k === "⌫") { setExpr((e) => (justEval ? "" : e.replace(/(asin|acos|atan|sin|cos|tan|ln|log|exp|√)\($|.$/u, ""))); setJustEval(false); return; }
    if (k === "=") {
      if (!expr) return;
      try {
        const v = fmt(evaluate(expr, deg));
        if (v === "Error") throw new Error("x");
        setHist((h) => [{ expr, result: v }, ...h].slice(0, 50));
        setExpr(v); setResult(v); setJustEval(true);
      } catch { setErr(true); setResult("Error"); }
      return;
    }
    if (k === "ANS") { const last = hist[0]?.result; if (last) setExpr((e) => (justEval ? "" : e) + last); setJustEval(false); return; }
    const isOp = /^[+\-×÷^*/%!−]$/.test(k);
    setExpr((e) => {
      if (justEval && !isOp) return k;
      if (isOp && !e && k !== "−" && k !== "-") return e;
      return e + k;
    });
    setJustEval(false);
  }, [expr, deg, justEval, hist, setHist]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    let m: string | null = null;
    if (/^[0-9.()+^!%]$/.test(k)) m = k;
    else if (k === "*" || k === "x") m = "×";
    else if (k === "/") m = "÷";
    else if (k === "-") m = "−";
    else if (k === "Enter" || k === "=") m = "=";
    else if (k === "Backspace") m = "⌫";
    else if (k === "Escape" || k === "Delete") m = "AC";
    else if (k === "p") m = "π";
    if (m) { e.preventDefault(); press(m); }
  };
  useEffect(() => { root.current?.focus(); }, []);

  const btn = (k: string, cls = "") => (
    <button key={k} type="button" onClick={() => press(k)} aria-label={k === "⌫" ? "Backspace" : k === "AC" ? "All clear" : k}
      className={cx("flex items-center justify-center rounded-xl text-sm font-medium transition active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]",
        cls === "eq" ? "bg-[var(--oa-accent)] text-white hover:brightness-110" : cls === "op" ? "bg-[var(--oa-accent)]/25 text-[var(--oa-accent)] hover:bg-[var(--oa-accent)]/40 text-lg" : cls === "fn" ? "bg-white/10 hover:bg-white/20 text-[var(--oa-text-secondary)]" : cls === "sci" ? "bg-white/5 text-xs hover:bg-white/15" : "bg-white/10 text-base hover:bg-white/20")}>
      {k === "⌫" ? <Delete className="h-4 w-4" /> : k}
    </button>
  );

  return (
    <div ref={root} tabIndex={0} onKeyDown={onKey} className="relative flex h-full min-h-0 flex-col gap-2 p-3 text-[var(--oa-text-primary)] outline-none">
      <div className="flex items-center justify-between text-[11px]">
        <div className="flex gap-1">
          <button type="button" aria-pressed={sci} onClick={() => setSci(!sci)} className={cx("rounded-md px-2 py-1 transition", sci ? "bg-[var(--oa-accent)] text-white" : "bg-white/10 text-[var(--oa-text-secondary)] hover:bg-white/15")}>Scientific</button>
          {sci && <button type="button" onClick={() => setDeg(!deg)} className="rounded-md bg-white/10 px-2 py-1 text-[var(--oa-text-secondary)] hover:bg-white/15" aria-label="Toggle degrees or radians">{deg ? "DEG" : "RAD"}</button>}
        </div>
        <button type="button" onClick={() => setShowHist(!showHist)} aria-pressed={showHist} aria-label="History" className={cx("flex items-center gap-1 rounded-md px-2 py-1 transition", showHist ? "bg-white/20" : "bg-white/10 text-[var(--oa-text-secondary)] hover:bg-white/15")}><History className="h-3.5 w-3.5" />{hist.length || ""}</button>
      </div>
      <div className="oa-glass-subtle flex min-h-[78px] flex-col items-end justify-end overflow-hidden px-4 py-2" aria-live="polite">
        <div className="max-w-full truncate font-mono text-sm text-[var(--oa-text-secondary)]" title={expr}>{expr || " "}</div>
        <div className={cx("max-w-full truncate font-mono text-3xl font-light tabular-nums", err && "text-rose-400")}>{result}</div>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col gap-1.5">
        {sci && <div className="grid grid-cols-4 gap-1.5" style={{ gridTemplateRows: `repeat(${SCI.length}, minmax(26px, 1fr))` }}>{SCI.flat().map((k) => btn(k, "sci"))}</div>}
        <div className="grid min-h-0 flex-1 grid-cols-4 gap-1.5" style={{ gridTemplateRows: "repeat(5, minmax(34px, 1fr))" }}>{BASIC.flat().map((b) => btn(b.k, b.cls))}</div>
        {showHist && (
          <div className="oa-glass absolute inset-0 z-10 flex flex-col p-2" style={{ background: "var(--oa-bg-elevated)" }}>
            <div className="mb-1 flex items-center justify-between text-xs font-semibold">History<button type="button" disabled={!hist.length} onClick={() => setHist([])} className="flex items-center gap-1 text-[var(--oa-text-secondary)] hover:text-rose-300 disabled:opacity-40"><Trash2 className="h-3 w-3" />Clear</button></div>
            <ul className="min-h-0 flex-1 overflow-y-auto">
              {hist.length === 0 && <li className="p-4 text-center text-xs text-[var(--oa-text-secondary)]">No calculations yet.</li>}
              {hist.map((h, i) => <li key={i}><button type="button" onClick={() => { setExpr(h.result); setJustEval(true); setShowHist(false); }} className="block w-full rounded-lg px-2 py-1.5 text-right hover:bg-white/10"><div className="truncate font-mono text-[11px] text-[var(--oa-text-secondary)]">{h.expr}</div><div className="font-mono text-base">= {h.result}</div></button></li>)}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

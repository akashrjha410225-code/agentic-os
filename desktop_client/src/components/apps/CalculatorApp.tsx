"use client";

import React, { useState } from "react";

export function CalculatorApp() {
  const [display, setDisplay] = useState("0");

  const press = (val: string) => {
    if (val === "C") {
      setDisplay("0");
      return;
    }
    if (val === "=") {
      try {
        // Safe arithmetic evaluation for digits and +-*/.()
        if (/^[0-9+\-*/.() ]+$/.test(display)) {
          const result = Function(`"use strict"; return (${display})`)();
          setDisplay(String(result));
        }
      } catch {
        setDisplay("Error");
      }
      return;
    }
    setDisplay((prev) => (prev === "0" || prev === "Error" ? val : prev + val));
  };

  const keys = [
    ["C", "(", ")", "/"],
    ["7", "8", "9", "*"],
    ["4", "5", "6", "-"],
    ["1", "2", "3", "+"],
    ["0", ".", "="],
  ];

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="rounded-xl border border-white/10 bg-black/40 p-4 text-right font-mono text-2xl text-white">
        {display}
      </div>
      <div className="grid flex-1 grid-cols-4 gap-2">
        {keys.flat().map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => press(k)}
            className={`rounded-xl border border-white/10 text-sm font-semibold transition hover:bg-white/15 ${
              k === "="
                ? "col-span-2 bg-[var(--oa-accent)] text-white"
                : "bg-white/5 text-slate-100"
            }`}
          >
            {k}
          </button>
        ))}
      </div>
    </div>
  );
}

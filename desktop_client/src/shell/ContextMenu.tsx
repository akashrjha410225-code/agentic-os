"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useUi } from "@/os/ui";

export function ContextMenu() {
  const menu = useUi((s) => s.menu);
  const hide = useUi((s) => s.hideMenu);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });

  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(menu.x, window.innerWidth - r.width - 8)), y: Math.max(8, Math.min(menu.y, window.innerHeight - r.height - 8)) });
    // keyboard users: focus the first item so arrows/Enter work straight away
    ref.current.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus({ preventScroll: true });
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const close = () => hide();
    window.addEventListener("pointerdown", close);
    window.addEventListener("blur", close);
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); hide(); return; }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
      const items = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>("button:not([disabled])") ?? []);
      if (!items.length) return;
      e.preventDefault();
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      const n = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
      items[n].focus();
    };
    window.addEventListener("keydown", k, true);
    return () => { window.removeEventListener("pointerdown", close); window.removeEventListener("blur", close); window.removeEventListener("keydown", k, true); };
  }, [menu, hide]);

  if (!menu) return null;
  return (
    <div ref={ref} className="oa-menu oa-pop fixed z-[9900] min-w-[200px]" style={{ left: pos.x, top: pos.y }} onPointerDown={(e) => e.stopPropagation()} role="menu">
      {menu.items.map((it, i) => it.separator ? <div key={i} role="separator" className="my-1 h-px bg-[var(--oa-border)]" /> : (
        <button key={i} role="menuitem" disabled={it.disabled} className={`oa-menu-item ${it.danger ? "hover:!bg-red-600" : ""} disabled:opacity-40`} onClick={() => { hide(); it.onClick?.(); }}>
          {it.icon}{it.label}
        </button>
      ))}
    </div>
  );
}

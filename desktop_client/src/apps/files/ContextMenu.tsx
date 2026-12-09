"use client";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { motion } from "framer-motion";

export type MenuItem = { label: string; icon?: ReactNode; shortcut?: string; onClick?: () => void; danger?: boolean; disabled?: boolean; sep?: boolean; submenu?: MenuItem[] };

export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [sub, setSub] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)), y: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) });
  }, [x, y]);
  useEffect(() => {
    const close = (e: Event) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") return onClose();
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const btns = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? []);
      if (!btns.length) return;
      e.preventDefault();
      const i = btns.indexOf(document.activeElement as HTMLButtonElement);
      const n = e.key === "ArrowDown" ? (i + 1) % btns.length : (i <= 0 ? btns.length - 1 : i - 1);
      btns[n].focus();
    };
    window.addEventListener("mousedown", close, true);
    window.addEventListener("blur", onClose);
    window.addEventListener("keydown", key);
    window.addEventListener("wheel", onClose, true);
    return () => {
      window.removeEventListener("mousedown", close, true);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("keydown", key);
      window.removeEventListener("wheel", onClose, true);
    };
  }, [onClose]);

  const render = (list: MenuItem[], nested = false) =>
    list.map((it, i) =>
      it.sep ? (
        <div key={i} className="my-1 h-px" style={{ background: "var(--oa-border)" }} />
      ) : (
        <div key={i} className="relative" onMouseEnter={() => !nested && setSub(it.submenu ? i : null)}>
          <button
            role="menuitem"
            aria-haspopup={it.submenu ? "menu" : undefined}
            disabled={it.disabled}
            onClick={() => {
              if (it.submenu) { setSub((s) => (s === i ? null : i)); return; }
              onClose();
              it.onClick?.();
            }}
            className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] outline-none transition-colors disabled:opacity-40 ${
              it.danger ? "text-red-400 hover:bg-red-500/15" : "hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none"
            }`}
          >
            <span className="flex w-4 justify-center opacity-80">{it.icon}</span>
            <span className="flex-1 truncate">{it.label}</span>
            {it.shortcut && <span className="text-[11px] opacity-50">{it.shortcut}</span>}
            {it.submenu && <span className="opacity-50">›</span>}
          </button>
          {it.submenu && sub === i && (
            <div
              ref={(el) => { if (el && el.getBoundingClientRect().right > window.innerWidth - 4) { el.style.left = "auto"; el.style.right = "100%"; el.style.marginRight = "4px"; } }}
              className="oa-glass absolute left-full top-0 z-10 ml-1 min-w-[160px] p-1"
              style={{ borderRadius: 10, background: "var(--oa-bg-elevated)" }}
            >
              {render(it.submenu, true)}
            </div>
          )}
        </div>
      )
    );

  return (
    <motion.div
      ref={ref}
      role="menu"
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.1 }}
      className="oa-glass fixed z-[99999] min-w-[200px] p-1"
      style={{ left: pos.x, top: pos.y, borderRadius: 12, background: "var(--oa-bg-elevated)", transformOrigin: "top left" }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {render(items)}
    </motion.div>
  );
}

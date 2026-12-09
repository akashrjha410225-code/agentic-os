"use client";

import React, { useState } from "react";
import { motion } from "framer-motion";
import { Maximize2, Minimize2, Minus, X } from "lucide-react";

interface DesktopWindowProps {
  id: string;
  title: string;
  icon: React.ReactNode;
  isOpen: boolean;
  isMinimized: boolean;
  zIndex: number;
  defaultPos: { x: number; y: number };
  defaultSize: { w: number; h: number };
  onFocus: () => void;
  onMinimize: () => void;
  onClose: () => void;
  children: React.ReactNode;
}

export function DesktopWindow({
  title,
  icon,
  isOpen,
  isMinimized,
  zIndex,
  defaultPos,
  defaultSize,
  onFocus,
  onMinimize,
  onClose,
  children,
}: DesktopWindowProps) {
  const [maximized, setMaximized] = useState(false);

  if (!isOpen || isMinimized) return null;

  return (
    <motion.section
      drag={!maximized}
      dragMomentum={false}
      initial={{ opacity: 0, scale: 0.96, y: 12 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.95 }}
      onMouseDown={onFocus}
      style={{
        zIndex,
        ...(maximized
          ? { top: 48, left: 12, right: 12, bottom: 88, width: "auto", height: "auto" }
          : {
              top: defaultPos.y,
              left: defaultPos.x,
              width: defaultSize.w,
              height: defaultSize.h,
              maxWidth: "calc(100vw - 24px)",
              maxHeight: "calc(100vh - 140px)",
            }),
      }}
      className="oa-glass fixed flex flex-col overflow-hidden"
    >
      {/* Window Titlebar (Deepin / macOS / Pantheon inspired) */}
      <div
        onDoubleClick={() => setMaximized((m) => !m)}
        className="flex h-10 shrink-0 cursor-grab items-center justify-between border-b border-white/10 bg-white/[0.04] px-3.5 active:cursor-grabbing"
      >
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
          <span className="text-[var(--oa-accent)]">{icon}</span>
          <span>{title}</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onMinimize}
            title="Minimize"
            className="flex h-6 w-6 items-center justify-center rounded-full text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setMaximized((m) => !m)}
            title={maximized ? "Restore" : "Maximize"}
            className="flex h-6 w-6 items-center justify-center rounded-full text-slate-400 hover:bg-white/10 hover:text-white"
          >
            {maximized ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Close"
            className="flex h-6 w-6 items-center justify-center rounded-full text-slate-400 hover:bg-rose-500/30 hover:text-rose-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Window Content */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3.5">{children}</div>
    </motion.section>
  );
}

"use client";

import React, { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  AppWindow,
  Bot,
  Calculator,
  Camera,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  LayoutGrid,
  Search,
  SlidersHorizontal,
  Terminal,
  X,
} from "lucide-react";
import { CommandLauncher } from "@/components/CommandLauncher";
import { WindowId } from "@/components/OsDock";
import { SkillItem } from "@/stores/useBrainSocket";
import { InstalledApp } from "@/stores/useSystemData";

interface AppGridOverlayProps {
  open: boolean;
  skills: SkillItem[];
  installedApps: InstalledApp[];
  focusSignal: number;
  onClose: () => void;
  onOpenWindow: (id: WindowId) => void;
  onLaunchNativeExec: (execCmd: string) => void;
  onSubmitPrompt: (text: string, target: string, mode: string) => void;
}

export function AppGridOverlay({
  open,
  skills,
  installedApps,
  focusSignal,
  onClose,
  onOpenWindow,
  onLaunchNativeExec,
  onSubmitPrompt,
}: AppGridOverlayProps) {
  const [appFilter, setAppFilter] = useState("");

  const builtinApps: Array<{ label: string; icon: React.ReactNode; win: WindowId }> = [
    { label: "AI Assistant", icon: <Bot className="h-6 w-6 text-indigo-300" />, win: "agent" },
    { label: "Browser", icon: <Globe className="h-6 w-6 text-cyan-300" />, win: "browser" },
    { label: "Terminal", icon: <Terminal className="h-6 w-6 text-purple-300" />, win: "terminal" },
    { label: "Files & Editor", icon: <FolderOpen className="h-6 w-6 text-amber-300" />, win: "files" },
    { label: "Task Grid", icon: <LayoutGrid className="h-6 w-6 text-sky-300" />, win: "workspace" },
    { label: "System Monitor", icon: <Activity className="h-6 w-6 text-emerald-300" />, win: "monitor" },
    { label: "Camera", icon: <Camera className="h-6 w-6 text-rose-300" />, win: "camera" },
    { label: "Calculator", icon: <Calculator className="h-6 w-6 text-teal-300" />, win: "calculator" },
    { label: "Image Viewer", icon: <ImageIcon className="h-6 w-6 text-pink-300" />, win: "images" },
    { label: "PC Settings", icon: <SlidersHorizontal className="h-6 w-6 text-slate-200" />, win: "settings" },
  ];

  const q = appFilter.trim().toLowerCase();
  const filteredNative = installedApps
    .filter((a) => !q || a.name.toLowerCase().includes(q) || a.category.toLowerCase().includes(q))
    .slice(0, 24);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex flex-col items-center overflow-y-auto bg-black/70 p-6 pt-16 backdrop-blur-xl"
        >
          <button
            type="button"
            onClick={onClose}
            className="fixed right-6 top-14 rounded-full border border-white/15 bg-white/10 p-2 text-slate-200 hover:bg-white/20"
          >
            <X className="h-5 w-5" />
          </button>

          <div className="w-full max-w-2xl">
            <CommandLauncher
              skills={skills}
              focusSignal={focusSignal}
              onSubmit={(t, d, m) => {
                onSubmitPrompt(t, d, m);
                onOpenWindow("agent");
                onClose();
              }}
            />
          </div>

          <div className="mt-6 w-full max-w-4xl">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
              OpenAgentOS Built-In Apps
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {builtinApps.map((app) => (
                <button
                  key={app.label}
                  type="button"
                  onClick={() => {
                    onOpenWindow(app.win);
                    onClose();
                  }}
                  className="oa-glass-subtle flex flex-col items-center justify-center gap-2 p-3.5 transition hover:scale-105 hover:bg-white/10"
                >
                  {app.icon}
                  <span className="text-xs font-medium text-slate-200">{app.label}</span>
                </button>
              ))}
            </div>
          </div>

          {installedApps.length > 0 && (
            <div className="mt-6 w-full max-w-4xl pb-12">
              <div className="mb-2 flex items-center justify-between gap-4">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  All Ubuntu System Applications ({installedApps.length})
                </span>
                <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-1">
                  <Search className="h-3.5 w-3.5 text-slate-400" />
                  <input
                    value={appFilter}
                    onChange={(e) => setAppFilter(e.target.value)}
                    placeholder="Filter apps..."
                    className="w-40 bg-transparent text-xs text-slate-100 focus:outline-none"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
                {filteredNative.map((app) => (
                  <button
                    key={app.name}
                    type="button"
                    onClick={() => {
                      onLaunchNativeExec(app.exec);
                      onClose();
                    }}
                    className="oa-glass-subtle flex flex-col items-center justify-center gap-1.5 p-3 text-center transition hover:scale-105 hover:bg-white/10"
                  >
                    <AppWindow className="h-5 w-5 text-slate-300" />
                    <span className="line-clamp-1 text-xs font-medium text-slate-200">
                      {app.name}
                    </span>
                    <span className="text-[10px] text-slate-400">{app.category}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

"use client";

import React from "react";
import { motion } from "framer-motion";
import {
  Activity,
  Bot,
  Calculator,
  Camera,
  FolderOpen,
  Globe,
  Grid,
  Image as ImageIcon,
  LayoutGrid,
  SlidersHorizontal,
  Terminal,
} from "lucide-react";
import { VoiceOrb } from "@/components/VoiceOrb";
import { ListenerState } from "@/stores/useBrainSocket";

export type WindowId =
  | "agent"
  | "workspace"
  | "files"
  | "monitor"
  | "browser"
  | "terminal"
  | "camera"
  | "calculator"
  | "images"
  | "settings";

interface OsDockProps {
  openWindows: Record<WindowId, boolean>;
  listenerState: ListenerState;
  audioRms: number;
  isSpeaking: boolean;
  onToggleWindow: (id: WindowId) => void;
  onCycleVoice: () => void;
  onToggleActivities: () => void;
}

export function OsDock({
  openWindows,
  listenerState,
  audioRms,
  isSpeaking,
  onToggleWindow,
  onCycleVoice,
  onToggleActivities,
}: OsDockProps) {
  const dockItems: Array<{
    id: string;
    label: string;
    icon: React.ReactNode;
    active?: boolean;
    onClick: () => void;
  }> = [
    {
      id: "activities",
      label: "Apps & Launcher",
      icon: <Grid className="h-5 w-5 text-slate-100" />,
      onClick: onToggleActivities,
    },
    {
      id: "agent",
      label: "AI Assistant",
      icon: <Bot className="h-5 w-5 text-indigo-300" />,
      active: openWindows.agent,
      onClick: () => onToggleWindow("agent"),
    },
    {
      id: "browser",
      label: "Browser",
      icon: <Globe className="h-5 w-5 text-cyan-300" />,
      active: openWindows.browser,
      onClick: () => onToggleWindow("browser"),
    },
    {
      id: "terminal",
      label: "Terminal",
      icon: <Terminal className="h-5 w-5 text-purple-300" />,
      active: openWindows.terminal,
      onClick: () => onToggleWindow("terminal"),
    },
    {
      id: "files",
      label: "Files & Editor",
      icon: <FolderOpen className="h-5 w-5 text-amber-300" />,
      active: openWindows.files,
      onClick: () => onToggleWindow("files"),
    },
    {
      id: "workspace",
      label: "Task Grid",
      icon: <LayoutGrid className="h-5 w-5 text-sky-300" />,
      active: openWindows.workspace,
      onClick: () => onToggleWindow("workspace"),
    },
    {
      id: "monitor",
      label: "System Monitor",
      icon: <Activity className="h-5 w-5 text-emerald-300" />,
      active: openWindows.monitor,
      onClick: () => onToggleWindow("monitor"),
    },
    {
      id: "camera",
      label: "Camera",
      icon: <Camera className="h-5 w-5 text-rose-300" />,
      active: openWindows.camera,
      onClick: () => onToggleWindow("camera"),
    },
    {
      id: "calculator",
      label: "Calculator",
      icon: <Calculator className="h-5 w-5 text-teal-300" />,
      active: openWindows.calculator,
      onClick: () => onToggleWindow("calculator"),
    },
    {
      id: "images",
      label: "Image Viewer",
      icon: <ImageIcon className="h-5 w-5 text-pink-300" />,
      active: openWindows.images,
      onClick: () => onToggleWindow("images"),
    },
    {
      id: "settings",
      label: "PC Settings",
      icon: <SlidersHorizontal className="h-5 w-5 text-slate-200" />,
      active: openWindows.settings,
      onClick: () => onToggleWindow("settings"),
    },
  ];

  return (
    <div className="fixed bottom-3 left-1/2 z-40 -translate-x-1/2">
      <div className="oa-glass flex items-center gap-2 px-3.5 py-2">
        {dockItems.map((item) => (
          <motion.button
            key={item.id}
            type="button"
            whileHover={{ scale: 1.18, y: -4 }}
            whileTap={{ scale: 0.95 }}
            onClick={item.onClick}
            title={item.label}
            className="group relative flex h-11 w-11 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.06] transition hover:bg-white/[0.14]"
          >
            {item.icon}
            {item.active && (
              <span className="absolute -bottom-1 h-1 w-3 rounded-full bg-[var(--oa-accent)]" />
            )}
          </motion.button>
        ))}

        <span className="mx-1 h-7 w-px bg-white/15" />

        <VoiceOrb
          state={listenerState}
          rms={audioRms}
          isSpeaking={isSpeaking}
          onCycle={onCycleVoice}
          compact
        />
      </div>
    </div>
  );
}

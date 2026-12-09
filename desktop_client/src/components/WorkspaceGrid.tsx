"use client";

import React from "react";
import { motion } from "framer-motion";
import { Activity, CheckCircle2, Cpu, OctagonX, Terminal } from "lucide-react";
import { AgentTaskCard } from "@/stores/useBrainSocket";
import { useTheme } from "@/theme/ThemeProvider";

interface WorkspaceGridProps {
  tasks: AgentTaskCard[];
  onPanic: () => void;
}

export function WorkspaceGrid({ tasks, onPanic }: WorkspaceGridProps) {
  const { settings } = useTheme();
  const pad = settings.density === "compact" ? "p-3" : "p-4";

  if (tasks.length === 0) {
    return (
      <div className="oa-glass-subtle flex flex-col items-center justify-center py-10 text-center">
        <Cpu className="mb-2 h-6 w-6 text-[var(--oa-accent)] opacity-75" />
        <p className="text-sm font-medium text-slate-200">Workspace Grid Idle</p>
        <p className="mt-1 text-xs text-slate-400">
          Multi-step Deep Loop tasks auto-tile here in real time.
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
      {tasks.slice(0, 6).map((task) => {
        const isRunning = task.status === "running" || task.status === "completing";
        return (
          <motion.div
            key={task.task_id}
            layout
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            className={`oa-glass-subtle flex flex-col justify-between gap-2.5 ${pad}`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-slate-400">
                  {isRunning ? (
                    <Activity className="h-3.5 w-3.5 animate-pulse text-[var(--oa-accent)]" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                  )}
                  <span>{task.status}</span>
                  {task.loop_used && <span>• {task.loop_used}</span>}
                </div>
                <p className="mt-1 line-clamp-2 text-sm font-medium text-slate-100">
                  {task.prompt || task.task_id}
                </p>
              </div>

              {isRunning && (
                <button
                  type="button"
                  onClick={onPanic}
                  title="Stop active tasks"
                  className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
                >
                  <OctagonX className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {(task.detail || task.result) && (
              <div className="rounded-lg bg-black/30 p-2 font-mono text-[11px] text-slate-300">
                <div className="flex items-center gap-1 text-slate-400">
                  <Terminal className="h-3 w-3" />
                  <span>{task.step_count ? `Step ${task.step_count}` : "Output"}</span>
                </div>
                <p className="mt-1 line-clamp-3 whitespace-pre-wrap">
                  {task.detail || task.result}
                </p>
              </div>
            )}
          </motion.div>
        );
      })}
    </div>
  );
}

"use client";

import React from "react";
import { motion } from "framer-motion";
import { Mic, MicOff, Radio } from "lucide-react";
import { ListenerState } from "@/stores/useBrainSocket";
import { useTheme } from "@/theme/ThemeProvider";

interface VoiceOrbProps {
  state: ListenerState;
  rms: number;
  isSpeaking: boolean;
  onCycle: (target?: ListenerState) => void;
  compact?: boolean;
}

export function VoiceOrb({ state, rms, isSpeaking, onCycle, compact = false }: VoiceOrbProps) {
  const { activeTheme, settings } = useTheme();
  const [c1, c2, c3] = activeTheme.tokens.orbGradient;
  const scale = state === "OFF" ? 1 : 1 + Math.min(0.42, rms * 0.65);
  const glowSpread = settings.themeId === "neon_pulse" ? 18 + rms * 38 : 10 + rms * 22;

  const stateLabel =
    state === "LIVE" ? (isSpeaking ? "Speaking" : "Listening") : state === "STANDBY" ? "Wake-word" : "Muted";

  const Icon = state === "OFF" ? MicOff : state === "STANDBY" ? Radio : Mic;

  return (
    <div className="flex items-center gap-3">
      <button
        type="button"
        onClick={() => onCycle()}
        title="Click to cycle listener: OFF -> STANDBY -> LIVE"
        className="group relative flex items-center gap-3 focus:outline-none"
      >
        <div className="relative flex items-center justify-center">
          {state !== "OFF" && (
            <motion.div
              animate={{
                scale: [1, scale * 1.15, 1],
                opacity: state === "LIVE" ? [0.45, 0.8, 0.45] : [0.2, 0.38, 0.2],
              }}
              transition={{ duration: state === "LIVE" ? 1.4 : 2.8, repeat: Infinity, ease: "easeInOut" }}
              style={{
                background: `radial-gradient(circle, ${c1}, ${c2}, ${c3})`,
                boxShadow: `0 0 ${glowSpread}px ${activeTheme.tokens.accentGlow}`,
              }}
              className={`absolute rounded-full blur-md ${compact ? "h-10 w-10" : "h-14 w-14"}`}
            />
          )}

          <motion.div
            animate={{ scale }}
            transition={{ type: "spring", stiffness: 320, damping: 20 }}
            style={{
              background:
                state === "OFF"
                  ? "rgba(71, 85, 105, 0.4)"
                  : `linear-gradient(135deg, ${c1}, ${c2}, ${c3})`,
            }}
            className={`relative flex items-center justify-center rounded-full border border-white/20 text-white shadow-lg ${
              compact ? "h-9 w-9" : "h-12 w-12"
            }`}
          >
            <Icon className={compact ? "h-4 w-4" : "h-5 w-5"} />
          </motion.div>
        </div>

        {!compact && (
          <div className="text-left">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-200">{state}</div>
            <div className="text-[11px] text-slate-400">{stateLabel}</div>
            {state !== "OFF" && (
              <div className="mt-1 h-1 w-16 overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-emerald-400 transition-all duration-75"
                  style={{ width: `${Math.min(100, Math.round(rms * 100))}%` }}
                />
              </div>
            )}
          </div>
        )}
      </button>

      {!compact && (
        <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/25 p-0.5">
          {(["OFF", "STANDBY", "LIVE"] as ListenerState[]).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => onCycle(mode)}
              className={`rounded-md px-2 py-0.5 text-[10px] font-semibold transition ${
                state === mode
                  ? mode === "LIVE"
                    ? "bg-emerald-500/30 text-emerald-200"
                    : "bg-[var(--oa-accent)]/35 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {mode}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

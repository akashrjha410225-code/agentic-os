"use client";

import React, { useEffect, useState } from "react";
import { Battery, Cpu, Grid, Laptop, OctagonAlert, Smartphone, Wifi, WifiOff } from "lucide-react";
import { SettingsModal } from "@/components/SettingsModal";
import { ConnectedDevice, ListenerState } from "@/stores/useBrainSocket";
import { TelemetryData } from "@/stores/useSystemData";

interface TopPanelProps {
  connected: boolean;
  listenerState: ListenerState;
  audioRms: number;
  telemetry: TelemetryData | null;
  devices: ConnectedDevice[];
  brainUrl: string;
  token: string;
  onToggleActivities: () => void;
  onCycleVoice: () => void;
  onPanic: () => void;
  onSaveConnection: (url: string, tok: string) => void;
}

export function TopPanel({
  connected,
  listenerState,
  audioRms,
  telemetry,
  devices,
  brainUrl,
  token,
  onToggleActivities,
  onCycleVoice,
  onPanic,
  onSaveConnection,
}: TopPanelProps) {
  const [clock, setClock] = useState("");

  useEffect(() => {
    const update = () => {
      const now = new Date();
      setClock(
        now.toLocaleString(undefined, {
          weekday: "short",
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })
      );
    };
    update();
    const id = setInterval(update, 15000);
    return () => clearInterval(id);
  }, []);

  return (
    <header className="fixed left-0 right-0 top-0 z-40 flex h-10 items-center justify-between border-b border-white/10 bg-black/45 px-3 backdrop-blur-xl">
      {/* Left: Activities / App Grid */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleActivities}
          className="flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold text-slate-100 hover:bg-white/10"
        >
          <Grid className="h-3.5 w-3.5 text-[var(--oa-accent)]" />
          <span>Activities</span>
        </button>
        <span className="hidden text-xs text-slate-400 sm:inline">OpenAgentOS</span>
      </div>

      {/* Center: Clock + Live Voice Pill */}
      <div className="flex items-center gap-3">
        <span className="text-xs font-medium text-slate-200">{clock}</span>
        <button
          type="button"
          onClick={onCycleVoice}
          className={`flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition ${
            listenerState === "LIVE"
              ? "border-emerald-400/50 bg-emerald-500/20 text-emerald-200"
              : listenerState === "STANDBY"
              ? "border-indigo-400/40 bg-indigo-500/20 text-indigo-200"
              : "border-white/15 bg-white/5 text-slate-400"
          }`}
          title="Click to cycle listener: OFF -> STANDBY -> LIVE"
        >
          <span
            className="h-2 w-2 rounded-full bg-current transition-transform"
            style={{ transform: `scale(${1 + audioRms * 0.8})` }}
          />
          <span>{listenerState}</span>
        </button>
      </div>

      {/* Right: Telemetry, Devices, Panic & Settings */}
      <div className="flex items-center gap-2">
        {telemetry && (
          <div className="hidden items-center gap-2.5 rounded-lg bg-white/5 px-2.5 py-1 text-[11px] text-slate-300 md:flex">
            <span className="flex items-center gap-1">
              <Cpu className="h-3 w-3 text-[var(--oa-accent)]" />
              {telemetry.cpu_percent.toFixed(0)}%
            </span>
            <span>RAM {telemetry.ram_percent.toFixed(0)}%</span>
            {telemetry.battery_percent !== null && (
              <span className="flex items-center gap-1">
                <Battery className="h-3 w-3 text-emerald-400" />
                {telemetry.battery_percent.toFixed(0)}%
              </span>
            )}
          </div>
        )}

        <div className="hidden items-center gap-1.5 text-[11px] text-slate-300 sm:flex">
          {connected ? (
            <Wifi className="h-3.5 w-3.5 text-emerald-400" />
          ) : (
            <WifiOff className="h-3.5 w-3.5 text-rose-400" />
          )}
          <Laptop className="h-3.5 w-3.5" />
          <span>{devices.filter((d) => d.device_type === "laptop").length || 1}</span>
          <Smartphone className="h-3.5 w-3.5" />
          <span>{devices.filter((d) => d.device_type === "android").length}</span>
        </div>

        <button
          type="button"
          onClick={onPanic}
          title="Panic Kill Switch (Ctrl+Alt+Esc)"
          className="flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25"
        >
          <OctagonAlert className="h-3.5 w-3.5" />
          <span className="hidden lg:inline">STOP</span>
        </button>

        <SettingsModal
          brainUrl={brainUrl}
          token={token}
          onSaveConnection={onSaveConnection}
        />
      </div>
    </header>
  );
}

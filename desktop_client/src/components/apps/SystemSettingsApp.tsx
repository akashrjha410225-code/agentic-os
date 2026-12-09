"use client";

import React, { useEffect, useState } from "react";
import { AlertCircle, BatteryCharging, Cpu, Monitor, Network, RefreshCw, Volume2, VolumeX } from "lucide-react";
import { ListenerState } from "@/stores/useBrainSocket";
import { THEME_PRESETS, ThemeId } from "@/theme/presets";
import { useTheme } from "@/theme/ThemeProvider";

interface SystemControlsData {
  volume: number;
  muted: boolean;
  audio_sink?: string;
  audio_source?: string;
  brightness: number;
  display_session?: string;
  network_interfaces: string[];
  active_connections?: string[];
  power_profile: string;
  battery?: { present: boolean; percent?: number; status?: string };
  hardware?: {
    hostname?: string;
    distro?: string;
    kernel?: string;
    arch?: string;
    cpu?: string;
    cpu_cores?: number;
    ram_total_gb?: number;
    ram_available_gb?: number;
    disk_total_gb?: number;
    disk_free_gb?: number;
    cameras?: string[];
  };
  os_components: Record<string, unknown>;
}

interface SystemSettingsAppProps {
  brainUrl: string;
  token: string;
  listenerState: ListenerState;
  onSetListener: (st: ListenerState) => void;
}

export function SystemSettingsApp({
  brainUrl,
  token,
  listenerState,
  onSetListener,
}: SystemSettingsAppProps) {
  const { settings, updateSettings } = useTheme();
  const [tab, setTab] = useState<"sound" | "display" | "network" | "system">("sound");
  const [controls, setControls] = useState<SystemControlsData | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [volume, setVolume] = useState(50);
  const [muted, setMuted] = useState(false);
  const [brightness, setBrightness] = useState(80);
  const [powerProfile, setPowerProfile] = useState("balanced");

  const loadControls = async () => {
    setLoading(true);
    setLoadError("");
    try {
      const res = await fetch(`${brainUrl}/api/system/controls`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        setLoadError(`Brain returned HTTP ${res.status}. Restart ./scripts/dev_up.sh if you recently updated.`);
        return;
      }
      const d: SystemControlsData = await res.json();
      setControls(d);
      setVolume(d.volume);
      setMuted(d.muted);
      setBrightness(d.brightness);
      setPowerProfile(d.power_profile || "balanced");
    } catch (err) {
      setLoadError(`Cannot reach Brain (${String(err)})`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadControls();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changeVolume = async (pct: number) => {
    setVolume(pct);
    await fetch(`${brainUrl}/api/system/volume`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ percent: pct }),
    });
  };

  const toggleMute = async () => {
    const next = !muted;
    setMuted(next);
    await fetch(`${brainUrl}/api/system/mute`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ muted: next }),
    });
  };

  const changeBrightness = async (pct: number) => {
    setBrightness(pct);
    await fetch(`${brainUrl}/api/system/brightness`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ percent: pct }),
    });
  };

  const changePowerProfile = async (profile: string) => {
    setPowerProfile(profile);
    await fetch(`${brainUrl}/api/system/power-profile`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ profile }),
    });
  };

  const tabs = [
    { id: "sound" as const, label: "Sound & Voice", icon: <Volume2 className="h-3.5 w-3.5" /> },
    { id: "display" as const, label: "Display & Theme", icon: <Monitor className="h-3.5 w-3.5" /> },
    { id: "network" as const, label: "Network & Power", icon: <Network className="h-3.5 w-3.5" /> },
    { id: "system" as const, label: "OS & Hardware", icon: <Cpu className="h-3.5 w-3.5" /> },
  ];

  const hw = controls?.hardware;

  return (
    <div className="flex h-full flex-col gap-3 sm:flex-row">
      <aside className="flex shrink-0 gap-1 sm:w-44 sm:flex-col">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-medium transition ${
              tab === t.id
                ? "bg-[var(--oa-accent)]/30 text-white"
                : "text-slate-300 hover:bg-white/10"
            }`}
          >
            {t.icon}
            <span>{t.label}</span>
          </button>
        ))}
        <button
          type="button"
          onClick={() => void loadControls()}
          className="mt-auto hidden items-center gap-1.5 rounded-xl border border-white/10 px-3 py-1.5 text-[11px] text-slate-300 hover:bg-white/10 sm:flex"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          <span>{loading ? "Refreshing..." : "Refresh"}</span>
        </button>
      </aside>

      <div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-white/10 bg-black/25 p-4 text-xs">
        {loadError && (
          <div className="mb-3 flex items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-500/15 px-3 py-2 text-[11px] text-amber-200">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{loadError}</span>
          </div>
        )}

        {tab === "sound" && (
          <div className="space-y-4">
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-semibold text-slate-200">Master Output Volume</span>
                <span className="font-mono text-slate-400">{muted ? "MUTED" : `${volume}%`}</span>
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => void toggleMute()}
                  className="rounded-lg border border-white/10 bg-white/5 p-2 hover:bg-white/10"
                >
                  {muted ? <VolumeX className="h-4 w-4 text-rose-300" /> : <Volume2 className="h-4 w-4 text-emerald-300" />}
                </button>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={volume}
                  onChange={(e) => void changeVolume(Number(e.target.value))}
                  className="w-full accent-[var(--oa-accent)]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="rounded-lg border border-white/10 bg-white/5 p-2.5">
                <div className="text-[10px] uppercase text-slate-400">Default Output Sink</div>
                <div className="mt-0.5 truncate font-mono text-[11px] text-slate-200">{controls?.audio_sink || "—"}</div>
              </div>
              <div className="rounded-lg border border-white/10 bg-white/5 p-2.5">
                <div className="text-[10px] uppercase text-slate-400">Default Microphone</div>
                <div className="mt-0.5 truncate font-mono text-[11px] text-slate-200">{controls?.audio_source || "—"}</div>
              </div>
            </div>

            <div>
              <div className="mb-1.5 font-semibold text-slate-200">Voice Listener Mode</div>
              <div className="flex gap-2">
                {(["OFF", "STANDBY", "LIVE"] as ListenerState[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => onSetListener(m)}
                    className={`rounded-lg border px-3 py-1.5 font-semibold ${
                      listenerState === m
                        ? "border-[var(--oa-accent)] bg-[var(--oa-accent)]/25 text-white"
                        : "border-white/10 bg-white/5 text-slate-300"
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === "display" && (
          <div className="space-y-4">
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-semibold text-slate-200">Screen Brightness</span>
                <span className="font-mono text-slate-400">{brightness}%</span>
              </div>
              <input
                type="range"
                min={5}
                max={100}
                value={brightness}
                onChange={(e) => void changeBrightness(Number(e.target.value))}
                className="w-full accent-[var(--oa-accent)]"
              />
            </div>

            <div className="rounded-lg border border-white/10 bg-white/5 px-3 py-2">
              <span className="text-slate-400">Display Session: </span>
              <span className="font-mono text-emerald-300">{controls?.display_session || "wayland"}</span>
            </div>

            <div>
              <div className="mb-1.5 font-semibold text-slate-200">Desktop Theme</div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(Object.keys(THEME_PRESETS) as ThemeId[]).map((tid) => (
                  <button
                    key={tid}
                    type="button"
                    onClick={() => updateSettings({ themeId: tid })}
                    className={`rounded-xl border p-2.5 text-left ${
                      settings.themeId === tid
                        ? "border-[var(--oa-accent)] bg-white/10 text-white"
                        : "border-white/10 bg-white/5 text-slate-300"
                    }`}
                  >
                    {THEME_PRESETS[tid].name}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="font-semibold text-slate-200">Window Blur (lower = faster)</span>
                <span className="font-mono text-slate-400">{settings.blurIntensity}px</span>
              </div>
              <input
                type="range"
                min={0}
                max={20}
                value={settings.blurIntensity}
                onChange={(e) => updateSettings({ blurIntensity: Number(e.target.value) })}
                className="w-full accent-[var(--oa-accent)]"
              />
            </div>
          </div>
        )}

        {tab === "network" && (
          <div className="space-y-4">
            {controls?.battery?.present && (
              <div className="flex items-center justify-between rounded-lg border border-white/10 bg-white/5 px-3 py-2">
                <div className="flex items-center gap-2 font-semibold text-slate-200">
                  <BatteryCharging className="h-4 w-4 text-emerald-300" />
                  <span>Battery</span>
                </div>
                <span className="font-mono text-emerald-300">
                  {controls.battery.percent}% ({controls.battery.status})
                </span>
              </div>
            )}

            <div>
              <div className="mb-1.5 font-semibold text-slate-200">Power Profile</div>
              <div className="flex flex-wrap gap-2">
                {["power-saver", "balanced", "performance"].map((prof) => (
                  <button
                    key={prof}
                    type="button"
                    onClick={() => void changePowerProfile(prof)}
                    className={`rounded-lg border px-3 py-1.5 font-mono text-[11px] ${
                      powerProfile === prof
                        ? "border-[var(--oa-accent)] bg-[var(--oa-accent)]/25 text-white"
                        : "border-white/10 bg-white/5 text-slate-300"
                    }`}
                  >
                    {prof}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1 font-semibold text-slate-200">Active Connections</div>
              <div className="space-y-1">
                {(controls?.active_connections || []).length === 0 ? (
                  <div className="text-slate-400">No active NetworkManager connections reported.</div>
                ) : (
                  (controls?.active_connections || []).map((conn) => (
                    <div key={conn} className="rounded-lg bg-white/5 px-3 py-1.5 font-mono text-[11px] text-emerald-300">
                      {conn}
                    </div>
                  ))
                )}
              </div>
            </div>

            <div>
              <div className="mb-1 font-semibold text-slate-200">Network Interfaces</div>
              <div className="space-y-1">
                {(controls?.network_interfaces || []).length === 0 ? (
                  <div className="text-slate-400">No network interfaces reported.</div>
                ) : (
                  (controls?.network_interfaces || []).map((iface) => (
                    <div key={iface} className="rounded-lg bg-white/5 px-3 py-1.5 font-mono text-[11px] text-slate-300">
                      {iface}
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {tab === "system" && (
          <div className="space-y-3">
            {hw && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="rounded-lg border border-white/10 bg-white/5 p-2.5">
                  <div className="text-[10px] uppercase text-slate-400">OS & Kernel</div>
                  <div className="font-semibold text-slate-100">{hw.distro}</div>
                  <div className="font-mono text-[11px] text-slate-300">{hw.kernel} ({hw.arch})</div>
                </div>
                <div className="rounded-lg border border-white/10 bg-white/5 p-2.5">
                  <div className="text-[10px] uppercase text-slate-400">Processor</div>
                  <div className="font-semibold text-slate-100">{hw.cpu}</div>
                  <div className="font-mono text-[11px] text-slate-300">{hw.cpu_cores} logical cores</div>
                </div>
                <div className="rounded-lg border border-white/10 bg-white/5 p-2.5">
                  <div className="text-[10px] uppercase text-slate-400">Memory & Storage</div>
                  <div className="font-mono text-[11px] text-slate-200">RAM: {hw.ram_available_gb} / {hw.ram_total_gb} GiB free</div>
                  <div className="font-mono text-[11px] text-slate-300">Disk: {hw.disk_free_gb} / {hw.disk_total_gb} GiB free</div>
                </div>
                <div className="rounded-lg border border-white/10 bg-white/5 p-2.5">
                  <div className="text-[10px] uppercase text-slate-400">Host & Cameras</div>
                  <div className="font-mono text-[11px] text-slate-200">Host: {hw.hostname}</div>
                  <div className="font-mono text-[11px] text-slate-300">
                    Video: {hw.cameras?.length ? hw.cameras.join(", ") : "none"}
                  </div>
                </div>
              </div>
            )}

            <div className="font-semibold text-slate-200">Linux OS Components</div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {Object.entries(controls?.os_components || {}).map(([k, v]) => (
                <div key={k} className="rounded-lg border border-white/10 bg-black/40 px-2.5 py-2">
                  <div className="text-[10px] font-semibold uppercase text-cyan-300">{k.replace(/_/g, " ")}</div>
                  <div className="mt-0.5 break-words font-mono text-[11px] text-slate-300">
                    {typeof v === "string" ? v : JSON.stringify(v)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Bluetooth, BellOff, Gauge, Lock, LogOut, Moon, Mic, MicOff, Power, Radio, RotateCw, Settings, Sun, Volume2, VolumeX, Wifi, Zap } from "lucide-react";
import { api } from "@/os/api";
import { useBrain } from "@/os/brain";
import { toast } from "@/os/toast";
import { useUi } from "@/os/ui";
import { useWm } from "@/os/wm";
import { currentMode, setThemeMode } from "@/theme/mode";
import { useAppearance } from "@/os/appearance";
import { usePanelOffset } from "./panelPos";

function Slider({ icon, value, onChange, label, disabled, onIcon, iconLabel }: { icon: React.ReactNode; value: number; onChange: (v: number) => void; label: string; disabled?: boolean; onIcon?: () => void; iconLabel?: string }) {
  return (
    <div className={`flex items-center gap-3 ${disabled ? "opacity-50" : ""}`}>
      {onIcon
        ? <button type="button" onClick={onIcon} disabled={disabled} aria-label={iconLabel} title={iconLabel} className="-m-1 w-7 rounded-lg p-1 text-[var(--oa-text-secondary)] hover:bg-[var(--oa-hover)] hover:text-[var(--oa-text-primary)] disabled:cursor-not-allowed">{icon}</button>
        : <span className="w-5 text-[var(--oa-text-secondary)]">{icon}</span>}
      <input type="range" min={0} max={100} value={value} aria-label={label} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}
        className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-[var(--oa-hover)] accent-[var(--oa-accent)] disabled:cursor-not-allowed" />
      <span className="w-8 text-right text-xs tabular-nums text-[var(--oa-text-secondary)]">{disabled ? "\u2013" : `${value}`}</span>
    </div>
  );
}

function Tile({ icon, label, sub, on, onClick, disabled }: { icon: React.ReactNode; label: string; sub?: string; on?: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button onClick={onClick} aria-pressed={on} disabled={disabled} title={disabled ? sub : undefined} className={`flex items-center gap-2.5 rounded-2xl px-3 py-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${on ? "bg-[var(--oa-accent)] text-white" : "bg-[var(--oa-hover)] hover:brightness-110"}`}>
      {icon}
      <span className="min-w-0"><span className="block truncate text-[13px] font-medium">{label}</span>{sub && <span className="block truncate text-[11px] opacity-70">{sub}</span>}</span>
    </button>
  );
}

export function QuickSettings() {
  const pp = usePanelOffset();
  const themeId = useAppearance((s2) => s2.a.theme.id);
  void themeId;
  const isLight = currentMode() === "light";
  const open = useUi((s) => s.popover === "quick");
  const { dnd, setDnd, lock, setPopover } = useUi();
  const wm = useWm();
  const { listenerState, cycleListenerState, connected } = useBrain();
  const [vol, setVol] = useState(50);
  const [muted, setMuted] = useState(false);
  const [bright, setBright] = useState(60);
  const [net, setNet] = useState<any>(null);
  const [bt, setBt] = useState<any>(null);
  const [power, setPower] = useState<any>(null);
  const [hasBright, setHasBright] = useState(true);
  const [hasAudio, setHasAudio] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    const [a, d, n, b, p] = await Promise.allSettled([api.get("/api/os/audio"), api.get("/api/os/display"), api.get("/api/os/network"), api.get("/api/os/bluetooth"), api.get("/api/os/power")]);
    if (a.status === "fulfilled") { setHasAudio(a.value.available !== false && !!a.value.output); if (a.value.output) { setVol(Math.round(a.value.output.volume ?? 0)); setMuted(!!a.value.output.muted); } }
    if (d.status === "fulfilled") { setHasBright(d.value.available !== false && d.value.brightness_percent != null); setBright(Math.round(d.value.brightness_percent ?? 60)); }
    if (n.status === "fulfilled") setNet(n.value);
    if (b.status === "fulfilled") setBt(b.value);
    if (p.status === "fulfilled") setPower(p.value);
    setLoadFailed([a, d, n, b, p].every((r) => r.status === "rejected"));
    setLoaded(true);
  }, []);
  useEffect(() => { if (open) { setLoaded(false); load(); } }, [open, load]);

  const debounced = React.useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const later = (k: string, fn: () => void) => { clearTimeout(debounced.current[k]); debounced.current[k] = setTimeout(fn, 150); };

  if (!open) return null;
  const active = net?.active?.find((a: any) => a.type?.includes("wireless") || a.type === "wifi") ?? net?.active?.[0];
  const profiles: string[] = power?.profiles ?? [];
  const wifiSub = !loaded ? "Checking\u2026" : net?.available === false || !net ? "Unavailable" : !net.wifi_enabled ? "Off" : active?.name ?? "Not connected";
  const btSub = !loaded ? "Checking\u2026" : bt?.available === false || !bt ? "Unavailable" : bt.powered ? `${bt.devices?.filter((d: any) => d.connected).length ?? 0} connected` : "Off";
  const setVolume = (v: number) => { setVol(v); later("vol", () => api.post("/api/os/audio/volume", { target: "output", percent: v }).catch((e) => toast("Volume", e.message || "Could not change the volume.", "error"))); };
  const toggleMute = () => { const m = !muted; setMuted(m); api.post("/api/os/audio/mute", { target: "output", muted: m }).catch((e) => { setMuted(!m); toast("Volume", e.message || "Could not change mute.", "error"); }); };
  const setBrightness = (v: number) => { setBright(v); later("br", () => api.post("/api/os/display/brightness", { percent: v }).catch((e) => toast("Brightness", e.message || "Could not change the brightness.", "error"))); };

  return (
    <div data-popover role="dialog" aria-label="Quick settings" className="oa-glass oa-pop fixed right-3 z-[8800] w-[360px] max-w-[calc(100vw-24px)] space-y-3 p-4" style={pp.style}>
      <div className="grid grid-cols-2 gap-2">
        <Tile on={!!net?.wifi_enabled} disabled={!loaded || !net || net.available === false} icon={<Wifi className="h-5 w-5" />} label="Wi-Fi" sub={wifiSub}
          onClick={async () => { try { await api.post("/api/os/network/wifi/toggle", { enabled: !net?.wifi_enabled }); load(); } catch (e: any) { toast("Wi-Fi", e.message, "error"); } }} />
        <Tile on={!!bt?.powered} disabled={!loaded || !bt || bt.available === false} icon={<Bluetooth className="h-5 w-5" />} label="Bluetooth" sub={btSub}
          onClick={async () => { try { await api.post("/api/os/bluetooth/power", { on: !bt?.powered }); load(); } catch (e: any) { toast("Bluetooth", e.message, "error"); } }} />
        <Tile on={dnd} icon={<BellOff className="h-5 w-5" />} label="Do Not Disturb" sub={dnd ? "On" : "Off"} onClick={() => setDnd(!dnd)} />
        <Tile on={isLight} icon={isLight ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />} label="Light theme" sub={isLight ? "On" : "Off"} onClick={() => setThemeMode(isLight ? "dark" : "light")} />
        <Tile on={listenerState !== "OFF"} icon={listenerState === "OFF" ? <MicOff className="h-5 w-5" /> : listenerState === "LIVE" ? <Mic className="h-5 w-5" /> : <Radio className="h-5 w-5" />}
          label="Voice agent" sub={connected ? (listenerState === "LIVE" ? "Listening" : listenerState === "STANDBY" ? "Wake-word" : "Off") : "Brain offline"} onClick={() => cycleListenerState()} />
      </div>
      <div className="space-y-3 rounded-2xl bg-[var(--oa-hover)] p-3">
        <Slider icon={muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />} label={hasAudio ? "Volume" : "Volume (no audio device found)"} value={vol} disabled={!loaded || !hasAudio} onChange={setVolume}
          onIcon={toggleMute} iconLabel={muted ? "Unmute" : "Mute"} />
        {loaded && !hasAudio && !loadFailed && <p className="-mt-1 pl-9 text-[11px] text-[var(--oa-text-secondary)]">No audio output device found.</p>}
        {(hasBright || !loaded) && <Slider icon={<Sun className="h-4 w-4" />} label="Brightness" value={bright} disabled={!loaded} onChange={setBrightness} />}
        {loadFailed && <p className="text-xs text-[var(--oa-text-secondary)]">Could not reach the brain, so these controls are unavailable. Check the connection in Settings.</p>}
      </div>
      {profiles.length > 0 && (
        <div className="flex items-center gap-2 rounded-2xl bg-[var(--oa-hover)] p-2">
          <Gauge className="ml-2 h-4 w-4 shrink-0 text-[var(--oa-text-secondary)]" aria-label="Power mode" />
          {profiles.map((p) => (
            <button key={p} onClick={async () => { await api.post("/api/os/power/profile", { profile: p }).catch((e) => toast("Power", e.message, "error")); load(); }}
              aria-pressed={power?.profile === p}
              className={`flex-1 whitespace-nowrap rounded-xl px-2 py-1.5 text-xs ${power?.profile === p ? "bg-[var(--oa-accent)] text-white" : "hover:bg-[var(--oa-hover)]"}`}>{(p.charAt(0).toUpperCase() + p.slice(1)).replace(/-/g, " ")}</button>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <button className="oa-btn flex flex-1 items-center justify-center gap-1.5 py-2" onClick={() => { setPopover(null); wm.open("settings"); }}><Settings className="h-4 w-4" /> Settings</button>
        <button className="oa-btn flex flex-1 items-center justify-center gap-1.5 py-2" onClick={() => lock()}><Lock className="h-4 w-4" /> Lock</button>
      </div>
    </div>
  );
}

export function PowerMenu() {
  const pp2 = usePanelOffset();
  const open = useUi((s) => s.popover === "power");
  const { lock, setPopover } = useUi();
  const [confirm, setConfirm] = useState<null | "reboot" | "poweroff" | "suspend" | "logout">(null);
  if (!open) return null;
  const run = async (action: string) => {
    try {
      const r = await api.post("/api/os/power/action", { action, confirm: true });
      const names: Record<string, string> = { reboot: "Restart", poweroff: "Power off", suspend: "Suspend", logout: "Log out" };
      toast("Power", r?.message ?? `${names[action] ?? action} requested. Approve it in the approval dialog to continue.`, "info");
    } catch (e: any) {
      toast("Power action blocked", e.message, "warning");
    }
    setConfirm(null);
    setPopover(null);
  };
  const Row = ({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick: () => void }) => (
    <button role="menuitem" className="oa-menu-item py-2" onClick={onClick}>{icon}{label}</button>
  );
  return (
    <div data-popover role="menu" aria-label="Power" className="oa-menu oa-pop fixed right-3 z-[8800] w-60" style={pp2.style}>
      {confirm ? (
        <div className="space-y-3 p-3">
          <p className="text-sm">{confirm === "logout" ? "Log out of this session?" : `${confirm === "reboot" ? "Restart" : confirm === "poweroff" ? "Power off" : "Suspend"} this computer?`} This needs your approval and is audited.</p>
          <div className="flex gap-2"><button className="oa-btn flex-1" onClick={() => setConfirm(null)}>Cancel</button><button className="oa-btn oa-btn-primary flex-1" onClick={() => run(confirm)}>Confirm</button></div>
        </div>
      ) : (
        <>
          <Row icon={<Lock className="h-4 w-4" />} label="Lock screen" onClick={() => lock()} />
          <Row icon={<Moon className="h-4 w-4" />} label="Suspend…" onClick={() => setConfirm("suspend")} />
          <Row icon={<LogOut className="h-4 w-4" />} label="Log out…" onClick={() => setConfirm("logout")} />
          <Row icon={<RotateCw className="h-4 w-4" />} label="Restart…" onClick={() => setConfirm("reboot")} />
          <Row icon={<Power className="h-4 w-4 text-red-400" />} label="Power off…" onClick={() => setConfirm("poweroff")} />
          <Row icon={<Zap className="h-4 w-4" />} label="Reload shell" onClick={() => location.reload()} />
        </>
      )}
    </div>
  );
}

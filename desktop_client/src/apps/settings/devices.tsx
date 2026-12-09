"use client";
import React, { useEffect, useRef, useState } from "react";
import { Battery, BatteryCharging, Bluetooth as BtIcon, Lock, LogOut, Lock as LockIcon, Moon, Power, RefreshCw, Sun, Volume2, VolumeX, Wifi, WifiOff, Mic, Radar, ShieldAlert } from "lucide-react";
import { api } from "@/os/api";
import { toast } from "@/os/toast";
import { useUi } from "@/os/ui";
import { btnCls, cx, ErrorBox, errMsg, inputCls, Modal, Segmented, Spinner, Switch, useGet } from "../_ui";
import { Card, Row, Section, Signal, Slider, Unavailable } from "./parts";

/* ---------------- Network ---------------- */
interface Net {
  available: boolean; wifi_enabled?: boolean; connectivity?: string;
  active?: { name: string; type: string; device: string; ip?: string; gateway?: string; dns?: string[] }[];
  wifi?: { ssid: string; signal: number; security: string; in_use?: boolean; bssid?: string }[];
  devices?: { device: string; type: string; state: string }[];
}
export function Network() {
  const { data, error, loading, reload } = useGet<Net>("/api/os/network", { poll: 15000 });
  const [busy, setBusy] = useState("");
  const [pw, setPw] = useState<{ ssid: string; security: string } | null>(null);
  const [pass, setPass] = useState("");
  const [host, setHost] = useState("1.1.1.1");
  const [ping, setPing] = useState<{ ok?: boolean; output?: string; error?: string } | null>(null);
  const [pinging, setPinging] = useState(false);

  const run = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try { await fn(); if (ok) toast(ok, undefined, "success"); await reload(true); } catch (e) { toast("Network action failed", errMsg(e), "error"); } finally { setBusy(""); }
  };
  const connect = (ssid: string, password?: string) => run("c" + ssid, () => api.post("/api/os/network/wifi/connect", { ssid, password: password || undefined }), `Connecting to ${ssid}`).then(() => { setPw(null); setPass(""); });
  const doPing = async () => {
    setPinging(true); setPing(null);
    try { const r = await api.post<{ ok?: boolean; output?: string; error?: string }>("/api/os/network/ping", { host }); setPing(r); } catch (e) { setPing({ ok: false, error: errMsg(e) }); } finally { setPinging(false); }
  };

  if (loading && !data) return <div className="flex justify-center p-10"><Spinner /></div>;
  if (error && !data) return <ErrorBox error={error} onRetry={() => void reload()} />;
  if (!data?.available) return <Section title="Network"><Unavailable what="Network management (NetworkManager)" /></Section>;
  const nets = [...(data.wifi ?? [])].sort((a, b) => Number(!!b.in_use) - Number(!!a.in_use) || b.signal - a.signal);
  return (
    <>
      <Section title="Network" desc={`Connectivity: ${data.connectivity ?? "unknown"}`}>
        <Card>
          <Row label={<span className="flex items-center gap-2">{data.wifi_enabled ? <Wifi className="h-4 w-4" /> : <WifiOff className="h-4 w-4" />}Wi-Fi</span>}>
            <Switch checked={!!data.wifi_enabled} label="Wi-Fi" disabled={busy === "toggle"} onChange={(v) => void run("toggle", () => api.post("/api/os/network/wifi/toggle", { enabled: v }))} />
          </Row>
        </Card>
        {data.wifi_enabled && (
          <>
            <div className="mb-1.5 flex items-center justify-between"><h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--oa-text-secondary)]">Available networks</h3><button type="button" className={btnCls.ghost} onClick={() => void reload()}><RefreshCw className={cx("h-3.5 w-3.5", loading && "animate-spin")} />Scan</button></div>
            <Card>
              {nets.length === 0 && <Row label={<span className="text-[var(--oa-text-secondary)]">No networks found</span>} />}
              {nets.map((n) => (
                <Row key={n.bssid || n.ssid} label={<span className="flex items-center gap-2"><Signal pct={n.signal} />{n.ssid}{n.security && n.security !== "--" && <Lock className="h-3 w-3 text-[var(--oa-text-secondary)]" />}</span>} hint={n.in_use ? "Connected" : n.security || "Open"}>
                  {n.in_use ? <button type="button" className={btnCls.ghost} onClick={() => { const a = data.active?.find((x) => x.type.includes("wireless") || x.type.includes("wifi")); if (a) void run("d", () => api.post("/api/os/network/disconnect", { name: a.name }), "Disconnected"); }}>Disconnect</button>
                    : <button type="button" disabled={!!busy} className={btnCls.primary} onClick={() => (n.security && n.security !== "--" ? setPw({ ssid: n.ssid, security: n.security }) : void connect(n.ssid))}>{busy === "c" + n.ssid ? <Spinner className="h-3 w-3" /> : "Connect"}</button>}
                </Row>
              ))}
            </Card>
          </>
        )}
        <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--oa-text-secondary)]">Active connections</h3>
        <Card>
          {(data.active ?? []).length === 0 && <Row label={<span className="text-[var(--oa-text-secondary)]">No active connections</span>} />}
          {(data.active ?? []).map((a) => (
            <Row key={a.name + a.device} label={a.name} hint={`${a.type} · ${a.device}`}>
              <div className="text-right text-[11px] text-[var(--oa-text-secondary)]"><div>{a.ip}</div>{a.gateway && <div>GW {a.gateway}</div>}{a.dns?.length ? <div>DNS {a.dns.join(", ")}</div> : null}</div>
            </Row>
          ))}
        </Card>
        <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--oa-text-secondary)]">Ping tool</h3>
        <Card>
          <Row label="Host" stack>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void doPing(); }}>
              <input value={host} onChange={(e) => setHost(e.target.value)} aria-label="Host to ping" className={inputCls} placeholder="example.com" />
              <button type="submit" disabled={pinging || !host.trim()} className={btnCls.primary}>{pinging ? <Spinner className="h-3 w-3" /> : <Radar className="h-3.5 w-3.5" />}Ping</button>
            </form>
            {ping && <pre className={cx("mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-black/30 p-2 font-mono text-[11px]", ping.ok === false && "text-rose-300")}>{ping.output || ping.error || JSON.stringify(ping, null, 2)}</pre>}
          </Row>
        </Card>
      </Section>
      <Modal open={!!pw} onClose={() => { setPw(null); setPass(""); }} title={`Connect to ${pw?.ssid ?? ""}`}>
        <form onSubmit={(e) => { e.preventDefault(); if (pw) void connect(pw.ssid, pass); }} className="space-y-3">
          <input autoFocus type="password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder="Password" aria-label="Wi-Fi password" className={inputCls} />
          <div className="flex justify-end gap-2"><button type="button" className={btnCls.ghost} onClick={() => { setPw(null); setPass(""); }}>Cancel</button><button type="submit" className={btnCls.primary} disabled={!pass}>Connect</button></div>
        </form>
      </Modal>
    </>
  );
}

/* ---------------- Bluetooth ---------------- */
interface Bt { available: boolean; powered?: boolean; devices?: { address: string; name: string; paired: boolean; connected: boolean; type?: string }[] }
export function Bluetooth() {
  const { data, error, loading, reload } = useGet<Bt>("/api/os/bluetooth", { poll: 10000 });
  const [busy, setBusy] = useState("");
  const run = async (k: string, fn: () => Promise<unknown>) => { setBusy(k); try { await fn(); await reload(true); } catch (e) { toast("Bluetooth action failed", errMsg(e), "error"); } finally { setBusy(""); } };
  if (loading && !data) return <div className="flex justify-center p-10"><Spinner /></div>;
  if (error && !data) return <ErrorBox error={error} onRetry={() => void reload()} />;
  if (!data?.available) return <Section title="Bluetooth"><Unavailable what="Bluetooth (bluetoothctl)" /></Section>;
  const devs = data.devices ?? [];
  return (
    <Section title="Bluetooth">
      <Card><Row label={<span className="flex items-center gap-2"><BtIcon className="h-4 w-4" />Bluetooth</span>}><Switch checked={!!data.powered} label="Bluetooth power" onChange={(v) => void run("p", () => api.post("/api/os/bluetooth/power", { on: v }))} /></Row></Card>
      {data.powered && (
        <>
          <div className="mb-1.5 flex items-center justify-between"><h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--oa-text-secondary)]">Devices</h3>
            <button type="button" disabled={busy === "s"} className={btnCls.ghost} onClick={() => void run("s", () => api.post("/api/os/bluetooth/scan", {}))}><RefreshCw className={cx("h-3.5 w-3.5", busy === "s" && "animate-spin")} />{busy === "s" ? "Scanning…" : "Scan (5s)"}</button></div>
          <Card>
            {devs.length === 0 && <Row label={<span className="text-[var(--oa-text-secondary)]">No devices found. Press Scan.</span>} />}
            {devs.map((d) => (
              <Row key={d.address} label={d.name || d.address} hint={`${d.address}${d.type ? " · " + d.type : ""} · ${d.connected ? "Connected" : d.paired ? "Paired" : "Not paired"}`}>
                <button type="button" disabled={!!busy} className={d.connected ? btnCls.ghost : btnCls.primary} onClick={() => void run(d.address, () => api.post("/api/os/bluetooth/connect", { address: d.address, connect: !d.connected }))}>
                  {busy === d.address ? <Spinner className="h-3 w-3" /> : d.connected ? "Disconnect" : d.paired ? "Connect" : "Pair & connect"}</button>
              </Row>
            ))}
          </Card>
        </>
      )}
    </Section>
  );
}

/* ---------------- Sound ---------------- */
interface Au { available: boolean; output?: { volume: number; muted: boolean; sink?: string }; input?: { volume: number; muted: boolean; source?: string }; sinks?: { name: string; description: string; default?: boolean }[]; sources?: { name: string; description: string; default?: boolean }[] }
export function Sound() {
  const { data, error, loading, reload } = useGet<Au>("/api/os/audio");
  const [o, setO] = useState(50); const [i, setI] = useState(50);
  const init = useRef(false);
  useEffect(() => { if (data?.available && !init.current) { setO(data.output?.volume ?? 50); setI(data.input?.volume ?? 50); init.current = true; } }, [data]);
  const act = async (fn: () => Promise<unknown>) => { try { await fn(); await reload(true); } catch (e) { toast("Audio action failed", errMsg(e), "error"); } };
  if (loading && !data) return <div className="flex justify-center p-10"><Spinner /></div>;
  if (error && !data) return <ErrorBox error={error} onRetry={() => void reload()} />;
  if (!data?.available) return <Section title="Sound"><Unavailable what="Audio control (PulseAudio/PipeWire)" /></Section>;
  const defSink = data.sinks?.find((s) => s.default)?.name ?? data.output?.sink ?? "";
  const defSrc = data.sources?.find((s) => s.default)?.name ?? data.input?.source ?? "";
  return (
    <Section title="Sound">
      <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--oa-text-secondary)]">Output</h3>
      <Card>
        <Row label={<span className="flex items-center gap-2">{data.output?.muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}Volume</span>} stack>
          <div className="flex items-center gap-3"><Slider label="Output volume" value={o} onChange={setO} onCommit={(v) => void act(() => api.post("/api/os/audio/volume", { target: "output", percent: v }))} /><button type="button" className={btnCls.ghost} onClick={() => void act(() => api.post("/api/os/audio/mute", { target: "output", muted: !data.output?.muted }))}>{data.output?.muted ? "Unmute" : "Mute"}</button></div>
        </Row>
        <Row label="Output device"><select aria-label="Output device" value={defSink} onChange={(e) => void act(() => api.post("/api/os/audio/default", { sink: e.target.value }))} className={cx(inputCls, "max-w-[16rem]")}>{(data.sinks ?? []).map((s) => <option key={s.name} value={s.name}>{s.description || s.name}</option>)}</select></Row>
      </Card>
      <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--oa-text-secondary)]">Input</h3>
      <Card>
        <Row label={<span className="flex items-center gap-2"><Mic className="h-4 w-4" />Input level</span>} stack>
          <div className="flex items-center gap-3"><Slider label="Input volume" value={i} onChange={setI} onCommit={(v) => void act(() => api.post("/api/os/audio/volume", { target: "input", percent: v }))} /><button type="button" className={btnCls.ghost} onClick={() => void act(() => api.post("/api/os/audio/mute", { target: "input", muted: !data.input?.muted }))}>{data.input?.muted ? "Unmute" : "Mute"}</button></div>
        </Row>
        <Row label="Input device"><select aria-label="Input device" value={defSrc} disabled className={cx(inputCls, "max-w-[16rem]")}>{(data.sources ?? []).map((s) => <option key={s.name} value={s.name}>{s.description || s.name}</option>)}</select></Row>
      </Card>
    </Section>
  );
}

/* ---------------- Display ---------------- */
export function Display() {
  const { data, error, loading, reload } = useGet<{ available: boolean; brightness_percent?: number; resolution?: string; server?: string; night_light?: boolean }>("/api/os/display");
  const [b, setB] = useState(80);
  const init = useRef(false);
  useEffect(() => { if (data?.available && !init.current) { setB(data.brightness_percent ?? 80); init.current = true; } }, [data]);
  if (loading && !data) return <div className="flex justify-center p-10"><Spinner /></div>;
  if (error && !data) return <ErrorBox error={error} onRetry={() => void reload()} />;
  if (!data?.available) return <Section title="Display"><Unavailable what="Display control" /></Section>;
  return (
    <Section title="Display">
      <Card>
        <Row label={<span className="flex items-center gap-2"><Sun className="h-4 w-4" />Brightness</span>} stack><Slider label="Brightness" min={1} value={b} onChange={setB} onCommit={(v) => void api.post("/api/os/display/brightness", { percent: v }).catch((e) => toast("Brightness failed", errMsg(e), "error"))} /></Row>
        {data.resolution && <Row label="Resolution"><span className="text-sm text-[var(--oa-text-secondary)]">{data.resolution}</span></Row>}
        {data.server && <Row label="Display server"><span className="text-sm text-[var(--oa-text-secondary)]">{data.server}</span></Row>}
      </Card>
    </Section>
  );
}

/* ---------------- Power ---------------- */
interface Pw { battery: { percent: number; plugged: boolean; state?: string; secs_left?: number | null; health?: string } | null; profile?: string; profiles?: string[]; uptime_s?: number }
const fmtDur = (s: number) => `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
export function PowerSection() {
  const { data, error, loading, reload } = useGet<Pw>("/api/os/power", { poll: 30000 });
  const [confirm, setConfirm] = useState<string | null>(null);
  const [res, setRes] = useState<{ ok: boolean; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const doAction = async (action: string) => {
    setBusy(true); setRes(null);
    try {
      if (action === "lock") { useUi.getState().lock(); setConfirm(null); return; }
      const r = await api.post<{ status?: string; detail?: string }>("/api/os/power/action", { action, confirm: true });
      setRes({ ok: true, msg: r?.status || "Request sent." });
    } catch (e) {
      const m = errMsg(e);
      setRes({ ok: false, msg: /403|approval/i.test(m) ? `Needs approval — ${m}. Check the approval prompt or enable power actions in the brain settings.` : m });
    } finally { setBusy(false); }
  };
  const actions: { id: string; label: string; icon: React.ReactNode; danger?: boolean; desc: string }[] = [
    { id: "lock", label: "Lock", icon: <LockIcon className="h-4 w-4" />, desc: "Lock the screen" },
    { id: "logout", label: "Log out", icon: <LogOut className="h-4 w-4" />, desc: "End your session", danger: true },
    { id: "suspend", label: "Suspend", icon: <Moon className="h-4 w-4" />, desc: "Sleep until woken", danger: true },
    { id: "reboot", label: "Restart", icon: <RefreshCw className="h-4 w-4" />, desc: "Restart the computer", danger: true },
    { id: "poweroff", label: "Power off", icon: <Power className="h-4 w-4" />, desc: "Shut the computer down", danger: true },
  ];
  if (loading && !data) return <div className="flex justify-center p-10"><Spinner /></div>;
  if (error && !data) return <ErrorBox error={error} onRetry={() => void reload()} />;
  const bat = data?.battery;
  return (
    <>
      <Section title="Power">
        <Card>
          <Row label={<span className="flex items-center gap-2">{bat?.plugged ? <BatteryCharging className="h-4 w-4 text-emerald-400" /> : <Battery className="h-4 w-4" />}Battery</span>} hint={bat ? `${bat.state ?? (bat.plugged ? "Charging" : "Discharging")}${bat.secs_left ? ` · ${fmtDur(bat.secs_left)} left` : ""}${bat.health ? ` · health ${bat.health}` : ""}` : "No battery detected"}>
            {bat && <div className="flex items-center gap-2"><div className="h-2 w-24 overflow-hidden rounded-full bg-white/15"><div className={cx("h-full rounded-full", bat.percent < 20 ? "bg-rose-500" : "bg-emerald-400")} style={{ width: `${bat.percent}%` }} /></div><span className="font-mono text-xs">{Math.round(bat.percent)}%</span></div>}
          </Row>
          {data?.profiles && data.profiles.length > 0 && (
            <Row label="Power profile"><Segmented label="Power profile" value={data.profile ?? ""} options={data.profiles.map((p) => ({ id: p, label: p }))} onChange={(p) => void api.post("/api/os/power/profile", { profile: p }).then(() => reload(true)).catch((e) => toast("Profile change failed", errMsg(e), "error"))} /></Row>
          )}
          {data?.uptime_s != null && <Row label="Uptime"><span className="text-sm text-[var(--oa-text-secondary)]">{fmtDur(data.uptime_s)}</span></Row>}
        </Card>
        <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--oa-text-secondary)]">Session</h3>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {actions.map((a) => <button key={a.id} type="button" onClick={() => { setRes(null); setConfirm(a.id); }} className={cx("oa-glass-subtle flex items-center gap-2 p-3 text-left text-sm transition hover:bg-white/10", a.danger && "hover:!bg-rose-500/15")}>{a.icon}{a.label}</button>)}
        </div>
        <p className="mt-2 flex items-start gap-1.5 text-[11px] text-[var(--oa-text-secondary)]"><ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />Restart, power off and suspend are Tier-2 actions that may require approval.</p>
      </Section>
      <Modal open={!!confirm} onClose={() => !busy && setConfirm(null)} title={`${actions.find((a) => a.id === confirm)?.label ?? ""}?`}>
        <p className="mb-3 text-sm text-[var(--oa-text-secondary)]">{actions.find((a) => a.id === confirm)?.desc}. Unsaved work may be lost.</p>
        {res && <div role="status" className={cx("mb-3 rounded-lg border px-3 py-2 text-xs", res.ok ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200" : "border-amber-500/40 bg-amber-500/10 text-amber-200")}>{res.msg}</div>}
        <div className="flex justify-end gap-2"><button type="button" className={btnCls.ghost} onClick={() => setConfirm(null)}>{res ? "Close" : "Cancel"}</button>{!res && <button type="button" disabled={busy} className={confirm === "lock" ? btnCls.primary : btnCls.danger} onClick={() => confirm && void doAction(confirm)}>{busy ? <Spinner className="h-3 w-3" /> : "Confirm"}</button>}</div>
      </Modal>
    </>
  );
}

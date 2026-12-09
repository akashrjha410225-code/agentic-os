"use client";
import { useEffect, useState } from "react";
import { Battery, Cpu, Thermometer } from "lucide-react";
import { api } from "@/os/api";
import { useSystemStream } from "@/os/events";
import { fmtBytes, fmtDuration, fmtRate } from "../_shared/util";
import { AreaChart, Bar, Card } from "./charts";

export interface SysInfo { hostname?: string; os?: string; kernel?: string; arch?: string; cpu_model?: string; cpu_cores?: number; cpu_threads?: number; ram_total?: number; boot_time?: number; uptime_s?: number; user?: string; shell?: string; display_server?: string; python?: string }

export function useSysInfo() {
  const [info, setInfo] = useState<SysInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api.get<SysInfo>("/api/os/system/info").then((r) => alive && setInfo(r)).catch((e) => alive && setErr(String(e?.message ?? e)));
    return () => { alive = false; };
  }, []);
  return { info, err };
}

export function Offline({ what }: { what: string }) {
  return (
    <div className="grid h-full place-items-center p-6 text-center">
      <div className="max-w-xs">
        <div className="mb-1 text-sm font-medium">Waiting for {what}…</div>
        <div className="text-xs opacity-60">If this persists, the OS backend may be offline or the services route isn’t available yet.</div>
      </div>
    </div>
  );
}

const C = { cpu: "#60a5fa", mem: "#c084fc", read: "#34d399", write: "#fbbf24", rx: "#22d3ee", tx: "#f472b6" };

export default function Performance() {
  const { snap, history } = useSystemStream();
  const { info } = useSysInfo();
  const [tick, setTick] = useState(0);
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const [t0] = useState(() => Date.now());
  if (!snap) return <Offline what="live system data" />;
  const uptime = info?.uptime_s != null ? info.uptime_s + Math.round((Date.now() - t0) / 1000) : null;
  void tick;
  const swapP = snap.mem.swap_total ? (snap.mem.swap_used / snap.mem.swap_total) * 100 : 0;
  return (
    <div className="grid gap-3 overflow-auto p-3 [grid-template-columns:repeat(auto-fit,minmax(280px,1fr))]">
      <Card title="CPU" right={`${snap.cpu.percent.toFixed(0)}%`} className="[grid-column:1/-1]">
        <div className="text-[11px] opacity-60 truncate">{info?.cpu_model ?? "Processor"}{info?.cpu_threads ? ` · ${info.cpu_threads} threads` : ""}{snap.cpu.freq_mhz ? ` · ${(snap.cpu.freq_mhz / 1000).toFixed(2)} GHz` : ""}</div>
        <AreaChart series={[{ data: history.map((h) => h.cpu.percent), color: C.cpu }]} max={100} height={110} />
        <div className="grid gap-x-3 gap-y-1.5 pt-1 [grid-template-columns:repeat(auto-fill,minmax(110px,1fr))]">
          {snap.cpu.per_core.map((p, i) => (
            <div key={i} className="flex items-center gap-1.5" title={`Core ${i}: ${p.toFixed(0)}%`}>
              <span className="w-5 text-[10px] opacity-50 tabular-nums">{i}</span>
              <Bar percent={p} color={C.cpu} height={5} />
              <span className="w-7 text-right text-[10px] tabular-nums opacity-70">{p.toFixed(0)}</span>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-0.5 pt-1 text-[11px] opacity-70">
          <span>Load: {snap.cpu.load.map((l) => l.toFixed(2)).join("  ")}</span>
          {uptime != null && <span>Uptime: {fmtDuration(uptime)}</span>}
        </div>
      </Card>

      <Card title="Memory" right={`${fmtBytes(snap.mem.used)} / ${fmtBytes(snap.mem.total)}`}>
        <AreaChart series={[{ data: history.map((h) => h.mem.percent), color: C.mem }]} max={100} />
        <div className="flex justify-between text-[11px] opacity-70"><span>{snap.mem.percent.toFixed(0)}% in use</span><span>{fmtBytes(snap.mem.available)} available</span></div>
        <div className="mt-1 text-[11px] opacity-70">Swap {fmtBytes(snap.mem.swap_used)} / {fmtBytes(snap.mem.swap_total)}</div>
        <Bar percent={swapP} color={C.mem} />
      </Card>

      <Card title="Disk I/O" right={<span><span style={{ color: C.read }}>R {fmtRate(snap.disk.io.read_bps)}</span> <span style={{ color: C.write }}>W {fmtRate(snap.disk.io.write_bps)}</span></span>}>
        <AreaChart series={[{ data: history.map((h) => h.disk.io.read_bps), color: C.read }, { data: history.map((h) => h.disk.io.write_bps), color: C.write }]} />
      </Card>

      <Card title="Network" right={<span><span style={{ color: C.rx }}>↓ {fmtRate(snap.net.rx_bps)}</span> <span style={{ color: C.tx }}>↑ {fmtRate(snap.net.tx_bps)}</span></span>}>
        <AreaChart series={[{ data: history.map((h) => h.net.rx_bps), color: C.rx }, { data: history.map((h) => h.net.tx_bps), color: C.tx }]} />
      </Card>

      <Card title="System">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          {([["Host", info?.hostname], ["OS", info?.os], ["Kernel", info?.kernel], ["Arch", info?.arch], ["User", info?.user], ["Display", info?.display_server], ["RAM", info?.ram_total ? fmtBytes(info.ram_total) : undefined]] as [string, string | undefined][])
            .filter(([, v]) => v).map(([k, v]) => (<div key={k} className="contents"><dt className="opacity-60">{k}</dt><dd className="truncate" title={v}>{v}</dd></div>))}
        </dl>
        {!info && <div className="text-xs opacity-50">System info unavailable.</div>}
      </Card>

      {(snap.temps.length > 0 || snap.battery) && (
        <Card title="Sensors">
          <div className="flex flex-col gap-1.5 text-xs">
            {snap.temps.slice(0, 8).map((t, i) => (
              <div key={i} className="flex items-center gap-2"><Thermometer size={13} className="opacity-60" /><span className="flex-1 truncate">{t.label}</span>
                <span className="tabular-nums" style={{ color: t.current > 85 ? "#f87171" : t.current > 70 ? "#fbbf24" : undefined }}>{t.current.toFixed(0)}°C</span></div>
            ))}
            {snap.battery && (
              <div className="flex items-center gap-2"><Battery size={13} className="opacity-60" /><span className="flex-1">Battery{snap.battery.plugged ? " (charging)" : ""}</span><span className="tabular-nums">{snap.battery.percent.toFixed(0)}%</span></div>
            )}
          </div>
        </Card>
      )}
      <div className="hidden"><Cpu /></div>
    </div>
  );
}

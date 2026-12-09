"use client";
import { useMemo, useState } from "react";
import { HardDrive, Network as NetIcon } from "lucide-react";
import { useSystemStream } from "@/os/events";
import { fmtBytes, fmtRate } from "../_shared/util";
import { AreaChart, Bar, Card } from "./charts";
import { Offline } from "./Performance";

export function Disks() {
  const { snap } = useSystemStream();
  if (!snap) return <Offline what="disk data" />;
  const parts = snap.disk.partitions;
  return (
    <div className="grid gap-3 overflow-auto p-3 [grid-template-columns:repeat(auto-fit,minmax(280px,1fr))]">
      {parts.map((p) => (
        <Card key={p.mount + p.device} title={p.mount} right={`${p.percent.toFixed(0)}%`}>
          <div className="flex items-center gap-2 text-xs"><HardDrive size={16} className="shrink-0 opacity-60" /><div className="min-w-0"><div className="truncate">{p.device}</div><div className="opacity-60">{p.fstype}</div></div></div>
          <Bar percent={p.percent} height={8} />
          <div className="flex justify-between text-[11px] opacity-70"><span>{fmtBytes(p.used)} used</span><span>{fmtBytes(p.total - p.used)} free of {fmtBytes(p.total)}</span></div>
        </Card>
      ))}
      {!parts.length && <div className="p-6 text-center text-xs opacity-60 [grid-column:1/-1]">No partitions reported.</div>}
    </div>
  );
}

export function NetworkTab() {
  const { snap, history } = useSystemStream();
  const [sel, setSel] = useState<string>("all");
  const ifaces = snap?.net.ifaces ?? [];
  const series = useMemo(() => {
    const rx = history.map((h) => (sel === "all" ? h.net.rx_bps : h.net.ifaces.find((i) => i.name === sel)?.rx_bps ?? 0));
    const tx = history.map((h) => (sel === "all" ? h.net.tx_bps : h.net.ifaces.find((i) => i.name === sel)?.tx_bps ?? 0));
    return { rx, tx };
  }, [history, sel]);
  if (!snap) return <Offline what="network data" />;
  return (
    <div className="flex flex-col gap-3 overflow-auto p-3">
      <Card title={`Throughput · ${sel}`} right={<span><span style={{ color: "#22d3ee" }}>↓ {fmtRate(series.rx.at(-1))}</span> <span style={{ color: "#f472b6" }}>↑ {fmtRate(series.tx.at(-1))}</span></span>}>
        <AreaChart series={[{ data: series.rx, color: "#22d3ee" }, { data: series.tx, color: "#f472b6" }]} height={130} points={120} />
      </Card>
      <div className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(240px,1fr))]">
        <button onClick={() => setSel("all")} className={`oa-glass-subtle p-3 text-left text-xs ${sel === "all" ? "ring-1 ring-[var(--oa-accent)]" : ""}`} style={{ borderRadius: 12, boxShadow: "none" }}>
          <div className="flex items-center gap-2 font-medium"><NetIcon size={14} />All interfaces</div>
          <div className="mt-1 opacity-70">↓ {fmtRate(snap.net.rx_bps)} · ↑ {fmtRate(snap.net.tx_bps)}</div>
        </button>
        {ifaces.map((i) => (
          <button key={i.name} onClick={() => setSel(i.name)} className={`oa-glass-subtle p-3 text-left text-xs ${sel === i.name ? "ring-1 ring-[var(--oa-accent)]" : ""}`} style={{ borderRadius: 12, boxShadow: "none" }}>
            <div className="flex items-center gap-2 font-medium"><span className="h-2 w-2 rounded-full" style={{ background: i.up ? "#4ade80" : "#64748b" }} />{i.name}<span className="ml-auto font-normal opacity-60">{i.up ? "up" : "down"}</span></div>
            <div className="mt-1 opacity-60">{i.ip || "no address"}</div>
            <div className="mt-0.5 opacity-70">↓ {fmtRate(i.rx_bps)} · ↑ {fmtRate(i.tx_bps)}</div>
          </button>
        ))}
      </div>
    </div>
  );
}

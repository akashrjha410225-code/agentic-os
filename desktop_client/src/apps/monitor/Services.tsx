"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Loader2, Play, RotateCw, Search, Square } from "lucide-react";
import { api } from "@/os/api";
import { toast } from "@/os/toast";
import { errMsg } from "../_shared/util";

interface Unit { name: string; description: string; load: string; active: string; sub: string; enabled: string | boolean }

export default function Services({ visible }: { visible: boolean }) {
  const [scope, setScope] = useState<"user" | "system">("user");
  const [units, setUnits] = useState<Unit[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [only, setOnly] = useState<"all" | "running" | "failed">("all");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.get<{ units: Unit[]; available?: boolean }>(`/api/os/services?scope=${scope}`);
      setUnits(r.units ?? []);
      setErr(r.available === false ? "systemd is not available on this system." : null);
    } catch (e) { setErr(errMsg(e)); setUnits([]); } finally { setLoading(false); }
  }, [scope]);
  useEffect(() => { if (visible) load(); }, [visible, load]);

  const act = async (u: Unit, action: "start" | "stop" | "restart") => {
    setBusy(u.name + action);
    try {
      await api.post(`/api/os/services/${encodeURIComponent(u.name)}/${action}?scope=${scope}`, {});
      toast({ start: "Started", stop: "Stopped", restart: "Restarted" }[action], u.name, "success");
      await load();
    } catch (e: any) {
      toast(e?.status === 403 ? "Needs approval" : `Couldn’t ${action}`, e?.status === 403 ? "System services require approval via the agent." : errMsg(e), e?.status === 403 ? "warning" : "error");
    } finally { setBusy(null); }
  };

  const list = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return units.filter((u) => (!ql || u.name.toLowerCase().includes(ql) || (u.description ?? "").toLowerCase().includes(ql)) &&
      (only === "all" || (only === "running" ? u.sub === "running" : u.active === "failed")));
  }, [units, q, only]);

  const seg = (v: typeof scope, label: string) => (
    <button onClick={() => setScope(v)} aria-pressed={scope === v} className={`rounded-md px-2.5 py-1 text-xs ${scope === v ? "bg-white/15 font-medium" : "opacity-70 hover:bg-white/10"}`}>{label}</button>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2" style={{ borderColor: "var(--oa-border)" }}>
        <div className="flex rounded-lg bg-white/[0.06] p-0.5">{seg("user", "User")}{seg("system", "System")}</div>
        <div className="flex rounded-lg bg-white/[0.06] p-0.5">
          {(["all", "running", "failed"] as const).map((o) => (<button key={o} onClick={() => setOnly(o)} className={`rounded-md px-2.5 py-1 text-xs capitalize ${only === o ? "bg-white/15 font-medium" : "opacity-70 hover:bg-white/10"}`}>{o}</button>))}
        </div>
        <div className="relative min-w-[140px] flex-1">
          <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 opacity-50" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter services" aria-label="Filter services" className="h-8 w-full rounded-lg bg-white/[0.06] pl-7 pr-2 text-xs outline-none focus:ring-1 focus:ring-[var(--oa-accent)]" style={{ border: "1px solid var(--oa-border)" }} />
        </div>
        <button onClick={load} aria-label="Refresh services" className="grid h-8 w-8 place-items-center rounded-lg hover:bg-white/10"><RotateCw size={14} className={loading ? "animate-spin" : ""} /></button>
      </div>
      {scope === "system" && <div className="shrink-0 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-300">Changing system services requires approval via the agent; actions may be refused here.</div>}
      <div className="min-h-0 flex-1 overflow-auto">
        {loading && !units.length && <div className="flex items-center justify-center gap-2 p-8 text-xs opacity-70"><Loader2 size={14} className="animate-spin" />Loading services…</div>}
        {err && <div className="m-4 flex items-start gap-2 rounded-xl bg-amber-500/10 p-3 text-xs text-amber-300"><AlertTriangle size={14} className="mt-0.5 shrink-0" />{err}</div>}
        {list.map((u) => {
          const running = u.sub === "running" || u.active === "active";
          return (
            <div key={u.name} className="flex items-center gap-3 px-3 py-1.5 text-xs hover:bg-white/[0.05]">
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: u.active === "failed" ? "#f87171" : running ? "#4ade80" : "#64748b" }} title={`${u.active}/${u.sub}`} />
              <div className="min-w-0 flex-1"><div className="truncate font-medium">{u.name}</div><div className="truncate opacity-60">{u.description}</div></div>
              <span className="hidden shrink-0 opacity-60 sm:block">{u.sub}</span>
              <div className="flex shrink-0 gap-0.5">
                <button disabled={!!busy || running} onClick={() => act(u, "start")} aria-label={`Start ${u.name}`} title="Start" className="grid h-7 w-7 place-items-center rounded-md hover:bg-white/10 disabled:opacity-30">{busy === u.name + "start" ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}</button>
                <button disabled={!!busy || !running} onClick={() => act(u, "stop")} aria-label={`Stop ${u.name}`} title="Stop" className="grid h-7 w-7 place-items-center rounded-md hover:bg-white/10 disabled:opacity-30">{busy === u.name + "stop" ? <Loader2 size={13} className="animate-spin" /> : <Square size={13} />}</button>
                <button disabled={!!busy} onClick={() => act(u, "restart")} aria-label={`Restart ${u.name}`} title="Restart" className="grid h-7 w-7 place-items-center rounded-md hover:bg-white/10 disabled:opacity-30">{busy === u.name + "restart" ? <Loader2 size={13} className="animate-spin" /> : <RotateCw size={13} />}</button>
              </div>
            </div>
          );
        })}
        {!loading && !err && !list.length && <div className="p-8 text-center text-xs opacity-60">No services found.</div>}
      </div>
      <div className="shrink-0 border-t px-3 py-1 text-[11px] opacity-70" style={{ borderColor: "var(--oa-border)" }}>{list.length} of {units.length} units</div>
    </div>
  );
}

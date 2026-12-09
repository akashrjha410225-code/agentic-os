"use client";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Globe2, Info, Loader2, Network, RefreshCw, ShieldCheck, Sparkles, X } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { toast } from "@/os/toast";
import { btnCls, cx, Empty, ErrorBox, errMsg, Segmented, Spinner, Switch, useGet } from "../_ui";

interface Finding {
  id: string; title: string; severity: "critical" | "high" | "medium" | "low" | "info"; category: string;
  explanation: string; fix: string; evidence: string[]; prompt: string;
}
interface Port { port: number; address: string; proto: string; pid: number | null; process: string | null; exposed: boolean }
interface Conn { local: string; remote: string; pid: number | null; process: string | null }
interface Scan {
  score: number; grade: string; findings: Finding[]; took_ms: number; generated_at: number;
  checks: Record<string, { status: string; reason: string; findings: number }>;
  ports: Port[]; connections: Conn[]; ports_restricted: boolean;
  firewall: { tool: string | null; active: boolean | null; needs_root: boolean; detail: string };
  updates: { pending?: number; security?: number; status?: string; reason?: string };
  logins: { recent?: { user: string; tty: string; line: string }[]; failed_24h?: number | null; failed_note?: string };
  disk_encryption: { root_encrypted?: boolean | null; status?: string; reason?: string };
  world_writable: { count?: number };
}
interface StartupEntry { id: string; name: string; comment: string; exec: string; enabled: boolean; source: string; editable: boolean }
interface Startup { autostart: StartupEntry[]; user_services: { available: boolean; services: { name: string; state: string }[]; reason?: string } }

type Tab = "overview" | "ports" | "connections" | "startup";
const SEV: Record<string, { label: string; cls: string; dot: string }> = {
  critical: { label: "Critical", cls: "border-rose-500/50 bg-rose-500/10", dot: "bg-rose-500" },
  high: { label: "High", cls: "border-rose-400/40 bg-rose-400/10", dot: "bg-rose-400" },
  medium: { label: "Medium", cls: "border-amber-400/40 bg-amber-400/10", dot: "bg-amber-400" },
  low: { label: "Low", cls: "border-sky-400/40 bg-sky-400/10", dot: "bg-sky-400" },
  info: { label: "Info", cls: "border-[var(--oa-border)] bg-[var(--oa-hover)]", dot: "bg-[var(--oa-text-secondary)]" },
};
const CHECK_LABEL: Record<string, string> = {
  network: "Network", firewall: "Firewall", updates: "Updates", logins: "Logins", disk_encryption: "Disk encryption", ssh: "SSH", files: "File permissions",
};

function ScoreRing({ score, grade }: { score: number; grade: string }) {
  const r = 52, c = 2 * Math.PI * r;
  const color = score >= 90 ? "var(--oa-success)" : score >= 60 ? "#f59e0b" : "var(--oa-danger)";
  return (
    <svg width="140" height="140" viewBox="0 0 140 140" role="img" aria-label={`Security score ${score} out of 100, grade ${grade}`}>
      <circle cx="70" cy="70" r={r} fill="none" stroke="var(--oa-border)" strokeWidth="10" />
      <circle cx="70" cy="70" r={r} fill="none" stroke={color} strokeWidth="10" strokeLinecap="round" strokeDasharray={c}
        strokeDashoffset={c * (1 - score / 100)} transform="rotate(-90 70 70)" style={{ transition: "stroke-dashoffset .8s ease" }} />
      <text x="70" y="70" textAnchor="middle" fontSize="34" fontWeight="700" fill="var(--oa-text-primary)">{score}</text>
      <text x="70" y="92" textAnchor="middle" fontSize="13" fill="var(--oa-text-secondary)">Grade {grade}</text>
    </svg>
  );
}

async function askAgent(text: string): Promise<string> {
  const r = await api.post<{ reply: string }>("/api/prompt", { text, session_id: "security-center", mode: "auto" });
  return r.reply || "(no reply)";
}

function AgentDrawer({ title, loading, reply, error, onClose }: { title: string; loading: boolean; reply: string; error: string; onClose: () => void }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  return (
    <aside aria-label="Agent answer" className="absolute inset-y-0 right-0 z-20 flex w-[min(380px,90%)] flex-col border-l border-[var(--oa-border)] shadow-2xl" style={{ background: "var(--oa-bg-elevated)" }}>
      <div className="flex items-center gap-2 border-b border-[var(--oa-border)] px-3 py-2">
        <Sparkles className="h-4 w-4 text-[var(--oa-accent)]" />
        <div className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</div>
        <button type="button" aria-label="Close" className={btnCls.icon} onClick={onClose}><X className="h-4 w-4" /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-3 text-sm">
        {loading && <div className="flex items-center gap-2 text-[var(--oa-text-secondary)]"><Spinner /> The agent is working. Anything risky will ask for your approval.</div>}
        {error && <ErrorBox error={error} />}
        {reply && <div className="whitespace-pre-wrap break-words leading-relaxed">{reply}</div>}
      </div>
    </aside>
  );
}

function Card({ title, children, tone }: { title: string; children: React.ReactNode; tone?: "ok" | "warn" | "bad" }) {
  const dot = tone === "ok" ? "bg-emerald-500" : tone === "warn" ? "bg-amber-400" : tone === "bad" ? "bg-rose-500" : "bg-[var(--oa-text-secondary)]";
  return (
    <section className="rounded-xl border border-[var(--oa-border)] bg-[var(--oa-hover)] p-3">
      <h3 className="mb-1 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--oa-text-secondary)]"><span className={cx("h-2 w-2 rounded-full", dot)} />{title}</h3>
      <div className="text-sm">{children}</div>
    </section>
  );
}

function FindingCard({ f, onAsk }: { f: Finding; onAsk: (f: Finding) => void }) {
  const s = SEV[f.severity] ?? SEV.info;
  return (
    <li className={cx("rounded-xl border p-3", s.cls)}>
      <div className="flex items-start gap-2">
        <span className={cx("mt-1.5 h-2 w-2 shrink-0 rounded-full", s.dot)} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold">{f.title}</span>
            <span className="rounded-full border border-[var(--oa-border)] px-1.5 py-px text-[10px] font-medium uppercase text-[var(--oa-text-secondary)]">{s.label}</span>
          </div>
          <p className="mt-1 text-xs text-[var(--oa-text-secondary)]">{f.explanation}</p>
          <p className="mt-1.5 text-xs"><span className="font-semibold">How to fix: </span>{f.fix}</p>
          {f.evidence.length > 0 && <p className="mt-1 break-words font-mono text-[11px] text-[var(--oa-text-secondary)]">{f.evidence.join(", ")}</p>}
        </div>
        <button type="button" className={cx(btnCls.ghost, "shrink-0")} onClick={() => onAsk(f)}><Sparkles className="h-3.5 w-3.5" />Ask agent to fix</button>
      </div>
    </li>
  );
}

export default function SecurityApp(_: AppProps) {
  const [tab, setTab] = useState<Tab>("overview");
  const [scan, setScan] = useState<Scan | null>(null);
  const [scanning, setScanning] = useState(true);
  const [error, setError] = useState("");
  const [drawer, setDrawer] = useState<{ title: string; loading: boolean; reply: string; error: string } | null>(null);

  const run = useCallback(async () => {
    setScanning(true);
    try {
      setScan(await api.get<Scan>("/api/os/security/scan"));
      setError("");
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setScanning(false);
    }
  }, []);
  useEffect(() => { void run(); }, [run]);

  const ask = useCallback(async (title: string, prompt: string) => {
    setDrawer({ title, loading: true, reply: "", error: "" });
    try {
      const reply = await askAgent(prompt);
      setDrawer({ title, loading: false, reply, error: "" });
    } catch (e) {
      setDrawer({ title, loading: false, reply: "", error: errMsg(e) });
    }
  }, []);

  const askProcess = useCallback(async (p: { pid: number | null; process: string | null; port?: number }) => {
    let info = "";
    if (p.pid) {
      try {
        const i = await api.get<{ name: string; user: string; cmdline: string; exe: string | null }>(`/api/os/security/process/${p.pid}`);
        info = ` Details: user ${i.user}, command line "${i.cmdline}", executable ${i.exe ?? "unknown"}.`;
      } catch { /* optional */ }
    }
    void ask(`What is ${p.process ?? "this process"}?`, `On my computer the process "${p.process ?? "unknown"}"${p.pid ? ` (pid ${p.pid})` : ""}${p.port ? ` is listening on port ${p.port}` : " has a network connection"}.${info} Explain in plain language what it is, whether it is normal, and whether I should worry. Do not change anything.`);
  }, [ask]);

  const grouped = useMemo(() => {
    const g: Record<string, Finding[]> = {};
    scan?.findings.forEach((f) => (g[f.severity] ||= []).push(f));
    return g;
  }, [scan]);

  return (
    <div className="relative flex h-full flex-col text-[var(--oa-text-primary)]">
      <header className="flex flex-wrap items-center gap-2 border-b border-[var(--oa-border)] px-3 py-2">
        <ShieldCheck className="h-4 w-4 text-[var(--oa-accent)]" />
        <h1 className="mr-2 text-sm font-semibold">Security Center</h1>
        <Segmented<Tab> label="Sections" value={tab} onChange={setTab} options={[
          { id: "overview", label: "Overview" }, { id: "ports", label: `Ports${scan ? ` (${scan.ports.length})` : ""}` },
          { id: "connections", label: "Connections" }, { id: "startup", label: "Startup" }]} />
        <div className="flex-1" />
        {scan && !scanning && <span className="text-[11px] text-[var(--oa-text-secondary)]">scanned in {scan.took_ms} ms</span>}
        <button type="button" className={btnCls.primary} onClick={() => void run()} disabled={scanning}>
          {scanning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}{scanning ? "Scanning…" : "Rescan"}
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-auto">
        {error && <ErrorBox error={error} onRetry={() => void run()} />}
        {!scan && scanning && <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-[var(--oa-text-secondary)]"><Spinner className="h-6 w-6" />Checking your system (read-only)…</div>}
        {scan && tab === "overview" && (
          <div className="space-y-4 p-4">
            <div className="flex flex-wrap items-center gap-6 rounded-2xl border border-[var(--oa-border)] bg-[var(--oa-hover)] p-4">
              <ScoreRing score={scan.score} grade={scan.grade} />
              <div className="min-w-[220px] flex-1">
                <div className="text-lg font-semibold">{scan.findings.length === 0 ? "No issues found" : `${scan.findings.length} finding${scan.findings.length > 1 ? "s" : ""} to review`}</div>
                <p className="mb-2 text-xs text-[var(--oa-text-secondary)]">Read-only checks. Nothing is changed without your approval.</p>
                <div className="flex flex-wrap gap-1.5" aria-label="Check status">
                  {Object.entries(scan.checks).map(([k, c]) => (
                    <span key={k} title={c.reason || `${c.findings} finding(s)`} className={cx("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]",
                      c.status === "unavailable" ? "border-amber-400/40 bg-amber-400/10" : c.findings ? "border-rose-400/40 bg-rose-400/10" : "border-emerald-500/40 bg-emerald-500/10")}>
                      {c.status === "unavailable" ? <Info className="h-3 w-3" /> : c.findings ? <AlertTriangle className="h-3 w-3" /> : <CheckCircle2 className="h-3 w-3" />}
                      {CHECK_LABEL[k] ?? k}{c.status === "unavailable" && <span className="text-[var(--oa-text-secondary)]"> · {c.reason || "unavailable"}</span>}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Card title="Firewall" tone={scan.firewall.active ? "ok" : scan.firewall.active === false || !scan.firewall.tool ? "bad" : "warn"}>
                {scan.firewall.tool ? <>{scan.firewall.tool}: <b>{scan.firewall.active === null ? "unknown" : scan.firewall.active ? "active" : "inactive"}</b></> : <b>Not installed</b>}
                {scan.firewall.needs_root
                  ? <p className="text-xs text-[var(--oa-text-secondary)]">Status read from the service. Viewing the exact rules needs administrator rights, which Security Center never uses.</p>
                  : scan.firewall.detail && <p className="truncate text-xs text-[var(--oa-text-secondary)]" title={scan.firewall.detail}>{scan.firewall.detail}</p>}
              </Card>
              <Card title="Updates" tone={scan.updates.status === "unavailable" ? undefined : scan.updates.security ? "bad" : scan.updates.pending ? "warn" : "ok"}>
                {scan.updates.status === "unavailable" ? <span className="text-[var(--oa-text-secondary)]">{scan.updates.reason}</span>
                  : <><b>{scan.updates.pending ?? 0}</b> pending, <b>{scan.updates.security ?? 0}</b> security</>}
              </Card>
              <Card title="Disk encryption" tone={scan.disk_encryption.root_encrypted ? "ok" : scan.disk_encryption.root_encrypted === false ? "warn" : undefined}>
                {scan.disk_encryption.status === "unavailable" ? <span className="text-[var(--oa-text-secondary)]">{scan.disk_encryption.reason}</span>
                  : scan.disk_encryption.root_encrypted == null ? "Unknown" : scan.disk_encryption.root_encrypted ? <b>System disk encrypted (LUKS)</b> : <b>Not encrypted</b>}
              </Card>
              <Card title="Recent logins">
                {scan.logins.recent?.length ? <ul className="space-y-0.5 text-xs">{scan.logins.recent.slice(0, 4).map((l, i) => <li key={i} className="truncate font-mono" title={l.line}>{l.line}</li>)}</ul> : <span className="text-[var(--oa-text-secondary)]">No login history available</span>}
              </Card>
              <Card title="Failed logins (24h)" tone={scan.logins.failed_24h == null ? undefined : scan.logins.failed_24h >= 10 ? "bad" : "ok"}>
                {scan.logins.failed_24h == null ? <span className="text-xs text-[var(--oa-text-secondary)]">{scan.logins.failed_note ?? "Unavailable"}</span> : <b>{scan.logins.failed_24h}</b>}
              </Card>
              <Card title="Listening ports" tone={scan.ports.some((p) => p.exposed) ? "warn" : "ok"}>
                <b>{scan.ports.length}</b> total, <b>{scan.ports.filter((p) => p.exposed).length}</b> reachable from the network
              </Card>
            </div>

            <div>
              <h2 className="mb-2 text-sm font-semibold">Findings</h2>
              {scan.findings.length === 0 ? (
                <Empty icon={<CheckCircle2 className="h-8 w-8 text-emerald-500" />} title="Looking good" hint="None of the checks found a problem. Some checks may be unavailable without administrator rights." />
              ) : (
                (["critical", "high", "medium", "low", "info"] as const).filter((s) => grouped[s]).map((s) => (
                  <div key={s} className="mb-3">
                    <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--oa-text-secondary)]">{SEV[s].label} ({grouped[s].length})</h3>
                    <ul className="space-y-2">{grouped[s].map((f) => <FindingCard key={f.id} f={f} onAsk={(x) => void ask(x.title, x.prompt)} />)}</ul>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {scan && tab === "ports" && (
          <div className="p-4">
            {scan.ports_restricted && <p className="mb-2 flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-400/10 px-2.5 py-1.5 text-xs"><Info className="h-3.5 w-3.5" />Some owning processes are hidden because they belong to other users (needs administrator rights).</p>}
            {scan.ports.length === 0 ? <Empty icon={<Network className="h-8 w-8" />} title="No listening ports visible" hint="Either nothing is listening or the system hides it from this user." /> : (
              <table className="w-full text-left text-xs">
                <caption className="sr-only">Listening network ports</caption>
                <thead className="text-[var(--oa-text-secondary)]"><tr><th scope="col" className="py-1.5 pr-2">Port</th><th scope="col">Address</th><th scope="col">Process</th><th scope="col">Reach</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>{scan.ports.map((p) => (
                  <tr key={`${p.address}-${p.port}-${p.proto}`} className="border-t border-[var(--oa-border)]">
                    <td className="py-1.5 pr-2 font-mono font-semibold">{p.port}<span className="ml-1 font-normal text-[var(--oa-text-secondary)]">{p.proto}</span></td>
                    <td className="font-mono">{p.address}</td>
                    <td>{p.process ?? <span className="text-[var(--oa-text-secondary)]">hidden</span>}{p.pid ? <span className="text-[var(--oa-text-secondary)]"> · {p.pid}</span> : null}</td>
                    <td><span className={cx("rounded-full border px-1.5 py-px text-[10px]", p.exposed ? "border-amber-400/50 bg-amber-400/10" : "border-emerald-500/40 bg-emerald-500/10")}>{p.exposed ? "All networks" : "Local only"}</span></td>
                    <td className="text-right"><button type="button" className={btnCls.ghost} onClick={() => void askProcess(p)}><Sparkles className="h-3 w-3" />What is this?</button></td>
                  </tr>))}</tbody>
              </table>
            )}
          </div>
        )}

        {scan && tab === "connections" && (
          <div className="p-4">
            {scan.connections.length === 0 ? <Empty icon={<Globe2 className="h-8 w-8" />} title="No established connections" hint="Nothing is talking to the network right now (or the list is restricted)." /> : (
              <table className="w-full text-left text-xs">
                <caption className="sr-only">Established connections</caption>
                <thead className="text-[var(--oa-text-secondary)]"><tr><th scope="col" className="py-1.5">Process</th><th scope="col">Local</th><th scope="col">Remote</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>{scan.connections.map((c, i) => (
                  <tr key={i} className="border-t border-[var(--oa-border)]">
                    <td className="py-1.5">{c.process ?? <span className="text-[var(--oa-text-secondary)]">hidden</span>}</td>
                    <td className="font-mono">{c.local}</td><td className="font-mono">{c.remote}</td>
                    <td className="text-right"><button type="button" className={btnCls.ghost} onClick={() => void askProcess({ pid: c.pid, process: c.process })}><Sparkles className="h-3 w-3" />What is this?</button></td>
                  </tr>))}</tbody>
              </table>
            )}
          </div>
        )}

        {tab === "startup" && <StartupTab />}
      </div>
      {drawer && <AgentDrawer {...drawer} onClose={() => setDrawer(null)} />}
    </div>
  );
}

function StartupTab() {
  const { data, error, loading, reload, setData } = useGet<Startup>("/api/os/security/startup");
  const [busy, setBusy] = useState<string | null>(null);
  const toggle = async (e: StartupEntry, enabled: boolean) => {
    setBusy(e.id);
    try {
      await api.put(`/api/os/security/startup/autostart/${encodeURIComponent(e.id)}`, { enabled });
      setData((d) => (d ? { ...d, autostart: d.autostart.map((x) => (x.id === e.id ? { ...x, enabled } : x)) } : d));
      toast(`${e.name} will ${enabled ? "start" : "not start"} at login`, undefined, "success");
    } catch (err) {
      toast("Could not change startup entry", errMsg(err), "error");
    } finally {
      setBusy(null);
    }
  };
  if (loading && !data) return <div className="flex h-40 items-center justify-center"><Spinner /></div>;
  if (error) return <ErrorBox error={error} onRetry={() => void reload()} />;
  const items = data?.autostart ?? [];
  return (
    <div className="space-y-5 p-4">
      <section>
        <h2 className="mb-1 text-sm font-semibold">Apps that start when you log in</h2>
        <p className="mb-2 text-xs text-[var(--oa-text-secondary)]">Switching one off only sets the Hidden flag in your own ~/.config/autostart entry; nothing is deleted.</p>
        {items.length === 0 ? <Empty title="No startup apps" hint="No autostart entries were found." /> : (
          <ul className="divide-y divide-[var(--oa-border)] rounded-xl border border-[var(--oa-border)]">
            {items.map((e) => (
              <li key={e.id} className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm font-medium"><span className="truncate">{e.name}</span>
                    {!e.editable && <span className="rounded-full border border-[var(--oa-border)] px-1.5 py-px text-[10px] text-[var(--oa-text-secondary)]">System · read-only</span>}</div>
                  <div className="truncate font-mono text-[11px] text-[var(--oa-text-secondary)]" title={e.exec}>{e.exec || e.comment}</div>
                </div>
                <Switch checked={e.enabled} label={`Start ${e.name} at login`} disabled={!e.editable || busy === e.id} onChange={(v) => void toggle(e, v)} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h2 className="mb-1 text-sm font-semibold">User services enabled at login <span className="text-xs font-normal text-[var(--oa-text-secondary)]">(read-only)</span></h2>
        {!data?.user_services.available ? <p className="text-xs text-[var(--oa-text-secondary)]">Unavailable: {data?.user_services.reason || "systemd user session not found"}</p>
          : data.user_services.services.length === 0 ? <p className="text-xs text-[var(--oa-text-secondary)]">None enabled.</p>
          : <ul className="flex flex-wrap gap-1.5">{data.user_services.services.map((s) => <li key={s.name} className="rounded-full border border-[var(--oa-border)] bg-[var(--oa-hover)] px-2 py-0.5 font-mono text-[11px]">{s.name}</li>)}</ul>}
      </section>
    </div>
  );
}

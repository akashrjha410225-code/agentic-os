"use client";
import React, { useEffect, useState } from "react";
import { CheckCircle2, KeyRound, ShieldCheck, XCircle, Mic } from "lucide-react";
import { api, ApiError, getConn } from "@/os/api";
import { usePrefs } from "@/os/prefs";
import { useAppearance } from "@/os/appearance";
import { toast } from "@/os/toast";
import { useWm } from "@/os/wm";
import { btnCls, cx, ErrorBox, errMsg, inputCls, Modal, Spinner, useGet } from "../_ui";
import { Card, Row, Section, ToggleRow } from "./parts";

/* ---------------- Privacy & Security ---------------- */
export function Privacy({ pinOnly }: { pinOnly?: boolean } = {}) {
  const st = useGet<{ pin_set: boolean; locked_by_default?: boolean }>("/api/os/auth/status");
  const idle = usePrefs((s) => s.prefs.idle_lock_minutes ?? 0);
  const pv = useAppearance((s2) => s2.a.privacy);
  const updA = useAppearance((s2) => s2.update);
  const [mode, setMode] = useState<null | "set" | "change" | "clear">(null);
  const [cur, setCur] = useState(""); const [pin, setPin] = useState(""); const [pin2, setPin2] = useState("");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const close = () => { setMode(null); setCur(""); setPin(""); setPin2(""); setErr(""); };
  const submit = async () => {
    setErr("");
    if (mode !== "clear") {
      if (!/^\d{4,12}$/.test(pin)) return setErr("PIN must be 4–12 digits.");
      if (pin !== pin2) return setErr("PINs don't match.");
    }
    setBusy(true);
    try {
      if (mode === "clear") await api.post("/api/os/auth/clear-pin", { pin: cur });
      else await api.post("/api/os/auth/set-pin", { pin, current_pin: mode === "change" ? cur : undefined });
      toast(mode === "clear" ? "PIN removed" : "PIN saved", undefined, "success");
      close(); await st.reload(true);
    } catch (e) { setErr(e instanceof ApiError && e.status === 429 ? "Too many attempts. Wait a minute." : errMsg(e)); } finally { setBusy(false); }
  };
  const pinSet = st.data?.pin_set;
  const tiers = [
    ["Tier 0", "Read-only actions (search, list, read). Run freely.", "bg-emerald-400"],
    ["Tier 1", "Reversible changes inside your workspace. Run with an audit entry.", "bg-amber-400"],
    ["Tier 2", "Installs, power, system-wide or external actions. Always need your approval.", "bg-rose-500"],
  ];
  const pinRow = (
    <Row label={<span className="flex items-center gap-2"><KeyRound className="h-4 w-4" />Lock-screen PIN</span>} hint={st.loading ? "Checking…" : pinSet ? "A PIN is set" : "No PIN — the lock screen opens without a code"}>
      <div className="flex gap-1.5">
        {pinSet ? <><button type="button" className={btnCls.ghost} onClick={() => setMode("change")}>Change</button><button type="button" className={btnCls.danger} onClick={() => setMode("clear")}>Remove</button></> : <button type="button" disabled={!!st.error && !st.data} className={btnCls.primary} onClick={() => setMode("set")}>Set PIN</button>}
      </div>
    </Row>
  );
  return (
    <>
      <Section title={pinOnly ? "" : "Privacy & Security"}>
        {st.error && !st.data && <ErrorBox error={st.error} onRetry={() => void st.reload()} />}
        <Card>
          {pinRow}
          {!pinOnly && (
            <>
              <Row label="Auto-lock when idle" hint="Lock the screen after inactivity">
                <select aria-label="Idle lock" value={idle} onChange={(e) => usePrefs.getState().set({ idle_lock_minutes: Number(e.target.value) })} className={inputCls}>
                  {[[0, "Never"], [1, "1 minute"], [5, "5 minutes"], [10, "10 minutes"], [15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </Row>
              <ToggleRow label="Lock when the computer wakes from sleep" hint="Detected from a long gap in the desktop clock" checked={pv.lockOnSuspend} onChange={(v) => updA("privacy", { lockOnSuspend: v })} />
              <ToggleRow label="Show notification content on the lock screen" hint="Off: only a count is shown" checked={pv.lockNotifContent} onChange={(v) => updA("privacy", { lockNotifContent: v })} />
            </>
          )}
        </Card>
        {!pinOnly && (
          <>
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--oa-text-secondary)]">How the agent is kept safe</h3>
            <Card>{tiers.map(([t, d, c]) => <Row key={t} label={<span className="flex items-center gap-2"><span className={cx("h-2.5 w-2.5 rounded-full", c)} />{t}</span>} hint={d} />)}
              <Row label={<span className="flex items-center gap-2"><ShieldCheck className="h-4 w-4" />Audit trail</span>} hint="Every agent action is logged."><button type="button" className={btnCls.ghost} onClick={() => useWm.getState().open("agentstudio", { tab: "audit" })}>Open Agent Studio</button></Row>
            </Card>
          </>
        )}
      </Section>
      <Modal open={!!mode} onClose={close} title={mode === "set" ? "Set PIN" : mode === "change" ? "Change PIN" : "Remove PIN"}>
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="space-y-2.5">
          {mode !== "set" && <input autoFocus type="password" inputMode="numeric" value={cur} onChange={(e) => setCur(e.target.value)} placeholder="Current PIN" aria-label="Current PIN" className={inputCls} />}
          {mode !== "clear" && <><input autoFocus={mode === "set"} type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} placeholder="New PIN (4–12 digits)" aria-label="New PIN" className={inputCls} /><input type="password" inputMode="numeric" value={pin2} onChange={(e) => setPin2(e.target.value)} placeholder="Confirm PIN" aria-label="Confirm PIN" className={inputCls} /></>}
          {err && <div role="alert" className="text-xs text-rose-300">{err}</div>}
          <div className="flex justify-end gap-2"><button type="button" className={btnCls.ghost} onClick={close}>Cancel</button><button type="submit" disabled={busy} className={mode === "clear" ? btnCls.danger : btnCls.primary}>{busy ? <Spinner className="h-3 w-3" /> : "Confirm"}</button></div>
        </form>
      </Modal>
    </>
  );
}

/* ---------------- Agent ---------------- */
interface Overview { models?: unknown[]; memory_count?: number; mcp_servers?: { name: string; tools: unknown; status: string }[]; skills?: unknown[] }
const modelName = (m: unknown) => (typeof m === "string" ? m : (m as { name?: string; id?: string })?.name ?? (m as { id?: string })?.id ?? JSON.stringify(m));
export function AgentSection() {
  const [url, setUrl] = useState(""); const [token, setToken] = useState("");
  const [test, setTest] = useState<"idle" | "busy" | "ok" | "fail">("idle"); const [testMsg, setTestMsg] = useState("");
  const ov = useGet<Overview>("/api/os/agent/overview");
  useEffect(() => { const c = getConn(); setUrl(c.brainUrl); setToken(c.token); }, []);
  const save = () => {
    try { localStorage.setItem("openagent_brain_url", url.trim().replace(/\/$/, "")); localStorage.setItem("openagent_token", token.trim()); toast("Connection saved", "Reload the OS for sockets to reconnect.", "success"); void ov.reload(); } catch { toast("Could not save", undefined, "error"); }
  };
  const doTest = async () => {
    setTest("busy"); setTestMsg("");
    try {
      const r = await fetch(`${url.trim().replace(/\/$/, "")}/health`, { headers: { Authorization: `Bearer ${token.trim()}` } });
      setTest(r.ok ? "ok" : "fail"); setTestMsg(r.ok ? `Connected (HTTP ${r.status})` : `HTTP ${r.status} ${r.statusText}`);
    } catch (e) { setTest("fail"); setTestMsg(errMsg(e)); }
  };
  const models = ov.data?.models ?? [];
  return (
    <Section title="Agent" desc="Connection to the AgenticOS brain and the models it can use.">
      <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--oa-text-secondary)]">Brain connection</h3>
      <Card>
        <Row label="Brain URL" stack><input value={url} onChange={(e) => setUrl(e.target.value)} className={inputCls} aria-label="Brain URL" placeholder="http://127.0.0.1:8420" /></Row>
        <Row label="Access token" stack><input type="password" value={token} onChange={(e) => setToken(e.target.value)} className={inputCls} aria-label="Access token" autoComplete="off" /></Row>
        <Row label={test === "idle" ? "Not tested" : test === "busy" ? "Testing…" : <span className={cx("flex items-center gap-1.5", test === "ok" ? "text-emerald-300" : "text-rose-300")}>{test === "ok" ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}{testMsg}</span>}>
          <div className="flex gap-1.5"><button type="button" className={btnCls.ghost} onClick={() => void doTest()} disabled={test === "busy"}>Test connection</button><button type="button" className={btnCls.primary} onClick={save}>Save</button></div>
        </Row>
      </Card>
      <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--oa-text-secondary)]">Models</h3>
      <Card>
        {ov.loading && !ov.data ? <Row label={<Spinner />} /> : ov.error ? <ErrorBox error={ov.error} onRetry={() => void ov.reload()} /> : models.length === 0 ? <Row label={<span className="text-[var(--oa-text-secondary)]">No models reported</span>} /> : models.map((m, i) => <Row key={i} label={<span className="font-mono text-xs">{modelName(m)}</span>} />)}
        {ov.data && <Row label="Memories stored"><span className="text-sm">{ov.data.memory_count ?? 0}</span></Row>}
      </Card>
      <Card><Row label={<span className="flex items-center gap-2"><Mic className="h-4 w-4" />Voice</span>} hint="Listener mode and voice controls live in the Agent app."><button type="button" className={btnCls.ghost} onClick={() => useWm.getState().open("agent")}>Open Agent</button></Row></Card>
    </Section>
  );
}

/* ---------------- About ---------------- */
interface Info { hostname: string; os: string; kernel: string; arch: string; cpu_model: string; cpu_cores: number; cpu_threads: number; ram_total: number; boot_time: number; uptime_s: number; user: string; shell: string; display_server: string; python: string }
const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`;
export function About() {
  const { data, error, loading, reload } = useGet<Info>("/api/os/system/info");
  const userName = usePrefs((s) => s.prefs.user_name ?? "");
  if (loading && !data) return <div className="flex justify-center p-10"><Spinner /></div>;
  const rows: [string, string | undefined][] = data ? [["Hostname", data.hostname], ["Operating system", data.os], ["Kernel", data.kernel], ["Architecture", data.arch], ["Processor", `${data.cpu_model} (${data.cpu_cores} cores / ${data.cpu_threads} threads)`], ["Memory", data.ram_total ? gb(data.ram_total) : undefined], ["User", data.user], ["Shell", data.shell], ["Display server", data.display_server], ["Uptime", `${Math.floor(data.uptime_s / 86400)}d ${Math.floor((data.uptime_s % 86400) / 3600)}h ${Math.floor((data.uptime_s % 3600) / 60)}m`], ["Python", data.python]] : [];
  return (
    <Section title="About" desc="AgenticOS — an agentic desktop shell.">
      <Card><Row label="Display name" hint="Shown on the lock screen and greetings"><input aria-label="Display name" defaultValue={userName} onBlur={(e) => usePrefs.getState().set({ user_name: e.target.value.trim() })} className={inputCls} placeholder="Your name" /></Row></Card>
      {error && !data ? <ErrorBox error={error} onRetry={() => void reload()} /> : <Card>{rows.filter(([, v]) => v).map(([k, v]) => <Row key={k} label={k}><span className="max-w-[18rem] break-words text-right text-sm text-[var(--oa-text-secondary)]">{v}</span></Row>)}</Card>}
    </Section>
  );
}

"use client";
import React, { useEffect, useRef, useState } from "react";
import { Download, FileUp, ImageIcon, RotateCcw, Trash2, Volume2 } from "lucide-react";
import { useAppearance } from "@/os/appearance";
import { usePrefs } from "@/os/prefs";
import { api } from "@/os/api";
import { toast } from "@/os/toast";
import { Avatar } from "@/shell/Avatar";
import { btnCls, cx, errMsg, inputCls, Modal, useGet } from "../_ui";
import { Card, PageHead, Row, SegRow, SelectRow, SliderRow, Sub, ToggleRow } from "./parts";
import { EMOJIS, FilePicker } from "./pickers";
import { AgentSection, Privacy } from "./misc";

const PULSE_CATS: [keyof NonNullable<ReturnType<typeof usePrefsPulse>>, string, string][] = [
  ["cpu", "CPU", "Sustained high load or a runaway process"], ["memory", "Memory", "Low available RAM or heavy swap"],
  ["disk", "Disk", "Partitions nearly full"], ["battery", "Battery", "Low charge while unplugged"],
  ["services", "Services", "Failed systemd units"], ["calendar", "Calendar", "Upcoming events and tasks due"],
];
const PULSE_DEFAULT = { enabled: true, cpu: true, memory: true, disk: true, battery: true, services: true, calendar: true };
function usePrefsPulse() { return { ...PULSE_DEFAULT, ...(usePrefs.getState().prefs.pulse ?? {}) }; }

export function AgentVoicePage() {
  const ag = useAppearance((s) => s.a.agent);
  const upd = useAppearance((s) => s.update);
  const reset = useAppearance((s) => s.resetGroup);
  const prefs = usePrefs((s) => s.prefs);
  const setPref = usePrefs((s) => s.set);
  const u = (p: Partial<typeof ag>) => upd("agent", p);
  const pulse = { ...PULSE_DEFAULT, ...(prefs.pulse ?? {}) };
  const setPulse = (p: Partial<typeof PULSE_DEFAULT>) => setPref({ pulse: { ...pulse, ...p } });
  const hud = prefs.show_action_hud !== false;
  const status = useGet<{ fired_total?: number; snoozed?: unknown; [k: string]: unknown }>("/api/os/pulse/status");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    if (typeof speechSynthesis === "undefined") return;
    const l = () => setVoices(speechSynthesis.getVoices());
    l();
    speechSynthesis.addEventListener("voiceschanged", l);
    return () => speechSynthesis.removeEventListener("voiceschanged", l);
  }, []);
  const speak = () => {
    if (typeof speechSynthesis === "undefined") return toast("Speech synthesis isn't available in this browser", undefined, "warning");
    speechSynthesis.cancel();
    const t = new SpeechSynthesisUtterance("Hello, I'm your agent. This is how I sound.");
    t.rate = ag.speechRate;
    const v = voices.find((x) => x.name === ag.voiceName);
    if (v) t.voice = v;
    speechSynthesis.speak(t);
  };
  const testPulse = async () => { try { await api.post("/api/os/pulse/test", {}); toast("Test suggestion sent", undefined, "success"); setTimeout(() => void status.reload(true), 800); } catch (e) { toast("Pulse test failed", errMsg(e), "error"); } };
  const snoozed = status.data?.snoozed;
  return (
    <>
      <PageHead title="Agent & voice" desc="How the agent listens, speaks, acts and offers suggestions." onReset={() => { reset("agent"); setPref({ show_action_hud: true, pulse: PULSE_DEFAULT }); }} />
      <Sub>Voice</Sub>
      <Card>
        <Row label="Wake word" hint="Phrase that wakes the voice agent (applied by the voice listener)"><input aria-label="Wake word" className={cx(inputCls, "w-44")} value={ag.wakeWord} onChange={(e) => u({ wakeWord: e.target.value })} /></Row>
        <ToggleRow label="Start listening at login" checked={ag.voiceAtStart} onChange={(v) => u({ voiceAtStart: v })} />
        <ToggleRow label="Speak replies aloud" checked={ag.speakReplies} onChange={(v) => u({ speakReplies: v })} />
        <SliderRow label="Speech rate" min={0.5} max={2} step={0.1} value={ag.speechRate} suffix="×" onChange={(v) => u({ speechRate: v })} />
        <SelectRow label="Voice" hint={voices.length ? undefined : "No browser voices available"} value={ag.voiceName} onChange={(v) => u({ voiceName: v })} options={[{ id: "", label: "Default voice" }, ...voices.map((v) => ({ id: v.name, label: `${v.name} (${v.lang})` }))]} />
        <Row label="Preview"><button type="button" className={btnCls.ghost} onClick={speak}><Volume2 className="h-3.5 w-3.5" />Speak a sample</button></Row>
      </Card>
      <Sub>Autonomy &amp; transparency</Sub>
      <Card>
        <ToggleRow label="Show action HUD" hint="Live overlay showing what the agent is doing" checked={hud} onChange={(v) => setPref({ show_action_hud: v })} />
        <SegRow label="Default autonomy" hint="Stored preference (no live safety-mode endpoint yet)" value={ag.autonomy} onChange={(v) => u({ autonomy: v })}
          options={[{ id: "default", label: "Ask first" }, { id: "accept-writes", label: "Accept writes" }, { id: "autonomous", label: "Autonomous" }]} />
      </Card>
      <Sub>Proactive suggestions (Pulse)</Sub>
      <Card>
        <ToggleRow label="Proactive suggestions" hint="The agent notices problems and offers help" checked={pulse.enabled} onChange={(v) => setPulse({ enabled: v })} />
        {PULSE_CATS.map(([k, l, h]) => <ToggleRow key={k} label={l} hint={h} checked={!!pulse[k]} onChange={(v) => setPulse({ [k]: v })} />)}
        <Row label="Status" hint={status.error ? "Pulse service not reachable" : undefined}>
          <span className="text-sm text-[var(--oa-text-secondary)]">{status.data ? `${status.data.fired_total ?? 0} fired · ${Array.isArray(snoozed) ? snoozed.length : snoozed && typeof snoozed === "object" ? Object.keys(snoozed as object).length : Number(snoozed ?? 0)} snoozed` : status.loading ? "…" : "—"}</span>
        </Row>
        <Row label="Try it"><button type="button" className={btnCls.ghost} onClick={() => void testPulse()}>Send a test suggestion</button></Row>
      </Card>
      <Sub>Connection &amp; models</Sub>
      <AgentSection />
    </>
  );
}

/* ----------------------------- Accounts ----------------------------- */
export function AccountsPage() {
  const name = usePrefs((s) => s.prefs.user_name) ?? "";
  const avatar = usePrefs((s) => s.prefs.avatar);
  const set = usePrefs((s) => s.set);
  const [pick, setPick] = useState(false);
  const [draft, setDraft] = useState(name);
  useEffect(() => setDraft(name), [name]);
  return (
    <>
      <PageHead title="Accounts" desc="Your profile on this desktop." />
      <Card>
        <Row label="Avatar" stack>
          <div className="flex flex-wrap items-center gap-3">
            <Avatar value={avatar} size={64} />
            <div className="min-w-0 flex-1">
              <div className="grid max-h-24 grid-cols-12 gap-0.5 overflow-y-auto">{EMOJIS.map((e) => <button key={e} type="button" aria-label={`Avatar ${e}`} className={cx("rounded p-0.5 text-lg hover:bg-[var(--oa-hover)]", avatar === `emoji:${e}` && "bg-[var(--oa-accent)]/30")} onClick={() => set({ avatar: `emoji:${e}` })}>{e}</button>)}</div>
              <div className="mt-2 flex gap-2"><button type="button" className={btnCls.ghost} onClick={() => setPick(true)}><ImageIcon className="h-3.5 w-3.5" />Choose image…</button>{avatar && <button type="button" className={btnCls.ghost} onClick={() => set({ avatar: "" })}><Trash2 className="h-3.5 w-3.5" />Remove</button>}</div>
            </div>
          </div>
        </Row>
        <Row label="Display name" hint="Shown on the lock screen and in greetings"><input aria-label="Display name" className={cx(inputCls, "w-48")} value={draft} placeholder="Your name" onChange={(e) => setDraft(e.target.value)} onBlur={() => draft.trim() !== name && set({ user_name: draft.trim() })} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} /></Row>
      </Card>
      <Sub>Lock-screen PIN</Sub>
      <Privacy pinOnly />
      <FilePicker open={pick} onClose={() => setPick(false)} title="Choose avatar image" onPick={(p) => { set({ avatar: `img:${p}` }); setPick(false); }} />
    </>
  );
}

/* ----------------------------- Backup & reset ----------------------------- */
const LS_KEYS = ["agenticos_appearance_v1", "agenticos_css_cache", "agenticos_wm_v2", "agenticos_win_pos", "agenticos_last_dark_theme", "agenticos_prefs"];
export function BackupPage() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [confirm, setConfirm] = useState(false);
  const [text, setText] = useState("");
  const exportAll = () => {
    const prefs = { ...usePrefs.getState().prefs };
    const body = JSON.stringify({ kind: "agenticos-settings", version: 1, exported: new Date().toISOString(), appearance: useAppearance.getState().a, prefs }, null, 2);
    const url = URL.createObjectURL(new Blob([body], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url; a.download = "agenticos-settings.json"; a.click();
    URL.revokeObjectURL(url);
  };
  const importAll = async (f: File) => {
    try {
      const j = JSON.parse(await f.text());
      if (j.appearance) { const r = useAppearance.getState().importJson(JSON.stringify(j.appearance)); if (!r.ok) throw new Error(r.error); }
      else if (j.kind !== "agenticos-settings") { const r = useAppearance.getState().importJson(JSON.stringify(j)); if (!r.ok) throw new Error(r.error); }
      if (j.prefs && typeof j.prefs === "object") { const { appearance: _ap, ...rest } = j.prefs as Record<string, unknown>; void _ap; usePrefs.getState().set(rest); }
      toast("Settings imported", undefined, "success");
    } catch (e) { toast("Import failed", errMsg(e), "error"); }
  };
  const resetAll = () => {
    const keys = Object.keys(usePrefs.getState().prefs);
    usePrefs.getState().set(Object.fromEntries(keys.map((k) => [k, null])));
    useAppearance.getState().reset();
    setTimeout(() => {
      LS_KEYS.filter((k) => k !== "agenticos_prefs").forEach((k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } });
      try { localStorage.setItem("agenticos_prefs", "{}"); } catch { /* ignore */ }
      location.reload();
    }, 900);
  };
  return (
    <>
      <PageHead title="Backup & reset" desc="Move your setup between machines or start fresh." />
      <Card>
        <Row label="Export all settings" hint="Appearance, shortcuts, defaults, startup apps and other preferences as JSON"><button type="button" className={btnCls.primary} onClick={exportAll}><Download className="h-3.5 w-3.5" />Export</button></Row>
        <Row label="Import settings" hint="Merges a previously exported file"><button type="button" className={btnCls.ghost} onClick={() => fileRef.current?.click()}><FileUp className="h-3.5 w-3.5" />Import…</button>
          <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" aria-label="Import settings file" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importAll(f); e.target.value = ""; }} /></Row>
      </Card>
      <Sub>Reset</Sub>
      <Card>
        <Row label="Reset appearance" hint="Icons, dock, panel, windows, theme, fonts, sounds, shortcuts… back to defaults"><button type="button" className={btnCls.ghost} onClick={() => { useAppearance.getState().reset(); toast("Appearance reset", undefined, "success"); }}><RotateCcw className="h-3.5 w-3.5" />Reset</button></Row>
        <Row label="Reset everything" hint="Also clears wallpaper, pinned apps, name, avatar, default apps and saved window layout, then reloads"><button type="button" className={btnCls.danger} onClick={() => { setText(""); setConfirm(true); }}>Reset everything…</button></Row>
      </Card>
      <Modal open={confirm} onClose={() => setConfirm(false)} title="Reset everything?">
        <p className="mb-3 text-sm text-[var(--oa-text-secondary)]">This erases all personalisation and preferences on this desktop. Type <b>RESET</b> to confirm.</p>
        <input aria-label="Type RESET to confirm" className={cx(inputCls, "mb-3")} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="flex justify-end gap-2"><button type="button" className={btnCls.ghost} onClick={() => setConfirm(false)}>Cancel</button><button type="button" className={btnCls.danger} disabled={text !== "RESET"} onClick={resetAll}>Erase and reload</button></div>
      </Modal>
    </>
  );
}

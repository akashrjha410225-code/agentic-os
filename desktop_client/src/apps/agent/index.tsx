"use client";

import React, { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { ArrowUp, Bot, CheckCircle2, Loader2, OctagonX, Eye, Sparkles, Trash2, XCircle, Zap } from "lucide-react";
import { VoiceOrb } from "@/components/VoiceOrb";
import { useBrain } from "@/os/brain";
import { lensToPrompt, useLens } from "@/os/lens";
import { Markdown } from "@/os/Markdown";
import type { AppProps } from "@/os/types";
import { useWm } from "@/os/wm";

const SUGGESTIONS = [
  "What's using the most CPU right now?",
  "Summarize my Downloads folder",
  "Create a task to review logs tomorrow 9am",
  "Open the terminal and show disk usage",
  "Find large files in my home directory",
  "What do you remember about me?",
];

const ACTIVE = new Set(["running", "planning", "queued", "started", "completing", "pending"]);

export default function AgentApp({ win }: AppProps) {
  const { messages, tasks, sendPrompt, listenerState, cycleListenerState, audioRms, isSpeaking, connected, triggerPanic, lastToolEvent, skills } = useBrain();
  const [text, setText] = useState("");
  const [cleared, setCleared] = useState(0);
  const lens = useLens();
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const active = tasks.filter((t) => ACTIVE.has(String(t.status)));
  const shown = messages.slice(cleared);

  useEffect(() => { useWm.getState().setTitle(win.id, "Agent"); }, [win.id]);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [shown.length, active.length]);
  useEffect(() => { inputRef.current?.focus(); }, []);
  // Context Lens: a draft/context handed over from "Ask about this window"
  useEffect(() => { if (lens.draft) { setText(lens.draft); lens.setDraft(""); } inputRef.current?.focus(); }, [lens.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = () => {
    if (!text.trim() || !connected) return;
    sendPrompt(lensToPrompt(lens.context, text.trim()));
    lens.setContext(null);
    setText("");
    if (inputRef.current) inputRef.current.style.height = "auto";
  };
  const slash = text.startsWith("/") ? skills.filter((s) => s.name.startsWith(text.slice(1).split(" ")[0])).slice(0, 5) : [];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between border-b border-[var(--oa-border)] px-3 py-2">
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <span className={`h-2 w-2 rounded-full ${connected ? "bg-emerald-400" : "bg-red-500"}`} />
          {connected ? (active.length ? `Working on ${active.length} task${active.length > 1 ? "s" : ""}…` : "Ready") : "Brain offline. Reconnecting…"}
        </div>
        <div className="flex items-center gap-2">
          <VoiceOrb state={listenerState} rms={audioRms} isSpeaking={isSpeaking} onCycle={cycleListenerState} compact />
          <button className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-[var(--oa-text-primary)] disabled:pointer-events-none disabled:opacity-30" title="Clear conversation" aria-label="Clear conversation" disabled={shown.length === 0} onClick={() => setCleared(messages.length)}><Trash2 className="h-4 w-4" /></button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-auto p-4">
        {shown.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-5 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 shadow-lg shadow-indigo-500/30"><Sparkles className="h-8 w-8 text-white" /></div>
            <div><div className="text-lg font-semibold">How can I help?</div><div className="text-xs text-slate-400">I can see and operate this computer — files, apps, processes, browser, calendar — with your approval for risky actions.</div></div>
            <div className="flex max-w-md flex-wrap justify-center gap-2">
              {SUGGESTIONS.map((s) => <button key={s} disabled={!connected} title={connected ? undefined : "The brain is offline"} onClick={() => sendPrompt(s)} className="oa-btn rounded-full px-3 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-50">{s}</button>)}
            </div>
          </div>
        )}
        {shown.map((m) => (
          <motion.div key={m.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
            {m.role === "system" ? (
              <div className="mx-auto rounded-full bg-red-500/15 px-3 py-1 text-xs text-red-300">{m.content}</div>
            ) : (
              <div className={`min-w-0 max-w-[88%] break-words rounded-2xl px-3.5 py-2.5 [overflow-wrap:anywhere] ${m.role === "user" ? "bg-[var(--oa-accent)] text-[var(--oa-accent-text,#fff)]" : "bg-[var(--oa-hover)]"}`}>
                {m.role === "assistant" && <div className="mb-1 flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-slate-500"><Bot className="h-3 w-3" /> {m.loop_used === "deep" ? "deep reasoning" : "agent"}
                  {m.timings?.total_ms != null && (
                    <span title={`path: ${m.timings.path}`} className={`ml-auto flex items-center gap-1 rounded-full px-1.5 py-0.5 normal-case tracking-normal ${m.timings.path === "instant" ? "bg-emerald-500/15 text-emerald-300" : "bg-white/8 text-slate-400"}`}>
                      <Zap className="h-2.5 w-2.5" /> {m.timings.total_ms < 1000 ? `${Math.round(m.timings.total_ms)} ms` : `${(m.timings.total_ms / 1000).toFixed(1)} s`}{m.timings.path === "instant" ? " · instant" : ""}
                    </span>
                  )}</div>}
                {m.role === "user" ? <div className="whitespace-pre-wrap text-[13px]">{m.content}{m.source === "voice" && <span className="ml-2 text-[10px] opacity-70">🎙</span>}</div> : <Markdown text={m.content} />}
              </div>
            )}
          </motion.div>
        ))}
        {connected && active.length === 0 && shown.length > 0 && shown[shown.length - 1].role === "user" && (
          <div className="flex justify-start" role="status" aria-label="The agent is thinking">
            <div className="flex items-center gap-2 rounded-2xl bg-[var(--oa-hover)] px-3.5 py-2.5 text-xs text-[var(--oa-text-secondary)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--oa-accent)]" /> Thinking…
            </div>
          </div>
        )}
        {active.map((t) => (
          <motion.div key={t.task_id} initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="oa-glass-subtle space-y-2 p-3">
            <div className="flex items-center gap-2 text-xs"><Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--oa-accent)]" /><span className="min-w-0 flex-1 truncate text-slate-300">{t.prompt || "Working…"}</span>
              <button className="text-red-400 hover:text-red-300" onClick={triggerPanic} aria-label="Stop all agent tasks" title="Stop all agent tasks"><OctagonX className="h-4 w-4" /></button></div>
            {t.steps && t.steps.length > 0 && (
              <ol className="space-y-1 border-l border-white/10 pl-3 text-[11px] text-slate-400">
                {t.steps.slice(-5).map((s, i) => <li key={i}>{s.phase ?? "step"} {s.planned_tools?.length ? <span className="text-slate-500">→ {s.planned_tools.join(", ")}</span> : null}</li>)}
              </ol>
            )}
            {lastToolEvent && <div className="font-mono text-[10px] text-slate-500">{lastToolEvent}</div>}
          </motion.div>
        ))}
        <div ref={endRef} />
      </div>

      <div className="border-t border-[var(--oa-border)] p-3">
        {slash.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">{slash.map((s) => <button key={s.name} className="oa-btn" onClick={() => setText(`/${s.name} `)} title={s.description}>/{s.name}</button>)}</div>
        )}
        {lens.context && (
          <div className="mb-2 flex items-center gap-2 rounded-xl bg-[var(--oa-accent)]/15 px-3 py-1.5 text-xs text-slate-200">
            <Eye className="h-3.5 w-3.5 text-[var(--oa-accent)]" />
            <span className="min-w-0 flex-1 truncate">Looking at <b>{lens.context.appName}</b> — {lens.context.detail ?? lens.context.title}{lens.context.selection ? ` · “${lens.context.selection.length > 40 ? lens.context.selection.slice(0, 40) + "…" : lens.context.selection}”` : ""}</span>
            <button aria-label="Remove context" onClick={() => lens.setContext(null)} className="text-slate-400 hover:text-[var(--oa-text-primary)]"><XCircle className="h-3.5 w-3.5" /></button>
          </div>
        )}
        <div className="flex items-end gap-2 rounded-2xl border border-[var(--oa-border)] bg-black/25 p-2 focus-within:border-[var(--oa-accent)]">
          <textarea ref={inputRef} value={text} rows={1} placeholder={connected ? "Ask or tell your OS to do something…  (/ for skills)" : "Waiting for the brain to come back…"} aria-label="Message the agent"
            onChange={(e) => { setText(e.target.value); e.target.style.height = "auto"; e.target.style.height = Math.min(140, e.target.scrollHeight) + "px"; }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
            className="max-h-36 flex-1 resize-none bg-transparent px-2 py-1.5 text-[13px] outline-none placeholder:text-slate-500" />
          <button onClick={send} disabled={!text.trim() || !connected} aria-label="Send" className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--oa-accent)] text-white transition disabled:opacity-30"><ArrowUp className="h-4 w-4" /></button>
        </div>
      </div>
    </div>
  );
}

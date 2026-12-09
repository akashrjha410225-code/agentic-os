"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bot, FileText, FolderOpen, Lock, Search, StickyNote, Cpu, Zap, CheckSquare, Command, Sparkles } from "lucide-react";
import { api } from "@/os/api";
import { useBrain } from "@/os/brain";
import { APPS } from "@/os/registry";
import { useUi } from "@/os/ui";
import { useAppearance } from "@/os/appearance";
import { askAboutWindow } from "@/os/lens";
import { resolveIcon } from "@/os/icons";
import { bindingsOf, prettyCombo } from "@/os/shortcuts";
import { getDefaultApp } from "@/os/defaults";
import { useWm, workspaceCount } from "@/os/wm";
import { AppIcon } from "./AppIcon";

interface Item { id: string; group: string; label: string; hint?: string; icon: React.ReactNode; run: () => void }

export function CommandPalette() {
  const open = useUi((s) => s.palette);
  const setPalette = useUi((s) => s.setPalette);
  const lock = useUi((s) => s.lock);
  const wm = useWm();
  const ap = useAppearance((s2) => s2.a);
  const { sendPrompt, skills, triggerPanic } = useBrain();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [remote, setRemote] = useState<Item[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  const close = useCallback(() => setPalette(false), [setPalette]);
  const ask = useCallback((text: string) => { wm.open("agent"); sendPrompt(text); close(); }, [wm, sendPrompt, close]);

  useEffect(() => {
    if (open) { setQ(""); setSel(0); setRemote([]); setTimeout(() => inputRef.current?.focus(), 20); }
  }, [open]);

  const commands: Item[] = useMemo(() => [
    { id: "c-lens", group: "Commands", label: "Ask about this window", hint: prettyCombo(bindingsOf("ask-about-window")[0] ?? ""), icon: <Sparkles className="h-4 w-4 text-[var(--oa-accent)]" />, run: () => { close(); setTimeout(() => askAboutWindow(), 30); } },
    { id: "c-lock", group: "Commands", label: "Lock screen", hint: prettyCombo(bindingsOf("lock")[0] ?? ""), icon: <Lock className="h-4 w-4" />, run: () => { close(); lock(); } },
    { id: "c-panic", group: "Commands", label: "Panic stop — halt all agent tasks", hint: prettyCombo(bindingsOf("panic")[0] ?? ""), icon: <Zap className="h-4 w-4 text-red-400" />, run: () => { triggerPanic(); close(); } },
    { id: "c-min", group: "Commands", label: "Show desktop (minimize all)", hint: prettyCombo(bindingsOf("show-desktop")[0] ?? ""), icon: <Command className="h-4 w-4" />, run: () => { wm.minimizeAll(); close(); } },
    ...Array.from({ length: workspaceCount() }, (_, i) => i).map((i) => ({ id: `c-ws${i}`, group: "Commands", label: `Switch to workspace ${i + 1}`, hint: prettyCombo(bindingsOf(`ws-${i + 1}`)[0] ?? ""), icon: <Command className="h-4 w-4" />, run: () => { wm.switchWorkspace(i); close(); } })),
    ...skills.map((s) => ({ id: `s-${s.name}`, group: "Skills", label: `/${s.name}`, hint: s.description?.slice(0, 60), icon: <Sparkles className="h-4 w-4 text-violet-300" />, run: () => ask(`/${s.name}`) })),
  ], [wm, close, lock, triggerPanic, skills, ask]);

  const needle = q.trim().toLowerCase();
  const askMode = needle.startsWith("?") || needle.startsWith("ask ");

  useEffect(() => {
    if (!open || needle.length < 2 || askMode) { setRemote([]); return; }
    const id = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const r = await api.get<Record<string, any[]>>(`/api/os/search?q=${encodeURIComponent(q.trim())}&limit=6`);
        if (id !== seq.current) return;
        const out: Item[] = [];
        (r.files ?? []).forEach((f: any) => out.push({ id: `f-${f.path}`, group: "Files", label: f.name ?? f.path, hint: String(f.path).replace(/\/[^/]*$/, "") || "/", icon: <FileText className="h-4 w-4 text-amber-300" />,
          run: () => { if (f.type === "dir" || f.is_dir) wm.open("files", { path: f.path }); else wm.open(getDefaultApp(String(f.name ?? f.path)) ?? "editor", { path: f.path }); close(); } }));
        (r.notes ?? []).forEach((n: any) => out.push({ id: `n-${n.id}`, group: "Notes", label: n.title || "Untitled", hint: String(n.body ?? "").slice(0, 70), icon: <StickyNote className="h-4 w-4 text-yellow-300" />, run: () => { wm.open("notes", { id: n.id }); close(); } }));
        (r.tasks ?? []).forEach((t2: any) => out.push({ id: `t-${t2.id}`, group: "Tasks", label: t2.title, icon: <CheckSquare className="h-4 w-4 text-lime-300" />, run: () => { wm.open("tasks"); close(); } }));
        (r.processes ?? []).forEach((p: any) => out.push({ id: `p-${p.pid}`, group: "Processes", label: `${p.name} (${p.pid})`, hint: p.user ? `${p.user} · open in Monitor` : "Open in Monitor", icon: <Cpu className="h-4 w-4 text-emerald-300" />, run: () => { wm.open("monitor", { tab: "processes", q: String(p.pid) }); close(); } }));
        (r.memory ?? []).forEach((m: any, i: number) => out.push({ id: `m-${i}`, group: "Memory", label: String(m.text ?? m.content ?? m).slice(0, 80), icon: <Bot className="h-4 w-4 text-violet-300" />, run: () => ask(`What do you remember about: ${q.trim()}`) }));
        setRemote(out);
      } catch { /* offline */ }
    }, 180);
    return () => clearTimeout(t);
  }, [q, needle, open, askMode, wm, close, ask]);

  const items: Item[] = useMemo(() => {
    const prompt = askMode ? q.replace(/^(\?|ask\s+)/i, "").trim() : q.trim();
    const askItem: Item | null = prompt ? { id: "ask", group: "Agent", label: `Ask the agent: “${prompt}”`, hint: askMode ? "Enter" : "Agent", icon: <Bot className="h-4 w-4 text-[var(--oa-accent)]" />, run: () => ask(prompt) } : null;
    if (askMode) return askItem ? [askItem] : [];
    const apps: Item[] = APPS.filter((a) => !needle || [a.name, resolveIcon(ap, a.id).name, a.category, ...(a.keywords ?? [])].join(" ").toLowerCase().includes(needle))
      .map((a) => ({ id: `a-${a.id}`, group: "Apps", label: resolveIcon(ap, a.id).name, hint: a.category, icon: <AppIcon appId={a.id} size={22} />, run: () => { wm.open(a.id); close(); } }));
    const cmds = commands.filter((c) => !needle || c.label.toLowerCase().includes(needle.replace(/^>\s*/, "")));
    const list = needle ? [...apps.slice(0, 6), ...cmds.slice(0, 5), ...remote] : [...apps.slice(0, 8), ...cmds.slice(0, 3)];
    if (askItem) list.push(askItem);
    return list;
  }, [needle, askMode, q, commands, remote, wm, close, ask, ap]);

  useEffect(() => setSel(0), [q]);
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => { listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [sel, open]);
  if (!open) return null;

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); items[sel]?.run(); }
  };

  let lastGroup = "";
  return (
    <div className="oa-fade fixed inset-0 z-[9500] flex items-start justify-center bg-black/50 pt-[14vh] backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="oa-glass oa-pop w-[92vw] max-w-2xl overflow-hidden" style={{ borderRadius: 20 }}>
        <div className="flex items-center gap-3 border-b border-[var(--oa-border)] px-4">
          <Search className="h-5 w-5 text-[var(--oa-text-secondary)]" />
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey}
            role="combobox" aria-expanded aria-controls="oa-palette-list" aria-label="Search or ask the agent" aria-activedescendant={items[sel] ? `oa-pal-${sel}` : undefined}
            placeholder="Search apps, files, notes… or type ? to ask the agent" className="h-14 flex-1 bg-transparent text-base outline-none placeholder:text-[var(--oa-text-secondary)]" />
          <kbd className="rounded border border-[var(--oa-border)] px-1.5 py-0.5 text-[10px] text-[var(--oa-text-secondary)]">Esc</kbd>
        </div>
        <ul ref={listRef} id="oa-palette-list" className="max-h-[52vh] overflow-auto p-2" role="listbox" aria-label="Results">
          {items.length === 0 && <li className="p-6 text-center text-sm text-[var(--oa-text-secondary)]">No matches. Type <b>?</b> followed by a question to ask the agent.</li>}
          {items.map((it, i) => {
            const header = it.group !== lastGroup ? (lastGroup = it.group) : null;
            return (
              <React.Fragment key={it.id}>
                {header && <li className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--oa-text-secondary)]">{header}</li>}
                <li role="option" id={`oa-pal-${i}`} aria-selected={i === sel} onMouseEnter={() => setSel(i)} onClick={it.run}
                  className={`flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-sm ${i === sel ? "bg-[var(--oa-accent)] text-white" : "text-[var(--oa-text-primary)]"}`}>
                  <span className={`shrink-0 ${i === sel ? "[&_svg]:!text-white" : ""}`}>{it.icon}</span>
                  <span className="min-w-0 flex-1 truncate">{it.label}</span>
                  {it.hint && <span className={`max-w-[40%] truncate text-xs ${i === sel ? "text-white/80" : "text-[var(--oa-text-secondary)]"}`}>{it.hint}</span>}
                </li>
              </React.Fragment>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

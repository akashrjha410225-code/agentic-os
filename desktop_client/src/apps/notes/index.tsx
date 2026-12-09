"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, Eye, ListChecks, Pencil, Pin, PinOff, Plus, Search, Sparkles, StickyNote, Trash2, Check, Tag } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { toast } from "@/os/toast";
import { btnCls, cx, Empty, ErrorBox, errMsg, inputCls, Spinner } from "../_ui";
import { Markdown } from "./markdown";

interface Note {
  id: string;
  title: string;
  body: string;
  tags: string[];
  pinned: boolean;
  color: string | null;
  created_at: string;
  updated_at: string;
}

const COLORS: { id: string; css: string }[] = [
  { id: "", css: "transparent" },
  { id: "yellow", css: "#facc15" },
  { id: "green", css: "#4ade80" },
  { id: "blue", css: "#60a5fa" },
  { id: "pink", css: "#f472b6" },
  { id: "purple", css: "#a78bfa" },
  { id: "orange", css: "#fb923c" },
];
const colorCss = (c?: string | null) => COLORS.find((x) => x.id === (c || ""))?.css ?? "transparent";

function rel(ts: string) {
  const d = new Date(ts);
  if (isNaN(+d)) return "";
  const diff = (Date.now() - +d) / 1000;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export default function NotesApp({ win }: AppProps) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [selId, setSelId] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState<"idle" | "dirty" | "saving" | "saved">("idle");
  const [mobileEditor, setMobileEditor] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [agentBusy, setAgentBusy] = useState<"" | "sum" | "tasks">("");
  const [agentReply, setAgentReply] = useState("");
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const pending = useRef<Record<string, Partial<Note>>>({});
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.get<Note[] | { notes: Note[] }>("/api/os/notes");
      const list = Array.isArray(r) ? r : r.notes ?? [];
      setNotes(list);
      setError("");
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const flush = useCallback(async (id: string) => {
    const patch = pending.current[id];
    if (!patch) return;
    delete pending.current[id];
    clearTimeout(timers.current[id]);
    setSaving("saving");
    try {
      const saved = await api.put<Note>(`/api/os/notes/${id}`, patch);
      if (saved && typeof saved === "object" && "id" in saved) setNotes((ns) => ns.map((n) => (n.id === id ? { ...n, updated_at: saved.updated_at ?? n.updated_at } : n)));
      setSaving(Object.keys(pending.current).length ? "dirty" : "saved");
    } catch (e) {
      setSaving("dirty");
      toast("Could not save note", errMsg(e), "error");
    }
  }, []);

  const patchNote = useCallback(
    (id: string, patch: Partial<Note>, immediate = false) => {
      setNotes((ns) => ns.map((n) => (n.id === id ? { ...n, ...patch } : n)));
      pending.current[id] = { ...pending.current[id], ...patch };
      setSaving("dirty");
      clearTimeout(timers.current[id]);
      if (immediate) void flush(id);
      else timers.current[id] = setTimeout(() => void flush(id), 700);
    },
    [flush]
  );

  useEffect(() => {
    const t = timers.current;
    const p = pending;
    return () => {
      Object.keys(p.current).forEach((id) => {
        clearTimeout(t[id]);
        void api.put(`/api/os/notes/${id}`, p.current[id]).catch(() => undefined);
      });
    };
  }, []);

  const sel = notes.find((n) => n.id === selId) ?? null;
  useEffect(() => {
    void import("@/os/wm").then(({ useWm }) => useWm.getState().setTitle(win.id, sel?.title ? `${sel.title} — Notes` : "Notes"));
  }, [sel?.title, win.id]);

  const create = async (body = "", title = "Untitled") => {
    try {
      const n = await api.post<Note>("/api/os/notes", { title, body, tags: [], pinned: false, color: null });
      setNotes((ns) => [n, ...ns]);
      setSelId(n.id);
      setPreview(false);
      setMobileEditor(true);
      setTimeout(() => bodyRef.current?.focus(), 50);
      return n;
    } catch (e) {
      toast("Could not create note", errMsg(e), "error");
      return null;
    }
  };

  const remove = async (n: Note) => {
    await flush(n.id);
    setNotes((ns) => ns.filter((x) => x.id !== n.id));
    if (selId === n.id) {
      setSelId(null);
      setMobileEditor(false);
    }
    try {
      await api.del(`/api/os/notes/${n.id}`);
    } catch (e) {
      setNotes((ns) => [n, ...ns]);
      toast("Delete failed", errMsg(e), "error");
      return;
    }
    setUndo({ note: n, until: Date.now() + 6000 });
  };
  const [undo, setUndo] = useState<{ note: Note; until: number } | null>(null);
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), Math.max(0, undo.until - Date.now()));
    return () => clearTimeout(t);
  }, [undo]);
  const doUndo = async () => {
    if (!undo) return;
    const n = undo.note;
    setUndo(null);
    try {
      const r = await api.post<Note>("/api/os/notes", { title: n.title, body: n.body, tags: n.tags, pinned: n.pinned, color: n.color });
      setNotes((ns) => [r, ...ns]);
      setSelId(r.id);
      toast("Note restored");
    } catch (e) {
      toast("Restore failed", errMsg(e), "error");
    }
  };

  const allTags = useMemo(() => Array.from(new Set(notes.flatMap((n) => n.tags ?? []))).sort(), [notes]);
  const visible = useMemo(() => {
    const s = q.trim().toLowerCase();
    return notes
      .filter((n) => (!tagFilter || (n.tags ?? []).includes(tagFilter)) && (!s || `${n.title} ${n.body} ${(n.tags ?? []).join(" ")}`.toLowerCase().includes(s)))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || +new Date(b.updated_at) - +new Date(a.updated_at));
  }, [notes, q, tagFilter]);

  const askAgent = async (kind: "sum" | "tasks") => {
    if (!sel) return;
    setAgentBusy(kind);
    setAgentReply("");
    const text =
      kind === "sum"
        ? `Summarize this note titled "${sel.title}" in a few bullet points:\n\n${sel.body}`
        : `Read this note titled "${sel.title}" and create a task for each concrete action item using your create_task tool. Reply with the list of tasks you created.\n\n${sel.body}`;
    try {
      const r = await api.post<{ reply?: string }>("/api/prompt", { text, session_id: "default" });
      setAgentReply(r?.reply || "(no reply)");
      if (kind === "tasks") toast("Agent processed your note", "Check the Tasks app", "agent");
    } catch (e) {
      toast("Agent request failed", errMsg(e), "error");
    } finally {
      setAgentBusy("");
    }
  };

  const toggleCheck = (line: number) => {
    if (!sel) return;
    const lines = sel.body.split("\n");
    lines[line] = lines[line].replace(/\[( |x|X)\]/, (_, c) => (c === " " ? "[x]" : "[ ]"));
    patchNote(sel.id, { body: lines.join("\n") });
  };

  const addTag = () => {
    const t = tagInput.trim().replace(/^#/, "");
    if (!sel || !t) return;
    if (!(sel.tags ?? []).includes(t)) patchNote(sel.id, { tags: [...(sel.tags ?? []), t] }, true);
    setTagInput("");
  };

  return (
    <div className="relative flex h-full min-h-0 text-[var(--oa-text-primary)]">
      {/* list pane */}
      <aside className={cx("flex min-h-0 w-full shrink-0 flex-col border-r border-[var(--oa-border)] sm:w-64", mobileEditor ? "hidden sm:flex" : "flex")}>
        <div className="flex items-center gap-2 p-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--oa-text-secondary)]" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search notes" aria-label="Search notes" className={cx(inputCls, "pl-7")} />
          </div>
          <button type="button" onClick={() => void create()} className={btnCls.primary} aria-label="New note" title="New note">
            <Plus className="h-4 w-4" />
          </button>
        </div>
        {allTags.length > 0 && (
          <div className="flex flex-wrap gap-1 px-2 pb-2">
            {allTags.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTagFilter(tagFilter === t ? null : t)}
                className={cx("rounded-full px-2 py-0.5 text-[10px] transition", tagFilter === t ? "bg-[var(--oa-accent)] text-white" : "bg-white/10 text-[var(--oa-text-secondary)] hover:bg-white/15")}
              >
                #{t}
              </button>
            ))}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
          {loading ? (
            <div className="flex justify-center p-6"><Spinner /></div>
          ) : error ? (
            <ErrorBox error={error} onRetry={() => void load()} />
          ) : visible.length === 0 ? (
            <Empty icon={<StickyNote className="h-8 w-8" />} title={q || tagFilter ? "No matching notes" : "No notes yet"} hint={q || tagFilter ? undefined : "Create your first note to get started."} action={!q && !tagFilter ? <button type="button" className={btnCls.primary} onClick={() => void create()}><Plus className="h-3.5 w-3.5" />New note</button> : undefined} />
          ) : (
            <AnimatePresence initial={false}>
              {visible.map((n) => (
                <motion.button
                  layout
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, height: 0 }}
                  key={n.id}
                  type="button"
                  onClick={() => { setSelId(n.id); setMobileEditor(true); setAgentReply(""); }}
                  className={cx("group mb-1 block w-full rounded-lg border-l-[3px] px-2.5 py-2 text-left transition", selId === n.id ? "bg-[var(--oa-accent)]/25" : "hover:bg-white/8")}
                  style={{ borderLeftColor: colorCss(n.color) }}
                >
                  <div className="flex items-center gap-1">
                    {n.pinned && <Pin className="h-3 w-3 shrink-0 text-[var(--oa-accent)]" />}
                    <span className="truncate text-sm font-medium">{n.title || "Untitled"}</span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--oa-text-secondary)]">
                    <span className="shrink-0">{rel(n.updated_at)}</span>
                    <span className="truncate">{n.body.replace(/[#*`>\-\[\]]/g, "").slice(0, 60) || "No content"}</span>
                  </div>
                </motion.button>
              ))}
            </AnimatePresence>
          )}
        </div>
      </aside>

      {/* editor pane */}
      <section className={cx("min-h-0 min-w-0 flex-1 flex-col", mobileEditor ? "flex" : "hidden sm:flex")}>
        {!sel ? (
          <Empty icon={<StickyNote className="h-10 w-10" />} title="Select a note" hint="Pick a note from the list or create a new one." />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--oa-border)] p-2">
              <button type="button" className={cx(btnCls.icon, "sm:hidden")} aria-label="Back to list" onClick={() => setMobileEditor(false)}><ArrowLeft className="h-4 w-4" /></button>
              <input
                value={sel.title}
                onChange={(e) => patchNote(sel.id, { title: e.target.value })}
                aria-label="Note title"
                placeholder="Title"
                className="min-w-0 flex-1 bg-transparent px-1 text-base font-semibold outline-none placeholder:text-[var(--oa-text-secondary)]"
              />
              <span className="text-[11px] text-[var(--oa-text-secondary)]" aria-live="polite">
                {saving === "saving" ? "Saving…" : saving === "dirty" ? "Unsaved" : saving === "saved" ? <span className="inline-flex items-center gap-0.5"><Check className="h-3 w-3" />Saved</span> : ""}
              </span>
              <div className="flex items-center gap-0.5">
                {COLORS.map((c) => (
                  <button key={c.id || "none"} type="button" aria-label={`Color ${c.id || "none"}`} onClick={() => patchNote(sel.id, { color: c.id || null }, true)}
                    className={cx("h-4 w-4 rounded-full border transition hover:scale-110", (sel.color || "") === c.id ? "ring-2 ring-white/70" : "")}
                    style={{ background: c.css, borderColor: c.id ? "transparent" : "var(--oa-border)" }} />
                ))}
              </div>
              <button type="button" className={btnCls.icon} aria-label={sel.pinned ? "Unpin" : "Pin"} title={sel.pinned ? "Unpin" : "Pin"} onClick={() => patchNote(sel.id, { pinned: !sel.pinned }, true)}>
                {sel.pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
              </button>
              <button type="button" className={btnCls.icon} aria-label={preview ? "Edit" : "Preview"} title={preview ? "Edit" : "Preview"} onClick={() => setPreview((p) => !p)}>
                {preview ? <Pencil className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
              <button type="button" className={cx(btnCls.icon, "hover:!text-rose-300")} aria-label="Delete note" title="Delete" onClick={() => void remove(sel)}>
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--oa-border)] px-3 py-1.5">
              <Tag className="h-3 w-3 text-[var(--oa-text-secondary)]" />
              {(sel.tags ?? []).map((t) => (
                <button key={t} type="button" title="Remove tag" onClick={() => patchNote(sel.id, { tags: sel.tags.filter((x) => x !== t) }, true)} className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] hover:bg-rose-500/30">#{t} ×</button>
              ))}
              <input value={tagInput} onChange={(e) => setTagInput(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addTag()} placeholder="add tag" aria-label="Add tag" className="w-20 bg-transparent text-[11px] outline-none placeholder:text-[var(--oa-text-secondary)]" />
              <div className="ml-auto flex gap-1.5">
                <button type="button" disabled={!!agentBusy || !sel.body.trim()} onClick={() => void askAgent("sum")} className={btnCls.ghost}>
                  {agentBusy === "sum" ? <Spinner className="h-3 w-3" /> : <Sparkles className="h-3.5 w-3.5 text-[var(--oa-accent)]" />}Summarize with agent
                </button>
                <button type="button" disabled={!!agentBusy || !sel.body.trim()} onClick={() => void askAgent("tasks")} className={btnCls.ghost}>
                  {agentBusy === "tasks" ? <Spinner className="h-3 w-3" /> : <ListChecks className="h-3.5 w-3.5 text-[var(--oa-accent)]" />}Turn into tasks
                </button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {preview ? (
                <div className="p-4"><Markdown source={sel.body || "*Nothing here yet.*"} onToggleCheck={toggleCheck} /></div>
              ) : (
                <textarea
                  ref={bodyRef}
                  value={sel.body}
                  onChange={(e) => patchNote(sel.id, { body: e.target.value })}
                  aria-label="Note body (markdown)"
                  placeholder="Write in markdown… # heading, **bold**, - [ ] todo, ```code```"
                  spellCheck
                  className="h-full min-h-[200px] w-full resize-none bg-transparent p-4 font-mono text-[13px] leading-relaxed outline-none placeholder:text-[var(--oa-text-secondary)]"
                />
              )}
              {agentReply && (
                <div className="m-3 rounded-xl border border-[var(--oa-accent)]/40 bg-[var(--oa-accent)]/10 p-3">
                  <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-[var(--oa-accent)]"><Sparkles className="h-3.5 w-3.5" />Agent</div>
                  <Markdown source={agentReply} />
                  <div className="mt-2 flex gap-2">
                    <button type="button" className={btnCls.ghost} onClick={() => { patchNote(sel.id, { body: `${sel.body}\n\n---\n${agentReply}` }, true); setAgentReply(""); }}>Append to note</button>
                    <button type="button" className={btnCls.ghost} onClick={() => setAgentReply("")}>Dismiss</button>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </section>

      <AnimatePresence>
        {undo && (
          <motion.div initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }} className="oa-glass absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-3 px-3 py-2 text-xs" role="status">
            <span>Deleted “{undo.note.title || "Untitled"}”</span>
            <button type="button" onClick={() => void doUndo()} className="font-semibold text-[var(--oa-accent)] hover:underline">Undo</button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

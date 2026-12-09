"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Bot, Circle, FilePlus, FileText, FolderOpen, Loader2, PanelLeft, Save, Search, Send, WrapText, X, AlertTriangle, Clock } from "lucide-react";
import { EditorState, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { useWm } from "@/os/wm";
import { toast } from "@/os/toast";
import { basename, dirname, errMsg, fmtBytes } from "../_shared/util";
import { baseExtensions, languageFor, readOnlyCompartment, themeCompartment, themeFor, wrapCompartment } from "./cm";
import { useAppearance } from "@/os/appearance";
import { findTheme } from "@/theme/compute";
import Tree from "./Tree";

interface TabInfo { path: string; dirty: boolean; size: number; truncated: boolean; mtime?: number }
interface Status { line: number; col: number; sel: number; lines: number }

const RECENT_KEY = "oa.editor.recent";
const readRecent = (): string[] => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); } catch { return []; } };
const pushRecent = (p: string) => { try { localStorage.setItem(RECENT_KEY, JSON.stringify([p, ...readRecent().filter((x) => x !== p)].slice(0, 12))); } catch { /* ignore */ } };

export default function EditorApp({ win, args }: AppProps) {
  const [tabs, setTabs] = useState<TabInfo[]>([]);
  const opening = useRef(new Set<string>());
  const [active, setActive] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [sidebar, setSidebar] = useState(true);
  const [wrap, setWrap] = useState(false);
  const [status, setStatus] = useState<Status>({ line: 1, col: 1, sel: 0, lines: 1 });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [openErr, setOpenErr] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [quick, setQuick] = useState(false);
  const [ask, setAsk] = useState(false);
  const [closing, setClosing] = useState<string | null>(null);
  const [openPath, setOpenPath] = useState("");
  const [narrow, setNarrow] = useState(false);

  const host = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const states = useRef(new Map<string, EditorState>());
  const saved = useRef(new Map<string, Text>());
  const activeRef = useRef<string | null>(null);
  const wrapRef = useRef(wrap);
  wrapRef.current = wrap;
  const tabsRef = useRef<TabInfo[]>([]);
  tabsRef.current = tabs;

  useEffect(() => setRecent(readRecent()), [active]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth < 600));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* ----- save ----- */
  const save = useCallback(async (path?: string) => {
    const p = path ?? activeRef.current;
    const v = view.current;
    if (!p || !v) return;
    const st = p === activeRef.current ? v.state : states.current.get(p);
    if (!st) return;
    const info = tabsRef.current.find((t) => t.path === p);
    if (info?.truncated) return toast("Read-only", "This file was truncated on load; saving would lose data.", "warning");
    setSaving(true);
    try {
      const content = st.doc.toString();
      await api.post("/api/os/fs/write", { path: p, content });
      saved.current.set(p, st.doc);
      setTabs((ts) => ts.map((t) => (t.path === p ? { ...t, dirty: false, size: new Blob([content]).size } : t)));
      toast("Saved", basename(p), "success");
    } catch (e) {
      toast("Save failed", errMsg(e), "error");
    } finally {
      setSaving(false);
    }
  }, []);
  const saveRef = useRef(save);
  saveRef.current = save;

  /* ----- light/dark CodeMirror theme follows the OS theme ----- */
  const mode = useAppearance((s) => findTheme(s.a, s.a.theme.id).mode);
  const modeRef = useRef<"dark" | "light">(mode);
  modeRef.current = mode;
  useEffect(() => { view.current?.dispatch({ effects: themeCompartment.reconfigure(themeFor(mode)) }); }, [mode]);

  /* ----- state factory ----- */
  const makeState = useCallback((path: string, doc: string, readOnly: boolean) =>
    EditorState.create({
      doc,
      extensions: baseExtensions({
        path, wrap: wrapRef.current, readOnly, mode: modeRef.current,
        onSave: () => saveRef.current(),
        onUpdate: EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            const sd = saved.current.get(path);
            const dirty = !sd || !u.state.doc.eq(sd);
            setTabs((ts) => ts.map((t) => (t.path === path && t.dirty !== dirty ? { ...t, dirty } : t)));
          }
          if (u.docChanged || u.selectionSet) {
            const m = u.state.selection.main;
            const ln = u.state.doc.lineAt(m.head);
            setStatus({ line: ln.number, col: m.head - ln.from + 1, sel: Math.abs(m.to - m.from), lines: u.state.doc.lines });
          }
        }),
      }),
    }), []);

  /* ----- create view ----- */
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const v = new EditorView({ parent: el, state: EditorState.create({ doc: "", extensions: [EditorState.readOnly.of(true)] }) });
    view.current = v;
    if (activeRef.current) switchTo(activeRef.current);
    return () => { v.destroy(); view.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const switchTo = useCallback((path: string) => {
    const v = view.current;
    if (!v) return;
    const prev = activeRef.current;
    if (prev && prev !== path && states.current.has(prev)) states.current.set(prev, v.state);
    const st = states.current.get(path);
    if (!st) return;
    activeRef.current = path;
    v.setState(st);
    v.dispatch({ effects: [wrapCompartment.reconfigure(wrapRef.current ? EditorView.lineWrapping : []), themeCompartment.reconfigure(themeFor(modeRef.current))] });
    const m = v.state.selection.main;
    const ln = v.state.doc.lineAt(m.head);
    setStatus({ line: ln.number, col: m.head - ln.from + 1, sel: Math.abs(m.to - m.from), lines: v.state.doc.lines });
    setActive(path);
    requestAnimationFrame(() => v.focus());
  }, []);

  /* ----- open file ----- */
  const openFile = useCallback(async (path: string) => {
    setOpenErr(null);
    if (states.current.has(path) || tabsRef.current.some((t) => t.path === path)) {
      switchTo(path);
      return;
    }
    if (opening.current.has(path)) return; // same file requested twice before the first read finished
    opening.current.add(path);
    setLoading(true);
    try {
      const r = await api.get<{ content: string; truncated?: boolean; size: number; mtime?: number }>(`/api/os/fs/read?path=${encodeURIComponent(path)}&max=2097152`);
      const truncated = !!r.truncated;
      const st = makeState(path, r.content ?? "", truncated);
      states.current.set(path, st);
      saved.current.set(path, st.doc);
      setTabs((ts) => (ts.some((t) => t.path === path) ? ts : [...ts, { path, dirty: false, size: r.size ?? r.content?.length ?? 0, truncated, mtime: r.mtime }]));
      pushRecent(path);
      setFolder((f) => f ?? dirname(path));
      // let react commit tabs, then switch
      activeRef.current && view.current && states.current.set(activeRef.current, view.current.state);
      switchTo(path);
      if (truncated) toast("File truncated", "Too large to edit fully — opened read-only.", "warning");
    } catch (e: any) {
      const msg = e?.status === 415 ? "This looks like a binary file and can’t be opened as text." : errMsg(e);
      setOpenErr(`${basename(path)}: ${msg}`);
      toast("Can’t open file", msg, "error");
    } finally {
      opening.current.delete(path);
      setLoading(false);
    }
  }, [makeState, switchTo]);

  const argPath = typeof args?.path === "string" ? (args.path as string) : null;
  useEffect(() => { if (argPath) openFile(argPath); }, [argPath, openFile]);

  /* ----- close tab ----- */
  const doClose = useCallback((path: string) => {
    const list = tabsRef.current;
    const i = list.findIndex((t) => t.path === path);
    const rest = list.filter((t) => t.path !== path);
    states.current.delete(path);
    saved.current.delete(path);
    setTabs(rest);
    if (activeRef.current === path) {
      activeRef.current = null;
      const next = rest[Math.min(i, rest.length - 1)];
      if (next) switchTo(next.path);
      else {
        setActive(null);
        view.current?.setState(EditorState.create({ doc: "", extensions: [EditorState.readOnly.of(true)] }));
      }
    }
  }, [switchTo]);
  const requestClose = (path: string) => {
    const t = tabsRef.current.find((x) => x.path === path);
    if (t?.dirty) setClosing(path);
    else doClose(path);
  };

  /* ----- wrap ----- */
  useEffect(() => {
    view.current?.dispatch({ effects: wrapCompartment.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [wrap]);

  /* ----- title ----- */
  useEffect(() => {
    const t = tabs.find((x) => x.path === active);
    useWm.getState().setTitle(win.id, t ? `${t.dirty ? "● " : ""}${basename(t.path)} — Editor` : "Code Editor");
  }, [tabs, active, win.id]);

  /* ----- hotkeys ----- */
  const onKey = (e: React.KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === "p") { e.preventDefault(); setQuick(true); }
    else if (mod && k === "s") { e.preventDefault(); save(); }
    else if (mod && k === "w") { e.preventDefault(); if (active) requestClose(active); }
    else if (mod && k === "b") { e.preventDefault(); setSidebar((s) => !s); }
  };

  const activeTab = tabs.find((t) => t.path === active) ?? null;
  const lang = activeTab ? languageFor(activeTab.path).name : "";
  const anyDirty = tabs.some((t) => t.dirty);

  const selectionText = () => {
    const v = view.current;
    if (!v) return "";
    const m = v.state.selection.main;
    return m.empty ? "" : v.state.sliceDoc(m.from, Math.min(m.to, m.from + 4000));
  };

  return (
    <div ref={rootRef} onKeyDown={onKey} className="relative flex h-full min-h-0 w-full flex-col text-[13px]" style={{ color: "var(--oa-text-primary)" }}>
      {/* tab bar */}
      <div className="flex shrink-0 items-center gap-1 border-b px-1.5 pt-1" style={{ borderColor: "var(--oa-border)" }}>
        <button onClick={() => setSidebar((s) => !s)} aria-label="Toggle explorer (Ctrl+B)" aria-pressed={sidebar} className="mb-1 grid h-7 w-7 shrink-0 place-items-center rounded-lg hover:bg-white/10"><PanelLeft size={15} /></button>
        <div className="flex min-w-0 flex-1 items-end gap-0.5 overflow-x-auto [scrollbar-width:none]" role="tablist">
          {tabs.map((t) => {
            const on = t.path === active;
            return (
              <div
                key={t.path}
                role="tab"
                aria-selected={on}
                tabIndex={0}
                title={t.path}
                onClick={() => switchTo(t.path)}
                onKeyDown={(e) => { if (e.key === "Enter") switchTo(t.path); }}
                onAuxClick={(e) => { if (e.button === 1) requestClose(t.path); }}
                className={`group flex h-8 max-w-[200px] shrink-0 cursor-default items-center gap-1.5 rounded-t-lg px-2.5 text-xs ${on ? "bg-white/10" : "opacity-60 hover:bg-white/5 hover:opacity-100"}`}
                style={on ? { boxShadow: "inset 0 -2px 0 var(--oa-accent)" } : undefined}
              >
                <span className="truncate">{basename(t.path)}</span>
                <button
                  onClick={(e) => { e.stopPropagation(); requestClose(t.path); }}
                  aria-label={`Close ${basename(t.path)}`}
                  className="grid h-4 w-4 shrink-0 place-items-center rounded hover:bg-white/20"
                >
                  {t.dirty ? <Circle size={9} fill="currentColor" className="group-hover:hidden" /> : null}
                  <X size={11} className={t.dirty ? "hidden group-hover:block" : "opacity-0 group-hover:opacity-100"} />
                </button>
              </div>
            );
          })}
        </div>
        <div className="mb-1 flex shrink-0 items-center gap-0.5">
          <button onClick={() => setQuick(true)} aria-label="Quick open (Ctrl+P)" title="Quick open (Ctrl+P)" className="grid h-7 w-7 place-items-center rounded-lg hover:bg-white/10"><Search size={14} /></button>
          <button onClick={() => setWrap((w) => !w)} aria-label="Toggle word wrap" aria-pressed={wrap} title="Word wrap" className={`grid h-7 w-7 place-items-center rounded-lg hover:bg-white/10 ${wrap ? "bg-white/15" : ""}`}><WrapText size={14} /></button>
          <button disabled={!activeTab} onClick={() => setAsk(true)} aria-label="Ask agent about this file" title="Ask agent about this file" className="flex h-7 items-center gap-1 rounded-lg px-2 text-xs hover:bg-white/10 disabled:opacity-30"><Bot size={14} />{!narrow && "Ask agent"}</button>
          <button disabled={!activeTab?.dirty || saving} onClick={() => save()} aria-label="Save (Ctrl+S)" title="Save (Ctrl+S)" className="flex h-7 items-center gap-1 rounded-lg px-2 text-xs hover:bg-white/10 disabled:opacity-30" style={activeTab?.dirty ? { color: "var(--oa-accent)" } : undefined}>
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}{!narrow && "Save"}
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <AnimatePresence initial={false}>
          {sidebar && (
            <motion.aside
              initial={{ width: 0, opacity: 0 }} animate={{ width: narrow ? 160 : 210, opacity: 1 }} exit={{ width: 0, opacity: 0 }} transition={{ duration: 0.15 }}
              className="shrink-0 overflow-y-auto overflow-x-hidden border-r" style={{ borderColor: "var(--oa-border)" }} aria-label="Explorer"
            >
              <div className="flex items-center justify-between px-3 pb-0.5 pt-2 text-[10px] font-semibold uppercase tracking-wider opacity-50">
                <span className="truncate">{folder ? basename(folder) || "/" : "Explorer"}</span>
              </div>
              {folder ? (
                <Tree root={folder} activePath={active} onOpen={openFile} />
              ) : (
                <div className="p-3 text-xs opacity-60">Open a file or folder to see its tree.</div>
              )}
            </motion.aside>
          )}
        </AnimatePresence>

        <div className="relative min-w-0 flex-1">
          <div ref={host} className="h-full w-full overflow-hidden" style={{ visibility: activeTab ? "visible" : "hidden" }} />
          {!activeTab && (
            <div className="absolute inset-0 overflow-auto p-6">
              <div className="mx-auto flex max-w-md flex-col gap-5">
                <div className="flex items-center gap-3">
                  <div className="grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-sky-500 to-blue-700"><FileText size={24} color="white" /></div>
                  <div><div className="text-lg font-semibold">Code Editor</div><div className="text-xs opacity-60">Open a file to start editing</div></div>
                </div>
                <form
                  onSubmit={(e) => { e.preventDefault(); const p = openPath.trim(); if (p) { openFile(p); setOpenPath(""); } }}
                  className="flex gap-2"
                >
                  <input value={openPath} onChange={(e) => setOpenPath(e.target.value)} placeholder="/path/to/file" aria-label="File path to open" className="h-9 min-w-0 flex-1 rounded-lg bg-white/[0.06] px-3 text-xs outline-none focus:ring-1 focus:ring-[var(--oa-accent)]" style={{ border: "1px solid var(--oa-border)" }} />
                  <button className="h-9 rounded-lg px-3 text-xs font-medium text-white" style={{ background: "var(--oa-accent)" }}>Open</button>
                </form>
                <div className="flex gap-2 text-xs">
                  <button onClick={() => useWm.getState().open("files")} className="flex items-center gap-1.5 rounded-lg bg-white/[0.06] px-3 py-2 hover:bg-white/10"><FolderOpen size={14} />Browse files</button>
                  <button onClick={() => setQuick(true)} className="flex items-center gap-1.5 rounded-lg bg-white/[0.06] px-3 py-2 hover:bg-white/10"><Search size={14} />Quick open <kbd className="opacity-50">Ctrl+P</kbd></button>
                </div>
                {openErr && <div className="flex items-start gap-2 rounded-lg bg-amber-500/10 p-3 text-xs text-amber-300"><AlertTriangle size={14} className="mt-0.5 shrink-0" />{openErr}</div>}
                {loading && <div className="flex items-center gap-2 text-xs opacity-70"><Loader2 size={14} className="animate-spin" />Opening…</div>}
                <div>
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider opacity-50"><Clock size={12} />Recent</div>
                  {recent.length === 0 ? (
                    <div className="text-xs opacity-50">No recent files yet.</div>
                  ) : (
                    <div className="flex flex-col">
                      {recent.map((p) => (
                        <button key={p} onClick={() => openFile(p)} className="flex flex-col rounded-lg px-2.5 py-1.5 text-left hover:bg-white/10">
                          <span className="text-[13px]">{basename(p)}</span>
                          <span className="truncate text-[10px] opacity-50">{dirname(p)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
          {activeTab && loading && <div className="absolute right-3 top-2 flex items-center gap-1.5 rounded-full bg-black/50 px-2.5 py-1 text-[11px]"><Loader2 size={11} className="animate-spin" />Opening…</div>}
        </div>
      </div>

      {/* status bar */}
      <div className="flex shrink-0 items-center gap-3 border-t px-3 py-1 text-[11px] opacity-80" style={{ borderColor: "var(--oa-border)" }}>
        {activeTab ? (
          <>
            <span>Ln {status.line}, Col {status.col}{status.sel ? ` (${status.sel} selected)` : ""}</span>
            {!narrow && <span>{status.lines} lines</span>}
            <span className="flex-1" />
            {activeTab.truncated && <span className="text-amber-400">Read-only (truncated)</span>}
            {!narrow && <span>{fmtBytes(activeTab.size)}</span>}
            <span>{lang}</span>
            <span>UTF-8</span>
            {anyDirty && <span className="text-amber-400">Unsaved</span>}
          </>
        ) : (
          <span>{tabs.length ? "" : "Ready"}</span>
        )}
      </div>

      <AnimatePresence>
        {quick && <QuickOpen root={folder} onClose={() => { setQuick(false); view.current?.focus(); }} onPick={(p) => { setQuick(false); openFile(p); }} recent={recent} />}
        {ask && activeTab && <AskAgent path={activeTab.path} selection={selectionText()} onClose={() => setAsk(false)} />}
        {closing && (
          <Overlay onClose={() => setClosing(null)}>
            <div className="text-sm font-semibold">Save changes to {basename(closing)}?</div>
            <p className="mt-1 text-xs opacity-70">Your changes will be lost if you don’t save them.</p>
            <div className="mt-4 flex justify-end gap-2 text-xs">
              <button onClick={() => setClosing(null)} className="rounded-lg px-3 py-1.5 hover:bg-white/10">Cancel</button>
              <button onClick={() => { const p = closing; setClosing(null); doClose(p); }} className="rounded-lg px-3 py-1.5 text-red-400 hover:bg-red-500/15">Don’t save</button>
              <button autoFocus onClick={async () => { const p = closing; setClosing(null); await save(p); doClose(p); }} className="rounded-lg px-3 py-1.5 font-medium text-white" style={{ background: "var(--oa-accent)" }}>Save</button>
            </div>
          </Overlay>
        )}
      </AnimatePresence>
    </div>
  );
}

function Overlay({ children, onClose, top }: { children: React.ReactNode; onClose: () => void; top?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={onClose} className={`absolute inset-0 z-40 flex justify-center bg-black/40 p-4 ${top ? "items-start pt-12" : "items-center"}`}>
      <motion.div initial={{ scale: 0.97, y: -6 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.97 }} onMouseDown={(e) => e.stopPropagation()} className="oa-glass w-full max-w-md p-4" style={{ background: "var(--oa-bg-elevated)", borderRadius: 16 }}>
        {children}
      </motion.div>
    </motion.div>
  );
}

function QuickOpen({ root, recent, onPick, onClose }: { root: string | null; recent: string[]; onPick: (p: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [i, setI] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!q.trim()) { setItems(recent); setErr(null); return; }
    setBusy(true);
    const t = setTimeout(async () => {
      try {
        const r = await api.get<any>(`/api/os/fs/search?q=${encodeURIComponent(q.trim())}${root ? `&root=${encodeURIComponent(root)}` : ""}&limit=50`);
        const arr: any[] = Array.isArray(r) ? r : r.results ?? r.entries ?? r.files ?? [];
        setItems(arr.filter((x) => typeof x === "string" || x.type !== "dir").map((x) => (typeof x === "string" ? x : x.path)));
        setErr(null);
      } catch (e) { setItems([]); setErr(errMsg(e)); } finally { setBusy(false); }
    }, 180);
    return () => clearTimeout(t);
  }, [q, root, recent]);
  useEffect(() => setI(0), [items]);
  const shown = useMemo(() => items.slice(0, 50), [items]);
  return (
    <Overlay onClose={onClose} top>
      <div className="flex items-center gap-2 rounded-lg bg-black/30 px-2.5" style={{ border: "1px solid var(--oa-border)" }}>
        <Search size={14} className="opacity-60" />
        <input
          autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Go to file…" aria-label="Quick open"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setI((x) => Math.min(shown.length - 1, x + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setI((x) => Math.max(0, x - 1)); }
            else if (e.key === "Enter" && shown[i]) onPick(shown[i]);
          }}
          className="h-9 flex-1 bg-transparent text-sm outline-none"
        />
        {busy && <Loader2 size={13} className="animate-spin opacity-60" />}
      </div>
      <div className="mt-2 max-h-64 overflow-auto" role="listbox">
        {shown.map((p, idx) => (
          <button key={p} role="option" aria-selected={idx === i} onMouseEnter={() => setI(idx)} onClick={() => onPick(p)} className={`flex w-full flex-col rounded-lg px-2.5 py-1.5 text-left ${idx === i ? "bg-white/15" : ""}`}>
            <span className="text-[13px]">{basename(p)}</span>
            <span className="truncate text-[10px] opacity-50">{dirname(p)}</span>
          </button>
        ))}
        {!shown.length && !busy && <div className="p-3 text-center text-xs opacity-60">{err ?? (q ? "No files found" : "Type to search files")}</div>}
      </div>
    </Overlay>
  );
}

function AskAgent({ path, selection, onClose }: { path: string; selection: string; onClose: () => void }) {
  const [text, setText] = useState(selection ? "Explain this selection." : "Review this file and suggest improvements.");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    const body = `${text.trim()}\n\nFile: ${path}${selection ? `\n\nSelected code:\n\`\`\`\n${selection}\n\`\`\`` : ""}`;
    try {
      await api.post("/api/prompt", { text: body, session_id: "default" });
      toast("Sent to agent", basename(path), "agent");
      useWm.getState().open("agent");
      onClose();
    } catch (e) {
      toast("Couldn’t reach the agent", errMsg(e), "error");
      setBusy(false);
    }
  };
  return (
    <Overlay onClose={onClose}>
      <div className="mb-2 flex items-center gap-2 text-sm font-semibold"><Bot size={15} />Ask agent</div>
      <div className="mb-2 truncate text-[11px] opacity-60">{path}{selection ? ` · ${selection.length} chars selected` : ""}</div>
      <textarea
        autoFocus value={text} onChange={(e) => setText(e.target.value)} rows={4} aria-label="Question for the agent"
        onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) send(); }}
        className="w-full resize-none rounded-lg bg-black/30 p-2.5 text-xs outline-none focus:ring-1 focus:ring-[var(--oa-accent)]" style={{ border: "1px solid var(--oa-border)" }}
      />
      <div className="mt-3 flex justify-end gap-2 text-xs">
        <button onClick={onClose} className="rounded-lg px-3 py-1.5 hover:bg-white/10">Cancel</button>
        <button disabled={busy || !text.trim()} onClick={send} className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium text-white disabled:opacity-50" style={{ background: "var(--oa-accent)" }}>
          {busy ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}Send
        </button>
      </div>
    </Overlay>
  );
}

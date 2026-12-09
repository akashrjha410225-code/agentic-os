"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ClipboardPaste, Copy, Eye, EyeOff, FileText, Image as ImageIcon, KeyRound, Link2, Pin, PinOff, Search, Settings2, Trash2, X, ClipboardCopy, Clipboard as ClipIcon } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { toast } from "@/os/toast";
import { Empty, ErrorBox, Spinner, errMsg } from "../_ui";
import { Kbd, btn, card, cx, input, muted, timeAgo, Confirm, IconBtn } from "../_ax/kit";
import { CLIP_EVENT, addClip, hasPasteTarget, pasteIntoLastField, setCaptureEnabled } from "./capture";

interface Item { id: string; kind: "text" | "link" | "image"; content: string | null; preview: string; size: number; pinned: boolean; secret: boolean; created_at: string; used_at: string }
interface Settings { expire_days: number; capture: boolean }
type Filter = "all" | "text" | "link" | "image" | "pinned";

const KIND_ICON = { text: FileText, link: Link2, image: ImageIcon };

async function writeClipboard(it: Item, content: string) {
  if (it.kind === "image") {
    const blob = await (await fetch(content)).blob();
    await navigator.clipboard.write([new ClipboardItem({ [blob.type || "image/png"]: blob })]);
  } else {
    await navigator.clipboard.writeText(content);
  }
}

export default function ClipboardApp(_: AppProps) {
  const [items, setItems] = useState<Item[]>([]);
  const [settings, setSettings] = useState<Settings>({ expire_days: 7, capture: true });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sel, setSel] = useState(0);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [images, setImages] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [canPaste, setCanPaste] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async (silent = false) => {
    try {
      const r = await api.get<{ items: Item[]; settings: Settings }>(`/api/os/clipboard${q ? `?q=${encodeURIComponent(q)}` : ""}`);
      setItems(r.items);
      setSettings(r.settings);
      setCaptureEnabled(r.settings.capture);
      setError("");
    } catch (e) {
      if (!silent) setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, [q]);
  useEffect(() => { setLoading(true); const t = setTimeout(() => void load(), q ? 200 : 0); return () => clearTimeout(t); }, [load, q]);
  useEffect(() => {
    const h = () => void load(true);
    window.addEventListener(CLIP_EVENT, h);
    const t = setInterval(h, 5000);
    const f = () => setCanPaste(hasPasteTarget());
    f();
    const t2 = setInterval(f, 1500);
    return () => { window.removeEventListener(CLIP_EVENT, h); clearInterval(t); clearInterval(t2); };
  }, [load]);

  const shown = useMemo(() => items.filter((i) => (filter === "all" ? true : filter === "pinned" ? i.pinned : i.kind === filter)), [items, filter]);
  useEffect(() => { setSel((s) => Math.min(s, Math.max(0, shown.length - 1))); }, [shown.length]);

  // lazily fetch image previews
  useEffect(() => {
    shown.filter((i) => i.kind === "image" && !images[i.id]).slice(0, 12).forEach((i) => {
      api.get<Item>(`/api/os/clipboard/${i.id}`).then((r) => r.content && setImages((m) => ({ ...m, [i.id]: r.content as string }))).catch(() => undefined);
    });
  }, [shown, images]);

  const full = async (it: Item): Promise<string> => {
    if (it.content) return it.content;
    const r = await api.get<Item>(`/api/os/clipboard/${it.id}?touch=1`);
    return r.content ?? "";
  };
  const copy = async (it: Item) => {
    try {
      await writeClipboard(it, await full(it));
      api.get(`/api/os/clipboard/${it.id}?touch=1`).catch(() => undefined);
      setCopied(it.id);
      setTimeout(() => setCopied((c) => (c === it.id ? null : c)), 1200);
    } catch (e) {
      toast("Could not copy", errMsg(e), "error");
    }
  };
  const paste = async (it: Item) => {
    const text = it.kind === "image" ? "" : await full(it);
    if (it.kind === "image" || !pasteIntoLastField(text)) {
      await copy(it);
      toast(it.kind === "image" ? "Image copied" : "Copied", it.kind === "image" ? "Paste it where you need it with Ctrl+V." : "No text field was focused, so it is on your clipboard. Press Ctrl+V.", "info");
    }
  };
  const pin = async (it: Item) => {
    setItems((l) => l.map((x) => (x.id === it.id ? { ...x, pinned: !x.pinned } : x)));
    try { await api.post(`/api/os/clipboard/${it.id}/pin`, { pinned: !it.pinned }); void load(true); } catch (e) { toast("Pin failed", errMsg(e), "error"); void load(true); }
  };
  const remove = async (it: Item) => {
    setItems((l) => l.filter((x) => x.id !== it.id));
    try { await api.del(`/api/os/clipboard/${it.id}`); } catch (e) { toast("Delete failed", errMsg(e), "error"); void load(true); }
  };
  const reveal = async (it: Item) => {
    if (revealed[it.id]) { setRevealed(({ [it.id]: _, ...r }) => r); return; }
    try {
      const r = await api.get<Item>(`/api/os/clipboard/${it.id}`);
      setRevealed((m) => ({ ...m, [it.id]: r.content ?? "" }));
      setTimeout(() => setRevealed(({ [it.id]: _, ...r2 }) => r2), 10000);
    } catch (e) { toast("Could not reveal", errMsg(e), "error"); }
  };
  const captureNow = async () => {
    try {
      const clipItems = await navigator.clipboard.read();
      for (const ci of clipItems) {
        const imgType = ci.types.find((t) => t.startsWith("image/"));
        if (imgType) {
          const b = await ci.getType(imgType);
          if (b.size > 3_000_000) { toast("Image too large", "Images over 3 MB are not kept in history.", "warning"); continue; }
          const url: string = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsDataURL(b); });
          await addClip(url, "image");
        } else if (ci.types.includes("text/plain")) {
          await addClip(await (await ci.getType("text/plain")).text());
        }
      }
      toast("Captured", "Current clipboard added to history.", "success");
    } catch {
      try {
        const t = await navigator.clipboard.readText();
        if (!t.trim()) return void toast("Clipboard is empty", undefined, "info");
        await addClip(t);
        toast("Captured", "Current clipboard added to history.", "success");
      } catch {
        toast("Clipboard access blocked", "Allow clipboard permission for this site, then try again.", "warning");
      }
    }
    void load(true);
  };
  const saveSettings = async (s: Settings) => {
    setSettings(s);
    setCaptureEnabled(s.capture);
    try { await api.put("/api/os/clipboard/settings", s); void load(true); } catch (e) { toast("Could not save settings", errMsg(e), "error"); }
  };
  const clear = async () => {
    setConfirmClear(false);
    try { const r = await api.del<{ removed: number }>("/api/os/clipboard?keep_pinned=1"); toast("History cleared", `${r.removed} items removed (pinned items kept).`, "success"); void load(true); } catch (e) { toast("Clear failed", errMsg(e), "error"); }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === "INPUT" && e.key !== "ArrowDown" && e.key !== "Escape") return;
    const it = shown[sel];
    if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(shown.length - 1, s + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === "Enter" && it) { e.preventDefault(); void copy(it); }
    else if (e.key === "Delete" && it) { e.preventDefault(); void remove(it); }
    else if ((e.key === "p" || e.key === "P") && it && (e.target as HTMLElement).tagName !== "INPUT") void pin(it);
    else if (e.key === "/" && (e.target as HTMLElement).tagName !== "INPUT") { e.preventDefault(); searchRef.current?.focus(); }
    else if (e.key === "Escape" && q) setQ("");
  };
  useEffect(() => { document.querySelector<HTMLElement>(`[data-clip-row="${sel}"]`)?.scrollIntoView({ block: "nearest" }); }, [sel]);

  const FILTERS: { id: Filter; label: string }[] = [{ id: "all", label: "All" }, { id: "text", label: "Text" }, { id: "link", label: "Links" }, { id: "image", label: "Images" }, { id: "pinned", label: "Pinned" }];

  return (
    <div ref={rootRef} data-clipboard-app className="relative flex h-full flex-col text-[var(--oa-text-primary)]" onKeyDown={onKey}>
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--oa-border)] p-2.5">
        <div className="relative min-w-0 flex-1">
          <Search className={cx("pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5", muted)} />
          <input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search clipboard history  ( / )" aria-label="Search clipboard history" className={cx(input, "pl-8")} />
          {q && <button type="button" aria-label="Clear search" onClick={() => setQ("")} className={cx(btn.icon, "absolute right-1 top-0.5 h-6 w-6")}><X className="h-3.5 w-3.5" /></button>}
        </div>
        <button type="button" className={btn.primary} onClick={() => void captureNow()} title="Add whatever is on the system clipboard right now"><ClipboardPaste className="h-3.5 w-3.5" />Capture current</button>
        <IconBtn label="Settings" active={showSettings} onClick={() => setShowSettings((s) => !s)}><Settings2 className="h-4 w-4" /></IconBtn>
        <IconBtn label="Clear history" onClick={() => setConfirmClear(true)} disabled={!items.some((i) => !i.pinned)}><Trash2 className="h-4 w-4" /></IconBtn>
      </div>

      {showSettings && (
        <div className={cx(card, "m-2.5 mb-0 space-y-2.5 p-3 text-xs")}>
          <label className="flex items-center justify-between gap-3">
            <span>Capture copies while the OS is focused</span>
            <input type="checkbox" checked={settings.capture} onChange={(e) => void saveSettings({ ...settings, capture: e.target.checked })} className="h-4 w-4 accent-[var(--oa-accent)]" />
          </label>
          <label className="flex items-center justify-between gap-3">
            <span>Delete unpinned items after <span className={muted}>(0 = never)</span></span>
            <span className="flex items-center gap-1.5"><input type="number" min={0} max={365} value={settings.expire_days} aria-label="Days before unpinned items expire" onChange={(e) => setSettings({ ...settings, expire_days: Math.max(0, Math.min(365, Number(e.target.value) || 0)) })} onBlur={() => void saveSettings(settings)} className={cx(input, "!w-16 py-1 text-center")} />days</span>
          </label>
          <p className={cx(muted, "leading-relaxed")}>Values that look like passwords, API keys or tokens are hidden and not searchable. Shortcut: <Kbd>Ctrl+Shift+V</Kbd> opens this app (change it in Settings → Shortcuts).</p>
        </div>
      )}

      <div role="tablist" aria-label="Filter" className="flex shrink-0 gap-1 px-2.5 py-2">
        {FILTERS.map((f) => (
          <button key={f.id} role="tab" type="button" aria-selected={filter === f.id} onClick={() => setFilter(f.id)}
            className={cx("rounded-full px-2.5 py-0.5 text-[11px] font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]", filter === f.id ? "bg-[var(--oa-accent)] text-[var(--oa-accent-text)]" : cx("hover:bg-[var(--oa-hover)]", muted))}>
            {f.label}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-2.5 pb-2.5" role="listbox" aria-label="Clipboard items" tabIndex={0}>
        {error && <ErrorBox error={error} onRetry={() => void load()} />}
        {loading && !items.length && !error && <div className="flex h-full items-center justify-center gap-2 text-xs"><Spinner />Loading history…</div>}
        {!loading && !error && !shown.length && (
          <Empty icon={<ClipIcon className="h-8 w-8" />} title={q ? "Nothing matches your search" : filter === "all" ? "Your clipboard history is empty" : "No items in this view"}
            hint={q ? "Secrets are never searchable." : "Copy some text anywhere in AgenticOS and it appears here. You can also capture what is on your system clipboard now."}
            action={!q && filter === "all" ? <button type="button" className={btn.primary} onClick={() => void captureNow()}><ClipboardPaste className="h-3.5 w-3.5" />Capture current clipboard</button> : undefined} />
        )}
        <ul className="space-y-1.5">
          {shown.map((it, idx) => {
            const Icon = it.secret ? KeyRound : KIND_ICON[it.kind];
            const rv = revealed[it.id];
            const active = idx === sel;
            return (
              <li key={it.id} role="option" aria-selected={active} data-clip-row={idx} onClick={() => setSel(idx)} onDoubleClick={() => void copy(it)}
                className={cx("group flex items-start gap-2.5 rounded-xl border px-2.5 py-2 transition", active ? "border-[var(--oa-accent)] bg-[var(--oa-accent)]/10" : "border-transparent bg-[var(--oa-hover)] hover:border-[var(--oa-border)]")}>
                <Icon className={cx("mt-0.5 h-4 w-4 shrink-0", it.secret ? "text-amber-500" : muted)} aria-hidden />
                <div className="min-w-0 flex-1">
                  {it.kind === "image" ? (
                    images[it.id] ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={images[it.id]} alt="Copied image" className="max-h-24 max-w-full rounded-md border border-[var(--oa-border)] object-contain" /> : <div className={cx("h-10 text-xs", muted)}>Image</div>
                  ) : (
                    <div className={cx("line-clamp-3 whitespace-pre-wrap break-all text-xs leading-relaxed", it.secret && !rv && "select-none tracking-widest")}>{it.secret ? (rv ?? it.preview) : it.preview}</div>
                  )}
                  <div className={cx("mt-1 flex items-center gap-2 text-[10px]", muted)}>
                    {it.pinned && <Pin className="h-3 w-3 text-[var(--oa-accent)]" aria-label="Pinned" />}
                    {it.secret && <span className="rounded bg-amber-500/20 px-1 text-amber-600">sensitive</span>}
                    <span>{timeAgo(it.used_at)}</span>
                    <span>{it.kind === "image" ? `${Math.round(it.size / 1024)} KB` : `${it.size} chars`}</span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center opacity-70 transition group-hover:opacity-100 group-focus-within:opacity-100">
                  {it.secret && <IconBtn label={rv ? "Hide value" : "Reveal value"} onClick={(e) => { e.stopPropagation(); void reveal(it); }}>{rv ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}</IconBtn>}
                  <IconBtn label="Copy" onClick={(e) => { e.stopPropagation(); void copy(it); }}>{copied === it.id ? <Check className="h-3.5 w-3.5 text-[var(--oa-success)]" /> : <Copy className="h-3.5 w-3.5" />}</IconBtn>
                  <IconBtn label={canPaste ? "Paste into the focused field" : "Paste (copies if no field is focused)"} onClick={(e) => { e.stopPropagation(); void paste(it); }}><ClipboardCopy className="h-3.5 w-3.5" /></IconBtn>
                  <IconBtn label={it.pinned ? "Unpin" : "Pin"} onClick={(e) => { e.stopPropagation(); void pin(it); }}>{it.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}</IconBtn>
                  <IconBtn label="Delete" onClick={(e) => { e.stopPropagation(); void remove(it); }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      <div className={cx("flex shrink-0 items-center justify-between border-t border-[var(--oa-border)] px-3 py-1 text-[10px]", muted)}>
        <span>{items.length} items · expires {settings.expire_days ? `after ${settings.expire_days} d` : "never"}</span>
        <span className="hidden gap-2 sm:flex"><span><Kbd>↑↓</Kbd> select</span><span><Kbd>Enter</Kbd> copy</span><span><Kbd>P</Kbd> pin</span><span><Kbd>Del</Kbd> remove</span></span>
      </div>
      <Confirm open={confirmClear} title="Clear clipboard history?" body="All unpinned items will be deleted. Pinned items are kept." ok="Clear" onOk={() => void clear()} onCancel={() => setConfirmClear(false)} />
    </div>
  );
}

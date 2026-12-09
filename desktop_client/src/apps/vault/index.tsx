"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Clock, CreditCard, Dices, Download, Eye, EyeOff, FileText, Globe, KeyRound, Lock, Pencil, Plus, Search, Settings2, ShieldAlert, Star, Trash2, Upload } from "lucide-react";
import type { AppProps } from "@/os/types";
import { toast } from "@/os/toast";
import { btnCls, cx, Empty, ErrorBox, errMsg, inputCls, Modal, Spinner } from "../_ui";
import { emptyItem, getSession, type Item, LockedError, setSession, type Status, type Summary, vreq } from "./api";
import { ItemForm } from "./form";
import { CopyBtn, Field, Generator, StrengthMeter, TotpRing, useClipCountdown, useStrength } from "./parts";

/* ------------------------------------------------------------------ gate screens */
function Shell({ icon, title, sub, children }: { icon: React.ReactNode; title: string; sub: string; children: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center overflow-auto p-4">
      <div className="w-full max-w-sm rounded-2xl border border-[var(--oa-border)] bg-[var(--oa-bg-secondary)] p-6 shadow-lg">
        <div className="mb-4 flex flex-col items-center gap-2 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl text-white" style={{ background: "linear-gradient(135deg,#10b981,#0f766e)" }}>{icon}</div>
          <h1 className="text-base font-semibold">{title}</h1>
          <p className="text-xs text-[var(--oa-text-secondary)]">{sub}</p>
        </div>
        {children}
      </div>
    </div>
  );
}

function Setup({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const st = useStrength(pw);
  const ok = pw.length >= 8 && pw === pw2;
  return (
    <Shell icon={<KeyRound className="h-6 w-6" />} title="Create your vault" sub="Choose a master password. It is never stored and cannot be recovered: if you forget it, the vault has to be erased.">
      <form className="space-y-3" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          const r = await vreq("POST", "/api/os/vault/setup", { password: pw }, false);
          setSession(r.token);
          onDone();
        } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
      }}>
        <Field label="Master password"><input autoFocus type="password" autoComplete="new-password" className={inputCls} value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        <StrengthMeter {...st} />
        <Field label="Confirm master password"><input type="password" autoComplete="new-password" className={inputCls} value={pw2} onChange={(e) => setPw2(e.target.value)} /></Field>
        {pw2 && pw !== pw2 && <div className="text-xs text-rose-400">Passwords do not match</div>}
        {pw && pw.length < 8 && <div className="text-xs text-amber-500">At least 8 characters</div>}
        {err && <div role="alert" className="text-xs text-rose-400">{err}</div>}
        <button className={cx(btnCls.primary, "w-full")} disabled={!ok || busy}>{busy ? "Creating…" : "Create vault"}</button>
        <p className="text-center text-[11px] text-[var(--oa-text-secondary)]">Encrypted on this computer with AES-256-GCM; key derived with scrypt.</p>
      </form>
    </Shell>
  );
}

function LockScreen({ status, onUnlocked, onErased, note }: { status: Status; onUnlocked: () => void; onErased: () => void; note?: string }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(status.retry_after);
  const [forgot, setForgot] = useState(false);
  const [confirm, setConfirm] = useState("");
  useEffect(() => {
    if (wait <= 0) return;
    const t = setInterval(() => setWait((w) => Math.max(0, w - 1)), 1000);
    return () => clearInterval(t);
  }, [wait]);
  return (
    <Shell icon={<Lock className="h-6 w-6" />} title="Vault locked" sub={note || "Enter your master password to unlock."}>
      <form className="space-y-3" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr("");
        try {
          const r = await vreq("POST", "/api/os/vault/unlock", { password: pw }, false);
          setSession(r.token);
          setPw("");
          onUnlocked();
        } catch (x: any) {
          const m = errMsg(x);
          const sec = /in (\d+)s/.exec(m);
          if (sec) setWait(+sec[1]);
          setErr(m.replace(/ \(\d+\)$/, ""));
          setPw("");
        } finally { setBusy(false); }
      }}>
        <Field label="Master password"><input autoFocus type="password" autoComplete="current-password" className={inputCls} value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        {err && <div role="alert" className="text-xs text-rose-400">{err}</div>}
        {wait > 0 && <div className="text-xs text-amber-500" role="status">Too many attempts. Try again in {wait}s.</div>}
        <button className={cx(btnCls.primary, "w-full")} disabled={!pw || busy || wait > 0}>{busy ? "Unlocking…" : "Unlock"}</button>
        <button type="button" className="w-full text-center text-xs text-[var(--oa-text-secondary)] underline-offset-2 hover:underline" onClick={() => setForgot(true)}>Forgot your master password?</button>
      </form>
      <Modal open={forgot} onClose={() => setForgot(false)} title="Erase vault">
        <div className="space-y-3 text-xs">
          <div className="flex gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-rose-400"><AlertTriangle className="h-4 w-4 shrink-0" /><span>Passwords cannot be recovered. Erasing deletes every item permanently so you can start a new vault.</span></div>
          <Field label='Type "ERASE VAULT" to confirm'><input className={inputCls} value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
          <div className="flex justify-end gap-2">
            <button className={btnCls.ghost} onClick={() => setForgot(false)}>Cancel</button>
            <button className={btnCls.danger} disabled={confirm !== "ERASE VAULT"} onClick={async () => {
              try { await vreq("POST", "/api/os/vault/erase", { confirm }, false); setSession(null); toast("Vault erased", "", "warning"); onErased(); } catch (x) { toast("Erase failed", errMsg(x), "error"); }
            }}>Erase everything</button>
          </div>
        </div>
      </Modal>
    </Shell>
  );
}

/* ------------------------------------------------------------------ main */
const TYPE_ICON = { login: Globe, note: FileText, card: CreditCard } as const;

function Reveal({ label, value, mono, secret }: { label: string; value: string; mono?: boolean; secret?: boolean }) {
  const [show, setShow] = useState(false);
  if (!value) return null;
  return (
    <div className="flex items-start gap-2 border-b border-[var(--oa-border)] py-2">
      <div className="min-w-0 flex-1">
        <div className="text-[11px] font-medium text-[var(--oa-text-secondary)]">{label}</div>
        <div className={cx("break-all text-sm", mono && "font-mono")}>{secret && !show ? "••••••••••••" : value}</div>
      </div>
      {secret && <button type="button" className={btnCls.icon} aria-label={show ? `Hide ${label}` : `Show ${label}`} onClick={() => setShow(!show)}>{show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>}
      <CopyBtn text={value} label={label} plain={!secret} />
    </div>
  );
}

function Detail({ item, onEdit, onDelete, onFav, onLocked }: { item: Item; onEdit: () => void; onDelete: () => void; onFav: () => void; onLocked: () => void }) {
  const Icon = TYPE_ICON[item.type];
  return (
    <div className="p-4">
      <div className="mb-3 flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--oa-hover)]"><Icon className="h-5 w-5" /></div>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold">{item.name}</h2>
          {item.site && <div className="truncate text-xs text-[var(--oa-text-secondary)]">{item.site}</div>}
        </div>
        <button className={btnCls.icon} aria-pressed={item.favorite} aria-label="Toggle favorite" onClick={onFav}><Star className={cx("h-4 w-4", item.favorite && "fill-amber-400 text-amber-400")} /></button>
        <button className={btnCls.ghost} onClick={onEdit}><Pencil className="h-3.5 w-3.5" /> Edit</button>
        <button className={btnCls.danger} onClick={onDelete} aria-label="Delete item"><Trash2 className="h-3.5 w-3.5" /></button>
      </div>
      {item.type === "login" && (
        <>
          <Reveal label="Username" value={item.username} />
          <Reveal label="Password" value={item.password} mono secret />
          {item.strength && item.password && <div className="py-2"><StrengthMeter {...item.strength} /></div>}
          {item.totp && item.id && (
            <div className="border-b border-[var(--oa-border)] py-2"><div className="mb-1 text-[11px] font-medium text-[var(--oa-text-secondary)]">One-time code</div><TotpRing id={item.id} onLocked={onLocked} /></div>
          )}
        </>
      )}
      {item.type === "card" && item.card && (
        <>
          <Reveal label="Cardholder" value={item.card.holder} />
          <Reveal label="Card number" value={item.card.number} mono secret />
          <Reveal label="Expiry" value={item.card.expiry} />
          <Reveal label="Security code" value={item.card.cvv} mono secret />
        </>
      )}
      {item.notes && (
        <div className="py-2"><div className="text-[11px] font-medium text-[var(--oa-text-secondary)]">Notes</div><div className="whitespace-pre-wrap break-words text-sm">{item.notes}</div></div>
      )}
      {item.tags.length > 0 && <div className="mt-2 flex flex-wrap gap-1">{item.tags.map((t) => <span key={t} className="rounded-full bg-[var(--oa-hover)] px-2 py-0.5 text-[11px]">#{t}</span>)}</div>}
    </div>
  );
}

function SettingsModal({ open, onClose, status, reload, onLocked }: { open: boolean; onClose: () => void; status: Status; reload: () => void; onLocked: () => void }) {
  const [tm, setTm] = useState(status.timeout_min);
  const [old, setOld] = useState("");
  const [nw, setNw] = useState("");
  const [nw2, setNw2] = useState("");
  const [busy, setBusy] = useState("");
  const [impFile, setImpFile] = useState<any>(null);
  const [impPw, setImpPw] = useState("");
  const [err, setErr] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const st = useStrength(nw);
  useEffect(() => setTm(status.timeout_min), [status.timeout_min, open]);
  const guard = async (name: string, fn: () => Promise<void>) => {
    setBusy(name); setErr("");
    try { await fn(); } catch (e) { if (e instanceof LockedError) onLocked(); else setErr(errMsg(e)); } finally { setBusy(""); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Vault settings" width="max-w-md">
      <div className="space-y-4 text-xs">
        <section className="space-y-2">
          <h3 className="font-semibold">Auto-lock</h3>
          <div className="flex items-center gap-2">
            <select aria-label="Auto-lock after" className={cx(inputCls, "w-auto")} value={tm} onChange={(e) => setTm(+e.target.value)}>
              {[1, 2, 5, 10, 15, 30, 60, 120].map((m) => <option key={m} value={m}>{m} min idle</option>)}
              {![1, 2, 5, 10, 15, 30, 60, 120].includes(tm) && <option value={tm}>{tm} min idle</option>}
            </select>
            <button className={btnCls.ghost} disabled={tm === status.timeout_min || !!busy} onClick={() => guard("tm", async () => { await vreq("PUT", "/api/os/vault/settings", { timeout_min: tm }); toast("Auto-lock updated"); reload(); })}>Apply</button>
          </div>
        </section>
        <section className="space-y-2">
          <h3 className="font-semibold">Change master password</h3>
          <input aria-label="Current master password" placeholder="Current password" type="password" className={inputCls} value={old} onChange={(e) => setOld(e.target.value)} />
          <input aria-label="New master password" placeholder="New password (min 8)" type="password" className={inputCls} value={nw} onChange={(e) => setNw(e.target.value)} />
          {nw && <StrengthMeter {...st} />}
          <input aria-label="Confirm new password" placeholder="Confirm new password" type="password" className={inputCls} value={nw2} onChange={(e) => setNw2(e.target.value)} />
          <button className={btnCls.primary} disabled={!old || nw.length < 8 || nw !== nw2 || !!busy} onClick={() => guard("pw", async () => { const r = await vreq("POST", "/api/os/vault/change-password", { old_password: old, new_password: nw }); toast("Master password changed", `${r.reencrypted} items re-encrypted`, "success"); setOld(""); setNw(""); setNw2(""); })}>{busy === "pw" ? "Re-encrypting…" : "Change password"}</button>
        </section>
        <section className="space-y-2">
          <h3 className="font-semibold">Backup</h3>
          <p className="text-[var(--oa-text-secondary)]">Exports are encrypted with your current master password.</p>
          <div className="flex flex-wrap gap-2">
            <button className={btnCls.ghost} disabled={!!busy} onClick={() => guard("exp", async () => {
              const d = await vreq("GET", "/api/os/vault/export");
              const a = document.createElement("a");
              a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: "application/json" }));
              a.download = `vault-export-${new Date().toISOString().slice(0, 10)}.json`;
              a.click();
              URL.revokeObjectURL(a.href);
            })}><Download className="h-3.5 w-3.5" /> Export</button>
            <button className={btnCls.ghost} onClick={() => fileRef.current?.click()}><Upload className="h-3.5 w-3.5" /> Import…</button>
            <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={async (e) => {
              const f = e.target.files?.[0]; e.target.value = "";
              if (!f) return;
              try { setImpFile(JSON.parse(await f.text())); setErr(""); } catch { setErr("That file is not valid JSON"); }
            }} />
          </div>
          {impFile && (
            <div className="space-y-2 rounded-lg border border-[var(--oa-border)] p-2.5">
              <div>{impFile.items?.length ?? 0} items found. Enter the master password the export was made with.</div>
              <input aria-label="Export master password" type="password" className={inputCls} value={impPw} onChange={(e) => setImpPw(e.target.value)} />
              <button className={btnCls.primary} disabled={!impPw || !!busy} onClick={() => guard("imp", async () => { const r = await vreq("POST", "/api/os/vault/import", { data: impFile, password: impPw }); toast("Import finished", `${r.imported} imported, ${r.skipped} skipped`, "success"); setImpFile(null); setImpPw(""); reload(); })}>{busy === "imp" ? "Importing…" : "Import"}</button>
            </div>
          )}
        </section>
        {err && <div role="alert" className="text-rose-400">{err}</div>}
      </div>
    </Modal>
  );
}

function Main({ status, reloadStatus, onLocked }: { status: Status; reloadStatus: () => void; onLocked: () => void }) {
  const [items, setItems] = useState<Summary[] | null>(null);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<string>("all");
  const [sel, setSel] = useState<string | null>(null);
  const [detail, setDetail] = useState<Item | null>(null);
  const [mode, setMode] = useState<"view" | "edit" | "new">("view");
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState("");
  const [confirmDel, setConfirmDel] = useState(false);
  const [gen, setGen] = useState(false);
  const [settings, setSettings] = useState(false);
  const [remaining, setRemaining] = useState(status.remaining_s);
  const clip = useClipCountdown();

  const guard = useCallback((e: unknown) => { if (e instanceof LockedError) { onLocked(); return true; } return false; }, [onLocked]);
  const load = useCallback(async () => {
    try { const r = await vreq("GET", "/api/os/vault/items"); setItems(r.items); setError(""); } catch (e) { if (!guard(e)) setError(errMsg(e)); }
  }, [guard]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!sel) return setDetail(null);
    let live = true;
    vreq("GET", `/api/os/vault/items/${sel}`).then((d) => live && setDetail(d)).catch((e) => { if (!guard(e)) toast("Could not open item", errMsg(e), "error"); });
    return () => { live = false; };
  }, [sel, guard]);
  // idle countdown: server clock is authoritative; resync every 10s, tick locally
  useEffect(() => {
    setRemaining(status.remaining_s);
    const t = setInterval(() => setRemaining((r) => Math.max(0, r - 1)), 1000);
    return () => clearInterval(t);
  }, [status.remaining_s]);
  useEffect(() => { const t = setInterval(reloadStatus, 10000); return () => clearInterval(t); }, [reloadStatus]);
  useEffect(() => { if (remaining <= 0 && status.remaining_s <= 0) onLocked(); }, [remaining, status.remaining_s, onLocked]);

  const tags = useMemo(() => [...new Set((items ?? []).flatMap((i) => i.tags))].sort(), [items]);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (items ?? []).filter((i) => {
      if (filter === "fav" && !i.favorite) return false;
      if (filter === "weak" && !i.weak) return false;
      if (filter === "reused" && !i.reused) return false;
      if (filter.startsWith("tag:") && !i.tags.includes(filter.slice(4))) return false;
      if (filter.startsWith("type:") && i.type !== filter.slice(5)) return false;
      return !s || [i.name, i.site, i.username, ...i.tags].some((x) => x.toLowerCase().includes(s));
    });
  }, [items, q, filter]);
  const weak = (items ?? []).filter((i) => i.weak).length;
  const reused = (items ?? []).filter((i) => i.reused).length;

  const save = async (it: Item) => {
    setSaving(true); setFormErr("");
    try {
      const body = { ...it, card: it.type === "card" ? it.card : null };
      delete (body as any).id; delete (body as any).strength;
      const r = it.id ? await vreq("PUT", `/api/os/vault/items/${it.id}`, body) : await vreq("POST", "/api/os/vault/items", body);
      await load();
      setSel(r.id); setMode("view");
      setDetail(await vreq("GET", `/api/os/vault/items/${r.id}`));
    } catch (e) { if (!guard(e)) setFormErr(errMsg(e)); } finally { setSaving(false); }
  };
  const toggleFav = async () => {
    if (!detail?.id) return;
    const { strength, id, ...rest } = detail;
    try { await vreq("PUT", `/api/os/vault/items/${id}`, { ...rest, favorite: !detail.favorite }); setDetail({ ...detail, favorite: !detail.favorite }); void load(); } catch (e) { if (!guard(e)) toast("Update failed", errMsg(e), "error"); }
  };
  const del = async () => {
    if (!detail?.id) return;
    try { await vreq("DELETE", `/api/os/vault/items/${detail.id}`); setConfirmDel(false); setSel(null); setDetail(null); toast("Item deleted"); void load(); } catch (e) { if (!guard(e)) toast("Delete failed", errMsg(e), "error"); }
  };
  const lock = async () => { try { await vreq("POST", "/api/os/vault/lock", {}, false); } catch { /* ignore */ } onLocked(); };
  const mm = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;
  const Chip = ({ id, label, n, warn }: { id: string; label: string; n?: number; warn?: boolean }) => (
    <button type="button" aria-pressed={filter === id} onClick={() => setFilter(id)} className={cx("shrink-0 rounded-full border px-2 py-0.5 text-[11px] transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]", filter === id ? "border-[var(--oa-accent)] bg-[var(--oa-accent)] text-white" : "border-[var(--oa-border)] text-[var(--oa-text-secondary)] hover:bg-[var(--oa-hover)]", warn && n ? "!border-amber-500/60" : "")}>
      {label}{n ? ` ${n}` : ""}
    </button>
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-[var(--oa-border)] px-3 py-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-[var(--oa-text-secondary)]" />
          <input aria-label="Search vault" className={cx(inputCls, "pl-7")} placeholder="Search vault" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <button className={btnCls.primary} onClick={() => { setMode("new"); setSel(null); setFormErr(""); }}><Plus className="h-3.5 w-3.5" /> New</button>
        <button className={btnCls.icon} aria-label="Password generator" title="Password generator" onClick={() => setGen(true)}><Dices className="h-4 w-4" /></button>
        <button className={btnCls.icon} aria-label="Vault settings" title="Settings" onClick={() => setSettings(true)}><Settings2 className="h-4 w-4" /></button>
        <span className="hidden items-center gap-1 text-[11px] tabular-nums text-[var(--oa-text-secondary)] sm:flex" title="Locks automatically when idle"><Clock className="h-3 w-3" />{mm}</span>
        <button className={btnCls.ghost} onClick={() => void lock()}><Lock className="h-3.5 w-3.5" /> Lock</button>
      </div>
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-[280px] shrink-0 flex-col border-r border-[var(--oa-border)]">
          <div className="flex gap-1 overflow-x-auto px-2 py-2" role="group" aria-label="Filters">
            <Chip id="all" label="All" n={items?.length} />
            <Chip id="fav" label="Favorites" />
            {(weak > 0) && <Chip id="weak" label="Weak" n={weak} warn />}
            {(reused > 0) && <Chip id="reused" label="Reused" n={reused} warn />}
            <Chip id="type:note" label="Notes" />
            <Chip id="type:card" label="Cards" />
            {tags.map((t) => <Chip key={t} id={`tag:${t}`} label={`#${t}`} />)}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto" role="listbox" aria-label="Vault items">
            {error ? <ErrorBox error={error} onRetry={load} /> : items === null ? <div className="flex justify-center p-6"><Spinner /></div> : shown.length === 0 ? (
              <Empty icon={<KeyRound className="h-8 w-8" />} title={items.length ? "Nothing matches" : "Your vault is empty"} hint={items.length ? "Try another search or filter." : "Add your first login, note or card."} action={!items.length && <button className={btnCls.primary} onClick={() => setMode("new")}>Add item</button>} />
            ) : shown.map((i) => {
              const Icon = TYPE_ICON[i.type];
              return (
                <button key={i.id} role="option" aria-selected={sel === i.id && mode !== "new"} onClick={() => { setSel(i.id); setMode("view"); }} className={cx("flex w-full items-center gap-2.5 px-3 py-2 text-left transition hover:bg-[var(--oa-hover)] focus-visible:bg-[var(--oa-hover)] focus-visible:outline-none", sel === i.id && mode !== "new" && "bg-[var(--oa-hover)]")}>
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--oa-hover)]"><Icon className="h-4 w-4" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1 truncate text-sm font-medium">{i.name}{i.favorite && <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" />}</span>
                    <span className="block truncate text-[11px] text-[var(--oa-text-secondary)]">{i.username || i.site || i.type}</span>
                  </span>
                  {i.weak && <span title="Weak password" className="rounded bg-amber-500/20 px-1 text-[10px] font-medium text-amber-600">weak</span>}
                  {i.reused && <span title="Password reused" className="rounded bg-rose-500/20 px-1 text-[10px] font-medium text-rose-500">reused</span>}
                </button>
              );
            })}
          </div>
        </aside>
        <section className="min-w-0 flex-1 overflow-y-auto" aria-label="Item details">
          {mode === "new" ? <ItemForm key="new" initial={emptyItem()} busy={saving} error={formErr} onSave={save} onCancel={() => setMode("view")} />
            : !sel ? <Empty icon={<ShieldAlert className="h-8 w-8" />} title="Select an item" hint="Everything is encrypted on this computer. The vault locks itself when idle." />
            : !detail ? <div className="flex justify-center p-8"><Spinner /></div>
            : mode === "edit" ? <ItemForm key={detail.id} initial={detail} busy={saving} error={formErr} onSave={save} onCancel={() => setMode("view")} />
            : <Detail item={detail} onEdit={() => { setMode("edit"); setFormErr(""); }} onDelete={() => setConfirmDel(true)} onFav={toggleFav} onLocked={onLocked} />}
        </section>
      </div>
      {clip > 0 && <div role="status" className="border-t border-[var(--oa-border)] bg-[var(--oa-bg-secondary)] px-3 py-1 text-[11px] text-[var(--oa-text-secondary)]">Clipboard will be cleared in {clip}s</div>}
      <Modal open={gen} onClose={() => setGen(false)} title="Password generator" width="max-w-md"><Generator /></Modal>
      <Modal open={confirmDel} onClose={() => setConfirmDel(false)} title="Delete item?">
        <p className="mb-3 text-xs">“{detail?.name}” will be permanently deleted.</p>
        <div className="flex justify-end gap-2"><button className={btnCls.ghost} onClick={() => setConfirmDel(false)}>Cancel</button><button className={btnCls.danger} onClick={() => void del()}>Delete</button></div>
      </Modal>
      <SettingsModal open={settings} onClose={() => setSettings(false)} status={status} reload={() => { reloadStatus(); void load(); }} onLocked={onLocked} />
    </div>
  );
}

/* ------------------------------------------------------------------ root */
export default function VaultApp(_: AppProps) {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState("");
  const [token, setToken] = useState<string | null>(getSession());
  const [note, setNote] = useState("");
  const load = useCallback(async () => {
    try { setStatus(await vreq("GET", "/api/os/vault/status", undefined, false)); setError(""); } catch (e) { setError(errMsg(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const locked = useCallback(() => { setSession(null); setToken(null); setNote("The vault was locked."); void load(); }, [load]);
  const unlocked = useCallback(() => { setToken(getSession()); setNote(""); void load(); }, [load]);
  useEffect(() => () => { /* token intentionally left in memory for window re-open; cleared on lock */ }, []);

  if (error && !status) return <ErrorBox error={error} onRetry={load} />;
  if (!status) return <div className="flex h-full items-center justify-center"><Spinner /></div>;
  if (!status.initialized) return <Setup onDone={unlocked} />;
  if (!token || !status.unlocked) return <LockScreen key={String(!!token)} status={status} note={note} onUnlocked={unlocked} onErased={() => { setToken(null); void load(); }} />;
  return <Main status={status} reloadStatus={load} onLocked={locked} />;
}

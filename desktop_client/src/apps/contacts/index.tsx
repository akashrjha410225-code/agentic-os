"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Cake, Download, GitMerge, Mail, MapPin, Pencil, Phone, Plus, Search, Star, Trash2, Upload, UserRound, Users } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { useWm } from "@/os/wm";
import { toast } from "@/os/toast";
import { btnCls, cx, Empty, ErrorBox, errMsg, inputCls, Modal, Spinner } from "../_ui";

interface Contact {
  id: string; name: string; first_name: string; last_name: string; emails: string[]; phones: string[]; org: string; title: string;
  birthday: string | null; address: string; notes: string; groups: string[]; favorite: boolean;
}
interface Birthday { id: string; name: string; date: string; in_days: number; turning: number | null }
type Draft = Omit<Contact, "id">;
const blank = (): Draft => ({ name: "", first_name: "", last_name: "", emails: [], phones: [], org: "", title: "", birthday: null, address: "", notes: "", groups: [], favorite: false });

const PALETTE = ["#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899", "#14b8a6", "#f97316", "#84cc16"];
function hue(s: string) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; }
function initials(n: string) { const p = n.trim().split(/\s+/).filter(Boolean); return ((p[0]?.[0] ?? "?") + (p.length > 1 ? p[p.length - 1][0] : "")).toUpperCase(); }
function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  return <span aria-hidden className="flex shrink-0 items-center justify-center rounded-full font-semibold text-white" style={{ width: size, height: size, background: hue(name), fontSize: size * 0.38 }}>{initials(name)}</span>;
}
function fmtBday(b: string | null) {
  if (!b) return "";
  const [y, m, d] = b.startsWith("--") ? [null, b.slice(2, 4), b.slice(5)] : [b.slice(0, 4), b.slice(5, 7), b.slice(8)];
  return new Date(2000, +m - 1, +d).toLocaleDateString([], { month: "long", day: "numeric" }) + (y ? `, ${y}` : "");
}
const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label className="block text-xs font-medium text-[var(--oa-text-secondary)]"><span className="mb-1 block">{label}</span>{children}</label>
);

function Editor({ initial, busy, error, onSave, onCancel }: { initial: Draft; busy: boolean; error: string; onSave: (d: Draft) => void; onCancel: () => void }) {
  const [d, setD] = useState<Draft>(initial);
  const [emails, setEmails] = useState(initial.emails.join("\n"));
  const [phones, setPhones] = useState(initial.phones.join("\n"));
  const [groups, setGroups] = useState(initial.groups.join(", "));
  const lines = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((p) => ({ ...p, [k]: v }));
  return (
    <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); onSave({ ...d, emails: lines(emails), phones: lines(phones), groups: groups.split(",").map((x) => x.trim()).filter(Boolean), birthday: d.birthday || null }); }}>
      <div className="flex items-center justify-between"><h2 className="text-sm font-semibold">{initial.name ? "Edit contact" : "New contact"}</h2>
        <button type="button" className={btnCls.icon} aria-pressed={d.favorite} aria-label="Favorite" onClick={() => set("favorite", !d.favorite)}><Star className={cx("h-4 w-4", d.favorite && "fill-amber-400 text-amber-400")} /></button></div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="First name"><input autoFocus className={inputCls} value={d.first_name} onChange={(e) => set("first_name", e.target.value)} /></Field>
        <Field label="Last name"><input className={inputCls} value={d.last_name} onChange={(e) => set("last_name", e.target.value)} /></Field>
        <div className="col-span-2"><Field label="Display name (optional)"><input className={inputCls} value={d.name} onChange={(e) => set("name", e.target.value)} placeholder={`${d.first_name} ${d.last_name}`.trim() || "Full name"} /></Field></div>
        <Field label="Emails (one per line)"><textarea rows={2} className={cx(inputCls, "resize-y")} value={emails} onChange={(e) => setEmails(e.target.value)} /></Field>
        <Field label="Phones (one per line)"><textarea rows={2} className={cx(inputCls, "resize-y")} value={phones} onChange={(e) => setPhones(e.target.value)} /></Field>
        <Field label="Company"><input className={inputCls} value={d.org} onChange={(e) => set("org", e.target.value)} /></Field>
        <Field label="Job title"><input className={inputCls} value={d.title} onChange={(e) => set("title", e.target.value)} /></Field>
        <Field label="Birthday"><input type="date" className={inputCls} value={d.birthday && !d.birthday.startsWith("--") ? d.birthday : ""} onChange={(e) => set("birthday", e.target.value || null)} /></Field>
        <Field label="Groups (comma separated)"><input className={inputCls} value={groups} onChange={(e) => setGroups(e.target.value)} placeholder="Family, Work" /></Field>
        <div className="col-span-2"><Field label="Address"><input className={inputCls} value={d.address} onChange={(e) => set("address", e.target.value)} /></Field></div>
        <div className="col-span-2"><Field label="Notes"><textarea rows={3} className={cx(inputCls, "resize-y")} value={d.notes} onChange={(e) => set("notes", e.target.value)} /></Field></div>
      </div>
      {error && <div role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-400">{error}</div>}
      <div className="flex justify-end gap-2"><button type="button" className={btnCls.ghost} onClick={onCancel}>Cancel</button><button className={btnCls.primary} disabled={busy}>{busy ? "Saving…" : "Save"}</button></div>
    </form>
  );
}

function MergeDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [groups, setGroups] = useState<Contact[][] | null>(null);
  const [error, setError] = useState("");
  const [keep, setKeep] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(-1);
  const load = useCallback(async () => {
    setGroups(null);
    try { const r = await api.get<{ groups: Contact[][] }>("/api/os/contacts/duplicates"); setGroups(r.groups); setError(""); } catch (e) { setError(errMsg(e)); }
  }, []);
  useEffect(() => { if (open) void load(); }, [open, load]);
  return (
    <Modal open={open} onClose={onClose} title="Merge duplicates" width="max-w-xl">
      {error ? <ErrorBox error={error} onRetry={load} /> : !groups ? <div className="flex justify-center p-6"><Spinner /></div> : groups.length === 0 ? <Empty title="No duplicates found" hint="Contacts sharing an email, phone number or name show up here." /> : (
        <div className="space-y-3">
          {groups.map((g, gi) => {
            const k = keep[gi] ?? g[0].id;
            return (
              <fieldset key={g.map((c) => c.id).join()} className="rounded-xl border border-[var(--oa-border)] p-2.5">
                <legend className="px-1 text-[11px] text-[var(--oa-text-secondary)]">Keep which entry? Others are merged into it.</legend>
                {g.map((c) => (
                  <label key={c.id} className="flex cursor-pointer items-center gap-2 rounded-lg p-1.5 hover:bg-[var(--oa-hover)]">
                    <input type="radio" name={`keep-${gi}`} checked={k === c.id} onChange={() => setKeep({ ...keep, [gi]: c.id })} className="accent-[var(--oa-accent)]" />
                    <Avatar name={c.name} size={28} />
                    <span className="min-w-0 flex-1 text-xs"><span className="block truncate font-medium">{c.name}</span><span className="block truncate text-[var(--oa-text-secondary)]">{[...c.emails, ...c.phones].join(" · ")}</span></span>
                  </label>
                ))}
                <div className="mt-1 flex justify-end">
                  <button className={btnCls.primary} disabled={busy >= 0} onClick={async () => {
                    setBusy(gi);
                    try { await api.post("/api/os/contacts/merge", { keep: k, merge: g.filter((c) => c.id !== k).map((c) => c.id) }); toast("Contacts merged", "", "success"); onDone(); await load(); } catch (e) { toast("Merge failed", errMsg(e), "error"); } finally { setBusy(-1); }
                  }}><GitMerge className="h-3.5 w-3.5" /> {busy === gi ? "Merging…" : `Merge ${g.length}`}</button>
                </div>
              </fieldset>
            );
          })}
        </div>
      )}
    </Modal>
  );
}

export default function ContactsApp(_: AppProps) {
  const [all, setAll] = useState<Contact[] | null>(null);
  const [bdays, setBdays] = useState<Birthday[]>([]);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [group, setGroup] = useState<string | null>(null);
  const [favOnly, setFavOnly] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [mode, setMode] = useState<"view" | "edit" | "new">("view");
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState("");
  const [confirmDel, setConfirmDel] = useState(false);
  const [merge, setMerge] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const [c, b] = await Promise.all([api.get<{ contacts: Contact[] }>("/api/os/contacts"), api.get<{ birthdays: Birthday[] }>("/api/os/contacts/birthdays?days=45").catch(() => ({ birthdays: [] as Birthday[] }))]);
      setAll(c.contacts); setBdays(b.birthdays); setError("");
    } catch (e) { setError(errMsg(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const groups = useMemo(() => { const m = new Map<string, number>(); (all ?? []).forEach((c) => c.groups.forEach((g) => m.set(g, (m.get(g) ?? 0) + 1))); return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])); }, [all]);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (all ?? []).filter((c) => (!group || c.groups.includes(group)) && (!favOnly || c.favorite) && (!s || [c.name, c.org, ...c.emails, ...c.phones].some((x) => x.toLowerCase().includes(s))));
  }, [all, q, group, favOnly]);
  const cur = all?.find((c) => c.id === sel) ?? null;

  const save = async (d: Draft) => {
    setSaving(true); setFormErr("");
    try {
      const r = mode === "new" ? await api.post<Contact>("/api/os/contacts", d) : await api.put<Contact>(`/api/os/contacts/${sel}`, d);
      await load(); setSel(r.id); setMode("view");
    } catch (e) { setFormErr(errMsg(e)); } finally { setSaving(false); }
  };
  const del = async () => {
    if (!cur) return;
    try { await api.del(`/api/os/contacts/${cur.id}`); setConfirmDel(false); setSel(null); toast("Contact deleted"); await load(); } catch (e) { toast("Delete failed", errMsg(e), "error"); }
  };
  const importVcf = async (f: File) => {
    try {
      const r = await api.post<{ imported: number; duplicates_skipped: number; warnings: string[] }>("/api/os/contacts/import", { vcf: await f.text() });
      toast("vCard imported", `${r.imported} added, ${r.duplicates_skipped} duplicates skipped${r.warnings.length ? `, ${r.warnings.length} warning(s)` : ""}`, r.imported ? "success" : "info");
      await load();
    } catch (e) { toast("Import failed", errMsg(e), "error"); }
  };
  const exportVcf = async () => {
    try {
      const t = await api.get<string>("/api/os/contacts/export");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([t], { type: "text/vcard" }));
      a.download = "contacts.vcf"; a.click(); URL.revokeObjectURL(a.href);
    } catch (e) { toast("Export failed", errMsg(e), "error"); }
  };
  const toEdit = (c: Contact): Draft => { const { id, ...r } = c; return r; };

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--oa-border)] px-3 py-2">
        <div className="relative min-w-[140px] flex-1">
          <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-[var(--oa-text-secondary)]" />
          <input aria-label="Search contacts" className={cx(inputCls, "pl-7")} placeholder="Search contacts" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <button className={btnCls.primary} onClick={() => { setMode("new"); setSel(null); setFormErr(""); }}><Plus className="h-3.5 w-3.5" /> New</button>
        <button className={btnCls.ghost} onClick={() => setMerge(true)}><GitMerge className="h-3.5 w-3.5" /> Duplicates</button>
        <button className={btnCls.ghost} onClick={() => file.current?.click()}><Upload className="h-3.5 w-3.5" /> Import</button>
        <button className={btnCls.ghost} onClick={() => void exportVcf()} disabled={!all?.length}><Download className="h-3.5 w-3.5" /> Export</button>
        <input ref={file} type="file" accept=".vcf,text/vcard,text/x-vcard" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void importVcf(f); }} />
      </div>
      {bdays.length > 0 && (
        <div className="flex items-center gap-3 overflow-x-auto border-b border-[var(--oa-border)] px-3 py-1.5 text-xs" aria-label="Upcoming birthdays">
          <Cake className="h-3.5 w-3.5 shrink-0 text-pink-500" />
          {bdays.map((b) => (
            <button key={b.id} className="flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 hover:bg-[var(--oa-hover)]" onClick={() => { setSel(b.id); setMode("view"); }}>
              <Avatar name={b.name} size={18} /><span className="font-medium">{b.name}</span><span className="text-[var(--oa-text-secondary)]">{b.in_days === 0 ? "today" : b.in_days === 1 ? "tomorrow" : `in ${b.in_days} days`}{b.turning ? ` · turns ${b.turning}` : ""}</span>
            </button>
          ))}
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-[290px] shrink-0 flex-col border-r border-[var(--oa-border)]">
          <div className="flex gap-1 overflow-x-auto px-2 py-2" role="group" aria-label="Filter">
            {[{ id: "all", label: "All", on: !group && !favOnly, go: () => { setGroup(null); setFavOnly(false); } }, { id: "fav", label: "★ Favorites", on: favOnly, go: () => { setFavOnly(!favOnly); setGroup(null); } }, ...groups.map(([g, n]) => ({ id: g, label: `${g} ${n}`, on: group === g, go: () => { setGroup(group === g ? null : g); setFavOnly(false); } }))].map((c) => (
              <button key={c.id} aria-pressed={c.on} onClick={c.go} className={cx("shrink-0 rounded-full border px-2 py-0.5 text-[11px] transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]", c.on ? "border-[var(--oa-accent)] bg-[var(--oa-accent)] text-white" : "border-[var(--oa-border)] text-[var(--oa-text-secondary)] hover:bg-[var(--oa-hover)]")}>{c.label}</button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto" role="listbox" aria-label="Contacts">
            {error ? <ErrorBox error={error} onRetry={load} /> : all === null ? <div className="flex justify-center p-6"><Spinner /></div> : shown.length === 0 ? (
              <Empty icon={<Users className="h-8 w-8" />} title={all.length ? "No matching contacts" : "No contacts yet"} hint={all.length ? "Try another search or group." : "Add a contact or import a .vcf file."} action={!all.length && <button className={btnCls.primary} onClick={() => setMode("new")}>Add contact</button>} />
            ) : shown.map((c) => (
              <button key={c.id} role="option" aria-selected={sel === c.id && mode !== "new"} onClick={() => { setSel(c.id); setMode("view"); }} className={cx("flex w-full items-center gap-2.5 px-3 py-2 text-left transition hover:bg-[var(--oa-hover)] focus-visible:bg-[var(--oa-hover)] focus-visible:outline-none", sel === c.id && mode !== "new" && "bg-[var(--oa-hover)]")}>
                <Avatar name={c.name} />
                <span className="min-w-0 flex-1"><span className="flex items-center gap-1 truncate text-sm font-medium">{c.name}{c.favorite && <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" />}</span><span className="block truncate text-[11px] text-[var(--oa-text-secondary)]">{c.org || c.emails[0] || c.phones[0] || ""}</span></span>
              </button>
            ))}
          </div>
        </aside>
        <section className="min-w-0 flex-1 overflow-y-auto" aria-label="Contact details">
          {mode === "new" ? <Editor key="new" initial={blank()} busy={saving} error={formErr} onSave={save} onCancel={() => setMode("view")} />
            : !cur ? <Empty icon={<UserRound className="h-8 w-8" />} title="Select a contact" hint={all?.length ? `${all.length} contact${all.length === 1 ? "" : "s"}` : undefined} />
            : mode === "edit" ? <Editor key={cur.id} initial={toEdit(cur)} busy={saving} error={formErr} onSave={save} onCancel={() => setMode("view")} />
            : (
              <div className="p-5">
                <div className="mb-4 flex items-center gap-4">
                  <Avatar name={cur.name} size={64} />
                  <div className="min-w-0 flex-1"><h2 className="truncate text-lg font-semibold">{cur.name}</h2><div className="truncate text-xs text-[var(--oa-text-secondary)]">{[cur.title, cur.org].filter(Boolean).join(" · ")}</div>
                    {cur.groups.length > 0 && <div className="mt-1 flex flex-wrap gap-1">{cur.groups.map((g) => <span key={g} className="rounded-full bg-[var(--oa-hover)] px-2 py-0.5 text-[11px]">{g}</span>)}</div>}</div>
                  <button className={btnCls.ghost} onClick={() => { setMode("edit"); setFormErr(""); }}><Pencil className="h-3.5 w-3.5" /> Edit</button>
                  <button className={btnCls.danger} aria-label="Delete contact" onClick={() => setConfirmDel(true)}><Trash2 className="h-3.5 w-3.5" /></button>
                </div>
                <dl className="space-y-1 text-sm">
                  {cur.emails.map((e) => (
                    <div key={e} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-[var(--oa-hover)]"><Mail className="h-4 w-4 text-[var(--oa-text-secondary)]" /><a className="min-w-0 flex-1 truncate text-[var(--oa-accent)] hover:underline" href={`mailto:${e}`}>{e}</a>
                      <button className={btnCls.ghost} onClick={() => useWm.getState().open("mail", { compose: { to: e } })}>Email via Mail app</button></div>
                  ))}
                  {cur.phones.map((p) => <div key={p} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-[var(--oa-hover)]"><Phone className="h-4 w-4 text-[var(--oa-text-secondary)]" /><a className="text-[var(--oa-accent)] hover:underline" href={`tel:${p.replace(/[^\d+]/g, "")}`}>{p}</a></div>)}
                  {cur.birthday && <div className="flex items-center gap-2 px-2 py-1.5"><Cake className="h-4 w-4 text-[var(--oa-text-secondary)]" />{fmtBday(cur.birthday)}</div>}
                  {cur.address && <div className="flex items-center gap-2 px-2 py-1.5"><MapPin className="h-4 w-4 text-[var(--oa-text-secondary)]" />{cur.address}</div>}
                  {cur.notes && <div className="mt-2 whitespace-pre-wrap rounded-lg bg-[var(--oa-hover)] p-2.5 text-xs">{cur.notes}</div>}
                  {!cur.emails.length && !cur.phones.length && !cur.birthday && !cur.address && !cur.notes && <p className="px-2 text-xs text-[var(--oa-text-secondary)]">No details yet. Use Edit to add some.</p>}
                </dl>
              </div>
            )}
        </section>
      </div>
      <Modal open={confirmDel} onClose={() => setConfirmDel(false)} title="Delete contact?"><p className="mb-3 text-xs">“{cur?.name}” will be permanently deleted.</p><div className="flex justify-end gap-2"><button className={btnCls.ghost} onClick={() => setConfirmDel(false)}>Cancel</button><button className={btnCls.danger} onClick={() => void del()}>Delete</button></div></Modal>
      <MergeDialog open={merge} onClose={() => setMerge(false)} onDone={() => void load()} />
    </div>
  );
}

"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive, Check, CheckCircle2, Clock, CornerUpLeft, Download, FileText, Flag, Forward, Inbox, Info, Loader2, Mail as MailIcon, MailOpen, Paperclip,
  PenSquare, Search, Send, Settings2, ShieldAlert, Sparkles, Trash2, XCircle,
} from "lucide-react";
import type { AppProps } from "@/os/types";
import { api, ApiError } from "@/os/api";
import { toast } from "@/os/toast";
import { btnCls, cx, Empty, ErrorBox, errMsg, inputCls, Modal, Spinner, useGet } from "../_ui";

interface Account { configured: boolean; source: string | null; account: Record<string, any>; vault_unlocked: boolean; stored_encrypted: boolean; locked_saved_account: boolean }
interface Folder { id: string; name: string; role: string | null; unseen: number | null }
interface Msg { uid: string; from_name: string; from_addr: string; to: string; subject: string; date: string | null; seen: boolean; flagged: boolean; snippet: string; message_id: string }
interface Full {
  uid: string; subject: string; from_name: string; from_addr: string; to: string; cc: string; date: string; message_id: string; references: string; body: string;
  truncated: boolean; html_sanitized: boolean; remote_content_blocked: number; attachments: { index: number; filename: string; content_type: string; size: number }[]; seen: boolean; flagged: boolean;
}
interface Draft { id: string; to: string; cc: string; subject: string; body: string; in_reply_to: string; updated_at: string }
interface Job { id: string; status: string; message: string; to: string[]; cc: string[]; subject: string; body_preview: string; created_at: string }
interface Compose { to: string; cc: string; subject: string; body: string; in_reply_to: string; references: string; draft_id: string | null }

const blank: Compose = { to: "", cc: "", subject: "", body: "", in_reply_to: "", references: "", draft_id: null };
const label = "mb-1 block text-xs font-medium text-[var(--oa-text-secondary)]";
const fieldCls = inputCls.replace("bg-black/25", "bg-[var(--oa-sunken)]");
const roleIcon = (r: string | null) => (r === "inbox" ? Inbox : r === "sent" ? Send : r === "drafts" ? FileText : r === "trash" ? Trash2 : r === "junk" ? ShieldAlert : r === "archive" ? Archive : MailIcon);

function fmtWhen(d: string | null): string {
  if (!d) return "";
  const t = new Date(d);
  if (isNaN(+t)) return "";
  const now = new Date();
  return t.toDateString() === now.toDateString() ? t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : t.toLocaleDateString([], { month: "short", day: "numeric", year: t.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
const fmtSize = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

async function askAgent(text: string): Promise<string> {
  const r = await api.post<{ reply: string }>("/api/prompt", { text, session_id: "mail-assistant", mode: "auto" });
  return r.reply || "(no reply)";
}

/* ------------------------------------------------------------------ setup */

function Setup({ acct, onDone, onCancel }: { acct: Account | null; onDone: () => void; onCancel?: () => void }) {
  const prev = acct?.account ?? {};
  const [f, setF] = useState({
    imap_host: prev.imap_host ?? "", imap_port: prev.imap_port ?? 993, imap_ssl: prev.imap_ssl ?? true,
    smtp_host: prev.smtp_host ?? "", smtp_port: prev.smtp_port ?? 587, smtp_security: prev.smtp_security ?? "starttls",
    user: prev.user ?? "", password: "", persist: true,
  });
  const [test, setTest] = useState<{ imap: { ok: boolean; error: string }; smtp: { ok: boolean; error: string } } | null>(null);
  const [busy, setBusy] = useState<"" | "test" | "save">("");
  const [err, setErr] = useState("");
  const [saved, setSaved] = useState<{ persisted: boolean } | null>(null);
  const set = (k: string, v: unknown) => { setF((s) => ({ ...s, [k]: v })); setTest(null); };
  const body = () => ({ ...f, imap_port: Number(f.imap_port), smtp_port: Number(f.smtp_port) });
  const valid = f.imap_host.trim() && f.user.trim() && f.password;

  const doTest = async () => {
    setBusy("test"); setErr("");
    try { setTest(await api.post("/api/os/mail/test", body())); } catch (e) { setErr(errMsg(e)); } finally { setBusy(""); }
  };
  const doSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy("save"); setErr("");
    try {
      const r = await api.put<{ persisted: boolean }>("/api/os/mail/account", body());
      setSaved(r);
    } catch (e2) { setErr(errMsg(e2)); } finally { setBusy(""); }
  };

  if (saved) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center gap-3 p-8 text-center">
        <CheckCircle2 className="h-10 w-10 text-emerald-500" />
        <h2 className="text-base font-semibold">Account connected</h2>
        <p className="text-sm text-[var(--oa-text-secondary)]">
          {saved.persisted ? "Your settings are saved encrypted with your Password vault key." : "Saved for this session only. Unlock the Passwords vault before saving if you want it remembered (encrypted) after a restart."}
        </p>
        <button type="button" className={btnCls.primary} onClick={onDone}>Open inbox</button>
      </div>
    );
  }
  const res = (r: { ok: boolean; error: string }, n: string) => (
    <div className={cx("flex items-start gap-1.5 rounded-lg border px-2 py-1 text-xs", r.ok ? "border-emerald-500/40 bg-emerald-500/10" : "border-rose-500/40 bg-rose-500/10")}>
      {r.ok ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}<span className="break-words">{n}: {r.ok ? "connected" : r.error}</span>
    </div>
  );
  return (
    <form onSubmit={doSave} className="mx-auto max-w-xl space-y-4 overflow-auto p-6" aria-label="Mail account setup">
      <div>
        <h2 className="flex items-center gap-2 text-base font-semibold"><MailIcon className="h-5 w-5 text-[var(--oa-accent)]" />Connect your mail account</h2>
        <p className="mt-1 text-xs text-[var(--oa-text-secondary)]">Uses standard IMAP to read and SMTP to send. Many providers need an app password instead of your normal password.</p>
      </div>
      {acct?.locked_saved_account && <p className="flex items-start gap-1.5 rounded-lg border border-amber-400/40 bg-amber-400/10 px-2.5 py-1.5 text-xs"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />A saved account exists but is encrypted. Unlock the Passwords vault and reopen Mail to use it, or enter the details again below.</p>}
      <div className="grid grid-cols-6 gap-3">
        <div className="col-span-4"><label className={label} htmlFor="m-ih">IMAP server</label><input id="m-ih" className={fieldCls} value={f.imap_host} onChange={(e) => set("imap_host", e.target.value)} placeholder="imap.example.com" autoComplete="off" required /></div>
        <div className="col-span-2"><label className={label} htmlFor="m-ip">Port</label><input id="m-ip" type="number" className={fieldCls} value={f.imap_port} onChange={(e) => set("imap_port", e.target.value)} /></div>
        <label className="col-span-6 flex items-center gap-2 text-xs"><input type="checkbox" checked={f.imap_ssl} onChange={(e) => set("imap_ssl", e.target.checked)} />Encrypt IMAP connection (SSL/TLS)</label>
        <div className="col-span-4"><label className={label} htmlFor="m-sh">SMTP server</label><input id="m-sh" className={fieldCls} value={f.smtp_host} onChange={(e) => set("smtp_host", e.target.value)} placeholder="same as IMAP if empty" autoComplete="off" /></div>
        <div className="col-span-2"><label className={label} htmlFor="m-sp">Port</label><input id="m-sp" type="number" className={fieldCls} value={f.smtp_port} onChange={(e) => set("smtp_port", e.target.value)} /></div>
        <div className="col-span-6"><label className={label} htmlFor="m-ss">SMTP security</label>
          <select id="m-ss" className={fieldCls} value={f.smtp_security} onChange={(e) => set("smtp_security", e.target.value)}>
            <option value="starttls">STARTTLS (port 587)</option><option value="ssl">SSL/TLS (port 465)</option><option value="none">None (local testing only)</option>
          </select></div>
        <div className="col-span-3"><label className={label} htmlFor="m-u">Email address / user</label><input id="m-u" className={fieldCls} value={f.user} onChange={(e) => set("user", e.target.value)} autoComplete="username" required /></div>
        <div className="col-span-3"><label className={label} htmlFor="m-p">Password</label><input id="m-p" type="password" className={fieldCls} value={f.password} onChange={(e) => set("password", e.target.value)} autoComplete="current-password" required /></div>
      </div>
      <label className="flex items-start gap-2 text-xs"><input className="mt-0.5" type="checkbox" checked={f.persist} onChange={(e) => set("persist", e.target.checked)} />
        <span>Remember this account. It is stored <b>encrypted, and only if the Passwords vault is unlocked</b>{acct && !acct.vault_unlocked ? " (it is locked right now, so this will be session-only)" : ""}. Otherwise it is kept in memory for this session only.</span></label>
      {err && <ErrorBox error={err} />}
      {test && <div className="space-y-1.5" role="status">{res(test.imap, "Incoming (IMAP)")}{res(test.smtp, "Outgoing (SMTP)")}</div>}
      <div className="flex gap-2">
        <button type="button" className={btnCls.ghost} disabled={!valid || !!busy} onClick={() => void doTest()}>{busy === "test" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Test connection</button>
        <button type="submit" className={btnCls.primary} disabled={!valid || !!busy}>{busy === "save" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Save and connect</button>
        {onCancel && <button type="button" className={btnCls.ghost} onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ send tracker */

const JOB_STEPS: Record<string, { title: string; hint: string; icon: React.ReactNode; tone: string }> = {
  pending_approval: { title: "Waiting for your approval", hint: "Nothing has been sent. Approve this email in the approval prompt (or the Agent Studio approvals list).", icon: <Clock className="h-8 w-8 text-amber-400" />, tone: "" },
  sending: { title: "Approved, sending…", hint: "Handing the message to your mail server.", icon: <Loader2 className="h-8 w-8 animate-spin text-[var(--oa-accent)]" />, tone: "" },
  sent: { title: "Sent", hint: "Your mail server accepted the message.", icon: <CheckCircle2 className="h-8 w-8 text-emerald-500" />, tone: "" },
  denied: { title: "Not sent: approval denied or timed out", hint: "The email was not sent. Your draft is still available.", icon: <XCircle className="h-8 w-8 text-rose-400" />, tone: "" },
  failed: { title: "Sending failed", hint: "", icon: <XCircle className="h-8 w-8 text-rose-400" />, tone: "" },
};

function SendTracker({ jobId, onClose, onBack }: { jobId: string; onClose: () => void; onBack: () => void }) {
  const [job, setJob] = useState<Job | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const j = await api.get<Job>(`/api/os/mail/outbox/${jobId}`);
        if (!stop) setJob(j);
        if (["sent", "denied", "failed"].includes(j.status)) return;
      } catch (e) { if (!stop) setErr(errMsg(e)); }
      if (!stop) setTimeout(tick, 1500);
    };
    void tick();
    return () => { stop = true; };
  }, [jobId]);
  const s = JOB_STEPS[job?.status ?? "pending_approval"] ?? JOB_STEPS.pending_approval;
  const final = job && ["sent", "denied", "failed"].includes(job.status);
  return (
    <div className="flex flex-col items-center gap-2 py-4 text-center" role="status" aria-live="polite">
      {s.icon}
      <div className="text-sm font-semibold">{s.title}</div>
      <p className="max-w-sm text-xs text-[var(--oa-text-secondary)]">{job?.status === "failed" ? job.message : s.hint}</p>
      {job && <div className="max-w-sm truncate text-xs">To: {job.to.join(", ")} · {job.subject || "(no subject)"}</div>}
      {err && <ErrorBox error={err} />}
      <div className="mt-2 flex gap-2">
        {final && (job?.status === "sent" ? <button type="button" className={btnCls.primary} onClick={onClose}>Done</button> : <button type="button" className={btnCls.primary} onClick={onBack}>Back to message</button>)}
        {!final && <button type="button" className={btnCls.ghost} onClick={onClose}>Close (keeps waiting)</button>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ main */

export default function MailApp({ win, args }: AppProps) {
  const acct = useGet<Account>("/api/os/mail/account");
  const [view, setView] = useState<"mail" | "setup">("mail");
  const [folders, setFolders] = useState<Folder[]>([]);
  const [foldersErr, setFoldersErr] = useState("");
  const [folder, setFolder] = useState("INBOX");
  const [special, setSpecial] = useState<"" | "drafts" | "outbox">("");
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [unread, setUnread] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [listErr, setListErr] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const [full, setFull] = useState<Full | null>(null);
  const [fullLoading, setFullLoading] = useState(false);
  const [fullErr, setFullErr] = useState("");
  const [compose, setCompose] = useState<Compose | null>(null);
  const [tracking, setTracking] = useState<string | null>(null);
  const [sendBusy, setSendBusy] = useState(false);
  const [sendErr, setSendErr] = useState("");
  const [ai, setAi] = useState<{ kind: "summarize" | "reply"; loading: boolean; reply: string; error: string; replyTo?: string; subject?: string } | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const argsRef = useRef(false);

  const a = acct.data;
  const ready = !!a?.configured && view === "mail";

  const loadFolders = useCallback(async () => {
    try { setFolders((await api.get<{ folders: Folder[] }>("/api/os/mail/folders")).folders); setFoldersErr(""); } catch (e) { setFoldersErr(errMsg(e)); }
  }, []);
  const loadList = useCallback(async (offset = 0) => {
    setListLoading(true);
    try {
      const p = new URLSearchParams({ folder, offset: String(offset), limit: "30" });
      if (dq) p.set("q", dq);
      if (unread) p.set("unread", "1");
      const r = await api.get<{ messages: Msg[]; total: number }>(`/api/os/mail/messages?${p}`);
      setMsgs((m) => (offset ? [...m, ...r.messages] : r.messages));
      setTotal(r.total);
      setListErr("");
    } catch (e) { setListErr(errMsg(e)); } finally { setListLoading(false); }
  }, [folder, dq, unread]);
  const loadDrafts = useCallback(async () => { try { setDrafts((await api.get<{ drafts: Draft[] }>("/api/os/mail/drafts")).drafts); } catch { /* ignore */ } }, []);
  const loadJobs = useCallback(async () => { try { setJobs((await api.get<{ jobs: Job[] }>("/api/os/mail/outbox")).jobs); } catch { /* ignore */ } }, []);

  useEffect(() => { if (ready) void loadFolders(); }, [ready, loadFolders]);
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 350); return () => clearTimeout(t); }, [q]);
  useEffect(() => { if (ready && !special) { setSel(null); setFull(null); void loadList(0); } }, [ready, special, loadList]);
  useEffect(() => { if (ready && special === "drafts") void loadDrafts(); }, [ready, special, loadDrafts]);
  useEffect(() => {
    if (!ready || special !== "outbox") return;
    void loadJobs();
    const t = setInterval(() => void loadJobs(), 2500);
    return () => clearInterval(t);
  }, [ready, special, loadJobs]);

  // compose prefilled from window args (e.g. Contacts -> "Email via Mail")
  useEffect(() => {
    const c = (args ?? win?.args)?.compose as Partial<Compose> | undefined;
    if (c && !argsRef.current) {
      argsRef.current = true;
      setCompose({ ...blank, to: c.to ?? "", subject: c.subject ?? "", body: c.body ?? "" });
    }
  }, [args, win?.args]);

  const open = useCallback(async (uid: string) => {
    setSel(uid); setFullLoading(true); setFullErr(""); setAi(null);
    try {
      const m = await api.get<Full>(`/api/os/mail/messages/${uid}?folder=${encodeURIComponent(folder)}`);
      setFull(m);
      setMsgs((l) => l.map((x) => (x.uid === uid ? { ...x, seen: true } : x)));
      void loadFolders();
    } catch (e) { setFull(null); setFullErr(errMsg(e)); } finally { setFullLoading(false); }
  }, [folder, loadFolders]);

  const flags = async (m: { uid: string }, patch: { seen?: boolean; flagged?: boolean }) => {
    try {
      await api.post(`/api/os/mail/messages/${m.uid}/flags`, { folder, ...patch });
      setMsgs((l) => l.map((x) => (x.uid === m.uid ? { ...x, ...patch } : x)));
      setFull((f) => (f && f.uid === m.uid ? { ...f, ...patch } : f));
      void loadFolders();
    } catch (e) { toast("Could not update message", errMsg(e), "error"); }
  };
  const del = async (uid: string) => {
    try {
      const r = await api.del<{ result: string }>(`/api/os/mail/messages/${uid}?folder=${encodeURIComponent(folder)}`);
      setMsgs((l) => l.filter((x) => x.uid !== uid));
      setSel(null); setFull(null);
      toast(r.result === "trashed" ? "Moved to Trash" : "Deleted", undefined, "success");
      void loadFolders();
    } catch (e) { toast("Could not delete", errMsg(e), "error"); }
  };

  const reply = (f: Full) => {
    const quoted = f.body.split("\n").map((l) => `> ${l}`).join("\n");
    setCompose({ ...blank, to: f.from_addr, subject: /^re:/i.test(f.subject) ? f.subject : `Re: ${f.subject}`, in_reply_to: f.message_id, references: `${f.references} ${f.message_id}`.trim(), body: `\n\nOn ${f.date}, ${f.from_name} wrote:\n${quoted}` });
  };
  const forward = (f: Full) => setCompose({ ...blank, subject: /^fwd?:/i.test(f.subject) ? f.subject : `Fwd: ${f.subject}`, body: `\n\n---------- Forwarded message ----------\nFrom: ${f.from_name} <${f.from_addr}>\nDate: ${f.date}\nSubject: ${f.subject}\n\n${f.body}` });

  const download = async (uid: string, idx: number) => {
    try {
      const r = await api.get<{ filename: string; data_b64: string }>(`/api/os/mail/messages/${uid}/attachments/${idx}?folder=${encodeURIComponent(folder)}`);
      const bin = atob(r.data_b64);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
      const el = document.createElement("a");
      el.href = url; el.download = r.filename; el.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { toast("Download failed", errMsg(e), "error"); }
  };

  const runAi = async (kind: "summarize" | "reply") => {
    if (!full) return;
    setAi({ kind, loading: true, reply: "", error: "" });
    try {
      const p = await api.post<{ prompt: string; reply_to: string; subject: string }>("/api/os/mail/ai-prompt", { folder, uid: full.uid, kind });
      const text = await askAgent(p.prompt);
      setAi({ kind, loading: false, reply: text, error: "", replyTo: p.reply_to, subject: p.subject });
    } catch (e) { setAi({ kind, loading: false, reply: "", error: errMsg(e) }); }
  };

  const saveDraft = async () => {
    if (!compose) return;
    const body = { to: compose.to, cc: compose.cc, subject: compose.subject, body: compose.body, in_reply_to: compose.in_reply_to };
    try {
      const d = compose.draft_id ? await api.put<Draft>(`/api/os/mail/drafts/${compose.draft_id}`, body) : await api.post<Draft>("/api/os/mail/drafts", body);
      setCompose({ ...compose, draft_id: d.id });
      toast("Draft saved", undefined, "success");
      void loadDrafts();
    } catch (e) { toast("Could not save draft", errMsg(e), "error"); }
  };
  const send = async () => {
    if (!compose) return;
    setSendBusy(true); setSendErr("");
    try {
      const r = await api.post<{ job_id: string }>("/api/os/mail/send", { to: compose.to, cc: compose.cc, subject: compose.subject, body: compose.body, in_reply_to: compose.in_reply_to, references: compose.references, draft_id: compose.draft_id });
      setTracking(r.job_id);
    } catch (e) { setSendErr(e instanceof ApiError && e.status === 409 ? "Mail account is not configured." : errMsg(e)); } finally { setSendBusy(false); }
  };
  const closeCompose = () => { setCompose(null); setTracking(null); setSendErr(""); void loadDrafts(); if (special === "outbox") void loadJobs(); };

  const unseenInbox = useMemo(() => folders.find((f) => f.role === "inbox")?.unseen ?? 0, [folders]);

  /* ---- render states */
  if (acct.loading && !a) return <div className="flex h-full items-center justify-center"><Spinner className="h-6 w-6" /></div>;
  if (acct.error && !a) return <ErrorBox error={acct.error} onRetry={() => void acct.reload()} />;
  if (!a?.configured || view === "setup") {
    return (
      <div className="h-full overflow-auto text-[var(--oa-text-primary)]">
        <Setup acct={a ?? null} onDone={() => { setView("mail"); void acct.reload(); }} onCancel={a?.configured ? () => setView("mail") : undefined} />
      </div>
    );
  }

  return (
    <div className="relative flex h-full text-[var(--oa-text-primary)]">
      {/* folders */}
      <nav aria-label="Folders" className="flex w-44 shrink-0 flex-col gap-0.5 border-r border-[var(--oa-border)] p-2">
        <button type="button" className={cx(btnCls.primary, "mb-2 w-full")} onClick={() => setCompose({ ...blank })}><PenSquare className="h-3.5 w-3.5" />Compose</button>
        {foldersErr && <p className="px-1 text-[11px] text-rose-400">{foldersErr}</p>}
        {!foldersErr && folders.length === 0 && <div className="flex justify-center py-3"><Spinner /></div>}
        {folders.map((f) => {
          const I = roleIcon(f.role);
          const active = !special && folder === f.id;
          return (
            <button key={f.id} type="button" aria-current={active ? "page" : undefined} onClick={() => { setSpecial(""); setFolder(f.id); }}
              className={cx("flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]", active ? "bg-[var(--oa-accent)] text-white" : "hover:bg-[var(--oa-hover)]")}>
              <I className="h-3.5 w-3.5 shrink-0" /><span className="min-w-0 flex-1 truncate">{f.name}</span>
              {!!f.unseen && <span className={cx("rounded-full px-1.5 text-[10px] font-semibold", active ? "bg-white/25" : "bg-[var(--oa-accent)] text-white")}>{f.unseen}</span>}
            </button>
          );
        })}
        <div className="my-1 border-t border-[var(--oa-border)]" />
        {([["drafts", "Local drafts", FileText], ["outbox", "Outbox", Send]] as const).map(([id, name, I]) => (
          <button key={id} type="button" aria-current={special === id ? "page" : undefined} onClick={() => setSpecial(id)}
            className={cx("flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]", special === id ? "bg-[var(--oa-accent)] text-white" : "hover:bg-[var(--oa-hover)]")}>
            <I className="h-3.5 w-3.5" />{name}
          </button>
        ))}
        <div className="flex-1" />
        <div className="truncate px-1 text-[10px] text-[var(--oa-text-secondary)]" title={a.account.user}>{a.account.user} · {a.source}</div>
        <button type="button" className={btnCls.ghost} onClick={() => setView("setup")}><Settings2 className="h-3.5 w-3.5" />Account</button>
      </nav>

      {special === "drafts" && (
        <div className="min-w-0 flex-1 overflow-auto p-4">
          <h2 className="mb-2 text-sm font-semibold">Local drafts</h2>
          {drafts.length === 0 ? <Empty icon={<FileText className="h-8 w-8" />} title="No drafts" hint="Drafts are stored on this computer only." /> : (
            <ul className="divide-y divide-[var(--oa-border)] rounded-xl border border-[var(--oa-border)]">{drafts.map((d) => (
              <li key={d.id} className="flex items-center gap-2 px-3 py-2">
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setCompose({ ...blank, to: d.to, cc: d.cc, subject: d.subject, body: d.body, in_reply_to: d.in_reply_to, draft_id: d.id })}>
                  <div className="truncate text-sm font-medium">{d.subject || "(no subject)"}</div><div className="truncate text-xs text-[var(--oa-text-secondary)]">To: {d.to || "nobody yet"} · {fmtWhen(d.updated_at)}</div>
                </button>
                <button type="button" aria-label="Delete draft" className={btnCls.icon} onClick={async () => { await api.del(`/api/os/mail/drafts/${d.id}`).catch(() => undefined); void loadDrafts(); }}><Trash2 className="h-4 w-4" /></button>
              </li>))}</ul>
          )}
        </div>
      )}

      {special === "outbox" && (
        <div className="min-w-0 flex-1 overflow-auto p-4">
          <h2 className="mb-1 text-sm font-semibold">Outbox</h2>
          <p className="mb-2 text-xs text-[var(--oa-text-secondary)]">Every email waits for your approval before it is sent.</p>
          {jobs.length === 0 ? <Empty icon={<Send className="h-8 w-8" />} title="Nothing sent this session" /> : (
            <ul className="space-y-2">{jobs.map((j) => (
              <li key={j.id} className="flex items-center gap-3 rounded-xl border border-[var(--oa-border)] px-3 py-2">
                <div className="min-w-0 flex-1"><div className="truncate text-sm font-medium">{j.subject || "(no subject)"}</div><div className="truncate text-xs text-[var(--oa-text-secondary)]">To: {j.to.join(", ")} · {fmtWhen(j.created_at)}</div>
                  {j.status === "failed" && <div className="text-xs text-rose-400">{j.message}</div>}</div>
                <span className={cx("rounded-full border px-2 py-0.5 text-[11px]", j.status === "sent" ? "border-emerald-500/40 bg-emerald-500/10" : j.status === "pending_approval" ? "border-amber-400/50 bg-amber-400/10" : j.status === "sending" ? "border-sky-400/40 bg-sky-400/10" : "border-rose-400/40 bg-rose-400/10")}>
                  {j.status === "pending_approval" ? "Waiting for approval" : j.status}
                </span>
                {j.status === "pending_approval" && <button type="button" className={btnCls.ghost} onClick={() => { setCompose({ ...blank, to: j.to.join(", "), subject: j.subject }); setTracking(j.id); }}>Track</button>}
              </li>))}</ul>
          )}
        </div>
      )}

      {!special && (
        <>
          {/* list */}
          <section aria-label="Messages" className="flex w-72 shrink-0 flex-col border-r border-[var(--oa-border)]">
            <div className="space-y-1.5 border-b border-[var(--oa-border)] p-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-[var(--oa-text-secondary)]" />
                <input aria-label="Search mail" className={cx(fieldCls, "pl-7")} placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
              </div>
              <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={unread} onChange={(e) => setUnread(e.target.checked)} />Unread only{unseenInbox ? ` (${unseenInbox} in inbox)` : ""}</label>
            </div>
            <div className="min-h-0 flex-1 overflow-auto">
              {listErr && <ErrorBox error={listErr} onRetry={() => void loadList(0)} />}
              {listLoading && msgs.length === 0 && <div className="flex justify-center py-8"><Spinner /></div>}
              {!listLoading && !listErr && msgs.length === 0 && <Empty icon={<Inbox className="h-8 w-8" />} title={dq || unread ? "No matching messages" : "This folder is empty"} />}
              <ul>
                {msgs.map((m) => (
                  <li key={m.uid}>
                    <button type="button" onClick={() => void open(m.uid)} aria-current={sel === m.uid ? "true" : undefined}
                      className={cx("block w-full border-b border-[var(--oa-border)] px-3 py-2 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--oa-accent)]", sel === m.uid ? "bg-[var(--oa-hover-strong)]" : "hover:bg-[var(--oa-hover)]")}>
                      <div className="flex items-center gap-1.5">
                        {!m.seen && <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--oa-accent)]" aria-label="Unread" />}
                        <span className={cx("min-w-0 flex-1 truncate text-xs", !m.seen && "font-semibold")}>{m.from_name || m.from_addr}</span>
                        {m.flagged && <Flag className="h-3 w-3 text-amber-400" aria-label="Flagged" />}
                        <span className="shrink-0 text-[10px] text-[var(--oa-text-secondary)]">{fmtWhen(m.date)}</span>
                      </div>
                      <div className={cx("truncate text-xs", !m.seen && "font-semibold")}>{m.subject}</div>
                      <div className="truncate text-[11px] text-[var(--oa-text-secondary)]">{m.snippet}</div>
                    </button>
                  </li>
                ))}
              </ul>
              {msgs.length < total && !listErr && (
                <div className="p-2"><button type="button" className={cx(btnCls.ghost, "w-full")} disabled={listLoading} onClick={() => void loadList(msgs.length)}>{listLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Load more ({total - msgs.length} left)</button></div>
              )}
            </div>
          </section>

          {/* reader */}
          <section aria-label="Message" className="flex min-w-0 flex-1 flex-col">
            {fullLoading && <div className="flex h-full items-center justify-center"><Spinner className="h-6 w-6" /></div>}
            {fullErr && <ErrorBox error={fullErr} />}
            {!fullLoading && !full && !fullErr && <Empty icon={<MailOpen className="h-10 w-10" />} title="Select a message to read" hint="Messages are shown as plain text. Remote images and scripts are never loaded." />}
            {!fullLoading && full && (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="space-y-1 border-b border-[var(--oa-border)] p-3">
                  <h2 className="break-words text-base font-semibold">{full.subject}</h2>
                  <div className="text-xs"><b>{full.from_name}</b> <span className="text-[var(--oa-text-secondary)]">&lt;{full.from_addr}&gt;</span></div>
                  <div className="truncate text-[11px] text-[var(--oa-text-secondary)]">To: {full.to}{full.cc ? ` · Cc: ${full.cc}` : ""} · {full.date}</div>
                  <div className="flex flex-wrap gap-1.5 pt-1" role="toolbar" aria-label="Message actions">
                    <button type="button" className={btnCls.ghost} onClick={() => reply(full)}><CornerUpLeft className="h-3.5 w-3.5" />Reply</button>
                    <button type="button" className={btnCls.ghost} onClick={() => forward(full)}><Forward className="h-3.5 w-3.5" />Forward</button>
                    <button type="button" className={btnCls.ghost} onClick={() => void flags(full, { seen: !full.seen })}>{full.seen ? <MailIcon className="h-3.5 w-3.5" /> : <MailOpen className="h-3.5 w-3.5" />}Mark {full.seen ? "unread" : "read"}</button>
                    <button type="button" className={btnCls.ghost} aria-pressed={full.flagged} onClick={() => void flags(full, { flagged: !full.flagged })}><Flag className="h-3.5 w-3.5" />{full.flagged ? "Unflag" : "Flag"}</button>
                    <button type="button" className={btnCls.danger} onClick={() => void del(full.uid)}><Trash2 className="h-3.5 w-3.5" />Delete</button>
                    <span className="mx-1 w-px bg-[var(--oa-border)]" />
                    <button type="button" className={btnCls.ghost} disabled={ai?.loading} onClick={() => void runAi("summarize")}><Sparkles className="h-3.5 w-3.5" />Summarize this thread</button>
                    <button type="button" className={btnCls.ghost} disabled={ai?.loading} onClick={() => void runAi("reply")}><Sparkles className="h-3.5 w-3.5" />Draft a reply</button>
                  </div>
                </div>
                <div className="min-h-0 flex-1 overflow-auto p-3">
                  {ai && (
                    <div className="mb-3 rounded-xl border border-[var(--oa-accent)]/40 bg-[var(--oa-hover)] p-3 text-sm" role="status">
                      <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold"><Sparkles className="h-3.5 w-3.5 text-[var(--oa-accent)]" />{ai.kind === "summarize" ? "Summary" : "Suggested reply"} <span className="font-normal text-[var(--oa-text-secondary)]">(AI, nothing is sent)</span></div>
                      {ai.loading && <div className="flex items-center gap-2 text-xs text-[var(--oa-text-secondary)]"><Spinner />Working…</div>}
                      {ai.error && <ErrorBox error={ai.error} />}
                      {ai.reply && <div className="whitespace-pre-wrap break-words">{ai.reply}</div>}
                      {ai.reply && ai.kind === "reply" && (
                        <div className="mt-2"><button type="button" className={btnCls.primary} onClick={() => setCompose({ ...blank, to: ai.replyTo ?? full.from_addr, subject: /^re:/i.test(full.subject) ? full.subject : `Re: ${full.subject}`, in_reply_to: full.message_id, references: `${full.references} ${full.message_id}`.trim(), body: ai.reply })}>Use as draft</button></div>
                      )}
                    </div>
                  )}
                  {(full.html_sanitized || full.remote_content_blocked > 0) && (
                    <p className="mb-2 flex items-center gap-1.5 rounded-lg border border-[var(--oa-border)] bg-[var(--oa-hover)] px-2.5 py-1 text-[11px] text-[var(--oa-text-secondary)]"><ShieldAlert className="h-3.5 w-3.5" />
                      {full.html_sanitized ? "HTML was converted to plain text." : ""}{full.remote_content_blocked > 0 ? ` ${full.remote_content_blocked} remote image(s) blocked.` : ""}</p>
                  )}
                  <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed">{full.body || "(empty message)"}</pre>
                  {full.truncated && <p className="mt-2 text-xs text-[var(--oa-text-secondary)]">Message truncated.</p>}
                  {full.attachments.length > 0 && (
                    <div className="mt-4 border-t border-[var(--oa-border)] pt-3">
                      <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold"><Paperclip className="h-3.5 w-3.5" />Attachments ({full.attachments.length})</h3>
                      <ul className="space-y-1">{full.attachments.map((at) => (
                        <li key={at.index} className="flex items-center gap-2 rounded-lg border border-[var(--oa-border)] px-2.5 py-1.5 text-xs">
                          <span className="min-w-0 flex-1 truncate">{at.filename}</span><span className="text-[var(--oa-text-secondary)]">{fmtSize(at.size)}</span>
                          <button type="button" className={btnCls.ghost} aria-label={`Download ${at.filename}`} onClick={() => void download(full.uid, at.index)}><Download className="h-3.5 w-3.5" />Download</button>
                        </li>))}</ul>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        </>
      )}

      <Modal open={!!compose} onClose={closeCompose} title={tracking ? "Sending email" : "New message"} width="max-w-2xl">
        {compose && (tracking ? (
          <SendTracker jobId={tracking} onClose={closeCompose} onBack={() => setTracking(null)} />
        ) : (
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <div><label className={label} htmlFor="c-to">To</label><input id="c-to" className={fieldCls} value={compose.to} onChange={(e) => setCompose({ ...compose, to: e.target.value })} placeholder="name@example.com, …" autoFocus /></div>
            <div><label className={label} htmlFor="c-cc">Cc</label><input id="c-cc" className={fieldCls} value={compose.cc} onChange={(e) => setCompose({ ...compose, cc: e.target.value })} /></div>
            <div><label className={label} htmlFor="c-sub">Subject</label><input id="c-sub" className={fieldCls} value={compose.subject} onChange={(e) => setCompose({ ...compose, subject: e.target.value })} /></div>
            <div><label className={label} htmlFor="c-body">Message</label><textarea id="c-body" rows={10} className={cx(fieldCls, "resize-y font-sans")} value={compose.body} onChange={(e) => setCompose({ ...compose, body: e.target.value })} /></div>
            <p className="flex items-center gap-1.5 text-[11px] text-[var(--oa-text-secondary)]"><ShieldAlert className="h-3.5 w-3.5" />Sending always asks for your approval first.</p>
            {sendErr && <ErrorBox error={sendErr} />}
            <div className="flex justify-end gap-2">
              <button type="button" className={btnCls.ghost} onClick={() => void saveDraft()}>Save draft</button>
              <button type="button" className={btnCls.ghost} onClick={closeCompose}>Discard</button>
              <button type="submit" className={btnCls.primary} disabled={sendBusy || !compose.to.trim()}>{sendBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}Request send</button>
            </div>
          </form>
        ))}
      </Modal>
    </div>
  );
}

"use client";
import React, { useState } from "react";
import { Dices, Eye, EyeOff, Star } from "lucide-react";
import { btnCls, cx, inputCls, Modal, Segmented } from "../_ui";
import { emptyItem, type Item } from "./api";
import { Field, Generator, StrengthMeter, useStrength } from "./parts";

export function ItemForm({ initial, busy, error, onSave, onCancel }: { initial: Item; busy: boolean; error: string; onSave: (i: Item) => void; onCancel: () => void }) {
  const [it, setIt] = useState<Item>(initial);
  const [show, setShow] = useState(false);
  const [gen, setGen] = useState(false);
  const [tags, setTags] = useState(initial.tags.join(", "));
  const st = useStrength(it.type === "login" ? it.password : "");
  const set = <K extends keyof Item>(k: K, v: Item[K]) => setIt((p) => ({ ...p, [k]: v }));
  const setCard = (k: string, v: string) => setIt((p) => ({ ...p, card: { ...(p.card ?? emptyItem("card").card!), [k]: v } }));
  const isNew = !initial.id;
  return (
    <form
      className="space-y-3 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ ...it, tags: tags.split(",").map((t) => t.trim()).filter(Boolean) });
      }}
    >
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">{isNew ? "New item" : "Edit item"}</h2>
        <button type="button" aria-pressed={it.favorite} aria-label="Favorite" className={btnCls.icon} onClick={() => set("favorite", !it.favorite)}>
          <Star className={cx("h-4 w-4", it.favorite && "fill-amber-400 text-amber-400")} />
        </button>
      </div>
      {isNew && (
        <Segmented label="Item type" value={it.type} onChange={(t) => setIt({ ...emptyItem(t), name: it.name, tags: it.tags, favorite: it.favorite })} options={[{ id: "login", label: "Login" }, { id: "note", label: "Secure note" }, { id: "card", label: "Card" }]} />
      )}
      <Field label="Name"><input required autoFocus className={inputCls} value={it.name} onChange={(e) => set("name", e.target.value)} maxLength={200} /></Field>
      {it.type === "login" && (
        <>
          <Field label="Website"><input className={inputCls} value={it.site} onChange={(e) => set("site", e.target.value)} placeholder="example.com" /></Field>
          <Field label="Username / email"><input className={inputCls} autoComplete="off" value={it.username} onChange={(e) => set("username", e.target.value)} /></Field>
          <Field label="Password">
            <div className="flex gap-1.5">
              <input className={cx(inputCls, "font-mono")} type={show ? "text" : "password"} autoComplete="new-password" value={it.password} onChange={(e) => set("password", e.target.value)} />
              <button type="button" className={btnCls.icon} aria-label={show ? "Hide password" : "Show password"} onClick={() => setShow(!show)}>{show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>
              <button type="button" className={btnCls.ghost} onClick={() => setGen(true)}><Dices className="h-3.5 w-3.5" /> Generate</button>
            </div>
          </Field>
          {it.password && <StrengthMeter {...st} hints={st.hints} />}
          <Field label="One-time code secret (TOTP, base32 or otpauth:// link)"><input className={cx(inputCls, "font-mono")} autoComplete="off" value={it.totp} onChange={(e) => set("totp", e.target.value)} /></Field>
        </>
      )}
      {it.type === "card" && (
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2"><Field label="Cardholder"><input className={inputCls} value={it.card?.holder ?? ""} onChange={(e) => setCard("holder", e.target.value)} /></Field></div>
          <div className="col-span-2"><Field label="Card number"><input className={cx(inputCls, "font-mono")} inputMode="numeric" autoComplete="off" value={it.card?.number ?? ""} onChange={(e) => setCard("number", e.target.value)} /></Field></div>
          <Field label="Expiry (MM/YY)"><input className={inputCls} value={it.card?.expiry ?? ""} onChange={(e) => setCard("expiry", e.target.value)} maxLength={10} /></Field>
          <Field label="Security code"><input className={cx(inputCls, "font-mono")} type="password" autoComplete="off" value={it.card?.cvv ?? ""} onChange={(e) => setCard("cvv", e.target.value)} maxLength={8} /></Field>
        </div>
      )}
      <Field label="Notes"><textarea className={cx(inputCls, "min-h-[80px] resize-y")} value={it.notes} onChange={(e) => set("notes", e.target.value)} /></Field>
      <Field label="Tags (comma separated)"><input className={inputCls} value={tags} onChange={(e) => setTags(e.target.value)} placeholder="work, finance" /></Field>
      {error && <div role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-400">{error}</div>}
      <div className="flex justify-end gap-2 pt-1">
        <button type="button" className={btnCls.ghost} onClick={onCancel}>Cancel</button>
        <button type="submit" className={btnCls.primary} disabled={busy || !it.name.trim()}>{busy ? "Saving…" : "Save"}</button>
      </div>
      <Modal open={gen} onClose={() => setGen(false)} title="Password generator" width="max-w-md">
        <Generator onUse={(pw) => { set("password", pw); setShow(true); setGen(false); }} />
      </Modal>
    </form>
  );
}

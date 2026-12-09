"use client";
import React, { useState } from "react";
import { ChevronUp, Folder } from "lucide-react";
import { api } from "@/os/api";
import { btnCls, Empty, ErrorBox, Modal, Spinner, useGet } from "../_ui";

interface Entry { name: string; path: string; type: string; is_image?: boolean }
interface Listing { path: string; parent: string | null; entries: Entry[] }

/** pick an image file or a folder from the virtual FS */
export function FilePicker({ open, onClose, onPick, title = "Choose image", kind = "image" }: { open: boolean; onClose: () => void; onPick: (path: string) => void; title?: string; kind?: "image" | "folder" }) {
  const [path, setPath] = useState("");
  const places = useGet<{ id: string; name: string; path: string }[] | { places: { id: string; name: string; path: string }[] }>(open ? "/api/os/fs/places" : null);
  const pl = Array.isArray(places.data) ? places.data : places.data?.places ?? [];
  const cur = path || pl.find((p) => p.id === "pictures")?.path || pl.find((p) => p.id === "home")?.path || "";
  const list = useGet<Listing>(open && cur ? `/api/os/fs/list?path=${encodeURIComponent(cur)}&hidden=0` : null);
  const entries = (list.data?.entries ?? []).filter((e) => e.type === "dir" || (kind === "image" && e.is_image));
  return (
    <Modal open={open} onClose={onClose} title={title} width="max-w-lg">
      <div className="mb-2 flex flex-wrap gap-1">
        {pl.filter((p) => ["home", "pictures", "downloads", "desktop", "documents"].includes(p.id)).map((p) => <button key={p.id} type="button" className={btnCls.ghost} onClick={() => setPath(p.path)}>{p.name}</button>)}
      </div>
      <div className="mb-2 flex items-center gap-1 truncate text-[11px] text-[var(--oa-text-secondary)]">
        <button type="button" aria-label="Parent folder" disabled={!list.data?.parent} onClick={() => list.data?.parent && setPath(list.data.parent)} className={btnCls.icon}><ChevronUp className="h-4 w-4" /></button>
        <span className="min-w-0 flex-1 truncate">{list.data?.path ?? cur}</span>
        {kind === "folder" && list.data?.path && <button type="button" className={btnCls.primary} onClick={() => onPick(list.data!.path)}>Use this folder</button>}
      </div>
      <div className="max-h-72 overflow-y-auto">
        {list.loading || places.loading ? <div className="flex justify-center p-6"><Spinner /></div> : list.error ? <ErrorBox error={list.error} onRetry={() => void list.reload()} /> : entries.length === 0 ? <Empty title={kind === "image" ? "No images here" : "No sub-folders"} hint={kind === "image" ? "Open a folder that contains pictures." : "Use this folder or go up."} /> : (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {entries.map((e) => e.type === "dir" ? (
              <button key={e.path} type="button" onClick={() => setPath(e.path)} className="flex flex-col items-center gap-1 rounded-lg p-2 text-xs hover:bg-[var(--oa-hover)]"><Folder className="h-8 w-8 text-amber-300" /><span className="w-full truncate text-center">{e.name}</span></button>
            ) : (
              <button key={e.path} type="button" onClick={() => onPick(e.path)} className="group flex flex-col items-center gap-1 rounded-lg p-1.5 text-xs hover:bg-[var(--oa-hover)]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={api.url(`/api/os/fs/raw?path=${encodeURIComponent(e.path)}`)} alt={e.name} loading="lazy" className="aspect-video w-full rounded-md object-cover" />
                <span className="w-full truncate text-center">{e.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
export const EMOJIS = "😀 😎 🤖 👾 🦊 🐱 🐶 🐼 🦄 🐙 🦉 🐧 🌵 🌸 🍀 🔥 ⚡ 🌈 ⭐ 🌙 ☀️ 🌊 🍕 🍩 ☕ 🎧 🎮 🎨 🎬 📚 💡 🔒 🔑 🧭 🚀 🛰️ 🧪 🧠 💎 🏆 📈 📁 📝 🗓️ ⏰ 🔔 🛡️ 🧰 🔧".split(" ");

"use client";
import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, File as FileIcon, Folder, FolderOpen, Loader2 } from "lucide-react";
import { api } from "@/os/api";
import { useOsEvents } from "@/os/events";
import { dirname } from "../_shared/util";

interface Ent { name: string; path: string; type: "dir" | "file" | "link" }

export default function Tree({ root, activePath, onOpen }: { root: string; activePath: string | null; onOpen: (p: string) => void }) {
  const [kids, setKids] = useState<Record<string, Ent[] | "loading" | "error">>({});
  const [open, setOpen] = useState<Set<string>>(new Set([root]));

  const load = useCallback(async (p: string) => {
    setKids((k) => ({ ...k, [p]: k[p] && k[p] !== "error" ? k[p] : "loading" }));
    try {
      const r = await api.get<{ entries: Ent[] }>(`/api/os/fs/list?path=${encodeURIComponent(p)}&hidden=0`);
      setKids((k) => ({ ...k, [p]: r.entries ?? [] }));
    } catch {
      setKids((k) => ({ ...k, [p]: "error" }));
    }
  }, []);

  useEffect(() => {
    setKids({});
    setOpen(new Set([root]));
    load(root);
  }, [root, load]);

  useOsEvents(useCallback((ev) => {
    if (ev.kind !== "fs_change") return;
    const d = dirname(String(ev.path ?? ""));
    setKids((k) => { if (k[d]) load(d); return k; });
  }, [load]));

  const toggle = (p: string) => {
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(p)) n.delete(p);
      else { n.add(p); if (!kids[p]) load(p); }
      return n;
    });
  };

  const render = (dir: string, depth: number): React.ReactNode => {
    const list = kids[dir];
    if (list === "loading" || list === undefined) return <div className="flex items-center gap-1.5 px-2 py-1 text-[11px] opacity-50" style={{ paddingLeft: 8 + depth * 12 }}><Loader2 size={11} className="animate-spin" />Loading…</div>;
    if (list === "error") return <button onClick={() => load(dir)} className="px-2 py-1 text-[11px] text-amber-400" style={{ paddingLeft: 8 + depth * 12 }}>Failed — retry</button>;
    if (!list.length) return <div className="px-2 py-1 text-[11px] opacity-40" style={{ paddingLeft: 8 + depth * 12 }}>Empty</div>;
    return list.map((e) => {
      const isDir = e.type === "dir";
      const isOpen = open.has(e.path);
      return (
        <div key={e.path}>
          <button
            onClick={() => (isDir ? toggle(e.path) : onOpen(e.path))}
            className={`flex w-full items-center gap-1 rounded-md py-[3px] pr-2 text-left text-xs transition-colors hover:bg-white/10 ${activePath === e.path ? "bg-white/15" : ""}`}
            style={{ paddingLeft: 6 + depth * 12 }}
            title={e.path}
          >
            {isDir ? (isOpen ? <ChevronDown size={12} className="shrink-0 opacity-60" /> : <ChevronRight size={12} className="shrink-0 opacity-60" />) : <span className="w-3 shrink-0" />}
            {isDir ? (isOpen ? <FolderOpen size={14} className="shrink-0 text-amber-400" /> : <Folder size={14} className="shrink-0 text-amber-400" />) : <FileIcon size={14} className="shrink-0 opacity-60" />}
            <span className="truncate">{e.name}</span>
          </button>
          {isDir && isOpen && render(e.path, depth + 1)}
        </div>
      );
    });
  };

  return <div className="py-1">{render(root, 0)}</div>;
}

"use client";

import React, { useState } from "react";
import { FilePlus, FileText, Folder, FolderPlus, RefreshCw, Save } from "lucide-react";
import { WorkspaceEntry } from "@/stores/useSystemData";

interface FilesAppProps {
  brainUrl: string;
  token: string;
  files: WorkspaceEntry[];
  workspacePath: string;
  onRefresh: () => void;
  onInspectWithAi: (filename: string) => void;
}

export function FilesApp({
  brainUrl,
  token,
  files,
  workspacePath,
  onRefresh,
  onInspectWithAi,
}: FilesAppProps) {
  const [editingFile, setEditingFile] = useState<string | null>(null);
  const [content, setContent] = useState("");
  const [newName, setNewName] = useState("");
  const [statusMsg, setStatusMsg] = useState("");

  const openFile = async (name: string) => {
    setStatusMsg("");
    const res = await fetch(
      `${brainUrl}/api/workspace/read?path=${encodeURIComponent(name)}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (res.ok) {
      const data = await res.json();
      setEditingFile(name);
      setContent(data.content || "");
    }
  };

  const saveFile = async () => {
    if (!editingFile) return;
    const res = await fetch(`${brainUrl}/api/workspace/write`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ path: editingFile, content }),
    });
    if (res.ok) {
      setStatusMsg(`Saved ${editingFile}`);
      onRefresh();
    }
  };

  const createFile = async () => {
    const clean = newName.trim();
    if (!clean) return;
    await fetch(`${brainUrl}/api/workspace/write`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ path: clean, content: "" }),
    });
    setNewName("");
    onRefresh();
    await openFile(clean);
  };

  const createFolder = async () => {
    const clean = newName.trim();
    if (!clean) return;
    await fetch(`${brainUrl}/api/workspace/mkdir`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ path: clean }),
    });
    setNewName("");
    onRefresh();
  };

  if (editingFile !== null) {
    return (
      <div className="flex h-full flex-col gap-2">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => setEditingFile(null)}
            className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-slate-200 hover:bg-white/10"
          >
            Back to Files
          </button>
          <span className="font-mono text-xs text-slate-300">{editingFile}</span>
          <button
            type="button"
            onClick={() => void saveFile()}
            className="flex items-center gap-1 rounded-lg bg-[var(--oa-accent)] px-3 py-1 text-xs font-semibold text-white"
          >
            <Save className="h-3.5 w-3.5" />
            <span>Save</span>
          </button>
        </div>
        {statusMsg && <div className="text-[11px] text-emerald-300">{statusMsg}</div>}
        <textarea
          value={content}
          onChange={(e) => setContent(e.target.value)}
          className="min-h-0 flex-1 resize-none rounded-xl border border-white/10 bg-black/40 p-3 font-mono text-xs text-slate-100 focus:outline-none"
        />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 rounded-xl bg-black/25 px-3 py-2 font-mono text-xs text-slate-300">
        <span className="truncate">{workspacePath || "./workspace"}</span>
        <button type="button" onClick={onRefresh} className="rounded-lg p-1 hover:bg-white/10">
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex items-center gap-2">
        <input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="New file or folder name..."
          className="flex-1 rounded-xl border border-white/10 bg-black/30 px-3 py-1.5 text-xs text-slate-100 focus:outline-none"
        />
        <button
          type="button"
          onClick={() => void createFile()}
          className="flex items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-white/10"
        >
          <FilePlus className="h-3.5 w-3.5" />
          <span>File</span>
        </button>
        <button
          type="button"
          onClick={() => void createFolder()}
          className="flex items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-white/10"
        >
          <FolderPlus className="h-3.5 w-3.5" />
          <span>Folder</span>
        </button>
      </div>

      {files.length === 0 ? (
        <p className="py-8 text-center text-xs text-slate-400">Workspace directory is empty.</p>
      ) : (
        <div className="divide-y divide-white/5 rounded-xl border border-white/10 bg-white/[0.02]">
          {files.map((f) => (
            <div
              key={f.name}
              className="flex items-center justify-between px-3 py-2 text-xs text-slate-200 hover:bg-white/5"
            >
              <button
                type="button"
                onClick={() => f.type === "file" && void openFile(f.name)}
                className="flex items-center gap-2 text-left"
              >
                {f.type === "dir" ? (
                  <Folder className="h-4 w-4 text-amber-300" />
                ) : (
                  <FileText className="h-4 w-4 text-sky-300" />
                )}
                <span>{f.name}</span>
              </button>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px] text-slate-400">
                  {f.type === "dir" ? "DIR" : `${f.size} B`}
                </span>
                {f.type === "file" && (
                  <button
                    type="button"
                    onClick={() => onInspectWithAi(f.name)}
                    className="rounded-md bg-white/10 px-2 py-0.5 text-[11px] hover:bg-white/20"
                  >
                    AI Inspect
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

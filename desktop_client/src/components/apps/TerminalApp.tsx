"use client";

import React, { useRef, useState } from "react";
import { Terminal as TermIcon, Trash2 } from "lucide-react";

interface TermLine {
  id: number;
  cwd: string;
  cmd: string;
  stdout: string;
  stderr: string;
  exitCode: number;
}

interface TerminalAppProps {
  brainUrl: string;
  token: string;
}

export function TerminalApp({ brainUrl, token }: TerminalAppProps) {
  const [cmd, setCmd] = useState("");
  const [cwd, setCwd] = useState("./workspace");
  const [lines, setLines] = useState<TermLine[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [running, setRunning] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);

  const execCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = cmd.trim();
    if (!clean || running) return;
    setRunning(true);
    setHistory((h) => [clean, ...h].slice(0, 50));
    setHistIdx(-1);
    setCmd("");

    try {
      const res = await fetch(`${brainUrl}/api/terminal/exec`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ command: clean }),
      });
      const data = await res.json();
      if (data.cwd) setCwd(data.cwd);
      setLines((prev) => [
        ...prev,
        {
          id: Date.now(),
          cwd: data.cwd || cwd,
          cmd: clean,
          stdout: data.stdout || "",
          stderr: data.stderr || "",
          exitCode: Number(data.exit_code ?? 0),
        },
      ]);
      setTimeout(() => endRef.current?.scrollIntoView({ behavior: "smooth" }), 30);
    } catch (err) {
      setLines((prev) => [
        ...prev,
        { id: Date.now(), cwd, cmd: clean, stdout: "", stderr: String(err), exitCode: -1 },
      ]);
    } finally {
      setRunning(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp" && history.length > 0) {
      e.preventDefault();
      const next = Math.min(history.length - 1, histIdx + 1);
      setHistIdx(next);
      setCmd(history[next]);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (histIdx <= 0) {
        setHistIdx(-1);
        setCmd("");
      } else {
        const next = histIdx - 1;
        setHistIdx(next);
        setCmd(history[next]);
      }
    }
  };

  return (
    <div className="flex h-full flex-col rounded-xl border border-white/10 bg-black/50 p-3 font-mono text-xs">
      <div className="mb-2 flex items-center justify-between border-b border-white/10 pb-2 text-[11px] text-slate-400">
        <div className="flex items-center gap-1.5">
          <TermIcon className="h-3.5 w-3.5 text-purple-300" />
          <span className="truncate">{cwd}</span>
        </div>
        <button
          type="button"
          onClick={() => setLines([])}
          className="flex items-center gap-1 rounded px-2 py-0.5 hover:bg-white/10"
        >
          <Trash2 className="h-3 w-3" />
          <span>Clear</span>
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-1">
        {lines.length === 0 && (
          <p className="text-slate-500">
            OpenAgentOS Terminal (SafetyGate protected — destructive commands prompt for Tier-2 approval).
          </p>
        )}
        {lines.map((l) => (
          <div key={l.id} className="space-y-1">
            <div className="text-emerald-300">
              <span className="text-slate-500">{l.cwd}$</span> {l.cmd}
            </div>
            {l.stdout && <pre className="whitespace-pre-wrap text-slate-200">{l.stdout}</pre>}
            {l.stderr && <pre className="whitespace-pre-wrap text-rose-300">{l.stderr}</pre>}
          </div>
        ))}
        <div ref={endRef} />
      </div>

      <form onSubmit={execCommand} className="mt-2 flex items-center gap-2 border-t border-white/10 pt-2">
        <span className="text-emerald-400">$</span>
        <input
          value={cmd}
          onChange={(e) => setCmd(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={running ? "Running..." : "Enter shell command (ls -la, uname -a, git status...)"}
          disabled={running}
          className="w-full bg-transparent text-slate-100 placeholder-slate-500 focus:outline-none"
        />
      </form>
    </div>
  );
}

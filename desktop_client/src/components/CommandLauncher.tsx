"use client";

import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Camera, Clipboard, Laptop, Send, Smartphone, Sparkles, Zap } from "lucide-react";
import { SkillItem } from "@/stores/useBrainSocket";
import { useTheme } from "@/theme/ThemeProvider";

interface CommandLauncherProps {
  skills: SkillItem[];
  onSubmit: (text: string, targetDevice: string, mode: string) => void;
  focusSignal: number;
}

export function CommandLauncher({ skills, onSubmit, focusSignal }: CommandLauncherProps) {
  const { settings } = useTheme();
  const [input, setInput] = useState("");
  const [target, setTarget] = useState<"laptop" | "android">("laptop");
  const [mode, setMode] = useState<"auto" | "fast" | "deep">("auto");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (focusSignal > 0) {
      inputRef.current?.focus();
    }
  }, [focusSignal]);

  const showSlashMenu = input.startsWith("/") && !input.includes(" ");
  const query = input.slice(1).toLowerCase();
  const matchedSkills = skills.filter((s) => s.name.toLowerCase().includes(query)).slice(0, 5);

  const handleSend = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!input.trim()) return;
    let resolvedTarget = target;
    let cleanText = input.trim();
    if (cleanText.startsWith("@android ")) {
      resolvedTarget = "android";
      cleanText = cleanText.replace(/^@android\s+/, "");
    } else if (cleanText.startsWith("@laptop ")) {
      resolvedTarget = "laptop";
      cleanText = cleanText.replace(/^@laptop\s+/, "");
    }
    onSubmit(cleanText, resolvedTarget, mode);
    setInput("");
  };

  const injectShortcut = (prefix: string) => {
    setInput((prev) => `${prefix}${prev}`.trimStart());
    inputRef.current?.focus();
  };

  return (
    <div className="relative w-full">
      <form
        onSubmit={handleSend}
        className={`oa-glass flex items-center gap-3 px-4 transition-all ${
          settings.density === "compact" ? "py-2.5" : "py-3.5"
        }`}
      >
        <Sparkles className="h-5 w-5 shrink-0 text-[var(--oa-accent)]" />
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask OpenAgentOS anything... (/ for skills, @android or @laptop, Super+Space)"
          className="w-full bg-transparent text-sm text-[var(--oa-text-primary)] placeholder-[var(--oa-text-secondary)] focus:outline-none"
        />

        {/* Quick Context & Target Pills */}
        <div className="hidden items-center gap-1.5 sm:flex">
          <button
            type="button"
            onClick={() => injectShortcut("Use my clipboard: ")}
            title="Attach clipboard context"
            className="rounded-lg border border-white/10 px-2 py-1 text-xs text-slate-300 hover:bg-white/10"
          >
            <Clipboard className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => injectShortcut("Inspect my screen and ")}
            title="Attach screen context"
            className="rounded-lg border border-white/10 px-2 py-1 text-xs text-slate-300 hover:bg-white/10"
          >
            <Camera className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setTarget((t) => (t === "laptop" ? "android" : "laptop"))}
            className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-white/10"
          >
            {target === "laptop" ? <Laptop className="h-3.5 w-3.5" /> : <Smartphone className="h-3.5 w-3.5" />}
            <span>@{target}</span>
          </button>

          <button
            type="button"
            onClick={() => setMode((m) => (m === "auto" ? "deep" : m === "deep" ? "fast" : "auto"))}
            className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-white/10"
            title="Execution loop mode"
          >
            <Zap className="h-3.5 w-3.5 text-[var(--oa-accent)]" />
            <span>{mode}</span>
          </button>
        </div>

        <button
          type="submit"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--oa-accent)] text-white shadow transition hover:opacity-90"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>

      {/* Slash Skill Autocomplete */}
      <AnimatePresence>
        {showSlashMenu && matchedSkills.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            className="oa-glass absolute left-0 right-0 z-30 mt-2 overflow-hidden p-1.5"
          >
            {matchedSkills.map((sk) => (
              <button
                key={sk.name}
                type="button"
                onClick={() => {
                  setInput(`/${sk.name} `);
                  inputRef.current?.focus();
                }}
                className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs hover:bg-white/10"
              >
                <span className="font-mono font-semibold text-[var(--oa-accent)]">/{sk.name}</span>
                <span className="truncate pl-4 text-slate-400">{sk.description}</span>
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

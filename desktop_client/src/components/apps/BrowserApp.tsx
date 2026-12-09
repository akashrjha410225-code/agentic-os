"use client";

import React, { useState } from "react";
import { Globe, MousePointerClick, RefreshCw, Sparkles } from "lucide-react";

interface DomElementItem {
  index: number;
  tag: string;
  text: string;
  href?: string;
}

interface BrowserAppProps {
  brainUrl: string;
  token: string;
  refreshSignal?: number;
  onAskAgent: (prompt: string) => void;
}

export function BrowserApp({ brainUrl, token, refreshSignal = 0, onAskAgent }: BrowserAppProps) {
  const [urlInput, setUrlInput] = useState("https://example.com");
  const [currentUrl, setCurrentUrl] = useState("");
  const [title, setTitle] = useState("OpenAgentOS Browser");
  const [screenshot, setScreenshot] = useState("");
  const [elements, setElements] = useState<DomElementItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  React.useEffect(() => {
    void runAction({ action: "navigate", url: "https://example.com" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    if (refreshSignal > 0) {
      void runAction({ action: "refresh" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);

  const runAction = async (body: Record<string, unknown>) => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`${brainUrl}/api/browser/action`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        setError(`Browser error (${res.status})`);
        return;
      }
      const data = await res.json();
      if (data.error) {
        setError(String(data.error));
      }
      setCurrentUrl(data.url || urlInput);
      setUrlInput(data.url || urlInput);
      setTitle(data.title || "Loaded");
      setScreenshot(data.screenshot_b64 || "");
      setElements(data.elements || []);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex h-full flex-col gap-2.5">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runAction({ action: "navigate", url: urlInput });
        }}
        className="flex items-center gap-2"
      >
        <div className="flex flex-1 items-center gap-2 rounded-xl border border-white/10 bg-black/30 px-3 py-1.5">
          <Globe className="h-3.5 w-3.5 text-cyan-300" />
          <input
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Enter URL (e.g. https://example.com)"
            className="w-full bg-transparent text-xs text-slate-100 focus:outline-none"
          />
        </div>
        <button
          type="submit"
          disabled={loading}
          className="rounded-xl bg-[var(--oa-accent)] px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
        >
          {loading ? "Loading..." : "Go"}
        </button>
        <button
          type="button"
          onClick={() => void runAction({ action: "refresh" })}
          className="rounded-xl border border-white/10 bg-white/5 p-1.5 text-slate-200 hover:bg-white/10"
          title="Reload"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
        {currentUrl && (
          <button
            type="button"
            onClick={() => onAskAgent(`Extract markdown from ${currentUrl} and summarize it`)}
            className="flex items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-white/10"
          >
            <Sparkles className="h-3.5 w-3.5 text-[var(--oa-accent)]" />
            <span>Summarize</span>
          </button>
        )}
      </form>

      {error && (
        <div className="rounded-lg bg-rose-500/20 px-3 py-1.5 text-xs text-rose-200">{error}</div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-2.5 lg:grid-cols-[1fr_220px]">
        <div className="flex items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-black/40">
          {screenshot ? (
            <img
              src={`data:image/png;base64,${screenshot}`}
              alt={title}
              className="h-full w-full object-contain"
            />
          ) : (
            <div className="p-6 text-center text-xs text-slate-400">
              <Globe className="mx-auto mb-2 h-7 w-7 text-cyan-300 opacity-75" />
              <p className="font-medium text-slate-200">OpenAgentOS Built-In Browser</p>
              <p className="mt-1">Enter a URL above and click Go to browse inside OpenAgentOS.</p>
            </div>
          )}
        </div>

        <div className="flex min-h-0 flex-col rounded-xl border border-white/10 bg-black/25 p-2">
          <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
            <MousePointerClick className="h-3.5 w-3.5 text-[var(--oa-accent)]" />
            <span>Interactive DOM ({elements.length})</span>
          </div>
          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
            {elements.map((el) => (
              <button
                key={el.index}
                type="button"
                onClick={() => void runAction({ action: "click", index: el.index })}
                className="w-full truncate rounded-lg bg-white/5 px-2 py-1 text-left font-mono text-[11px] text-slate-200 hover:bg-white/15"
                title={el.text || el.tag}
              >
                <span className="text-[var(--oa-accent)]">[{el.index}]</span> {el.tag}:{" "}
                {el.text || el.href || "element"}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

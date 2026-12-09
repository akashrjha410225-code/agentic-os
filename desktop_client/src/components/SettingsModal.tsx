"use client";

import React, { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Slider from "@radix-ui/react-slider";
import * as Switch from "@radix-ui/react-switch";
import { Palette, RotateCcw, Settings, X } from "lucide-react";
import { LayoutPresetId, THEME_PRESETS, ThemeId } from "@/theme/presets";
import { useTheme } from "@/theme/ThemeProvider";

interface SettingsModalProps {
  brainUrl: string;
  token: string;
  onSaveConnection: (url: string, token: string) => void;
}

const LAYOUTS: Array<{ id: LayoutPresetId; name: string; desc: string }> = [
  { id: "spotlight_orb", name: "Floating Spotlight + Orb", desc: "Super+Space launcher + reactive voice pill" },
  { id: "dock_pill", name: "Dock & Top Pill", desc: "Bottom skill/device dock + minimal top status pill" },
  { id: "panel_drawer", name: "Panel & Command Drawer", desc: "Anchored side panel + command workspace" },
];

export function SettingsModal({ brainUrl, token, onSaveConnection }: SettingsModalProps) {
  const { settings, updateSettings, resetDefaults } = useTheme();
  const [open, setOpen] = useState(false);
  const [urlInput, setUrlInput] = useState(brainUrl);
  const [tokInput, setTokInput] = useState(token);

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (v) {
          setUrlInput(brainUrl);
          setTokInput(token);
        }
      }}
    >
      <Dialog.Trigger asChild>
        <button
          type="button"
          title="Appearance & Brain Settings"
          className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-slate-200 hover:bg-white/10"
        >
          <Settings className="h-4 w-4" />
        </button>
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm" />
        <Dialog.Content className="oa-glass fixed left-1/2 top-1/2 z-50 max-h-[85vh] w-[92vw] max-w-2xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto p-6 focus:outline-none">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Palette className="h-5 w-5 text-[var(--oa-accent)]" />
              <Dialog.Title className="text-base font-semibold text-white">
                Shell Appearance & Kernel Settings
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <button className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>

          {/* Theme Switcher */}
          <div className="mt-5">
            <label className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Visual Theme
            </label>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(Object.keys(THEME_PRESETS) as ThemeId[]).map((tid) => {
                const preset = THEME_PRESETS[tid];
                const active = settings.themeId === tid;
                return (
                  <button
                    key={tid}
                    type="button"
                    onClick={() => updateSettings({ themeId: tid })}
                    className={`rounded-xl border p-3 text-left transition ${
                      active
                        ? "border-[var(--oa-accent)] bg-white/10"
                        : "border-white/10 bg-white/5 hover:bg-white/10"
                    }`}
                  >
                    <div className="text-xs font-semibold text-white">{preset.name}</div>
                    <div className="mt-1 line-clamp-2 text-[11px] text-slate-400">
                      {preset.description}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Layout Preset Switcher */}
          <div className="mt-5">
            <label className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Shell Layout Preset
            </label>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
              {LAYOUTS.map((l) => {
                const active = settings.layoutId === l.id;
                return (
                  <button
                    key={l.id}
                    type="button"
                    onClick={() => updateSettings({ layoutId: l.id })}
                    className={`rounded-xl border p-3 text-left transition ${
                      active
                        ? "border-[var(--oa-accent)] bg-white/10"
                        : "border-white/10 bg-white/5 hover:bg-white/10"
                    }`}
                  >
                    <div className="text-xs font-semibold text-white">{l.name}</div>
                    <div className="mt-1 text-[11px] text-slate-400">{l.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Fine-grained Appearance Controls */}
          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <div className="flex justify-between text-xs text-slate-300">
                <span>Blur Intensity</span>
                <span>{settings.blurIntensity}px</span>
              </div>
              <Slider.Root
                className="relative mt-2 flex h-5 w-full touch-none items-center"
                value={[settings.blurIntensity]}
                min={0}
                max={36}
                step={2}
                onValueChange={([v]) => updateSettings({ blurIntensity: v })}
              >
                <Slider.Track className="relative h-1.5 grow rounded-full bg-white/15">
                  <Slider.Range className="absolute h-full rounded-full bg-[var(--oa-accent)]" />
                </Slider.Track>
                <Slider.Thumb className="block h-4 w-4 rounded-full bg-white shadow" />
              </Slider.Root>
            </div>

            <div>
              <div className="flex justify-between text-xs text-slate-300">
                <span>Corner Radius</span>
                <span>{settings.cornerRadius}px</span>
              </div>
              <Slider.Root
                className="relative mt-2 flex h-5 w-full touch-none items-center"
                value={[settings.cornerRadius]}
                min={6}
                max={28}
                step={2}
                onValueChange={([v]) => updateSettings({ cornerRadius: v })}
              >
                <Slider.Track className="relative h-1.5 grow rounded-full bg-white/15">
                  <Slider.Range className="absolute h-full rounded-full bg-[var(--oa-accent)]" />
                </Slider.Track>
                <Slider.Thumb className="block h-4 w-4 rounded-full bg-white shadow" />
              </Slider.Root>
            </div>

            <div className="flex items-center justify-between rounded-xl border border-white/10 bg-white/5 px-3 py-2">
              <span className="text-xs text-slate-200">Accent Color</span>
              <input
                type="color"
                value={settings.accentOverride}
                onChange={(e) => updateSettings({ accentOverride: e.target.value })}
                className="h-7 w-10 cursor-pointer rounded border-0 bg-transparent"
              />
            </div>

            <div className="flex items-center justify-between rounded-xl border border-white/10 bg-white/5 px-3 py-2">
              <span className="text-xs text-slate-200">Compact Density</span>
              <Switch.Root
                checked={settings.density === "compact"}
                onCheckedChange={(c) => updateSettings({ density: c ? "compact" : "comfortable" })}
                className="h-5 w-9 rounded-full bg-white/20 data-[state=checked]:bg-[var(--oa-accent)]"
              >
                <Switch.Thumb className="block h-4 w-4 translate-x-0.5 rounded-full bg-white transition-transform data-[state=checked]:translate-x-4" />
              </Switch.Root>
            </div>
          </div>

          {/* Brain Connection */}
          <div className="mt-5 space-y-2 rounded-xl border border-white/10 bg-black/25 p-3">
            <div className="text-xs font-semibold text-slate-300">Brain Daemon Connection</div>
            <input
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="http://127.0.0.1:8420"
              className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-1.5 font-mono text-xs text-white"
            />
            <input
              type="password"
              value={tokInput}
              onChange={(e) => setTokInput(e.target.value)}
              placeholder="OPENAGENT_TOKEN"
              className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-1.5 font-mono text-xs text-white"
            />
            <button
              type="button"
              onClick={() => onSaveConnection(urlInput, tokInput)}
              className="rounded-lg bg-[var(--oa-accent)] px-3 py-1.5 text-xs font-semibold text-white"
            >
              Reconnect Brain
            </button>
          </div>

          <div className="mt-4 flex justify-between">
            <button
              type="button"
              onClick={resetDefaults}
              className="flex items-center gap-1.5 text-xs text-slate-400 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Appearance</span>
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

"use client";

import React, { useEffect, useMemo, useRef } from "react";
import { Bot, FolderOpen, Image as ImageIcon, LayoutGrid, Lock, Settings, StickyNote, Terminal } from "lucide-react";
import { useAppearance } from "@/os/appearance";
import { AppearanceApplier } from "./AppearanceApplier";
import { ActionHUD } from "./ActionHUD";
import { VoiceControlBridge } from "./VoiceControlBridge";
import ActivityReporter from "./ActivityReporter";
import { KeyHints, StickyKeysHud, useShortcuts } from "./useShortcuts";
import { ApprovalModal } from "@/components/ApprovalModal";
import { useBrain } from "@/os/brain";
import { usePrefs } from "@/os/prefs";
import { useUi } from "@/os/ui";
import { useWm, restoreSession } from "@/os/wm";
import { ContextMenu } from "./ContextMenu";
import { CommandPalette } from "./CommandPalette";
import { Dock } from "./Dock";
import { Launcher } from "./Launcher";
import { LockScreen } from "./LockScreen";
import { NotificationBridge, NotificationCenter, Toasts } from "./NotificationCenter";
import { Panel } from "./Panel";
import { PowerMenu, QuickSettings } from "./QuickSettings";
import { Wallpaper } from "./Wallpaper";
import { Widgets } from "./Widgets";
import { SnapPreview, WindowFrame } from "./WindowFrame";
import { BootSplash } from "./BootSplash";
import { usePopoverBehaviour } from "./panelPos";

function useIdleLock() {
  const mins = usePrefs((s) => s.prefs.idle_lock_minutes);
  useEffect(() => {
    if (!mins || mins <= 0) return;
    let t: ReturnType<typeof setTimeout>;
    const reset = () => { clearTimeout(t); t = setTimeout(() => useUi.getState().lock(), mins * 60_000); };
    const ev = ["pointerdown", "pointermove", "keydown", "wheel"] as const;
    ev.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    reset();
    return () => { clearTimeout(t); ev.forEach((e) => window.removeEventListener(e, reset)); };
  }, [mins]);
}

/** lock after the machine slept: a long gap between timer ticks means the clock jumped (suspend/resume) */
function useLockOnResume() {
  const on = useAppearance((s) => s.a.privacy.lockOnSuspend);
  useEffect(() => {
    if (!on) return;
    let last = Date.now();
    const t = setInterval(() => {
      const n = Date.now();
      if (n - last > 45_000) useUi.getState().lock();
      last = n;
    }, 5000);
    return () => clearInterval(t);
  }, [on]);
}

export function Shell() {
  const { pendingApproval, decideApproval, requestedWindow, connected, triggerPanic, listenerState, cycleListenerState } = useBrain();
  const wm = useWm();
  const ui = useUi();
  const prefsLoaded = usePrefs((s) => s.loaded);
  const loadPrefs = usePrefs((s) => s.load);
  const shortcutCtx = useMemo(() => ({ triggerPanic }), [triggerPanic]);
  useShortcuts(shortcutCtx);
  useIdleLock();
  useLockOnResume();
  usePopoverBehaviour();
  const desk = useAppearance((a) => a.a.desktop);
  const voiceAtStart = useAppearance((a) => a.a.agent.voiceAtStart);
  const voiced = useRef(false);

  useEffect(() => {
    loadPrefs();
    useAppearance.getState().hydrate();
    const restored = restoreSession();
    if (!restored) useWm.getState().open("agent");
    // startup apps (skip those already open from the restored session)
    for (const id of useAppearance.getState().a.startup.apps) {
      if (!useWm.getState().windows.some((w) => w.appId === id)) useWm.getState().open(id);
    }
  }, [loadPrefs]);

  useEffect(() => {
    if (connected && voiceAtStart && !voiced.current && listenerState === "OFF") { voiced.current = true; cycleListenerState(); }
  }, [connected, voiceAtStart, listenerState, cycleListenerState]);

  useEffect(() => {
    if (requestedWindow?.id) wm.open(requestedWindow.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedWindow]);


  const focused = wm.focusedId();
  const onDesktopMenu = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("section,nav,button,input")) return;
    e.preventDefault();
    if (!desk.menu) return;
    const mi = desk.menuItems;
    const on = (k: string) => mi[k] !== false;
    const groups: { show: boolean; items: { label: string; icon: React.ReactNode; onClick: () => void }[] }[] = [
      { show: on("ask"), items: [{ label: "Ask agent…", icon: <Bot className="h-3.5 w-3.5" />, onClick: () => ui.setPalette(true) }] },
      { show: on("terminal") || on("note") || on("files"), items: [
        ...(on("terminal") ? [{ label: "New terminal", icon: <Terminal className="h-3.5 w-3.5" />, onClick: () => wm.open("terminal") }] : []),
        ...(on("note") ? [{ label: "New note", icon: <StickyNote className="h-3.5 w-3.5" />, onClick: () => wm.open("notes") }] : []),
        ...(on("files") ? [{ label: "Files", icon: <FolderOpen className="h-3.5 w-3.5" />, onClick: () => wm.open("files") }] : []),
      ] },
      { show: on("wallpaper") || on("activities") || on("settings"), items: [
        ...(on("wallpaper") ? [{ label: "Change wallpaper", icon: <ImageIcon className="h-3.5 w-3.5" />, onClick: () => wm.open("settings", { section: "wallpaper" }) }] : []),
        ...(on("activities") ? [{ label: "Activities", icon: <LayoutGrid className="h-3.5 w-3.5" />, onClick: () => ui.setLauncher(true) }] : []),
        ...(on("settings") ? [{ label: "Settings", icon: <Settings className="h-3.5 w-3.5" />, onClick: () => wm.open("settings") }] : []),
      ] },
      { show: on("lock"), items: [{ label: "Lock screen", icon: <Lock className="h-3.5 w-3.5" />, onClick: () => ui.lock() }] },
    ];
    const items: Parameters<typeof ui.showMenu>[2] = [];
    groups.filter((g) => g.show && g.items.length).forEach((g, gi) => { if (gi) items.push({ separator: true }); items.push(...g.items); });
    if (!items.length) return;
    ui.showMenu(e.clientX, e.clientY, items);
  };

  return (
    <div className="fixed inset-0 overflow-hidden text-[var(--oa-text-primary)]" onContextMenu={onDesktopMenu}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => e.preventDefault()}>
      <Wallpaper />
      <Widgets />
      <Panel />
      {wm.windows.map((w) => (
        <WindowFrame key={w.id} win={w} active={focused === w.id} visible={w.workspace === wm.workspace} />
      ))}
      <SnapPreview />
      <Dock />
      <Launcher />
      <CommandPalette />
      <NotificationCenter />
      <QuickSettings />
      <PowerMenu />
      <ContextMenu />
      <Toasts />
      <ActionHUD />
      <StickyKeysHud />
      <KeyHints />
      <AppearanceApplier />
      <NotificationBridge />
      <VoiceControlBridge />
      <ActivityReporter />
      <ApprovalModal request={pendingApproval} onDecide={decideApproval} />
      <LockScreen />
      <BootSplash ready={prefsLoaded || connected} />
    </div>
  );
}

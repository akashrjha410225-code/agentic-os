"use client";
import React, { useEffect, useMemo, useState } from "react";
import {
  Accessibility as A11yIcon, Archive, Bell, Bluetooth as BtIcon, Bot, CalendarClock, Clock, Command, FileType, Globe2, HardDrive, Info, Keyboard, LayoutDashboard,
  Lock, Monitor, MonitorCog, PanelBottom, PanelTop, Palette, Power, Rocket, Search, Shapes, Type, UserRound, Volume2, Wallpaper, Wifi, AppWindow, Music2, X,
} from "lucide-react";
import type { AppProps } from "@/os/types";
import { cx } from "../_ui";
import { Bluetooth, Display, Network, PowerSection, Sound } from "./devices";
import { About } from "./misc";
import { Privacy } from "./misc";
import { IconsPage } from "./icons";
import { DesktopPage, DockPage, PanelPage, WindowsPage } from "./shellpages";
import { FontsPage, SoundsPage, ThemePage, WallpaperPage } from "./theme";
import { DateTimePage, DefaultsPage, NotificationsPage, RegionPage, StartupPage, StoragePage } from "./system";
import { AccessibilityPage, ShortcutsPage } from "./a11y";
import { AccountsPage, AgentVoicePage, BackupPage } from "./agentvoice";

type Page = { id: string; label: string; icon: React.ComponentType<{ className?: string }>; el: React.ComponentType<any>; keys: string };
const GROUPS: { label: string; pages: Page[] }[] = [
  { label: "Personalization", pages: [
    { id: "icons", label: "Icons", icon: Shapes, el: IconsPage, keys: "icon style shape size glyph stroke pack tint emoji rename hide launcher" },
    { id: "dock", label: "Dock", icon: PanelBottom, el: DockPage, keys: "dock position magnification auto-hide pinned indicator labels spacing" },
    { id: "panel", label: "Top panel", icon: PanelTop, el: PanelPage, keys: "panel clock seconds 12 24 hour date tray battery network volume height" },
    { id: "windows", label: "Windows", icon: AppWindow, el: WindowsPage, keys: "window title bar buttons radius shadow border animation snap focus workspaces edge" },
    { id: "theme", label: "Theme & colour", icon: Palette, el: ThemePage, keys: "theme dark light accent colour color blur glass noise custom dracula nord solarized schedule" },
    { id: "wallpaper", label: "Wallpaper", icon: Wallpaper, el: WallpaperPage, keys: "wallpaper background slideshow image solid lock screen dim blur" },
    { id: "fonts", label: "Fonts & pointer", icon: Type, el: FontsPage, keys: "font size text line cursor scrollbar terminal editor monospace dyslexia" },
    { id: "sounds", label: "Sound effects", icon: Music2, el: SoundsPage, keys: "sound effects blips volume ui" },
    { id: "desktop", label: "Desktop", icon: LayoutDashboard, el: DesktopPage, keys: "desktop widgets clock context menu right click" },
  ] },
  { label: "System", pages: [
    { id: "accounts", label: "Accounts", icon: UserRound, el: AccountsPage, keys: "account name avatar pin profile" },
    { id: "network", label: "Network", icon: Wifi, el: Network, keys: "wifi network internet" },
    { id: "bluetooth", label: "Bluetooth", icon: BtIcon, el: Bluetooth, keys: "bluetooth devices" },
    { id: "sound", label: "Sound", icon: Volume2, el: Sound, keys: "audio volume microphone output input" },
    { id: "display", label: "Display", icon: Monitor, el: Display, keys: "display brightness resolution" },
    { id: "power", label: "Power", icon: Power, el: PowerSection, keys: "power battery profile suspend" },
    { id: "datetime", label: "Date & time", icon: Clock, el: DateTimePage, keys: "date time zone timezone ntp 12 24" },
    { id: "region", label: "Language & region", icon: Globe2, el: RegionPage, keys: "language region units first day week locale" },
    { id: "defaults", label: "Default apps", icon: FileType, el: DefaultsPage, keys: "default apps file types open with" },
    { id: "startup", label: "Startup apps", icon: Rocket, el: StartupPage, keys: "startup login autostart boot" },
    { id: "notifications", label: "Notifications", icon: Bell, el: NotificationsPage, keys: "notifications dnd do not disturb toast mute quiet hours" },
    { id: "storage", label: "Storage", icon: HardDrive, el: StoragePage, keys: "storage disk usage space partitions" },
  ] },
  { label: "Accessibility & input", pages: [
    { id: "accessibility", label: "Accessibility", icon: A11yIcon, el: AccessibilityPage, keys: "accessibility large text contrast motion transparency cursor focus sticky keys screen reader" },
    { id: "shortcuts", label: "Keyboard shortcuts", icon: Keyboard, el: ShortcutsPage, keys: "keyboard shortcuts keybindings hotkeys rebind" },
  ] },
  { label: "Agent & security", pages: [
    { id: "agent", label: "Agent & voice", icon: Bot, el: AgentVoicePage, keys: "agent voice wake word speech autonomy pulse suggestions hud proactive brain connection token" },
    { id: "privacy", label: "Privacy & security", icon: Lock, el: Privacy, keys: "privacy security pin lock idle suspend" },
  ] },
  { label: "Maintenance", pages: [
    { id: "backup", label: "Backup & reset", icon: Archive, el: BackupPage, keys: "backup export import reset restore" },
    { id: "about", label: "About", icon: Info, el: About, keys: "about system info hostname kernel" },
  ] },
];
const PAGES = GROUPS.flatMap((g) => g.pages);
const ALIAS: Record<string, string> = { appearance: "theme", personalization: "theme", sounds: "sounds", keyboard: "shortcuts", pulse: "agent", voice: "agent", lock: "privacy" };
const resolve = (id?: string) => { const r = id ? (ALIAS[id] ?? id) : "theme"; return PAGES.some((p) => p.id === r) ? r : "theme"; };

export default function SettingsApp({ args }: AppProps) {
  const [sec, setSec] = useState(resolve(args?.section as string | undefined));
  const [q, setQ] = useState("");
  const want = args?.section as string | undefined;
  const editApp = args?.editApp as string | undefined;
  useEffect(() => { if (want) setSec(resolve(want)); }, [want, args]);
  const cur = PAGES.find((p) => p.id === sec)!;
  const Cur = cur.el;
  const needle = q.trim().toLowerCase();
  const results = useMemo(() => (needle ? PAGES.filter((p) => (p.label + " " + p.keys).toLowerCase().includes(needle)) : []), [needle]);
  const btn = (p: Page) => (
    <button key={p.id} type="button" onClick={() => { setSec(p.id); }} aria-current={sec === p.id ? "page" : undefined}
      className={cx("flex w-full shrink-0 items-center gap-2.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-sm transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]", sec === p.id ? "bg-[var(--oa-accent)] text-[var(--oa-accent-text)]" : "text-[var(--oa-text-secondary)] hover:bg-[var(--oa-hover)] hover:text-[var(--oa-text-primary)]")}>
      <p.icon className="h-4 w-4 shrink-0" /><span className="truncate">{p.label}</span>
    </button>
  );
  return (
    <div className="relative flex h-full min-h-0 flex-col text-[var(--oa-text-primary)] sm:flex-row">
      <nav aria-label="Settings sections" className="flex shrink-0 flex-col gap-0.5 overflow-y-auto border-b border-[var(--oa-border)] p-1.5 sm:w-56 sm:border-b-0 sm:border-r max-sm:max-h-40">
        <div className="relative mb-1.5">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--oa-text-secondary)]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search settings" aria-label="Search settings" onKeyDown={(e) => { if (e.key === "Enter" && results[0]) { setSec(results[0].id); } if (e.key === "Escape") setQ(""); }}
            className="w-full rounded-lg border border-[var(--oa-border)] bg-[var(--oa-sunken)] py-1.5 pl-8 pr-7 text-xs outline-none focus:border-[var(--oa-accent)]" />
          {q && <button type="button" aria-label="Clear search" onClick={() => setQ("")} className="absolute right-1.5 top-1.5 text-[var(--oa-text-secondary)]"><X className="h-3.5 w-3.5" /></button>}
        </div>
        {needle ? (
          results.length ? results.map(btn) : <div className="px-2 py-3 text-xs text-[var(--oa-text-secondary)]">No settings match “{q}”.</div>
        ) : GROUPS.map((g) => (
          <div key={g.label} className="mb-1">
            <div className="px-2.5 pb-0.5 pt-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--oa-text-secondary)]/80">{g.label}</div>
            {g.pages.map(btn)}
          </div>
        ))}
      </nav>
      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4" key={sec}><Cur editApp={editApp} /></main>
    </div>
  );
}
void [CalendarClock, Command, MonitorCog];

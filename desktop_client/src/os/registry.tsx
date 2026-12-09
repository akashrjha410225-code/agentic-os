"use client";

import {
  Activity, Bot, Calculator, CalendarDays, Camera, CheckSquare, Clock, Code2, Compass, FolderOpen, Globe,
  Image as ImageIcon, LayoutGrid, Music2, Package, Settings, StickyNote, Terminal as TerminalIcon, Cpu,
} from "lucide-react";
import type { AppDef } from "./types";
import { EXTRA_APPS_A } from "./registry_extra_a";
import { EXTRA_APPS_B } from "./registry_extra_b";
import AgentApp from "@/apps/agent";
import WorkspaceApp from "@/apps/workspace";
import FilesApp from "@/apps/files";
import TerminalApp from "@/apps/terminal";
import EditorApp from "@/apps/editor";
import MonitorApp from "@/apps/monitor";
import BrowserApp from "@/apps/browser";
import MediaApp from "@/apps/media";
import ImagesApp from "@/apps/images";
import CameraApp from "@/apps/camera";
import CalculatorApp from "@/apps/calculator";
import NotesApp from "@/apps/notes";
import TasksApp from "@/apps/tasks";
import CalendarApp from "@/apps/calendar";
import ClockApp from "@/apps/clock";
import SettingsApp from "@/apps/settings";
import StoreApp from "@/apps/store";
import AgentStudioApp from "@/apps/agentstudio";

const CORE_APPS: AppDef[] = [
  { id: "agent", name: "Agent", icon: Bot, tint: "from-indigo-500 to-violet-600", category: "AI", component: AgentApp,
    defaultSize: { w: 560, h: 680 }, minSize: { w: 380, h: 420 }, singleton: true, keywords: ["assistant", "chat", "ai", "jarvis", "voice"],
    description: "Talk to your OS. It plans, acts and reports in real time." },
  { id: "workspace", name: "Agent Tasks", icon: LayoutGrid, tint: "from-fuchsia-500 to-pink-600", category: "AI", component: WorkspaceApp,
    defaultSize: { w: 760, h: 520 }, singleton: true, keywords: ["tasks", "jobs", "runs", "progress"] },
  { id: "agentstudio", name: "Agent Studio", icon: Compass, tint: "from-violet-500 to-purple-700", category: "AI", component: AgentStudioApp,
    defaultSize: { w: 940, h: 620 }, singleton: true, keywords: ["audit", "approvals", "mcp", "skills", "memory", "models", "tools"],
    description: "Audit log, approvals, tools, skills and memory of the agent." },
  { id: "files", name: "Files", icon: FolderOpen, tint: "from-amber-400 to-orange-600", category: "Files", component: FilesApp,
    defaultSize: { w: 940, h: 600 }, minSize: { w: 520, h: 360 }, keywords: ["file manager", "folder", "explorer", "nautilus", "trash"] },
  { id: "terminal", name: "Terminal", icon: TerminalIcon, tint: "from-slate-600 to-slate-900", category: "Development", component: TerminalApp,
    defaultSize: { w: 820, h: 500 }, minSize: { w: 360, h: 200 }, keywords: ["shell", "bash", "console", "cli"] },
  { id: "editor", name: "Code Editor", icon: Code2, tint: "from-sky-500 to-blue-700", category: "Development", component: EditorApp,
    defaultSize: { w: 900, h: 620 }, minSize: { w: 480, h: 320 }, keywords: ["text", "code", "vim", "notepad", "ide"] },
  { id: "monitor", name: "System Monitor", icon: Activity, tint: "from-emerald-500 to-teal-700", category: "System", component: MonitorApp,
    defaultSize: { w: 920, h: 620 }, singleton: true, minSize: { w: 560, h: 380 }, keywords: ["cpu", "ram", "memory", "processes", "task manager", "htop", "services"] },
  { id: "browser", name: "Browser", icon: Globe, tint: "from-cyan-500 to-blue-600", category: "Internet", component: BrowserApp,
    defaultSize: { w: 980, h: 640 }, singleton: true, keywords: ["web", "internet", "chrome", "firefox"] },
  { id: "media", name: "Media Player", icon: Music2, tint: "from-rose-500 to-red-600", category: "Media", component: MediaApp,
    defaultSize: { w: 720, h: 480 }, keywords: ["music", "video", "audio", "player", "mp3", "mp4"] },
  { id: "images", name: "Images", icon: ImageIcon, tint: "from-pink-500 to-rose-600", category: "Media", component: ImagesApp,
    defaultSize: { w: 760, h: 560 }, keywords: ["photos", "pictures", "gallery", "viewer"] },
  { id: "camera", name: "Camera", icon: Camera, tint: "from-zinc-500 to-zinc-800", category: "Media", component: CameraApp,
    defaultSize: { w: 640, h: 520 }, singleton: true, keywords: ["webcam", "photo"] },
  { id: "notes", name: "Notes", icon: StickyNote, tint: "from-yellow-400 to-amber-500", category: "Productivity", component: NotesApp,
    defaultSize: { w: 820, h: 560 }, singleton: true, keywords: ["memo", "markdown", "write"] },
  { id: "tasks", name: "Tasks", icon: CheckSquare, tint: "from-lime-500 to-green-600", category: "Productivity", component: TasksApp,
    defaultSize: { w: 560, h: 620 }, singleton: true, keywords: ["todo", "reminders", "checklist"] },
  { id: "calendar", name: "Calendar", icon: CalendarDays, tint: "from-red-500 to-orange-600", category: "Productivity", component: CalendarApp,
    defaultSize: { w: 960, h: 640 }, singleton: true, keywords: ["events", "schedule", "agenda", "date"] },
  { id: "clock", name: "Clock", icon: Clock, tint: "from-indigo-400 to-indigo-700", category: "Utilities", component: ClockApp,
    defaultSize: { w: 520, h: 520 }, singleton: true, keywords: ["timer", "stopwatch", "alarm", "world clock", "pomodoro"] },
  { id: "calculator", name: "Calculator", icon: Calculator, tint: "from-orange-400 to-red-500", category: "Utilities", component: CalculatorApp,
    defaultSize: { w: 340, h: 520 }, singleton: true, keywords: ["math", "calc"] },
  { id: "store", name: "Software", icon: Package, tint: "from-blue-500 to-indigo-700", category: "System", component: StoreApp,
    defaultSize: { w: 940, h: 620 }, singleton: true, keywords: ["install", "apt", "flatpak", "snap", "packages", "apps store"] },
  { id: "settings", name: "Settings", icon: Settings, tint: "from-gray-500 to-gray-700", category: "System", component: SettingsApp,
    defaultSize: { w: 900, h: 620 }, singleton: true, minSize: { w: 600, h: 420 }, keywords: ["preferences", "wifi", "bluetooth", "sound", "display", "theme", "wallpaper", "power", "privacy"] },
];

export const APPS: AppDef[] = [...CORE_APPS, ...EXTRA_APPS_A, ...EXTRA_APPS_B];

export const getApp = (id: string) => APPS.find((a) => a.id === id);
export const DEFAULT_DOCK = ["agent", "files", "terminal", "browser", "editor", "notes", "calendar", "monitor", "settings"];
export { Cpu };

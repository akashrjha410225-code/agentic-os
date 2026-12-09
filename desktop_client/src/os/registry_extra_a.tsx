"use client";
import { Aperture, Archive, BookOpen, ClipboardList, CloudSun, HardDrive, Mic, PenTool } from "lucide-react";
import type { AppDef } from "./types";
import ClipboardApp from "@/apps/clipboard";
import { installClipboardCapture } from "@/apps/clipboard/capture";
import WeatherApp from "@/apps/weather";
import CaptureApp from "@/apps/capture";
import DocsApp from "@/apps/docs";
import ArchivesApp from "@/apps/archives";
import DiskUsageApp from "@/apps/diskusage";
import RecorderApp from "@/apps/recorder";
import WhiteboardApp from "@/apps/whiteboard";

// Record copy/cut/paste while the OS is focused (history lives in the backend). Shortcut: Settings -> Shortcuts -> "Clipboard history".
installClipboardCapture();

/** Apps registered by wave-2 agent A (clipboard, weather, screenshot, pdf, archive, disk usage, recorder, whiteboard…). */
export const EXTRA_APPS_A: AppDef[] = [
  { id: "clipboard", name: "Clipboard", icon: ClipboardList, tint: "from-teal-500 to-cyan-700", category: "Utilities", component: ClipboardApp,
    defaultSize: { w: 460, h: 560 }, minSize: { w: 340, h: 360 }, singleton: true,
    keywords: ["clipboard history", "copy", "paste", "ctrl+shift+v", "clipboard manager", "snippets"],
    description: "History of everything you copy. Pin, search, re-copy. Secrets are hidden." },
  { id: "weather", name: "Weather", icon: CloudSun, tint: "from-sky-400 to-blue-600", category: "Utilities", component: WeatherApp,
    defaultSize: { w: 760, h: 600 }, minSize: { w: 420, h: 420 }, singleton: true, keywords: ["forecast", "temperature", "rain", "climate", "city"],
    description: "Current conditions, hourly and 7-day forecast for any city (Open-Meteo)." },
  { id: "capture", name: "Screenshot", icon: Aperture, tint: "from-rose-500 to-fuchsia-700", category: "Media", component: CaptureApp,
    defaultSize: { w: 820, h: 580 }, minSize: { w: 480, h: 360 }, singleton: true, keywords: ["screenshot", "screen capture", "screen recorder", "record screen", "annotate", "snip"],
    description: "Take screenshots, annotate them and record your screen." },
  { id: "docs", name: "Documents", icon: BookOpen, tint: "from-orange-500 to-red-600", category: "Files", component: DocsApp,
    defaultSize: { w: 900, h: 660 }, minSize: { w: 460, h: 340 }, keywords: ["pdf", "pdf viewer", "pdf reader", "markdown", "csv", "document viewer", "reader"],
    description: "Read PDF, Markdown, HTML and CSV files." },
  { id: "archives", name: "Archives", icon: Archive, tint: "from-amber-500 to-yellow-700", category: "Files", component: ArchivesApp,
    defaultSize: { w: 720, h: 540 }, minSize: { w: 460, h: 360 }, keywords: ["zip", "tar", "unzip", "extract", "compress", "tar.gz", "archive manager"],
    description: "Browse, extract and create zip / tar archives safely." },
  { id: "diskusage", name: "Disk Usage", icon: HardDrive, tint: "from-emerald-500 to-green-700", category: "System", component: DiskUsageApp,
    defaultSize: { w: 940, h: 620 }, minSize: { w: 520, h: 400 }, singleton: true, keywords: ["storage", "space", "treemap", "disk analyzer", "baobab", "large files", "cleanup"],
    description: "See what is using your disk space." },
  { id: "recorder", name: "Voice Recorder", icon: Mic, tint: "from-red-500 to-rose-700", category: "Media", component: RecorderApp,
    defaultSize: { w: 480, h: 600 }, minSize: { w: 340, h: 420 }, singleton: true, keywords: ["microphone", "record audio", "sound recorder", "voice memo", "transcribe", "dictate"],
    description: "Record voice memos, play them back and transcribe them." },
  { id: "whiteboard", name: "Whiteboard", icon: PenTool, tint: "from-violet-500 to-indigo-700", category: "Productivity", component: WhiteboardApp,
    defaultSize: { w: 980, h: 660 }, minSize: { w: 520, h: 380 }, keywords: ["drawing", "sketch", "sticky notes", "diagram", "brainstorm", "canvas"],
    description: "An infinite canvas for sketches and sticky notes. The agent can summarise it." },
];

import type { ComponentType } from "react";
import type { LucideIcon } from "lucide-react";

export interface WindowState {
  id: string;
  appId: string;
  title: string;
  args?: Record<string, unknown>;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  workspace: number;
  minimized: boolean;
  maximized: boolean;
  /** rolled up to its title bar */
  shaded?: boolean;
  snapped: SnapZone | null;
  /** geometry before maximize/snap, used to restore */
  restore?: { x: number; y: number; w: number; h: number };
}

export type SnapZone = "left" | "right" | "top-left" | "top-right" | "bottom-left" | "bottom-right";

export interface AppProps {
  win: WindowState;
  args?: Record<string, unknown>;
}

export type AppCategory = "AI" | "System" | "Files" | "Productivity" | "Internet" | "Media" | "Utilities" | "Development";

export interface AppDef {
  id: string;
  name: string;
  icon: LucideIcon;
  /** tailwind gradient classes for the dock/launcher tile */
  tint: string;
  category: AppCategory;
  component: ComponentType<AppProps>;
  defaultSize: { w: number; h: number };
  minSize?: { w: number; h: number };
  singleton?: boolean;
  keywords?: string[];
  description?: string;
}

export interface Notification {
  id: string;
  app: string;
  title: string;
  body: string;
  level: "info" | "success" | "warning" | "error" | "agent";
  created_at: string;
  read: boolean;
  dismissed: boolean;
  actions: { label: string; action: string; args?: Record<string, unknown> }[];
  icon?: string;
}

export interface StreamSnapshot {
  t: number;
  cpu: { percent: number; per_core: number[]; freq_mhz?: number; load: number[] };
  mem: { total: number; used: number; available: number; percent: number; swap_total: number; swap_used: number };
  disk: {
    partitions: { mount: string; device: string; fstype: string; total: number; used: number; percent: number }[];
    io: { read_bps: number; write_bps: number };
  };
  net: { rx_bps: number; tx_bps: number; ifaces: { name: string; up: boolean; ip?: string; rx_bps: number; tx_bps: number }[] };
  temps: { label: string; current: number }[];
  battery: { percent: number; plugged: boolean; secs_left?: number | null } | null;
  top: { pid: number; name: string; cpu: number; mem: number; user: string }[];
}

"use client";

import { useEffect, useState } from "react";

export interface TelemetryData {
  cpu_percent: number;
  cpu_cores: number;
  ram_used_gb: number;
  ram_total_gb: number;
  ram_percent: number;
  disk_free_gb: number;
  disk_percent: number;
  battery_percent: number | null;
  battery_plugged: boolean | null;
}

export interface WorkspaceEntry {
  name: string;
  type: "dir" | "file";
  size: number;
}

export interface InstalledApp {
  name: string;
  exec: string;
  category: string;
}

export function useSystemData(brainUrl: string, token: string, connected: boolean) {
  const [telemetry, setTelemetry] = useState<TelemetryData | null>(null);
  const [files, setFiles] = useState<WorkspaceEntry[]>([]);
  const [workspacePath, setWorkspacePath] = useState("");
  const [installedApps, setInstalledApps] = useState<InstalledApp[]>([]);

  const refreshFiles = async () => {
    try {
      const res = await fetch(`${brainUrl}/api/workspace/files`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setFiles(data.entries || []);
        setWorkspacePath(data.path || "");
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!connected) return;
    let active = true;

    const loadApps = async () => {
      try {
        const res = await fetch(`${brainUrl}/api/apps/installed`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok && active) {
          setInstalledApps(await res.json());
        }
      } catch {
        // ignore
      }
    };

    const poll = async () => {
      try {
        const res = await fetch(`${brainUrl}/api/telemetry`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok && active) {
          setTelemetry(await res.json());
        }
      } catch {
        // ignore
      }
    };

    void loadApps();
    void poll();
    void refreshFiles();
    const id = setInterval(poll, 3000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [brainUrl, token, connected]);

  return { telemetry, files, workspacePath, installedApps, refreshFiles };
}

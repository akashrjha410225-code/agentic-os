"use client";

import { useMemo } from "react";

const DEFAULT_BRAIN_URL = process.env.NEXT_PUBLIC_BRAIN_URL || "http://127.0.0.1:8420";
const DEFAULT_TOKEN = process.env.NEXT_PUBLIC_OPENAGENT_TOKEN || "change-me-local-dev-token";

export function getConn(): { brainUrl: string; token: string } {
  let brainUrl = DEFAULT_BRAIN_URL;
  let token = DEFAULT_TOKEN;
  try {
    brainUrl = localStorage.getItem("openagent_brain_url") || brainUrl;
    token = localStorage.getItem("openagent_token") || token;
  } catch {
    /* ignore */
  }
  return { brainUrl: brainUrl.replace(/\/$/, ""), token };
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const { brainUrl, token } = getConn();
  const res = await fetch(`${brainUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const j = await res.json();
      detail = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail ?? j);
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, detail);
  }
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get("content-type") || "";
  return (ct.includes("json") ? res.json() : res.text()) as Promise<T>;
}

export const api = {
  get: <T = any>(path: string) => request<T>("GET", path),
  post: <T = any>(path: string, body: unknown = {}) => request<T>("POST", path, body),
  put: <T = any>(path: string, body: unknown = {}) => request<T>("PUT", path, body),
  del: <T = any>(path: string, body?: unknown) => request<T>("DELETE", path, body),
  /** absolute URL with ?token so <img>/<video>/<audio>/download links work */
  url(path: string): string {
    const { brainUrl, token } = getConn();
    const sep = path.includes("?") ? "&" : "?";
    return `${brainUrl}${path}${sep}token=${encodeURIComponent(token)}`;
  },
  wsUrl(path: string): string {
    const { brainUrl, token } = getConn();
    const base = brainUrl.replace(/^http/, "ws");
    const sep = path.includes("?") ? "&" : "?";
    return `${base}${path}${sep}token=${encodeURIComponent(token)}`;
  },
  async upload(path: string, dir: string, file: File) {
    const { brainUrl, token } = getConn();
    const fd = new FormData();
    fd.append("path", dir);
    fd.append("file", file);
    const res = await fetch(`${brainUrl}${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd });
    if (!res.ok) throw new ApiError(res.status, await res.text());
    return res.json();
  },
};

export function useApi() {
  return useMemo(() => api, []);
}

"use client";
import { ApiError, getConn } from "@/os/api";

/** Session token lives in memory only (never persisted). */
let session: string | null = null;
export const getSession = () => session;
export const setSession = (t: string | null) => {
  session = t;
};

export class LockedError extends Error {}

export async function vreq<T = any>(method: string, path: string, body?: unknown, auth = true): Promise<T> {
  const { brainUrl, token } = getConn();
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (auth && session) headers["X-Vault-Session"] = session;
  const res = await fetch(`${brainUrl}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const j = await res.json();
      detail = typeof j.detail === "string" ? j.detail : Array.isArray(j.detail) ? j.detail.map((d: any) => d.msg).join("; ") : JSON.stringify(j.detail ?? j);
    } catch {
      /* ignore */
    }
    if (res.status === 423) {
      session = null;
      throw new LockedError(detail);
    }
    throw new ApiError(res.status, detail);
  }
  return res.json() as Promise<T>;
}

export interface Summary {
  id: string; type: "login" | "note" | "card"; name: string; site: string; username: string; tags: string[];
  favorite: boolean; has_totp: boolean; weak: boolean; reused: boolean; strength: number | null; updated_at: string;
}
export interface Item {
  id?: string; type: "login" | "note" | "card"; name: string; site: string; username: string; password: string; notes: string;
  totp: string; tags: string[]; favorite: boolean; card: { holder: string; number: string; expiry: string; cvv: string } | null;
  strength?: { score: number; label: string; bits: number; hints: string[] } | null;
}
export interface Status {
  initialized: boolean; unlocked: boolean; timeout_min: number; remaining_s: number; items: number | null; cipher: string; retry_after: number;
}
export const emptyItem = (type: Item["type"] = "login"): Item => ({
  type, name: "", site: "", username: "", password: "", notes: "", totp: "", tags: [], favorite: false,
  card: type === "card" ? { holder: "", number: "", expiry: "", cvv: "" } : null,
});

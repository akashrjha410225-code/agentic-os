"use client";
import React from "react";
import { UserRound } from "lucide-react";
import { api } from "@/os/api";

/** avatar pref format: "emoji:🙂" | "img:/abs/path" | undefined */
export function Avatar({ value, size = 40, className = "" }: { value?: string; size?: number; className?: string }) {
  const base = "flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--oa-hover)] ring-1 ring-[var(--oa-border)] " + className;
  if (value?.startsWith("emoji:")) return <span className={base} style={{ width: size, height: size, fontSize: size * 0.55 }}>{value.slice(6)}</span>;
  if (value?.startsWith("img:")) {
    // eslint-disable-next-line @next/next/no-img-element
    return <span className={base} style={{ width: size, height: size }}><img src={api.url(`/api/os/fs/raw?path=${encodeURIComponent(value.slice(4))}`)} alt="" className="h-full w-full object-cover" draggable={false} /></span>;
  }
  return <span className={base} style={{ width: size, height: size }}><UserRound style={{ width: size * 0.5, height: size * 0.5 }} /></span>;
}

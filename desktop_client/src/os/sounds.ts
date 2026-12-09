"use client";
import { appearance } from "./appearance";

export type SoundKind = "open" | "close" | "notify" | "lock" | "unlock" | "error" | "click";
let ctx: AudioContext | null = null;
let last = 0;

const TONES: Record<SoundKind, [number, number, number][]> = {
  // [freq Hz, start s, dur s]
  open: [[520, 0, 0.07], [780, 0.06, 0.09]],
  close: [[620, 0, 0.06], [380, 0.05, 0.1]],
  notify: [[880, 0, 0.09], [1175, 0.1, 0.14]],
  lock: [[420, 0, 0.08], [300, 0.08, 0.14]],
  unlock: [[300, 0, 0.08], [460, 0.08, 0.14]],
  error: [[220, 0, 0.12], [196, 0.13, 0.16]],
  click: [[660, 0, 0.04]],
};

export function playSound(kind: SoundKind, force = false) {
  if (typeof window === "undefined") return;
  const s = appearance().sounds;
  const ev = kind === "unlock" ? "lock" : kind === "click" ? "open" : kind;
  if (!force && (!s.enabled || s.events[ev] === false)) return;
  const now = performance.now();
  if (!force && now - last < 60) return;
  last = now;
  try {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = ctx ?? new AC();
    if (ctx.state === "suspended") void ctx.resume();
    const vol = Math.max(0, Math.min(1, s.volume / 100)) * 0.18;
    const t0 = ctx.currentTime;
    for (const [f, st, d] of TONES[kind]) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + st);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + st + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + st + d);
      o.connect(g).connect(ctx.destination);
      o.start(t0 + st);
      o.stop(t0 + st + d + 0.02);
    }
  } catch { /* audio unavailable */ }
}

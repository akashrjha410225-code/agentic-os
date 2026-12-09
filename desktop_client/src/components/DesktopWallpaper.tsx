"use client";

import React from "react";
import { useTheme } from "@/theme/ThemeProvider";

export function DesktopWallpaper() {
  const { settings } = useTheme();

  if (settings.themeId === "neon_pulse") {
    return (
      <div
        className="pointer-events-none fixed inset-0 -z-10"
        style={{
          background:
            "radial-gradient(circle at 15% 20%, rgba(34,211,238,0.18), transparent 45%), " +
            "radial-gradient(circle at 85% 80%, rgba(217,70,239,0.18), transparent 45%), " +
            "radial-gradient(circle at 50% 45%, rgba(139,92,246,0.12), transparent 55%), #05060d",
        }}
      />
    );
  }

  if (settings.themeId === "pure_minimal") {
    return (
      <div
        className="pointer-events-none fixed inset-0 -z-10"
        style={{
          background: "linear-gradient(160deg, #121215 0%, #19191e 55%, #101013 100%)",
        }}
      />
    );
  }

  return (
    <div
      className="pointer-events-none fixed inset-0 -z-10"
      style={{
        background:
          "radial-gradient(circle at 18% 18%, rgba(99,102,241,0.22), transparent 48%), " +
          "radial-gradient(circle at 82% 30%, rgba(56,189,248,0.16), transparent 46%), " +
          "radial-gradient(circle at 45% 85%, rgba(168,85,247,0.16), transparent 50%), #080b14",
      }}
    />
  );
}

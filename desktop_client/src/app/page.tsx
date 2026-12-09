"use client";

import React from "react";
import { BrainProvider } from "@/os/brain";
import { Shell } from "@/shell/Shell";
import { useBrainSocket } from "@/stores/useBrainSocket";
import { ThemeProvider } from "@/theme/ThemeProvider";

function Root() {
  const brain = useBrainSocket();
  return (
    <BrainProvider value={brain}>
      <Shell />
    </BrainProvider>
  );
}

export default function Page() {
  return (
    <ThemeProvider>
      <Root />
    </ThemeProvider>
  );
}

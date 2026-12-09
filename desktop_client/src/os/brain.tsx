"use client";

import React, { createContext, useContext } from "react";
import { useBrainSocket } from "@/stores/useBrainSocket";

type BrainValue = ReturnType<typeof useBrainSocket>;
const BrainContext = createContext<BrainValue | null>(null);

export function BrainProvider({ value, children }: { value: BrainValue; children: React.ReactNode }) {
  return <BrainContext.Provider value={value}>{children}</BrainContext.Provider>;
}

export function useBrain(): BrainValue {
  const v = useContext(BrainContext);
  if (!v) throw new Error("useBrain must be used inside BrainProvider");
  return v;
}

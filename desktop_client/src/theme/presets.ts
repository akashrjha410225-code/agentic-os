export type ThemeId = "aurora_glass" | "neon_pulse" | "pure_minimal";
export type LayoutPresetId = "spotlight_orb" | "dock_pill" | "panel_drawer";
export type DensityMode = "comfortable" | "compact";

export interface ThemeTokens {
  bgPrimary: string;
  bgSecondary: string;
  bgElevated: string;
  borderHairline: string;
  textPrimary: string;
  textSecondary: string;
  accent: string;
  accentGlow: string;
  orbGradient: [string, string, string];
  blurPx: number;
  radiusPx: number;
  shadow: string;
}

export interface ThemePreset {
  id: ThemeId;
  name: string;
  description: string;
  tokens: ThemeTokens;
}

export const THEME_PRESETS: Record<ThemeId, ThemePreset> = {
  aurora_glass: {
    id: "aurora_glass",
    name: "Aurora Glass",
    description: "Crisp dark translucent frosted glass, soft neutral gradients, and restrained elegance.",
    tokens: {
      bgPrimary: "rgba(15, 18, 28, 0.72)",
      bgSecondary: "rgba(26, 31, 48, 0.60)",
      bgElevated: "rgba(36, 42, 64, 0.78)",
      borderHairline: "rgba(255, 255, 255, 0.12)",
      textPrimary: "#f8fafc",
      textSecondary: "#94a3b8",
      accent: "#6366f1",
      accentGlow: "rgba(99, 102, 241, 0.35)",
      orbGradient: ["#6366f1", "#38bdf8", "#a855f7"],
      blurPx: 20,
      radiusPx: 18,
      shadow: "0 24px 64px rgba(0, 0, 0, 0.45)",
    },
  },
  neon_pulse: {
    id: "neon_pulse",
    name: "Neon Pulse",
    description: "High-contrast obsidian glass with vibrant cyan/magenta/violet glows reactive to voice.",
    tokens: {
      bgPrimary: "rgba(8, 10, 18, 0.84)",
      bgSecondary: "rgba(16, 18, 32, 0.76)",
      bgElevated: "rgba(22, 24, 44, 0.88)",
      borderHairline: "rgba(34, 211, 238, 0.35)",
      textPrimary: "#f0fdfa",
      textSecondary: "#67e8f9",
      accent: "#22d3ee",
      accentGlow: "rgba(217, 70, 239, 0.55)",
      orbGradient: ["#22d3ee", "#d946ef", "#8b5cf6"],
      blurPx: 24,
      radiusPx: 16,
      shadow: "0 0 40px rgba(34, 211, 238, 0.25), 0 20px 50px rgba(0, 0, 0, 0.65)",
    },
  },
  pure_minimal: {
    id: "pure_minimal",
    name: "Pure Minimal",
    description: "Ultra-clean matte surfaces, razor-sharp typography, distraction-free focus mode.",
    tokens: {
      bgPrimary: "rgba(22, 22, 24, 0.96)",
      bgSecondary: "rgba(32, 32, 36, 0.96)",
      bgElevated: "rgba(42, 42, 46, 0.98)",
      borderHairline: "rgba(255, 255, 255, 0.08)",
      textPrimary: "#fafafa",
      textSecondary: "#a1a1aa",
      accent: "#e4e4e7",
      accentGlow: "rgba(255, 255, 255, 0.14)",
      orbGradient: ["#e4e4e7", "#a1a1aa", "#71717a"],
      blurPx: 8,
      radiusPx: 12,
      shadow: "0 12px 32px rgba(0, 0, 0, 0.40)",
    },
  },
};

export interface AppearanceSettings {
  themeId: ThemeId;
  layoutId: LayoutPresetId;
  accentOverride: string;
  blurIntensity: number;
  cornerRadius: number;
  density: DensityMode;
  showTelemetry: boolean;
}

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  themeId: "aurora_glass",
  layoutId: "spotlight_orb",
  accentOverride: "#6366f1",
  blurIntensity: 20,
  cornerRadius: 18,
  density: "comfortable",
  showTelemetry: true,
};

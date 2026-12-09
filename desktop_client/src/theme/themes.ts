/** Full theme definitions (colours as hex; alpha lives in `alpha`). Drives every --oa-* CSS variable. */
export interface ThemeDef {
  id: string;
  name: string;
  mode: "dark" | "light";
  /** page backdrop behind wallpaper */
  bg: string;
  surface: string;
  surface2: string;
  elevated: string;
  border: string;
  borderAlpha: number;
  text: string;
  textDim: string;
  accent: string;
  danger: string;
  success: string;
  alpha: { s: number; s2: number; e: number };
  shadow: string;
  glow?: string;
  description?: string;
  custom?: boolean;
}

const SH = "0 24px 64px rgba(0, 0, 0, 0.45)";
const SH_LIGHT = "0 18px 48px rgba(30, 41, 80, 0.18)";

export const BUILTIN_THEMES: ThemeDef[] = [
  { id: "aurora_glass", name: "Aurora Glass", mode: "dark", description: "Frosted dark glass with soft indigo accents.",
    bg: "#05060d", surface: "#0f121c", surface2: "#1a1f30", elevated: "#242a40", border: "#ffffff", borderAlpha: 0.12,
    text: "#f8fafc", textDim: "#94a3b8", accent: "#6366f1", danger: "#ef4444", success: "#10b981", alpha: { s: 0.72, s2: 0.6, e: 0.78 }, shadow: SH },
  { id: "neon_pulse", name: "Neon Pulse", mode: "dark", description: "Obsidian glass with cyan and magenta glows.",
    bg: "#04050b", surface: "#080a12", surface2: "#101220", elevated: "#161828", border: "#22d3ee", borderAlpha: 0.35,
    text: "#f0fdfa", textDim: "#67e8f9", accent: "#22d3ee", danger: "#fb4a6b", success: "#34d399", alpha: { s: 0.84, s2: 0.76, e: 0.88 },
    glow: "rgba(217, 70, 239, 0.55)", shadow: "0 0 40px rgba(34, 211, 238, 0.25), 0 20px 50px rgba(0, 0, 0, 0.65)" },
  { id: "pure_minimal", name: "Pure Minimal", mode: "dark", description: "Matte, distraction-free surfaces.",
    bg: "#0c0c0d", surface: "#161618", surface2: "#202024", elevated: "#2a2a2e", border: "#ffffff", borderAlpha: 0.08,
    text: "#fafafa", textDim: "#a1a1aa", accent: "#e4e4e7", danger: "#f87171", success: "#4ade80", alpha: { s: 0.96, s2: 0.96, e: 0.98 }, shadow: "0 12px 32px rgba(0, 0, 0, 0.40)" },
  { id: "light", name: "Light", mode: "light", description: "Bright frosted glass for daytime.",
    bg: "#dfe6f3", surface: "#ffffff", surface2: "#f1f4fa", elevated: "#ffffff", border: "#0f172a", borderAlpha: 0.13,
    text: "#0f172a", textDim: "#475569", accent: "#4f46e5", danger: "#dc2626", success: "#059669", alpha: { s: 0.8, s2: 0.7, e: 0.94 }, shadow: SH_LIGHT },
  { id: "solarized", name: "Solarized", mode: "dark", description: "Ethan Schoonover's classic teal palette.",
    bg: "#001f27", surface: "#073642", surface2: "#0a3f4c", elevated: "#0d4755", border: "#93a1a1", borderAlpha: 0.22,
    text: "#eee8d5", textDim: "#93a1a1", accent: "#268bd2", danger: "#dc322f", success: "#859900", alpha: { s: 0.82, s2: 0.72, e: 0.92 }, shadow: SH },
  { id: "nord", name: "Nord", mode: "dark", description: "Arctic, north-bluish colour palette.",
    bg: "#242933", surface: "#3b4252", surface2: "#434c5e", elevated: "#4c566a", border: "#d8dee9", borderAlpha: 0.16,
    text: "#eceff4", textDim: "#a9b4c8", accent: "#88c0d0", danger: "#bf616a", success: "#a3be8c", alpha: { s: 0.8, s2: 0.7, e: 0.9 }, shadow: SH },
  { id: "dracula", name: "Dracula", mode: "dark", description: "Dark theme with vibrant purple.",
    bg: "#16171f", surface: "#282a36", surface2: "#343746", elevated: "#44475a", border: "#f8f8f2", borderAlpha: 0.12,
    text: "#f8f8f2", textDim: "#a4aed6", accent: "#bd93f9", danger: "#ff5555", success: "#50fa7b", alpha: { s: 0.84, s2: 0.74, e: 0.92 }, shadow: SH },
  { id: "rose", name: "Rose", mode: "dark", description: "Warm dark glass with rose accents.",
    bg: "#12060c", surface: "#2a1220", surface2: "#38182a", elevated: "#4a1f36", border: "#fda4af", borderAlpha: 0.2,
    text: "#fff1f2", textDim: "#e9a8b6", accent: "#fb7185", danger: "#f43f5e", success: "#34d399", alpha: { s: 0.78, s2: 0.68, e: 0.88 }, shadow: SH },
  { id: "high_contrast", name: "High Contrast", mode: "dark", description: "Maximum legibility: pure black, white and yellow.",
    bg: "#000000", surface: "#000000", surface2: "#0a0a0a", elevated: "#111111", border: "#ffffff", borderAlpha: 0.9,
    text: "#ffffff", textDim: "#e5e5e5", accent: "#ffd60a", danger: "#ff453a", success: "#30d158", alpha: { s: 1, s2: 1, e: 1 }, shadow: "0 8px 24px rgba(0,0,0,.9)" },
];

export const ACCENT_PRESETS = [
  "#6366f1", "#8b5cf6", "#d946ef", "#f43f5e", "#f97316", "#f59e0b",
  "#84cc16", "#10b981", "#14b8a6", "#06b6d4", "#3b82f6", "#e4e4e7",
];

export const FONT_STACKS: Record<string, { label: string; css: string }> = {
  system: { label: "System", css: 'Inter, "Plus Jakarta Sans", system-ui, -apple-system, "Segoe UI", sans-serif' },
  inter: { label: "Inter", css: 'Inter, system-ui, sans-serif' },
  jakarta: { label: "Plus Jakarta Sans", css: '"Plus Jakarta Sans", Inter, system-ui, sans-serif' },
  serif: { label: "Serif", css: 'Georgia, "Iowan Old Style", "Times New Roman", serif' },
  mono: { label: "Monospace", css: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' },
  dyslexia: { label: "Dyslexia-friendly", css: '"OpenDyslexic", "Atkinson Hyperlegible", Lexend, "Comic Sans MS", "Trebuchet MS", sans-serif' },
};
export const MONO_STACKS: Record<string, { label: string; css: string }> = {
  default: { label: "JetBrains Mono", css: '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace' },
  fira: { label: "Fira Code", css: '"Fira Code", "JetBrains Mono", ui-monospace, monospace' },
  cascadia: { label: "Cascadia Code", css: '"Cascadia Code", "Cascadia Mono", ui-monospace, monospace' },
  source: { label: "Source Code Pro", css: '"Source Code Pro", ui-monospace, monospace' },
  ubuntu: { label: "Ubuntu Mono", css: '"Ubuntu Mono", ui-monospace, monospace' },
  system: { label: "System mono", css: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" },
};

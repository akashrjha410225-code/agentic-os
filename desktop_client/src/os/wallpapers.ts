export interface WallpaperPreset {
  id: string;
  name: string;
  css: string;
  /** true => animated aurora blobs drawn on top */
  animated?: boolean;
}

export const WALLPAPERS: WallpaperPreset[] = [
  { id: "aurora", name: "Aurora", animated: true,
    css: "radial-gradient(1200px 700px at 15% 10%, #312e81 0%, transparent 60%), radial-gradient(900px 600px at 85% 20%, #0e7490 0%, transparent 55%), radial-gradient(1000px 800px at 50% 100%, #581c87 0%, transparent 60%), #05060d" },
  { id: "midnight", name: "Midnight", css: "linear-gradient(160deg, #020617 0%, #0f172a 45%, #1e1b4b 100%)" },
  { id: "dusk", name: "Dusk", css: "linear-gradient(155deg, #1e1b4b 0%, #7c3aed 45%, #f472b6 100%)" },
  { id: "ocean", name: "Ocean", css: "linear-gradient(160deg, #04121f 0%, #0c4a6e 50%, #0891b2 100%)" },
  { id: "forest", name: "Forest", css: "linear-gradient(160deg, #04140d 0%, #14532d 55%, #65a30d 120%)" },
  { id: "ember", name: "Ember", css: "linear-gradient(160deg, #1c0a05 0%, #7c2d12 50%, #f59e0b 120%)" },
  { id: "graphite", name: "Graphite", css: "linear-gradient(160deg, #09090b 0%, #18181b 55%, #3f3f46 120%)" },
  { id: "sakura", name: "Sakura", css: "linear-gradient(160deg, #1f0a1a 0%, #831843 50%, #fda4af 130%)" },
  { id: "cloud", name: "Cloud", css: "linear-gradient(160deg, #e0e7ff 0%, #c7d2fe 45%, #fbcfe8 110%)" },
  { id: "sand", name: "Sand", css: "linear-gradient(160deg, #fef3c7 0%, #fdba74 60%, #fb7185 130%)" },
  { id: "mist", name: "Mist", css: "linear-gradient(160deg, #e2e8f0 0%, #94a3b8 70%, #475569 130%)" },
];

export interface WallpaperPref {
  type: "gradient" | "aurora" | "image" | "solid" | "slideshow";
  color?: string;
  folder?: string;
  interval?: number;
  id?: string;
  path?: string;
}

export const getWallpaper = (id?: string) => WALLPAPERS.find((w) => w.id === id) ?? WALLPAPERS[0];

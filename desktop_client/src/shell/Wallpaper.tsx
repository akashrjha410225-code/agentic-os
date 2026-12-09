"use client";

import React, { useEffect, useState } from "react";
import { api } from "@/os/api";
import { useAppearance, type WallpaperPrefLike } from "@/os/appearance";
import { usePrefs } from "@/os/prefs";
import { getWallpaper } from "@/os/wallpapers";

const rawUrl = (p: string) => api.url(`/api/os/fs/raw?path=${encodeURIComponent(p)}`);

/** images of a folder, for slideshow */
export function useFolderImages(folder?: string): string[] {
  const [imgs, setImgs] = useState<string[]>([]);
  useEffect(() => {
    if (!folder) { setImgs([]); return; }
    let live = true;
    api.get<{ entries: { path: string; is_image?: boolean; type: string }[] }>(`/api/os/fs/list?path=${encodeURIComponent(folder)}&hidden=0`)
      .then((r) => live && setImgs(r.entries.filter((e) => e.type !== "dir" && e.is_image).map((e) => e.path)))
      .catch(() => live && setImgs([]));
    return () => { live = false; };
  }, [folder]);
  return imgs;
}

export function WallpaperLayer({ pref, fit, blur, dim }: { pref?: WallpaperPrefLike; fit: string; blur: number; dim: number }) {
  const slide = useFolderImages(pref?.type === "slideshow" ? pref.folder : undefined);
  const [i, setI] = useState(0);
  const minutes = Math.max(0.1, pref?.interval ?? 5);
  useEffect(() => {
    if (pref?.type !== "slideshow" || slide.length < 2) return;
    const t = setInterval(() => setI((x) => (x + 1) % slide.length), minutes * 60_000);
    return () => clearInterval(t);
  }, [pref?.type, slide.length, minutes]);

  let img: string | undefined;
  if (pref?.type === "image" && pref.path) img = pref.path;
  if (pref?.type === "slideshow" && slide.length) img = slide[i % slide.length];
  const preset = getWallpaper(pref?.type === "aurora" ? "aurora" : pref?.id);
  const solid = pref?.type === "solid" ? pref.color || "#101426" : undefined;
  const fx: React.CSSProperties = blur > 0 ? { filter: `blur(${blur}px)`, transform: "scale(1.08)" } : {};
  return (
    <>
      <div className="absolute inset-0" style={fx}>
        {img ? (
          fit === "tile" ? (
            <div key={img} className="oa-fade absolute inset-0" style={{ backgroundImage: `url("${rawUrl(img)}")`, backgroundRepeat: "repeat", backgroundSize: "320px" }} />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={img} src={rawUrl(img)} alt="" draggable={false} className="oa-fade h-full w-full"
              style={{ objectFit: fit === "contain" ? "contain" : fit === "center" ? "none" : "cover", objectPosition: "center" }} />
          )
        ) : solid ? (
          <div className="absolute inset-0" style={{ background: solid }} />
        ) : (
          <div className="absolute inset-0" style={{ background: preset.css }} />
        )}
        {!img && !solid && preset.animated && (
          <>
            <div className="oa-blob" style={{ left: "8%", top: "12%", background: "#6366f1", animationDelay: "0s" }} />
            <div className="oa-blob" style={{ right: "6%", top: "28%", background: "#06b6d4", animationDelay: "-7s" }} />
            <div className="oa-blob" style={{ left: "35%", bottom: "-8%", background: "#a855f7", animationDelay: "-13s" }} />
          </>
        )}
      </div>
      <div className="absolute inset-0 bg-gradient-to-b from-black/25 via-transparent to-black/40" />
      {dim > 0 && <div className="absolute inset-0 bg-black" style={{ opacity: dim / 100 }} />}
    </>
  );
}

export function Wallpaper({ lock }: { lock?: boolean }) {
  const wp = usePrefs((s) => s.prefs.wallpaper) as WallpaperPrefLike | undefined;
  const w = useAppearance((s) => s.a.wallpaper);
  const pref = lock && w.lockMode === "custom" ? w.lock : wp ?? { type: "aurora" as const };
  return (
    <div className="fixed inset-0 overflow-hidden" style={{ zIndex: 0 }} aria-hidden>
      <WallpaperLayer pref={pref} fit={w.fit} blur={w.blur} dim={w.dim} />
    </div>
  );
}

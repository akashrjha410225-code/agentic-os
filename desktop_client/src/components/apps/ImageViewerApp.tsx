"use client";

import React, { useState } from "react";
import { Image as ImageIcon, RotateCw, Sparkles, ZoomIn, ZoomOut } from "lucide-react";
import { WorkspaceEntry } from "@/stores/useSystemData";

interface ImageViewerAppProps {
  brainUrl: string;
  token: string;
  files: WorkspaceEntry[];
  onRefresh: () => void;
  onAnalyzeImage: (filename: string) => void;
}

const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".webp", ".gif"];

export function ImageViewerApp({
  brainUrl,
  token,
  files,
  onRefresh,
  onAnalyzeImage,
}: ImageViewerAppProps) {
  const imageFiles = files.filter(
    (f) => f.type === "file" && IMAGE_EXTS.some((ext) => f.name.toLowerCase().endsWith(ext))
  );
  const [selectedName, setSelectedName] = useState("");
  const [dataUrl, setDataUrl] = useState("");
  const [zoom, setZoom] = useState(100);
  const [rotation, setRotation] = useState(0);

  const loadImage = async (name: string) => {
    setSelectedName(name);
    setZoom(100);
    setRotation(0);
    const res = await fetch(
      `${brainUrl}/api/workspace/image?path=${encodeURIComponent(name)}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (res.ok) {
      const d = await res.json();
      setDataUrl(`data:${d.mime};base64,${d.data_b64}`);
    }
  };

  return (
    <div className="flex h-full flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(40, z - 20))}
            className="rounded-lg border border-white/10 bg-white/5 p-1.5 hover:bg-white/10"
            title="Zoom Out"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="font-mono text-[11px] text-slate-300">{zoom}%</span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(240, z + 20))}
            className="rounded-lg border border-white/10 bg-white/5 p-1.5 hover:bg-white/10"
            title="Zoom In"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setRotation((r) => (r + 90) % 360)}
            className="rounded-lg border border-white/10 bg-white/5 p-1.5 hover:bg-white/10"
            title="Rotate 90°"
          >
            <RotateCw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onRefresh}
            className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[11px] text-slate-300 hover:bg-white/10"
          >
            Refresh
          </button>
        </div>

        {selectedName && (
          <button
            type="button"
            onClick={() => onAnalyzeImage(selectedName)}
            className="flex items-center gap-1 rounded-lg bg-[var(--oa-accent)] px-2.5 py-1 text-xs font-semibold text-white"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Analyze Image</span>
          </button>
        )}
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-2.5 sm:grid-cols-[170px_1fr]">
        <div className="min-h-0 overflow-y-auto rounded-xl border border-white/10 bg-black/25 p-2">
          {imageFiles.length === 0 ? (
            <p className="p-2 text-[11px] text-slate-400">
              No images in workspace yet. Take a screenshot or camera snap.
            </p>
          ) : (
            <div className="space-y-1">
              {imageFiles.map((img) => (
                <button
                  key={img.name}
                  type="button"
                  onClick={() => void loadImage(img.name)}
                  className={`flex w-full items-center gap-1.5 truncate rounded-lg px-2 py-1.5 text-left text-[11px] ${
                    selectedName === img.name
                      ? "bg-[var(--oa-accent)]/30 text-white"
                      : "text-slate-300 hover:bg-white/10"
                  }`}
                >
                  <ImageIcon className="h-3.5 w-3.5 shrink-0 text-pink-300" />
                  <span className="truncate">{img.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-center overflow-auto rounded-xl border border-white/10 bg-black/45 p-3">
          {dataUrl ? (
            <img
              src={dataUrl}
              alt={selectedName}
              style={{ width: `${zoom}%`, transform: `rotate(${rotation}deg)` }}
              className="max-w-none object-contain transition-transform"
            />
          ) : (
            <div className="text-center text-xs text-slate-400">
              <ImageIcon className="mx-auto mb-2 h-8 w-8 text-pink-300 opacity-75" />
              <p>Select an image on the left to view it</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

"use client";

import React, { useEffect, useRef, useState } from "react";
import { Camera, Sparkles } from "lucide-react";

interface CameraAppProps {
  brainUrl: string;
  token: string;
  onAnalyzeScreen: () => void;
}

export function CameraApp({ brainUrl, token, onAnalyzeScreen }: CameraAppProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [error, setError] = useState("");
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [snapUrl, setSnapUrl] = useState("");
  const [snapDevice, setSnapDevice] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          setActive(true);
        }
      } catch {
        setError("Live WebRTC preview unavailable in WebKitGTK — click Take Photo (/dev/video0) below.");
      }
    })();
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const takeHardwareSnap = async () => {
    setError("");
    setBusy(true);
    // Release any WebRTC camera handle before invoking V4L2 ffmpeg capture
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setActive(false);

    try {
      const res = await fetch(`${brainUrl}/api/camera/snap`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.data_b64) {
        setSnapUrl(`data:image/jpeg;base64,${d.data_b64}`);
        setSnapDevice(d.device || "/dev/video0");
      } else {
        setError(d.error || d.detail || `Camera snap failed (HTTP ${res.status}). Restart ./scripts/dev_up.sh if Brain is outdated.`);
      }
    } catch (err) {
      setError(`Camera request failed: ${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-black/50">
        {snapUrl ? (
          <>
            <img src={snapUrl} alt="Camera capture" className="h-full w-full object-contain" />
            {snapDevice && (
              <span className="absolute left-2 top-2 rounded-md bg-black/70 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                Captured from {snapDevice}
              </span>
            )}
          </>
        ) : active ? (
          <video ref={videoRef} autoPlay playsInline className="h-full w-full object-cover" />
        ) : (
          <div className="p-6 text-center text-xs text-slate-400">
            <Camera className="mx-auto mb-2 h-8 w-8 text-rose-300 opacity-80" />
            <p className="text-slate-200">{error || "Initializing camera..."}</p>
          </div>
        )}
      </div>
      <div className="flex justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void takeHardwareSnap()}
          className="flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/15 disabled:opacity-50"
        >
          <Camera className="h-3.5 w-3.5 text-rose-300" />
          <span>{busy ? "Capturing..." : "Take Photo (/dev/video0)"}</span>
        </button>
        <button
          type="button"
          onClick={onAnalyzeScreen}
          className="flex items-center gap-1.5 rounded-xl bg-[var(--oa-accent)] px-3 py-1.5 text-xs font-semibold text-white"
        >
          <Sparkles className="h-3.5 w-3.5" />
          <span>Capture Screen & Analyze</span>
        </button>
      </div>
    </div>
  );
}

"use client";
import React from "react";
import { MapPin } from "lucide-react";
import { useWm } from "@/os/wm";
import { WeatherIcon } from "./WeatherIcon";
import { locLabel, useForecast, useSavedLocations, useUnits } from "./useWeather";

/** Compact desktop widget: current conditions for the first saved location. Click opens the Weather app. */
export function WeatherWidget({ className = "" }: { className?: string }) {
  const units = useUnits();
  const { locs } = useSavedLocations();
  const loc = locs?.[0] ?? null;
  const { data, error } = useForecast(loc, units);
  const open = () => useWm.getState().open("weather");
  return (
    <button type="button" onClick={open} aria-label="Open Weather" className={`oa-glass flex items-center gap-3 rounded-2xl px-3.5 py-2.5 text-left transition hover:brightness-110 ${className}`} style={{ color: "var(--oa-text-primary)" }}>
      {data ? (
        <>
          <WeatherIcon icon={data.current.icon} day={data.current.is_day} size={40} label={data.current.desc} />
          <div className="min-w-0">
            <div className="text-2xl font-light tabular-nums leading-none">{Math.round(data.current.temp)}{data.unit_labels.temp}</div>
            <div className="mt-1 truncate text-xs" style={{ color: "var(--oa-text-secondary)" }}>{data.current.desc} · {loc ? locLabel(loc) : ""}</div>
          </div>
        </>
      ) : (
        <div className="flex items-center gap-2 text-xs" style={{ color: "var(--oa-text-secondary)" }}>
          <MapPin className="h-4 w-4" />
          {locs === null ? "Loading weather…" : !loc ? "Add a location in Weather" : error ? "Weather unavailable" : "Loading weather…"}
        </div>
      )}
    </button>
  );
}

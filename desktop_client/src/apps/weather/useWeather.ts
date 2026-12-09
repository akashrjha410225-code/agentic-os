"use client";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/os/api";
import { usePrefs } from "@/os/prefs";
import { errMsg } from "../_ui";

export interface Loc { name: string; lat: number; lon: number; country?: string | null; admin1?: string | null }
export interface Forecast {
  available: boolean; error?: string; units: "metric" | "imperial"; timezone?: string;
  current: { temp: number; feels: number; humidity: number; wind: number; wind_dir: number; pressure: number; is_day: boolean; code: number; desc: string; icon: string; time: string };
  hourly: { time: string; temp: number; code: number; icon: string; pop: number | null }[];
  daily: { date: string; code: number; icon: string; desc: string; max: number; min: number; pop: number | null; sunrise: string; sunset: string }[];
  unit_labels: { temp: string; wind: string };
}

export const useUnits = (): "metric" | "imperial" => (usePrefs((s) => s.prefs.units) === "imperial" ? "imperial" : "metric");

export function useSavedLocations() {
  const [locs, setLocs] = useState<Loc[] | null>(null);
  useEffect(() => { api.get<{ locations: Loc[] }>("/api/os/weather/locations").then((r) => setLocs(r.locations)).catch(() => setLocs([])); }, []);
  const save = useCallback(async (next: Loc[]) => { setLocs(next); try { await api.put("/api/os/weather/locations", { locations: next }); } catch { /* keep local */ } }, []);
  return { locs, save };
}

export function useForecast(loc: Loc | null, units: "metric" | "imperial") {
  const [data, setData] = useState<Forecast | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    if (!loc) return;
    setLoading(true);
    try {
      const r = await api.get<Forecast>(`/api/os/weather/forecast?lat=${loc.lat}&lon=${loc.lon}&units=${units}`);
      if (!r.available) { setError(r.error || "Weather is unavailable"); } else { setData(r); setError(""); }
    } catch (e) { setError(errMsg(e)); } finally { setLoading(false); }
  }, [loc, units]);
  useEffect(() => { setData(null); void load(); const t = setInterval(() => void load(), 10 * 60 * 1000); return () => clearInterval(t); }, [load]);
  return { data, error, loading, reload: load };
}

export const locLabel = (l: Loc) => [l.name, l.admin1 && l.admin1 !== l.name ? l.admin1 : null, l.country].filter(Boolean).join(", ");
export const fmtHour = (t: string) => { const d = new Date(t); return isNaN(+d) ? t.slice(11, 16) : d.toLocaleTimeString([], { hour: "numeric" }); };
export const fmtDay = (t: string, i: number) => (i === 0 ? "Today" : new Date(t + "T12:00").toLocaleDateString([], { weekday: "short" }));
export const compass = (deg: number) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round((deg % 360) / 45) % 8];

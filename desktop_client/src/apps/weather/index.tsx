"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CloudOff, Droplets, Gauge, Loader2, MapPin, Plus, RefreshCw, Search, Star, Thermometer, Trash2, Wind, X } from "lucide-react";
import type { AppProps } from "@/os/types";
import { api } from "@/os/api";
import { toast } from "@/os/toast";
import { Empty, ErrorBox, Spinner, errMsg } from "../_ui";
import { btn, card, cx, input, muted, IconBtn } from "../_ax/kit";
import { WeatherIcon } from "./WeatherIcon";
import { compass, fmtDay, fmtHour, locLabel, useForecast, useSavedLocations, useUnits, type Loc } from "./useWeather";

interface Hit extends Loc { timezone?: string }

export default function WeatherApp(_: AppProps) {
  const units = useUnits();
  const { locs, save } = useSavedLocations();
  const [cur, setCur] = useState<Loc | null>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchErr, setSearchErr] = useState("");
  const [open, setOpen] = useState(false);
  const seq = useRef(0);

  useEffect(() => { if (locs && !cur && locs[0]) setCur(locs[0]); }, [locs, cur]);
  const { data, error, loading, reload } = useForecast(cur, units);

  useEffect(() => {
    const s = q.trim();
    if (s.length < 2) { setHits([]); setSearchErr(""); return; }
    const id = ++seq.current;
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const r = await api.get<{ available: boolean; error?: string; results: Hit[] }>(`/api/os/weather/search?q=${encodeURIComponent(s)}`);
        if (id !== seq.current) return;
        setHits(r.results); setSearchErr(r.available ? (r.results.length ? "" : "No places found") : r.error || "Offline");
      } catch (e) { if (id === seq.current) setSearchErr(errMsg(e)); } finally { if (id === seq.current) setSearching(false); }
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const isSaved = (l: Loc) => !!locs?.some((x) => Math.abs(x.lat - l.lat) < 0.01 && Math.abs(x.lon - l.lon) < 0.01);
  const pick = (h: Hit) => { const l = { name: h.name, lat: h.lat, lon: h.lon, country: h.country, admin1: h.admin1 }; setCur(l); setQ(""); setHits([]); setOpen(false); };
  const add = async (l: Loc) => {
    if (!locs || isSaved(l)) return;
    if (locs.length >= 20) return void toast("Too many locations", "Remove one first (max 20).", "warning");
    await save([...locs, l]);
    toast("Location saved", locLabel(l), "success");
  };
  const remove = async (l: Loc) => {
    if (!locs) return;
    const next = locs.filter((x) => x !== l);
    await save(next);
    if (cur && Math.abs(cur.lat - l.lat) < 0.01 && Math.abs(cur.lon - l.lon) < 0.01) setCur(next[0] ?? null);
  };

  const day = data?.current.is_day ?? true;
  const bg = useMemo(() => {
    const i = data?.current.icon;
    const g = !data ? "from-slate-500/10 to-transparent" : !day ? "from-indigo-900/50 to-slate-900/20" : i === "clear" ? "from-sky-400/35 to-amber-200/10" : i === "rain" || i === "storm" ? "from-slate-500/40 to-slate-400/10" : i === "snow" ? "from-sky-200/35 to-slate-100/10" : "from-sky-400/25 to-slate-300/10";
    return `bg-gradient-to-b ${g}`;
  }, [data, day]);

  return (
    <div className="flex h-full min-h-0 text-[var(--oa-text-primary)]">
      <aside className="hidden w-52 shrink-0 flex-col border-r border-[var(--oa-border)] sm:flex" aria-label="Saved locations">
        <div className={cx("px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide", muted)}>Saved places</div>
        <div className="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
          {locs === null && <div className="p-3"><Spinner /></div>}
          {locs?.length === 0 && <div className={cx("px-2 py-3 text-xs", muted)}>No saved locations yet. Search for a city and press the star.</div>}
          {locs?.map((l) => {
            const on = !!cur && Math.abs(cur.lat - l.lat) < 0.01 && Math.abs(cur.lon - l.lon) < 0.01;
            return (
              <div key={`${l.lat},${l.lon}`} className={cx("group flex items-center rounded-lg", on && "bg-[var(--oa-accent)]/15")}>
                <button type="button" onClick={() => setCur(l)} aria-current={on} className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-[var(--oa-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oa-accent)]">
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-[var(--oa-accent)]" /><span className="truncate">{locLabel(l)}</span>
                </button>
                <IconBtn label={`Remove ${l.name}`} onClick={() => void remove(l)} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"><Trash2 className="h-3.5 w-3.5" /></IconBtn>
              </div>
            );
          })}
        </div>
      </aside>

      <main className="relative flex min-w-0 flex-1 flex-col">
        <div className="relative z-10 flex items-center gap-2 border-b border-[var(--oa-border)] p-2.5">
          <div className="relative min-w-0 flex-1">
            <Search className={cx("pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5", muted)} />
            <input value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} placeholder="Search for a city…" aria-label="Search for a city" className={cx(input, "pl-8")} />
            {open && q.trim().length >= 2 && (
              <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-64 overflow-auto rounded-xl border border-[var(--oa-border)] p-1 shadow-xl" style={{ background: "var(--oa-bg-elevated)" }} role="listbox" aria-label="Search results">
                {searching && <div className="flex items-center gap-2 p-2 text-xs"><Loader2 className="h-3.5 w-3.5 animate-spin" />Searching…</div>}
                {!searching && searchErr && <div className={cx("p-2 text-xs", muted)}>{searchErr}</div>}
                {hits.map((h) => (
                  <button key={`${h.lat},${h.lon}`} type="button" role="option" aria-selected={false} onClick={() => pick(h)} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-[var(--oa-hover)]">
                    <MapPin className="h-3.5 w-3.5 shrink-0 text-[var(--oa-accent)]" /><span className="truncate">{locLabel(h)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {q && <IconBtn label="Clear search" onClick={() => { setQ(""); setOpen(false); }}><X className="h-4 w-4" /></IconBtn>}
          {cur && <IconBtn label={isSaved(cur) ? "Already saved" : "Save this location"} onClick={() => void add(cur)} disabled={isSaved(cur)} active={isSaved(cur)}><Star className={cx("h-4 w-4", isSaved(cur) && "fill-current")} /></IconBtn>}
          <IconBtn label="Refresh" onClick={() => void reload()} disabled={!cur || loading}><RefreshCw className={cx("h-4 w-4", loading && "animate-spin")} /></IconBtn>
        </div>

        <div className="min-h-0 flex-1 overflow-auto" onClick={() => open && setOpen(false)}>
          {!cur && (
            <Empty icon={<Thermometer className="h-9 w-9" />} title="Pick a place to see the forecast" hint="Search for a city above. Forecasts come from Open-Meteo, no account needed."
              action={locs && locs.length > 0 ? <button type="button" className={btn.primary} onClick={() => setCur(locs[0])}>Open {locs[0].name}</button> : undefined} />
          )}
          {cur && !data && !error && <div className="flex h-full items-center justify-center gap-2 text-xs"><Spinner />Loading forecast for {cur.name}…</div>}
          {cur && !data && error && (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-4">
              <CloudOff className={cx("h-9 w-9", muted)} /><div className="text-sm font-medium">Weather is unavailable</div>
              <ErrorBox error={error} onRetry={() => void reload()} />
            </div>
          )}
          {cur && data && (
            <div className="space-y-3 p-3">
              {error && <ErrorBox error={`Showing the last forecast. ${error}`} onRetry={() => void reload()} />}
              <section className={cx("rounded-2xl border border-[var(--oa-border)] p-4", bg)} aria-label="Current conditions">
                <div className="flex items-center gap-4">
                  <WeatherIcon icon={data.current.icon} day={data.current.is_day} size={84} label={data.current.desc} />
                  <div className="min-w-0">
                    <div className={cx("truncate text-xs", muted)}>{locLabel(cur)}</div>
                    <div className="text-5xl font-extralight tabular-nums leading-tight">{Math.round(data.current.temp)}{data.unit_labels.temp}</div>
                    <div className="text-sm">{data.current.desc} <span className={muted}>· feels like {Math.round(data.current.feels)}°</span></div>
                    <div className={cx("mt-0.5 text-xs tabular-nums", muted)}>H {Math.round(data.daily[0]?.max)}° · L {Math.round(data.daily[0]?.min)}°</div>
                  </div>
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                  {[[Droplets, "Humidity", `${data.current.humidity}%`], [Wind, "Wind", `${Math.round(data.current.wind)} ${data.unit_labels.wind} ${compass(data.current.wind_dir)}`], [Gauge, "Pressure", `${Math.round(data.current.pressure)} hPa`]].map(([I, l, v]) => {
                    const Icon = I as typeof Droplets;
                    return <div key={l as string} className="flex items-center gap-2 rounded-xl bg-[var(--oa-sunken)] px-2.5 py-1.5"><Icon className="h-3.5 w-3.5 text-[var(--oa-accent)]" /><div><div className={cx("text-[10px]", muted)}>{l as string}</div><div className="font-medium tabular-nums">{v as string}</div></div></div>;
                  })}
                </div>
              </section>

              <section aria-label="Hourly forecast" className={cx(card, "p-3")}>
                <h3 className={cx("mb-2 text-[11px] font-semibold uppercase tracking-wide", muted)}>Next 24 hours</h3>
                <div className="flex gap-1 overflow-x-auto pb-1">
                  {data.hourly.map((h, i) => (
                    <div key={h.time} className="flex w-14 shrink-0 flex-col items-center gap-0.5 rounded-lg px-1 py-1.5 text-xs">
                      <span className={cx("text-[10px]", muted)}>{i === 0 ? "Now" : fmtHour(h.time)}</span>
                      <WeatherIcon icon={h.icon} day={(new Date(h.time).getHours() >= 6 && new Date(h.time).getHours() < 20)} size={28} />
                      <span className="font-medium tabular-nums">{Math.round(h.temp)}°</span>
                      <span className="h-3 text-[9px] text-sky-500">{h.pop ? `${h.pop}%` : ""}</span>
                    </div>
                  ))}
                </div>
              </section>

              <section aria-label="7 day forecast" className={cx(card, "p-3")}>
                <h3 className={cx("mb-1 text-[11px] font-semibold uppercase tracking-wide", muted)}>7-day forecast</h3>
                {(() => {
                  const lo = Math.min(...data.daily.map((d) => d.min)), hi = Math.max(...data.daily.map((d) => d.max));
                  return data.daily.map((d, i) => (
                    <div key={d.date} className="flex items-center gap-2 border-t border-[var(--oa-border)] py-1 text-xs first:border-t-0">
                      <span className="w-10 font-medium">{fmtDay(d.date, i)}</span>
                      <WeatherIcon icon={d.icon} size={28} label={d.desc} />
                      <span className="w-8 text-[10px] text-sky-500 tabular-nums">{d.pop ? `${d.pop}%` : ""}</span>
                      <span className="w-8 text-right tabular-nums text-[var(--oa-text-secondary)]">{Math.round(d.min)}°</span>
                      <div className="relative h-1.5 flex-1 rounded-full bg-[var(--oa-sunken)]"><div className="absolute h-full rounded-full bg-gradient-to-r from-sky-400 to-amber-400" style={{ left: `${((d.min - lo) / (hi - lo || 1)) * 100}%`, right: `${100 - ((d.max - lo) / (hi - lo || 1)) * 100}%` }} /></div>
                      <span className="w-8 tabular-nums">{Math.round(d.max)}°</span>
                    </div>
                  ));
                })()}
              </section>
              <div className="flex justify-between pb-1 text-[10px]"><span className={muted}>Data: Open-Meteo.com · cached 10 min</span>{!isSaved(cur) && <button type="button" className="inline-flex items-center gap-1 text-[var(--oa-accent)] hover:underline" onClick={() => void add(cur)}><Plus className="h-3 w-3" />Save location</button>}</div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

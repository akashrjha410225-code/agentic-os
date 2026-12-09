"""Weather via Open-Meteo (keyless). Only two fixed https hosts are ever contacted (SSRF-safe); 10-min cache."""

from __future__ import annotations

import json
import time
from typing import Any

import httpx
from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from brain.osd.common import db_exec, db_one, kernel_of

router = APIRouter()

GEO_URL = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
ALLOWED_HOSTS = {"geocoding-api.open-meteo.com", "api.open-meteo.com"}
CACHE_TTL = 600.0
TIMEOUT = 5.0
_cache: dict[str, tuple[float, Any]] = {}
_LOC_KEY = "weather.locations"

WMO = {
    0: ("Clear sky", "clear"), 1: ("Mostly clear", "clear"), 2: ("Partly cloudy", "partly"), 3: ("Overcast", "cloud"),
    45: ("Fog", "fog"), 48: ("Rime fog", "fog"), 51: ("Light drizzle", "rain"), 53: ("Drizzle", "rain"),
    55: ("Heavy drizzle", "rain"), 56: ("Freezing drizzle", "rain"), 57: ("Freezing drizzle", "rain"),
    61: ("Light rain", "rain"), 63: ("Rain", "rain"), 65: ("Heavy rain", "rain"), 66: ("Freezing rain", "rain"),
    67: ("Freezing rain", "rain"), 71: ("Light snow", "snow"), 73: ("Snow", "snow"), 75: ("Heavy snow", "snow"),
    77: ("Snow grains", "snow"), 80: ("Rain showers", "rain"), 81: ("Rain showers", "rain"), 82: ("Violent showers", "rain"),
    85: ("Snow showers", "snow"), 86: ("Snow showers", "snow"), 95: ("Thunderstorm", "storm"),
    96: ("Thunderstorm, hail", "storm"), 99: ("Thunderstorm, heavy hail", "storm"),
}  # fmt: skip


def describe(code: int | None) -> tuple[str, str]:
    return WMO.get(int(code), ("Unknown", "cloud")) if code is not None else ("Unknown", "cloud")


async def _get_json(url: str, params: dict[str, Any]) -> Any:
    """Single choke point for outbound HTTP (tests monkeypatch this). Fixed hosts only."""
    host = httpx.URL(url).host
    if not url.startswith("https://") or host not in ALLOWED_HOSTS:
        raise RuntimeError("host not allowed")
    key = url + json.dumps(params, sort_keys=True)
    hit = _cache.get(key)
    if hit and time.monotonic() - hit[0] < CACHE_TTL:
        return hit[1]
    async with httpx.AsyncClient(timeout=TIMEOUT, follow_redirects=False) as c:
        try:
            r = await c.get(url, params=params)
        except (httpx.ConnectError, httpx.ConnectTimeout):
            r = await c.get(url, params=params)  # one retry: first connect after wake/reboot often times out
        r.raise_for_status()
        data = r.json()
    _cache[key] = (time.monotonic(), data)
    if len(_cache) > 200:
        for k in sorted(_cache, key=lambda k: _cache[k][0])[:50]:
            _cache.pop(k, None)
    return data


@router.get("/weather/search")
async def search(q: str = Query(min_length=2, max_length=80)) -> dict[str, Any]:
    try:
        d = await _get_json(GEO_URL, {"name": q.strip(), "count": 8, "language": "en", "format": "json"})
    except Exception as exc:
        return {"available": False, "error": f"Weather service unreachable ({type(exc).__name__})", "results": []}
    out = [
        {"name": r.get("name"), "admin1": r.get("admin1"), "country": r.get("country"), "lat": r.get("latitude"),
         "lon": r.get("longitude"), "timezone": r.get("timezone")}
        for r in d.get("results", []) or []
    ]  # fmt: skip
    return {"available": True, "results": out}


@router.get("/weather/forecast")
async def forecast(
    lat: float = Query(ge=-90, le=90), lon: float = Query(ge=-180, le=180), units: str = Query("metric", pattern="^(metric|imperial)$")
) -> dict[str, Any]:
    imp = units == "imperial"
    params = {
        "latitude": round(lat, 3), "longitude": round(lon, 3), "timezone": "auto", "forecast_days": 7,
        "temperature_unit": "fahrenheit" if imp else "celsius", "wind_speed_unit": "mph" if imp else "kmh",
        "current": "temperature_2m,apparent_temperature,relative_humidity_2m,is_day,weather_code,wind_speed_10m,wind_direction_10m,surface_pressure",
        "hourly": "temperature_2m,weather_code,precipitation_probability",
        "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset",
    }  # fmt: skip
    try:
        d = await _get_json(FORECAST_URL, params)
    except Exception as exc:
        return {"available": False, "error": f"Weather service unreachable ({type(exc).__name__})"}
    cur = d.get("current", {}) or {}
    desc, icon = describe(cur.get("weather_code"))
    h = d.get("hourly", {}) or {}
    hours = []
    now_iso = str(cur.get("time", ""))[:13]
    times = h.get("time", []) or []
    start = next((i for i, t in enumerate(times) if t[:13] >= now_iso), 0) if now_iso else 0
    for i in range(start, min(start + 24, len(times))):
        c = (h.get("weather_code") or [None])[i] if i < len(h.get("weather_code") or []) else None
        hours.append({
            "time": times[i], "temp": (h.get("temperature_2m") or [None] * (i + 1))[i], "code": c,
            "icon": describe(c)[1], "pop": (h.get("precipitation_probability") or [None] * (i + 1))[i],
        })  # fmt: skip
    dl = d.get("daily", {}) or {}
    days = []
    for i, t in enumerate(dl.get("time", []) or []):
        def g(k: str, i: int = i) -> Any:
            arr = dl.get(k) or []
            return arr[i] if i < len(arr) else None

        c = g("weather_code")
        days.append({"date": t, "code": c, "icon": describe(c)[1], "desc": describe(c)[0], "max": g("temperature_2m_max"),
                     "min": g("temperature_2m_min"), "pop": g("precipitation_probability_max"), "sunrise": g("sunrise"), "sunset": g("sunset")})  # fmt: skip
    return {
        "available": True, "units": units, "timezone": d.get("timezone"),
        "current": {"temp": cur.get("temperature_2m"), "feels": cur.get("apparent_temperature"), "humidity": cur.get("relative_humidity_2m"),
                    "wind": cur.get("wind_speed_10m"), "wind_dir": cur.get("wind_direction_10m"), "pressure": cur.get("surface_pressure"),
                    "is_day": bool(cur.get("is_day", 1)), "code": cur.get("weather_code"), "desc": desc, "icon": icon, "time": cur.get("time")},
        "hourly": hours, "daily": days,
        "unit_labels": {"temp": "°F" if imp else "°C", "wind": "mph" if imp else "km/h"},
    }  # fmt: skip


class Location(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    country: str | None = Field(default=None, max_length=80)
    admin1: str | None = Field(default=None, max_length=80)


class LocationsIn(BaseModel):
    locations: list[Location] = Field(max_length=20)


@router.get("/weather/locations")
async def get_locations(request: Request) -> dict[str, Any]:
    row = await db_one(kernel_of(request), "SELECT value_json FROM os_prefs WHERE key=?", (_LOC_KEY,))
    try:
        return {"locations": json.loads(row["value_json"]) if row else []}
    except ValueError:
        return {"locations": []}


@router.put("/weather/locations")
async def put_locations(body: LocationsIn, request: Request) -> dict[str, Any]:
    locs = [loc.model_dump() for loc in body.locations]
    if len({(round(x["lat"], 2), round(x["lon"], 2)) for x in locs}) != len(locs):
        raise HTTPException(400, "Duplicate location")
    await db_exec(
        kernel_of(request), "INSERT INTO os_prefs(key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json",
        (_LOC_KEY, json.dumps(locs)),
    )
    return {"locations": locs}

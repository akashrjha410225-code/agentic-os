from __future__ import annotations

import pytest

from brain.osd import ext_a_weather as w


def _forecast_payload():
    return {
        "timezone": "Europe/Paris",
        "current": {"time": "2026-01-01T10:00", "temperature_2m": 5.5, "apparent_temperature": 3.0, "relative_humidity_2m": 80,
                    "is_day": 1, "weather_code": 61, "wind_speed_10m": 12.0, "wind_direction_10m": 200, "surface_pressure": 1010},
        "hourly": {"time": [f"2026-01-01T{h:02d}:00" for h in range(24)] + [f"2026-01-02T{h:02d}:00" for h in range(24)],
                   "temperature_2m": list(range(48)), "weather_code": [3] * 48, "precipitation_probability": [10] * 48},
        "daily": {"time": ["2026-01-01", "2026-01-02"], "weather_code": [61, 0], "temperature_2m_max": [7, 8], "temperature_2m_min": [1, 2],
                  "precipitation_probability_max": [70, 0], "sunrise": ["a", "b"], "sunset": ["c", "d"]},
    }


def test_search_and_forecast_normalised(osd, monkeypatch):
    calls = []

    async def fake(url, params):
        calls.append((url, params))
        if url == w.GEO_URL:
            return {"results": [{"name": "Paris", "admin1": "Ile-de-France", "country": "France", "latitude": 48.85, "longitude": 2.35, "timezone": "Europe/Paris"}]}
        return _forecast_payload()

    monkeypatch.setattr(w, "_get_json", fake)
    r = osd.client.get("/api/os/weather/search", params={"q": "Paris"}).json()
    assert r["available"] and r["results"][0]["name"] == "Paris" and r["results"][0]["lat"] == 48.85
    f = osd.client.get("/api/os/weather/forecast", params={"lat": 48.85, "lon": 2.35, "units": "imperial"}).json()
    assert f["available"] and f["current"]["desc"] == "Light rain" and f["current"]["icon"] == "rain"
    assert f["hourly"][0]["time"].endswith("10:00") and len(f["hourly"]) == 24
    assert f["daily"][1]["icon"] == "clear" and f["unit_labels"]["temp"] == "°F"
    assert calls[-1][1]["temperature_unit"] == "fahrenheit"


def test_offline_degrades_gracefully(osd, monkeypatch):
    async def boom(url, params):
        raise OSError("no network")

    monkeypatch.setattr(w, "_get_json", boom)
    s = osd.client.get("/api/os/weather/search", params={"q": "Paris"})
    assert s.status_code == 200 and s.json()["available"] is False
    f = osd.client.get("/api/os/weather/forecast", params={"lat": 1, "lon": 2})
    assert f.status_code == 200 and f.json()["available"] is False


def test_validation(osd):
    assert osd.client.get("/api/os/weather/forecast", params={"lat": 200, "lon": 2}).status_code == 422
    assert osd.client.get("/api/os/weather/forecast", params={"lat": 1, "lon": 2, "units": "x"}).status_code == 422
    assert osd.client.get("/api/os/weather/search", params={"q": "a"}).status_code == 422


@pytest.mark.asyncio
async def test_only_fixed_https_hosts():
    for bad in ("http://api.open-meteo.com/v1/forecast", "https://evil.example.com/x", "https://127.0.0.1/x",
                "https://api.open-meteo.com.evil.com/x"):
        with pytest.raises(RuntimeError):
            await w._get_json(bad, {})


def test_locations_roundtrip(osd):
    c = osd.client
    assert c.get("/api/os/weather/locations").json() == {"locations": []}
    loc = {"name": "Paris", "lat": 48.85, "lon": 2.35, "country": "France"}
    assert c.put("/api/os/weather/locations", json={"locations": [loc]}).status_code == 200
    assert c.get("/api/os/weather/locations").json()["locations"][0]["name"] == "Paris"
    assert c.put("/api/os/weather/locations", json={"locations": [loc, loc]}).status_code == 400

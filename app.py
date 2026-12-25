"""Vizag Bus Finder / BUS_BRO FastAPI Backend: APSRTC GTFS static, schedule.json & GTFS-Realtime."""
from __future__ import annotations

import csv
import io
import json
import math
import os
import time
import urllib.error
import urllib.request
import zipfile
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from eta import eta_seconds, format_eta

BASE = "https://maps.reclaim.city"
STATIC_URL = f"{BASE}/gtfs/apsrtc.zip"
VEHICLES_URL = f"{BASE}/apsrtc/rt/vehicle_positions.json"
UPDATES_URL = f"{BASE}/apsrtc/rt/trip_updates.json"
STATUS_URL = f"{BASE}/apsrtc/rt/status.json"
CACHE_SECONDS = 12

# Visakhapatnam metropolitan polygon (GVMC boundary: Anakapalle, Pendurthi, Bheemili, Coastline)
VIZAG_POLYGON = [
    (83.005, 17.645),
    (83.055, 17.705),
    (83.115, 17.775),
    (83.165, 17.835),
    (83.245, 17.885),
    (83.345, 17.925),
    (83.465, 17.915),
    (83.495, 17.875),
    (83.435, 17.810),
    (83.375, 17.760),
    (83.348, 17.725),
    (83.320, 17.680),
    (83.290, 17.645),
    (83.235, 17.595),
    (83.145, 17.555),
    (83.065, 17.575),
    (83.005, 17.645),
]
VIZAG = {"min_lat": 17.55, "max_lat": 17.93, "min_lon": 83.00, "max_lon": 83.50}

app = FastAPI(title="BUS_BRO · Vizag Bus Finder API", version="1.2.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

_static: dict[str, Any] | None = None
_schedule_routes: list[dict[str, Any]] = []
_live_cache: dict[str, Any] = {"at": 0.0, "data": None}


def fetch_json(url: str, timeout: int = 18) -> dict[str, Any]:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "VizagBusFinder/1.0", "Accept": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as response:
        raw = response.read()
    return json.loads(raw.decode("utf-8"))


def in_vizag(lat: float, lon: float) -> bool:
    if not (VIZAG["min_lat"] <= lat <= VIZAG["max_lat"] and VIZAG["min_lon"] <= lon <= VIZAG["max_lon"]):
        return False
    inside = False
    n = len(VIZAG_POLYGON)
    j = n - 1
    for i in range(n):
        xi, yi = VIZAG_POLYGON[i]
        xj, yj = VIZAG_POLYGON[j]
        if ((yi > lat) != (yj > lat)) and (lon < (xj - xi) * (lat - yi) / ((yj - yi) or 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1 - a)))


def parse_gtfs_time_sec(value: str | None) -> int | None:
    if not value:
        return None
    parts = value.strip().split(":")
    if len(parts) < 2:
        return None
    try:
        h, m = int(parts[0]), int(parts[1])
        s = int(parts[2]) if len(parts) >= 3 else 0
        return h * 3600 + m * 60 + s
    except ValueError:
        return None


def read_csv(zf: zipfile.ZipFile, filename: str):
    with zf.open(filename) as raw:
        text = io.TextIOWrapper(raw, encoding="utf-8-sig", newline="")
        yield from csv.DictReader(text)


def load_static() -> dict[str, Any]:
    """Download and index the official APSRTC static GTFS mirror once."""
    global _static, _schedule_routes
    if _static is not None:
        return _static

    req = urllib.request.Request(STATIC_URL, headers={"User-Agent": "VizagBusFinder/1.0"})
    with urllib.request.urlopen(req, timeout=60) as response:
        archive = response.read()
    zf = zipfile.ZipFile(io.BytesIO(archive))
    required = {"stops.txt", "routes.txt", "trips.txt", "stop_times.txt"}
    if not required.issubset(set(zf.namelist())):
        raise RuntimeError("APSRTC GTFS ZIP is missing one or more required files")

    stops: dict[str, dict[str, Any]] = {}
    for row in read_csv(zf, "stops.txt"):
        try:
            lat, lon = float(row.get("stop_lat") or 0), float(row.get("stop_lon") or 0)
        except ValueError:
            continue
        if in_vizag(lat, lon):
            sid = row.get("stop_id", "").strip()
            if sid:
                stops[sid] = {
                    "id": sid,
                    "name": (row.get("stop_name") or sid).strip(),
                    "lat": lat,
                    "lon": lon,
                }

    routes: dict[str, dict[str, Any]] = {}
    for row in read_csv(zf, "routes.txt"):
        rid = row.get("route_id", "").strip()
        if rid:
            short = row.get("route_short_name", "").strip()
            long_name = row.get("route_long_name", "").strip() or short or rid
            routes[rid] = {
                "id": rid,
                "short_name": short,
                "name": long_name,
                "agency_id": row.get("agency_id", "").strip(),
                "desc": row.get("route_desc", "").strip(),
            }

    trip_to_route: dict[str, str] = {}
    for row in read_csv(zf, "trips.txt"):
        tid = row.get("trip_id", "").strip()
        rid = row.get("route_id", "").strip()
        if tid and rid in routes:
            trip_to_route[tid] = rid

    route_stops: dict[str, set[str]] = defaultdict(set)
    trip_stops: dict[str, list[tuple[int, str, int | None]]] = defaultdict(list)

    for row in read_csv(zf, "stop_times.txt"):
        sid = row.get("stop_id", "").strip()
        if sid not in stops:
            continue
        tid = row.get("trip_id", "").strip()
        rid = trip_to_route.get(tid)
        if not rid:
            continue
        route_stops[rid].add(sid)
        try:
            seq = int(row.get("stop_sequence") or 0)
        except ValueError:
            seq = len(trip_stops[tid])
        arr_sec = parse_gtfs_time_sec(row.get("arrival_time")) or parse_gtfs_time_sec(row.get("departure_time"))
        trip_stops[tid].append((seq, sid, arr_sec))

    # Pick representative longest trip per route for ordered schedule.json stops
    best_trip_by_route: dict[str, list[tuple[int, str, int | None]]] = {}
    for tid, stop_rows in trip_stops.items():
        if len(stop_rows) < 2:
            continue
        rid = trip_to_route[tid]
        if rid not in best_trip_by_route or len(stop_rows) > len(best_trip_by_route[rid]):
            best_trip_by_route[rid] = sorted(stop_rows, key=lambda x: x[0])

    local_routes = []
    schedule_list = []
    for rid, route in routes.items():
        ids = route_stops.get(rid, set())
        if not ids:
            continue
        local_routes.append({
            "id": rid,
            "short_name": route["short_name"],
            "name": route["name"],
            "agency_id": route["agency_id"],
            "stops": sorted(ids),
        })

        ordered = best_trip_by_route.get(rid)
        if ordered and len(ordered) >= 2:
            base_sec = ordered[0][2] or 0
            seen: set[str] = set()
            sched_stops = []
            for _seq, sid, arr_sec in ordered:
                if sid in seen or sid not in stops:
                    continue
                seen.add(sid)
                st = stops[sid]
                eta_min = max(0, round(((arr_sec or base_sec) - base_sec) / 60))
                sched_stops.append({
                    "id": st["id"],
                    "name": st["name"],
                    "lat": st["lat"],
                    "lng": st["lon"],
                    "etaMinFromStart": eta_min,
                })
            if len(sched_stops) >= 2:
                dist_m = sum(
                    haversine_meters(
                        sched_stops[i]["lat"],
                        sched_stops[i]["lng"],
                        sched_stops[i + 1]["lat"],
                        sched_stops[i + 1]["lng"],
                    )
                    for i in range(len(sched_stops) - 1)
                )
                route_number = (route["short_name"] or rid.split("-")[0]).upper()
                schedule_list.append({
                    "routeId": rid,
                    "routeNumber": route_number,
                    "name": route["name"],
                    "origin": sched_stops[0]["name"],
                    "destination": sched_stops[-1]["name"],
                    "serviceType": route["desc"] or "APSRTC City Service",
                    "distanceKm": round(dist_m / 1000.0, 1),
                    "stops": sched_stops,
                })

    local_routes.sort(key=lambda x: (x["short_name"], x["name"]))
    schedule_list.sort(key=lambda r: (0 if r["name"] != r["routeNumber"] else 1, -len(r["stops"]), r["routeNumber"]))
    _schedule_routes = schedule_list
    _static = {"stops": list(stops.values()), "routes": local_routes, "loaded_at": int(time.time())}
    return _static


def _as_float(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def normalize_live() -> dict[str, Any]:
    now = time.time()
    if _live_cache["data"] is not None and now - _live_cache["at"] < CACHE_SECONDS:
        return _live_cache["data"]

    vehicles_feed = fetch_json(VEHICLES_URL)
    updates_feed = fetch_json(UPDATES_URL)
    try:
        status = fetch_json(STATUS_URL)
    except Exception:
        status = {}

    vehicles = []
    for entity in vehicles_feed.get("entity", []) or []:
        v = entity.get("vehicle") or {}
        p = v.get("position") or {}
        lat, lon = _as_float(p.get("latitude")), _as_float(p.get("longitude"))
        if lat is None or lon is None or not in_vizag(lat, lon):
            continue
        trip = v.get("trip") or {}
        vehicle = v.get("vehicle") or {}
        vehicles.append({
            "id": vehicle.get("id") or entity.get("id") or f"bus-{len(vehicles)+1}",
            "label": vehicle.get("label") or vehicle.get("id") or "APSRTC bus",
            "lat": lat,
            "lon": lon,
            "bearing": _as_float(p.get("bearing")),
            "speed_mps": _as_float(p.get("speed")),
            "route_id": trip.get("routeId"),
            "trip_id": trip.get("tripId"),
            "timestamp": int(v.get("timestamp") or vehicles_feed.get("header", {}).get("timestamp") or 0),
            "current_stop_sequence": v.get("currentStopSequence"),
            "stop_id": v.get("stopId"),
        })

    updates = []
    for entity in updates_feed.get("entity", []) or []:
        tu = entity.get("tripUpdate") or {}
        trip = tu.get("trip") or {}
        stops_ahead = []
        for st in tu.get("stopTimeUpdate", []) or []:
            arr = st.get("arrival") or {}
            dep = st.get("departure") or {}
            epoch = arr.get("time") or dep.get("time")
            stops_ahead.append({
                "stop_id": st.get("stopId"),
                "stop_sequence": st.get("stopSequence"),
                "arrival_time": int(epoch) if epoch is not None else None,
                "delay_seconds": arr.get("delay", dep.get("delay")),
            })
        updates.append({"trip_id": trip.get("tripId"), "route_id": trip.get("routeId"), "stops": stops_ahead})

    feed_time = status.get("feed_time") or vehicles_feed.get("header", {}).get("timestamp")
    result = {
        "vehicles": vehicles,
        "trip_updates": updates,
        "status": status,
        "feed_time": int(feed_time) if feed_time else None,
        "fetched_at": int(now),
        "vehicle_count_in_feed": status.get("vehicles", len(vehicles)),
        "vizag_vehicle_count": len(vehicles),
    }
    _live_cache.update({"at": now, "data": result})
    return result


@app.get("/api/health")
def health():
    return {
        "ok": True,
        "service": "BUS_BRO · Vizag Bus Finder (FastAPI)",
        "time": int(time.time()),
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.get("/api/static-data")
def static_data():
    try:
        return load_static()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Could not load APSRTC static GTFS: {exc}")


@app.get("/schedule.json")
@app.get("/api/schedule.json")
def schedule_json(route: str | None = Query(default=None)):
    try:
        load_static()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Could not load APSRTC schedule.json: {exc}")

    q = (route or "").strip().lower()
    matched = [
        r
        for r in _schedule_routes
        if not q
        or q in r["routeNumber"].lower()
        or q in r["name"].lower()
        or q in r["routeId"].lower()
    ]
    preferred = next((r for r in matched if r["routeNumber"] == "9092"), matched[0] if matched else None)
    return {
        "source": "APSRTC GTFS Official Schedule (FastAPI)",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "defaultRouteId": preferred["routeId"] if preferred else None,
        "defaultRouteNumber": preferred["routeNumber"] if preferred else None,
        "totalRoutes": len(matched),
        "routes": matched[: 40 if q else 120],
    }


@app.get("/api/live")
def live_data():
    try:
        return normalize_live()
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError) as exc:
        if _live_cache["data"] is not None:
            return {**_live_cache["data"], "stale_fallback": True, "error": str(exc)}
        raise HTTPException(status_code=502, detail=f"APSRTC live feed is temporarily unavailable: {exc}")


@app.get("/api/refresh")
def refresh():
    _live_cache.update({"at": 0.0, "data": None})
    return live_data()


@app.get("/api/eta")
def route_eta(
    route: str = Query(..., description="APSRTC route number or route_id"),
    lat: float = Query(..., description="Bus GPS latitude"),
    lon: float = Query(..., description="Bus GPS longitude"),
    stop_index: int | None = Query(default=None, description="Target stop index along route"),
    stop_id: str | None = Query(default=None, description="Target GTFS stop_id"),
    speed_kmh: float | None = Query(default=None, description="Recent bus speed in km/h"),
):
    try:
        load_static()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Could not load APSRTC static GTFS: {exc}")

    q = route.strip().lower()
    matched = next(
        (
            r
            for r in _schedule_routes
            if r["routeNumber"].lower() == q or r["routeId"].lower() == q
        ),
        None,
    )
    if not matched:
        raise HTTPException(status_code=404, detail=f"APSRTC route '{route}' not found")

    stops = matched["stops"]
    target_idx = stop_index
    if target_idx is None and stop_id:
        target_idx = next((i for i, s in enumerate(stops) if s["id"] == stop_id), None)
    if target_idx is None:
        target_idx = len(stops) - 1
    if target_idx < 0 or target_idx >= len(stops):
        raise HTTPException(status_code=400, detail="Target stop index out of range")

    points = [(s["lat"], s["lng"]) for s in stops]
    res = eta_seconds(points, lat, lon, target_idx, recent_speed_kmh=speed_kmh)
    if res is None:
        return {
            "routeNumber": matched["routeNumber"],
            "stop": stops[target_idx],
            "on_route": False,
            "eta": None,
        }
    return {
        "routeNumber": matched["routeNumber"],
        "stop": stops[target_idx],
        "on_route": True,
        "eta": {**res, "formatted": format_eta(res["eta_s"])},
    }


DIST_DIR = os.path.join(os.path.dirname(__file__), "dist")
if os.path.isdir(DIST_DIR):
    app.mount("/assets", StaticFiles(directory=os.path.join(DIST_DIR, "assets")), name="assets")

    @app.get("/")
    def home():
        return FileResponse(os.path.join(DIST_DIR, "index.html"))


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app:app", host="0.0.0.0", port=8000, reload=True)

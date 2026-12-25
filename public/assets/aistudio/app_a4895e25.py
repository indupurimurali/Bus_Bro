"""Vizag Bus Finder API: APSRTC GTFS static + GTFS-Realtime JSON mirror."""
from __future__ import annotations
import csv, io, json, os, time, urllib.request, urllib.error, zipfile
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

BASE = "https://maps.reclaim.city"
STATIC_URL = f"{BASE}/gtfs/apsrtc.zip"
VEHICLES_URL = f"{BASE}/apsrtc/rt/vehicle_positions.json"
UPDATES_URL = f"{BASE}/apsrtc/rt/trip_updates.json"
STATUS_URL = f"{BASE}/apsrtc/rt/status.json"
CACHE_SECONDS = 15
# Approximate Visakhapatnam metropolitan bounding box. Adjust if local coverage needs widening.
VIZAG = {"min_lat": 17.50, "max_lat": 18.00, "min_lon": 82.95, "max_lon": 83.55}

app = FastAPI(title="Vizag Bus Finder API", version="1.0.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

_static: dict[str, Any] | None = None
_live_cache: dict[str, Any] = {"at": 0.0, "data": None}


def fetch_json(url: str, timeout: int = 18) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": "VizagBusFinder/1.0", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as response:
        raw = response.read()
    return json.loads(raw.decode("utf-8"))


def in_vizag(lat: float, lon: float) -> bool:
    return VIZAG["min_lat"] <= lat <= VIZAG["max_lat"] and VIZAG["min_lon"] <= lon <= VIZAG["max_lon"]


def read_csv(zf: zipfile.ZipFile, filename: str):
    with zf.open(filename) as raw:
        text = io.TextIOWrapper(raw, encoding="utf-8-sig", newline="")
        yield from csv.DictReader(text)


def load_static() -> dict[str, Any]:
    """Download and index the official-to-this-project static GTFS mirror once."""
    global _static
    if _static is not None:
        return _static
    req = urllib.request.Request(STATIC_URL, headers={"User-Agent": "VizagBusFinder/1.0"})
    with urllib.request.urlopen(req, timeout=45) as response:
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
            sid = row.get("stop_id", "")
            if sid:
                stops[sid] = {"id": sid, "name": row.get("stop_name") or sid, "lat": lat, "lon": lon}

    routes: dict[str, dict[str, Any]] = {}
    for row in read_csv(zf, "routes.txt"):
        rid = row.get("route_id", "")
        if rid:
            routes[rid] = {
                "id": rid,
                "short_name": row.get("route_short_name", ""),
                "name": row.get("route_long_name", "") or row.get("route_short_name", "") or rid,
                "agency_id": row.get("agency_id", ""),
            }

    # Map trip ids to route ids, then attach local stops to those routes.
    trip_to_route: dict[str, str] = {}
    for row in read_csv(zf, "trips.txt"):
        tid, rid = row.get("trip_id", ""), row.get("route_id", "")
        if tid and rid in routes:
            trip_to_route[tid] = rid
    route_stops: dict[str, set[str]] = defaultdict(set)
    for row in read_csv(zf, "stop_times.txt"):
        sid = row.get("stop_id", "")
        if sid not in stops:
            continue
        rid = trip_to_route.get(row.get("trip_id", ""))
        if rid:
            route_stops[rid].add(sid)

    local_routes = []
    for rid, route in routes.items():
        ids = route_stops.get(rid, set())
        if ids:
            local_routes.append({**route, "stops": sorted(ids)})
    local_routes.sort(key=lambda x: (x["short_name"], x["name"]))
    _static = {"stops": list(stops.values()), "routes": local_routes, "loaded_at": int(time.time())}
    return _static


def _as_float(value):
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
            "lat": lat, "lon": lon,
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


@app.get("/")
def home():
    return FileResponse(os.path.join(os.path.dirname(__file__), "index.html"))

@app.get("/api/health")
def health():
    return {"ok": True, "service": "Vizag Bus Finder", "time": int(time.time())}

@app.get("/api/static-data")
def static_data():
    try:
        return load_static()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Could not load APSRTC static GTFS: {exc}")

@app.get("/api/live")
def live_data():
    try:
        return normalize_live()
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError) as exc:
        raise HTTPException(status_code=502, detail=f"APSRTC live feed is temporarily unavailable: {exc}")

@app.get("/api/refresh")
def refresh():
    _live_cache.update({"at": 0.0, "data": None})
    return live_data()

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app:app", host="127.0.0.1", port=8000, reload=True)

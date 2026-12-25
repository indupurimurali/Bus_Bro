"""
Simple bus ETA for a GTFS-style trip.

How it works:
  1. Build the route line from the trip's ordered stops (use GTFS shapes.txt
     points instead if you have them: same function, just pass shape points).
  2. Snap the bus GPS point onto that line -> distance travelled along route.
  3. ETA = (distance to target stop) / speed.

Speed: recent average of the bus if known and sane, else a city default.
Returns None when the bus is off route or has already passed the stop.

Run `python eta.py` to execute the self-test (no internet needed).
"""
import math

DEFAULT_SPEED_KMH = 25.0   # assumption for city buses; tune with real data
MIN_SPEED_KMH = 5.0        # below this we treat the bus as stopped/unreliable
MAX_SPEED_KMH = 70.0       # above this we treat GPS speed as noise
MAX_OFF_ROUTE_M = 150.0    # farther than this from the line = not on this route


def haversine_m(lat1, lon1, lat2, lon2):
    R = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(a))


def cumulative_distances(points):
    """points: [(lat, lon), ...] -> list of metres from the first point."""
    out = [0.0]
    for a, b in zip(points, points[1:]):
        out.append(out[-1] + haversine_m(a[0], a[1], b[0], b[1]))
    return out


def snap_to_route(points, cum, lat, lon):
    """Return (distance_along_route_m, off_route_m) for a GPS point.

    Uses a local flat approximation per segment, fine at city scale.
    """
    best = (0.0, float("inf"))
    for i in range(len(points) - 1):
        (la1, lo1), (la2, lo2) = points[i], points[i + 1]
        k = math.cos(math.radians(la1))
        # convert to metres relative to segment start
        ax, ay = 0.0, 0.0
        bx = math.radians(lo2 - lo1) * 6371000.0 * k
        by = math.radians(la2 - la1) * 6371000.0
        px = math.radians(lon - lo1) * 6371000.0 * k
        py = math.radians(lat - la1) * 6371000.0
        seg2 = bx * bx + by * by
        t = 0.0 if seg2 == 0 else max(0.0, min(1.0, ((px - ax) * bx + (py - ay) * by) / seg2))
        dx, dy = px - t * bx, py - t * by
        off = math.hypot(dx, dy)
        if off < best[1]:
            best = (cum[i] + t * math.sqrt(seg2), off)
    return best


def pick_speed_kmh(recent_speed_kmh=None):
    if recent_speed_kmh is not None and MIN_SPEED_KMH <= recent_speed_kmh <= MAX_SPEED_KMH:
        return recent_speed_kmh
    return DEFAULT_SPEED_KMH


def eta_seconds(stop_points, bus_lat, bus_lon, target_index, recent_speed_kmh=None):
    """
    stop_points: ordered [(lat, lon), ...] for this trip's route
    target_index: index in stop_points of the stop the rider waits at
    Returns dict {eta_s, distance_m, speed_kmh} or None.
    """
    cum = cumulative_distances(stop_points)
    bus_d, off = snap_to_route(stop_points, cum, bus_lat, bus_lon)
    if off > MAX_OFF_ROUTE_M:
        return None                      # not on this route
    remaining = cum[target_index] - bus_d
    if remaining < -30:                  # 30 m grace for GPS error
        return None                      # bus already passed the stop
    remaining = max(remaining, 0.0)
    speed = pick_speed_kmh(recent_speed_kmh)
    return {"eta_s": remaining / (speed / 3.6), "distance_m": remaining, "speed_kmh": speed}


def format_eta(seconds):
    m = round(seconds / 60)
    return "Arriving" if m < 1 else f"{m} min"


if __name__ == "__main__":
    # Synthetic route: 5 stops going north along ~1 km spacing (not real Vizag data)
    stops = [(17.70 + 0.009 * i, 83.30) for i in range(5)]
    cum = cumulative_distances(stops)
    print("Stop distances along route (m):", [round(c) for c in cum])

    # Bus midway between stop 1 and 2, target = stop 4
    bus = (17.70 + 0.009 * 1.5, 83.30)
    r = eta_seconds(stops, *bus, target_index=4)
    assert r and 2400 < r["distance_m"] < 2600, r
    print("Default speed:", r, "->", format_eta(r["eta_s"]))

    r2 = eta_seconds(stops, *bus, target_index=4, recent_speed_kmh=40)
    assert r2["eta_s"] < r["eta_s"]
    print("Faster bus  :", format_eta(r2["eta_s"]))

    # Bus already past the target stop (target = stop 1)
    assert eta_seconds(stops, *bus, target_index=1) is None
    # Bus far off the route (about 1.1 km east)
    assert eta_seconds(stops, 17.709, 83.31, target_index=4) is None
    # GPS noise speed (150 km/h) is ignored, default used
    assert eta_seconds(stops, *bus, target_index=4, recent_speed_kmh=150)["speed_kmh"] == DEFAULT_SPEED_KMH
    print("All tests passed")

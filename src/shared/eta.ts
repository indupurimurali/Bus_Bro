/**
 * Route-snapped bus ETA engine ported directly from eta.py for GTFS-style trips.
 *
 * 1. Computes cumulative distances along ordered route stops / shape points.
 * 2. Snaps the bus GPS coordinate onto the nearest segment along the route.
 * 3. Computes remaining route distance and ETA using recent sane bus speed
 *    (5–70 km/h) or the 25 km/h urban bus default.
 * 4. Returns null when the bus is >150 m off route or >30 m past the target stop.
 */
import type { LatLng } from './types.ts';

export const DEFAULT_SPEED_KMH = 25.0;
export const MIN_SPEED_KMH = 5.0;
export const MAX_SPEED_KMH = 70.0;
export const MAX_OFF_ROUTE_M = 150.0;
export const MAX_SNAP_ROUTE_M = 75.0;

export interface SnappedRoutePoint {
  snapped: boolean;
  position: LatLng;
  distanceAlongRouteM: number;
  offRouteM: number;
  heading: number | null;
}

export interface SnappedEtaResult {
  eta_s: number;
  distance_m: number;
  speed_kmh: number;
  off_route_m: number;
}

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000.0;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const p1 = toRad(lat1);
  const p2 = toRad(lat2);
  const dp = p2 - p1;
  const dl = toRad(lon2 - lon1);
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function cumulativeDistances(points: readonly LatLng[]): number[] {
  if (points.length === 0) return [];
  const out = [0.0];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    out.push(out[out.length - 1] + haversineMeters(a.lat, a.lng, b.lat, b.lng));
  }
  return out;
}

function segmentBearingDeg(from: LatLng, to: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
}

/**
 * Snaps a bus GPS coordinate onto the nearest point on a route polyline if
 * within `maxSnapMeters` (default 75 m), returning snapped lat/lng, distance
 * travelled along the route, off-route distance, and segment heading.
 */
export function snapBusToRoutePolyline(
  points: readonly LatLng[],
  lat: number,
  lng: number,
  maxSnapMeters = MAX_SNAP_ROUTE_M
): SnappedRoutePoint {
  if (points.length < 2) {
    return {
      snapped: false,
      position: { lat, lng },
      distanceAlongRouteM: 0,
      offRouteM: Number.POSITIVE_INFINITY,
      heading: null,
    };
  }

  const cum = cumulativeDistances(points);
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  let bestOff = Number.POSITIVE_INFINITY;
  let bestDist = 0;
  let bestLat = lat;
  let bestLng = lng;
  let bestHeading: number | null = null;

  for (let i = 0; i < points.length - 1; i += 1) {
    const p1 = points[i];
    const p2 = points[i + 1];
    const k = Math.cos(toRad(p1.lat));
    const bx = toRad(p2.lng - p1.lng) * 6371000.0 * k;
    const by = toRad(p2.lat - p1.lat) * 6371000.0;
    const px = toRad(lng - p1.lng) * 6371000.0 * k;
    const py = toRad(lat - p1.lat) * 6371000.0;
    const seg2 = bx * bx + by * by;
    const t = seg2 === 0 ? 0.0 : Math.max(0.0, Math.min(1.0, (px * bx + py * by) / seg2));
    const dx = px - t * bx;
    const dy = py - t * by;
    const off = Math.hypot(dx, dy);

    if (off < bestOff) {
      bestOff = off;
      bestDist = cum[i] + t * Math.sqrt(seg2);
      bestLat = p1.lat + (p2.lat - p1.lat) * t;
      bestLng = p1.lng + (p2.lng - p1.lng) * t;
      bestHeading = seg2 > 4 ? segmentBearingDeg(p1, p2) : null;
    }
  }

  if (bestOff <= maxSnapMeters) {
    return {
      snapped: true,
      position: {
        lat: Number(bestLat.toFixed(6)),
        lng: Number(bestLng.toFixed(6)),
      },
      distanceAlongRouteM: bestDist,
      offRouteM: bestOff,
      heading: bestHeading,
    };
  }

  return {
    snapped: false,
    position: { lat, lng },
    distanceAlongRouteM: bestDist,
    offRouteM: bestOff,
    heading: null,
  };
}

export function snapToRoute(
  points: readonly LatLng[],
  cum: readonly number[],
  lat: number,
  lng: number
): { distanceAlongRouteM: number; offRouteM: number } {
  let bestDist = 0.0;
  let bestOff = Number.POSITIVE_INFINITY;
  const toRad = (deg: number) => (deg * Math.PI) / 180;

  for (let i = 0; i < points.length - 1; i += 1) {
    const p1 = points[i];
    const p2 = points[i + 1];
    const k = Math.cos(toRad(p1.lat));
    const bx = toRad(p2.lng - p1.lng) * 6371000.0 * k;
    const by = toRad(p2.lat - p1.lat) * 6371000.0;
    const px = toRad(lng - p1.lng) * 6371000.0 * k;
    const py = toRad(lat - p1.lat) * 6371000.0;
    const seg2 = bx * bx + by * by;
    const t = seg2 === 0 ? 0.0 : Math.max(0.0, Math.min(1.0, (px * bx + py * by) / seg2));
    const dx = px - t * bx;
    const dy = py - t * by;
    const off = Math.hypot(dx, dy);
    if (off < bestOff) {
      bestOff = off;
      bestDist = cum[i] + t * Math.sqrt(seg2);
    }
  }

  return { distanceAlongRouteM: bestDist, offRouteM: bestOff };
}

export function pickSpeedKmh(recentSpeedKmh?: number | null): number {
  if (
    typeof recentSpeedKmh === 'number' &&
    Number.isFinite(recentSpeedKmh) &&
    recentSpeedKmh >= MIN_SPEED_KMH &&
    recentSpeedKmh <= MAX_SPEED_KMH
  ) {
    return recentSpeedKmh;
  }
  return DEFAULT_SPEED_KMH;
}

export function computeSnappedEtaSeconds(
  stopPoints: readonly LatLng[],
  busLat: number,
  busLng: number,
  targetIndex: number,
  recentSpeedKmh?: number | null
): SnappedEtaResult | null {
  if (stopPoints.length < 2 || targetIndex < 0 || targetIndex >= stopPoints.length) {
    return null;
  }
  const cum = cumulativeDistances(stopPoints);
  const { distanceAlongRouteM, offRouteM } = snapToRoute(stopPoints, cum, busLat, busLng);
  if (offRouteM > MAX_OFF_ROUTE_M) {
    return null;
  }
  const remaining = cum[targetIndex] - distanceAlongRouteM;
  if (remaining < -30) {
    return null;
  }
  const clampedRemaining = Math.max(remaining, 0.0);
  const speed = pickSpeedKmh(recentSpeedKmh);
  return {
    eta_s: clampedRemaining / (speed / 3.6),
    distance_m: clampedRemaining,
    speed_kmh: speed,
    off_route_m: offRouteM,
  };
}

export function formatSnappedEta(seconds: number): string {
  const m = Math.round(seconds / 60);
  return m < 1 ? 'Arriving' : `${m} min`;
}

import { strFromU8, unzipSync } from 'fflate';
import {
  computeDistanceMeters,
  detectSpeedTelemetryAnomaly,
} from '../shared/transitEngine.ts';
import { snapBusToRoutePolyline } from '../shared/eta.ts';
import { isInsideVizagPolygon } from '../shared/vizagBoundary.ts';
import type {
  AlertSeverity,
  BusStatus,
  BusStop,
  BusTelemetry,
  FeedMeta,
  FleetSnapshot,
  LatLng,
  ServiceAlert,
  SpeedSample,
  StopArrivalEntry,
  TransitRoute,
  UpcomingStopEta,
} from '../shared/types.ts';

const RECLAIM_BASE = 'https://maps.reclaim.city';
const GTFS_STATIC_ZIP_URL = `${RECLAIM_BASE}/gtfs/apsrtc.zip`;
const APSRTC_VP_URL = `${RECLAIM_BASE}/apsrtc/rt/vehicle_positions.json`;
const APSRTC_LIVE_VEHICLES_URL = `${RECLAIM_BASE}/apsrtc/live/vehicles.json`;
const APSRTC_TU_URL = `${RECLAIM_BASE}/apsrtc/rt/trip_updates.json`;
const APSRTC_STATUS_URL = `${RECLAIM_BASE}/apsrtc/rt/status.json`;

// Fallback raw static CSV mirrors if the GTFS ZIP archive is temporarily unreachable
const FALLBACK_GTFS_STOPS_URL =
  'https://raw.githubusercontent.com/reclaimchennai/apsrtc/main/data/gtfs/stops.txt';
const FALLBACK_GTFS_ROUTES_URL =
  'https://raw.githubusercontent.com/reclaimchennai/apsrtc/main/data/gtfs/routes.txt';

const USER_AGENT = 'VizagBusFinder/1.0';
const LIVE_CACHE_MS = 12_000;
const MAX_SNAP_ROUTE_METERS = 75;
const MAX_GTFS_ZIP_BYTES = 120 * 1024 * 1024;

// Visakhapatnam metropolitan bounding box (pre-filter for GeoJSON polygon)
export const VIZAG_BOUNDS = {
  minLat: 17.50,
  maxLat: 18.00,
  minLng: 82.95,
  maxLng: 83.55,
};

const ROUTE_PALETTE = [
  '#087E70',
  '#2563EB',
  '#0D9488',
  '#D97706',
  '#7C3AED',
  '#DC2626',
  '#0284C7',
  '#059669',
  '#EA580C',
  '#4F46E5',
];

interface GtfsStopRow {
  id: string;
  name: string;
  lat: number;
  lon: number;
}

interface GtfsRouteRow {
  id: string;
  shortName: string;
  longName: string;
  desc: string;
  agencyId: string;
}

interface ScheduledTripStop {
  stopId: string;
  seq: number;
  arrSec: number;
  depSec: number;
}

interface ScheduledVizagTrip {
  tripId: string;
  routeId: string;
  stops: ScheduledTripStop[];
  startSec: number;
  endSec: number;
}

export interface StaticLocalRouteRecord {
  id: string;
  short_name: string;
  name: string;
  agency_id: string;
  stops: string[];
}

export interface RawNormalizedVehicle {
  id: string;
  label: string;
  lat: number;
  lon: number;
  bearing: number | null;
  speed_mps: number | null;
  route_id: string | null;
  trip_id: string | null;
  timestamp: number;
  current_stop_sequence: number | null;
  stop_id: string | null;
}

export interface RawNormalizedTripUpdate {
  trip_id: string | null;
  route_id: string | null;
  stops: Array<{
    stop_id: string | null;
    stop_sequence: number | null;
    arrival_time: number | null;
    delay_seconds: number | null;
  }>;
}

export interface RawLiveApiPayload {
  vehicles: RawNormalizedVehicle[];
  trip_updates: RawNormalizedTripUpdate[];
  status: Record<string, unknown>;
  feed_time: number | null;
  fetched_at: number;
  vehicle_count_in_feed: number;
  vizag_vehicle_count: number;
}

interface RawGtfsRtVehicleEntity {
  id?: string;
  vehicle?: {
    trip?: {
      tripId?: string;
      routeId?: string;
      startDate?: string;
    };
    position?: {
      latitude?: number;
      longitude?: number;
      bearing?: number;
      speed?: number;
    };
    currentStopSequence?: number;
    currentStatus?: string;
    timestamp?: string | number;
    stopId?: string;
    vehicle?: {
      id?: string;
      label?: string;
      licensePlate?: string;
    };
  };
}

interface RawStopTimeUpdate {
  stopSequence?: number;
  stopId?: string;
  arrival?: {
    delay?: number;
    time?: string | number;
  };
  departure?: {
    delay?: number;
    time?: string | number;
  };
}

interface RawTripUpdateEntity {
  id?: string;
  tripUpdate?: {
    trip?: {
      tripId?: string;
      routeId?: string;
    };
    stopTimeUpdate?: RawStopTimeUpdate[];
    timestamp?: string | number;
  };
}

interface RawStatusJson {
  feed_time?: number;
  generated?: number;
  newest_fix?: number;
  input_age_s?: number;
  vehicles?: number;
  on_trip?: number;
  ok?: boolean;
  error?: string | null;
  counters?: {
    stale_vehicle_dropped?: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * Normalizes Reclaim City `live/vehicles.json` payloads across both the columnar
 * `{ t, cols, buses }` schema and legacy `{ vehicles }` / array formats, dropping
 * rows older than `maxAgeSec` so stale snapshots never masquerade as live GPS.
 */
export function parseLiveVehiclesPayload(
  payload: unknown,
  nowEpoch: number,
  maxAgeSec = 900
): Array<Record<string, unknown>> {
  if (!payload) return [];

  if (Array.isArray(payload)) {
    return payload.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'));
  }

  if (typeof payload !== 'object') return [];
  const obj = payload as Record<string, unknown>;

  if (Array.isArray(obj.vehicles)) {
    return obj.vehicles.filter(
      (r): r is Record<string, unknown> => Boolean(r && typeof r === 'object')
    );
  }

  if (Array.isArray(obj.cols) && Array.isArray(obj.buses)) {
    const cols = obj.cols.map((c) => String(c));
    const idxId = cols.indexOf('id');
    const idxVeh = cols.indexOf('veh');
    const idxLat = cols.indexOf('lat');
    const idxLon = cols.indexOf('lon');
    const idxBrg = cols.indexOf('brg');
    const idxSpd = cols.indexOf('spd');
    const idxTs = cols.indexOf('t');
    const idxType = cols.indexOf('type');
    const snapshotTs = typeof obj.t === 'number' && Number.isFinite(obj.t) ? Math.floor(obj.t) : null;

    if (idxLat < 0 || idxLon < 0) return [];
    // Skip the entire snapshot immediately if its top-level timestamp is already stale
    if (snapshotTs !== null && maxAgeSec > 0 && nowEpoch - snapshotTs > maxAgeSec) {
      return [];
    }

    const out: Array<Record<string, unknown>> = [];
    for (const rawRow of obj.buses) {
      if (!Array.isArray(rawRow)) continue;
      const rowTs =
        idxTs >= 0 && typeof rawRow[idxTs] === 'number' && Number.isFinite(rawRow[idxTs] as number)
          ? Math.floor(rawRow[idxTs] as number)
          : snapshotTs;
      if (rowTs !== null && maxAgeSec > 0 && nowEpoch - rowTs > maxAgeSec) continue;

      out.push({
        id: idxId >= 0 ? rawRow[idxId] : undefined,
        label: idxVeh >= 0 ? rawRow[idxVeh] : undefined,
        lat: rawRow[idxLat],
        lon: rawRow[idxLon],
        bearing: idxBrg >= 0 ? rawRow[idxBrg] : undefined,
        speed_kmh: idxSpd >= 0 ? rawRow[idxSpd] : undefined,
        ts: rowTs ?? undefined,
        type: idxType >= 0 ? rawRow[idxType] : undefined,
      });
    }
    return out;
  }

  return [];
}

function hashStringToColor(value: string): string {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) | 0;
  }
  return ROUTE_PALETTE[Math.abs(hash) % ROUTE_PALETTE.length];
}

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current);
  return result;
}

function parseCsvHeaderIndex(headerLine: string): Map<string, number> {
  const cleanHeader = headerLine.replace(/^\uFEFF/, '');
  const cols = parseCsvLine(cleanHeader);
  const map = new Map<string, number>();
  for (let i = 0; i < cols.length; i += 1) {
    map.set(cols[i].trim(), i);
  }
  return map;
}

function isInVizag(lat: number, lon: number): boolean {
  return isInsideVizagPolygon(lat, lon);
}

function extractServiceType(desc: string): string {
  if (!desc) return 'APSRTC Service';
  const parts = desc
    .split('·')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]} · ${parts[1]}`;
  }
  return parts[0] || 'APSRTC Service';
}

function splitTermini(longName: string): { origin: string; destination: string } {
  const sep = longName.includes('–')
    ? '–'
    : longName.includes(' - ')
      ? ' - '
      : longName.includes('-')
        ? '-'
        : null;
  if (!sep) {
    return { origin: longName || 'Visakhapatnam', destination: 'Visakhapatnam' };
  }
  const [a, ...rest] = longName.split(sep);
  return {
    origin: a.trim() || 'Visakhapatnam',
    destination: rest.join(sep).trim() || 'Visakhapatnam',
  };
}

function asFloat(val: unknown): number | null {
  if (val === undefined || val === null || val === '') return null;
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : null;
}

function parseNumericEpoch(val: string | number | undefined): number | null {
  if (val === undefined || val === null) return null;
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

function computeBearingDegrees(from: LatLng, to: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  const brng = (Math.atan2(y, x) * 180) / Math.PI;
  return Math.round((brng + 360) % 360);
}

function parseGtfsTimeSec(raw: string | undefined): number | null {
  if (!raw) return null;
  const parts = raw.trim().split(':');
  if (parts.length < 2) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  const s = parts.length >= 3 ? Number(parts[2]) : 0;
  if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s)) return null;
  return Math.floor(h * 3600 + m * 60 + s);
}

function getCurrentIstSeconds(nowMs: number): number {
  // Asia/Kolkata (IST) is fixed UTC+05:30 (+19,800 seconds)
  const utcSec = Math.floor(nowMs / 1000);
  return (utcSec + 19800) % 86400;
}

function findZipEntry(
  entries: Record<string, Uint8Array>,
  filename: string
): Uint8Array | undefined {
  if (entries[filename]) return entries[filename];
  const suffix = `/${filename}`;
  for (const [key, data] of Object.entries(entries)) {
    if (key.endsWith(suffix)) return data;
  }
  return undefined;
}

export class ApsrtcFeedService {
  private stopsById = new Map<string, GtfsStopRow>();
  private vizagStops: BusStop[] = [];
  private vizagStopById = new Map<string, BusStop>();
  private routesById = new Map<string, GtfsRouteRow>();
  private staticRouteStops = new Map<string, string[]>(); // routeId -> ordered unique Vizag stopIds
  private staticLocalRoutes: StaticLocalRouteRecord[] = [];
  private vizagScheduledTrips: ScheduledVizagTrip[] = [];
  private staticLoadedAt: number | null = null;
  private staticLoaded = false;
  private staticLoadError: string | null = null;
  private staticLoadPromise: Promise<void> | null = null;

  private speedHistoryByBus = new Map<string, SpeedSample[]>();
  private prevPositionByBus = new Map<string, { pos: LatLng; heading: number; epoch: number }>();
  private manualAlerts: ServiceAlert[] = [];
  private resolvedAlertIds = new Set<string>();
  private activeConnections = 1;
  private pollingEnabled = true;

  private lastLiveFetchedAtMs = 0;
  private lastSnapshot: FleetSnapshot;
  private lastRawLiveResponse: RawLiveApiPayload | null = null;
  private inFlightPollPromise: Promise<FleetSnapshot> | null = null;
  private cachedTripUpdatesJson: { entity?: RawTripUpdateEntity[] } | null = null;

  // Self-monitoring telemetry (updated on every poll, dropped GPS point, and caught error)
  private hasCompletedInitialPoll = false;
  private totalDroppedGpsPoints = 0;
  private lastPollDroppedGpsPoints = 0;
  private lastUpstreamFeedTimeEpoch: number | null = null;
  private lastUpstreamAgeSec: number | null = null;
  private lastUpstreamVehiclesInFeed = 0;
  private lastLiveVizagVehicles = 0;
  private lastMatchedTripPct = 0;
  private lastHealthError: string | null = null;
  private lastHealthErrorAtIso: string | null = null;

  constructor() {
    const nowIso = new Date().toISOString();
    this.lastSnapshot = {
      buses: [],
      routes: [],
      alerts: [],
      feed: {
        provider: 'Reclaim City APSRTC GTFS + Realtime',
        regionName: 'Visakhapatnam (Vizag)',
        feedTimeEpoch: null,
        newestFixEpoch: null,
        isFresh: false,
        freshnessWindowSec: 180,
        vizagVehicleCount: 0,
        totalFeedVehicles: 0,
        matchedTripCount: 0,
        localRouteCount: 0,
        localStopCount: 0,
        pollIntervalMs: LIVE_CACHE_MS,
        lastCheckedIso: nowIso,
        error: null,
      },
      simulation: {
        running: true,
        speedMultiplier: 1,
        tickIntervalMs: LIVE_CACHE_MS,
        serverTime: nowIso,
        activeConnections: 1,
      },
    };
  }

  public setActiveConnections(count: number): void {
    this.activeConnections = Math.max(1, count);
    this.lastSnapshot = {
      ...this.lastSnapshot,
      simulation: {
        ...this.lastSnapshot.simulation,
        activeConnections: this.activeConnections,
      },
    };
  }

  public setPollingEnabled(enabled: boolean): void {
    this.pollingEnabled = enabled;
    this.lastSnapshot = {
      ...this.lastSnapshot,
      simulation: {
        ...this.lastSnapshot.simulation,
        running: enabled,
      },
    };
  }

  public isPollingEnabled(): boolean {
    return this.pollingEnabled;
  }

  public isLiveCacheFresh(): boolean {
    return this.lastRawLiveResponse !== null && Date.now() - this.lastLiveFetchedAtMs < LIVE_CACHE_MS;
  }

  public invalidateLiveCache(): void {
    this.lastLiveFetchedAtMs = 0;
  }

  public getSnapshot(): FleetSnapshot {
    return this.lastSnapshot;
  }

  public recordHealthError(message: string, atIso: string = new Date().toISOString()): void {
    const clean = message.trim().slice(0, 400);
    if (!clean) return;
    this.lastHealthError = clean;
    this.lastHealthErrorAtIso = atIso;
  }

  public recordDroppedGpsPoints(count: number): void {
    if (!Number.isFinite(count) || count <= 0) return;
    this.totalDroppedGpsPoints += Math.floor(count);
  }

  public getHealthMetrics(): {
    hasCompletedInitialPoll: boolean;
    feedTimeEpoch: number | null;
    feedTimeAgeSeconds: number | null;
    vehiclesInFeed: number;
    vehiclesInVizag: number;
    matchedTripPct: number;
    droppedGpsPoints: number;
    droppedGpsPointsLastPoll: number;
    lastError: string | null;
    lastErrorAt: string | null;
  } {
    const nowEpoch = Math.floor(Date.now() / 1000);
    const feedTimeDelta =
      this.lastUpstreamFeedTimeEpoch !== null
        ? Math.max(0, nowEpoch - this.lastUpstreamFeedTimeEpoch)
        : null;
    const computedAge =
      feedTimeDelta !== null && this.lastUpstreamAgeSec !== null
        ? Math.max(feedTimeDelta, this.lastUpstreamAgeSec)
        : (this.lastUpstreamAgeSec ?? feedTimeDelta);
    return {
      hasCompletedInitialPoll: this.hasCompletedInitialPoll,
      feedTimeEpoch: this.lastUpstreamFeedTimeEpoch,
      feedTimeAgeSeconds: computedAge,
      vehiclesInFeed: this.lastUpstreamVehiclesInFeed,
      vehiclesInVizag: this.lastLiveVizagVehicles,
      matchedTripPct: this.lastMatchedTripPct,
      droppedGpsPoints: this.totalDroppedGpsPoints,
      droppedGpsPointsLastPoll: this.lastPollDroppedGpsPoints,
      lastError: this.lastHealthError,
      lastErrorAt: this.lastHealthErrorAtIso,
    };
  }

  public getVizagStops(): BusStop[] {
    return this.vizagStops;
  }

  public getStopById(stopId: string): BusStop | undefined {
    return this.vizagStopById.get(stopId);
  }

  private getRoutePolyline(routeId: string): LatLng[] {
    const stopIds = this.staticRouteStops.get(routeId);
    if (!stopIds || stopIds.length < 2) return [];
    const pts: LatLng[] = [];
    for (const sid of stopIds) {
      const stopObj = this.vizagStopById.get(sid);
      if (stopObj) pts.push(stopObj.position);
    }
    return pts;
  }

  public getStopArrivals(stopId: string, maxResults = 3): StopArrivalEntry[] {
    const stopObj = this.vizagStopById.get(stopId);
    if (!stopObj) return [];

    const nowMs = Date.now();
    const nowIstSec = getCurrentIstSeconds(nowMs);
    const entries: StopArrivalEntry[] = [];
    const seenBusKeys = new Set<string>();

    // 1. Check active snapshot buses whose upcomingStops include this stop
    for (const bus of this.lastSnapshot.buses) {
      const match = bus.upcomingStops.find((u) => u.stopId === stopId);
      if (!match) continue;
      const key = `${bus.routeId}:${bus.id}`;
      if (seenBusKeys.has(key)) continue;
      seenBusKeys.add(key);

      const isLive = bus.dataSource === 'live';
      const destination = bus.destination || splitTermini(bus.routeName).destination;
      entries.push({
        busId: bus.id,
        fleetNumber: bus.fleetNumber,
        routeId: bus.routeId,
        routeCode: bus.routeCode,
        routeName: bus.routeName,
        destination,
        etaSeconds: Math.max(15, match.etaSeconds),
        arrivalTimeIso: new Date(nowMs + Math.max(15, match.etaSeconds) * 1000).toISOString(),
        isLive,
        distanceMeters: match.distanceMeters,
      });
    }

    // 2. Supplement from scheduled APSRTC timetable if fewer than maxResults
    if (entries.length < maxResults && this.vizagScheduledTrips.length > 0) {
      const scheduledCandidates: Array<{
        trip: ScheduledVizagTrip;
        etaSec: number;
      }> = [];

      for (const trip of this.vizagScheduledTrips) {
        const stopRec = trip.stops.find((s) => s.stopId === stopId);
        if (!stopRec) continue;
        let diff = stopRec.arrSec - nowIstSec;
        if (diff < 0) diff += 86400; // Next day / wrap-around
        if (diff >= 30 && diff <= 12 * 3600) {
          scheduledCandidates.push({ trip, etaSec: diff });
        }
      }

      scheduledCandidates.sort((a, b) => a.etaSec - b.etaSec);

      for (const cand of scheduledCandidates) {
        if (entries.length >= maxResults) break;
        const tripBusId = `ist-${cand.trip.tripId}`;
        const key = `${cand.trip.routeId}:${tripBusId}`;
        if (seenBusKeys.has(key)) continue;
        seenBusKeys.add(key);

        const routeRow = this.routesById.get(cand.trip.routeId);
        const routeCode =
          routeRow?.shortName || cand.trip.routeId.split('-')[0].toUpperCase().slice(0, 6);
        const routeName = routeRow?.longName || cand.trip.routeId;
        const destination = splitTermini(routeName).destination;
        const suffix =
          cand.trip.tripId.replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase() || '01';

        entries.push({
          busId: tripBusId,
          fleetNumber: `AP39-${routeCode.slice(0, 4).toUpperCase()}-${suffix}`,
          routeId: cand.trip.routeId,
          routeCode,
          routeName,
          destination,
          etaSeconds: cand.etaSec,
          arrivalTimeIso: new Date(nowMs + cand.etaSec * 1000).toISOString(),
          isLive: false,
          distanceMeters: null,
        });
      }
    }

    entries.sort((a, b) => a.etaSeconds - b.etaSeconds);
    return entries.slice(0, maxResults);
  }

  public getRawLivePayload(): RawLiveApiPayload | null {
    return this.lastRawLiveResponse;
  }

  public hasStaticData(): boolean {
    return this.staticLoaded && this.vizagStops.length > 0;
  }

  public getStaticLoadError(): string | null {
    return this.staticLoadError;
  }

  /**
   * Matches the Vizag Bus Finder `/api/static-data` schema:
   * `{ stops: [{ id, name, lat, lon }], routes: [{ id, short_name, name, agency_id, stops }], loaded_at }`
   */
  public getStaticDataPayload() {
    const routes =
      this.staticLocalRoutes.length > 0
        ? this.staticLocalRoutes.map((r) => {
            const row = this.routesById.get(r.id);
            return {
              ...r,
              service_type: row ? extractServiceType(row.desc) : 'Ordinary',
            };
          })
        : this.lastSnapshot.routes.map((r) => {
            const row = this.routesById.get(r.id);
            return {
              id: r.id,
              short_name: r.code,
              name: r.name,
              agency_id: row?.agencyId ?? '',
              service_type: r.serviceType || (row ? extractServiceType(row.desc) : 'Ordinary'),
              stops: r.stops.map((s) => s.id),
            };
          });

    const stops = this.vizagStops.map((s) => ({
      id: s.id,
      name: s.name,
      lat: s.position.lat,
      lon: s.position.lng,
    }));

    return {
      stops,
      routes,
      loaded_at: this.staticLoadedAt ?? Math.floor(Date.now() / 1000),
    };
  }

  /**
   * Returns real Visakhapatnam APSRTC route stop sequences and scheduled offsets
   * for `/schedule.json` & `/api/schedule.json` (used by turn-by-turn navigation).
   */
  public getSchedulePayload(routeFilter?: string) {
    // Index best representative scheduled trip per routeId (most stops) for accurate inter-stop durations
    const bestTripByRoute = new Map<string, ScheduledVizagTrip>();
    for (const trip of this.vizagScheduledTrips) {
      const existing = bestTripByRoute.get(trip.routeId);
      if (!existing || trip.stops.length > existing.stops.length) {
        bestTripByRoute.set(trip.routeId, trip);
      }
    }

    const q = routeFilter?.trim().toLowerCase() ?? '';
    const scheduleRoutes: Array<{
      routeId: string;
      routeNumber: string;
      name: string;
      origin: string;
      destination: string;
      serviceType: string;
      distanceKm: number;
      stops: Array<{
        id: string;
        name: string;
        lat: number;
        lng: number;
        etaMinFromStart: number;
      }>;
    }> = [];

    const routeIds = new Set<string>([
      ...this.staticRouteStops.keys(),
      ...bestTripByRoute.keys(),
      ...this.lastSnapshot.routes.map((r) => r.id),
    ]);

    for (const routeId of routeIds) {
      const row = this.routesById.get(routeId);
      const routeNumber = (row?.shortName || routeId.split('-')[0]).trim().toUpperCase();
      const name = (row?.longName || routeNumber || routeId).trim();

      if (
        q &&
        !routeNumber.toLowerCase().includes(q) &&
        !name.toLowerCase().includes(q) &&
        !routeId.toLowerCase().includes(q)
      ) {
        continue;
      }

      const bestTrip = bestTripByRoute.get(routeId);
      const stops: Array<{
        id: string;
        name: string;
        lat: number;
        lng: number;
        etaMinFromStart: number;
      }> = [];

      if (bestTrip && bestTrip.stops.length >= 2) {
        const baseSec = bestTrip.stops[0].depSec;
        const seenStopIds = new Set<string>();
        for (const st of bestTrip.stops) {
          if (seenStopIds.has(st.stopId)) continue;
          const stopObj = this.vizagStopById.get(st.stopId);
          if (!stopObj) continue;
          seenStopIds.add(st.stopId);
          stops.push({
            id: stopObj.id,
            name: stopObj.name,
            lat: stopObj.position.lat,
            lng: stopObj.position.lng,
            etaMinFromStart: Math.max(0, Math.round((st.arrSec - baseSec) / 60)),
          });
        }
      } else {
        const orderedIds = this.staticRouteStops.get(routeId) ?? [];
        let accMeters = 0;
        let prevPos: LatLng | null = null;
        for (const sid of orderedIds) {
          const stopObj = this.vizagStopById.get(sid);
          if (!stopObj) continue;
          if (prevPos) {
            accMeters += computeDistanceMeters(prevPos, stopObj.position);
          }
          prevPos = stopObj.position;
          stops.push({
            id: stopObj.id,
            name: stopObj.name,
            lat: stopObj.position.lat,
            lng: stopObj.position.lng,
            etaMinFromStart: Math.round(accMeters / 420), // ~25 km/h urban bus average
          });
        }
      }

      if (stops.length < 2) continue;

      let totalMeters = 0;
      for (let i = 0; i < stops.length - 1; i += 1) {
        totalMeters += computeDistanceMeters(
          { lat: stops[i].lat, lng: stops[i].lng },
          { lat: stops[i + 1].lat, lng: stops[i + 1].lng }
        );
      }

      const { origin, destination } = splitTermini(name);
      scheduleRoutes.push({
        routeId,
        routeNumber,
        name,
        origin,
        destination,
        serviceType: row ? extractServiceType(row.desc) : 'APSRTC City Service',
        distanceKm: Number((totalMeters / 1000).toFixed(1)),
        stops,
      });
    }

    // Prioritize richly named multi-stop Visakhapatnam corridors first
    scheduleRoutes.sort((a, b) => {
      const aNamed = a.name !== a.routeNumber ? 0 : 1;
      const bNamed = b.name !== b.routeNumber ? 0 : 1;
      if (aNamed !== bNamed) return aNamed - bNamed;
      return b.stops.length - a.stops.length || a.routeNumber.localeCompare(b.routeNumber);
    });

    const preferred =
      scheduleRoutes.find((r) => r.routeNumber === '9092') ??
      scheduleRoutes.find((r) => r.routeNumber === '9047') ??
      scheduleRoutes[0];

    return {
      source: 'APSRTC GTFS Official Schedule (Visakhapatnam)',
      generatedAt: new Date().toISOString(),
      defaultRouteId: preferred?.routeId ?? null,
      defaultRouteNumber: preferred?.routeNumber ?? null,
      totalRoutes: scheduleRoutes.length,
      routes: q ? scheduleRoutes.slice(0, 100) : scheduleRoutes,
    };
  }

  private parseStopsCsv(text: string): void {
    const lines = text.split(/\r?\n/);
    if (lines.length < 2) return;
    const idx = parseCsvHeaderIndex(lines[0]);
    const idCol = idx.get('stop_id') ?? 0;
    const nameCol = idx.get('stop_name') ?? 1;
    const latCol = idx.get('stop_lat') ?? 2;
    const lonCol = idx.get('stop_lon') ?? 3;

    const localStops: BusStop[] = [];
    this.stopsById.clear();
    this.vizagStopById.clear();

    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      const cols = parseCsvLine(line);
      const id = cols[idCol]?.trim() || '';
      if (!id) continue;
      const lat = Number(cols[latCol]);
      const lon = Number(cols[lonCol]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const name = cols[nameCol]?.trim() || id;

      this.stopsById.set(id, { id, name, lat, lon });
      if (isInVizag(lat, lon)) {
        const busStop: BusStop = {
          id,
          name,
          code: id.length > 6 ? id.slice(-4) : id,
          position: { lat, lng: lon },
          pathIndex: localStops.length,
        };
        localStops.push(busStop);
        this.vizagStopById.set(id, busStop);
      }
    }

    localStops.sort((a, b) => a.name.localeCompare(b.name));
    this.vizagStops = localStops;
  }

  private parseRoutesCsv(text: string): void {
    const lines = text.split(/\r?\n/);
    if (lines.length < 2) return;
    const idx = parseCsvHeaderIndex(lines[0]);
    const idCol = idx.get('route_id') ?? 0;
    const agencyCol = idx.get('agency_id') ?? 1;
    const shortCol = idx.get('route_short_name') ?? 2;
    const longCol = idx.get('route_long_name') ?? 3;
    const descCol = idx.get('route_desc') ?? 4;

    this.routesById.clear();

    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      const cols = parseCsvLine(line);
      const id = cols[idCol]?.trim() || '';
      if (!id) continue;
      const agencyId = cols[agencyCol]?.trim() || '';
      const shortName = cols[shortCol]?.trim() || '';
      const longName = cols[longCol]?.trim() || shortName || id;
      const desc = cols[descCol]?.trim() || '';
      this.routesById.set(id, { id, shortName, longName, desc, agencyId });
    }
  }

  private indexStaticRouteStops(tripsText: string, stopTimesText: string): void {
    // 1. Map trip_id -> route_id from trips.txt
    const tripLines = tripsText.split(/\r?\n/);
    const tripToRoute = new Map<string, string>();
    if (tripLines.length >= 2) {
      const idx = parseCsvHeaderIndex(tripLines[0]);
      const tripCol = idx.get('trip_id') ?? 2;
      const routeCol = idx.get('route_id') ?? 0;

      for (let i = 1; i < tripLines.length; i += 1) {
        const line = tripLines[i].trim();
        if (!line) continue;
        const cols = parseCsvLine(line);
        const tid = cols[tripCol]?.trim() || '';
        const rid = cols[routeCol]?.trim() || '';
        if (tid && rid && this.routesById.has(rid)) {
          tripToRoute.set(tid, rid);
        }
      }
    }

    // 2. Attach local Vizag stops to routes AND index timed Vizag trips from stop_times.txt
    const stLines = stopTimesText.split(/\r?\n/);
    const routeStopOrder = new Map<string, Map<string, number>>();
    const tripStopsMap = new Map<string, { routeId: string; stops: ScheduledTripStop[] }>();
    if (stLines.length >= 2) {
      const idx = parseCsvHeaderIndex(stLines[0]);
      const tripCol = idx.get('trip_id') ?? 0;
      const arrCol = idx.get('arrival_time') ?? 1;
      const depCol = idx.get('departure_time') ?? 2;
      const stopCol = idx.get('stop_id') ?? 3;
      const seqCol = idx.get('stop_sequence') ?? 4;

      for (let i = 1; i < stLines.length; i += 1) {
        const line = stLines[i].trim();
        if (!line) continue;
        const cols = parseCsvLine(line);
        const sid = cols[stopCol]?.trim() || '';
        if (!sid || !this.vizagStopById.has(sid)) continue;

        const tid = cols[tripCol]?.trim() || '';
        const rid = tripToRoute.get(tid);
        if (!rid) continue;

        let stopMap = routeStopOrder.get(rid);
        if (!stopMap) {
          stopMap = new Map<string, number>();
          routeStopOrder.set(rid, stopMap);
        }
        const seqNum = Number(cols[seqCol]);
        const seq = Number.isFinite(seqNum) ? seqNum : stopMap.size;
        const existingSeq = stopMap.get(sid);
        if (existingSeq === undefined || seq < existingSeq) {
          stopMap.set(sid, seq);
        }

        const arrSec = parseGtfsTimeSec(cols[arrCol]);
        const depSec = parseGtfsTimeSec(cols[depCol]) ?? arrSec;
        if (arrSec !== null && depSec !== null) {
          let entry = tripStopsMap.get(tid);
          if (!entry) {
            entry = { routeId: rid, stops: [] };
            tripStopsMap.set(tid, entry);
          }
          entry.stops.push({ stopId: sid, seq, arrSec, depSec });
        }
      }
    }

    const scheduledTrips: ScheduledVizagTrip[] = [];
    for (const [tripId, entry] of tripStopsMap.entries()) {
      if (entry.stops.length < 2) continue;
      entry.stops.sort((a, b) => a.seq - b.seq);
      const startSec = entry.stops[0].depSec;
      const endSec = entry.stops[entry.stops.length - 1].arrSec;
      if (endSec > startSec + 60) {
        scheduledTrips.push({
          tripId,
          routeId: entry.routeId,
          stops: entry.stops,
          startSec,
          endSec,
        });
      }
    }
    this.vizagScheduledTrips = scheduledTrips;

    // Pick the single longest representative trip per route so stop order never
    // interleaves opposite-direction (Up/Down) trips like a zipper.
    const bestTripByRoute = new Map<string, ScheduledVizagTrip>();
    for (const trip of scheduledTrips) {
      const existing = bestTripByRoute.get(trip.routeId);
      if (!existing || trip.stops.length > existing.stops.length) {
        bestTripByRoute.set(trip.routeId, trip);
      }
    }

    this.staticRouteStops.clear();
    const localRoutes: StaticLocalRouteRecord[] = [];

    for (const [rid, route] of this.routesById.entries()) {
      const stopMap = routeStopOrder.get(rid);
      if (!stopMap || stopMap.size === 0) continue;

      const bestTrip = bestTripByRoute.get(rid);
      let orderedStopIds: string[];
      if (bestTrip && bestTrip.stops.length >= 2) {
        const seen = new Set<string>();
        orderedStopIds = [];
        for (const st of bestTrip.stops) {
          if (!seen.has(st.stopId)) {
            seen.add(st.stopId);
            orderedStopIds.push(st.stopId);
          }
        }
        // Keep any additional stops served by alternate variants/short-turns on this route
        const extraIds = Array.from(stopMap.entries())
          .filter(([sid]) => !seen.has(sid))
          .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
          .map(([sid]) => sid);
        orderedStopIds.push(...extraIds);
      } else {
        orderedStopIds = Array.from(stopMap.entries())
          .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
          .map(([sid]) => sid);
      }

      this.staticRouteStops.set(rid, orderedStopIds);
      localRoutes.push({
        id: rid,
        short_name: route.shortName,
        name: route.longName || route.shortName || rid,
        agency_id: route.agencyId,
        stops: [...orderedStopIds].sort(),
      });
    }

    localRoutes.sort(
      (a, b) => a.short_name.localeCompare(b.short_name) || a.name.localeCompare(b.name)
    );
    this.staticLocalRoutes = localRoutes;
  }

  private zipHydrationStarted = false;
  private zipHydrated = false;

  public async ensureStaticDataLoaded(): Promise<void> {
    if (this.staticLoaded) return;
    if (this.staticLoadPromise) return this.staticLoadPromise;

    this.staticLoadPromise = (async () => {
      try {
        // Phase 1 (Fast Boot < 1s): Load stops.txt & routes.txt immediately so live Vizag tracking starts instantly
        const [stopsRes, routesRes] = await Promise.all([
          fetch(FALLBACK_GTFS_STOPS_URL, {
            headers: { 'User-Agent': USER_AGENT },
            signal: AbortSignal.timeout(15_000),
          }),
          fetch(FALLBACK_GTFS_ROUTES_URL, {
            headers: { 'User-Agent': USER_AGENT },
            signal: AbortSignal.timeout(15_000),
          }),
        ]);

        if (stopsRes.ok) this.parseStopsCsv(await stopsRes.text());
        if (routesRes.ok) this.parseRoutesCsv(await routesRes.text());

        if (this.stopsById.size > 0) {
          this.staticLoadedAt = Math.floor(Date.now() / 1000);
          this.staticLoaded = true;
          this.staticLoadError = null;
          console.log(
            `APSRTC GTFS fast-boot loaded: ${this.stopsById.size} stops (${this.vizagStops.length} in Vizag), ${this.routesById.size} routes`
          );
          // Phase 2 (Background): Download full apsrtc.zip to index trips.txt & stop_times.txt for all Vizag routes
          this.hydrateFullGtfsZipInBackground();
          return;
        }

        // If fast CSV mirrors failed, await the full ZIP directly
        await this.loadFullGtfsZip();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`Fast GTFS CSV bootstrap failed (${msg}); trying full apsrtc.zip...`);
        await this.loadFullGtfsZip();
      } finally {
        this.staticLoadPromise = null;
      }
    })();

    return this.staticLoadPromise;
  }

  private hydrateFullGtfsZipInBackground(): void {
    if (this.zipHydrationStarted || this.zipHydrated) return;
    this.zipHydrationStarted = true;
    // Defer full ZIP download/unzip slightly so the initial live GPS poll completes immediately
    const timer = setTimeout(() => {
      this.loadFullGtfsZip()
        .then(() => {
          if (this.lastSnapshot.buses.length === 0) {
            void this.pollLiveFeed(true);
          }
        })
        .catch((err) => {
          console.warn(
            'Background APSRTC GTFS ZIP hydration skipped:',
            err instanceof Error ? err.message : err
          );
          this.zipHydrationStarted = false;
        });
    }, 1500);
    if (typeof timer.unref === 'function') timer.unref();
  }

  private async loadFullGtfsZip(): Promise<void> {
    try {
      const zipRes = await fetch(GTFS_STATIC_ZIP_URL, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(120_000),
      });

      if (!zipRes.ok) {
        throw new Error(`APSRTC GTFS ZIP HTTP ${zipRes.status}`);
      }

      const arrayBuffer = await zipRes.arrayBuffer();
      if (arrayBuffer.byteLength > MAX_GTFS_ZIP_BYTES) {
        throw new Error('APSRTC GTFS ZIP exceeded safe archive size limit');
      }

      const archive = unzipSync(new Uint8Array(arrayBuffer));
      const stopsBytes = findZipEntry(archive, 'stops.txt');
      const routesBytes = findZipEntry(archive, 'routes.txt');
      const tripsBytes = findZipEntry(archive, 'trips.txt');
      const stopTimesBytes = findZipEntry(archive, 'stop_times.txt');

      if (!stopsBytes || !routesBytes || !tripsBytes || !stopTimesBytes) {
        throw new Error('APSRTC GTFS ZIP is missing one or more required files');
      }

      this.parseStopsCsv(strFromU8(stopsBytes));
      this.parseRoutesCsv(strFromU8(routesBytes));
      this.indexStaticRouteStops(strFromU8(tripsBytes), strFromU8(stopTimesBytes));

      this.staticLoadedAt = Math.floor(Date.now() / 1000);
      this.staticLoaded = true;
      this.zipHydrated = true;
      this.staticLoadError = null;
      console.log(
        `APSRTC GTFS ZIP hydrated: ${this.stopsById.size} stops (${this.vizagStops.length} in Vizag), ${this.routesById.size} routes (${this.staticLocalRoutes.length} local Vizag routes)`
      );
    } catch (zipErr) {
      const zipMsg = zipErr instanceof Error ? zipErr.message : String(zipErr);
      if (!this.staticLoaded) {
        this.staticLoadError = zipMsg;
      }
      throw zipErr;
    }
  }

  public addManualAlert(busId: string, delayMinutes: number, reason?: string): ServiceAlert | null {
    const bus = this.lastSnapshot.buses.find((b) => b.id === busId);
    if (!bus) return null;
    const alert: ServiceAlert = {
      id: `alert-manual-${Date.now()}`,
      routeId: bus.routeId,
      routeCode: bus.routeCode,
      busId: bus.id,
      severity: delayMinutes >= 8 ? 'disruption' : 'delay',
      title: reason?.trim() || `Dispatcher advisory for ${bus.fleetNumber}`,
      detail: `${bus.fleetNumber} on Route ${bus.routeCode} (${bus.routeName}) flagged with +${delayMinutes} min advisory.`,
      createdAt: new Date().toISOString(),
      active: true,
      source: 'dispatcher',
    };
    this.manualAlerts = [alert, ...this.manualAlerts].slice(0, 10);
    this.rebuildAlertsOnSnapshot();
    return alert;
  }

  public addRouteIncidentAlert(
    routeId: string,
    severity: AlertSeverity,
    title: string,
    detail: string
  ): ServiceAlert {
    const routeRow = this.routesById.get(routeId);
    const routeCode = routeRow?.shortName || routeId.split('-')[0].toUpperCase().slice(0, 6);
    const alert: ServiceAlert = {
      id: `alert-report-${Date.now()}`,
      routeId,
      routeCode,
      severity,
      title: title.trim().slice(0, 140),
      detail: detail.trim().slice(0, 260),
      createdAt: new Date().toISOString(),
      active: true,
      source: 'dispatcher',
    };
    this.manualAlerts = [alert, ...this.manualAlerts].slice(0, 10);
    this.rebuildAlertsOnSnapshot();
    return alert;
  }

  public resolveAlert(alertId: string): boolean {
    const existsInManual = this.manualAlerts.some((a) => a.id === alertId);
    const existsInSnapshot = this.lastSnapshot.alerts.some((a) => a.id === alertId);
    if (!existsInManual && !existsInSnapshot) return false;
    this.resolvedAlertIds.add(alertId);
    this.manualAlerts = this.manualAlerts.filter((a) => a.id !== alertId);
    this.rebuildAlertsOnSnapshot();
    return true;
  }

  private rebuildAlertsOnSnapshot(): void {
    const remaining = this.lastSnapshot.alerts.filter(
      (a) => !this.resolvedAlertIds.has(a.id) && a.source !== 'dispatcher'
    );
    const activeManual = this.manualAlerts.filter(
      (a) => a.active && !this.resolvedAlertIds.has(a.id)
    );
    this.lastSnapshot = {
      ...this.lastSnapshot,
      alerts: [...activeManual, ...remaining].slice(0, 14),
    };
  }

  private async fetchJsonWithRetry<T>(
    url: string,
    timeoutMs: number,
    retries = 1
  ): Promise<T> {
    const reqHeaders = { 'User-Agent': USER_AGENT, Accept: 'application/json' };
    let lastError: unknown = null;

    for (let attempt = 0; attempt <= retries; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)),
        timeoutMs
      );
      try {
        const res = await fetch(url, { headers: reqHeaders, signal: controller.signal });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return (await res.json()) as T;
      } catch (err) {
        lastError = err;
        if (attempt < retries) {
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
      } finally {
        clearTimeout(timer);
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  public async pollLiveFeed(force = false): Promise<FleetSnapshot> {
    if (!force && this.isLiveCacheFresh()) {
      return this.lastSnapshot;
    }

    if (this.inFlightPollPromise) {
      return this.inFlightPollPromise;
    }

    this.inFlightPollPromise = this.executePollLiveFeed().finally(() => {
      this.inFlightPollPromise = null;
    });

    return this.inFlightPollPromise;
  }

  private async executePollLiveFeed(): Promise<FleetSnapshot> {
    await this.ensureStaticDataLoaded();
    const checkedIso = new Date().toISOString();
    const nowMs = Date.now();
    const nowEpoch = Math.floor(nowMs / 1000);

    try {
      const [vpResult, tuResult, statusResult] = await Promise.allSettled([
        this.fetchJsonWithRetry<{
          header?: { timestamp?: string | number };
          entity?: RawGtfsRtVehicleEntity[];
        }>(APSRTC_VP_URL, 25_000, 1),
        this.fetchJsonWithRetry<{ entity?: RawTripUpdateEntity[] }>(APSRTC_TU_URL, 20_000, 1),
        this.fetchJsonWithRetry<RawStatusJson>(APSRTC_STATUS_URL, 10_000, 0),
      ]);

      let vpJson: {
        header?: { timestamp?: string | number };
        entity?: RawGtfsRtVehicleEntity[];
      };

      if (vpResult.status === 'fulfilled') {
        vpJson = vpResult.value;
      } else {
        vpJson = { entity: [] };
        const reasonMsg =
          vpResult.reason instanceof Error ? vpResult.reason.message : String(vpResult.reason);
        console.warn(
          `APSRTC VehiclePositions unavailable (${reasonMsg}); trying live/schedule fallback.`
        );
      }

      const tuJson =
        tuResult.status === 'fulfilled'
          ? (this.cachedTripUpdatesJson = tuResult.value)
          : (this.cachedTripUpdatesJson ?? { entity: [] });
      const statusJson: RawStatusJson =
        statusResult.status === 'fulfilled' ? statusResult.value : {};

      // Index TripUpdates by tripId and build normalized trip_updates array matching Vizag Bus Finder API
      const tripUpdatesByTripId = new Map<string, RawStopTimeUpdate[]>();
      const normalizedTripUpdates: RawNormalizedTripUpdate[] = [];

      for (const ent of tuJson.entity ?? []) {
        const tu = ent.tripUpdate;
        if (!tu) continue;
        const tripId = tu.trip?.tripId ?? null;
        const routeId = tu.trip?.routeId ?? null;
        const rawStops = Array.isArray(tu.stopTimeUpdate) ? tu.stopTimeUpdate : [];

        if (tripId && rawStops.length > 0) {
          tripUpdatesByTripId.set(tripId, rawStops);
        }

        normalizedTripUpdates.push({
          trip_id: tripId,
          route_id: routeId,
          stops: rawStops.map((st) => {
            const epoch = parseNumericEpoch(st.arrival?.time) ?? parseNumericEpoch(st.departure?.time);
            const delay = st.arrival?.delay ?? st.departure?.delay ?? null;
            return {
              stop_id: st.stopId ?? null,
              stop_sequence: typeof st.stopSequence === 'number' ? st.stopSequence : null,
              arrival_time: epoch,
              delay_seconds: typeof delay === 'number' ? delay : null,
            };
          }),
        });
      }

      const allEntities = vpJson.entity ?? [];
      const headerTimestamp = parseNumericEpoch(vpJson.header?.timestamp);
      const feedTimeEpoch =
        (typeof statusJson.feed_time === 'number' ? Math.floor(statusJson.feed_time) : null) ??
        headerTimestamp ??
        null;
      const newestFixEpoch =
        (typeof statusJson.newest_fix === 'number' ? Math.floor(statusJson.newest_fix) : null) ??
        feedTimeEpoch;
      const ageSec = feedTimeEpoch ? Math.max(0, nowEpoch - feedTimeEpoch) : null;
      const isFresh = ageSec !== null && ageSec <= 180;

      const vizagBuses: BusTelemetry[] = [];
      const rawVizagVehicles: RawNormalizedVehicle[] = [];
      const routeStopCollector = new Map<string, Map<string, BusStop>>();
      const routeVehicleCounter = new Map<string, number>();
      let rejectedJumpCount = 0;

      for (const ent of allEntities) {
        const v = ent.vehicle;
        const pos = v?.position;
        const lat = asFloat(pos?.latitude);
        const lon = asFloat(pos?.longitude);
        if (!v || lat === null || lon === null) {
          rejectedJumpCount += 1;
          this.recordDroppedGpsPoints(1);
          continue;
        }
        if (!isInVizag(lat, lon)) {
          continue;
        }

        const busId = v.vehicle?.id || ent.id || `bus-${vizagBuses.length + 1}`;
        const fleetNumber =
          v.vehicle?.label?.trim() ||
          v.vehicle?.licensePlate?.trim() ||
          v.vehicle?.id?.trim() ||
          'APSRTC bus';
        const tripId = v.trip?.tripId ?? null;
        const rawRouteId = v.trip?.routeId ?? null;
        const routeId = rawRouteId || 'unmatched-apsrtc';
        const routeRow = this.routesById.get(routeId);

        const routeCode =
          routeRow?.shortName ||
          (routeId === 'unmatched-apsrtc'
            ? 'LIVE'
            : routeId.split('-')[0].toUpperCase().slice(0, 6));
        const routeName =
          routeRow?.longName ||
          (routeId === 'unmatched-apsrtc' ? 'Unmatched APSRTC GPS Service' : routeId);
        const destination = splitTermini(routeName).destination;
        const serviceType = routeRow ? extractServiceType(routeRow.desc) : 'APSRTC Live GPS';
        const routeColor = hashStringToColor(routeId);

        const speedMps = asFloat(pos?.speed);
        const speedKmh = speedMps !== null ? Math.max(0, Math.round(speedMps * 3.6)) : null;
        const rawBearing = asFloat(pos?.bearing);
        const fixTimestampEpoch = parseNumericEpoch(v.timestamp) ?? headerTimestamp ?? nowEpoch;

        let currentPos: LatLng = {
          lat: Number(lat.toFixed(6)),
          lng: Number(lon.toFixed(6)),
        };

        // Reject GPS jumps (> 120 km/h implied speed or huge teleport vs last valid ping)
        const prevTrack = this.prevPositionByBus.get(busId);
        let jumpRejected = false;
        if (prevTrack) {
          const check = detectSpeedTelemetryAnomaly(
            prevTrack.pos,
            prevTrack.epoch,
            currentPos,
            fixTimestampEpoch
          );
          if (check.isAnomaly) {
            rejectedJumpCount += 1;
            this.recordDroppedGpsPoints(1);
            jumpRejected = true;
            currentPos = prevTrack.pos;
          }
        }

        // Snap valid GPS position to route polyline if within 75 meters
        let snappedToRoute = false;
        let snappedHeading: number | null = null;
        if (routeId !== 'unmatched-apsrtc') {
          const polyline = this.getRoutePolyline(routeId);
          if (polyline.length >= 2) {
            const snap = snapBusToRoutePolyline(
              polyline,
              currentPos.lat,
              currentPos.lng,
              MAX_SNAP_ROUTE_METERS
            );
            if (snap.snapped) {
              currentPos = snap.position;
              snappedToRoute = true;
              snappedHeading = snap.heading;
            }
          }
        }

        // Update rolling speed history across polls
        const prevHist = this.speedHistoryByBus.get(busId) ?? [];
        const nextHist: SpeedSample[] = [
          ...prevHist.slice(-15),
          { timestamp: checkedIso, speedKmh: speedKmh ?? 0 },
        ];
        this.speedHistoryByBus.set(busId, nextHist);

        // Build upcoming stop ETAs from live GTFS-RT TripUpdates
        const stopUpdates = tripId ? tripUpdatesByTripId.get(tripId) ?? [] : [];
        const upcomingStops: UpcomingStopEta[] = [];
        let delaySeconds = 0;

        for (const stu of stopUpdates) {
          const stId = stu.stopId;
          if (!stId) continue;
          const stopRow = this.stopsById.get(stId);
          const stopPos: LatLng | undefined = stopRow
            ? { lat: stopRow.lat, lng: stopRow.lon }
            : undefined;
          const arrivalTime =
            parseNumericEpoch(stu.arrival?.time) ?? parseNumericEpoch(stu.departure?.time);
          const stopDelay = stu.arrival?.delay ?? stu.departure?.delay ?? 0;
          if (upcomingStops.length === 0 && typeof stopDelay === 'number') {
            delaySeconds = stopDelay;
          }

          const distMeters = stopPos ? Math.round(computeDistanceMeters(currentPos, stopPos)) : 0;
          const etaFromFeed = arrivalTime !== null ? Math.max(5, arrivalTime - nowEpoch) : null;
          const fallbackSpeedMps = Math.max(5, speedMps ?? 7.5);
          const etaSeconds =
            etaFromFeed !== null
              ? etaFromFeed
              : Math.max(15, Math.round(distMeters / fallbackSpeedMps));

          upcomingStops.push({
            stopId: stId,
            stopName: stopRow?.name || `APSRTC Stop ${stId}`,
            stopCode: stId.length > 6 ? stId.slice(-4) : stId,
            etaSeconds,
            distanceMeters: distMeters,
            position: stopPos,
          });

          if (stopRow && routeId !== 'unmatched-apsrtc') {
            let rStops = routeStopCollector.get(routeId);
            if (!rStops) {
              rStops = new Map<string, BusStop>();
              routeStopCollector.set(routeId, rStops);
            }
            if (!rStops.has(stId)) {
              rStops.set(stId, {
                id: stId,
                name: stopRow.name,
                code: stId.length > 6 ? stId.slice(-4) : stId,
                position: { lat: stopRow.lat, lng: stopRow.lon },
                pathIndex: rStops.size,
              });
            }
          }
        }

        // Fallback to vehicle.stopId when TripUpdate is absent
        if (upcomingStops.length === 0 && v.stopId) {
          const stopRow = this.stopsById.get(v.stopId);
          if (stopRow) {
            const stopPos = { lat: stopRow.lat, lng: stopRow.lon };
            const distMeters = Math.round(computeDistanceMeters(currentPos, stopPos));
            const fallbackSpeedMps = Math.max(5, speedMps ?? 7.5);
            upcomingStops.push({
              stopId: stopRow.id,
              stopName: stopRow.name,
              stopCode: stopRow.id.length > 6 ? stopRow.id.slice(-4) : stopRow.id,
              etaSeconds: Math.max(15, Math.round(distMeters / fallbackSpeedMps)),
              distanceMeters: distMeters,
              position: stopPos,
            });
          }
        }

        const delayMinutes = Math.max(0, Math.round(delaySeconds / 60));
        let status: BusStatus = 'on_time';
        if (v.currentStatus === 'STOPPED_AT') {
          status = 'boarding';
        } else if (delayMinutes >= 15) {
          status = 'alert';
        } else if (delayMinutes >= 5) {
          status = 'delayed';
        }

        const primaryStop = upcomingStops[0];

        // Resolve travel direction: live GPS bearing -> route-snapped heading -> GPS movement vector -> previous heading -> vector to next stop
        const movedMeters = prevTrack ? computeDistanceMeters(prevTrack.pos, currentPos) : 0;
        let heading: number;
        if (rawBearing !== null && rawBearing !== 0) {
          heading = Math.round((rawBearing + 360) % 360);
        } else if (snappedHeading !== null) {
          heading = snappedHeading;
        } else if (prevTrack && movedMeters >= 12) {
          heading = computeBearingDegrees(prevTrack.pos, currentPos);
        } else if (prevTrack && prevTrack.heading !== 0) {
          heading = prevTrack.heading;
        } else if (primaryStop?.position && computeDistanceMeters(currentPos, primaryStop.position) >= 15) {
          heading = computeBearingDegrees(currentPos, primaryStop.position);
        } else {
          heading = rawBearing !== null ? Math.round((rawBearing + 360) % 360) : 0;
        }

        if (!jumpRejected) {
          if (!prevTrack || movedMeters >= 12) {
            this.prevPositionByBus.set(busId, {
              pos: currentPos,
              heading,
              epoch: fixTimestampEpoch,
            });
          } else if (prevTrack.heading !== heading) {
            this.prevPositionByBus.set(busId, {
              pos: prevTrack.pos,
              heading,
              epoch: fixTimestampEpoch,
            });
          }
        }

        routeVehicleCounter.set(routeId, (routeVehicleCounter.get(routeId) ?? 0) + 1);

        vizagBuses.push({
          id: busId,
          fleetNumber,
          tripId,
          routeId,
          routeCode,
          routeName,
          routeColor,
          destination,
          dataSource: 'live',
          snappedToRoute,
          driverName: 'APSRTC Crew',
          vehicleType: serviceType,
          position: currentPos,
          heading,
          speedKmh,
          status,
          delayMinutes,
          passengers: null,
          capacity: null,
          nextStopId: primaryStop?.stopId ?? v.stopId ?? '',
          nextStopName: primaryStop?.stopName ?? 'In transit (Vizag)',
          etaSeconds: primaryStop?.etaSeconds ?? null,
          progressRatio: 0.5,
          direction: 1,
          fixTimestampEpoch,
          lastUpdated: fixTimestampEpoch
            ? new Date(fixTimestampEpoch * 1000).toISOString()
            : checkedIso,
          speedHistory: nextHist,
          upcomingStops,
        });

        rawVizagVehicles.push({
          id: busId,
          label: fleetNumber,
          lat: currentPos.lat,
          lon: currentPos.lng,
          bearing: heading,
          speed_mps: speedMps,
          route_id: rawRouteId,
          trip_id: tripId,
          timestamp: fixTimestampEpoch ?? 0,
          current_stop_sequence:
            typeof v.currentStopSequence === 'number' ? v.currentStopSequence : null,
          stop_id: v.stopId ?? null,
        });
      }

      // Secondary real-time GPS check: if GTFS-RT returned 0 Vizag vehicles, check Reclaim City's raw live GPS JSON
      // Supports both columnar { cols, buses } schema and legacy array / { vehicles } payloads.
      if (vizagBuses.length === 0) {
        try {
          const liveRaw = await this.fetchJsonWithRetry<unknown>(APSRTC_LIVE_VEHICLES_URL, 12_000, 0);
          const rows = parseLiveVehiclesPayload(liveRaw, nowEpoch, 900);
          for (const row of rows) {
              const lat = asFloat(row.lat ?? row.latitude);
              const lon = asFloat(row.lon ?? row.lng ?? row.longitude);
              if (lat === null || lon === null || !isInVizag(lat, lon)) continue;

              const busId = String(row.id ?? row.vehicle_id ?? `live-${vizagBuses.length + 1}`);
              const fleetNumber = String(row.label ?? row.reg ?? row.registration ?? busId).trim();
              const rawRouteId = typeof row.route_id === 'string' ? row.route_id : null;
              const routeId = rawRouteId || 'unmatched-apsrtc';
              const routeRow = this.routesById.get(routeId);
              const routeCode =
                routeRow?.shortName ||
                (typeof row.route === 'string' && row.route.trim()) ||
                (routeId === 'unmatched-apsrtc' ? 'LIVE' : routeId.split('-')[0].toUpperCase().slice(0, 6));
              const routeName = routeRow?.longName || 'APSRTC Live GPS Service';
              const destination = splitTermini(routeName).destination;
              const fixTs = parseNumericEpoch(row.ts as number | undefined) ?? nowEpoch;

              let currentPos: LatLng = { lat: Number(lat.toFixed(6)), lng: Number(lon.toFixed(6)) };
              const prevTrack = this.prevPositionByBus.get(busId);
              let jumpRejected = false;
              if (prevTrack) {
                const check = detectSpeedTelemetryAnomaly(
                  prevTrack.pos,
                  prevTrack.epoch,
                  currentPos,
                  fixTs
                );
                if (check.isAnomaly) {
                  rejectedJumpCount += 1;
                  this.recordDroppedGpsPoints(1);
                  jumpRejected = true;
                  currentPos = prevTrack.pos;
                }
              }

              let snappedToRoute = false;
              let snappedHeading: number | null = null;
              if (routeId !== 'unmatched-apsrtc') {
                const polyline = this.getRoutePolyline(routeId);
                if (polyline.length >= 2) {
                  const snap = snapBusToRoutePolyline(
                    polyline,
                    currentPos.lat,
                    currentPos.lng,
                    MAX_SNAP_ROUTE_METERS
                  );
                  if (snap.snapped) {
                    currentPos = snap.position;
                    snappedToRoute = true;
                    snappedHeading = snap.heading;
                  }
                }
              }

              const rawBearing = asFloat(row.bearing ?? row.heading);
              const movedMeters = prevTrack ? computeDistanceMeters(prevTrack.pos, currentPos) : 0;
              const heading =
                rawBearing !== null && rawBearing !== 0
                  ? Math.round((rawBearing + 360) % 360)
                  : snappedHeading !== null
                    ? snappedHeading
                    : prevTrack && movedMeters >= 12
                      ? computeBearingDegrees(prevTrack.pos, currentPos)
                      : prevTrack?.heading ?? 0;

              if (!jumpRejected && (!prevTrack || movedMeters >= 12)) {
                this.prevPositionByBus.set(busId, { pos: currentPos, heading, epoch: fixTs });
              }
              const speedKmh = asFloat(row.speed_kmh) ?? (asFloat(row.speed) !== null ? Math.round((asFloat(row.speed) ?? 0) * 3.6) : null);
              routeVehicleCounter.set(routeId, (routeVehicleCounter.get(routeId) ?? 0) + 1);
              vizagBuses.push({
                id: busId,
                fleetNumber,
                tripId: typeof row.trip_id === 'string' ? row.trip_id : null,
                routeId,
                routeCode,
                routeName,
                routeColor: hashStringToColor(routeId),
                destination,
                dataSource: 'live',
                snappedToRoute,
                driverName: 'APSRTC Crew',
                vehicleType: routeRow ? extractServiceType(routeRow.desc) : 'APSRTC Live GPS',
                position: currentPos,
                heading,
                speedKmh: speedKmh !== null ? Math.max(0, Math.round(speedKmh)) : null,
                status: 'on_time',
                delayMinutes: 0,
                passengers: null,
                capacity: null,
                nextStopId: '',
                nextStopName: 'In transit (Vizag)',
                etaSeconds: null,
                progressRatio: 0.5,
                direction: 1,
                fixTimestampEpoch: fixTs,
                lastUpdated: new Date(fixTs * 1000).toISOString(),
                speedHistory: [{ timestamp: checkedIso, speedKmh: speedKmh ?? 0 }],
                upcomingStops: [],
            });
          }
        } catch {
          // Secondary live GPS endpoint temporarily unavailable
        }
      }

      // If primary VehiclePositions failed AND secondary live returned 0 buses, preserve stale cached live snapshot if available
      if (
        vpResult.status === 'rejected' &&
        vizagBuses.length === 0 &&
        this.lastSnapshot.buses.length > 0
      ) {
        const vpErrMsg =
          vpResult.reason instanceof Error ? vpResult.reason.message : 'Upstream feed timeout';
        this.hasCompletedInitialPoll = true;
        this.lastPollDroppedGpsPoints = rejectedJumpCount;
        this.recordHealthError(vpErrMsg, checkedIso);
        this.lastSnapshot = {
          ...this.lastSnapshot,
          feed: {
            ...this.lastSnapshot.feed,
            isFresh: false,
            isStaleFallback: true,
            lastCheckedIso: checkedIso,
            error: vpErrMsg,
          },
          simulation: {
            ...this.lastSnapshot.simulation,
            serverTime: checkedIso,
          },
        };
        return this.lastSnapshot;
      }

      // Real-Time IST Schedule Projection from official APSRTC GTFS (trips.txt + stop_times.txt)
      // Activates ONLY when APSRTC's live GPS collector temporarily returns 0 vehicles,
      // and automatically switches back to live GPS the moment GPS telemetry resumes.
      let usingIstSchedule = false;
      if (vizagBuses.length === 0 && this.vizagScheduledTrips.length > 0) {
        usingIstSchedule = true;
        const nowIstSec = getCurrentIstSeconds(nowMs);
        const activeCandidates: Array<{ trip: ScheduledVizagTrip; clockSec: number }> = [];

        for (const trip of this.vizagScheduledTrips) {
          if (trip.startSec <= nowIstSec && nowIstSec <= trip.endSec) {
            activeCandidates.push({ trip, clockSec: nowIstSec });
          } else if (trip.startSec <= nowIstSec + 86400 && nowIstSec + 86400 <= trip.endSec) {
            activeCandidates.push({ trip, clockSec: nowIstSec + 86400 });
          }
        }

        // Balance across Visakhapatnam routes (up to 3 active buses per route, max 55 total)
        const perRouteCount = new Map<string, number>();
        for (const { trip, clockSec } of activeCandidates) {
          if (vizagBuses.length >= 55) break;
          const rCount = perRouteCount.get(trip.routeId) ?? 0;
          if (rCount >= 3) continue;

          // Locate current segment along real Visakhapatnam stop_times
          let segIdx = 0;
          for (let i = 0; i < trip.stops.length - 1; i += 1) {
            if (clockSec >= trip.stops[i].arrSec && clockSec <= trip.stops[i + 1].arrSec) {
              segIdx = i;
              break;
            }
          }

          const fromSt = trip.stops[segIdx];
          const toSt = trip.stops[Math.min(segIdx + 1, trip.stops.length - 1)];
          const fromStopObj = this.vizagStopById.get(fromSt.stopId);
          const toStopObj = this.vizagStopById.get(toSt.stopId);
          if (!fromStopObj || !toStopObj) continue;

          const isBoarding = clockSec >= fromSt.arrSec && clockSec <= fromSt.depSec && fromSt.depSec > fromSt.arrSec;
          const segDurSec = Math.max(1, toSt.arrSec - fromSt.depSec);
          const ratio = isBoarding
            ? 0
            : Math.max(0, Math.min(1, (clockSec - fromSt.depSec) / segDurSec));

          const lat = fromStopObj.position.lat + (toStopObj.position.lat - fromStopObj.position.lat) * ratio;
          const lng = fromStopObj.position.lng + (toStopObj.position.lng - fromStopObj.position.lng) * ratio;
          const currentPos: LatLng = {
            lat: Number(lat.toFixed(6)),
            lng: Number(lng.toFixed(6)),
          };

          const segDistMeters = computeDistanceMeters(fromStopObj.position, toStopObj.position);
          const heading =
            segDistMeters >= 10
              ? computeBearingDegrees(fromStopObj.position, toStopObj.position)
              : 0;
          const rawSpeedKmh = isBoarding ? 0 : Math.round((segDistMeters / segDurSec) * 3.6);
          const speedKmh = isBoarding ? 0 : Math.max(14, Math.min(48, rawSpeedKmh));

          const routeRow = this.routesById.get(trip.routeId);
          const routeCode =
            routeRow?.shortName || trip.routeId.split('-')[0].toUpperCase().slice(0, 6);
          const routeName = routeRow?.longName || trip.routeId;
          const serviceType = routeRow ? extractServiceType(routeRow.desc) : 'APSRTC City Service';
          const routeColor = hashStringToColor(trip.routeId);
          const busId = `ist-${trip.tripId}`;
          const tripSuffix = trip.tripId.replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase() || '01';
          const fleetNumber = `AP39-${routeCode.slice(0, 4).toUpperCase()}-${tripSuffix}`;

          const upcomingStops: UpcomingStopEta[] = [];
          for (let j = segIdx + 1; j < trip.stops.length && upcomingStops.length < 12; j += 1) {
            const st = trip.stops[j];
            const stObj = this.vizagStopById.get(st.stopId);
            if (!stObj) continue;
            const etaSec = Math.max(5, st.arrSec - clockSec);
            const distM = Math.round(computeDistanceMeters(currentPos, stObj.position));
            upcomingStops.push({
              stopId: stObj.id,
              stopName: stObj.name,
              stopCode: stObj.code,
              etaSeconds: etaSec,
              distanceMeters: distM,
              position: stObj.position,
            });
          }

          const primaryStop = upcomingStops[0];
          const prevHist = this.speedHistoryByBus.get(busId) ?? [];
          const nextHist: SpeedSample[] = [
            ...prevHist.slice(-15),
            { timestamp: checkedIso, speedKmh },
          ];
          this.speedHistoryByBus.set(busId, nextHist);

          perRouteCount.set(trip.routeId, rCount + 1);
          routeVehicleCounter.set(trip.routeId, (routeVehicleCounter.get(trip.routeId) ?? 0) + 1);

          const totalTripDur = Math.max(1, trip.endSec - trip.startSec);
          const progressRatio = Math.max(0, Math.min(1, (clockSec - trip.startSec) / totalTripDur));

          const destination = splitTermini(routeName).destination;

          vizagBuses.push({
            id: busId,
            fleetNumber,
            tripId: trip.tripId,
            routeId: trip.routeId,
            routeCode,
            routeName,
            routeColor,
            destination,
            dataSource: 'scheduled',
            snappedToRoute: true,
            driverName: 'APSRTC Scheduled Service',
            vehicleType: `${serviceType} · Scheduled, not live`,
            position: currentPos,
            heading,
            speedKmh,
            status: isBoarding ? 'boarding' : 'on_time',
            delayMinutes: 0,
            passengers: null,
            capacity: null,
            nextStopId: primaryStop?.stopId ?? toStopObj.id,
            nextStopName: primaryStop?.stopName ?? toStopObj.name,
            etaSeconds: primaryStop?.etaSeconds ?? Math.max(15, toSt.arrSec - clockSec),
            progressRatio,
            direction: 1,
            fixTimestampEpoch: nowEpoch,
            lastUpdated: checkedIso,
            speedHistory: nextHist,
            upcomingStops,
          });

          rawVizagVehicles.push({
            id: busId,
            label: fleetNumber,
            lat: currentPos.lat,
            lon: currentPos.lng,
            bearing: heading,
            speed_mps: Number((speedKmh / 3.6).toFixed(2)),
            route_id: trip.routeId,
            trip_id: trip.tripId,
            timestamp: nowEpoch,
            current_stop_sequence: toSt.seq,
            stop_id: toStopObj.id,
          });
        }
      }

      // Sort buses: matched routes with active ETAs first, then route code & registration
      vizagBuses.sort((a, b) => {
        const aMatched = a.routeId !== 'unmatched-apsrtc' ? 0 : 1;
        const bMatched = b.routeId !== 'unmatched-apsrtc' ? 0 : 1;
        if (aMatched !== bMatched) return aMatched - bMatched;
        return a.routeCode.localeCompare(b.routeCode) || a.fleetNumber.localeCompare(b.fleetNumber);
      });

      // Merge live active routes with all static local Visakhapatnam routes indexed from apsrtc.zip
      const allLocalRouteIds = new Set<string>();
      for (const rid of routeVehicleCounter.keys()) {
        if (rid !== 'unmatched-apsrtc') allLocalRouteIds.add(rid);
      }
      for (const staticRoute of this.staticLocalRoutes) {
        allLocalRouteIds.add(staticRoute.id);
      }

      const routes: TransitRoute[] = [];
      for (const routeId of allLocalRouteIds) {
        const count = routeVehicleCounter.get(routeId) ?? 0;
        const row = this.routesById.get(routeId);

        // Build full ordered stop list: static GTFS stops first, enriched with any live TripUpdate stops
        const mergedStopsMap = new Map<string, BusStop>();
        const staticStopIds = this.staticRouteStops.get(routeId) ?? [];
        for (const sid of staticStopIds) {
          const stopObj = this.vizagStopById.get(sid);
          if (stopObj && !mergedStopsMap.has(sid)) {
            mergedStopsMap.set(sid, { ...stopObj, pathIndex: mergedStopsMap.size });
          }
        }
        const liveStopsMap = routeStopCollector.get(routeId);
        if (liveStopsMap) {
          for (const [sid, stopObj] of liveStopsMap.entries()) {
            if (!mergedStopsMap.has(sid)) {
              mergedStopsMap.set(sid, { ...stopObj, pathIndex: mergedStopsMap.size });
            }
          }
        }

        const stops = Array.from(mergedStopsMap.values());
        const { origin, destination } = splitTermini(row?.longName || routeId);

        let distanceKm = 0;
        const path = stops.map((s) => s.position);
        for (let i = 0; i < path.length - 1; i += 1) {
          distanceKm += computeDistanceMeters(path[i], path[i + 1]) / 1000;
        }

        routes.push({
          id: routeId,
          code: row?.shortName || routeId.split('-')[0].toUpperCase(),
          name: row?.longName || routeId,
          origin,
          destination,
          serviceType: row ? extractServiceType(row.desc) : 'APSRTC Live Service',
          color: hashStringToColor(routeId),
          headwayMin: count > 0 ? Math.max(5, Math.round(60 / Math.max(1, count * 2))) : 30,
          distanceKm: Number(distanceKm.toFixed(1)),
          activeVehicleCount: count,
          path,
          stops,
        });
      }

      routes.sort(
        (a, b) => b.activeVehicleCount - a.activeVehicleCount || a.code.localeCompare(b.code)
      );

      // Derive live delay alerts directly from GTFS-Realtime TripUpdates (delay >= 15 min)
      const feedAlerts: ServiceAlert[] = [];
      const seenAlertRoutes = new Set<string>();
      for (const bus of vizagBuses) {
        if (bus.delayMinutes >= 15 && bus.routeId !== 'unmatched-apsrtc') {
          if (seenAlertRoutes.has(bus.routeId)) continue;
          seenAlertRoutes.add(bus.routeId);
          const alertId = `alert-rt-${bus.routeId}`;
          if (this.resolvedAlertIds.has(alertId)) continue;
          feedAlerts.push({
            id: alertId,
            routeId: bus.routeId,
            routeCode: bus.routeCode,
            busId: bus.id,
            severity: bus.delayMinutes >= 30 ? 'disruption' : 'delay',
            title: `${bus.fleetNumber} running +${bus.delayMinutes} min behind schedule`,
            detail: `Live APSRTC GTFS-RT reports Route ${bus.routeCode} (${bus.routeName}) approaching ${bus.nextStopName} with a ${bus.delayMinutes}-minute schedule delay.`,
            createdAt: bus.lastUpdated,
            active: true,
            source: 'live_feed',
          });
          if (feedAlerts.length >= 6) break;
        }
      }

      const activeManual = this.manualAlerts.filter(
        (a) => a.active && !this.resolvedAlertIds.has(a.id)
      );

      const totalFeedVehicles = usingIstSchedule
        ? vizagBuses.length
        : typeof statusJson.vehicles === 'number' && statusJson.vehicles > 0
          ? statusJson.vehicles
          : Math.max(allEntities.length, vizagBuses.length);

      const effectiveFeedTime = usingIstSchedule ? nowEpoch : feedTimeEpoch ?? nowEpoch;
      const effectiveFresh = !usingIstSchedule && vizagBuses.length > 0;
      const upstreamAgeSec =
        typeof statusJson.input_age_s === 'number' && Number.isFinite(statusJson.input_age_s)
          ? Math.max(0, Math.round(statusJson.input_age_s))
          : null;

      const feedError =
        usingIstSchedule && upstreamAgeSec !== null && upstreamAgeSec > 300
          ? `Live APSRTC GPS upstream is delayed (~${Math.round(upstreamAgeSec / 60)}m old); showing IST timetable.`
          : null;

      // Update self-monitoring telemetry using real upstream feed figures (never masked by schedule fallback)
      const upstreamFeedVehicles =
        typeof statusJson.vehicles === 'number' && statusJson.vehicles >= 0
          ? statusJson.vehicles
          : allEntities.length;
      const liveVizagList = usingIstSchedule ? [] : vizagBuses;
      const matchedLiveCount = liveVizagList.filter((b) => Boolean(b.tripId)).length;
      const matchedPct =
        liveVizagList.length > 0
          ? Math.round((matchedLiveCount / liveVizagList.length) * 1000) / 10
          : 0;
      const staleDroppedCounter =
        typeof statusJson.counters?.stale_vehicle_dropped === 'number'
          ? Math.max(0, statusJson.counters.stale_vehicle_dropped)
          : 0;

      this.hasCompletedInitialPoll = true;
      this.lastPollDroppedGpsPoints = rejectedJumpCount;
      if (staleDroppedCounter > 0 && rejectedJumpCount === 0) {
        // Keep upstream stale drop visibility separate from in-app anomaly drops in log line
        this.lastPollDroppedGpsPoints = staleDroppedCounter;
      }
      this.lastUpstreamFeedTimeEpoch = feedTimeEpoch;
      this.lastUpstreamAgeSec =
        upstreamAgeSec ?? (feedTimeEpoch !== null ? Math.max(0, nowEpoch - feedTimeEpoch) : null);
      this.lastUpstreamVehiclesInFeed = upstreamFeedVehicles;
      this.lastLiveVizagVehicles = liveVizagList.length;
      this.lastMatchedTripPct = matchedPct;
      if (feedError) {
        this.recordHealthError(feedError, checkedIso);
      } else if (liveVizagList.length === 0) {
        this.recordHealthError('No live APSRTC GPS vehicles found inside Visakhapatnam bounds.', checkedIso);
      } else if (vpResult.status === 'rejected') {
        const vpMsg =
          vpResult.reason instanceof Error ? vpResult.reason.message : 'Primary GTFS-RT fetch failed';
        this.recordHealthError(vpMsg, checkedIso);
      }

      const feed: FeedMeta = {
        provider: usingIstSchedule
          ? 'APSRTC Timetable (Scheduled, not live)'
          : 'Reclaim City APSRTC Live GPS',
        regionName: 'Visakhapatnam (Vizag)',
        feedTimeEpoch: effectiveFeedTime,
        newestFixEpoch: usingIstSchedule ? null : newestFixEpoch ?? nowEpoch,
        isFresh: effectiveFresh,
        isScheduledFallback: usingIstSchedule,
        isStaleFallback: false,
        rejectedJumpCount,
        freshnessWindowSec: 180,
        vizagVehicleCount: vizagBuses.length,
        totalFeedVehicles,
        matchedTripCount: usingIstSchedule
          ? vizagBuses.length
          : typeof statusJson.on_trip === 'number' && statusJson.on_trip > 0
            ? statusJson.on_trip
            : vizagBuses.filter((b) => b.tripId).length,
        localRouteCount: routes.length,
        localStopCount: this.vizagStops.length,
        pollIntervalMs: LIVE_CACHE_MS,
        lastCheckedIso: checkedIso,
        error: feedError,
      };

      this.lastLiveFetchedAtMs = nowMs;
      this.lastRawLiveResponse = {
        vehicles: rawVizagVehicles,
        trip_updates: normalizedTripUpdates,
        status: statusJson,
        feed_time: feedTimeEpoch,
        fetched_at: nowEpoch,
        vehicle_count_in_feed: totalFeedVehicles,
        vizag_vehicle_count: vizagBuses.length,
      };

      this.lastSnapshot = {
        buses: vizagBuses,
        routes,
        alerts: [...activeManual, ...feedAlerts],
        feed,
        simulation: {
          running: this.pollingEnabled,
          speedMultiplier: 1,
          tickIntervalMs: LIVE_CACHE_MS,
          serverTime: checkedIso,
          activeConnections: this.activeConnections,
        },
      };

      return this.lastSnapshot;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to reach APSRTC GTFS-RT feed';
      this.hasCompletedInitialPoll = true;
      this.lastLiveVizagVehicles = 0;
      this.lastMatchedTripPct = 0;
      this.recordHealthError(message, checkedIso);
      console.error('APSRTC live poll error (serving stale fallback):', message);
      this.lastSnapshot = {
        ...this.lastSnapshot,
        feed: {
          ...this.lastSnapshot.feed,
          isFresh: false,
          isStaleFallback: this.lastSnapshot.buses.length > 0,
          lastCheckedIso: checkedIso,
          error: message,
        },
        simulation: {
          ...this.lastSnapshot.simulation,
          serverTime: checkedIso,
        },
      };
      return this.lastSnapshot;
    }
  }
}

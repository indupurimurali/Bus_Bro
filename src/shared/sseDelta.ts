import type { BusTelemetry, FleetSnapshot, SpeedSample, UpcomingStopEta } from './types.ts';

export interface CompactUpcomingStop {
  stopId: string;
  stopName: string;
  stopCode?: string;
  etaSeconds: number;
  distanceMeters: number;
  position?: { lat: number; lng: number };
}

export interface CompactBusDelta {
  id: string;
  fleetNumber: string;
  tripId: string | null;
  routeId: string;
  routeCode: string;
  routeName: string;
  routeColor: string;
  driverName: string;
  vehicleType: string;
  position: { lat: number; lng: number };
  heading: number;
  speedKmh: number | null;
  status: BusTelemetry['status'];
  delayMinutes: number;
  passengers: number | null;
  capacity: number | null;
  nextStopId: string;
  nextStopName: string;
  etaSeconds: number | null;
  progressRatio: number;
  direction: 1 | -1;
  destination?: string;
  dataSource?: 'live' | 'scheduled';
  snappedToRoute?: boolean;
  fixTimestampEpoch: number | null;
  lastUpdated: string;
  /** Latest speed sample only; client appends onto its rolling history. */
  lastSpeed?: SpeedSample;
  upcomingStops: CompactUpcomingStop[];
}

export interface CompactFleetDelta {
  compact: true;
  buses: CompactBusDelta[];
  alerts: FleetSnapshot['alerts'];
  feed: FleetSnapshot['feed'];
  simulation: FleetSnapshot['simulation'];
  routeActiveCounts: Record<string, number>;
}

const MAX_DELTA_UPCOMING_STOPS = 8;
const MAX_CLIENT_SPEED_HISTORY = 10;

function roundCoord(value: number): number {
  return Math.round(value * 100_000) / 100_000;
}

function roundRatio(value: number): number {
  return Math.round(value * 1_000) / 1_000;
}

/**
 * Compacts a BusTelemetry record for SSE fleet_delta broadcasts:
 * - Rounds coordinates to 5 decimal places (~1.1 m precision)
 * - Rounds heading to integer degrees and progressRatio to 3 decimals
 * - Sends only the newest speedHistory sample (client merges rolling history)
 * - Caps upcomingStops to the next 8 stops and omits redundant stopCode
 */
export function compactBusForSseDelta(bus: BusTelemetry): CompactBusDelta {
  const latestSpeed =
    Array.isArray(bus.speedHistory) && bus.speedHistory.length > 0
      ? bus.speedHistory[bus.speedHistory.length - 1]
      : undefined;

  const compactStops: CompactUpcomingStop[] = (bus.upcomingStops ?? [])
    .slice(0, MAX_DELTA_UPCOMING_STOPS)
    .map((u) => {
      const entry: CompactUpcomingStop = {
        stopId: u.stopId,
        stopName: u.stopName,
        etaSeconds: Math.round(u.etaSeconds),
        distanceMeters: Math.round(u.distanceMeters),
      };
      if (u.stopCode && u.stopCode !== u.stopId) {
        entry.stopCode = u.stopCode;
      }
      if (u.position) {
        entry.position = {
          lat: roundCoord(u.position.lat),
          lng: roundCoord(u.position.lng),
        };
      }
      return entry;
    });

  return {
    id: bus.id,
    fleetNumber: bus.fleetNumber,
    tripId: bus.tripId,
    routeId: bus.routeId,
    routeCode: bus.routeCode,
    routeName: bus.routeName,
    routeColor: bus.routeColor,
    driverName: bus.driverName,
    vehicleType: bus.vehicleType,
    position: {
      lat: roundCoord(bus.position.lat),
      lng: roundCoord(bus.position.lng),
    },
    heading: Math.round(bus.heading),
    speedKmh: bus.speedKmh !== null ? Math.round(bus.speedKmh) : null,
    status: bus.status,
    delayMinutes: bus.delayMinutes,
    passengers: bus.passengers,
    capacity: bus.capacity,
    nextStopId: bus.nextStopId,
    nextStopName: bus.nextStopName,
    etaSeconds: bus.etaSeconds !== null ? Math.round(bus.etaSeconds) : null,
    progressRatio: roundRatio(bus.progressRatio),
    direction: bus.direction,
    ...(bus.destination !== undefined ? { destination: bus.destination } : {}),
    ...(bus.dataSource !== undefined ? { dataSource: bus.dataSource } : {}),
    ...(bus.snappedToRoute !== undefined ? { snappedToRoute: bus.snappedToRoute } : {}),
    fixTimestampEpoch: bus.fixTimestampEpoch,
    lastUpdated: bus.lastUpdated,
    ...(latestSpeed ? { lastSpeed: { timestamp: latestSpeed.timestamp, speedKmh: Math.round(latestSpeed.speedKmh) } } : {}),
    upcomingStops: compactStops,
  };
}

/**
 * Builds a complete compact SSE fleet_delta payload from a FleetSnapshot.
 */
export function buildCompactFleetDelta(snapshot: FleetSnapshot): CompactFleetDelta {
  const routeActiveCounts: Record<string, number> = {};
  for (const r of snapshot.routes) {
    if (r.activeVehicleCount > 0) {
      routeActiveCounts[r.id] = r.activeVehicleCount;
    }
  }
  return {
    compact: true,
    buses: snapshot.buses.map(compactBusForSseDelta),
    alerts: snapshot.alerts,
    feed: snapshot.feed,
    simulation: snapshot.simulation,
    routeActiveCounts,
  };
}

/**
 * Expands a CompactBusDelta back into a full BusTelemetry while preserving the
 * client's rolling speedHistory chart buffer.
 */
export function hydrateCompactBusDelta(
  compact: CompactBusDelta,
  previousBus?: BusTelemetry
): BusTelemetry {
  const prevHistory = previousBus?.speedHistory ?? [];
  let nextHistory: SpeedSample[] = prevHistory;

  if (compact.lastSpeed) {
    const lastPrev = prevHistory[prevHistory.length - 1];
    if (!lastPrev || lastPrev.timestamp !== compact.lastSpeed.timestamp) {
      nextHistory = [...prevHistory, compact.lastSpeed].slice(-MAX_CLIENT_SPEED_HISTORY);
    }
  }

  const upcomingStops: UpcomingStopEta[] = (compact.upcomingStops ?? []).map((u) => ({
    stopId: u.stopId,
    stopName: u.stopName,
    stopCode: u.stopCode ?? u.stopId,
    etaSeconds: u.etaSeconds,
    distanceMeters: u.distanceMeters,
    ...(u.position ? { position: u.position } : {}),
  }));

  return {
    id: compact.id,
    fleetNumber: compact.fleetNumber,
    tripId: compact.tripId,
    routeId: compact.routeId,
    routeCode: compact.routeCode,
    routeName: compact.routeName,
    routeColor: compact.routeColor,
    driverName: compact.driverName,
    vehicleType: compact.vehicleType,
    position: compact.position,
    heading: compact.heading,
    speedKmh: compact.speedKmh,
    status: compact.status,
    delayMinutes: compact.delayMinutes,
    passengers: compact.passengers,
    capacity: compact.capacity,
    nextStopId: compact.nextStopId,
    nextStopName: compact.nextStopName,
    etaSeconds: compact.etaSeconds,
    progressRatio: compact.progressRatio,
    direction: compact.direction,
    ...(compact.destination !== undefined ? { destination: compact.destination } : {}),
    ...(compact.dataSource !== undefined ? { dataSource: compact.dataSource } : {}),
    ...(compact.snappedToRoute !== undefined ? { snappedToRoute: compact.snappedToRoute } : {}),
    fixTimestampEpoch: compact.fixTimestampEpoch,
    lastUpdated: compact.lastUpdated,
    speedHistory: nextHistory,
    upcomingStops,
  };
}

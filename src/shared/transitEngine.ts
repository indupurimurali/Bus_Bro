import type { LatLng } from './types.ts';

/**
 * Great-circle Haversine distance between two WGS-84 coordinates, in meters.
 */
export function computeDistanceMeters(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/**
 * Initial forward azimuth (bearing) from `from` to `to`, in degrees [0, 360).
 */
export function computeBearing(from: LatLng, to: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const toDeg = (rad: number) => (rad * 180) / Math.PI;
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export const MAX_IMPLIED_SPEED_KMH = 120;
export const MAX_SHORT_WINDOW_JUMP_METERS = 2500;
export const SHORT_WINDOW_SECONDS = 60;

export type SpeedAnomalyReason = 'implied_speed_exceeded' | 'teleport_jump' | null;

export interface SpeedAnomalyResult {
  isAnomaly: boolean;
  reason: SpeedAnomalyReason;
  distanceMeters: number;
  dtSec: number;
  impliedSpeedKmh: number;
}

/**
 * Evaluates consecutive GPS fixes for physically implausible bus motion:
 * - Implied speed exceeding `maxImpliedSpeedKmh` (default 120 km/h)
 * - Short-window teleport jump exceeding `maxShortWindowJumpMeters` within `shortWindowSeconds`
 */
export function detectSpeedTelemetryAnomaly(
  prevPos: LatLng,
  prevEpochSec: number,
  nextPos: LatLng,
  nextEpochSec: number,
  options?: {
    maxImpliedSpeedKmh?: number;
    maxShortWindowJumpMeters?: number;
    shortWindowSeconds?: number;
  }
): SpeedAnomalyResult {
  const maxImplied = options?.maxImpliedSpeedKmh ?? MAX_IMPLIED_SPEED_KMH;
  const maxJumpM = options?.maxShortWindowJumpMeters ?? MAX_SHORT_WINDOW_JUMP_METERS;
  const shortWinS = options?.shortWindowSeconds ?? SHORT_WINDOW_SECONDS;

  const distanceMeters = computeDistanceMeters(prevPos, nextPos);
  const dtSec = Math.max(1, Math.abs(nextEpochSec - prevEpochSec));
  const impliedSpeedKmh = (distanceMeters / dtSec) * 3.6;

  if (distanceMeters > maxJumpM && dtSec < shortWinS) {
    return {
      isAnomaly: true,
      reason: 'teleport_jump',
      distanceMeters,
      dtSec,
      impliedSpeedKmh,
    };
  }

  if (impliedSpeedKmh > maxImplied) {
    return {
      isAnomaly: true,
      reason: 'implied_speed_exceeded',
      distanceMeters,
      dtSec,
      impliedSpeedKmh,
    };
  }

  return {
    isAnomaly: false,
    reason: null,
    distanceMeters,
    dtSec,
    impliedSpeedKmh,
  };
}

/**
 * Checks whether a reported speedometer reading (km/h) is physically invalid/anomalous.
 * `null` or `undefined` means speed was not reported by the tracker and is not treated as an anomaly.
 */
export function isReportedSpeedAnomalous(
  speedKmh: number | null | undefined,
  maxSpeedKmh = MAX_IMPLIED_SPEED_KMH
): boolean {
  if (speedKmh === null || speedKmh === undefined) return false;
  if (!Number.isFinite(speedKmh)) return true;
  return speedKmh < 0 || speedKmh > maxSpeedKmh;
}

export type LeaveNowStatus = 'wait' | 'leave_now' | 'tight';

export interface LeaveNowGuidance {
  status: LeaveNowStatus;
  walkMinutes: number;
  etaMinutes: number;
  bufferMinutes: number;
}

const URBAN_WALK_METERS_PER_MIN = 75; // ~4.5 km/h
const MAX_WALKABLE_DISTANCE_M = 5_000;

/**
 * Compares walking time from the commuter's current position to the boarding stop
 * against the soonest bus arrival ETA to advise when to start walking.
 */
export function computeLeaveNowGuidance(
  walkDistanceMeters: number,
  nextBusEtaSeconds: number | null | undefined
): LeaveNowGuidance | null {
  if (
    !Number.isFinite(walkDistanceMeters) ||
    walkDistanceMeters < 0 ||
    walkDistanceMeters > MAX_WALKABLE_DISTANCE_M ||
    typeof nextBusEtaSeconds !== 'number' ||
    !Number.isFinite(nextBusEtaSeconds) ||
    nextBusEtaSeconds < 0
  ) {
    return null;
  }

  const walkMinutes = Math.max(0, Math.ceil(walkDistanceMeters / URBAN_WALK_METERS_PER_MIN));
  const etaMinutes = Math.max(0, Math.round(nextBusEtaSeconds / 60));
  const bufferMinutes = etaMinutes - walkMinutes;

  const status: LeaveNowStatus =
    bufferMinutes > 2 ? 'wait' : bufferMinutes >= 0 ? 'leave_now' : 'tight';

  return {
    status,
    walkMinutes,
    etaMinutes,
    bufferMinutes,
  };
}

export type DropOffLeadStops = 0 | 1 | 2;
export type DropOffStage = 'heads_up' | 'next' | 'arriving' | null;

/**
 * Determines which drop-off destination alarm stage (if any) should fire
 * based on remaining stop index, ETA minutes, and user-chosen lead time (0, 1, or 2 stops).
 */
export function computeDropOffStage(
  stopOffset: number,
  etaMinFromStart: number,
  leadStops: DropOffLeadStops = 2
): DropOffStage {
  if (!Number.isFinite(stopOffset) || stopOffset < 0) return null;
  if (!Number.isFinite(etaMinFromStart)) return null;

  if (stopOffset === 0 && etaMinFromStart <= 1) {
    return 'arriving';
  }
  if (leadStops >= 1 && (stopOffset <= 1 || etaMinFromStart <= 3)) {
    return 'next';
  }
  if (leadStops >= 2 && stopOffset === 2) {
    return 'heads_up';
  }
  return null;
}

import type {
  BusTelemetry,
  CorridorHealthStatus,
  RouteIntelligence,
  TransitIntelligenceReport,
  TransitRoute,
} from './types.ts';

const BUNCHING_THRESHOLD_METERS = 550;
const EARTH_RADIUS_METERS = 6_371_000;

function haversineMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return Math.round(EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s)));
}

function estimateObservedHeadwayMin(
  route: TransitRoute,
  routeBuses: BusTelemetry[],
  avgSpeedKmh: number | null
): number | null {
  if (routeBuses.length < 2) return null;

  const speedKmh = avgSpeedKmh && avgSpeedKmh >= 6 ? avgSpeedKmh : 20;
  const distanceKm = route.distanceKm > 1 ? route.distanceKm : 12;
  const estTripDurationMin = Math.max(12, Math.min(150, (distanceKm / speedKmh) * 60));

  const gapsMin: number[] = [];
  for (const dir of [1, -1] as const) {
    const progress = routeBuses
      .filter((b) => b.direction === dir && Number.isFinite(b.progressRatio))
      .map((b) => Math.max(0, Math.min(1, b.progressRatio)))
      .sort((a, b) => a - b);

    if (progress.length < 2) continue;
    for (let i = 1; i < progress.length; i += 1) {
      const gapRatio = progress[i] - progress[i - 1];
      const gapMin = gapRatio * estTripDurationMin;
      if (Number.isFinite(gapMin) && gapMin >= 0) {
        gapsMin.push(gapMin);
      }
    }
  }

  if (gapsMin.length === 0) return null;
  const mean = gapsMin.reduce((sum, v) => sum + v, 0) / gapsMin.length;
  return Math.max(1, Math.round(mean));
}

function countBunchingPairs(routeBuses: BusTelemetry[]): number {
  let pairs = 0;
  for (const dir of [1, -1] as const) {
    const group = routeBuses.filter((b) => b.direction === dir);
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const a = group[i];
        const b = group[j];
        if (
          !Number.isFinite(a.position?.lat) ||
          !Number.isFinite(a.position?.lng) ||
          !Number.isFinite(b.position?.lat) ||
          !Number.isFinite(b.position?.lng)
        ) {
          continue;
        }
        if (haversineMeters(a.position, b.position) <= BUNCHING_THRESHOLD_METERS) {
          pairs += 1;
        }
      }
    }
  }
  return pairs;
}

/**
 * Pure, side-effect-free live transit intelligence engine computing per-corridor
 * reliability scores, observed headways, and same-direction bunching counts.
 * Shared cleanly between server (/api/intelligence) and client fallback UI.
 */
export function computeTransitIntelligence(
  routes: TransitRoute[],
  buses: BusTelemetry[]
): TransitIntelligenceReport {
  const busesByRouteId = new Map<string, BusTelemetry[]>();
  for (const bus of buses) {
    const list = busesByRouteId.get(bus.routeId);
    if (list) list.push(bus);
    else busesByRouteId.set(bus.routeId, [bus]);
  }

  const corridors: RouteIntelligence[] = [];
  let smoothCorridors = 0;
  let bunchedCorridors = 0;
  let delayedCorridors = 0;
  let sparseCorridors = 0;
  let totalBunchingPairs = 0;

  for (const route of routes) {
    const routeBuses = busesByRouteId.get(route.id) ?? [];
    if (routeBuses.length === 0) continue;

    const liveBuses = routeBuses.filter((b) => b.dataSource === 'live');
    const delayedBuses = routeBuses.filter(
      (b) => (Number.isFinite(b.delayMinutes) && b.delayMinutes >= 5) || b.status === 'delayed'
    );
    const speedSamples = routeBuses
      .map((b) => b.speedKmh)
      .filter((s): s is number => typeof s === 'number' && Number.isFinite(s) && s > 0);
    const avgSpeedKmh =
      speedSamples.length > 0
        ? Math.round(speedSamples.reduce((sum, v) => sum + v, 0) / speedSamples.length)
        : null;

    const avgDelayMin =
      routeBuses.length > 0
        ? Math.round(
            (routeBuses.reduce(
              (sum, b) => sum + (Number.isFinite(b.delayMinutes) ? Math.max(0, b.delayMinutes) : 0),
              0
            ) /
              routeBuses.length) *
              10
          ) / 10
        : 0;

    const scheduledHeadwayMin =
      Number.isFinite(route.headwayMin) && route.headwayMin > 0 ? Math.round(route.headwayMin) : 15;
    const observedHeadwayMin = estimateObservedHeadwayMin(route, routeBuses, avgSpeedKmh);
    const headwayRatio =
      observedHeadwayMin !== null
        ? Math.round((observedHeadwayMin / scheduledHeadwayMin) * 100) / 100
        : null;

    const bunchingPairs = countBunchingPairs(routeBuses);
    totalBunchingPairs += bunchingPairs;

    const delayShare = delayedBuses.length / routeBuses.length;
    const delayPenalty = delayShare * 36;
    const bunchingPenalty = Math.min(28, bunchingPairs * 14);
    const headwayPenalty =
      headwayRatio !== null && headwayRatio > 1.35
        ? Math.min(20, (headwayRatio - 1.35) * 22)
        : 0;
    const liveBonus = liveBuses.length > 0 ? 4 : -6;
    const reliabilityScore = Math.max(
      12,
      Math.min(100, Math.round(96 - delayPenalty - bunchingPenalty - headwayPenalty + liveBonus))
    );

    let status: CorridorHealthStatus = 'smooth';
    if (bunchingPairs > 0) {
      status = 'bunched';
      bunchedCorridors += 1;
    } else if (delayShare >= 0.4 || avgDelayMin >= 5) {
      status = 'delayed';
      delayedCorridors += 1;
    } else if (routeBuses.length === 1 && liveBuses.length === 0) {
      status = 'sparse';
      sparseCorridors += 1;
    } else if (headwayRatio !== null && headwayRatio >= 1.6) {
      status = 'sparse';
      sparseCorridors += 1;
    } else {
      smoothCorridors += 1;
    }

    const sampleBus =
      liveBuses[0] ?? routeBuses.find((b) => b.upcomingStops.length > 0) ?? routeBuses[0] ?? null;

    corridors.push({
      routeId: route.id,
      routeCode: route.code,
      routeName: route.name,
      serviceType: route.serviceType,
      color: route.color,
      activeBuses: routeBuses.length,
      liveBuses: liveBuses.length,
      delayedBuses: delayedBuses.length,
      scheduledHeadwayMin,
      observedHeadwayMin,
      headwayRatio,
      bunchingPairs,
      avgDelayMin,
      avgSpeedKmh,
      reliabilityScore,
      status,
      sampleBusId: sampleBus?.id ?? null,
    });
  }

  const severityRank: Record<CorridorHealthStatus, number> = {
    bunched: 0,
    delayed: 1,
    sparse: 2,
    smooth: 3,
  };
  corridors.sort(
    (a, b) =>
      severityRank[a.status] - severityRank[b.status] ||
      a.reliabilityScore - b.reliabilityScore ||
      b.activeBuses - a.activeBuses
  );

  const avgReliabilityScore =
    corridors.length > 0
      ? Math.round(corridors.reduce((sum, c) => sum + c.reliabilityScore, 0) / corridors.length)
      : 0;

  return {
    computedAt: new Date().toISOString(),
    totalActiveRoutes: corridors.length,
    avgReliabilityScore,
    smoothCorridors,
    bunchedCorridors,
    delayedCorridors,
    sparseCorridors,
    totalBunchingPairs,
    corridors,
  };
}

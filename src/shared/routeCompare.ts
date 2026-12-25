import { estimateVizagBusFare } from './fareEstimator.ts';
import { computeRouteInsights } from './insights.ts';
import { computeTransitIntelligence } from './transitIntelligence.ts';
import type {
  BusTelemetry,
  CorridorHealthStatus,
  CrowdReport,
  LatLng,
  TransitRoute,
} from './types.ts';

export const ROUTE_COMPARE_COLORS = {
  a: '#DC2626',
  b: '#0284C7',
} as const;

export interface SharedCompareStop {
  id: string;
  name: string;
  code: string;
  position: LatLng;
}

export interface RouteComparisonMetrics {
  route: TransitRoute;
  activeBuses: number;
  liveBuses: number;
  delayedBuses: number;
  onTimePct: number;
  avgSpeedKmh: number | null;
  avgDelayMin: number;
  nextEtaSec: number | null;
  headwayMin: number;
  distanceKm: number;
  stopCount: number;
  fareOrdinary: number;
  fareMetroExpress: number;
  fareAc: number;
  reliabilityScore: number;
  status: CorridorHealthStatus;
}

export type CompareWinner = 'a' | 'b' | 'tie';

export interface RouteComparisonSummary {
  a: RouteComparisonMetrics;
  b: RouteComparisonMetrics;
  sharedStops: SharedCompareStop[];
  winner: {
    fasterEta: CompareWinner;
    moreLiveBuses: CompareWinner;
    moreReliable: CompareWinner;
    higherSpeed: CompareWinner;
    lowerDelay: CompareWinner;
    shorterDistance: CompareWinner;
  };
}

function normalizeStopKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildMetricsForRoute(
  route: TransitRoute,
  buses: BusTelemetry[],
  crowdReportsByBusId: Record<string, CrowdReport> = {}
): RouteComparisonMetrics {
  const routeBuses = buses.filter((b) => b.routeId === route.id);
  const liveBuses = routeBuses.filter((b) => b.dataSource === 'live').length;
  const delayedBuses = routeBuses.filter(
    (b) => b.status === 'delayed' || b.status === 'alert' || b.delayMinutes >= 5
  ).length;
  const speeds = routeBuses
    .map((b) => b.speedKmh)
    .filter((s): s is number => typeof s === 'number' && Number.isFinite(s) && s >= 0);
  const avgSpeedKmh =
    speeds.length > 0
      ? Math.round(speeds.reduce((sum, s) => sum + s, 0) / speeds.length)
      : null;
  const avgDelayMin =
    routeBuses.length > 0
      ? Math.round(
          (routeBuses.reduce((sum, b) => sum + Math.max(0, b.delayMinutes), 0) /
            routeBuses.length) *
            10
        ) / 10
      : 0;
  const etas = routeBuses
    .map((b) => b.etaSeconds)
    .filter((e): e is number => typeof e === 'number' && Number.isFinite(e) && e >= 0);
  const nextEtaSec = etas.length > 0 ? Math.min(...etas) : null;

  const fare = estimateVizagBusFare(route.distanceKm);
  const insights = computeRouteInsights(route, routeBuses, crowdReportsByBusId);
  const intelReport = computeTransitIntelligence([route], routeBuses);
  const corridorIntel = intelReport.corridors[0];

  return {
    route,
    activeBuses: routeBuses.length,
    liveBuses,
    delayedBuses,
    onTimePct: insights.onTimePct,
    avgSpeedKmh,
    avgDelayMin,
    nextEtaSec,
    headwayMin: route.headwayMin,
    distanceKm: route.distanceKm,
    stopCount: route.stops.length,
    fareOrdinary: fare.ordinary,
    fareMetroExpress: fare.metroExpress,
    fareAc: fare.ac,
    reliabilityScore: corridorIntel?.reliabilityScore ?? (routeBuses.length > 0 ? 75 : 50),
    status: corridorIntel?.status ?? (routeBuses.length > 0 ? 'smooth' : 'sparse'),
  };
}

function pickLowerWinner(a: number | null, b: number | null): CompareWinner {
  if (a === null && b === null) return 'tie';
  if (a === null) return 'b';
  if (b === null) return 'a';
  if (a < b) return 'a';
  if (b < a) return 'b';
  return 'tie';
}

function pickHigherWinner(a: number | null, b: number | null): CompareWinner {
  if (a === null && b === null) return 'tie';
  if (a === null) return 'b';
  if (b === null) return 'a';
  if (a > b) return 'a';
  if (b > a) return 'b';
  return 'tie';
}

export function findSharedStopsBetweenRoutes(
  routeA: TransitRoute,
  routeB: TransitRoute
): SharedCompareStop[] {
  const bIds = new Set(routeB.stops.map((s) => s.id.toLowerCase()));
  const bNames = new Set(routeB.stops.map((s) => normalizeStopKey(s.name)).filter(Boolean));
  const seen = new Set<string>();
  const shared: SharedCompareStop[] = [];

  for (const stop of routeA.stops) {
    const idKey = stop.id.toLowerCase();
    const nameKey = normalizeStopKey(stop.name);
    if ((bIds.has(idKey) || (nameKey && bNames.has(nameKey))) && !seen.has(nameKey || idKey)) {
      seen.add(nameKey || idKey);
      shared.push({
        id: stop.id,
        name: stop.name,
        code: stop.code,
        position: stop.position,
      });
    }
  }

  return shared;
}

export function computeRouteComparison(
  routeA: TransitRoute,
  routeB: TransitRoute,
  buses: BusTelemetry[],
  crowdReportsByBusId: Record<string, CrowdReport> = {}
): RouteComparisonSummary {
  const a = buildMetricsForRoute(routeA, buses, crowdReportsByBusId);
  const b = buildMetricsForRoute(routeB, buses, crowdReportsByBusId);
  const sharedStops = findSharedStopsBetweenRoutes(routeA, routeB);

  return {
    a,
    b,
    sharedStops,
    winner: {
      fasterEta: pickLowerWinner(a.nextEtaSec, b.nextEtaSec),
      moreLiveBuses:
        a.liveBuses > 0 || b.liveBuses > 0
          ? pickHigherWinner(a.liveBuses, b.liveBuses)
          : pickHigherWinner(a.activeBuses, b.activeBuses),
      moreReliable: pickHigherWinner(a.reliabilityScore, b.reliabilityScore),
      higherSpeed: pickHigherWinner(a.avgSpeedKmh, b.avgSpeedKmh),
      lowerDelay: pickLowerWinner(
        a.activeBuses > 0 ? a.avgDelayMin : null,
        b.activeBuses > 0 ? b.avgDelayMin : null
      ),
      shorterDistance: pickLowerWinner(
        a.distanceKm > 0 ? a.distanceKm : null,
        b.distanceKm > 0 ? b.distanceKm : null
      ),
    },
  };
}

export function buildRoutePolylinePoints(
  route: TransitRoute,
  routeBuses: BusTelemetry[] = []
): [number, number][] {
  if (route.path.length >= 2) {
    return route.path.map((p) => [p.lat, p.lng]);
  }
  if (route.stops.length >= 2) {
    return route.stops.map((s) => [s.position.lat, s.position.lng]);
  }
  if (routeBuses.length > 0) {
    const first = routeBuses[0];
    const pts: [number, number][] = [[first.position.lat, first.position.lng]];
    for (const u of first.upcomingStops) {
      if (u.position) pts.push([u.position.lat, u.position.lng]);
    }
    return pts;
  }
  return [];
}

/**
 * Picks two strong active routes sharing stops (when available) as a smart default comparison.
 */
export function pickDefaultComparePair(
  routes: TransitRoute[],
  buses: BusTelemetry[]
): [string | null, string | null] {
  if (routes.length === 0) return [null, null];
  if (routes.length === 1) return [routes[0].id, null];

  const liveCounts = new Map<string, number>();
  for (const bus of buses) {
    liveCounts.set(bus.routeId, (liveCounts.get(bus.routeId) ?? 0) + 1);
  }

  const ranked = [...routes].sort((x, y) => {
    const cx = liveCounts.get(x.id) ?? x.activeVehicleCount;
    const cy = liveCounts.get(y.id) ?? y.activeVehicleCount;
    return cy - cx;
  });

  const first = ranked[0];
  const candidates = ranked.slice(1, 20);
  let bestSecond = candidates[0] ?? ranked[1];
  let bestOverlap = -1;

  for (const candidate of candidates) {
    const overlap = findSharedStopsBetweenRoutes(first, candidate).length;
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      bestSecond = candidate;
    }
  }

  return [first.id, bestSecond.id];
}

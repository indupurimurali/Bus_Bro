import type { BusTelemetry, CrowdReport, TransitRoute } from './types.ts';

export interface RouteInsights {
  onTimePct: number;
  avgSpeedKmh: number | null;
  peakWindow: string;
  peakCrowdLabelEn: string;
  peakCrowdLabelTe: string;
  delayedCount: number;
  liveCount: number;
}

/**
 * Computes indicative corridor reliability and peak crowding insights from live fleet telemetry,
 * crowd reports, and route characteristics.
 */
export function computeRouteInsights(
  route: TransitRoute,
  routeBuses: BusTelemetry[],
  crowdReportsByBusId: Record<string, CrowdReport> = {}
): RouteInsights {
  const liveBuses = routeBuses.filter((b) => b.dataSource === 'live');
  const delayedCount = routeBuses.filter((b) => b.delayMinutes >= 5 || b.status === 'delayed').length;
  const speedSamples = routeBuses
    .map((b) => b.speedKmh)
    .filter((s): s is number => s !== null && s > 0);
  const avgSpeedKmh =
    speedSamples.length > 0
      ? Math.round(speedSamples.reduce((a, b) => a + b, 0) / speedSamples.length)
      : null;

  // Compute deterministic baseline reliability adjusted by current live delays
  let seed = 0;
  for (let i = 0; i < route.code.length; i += 1) {
    seed += route.code.charCodeAt(i);
  }
  const basePct = 82 + (seed % 13); // 82% - 94%
  const penalty =
    routeBuses.length > 0 ? Math.round((delayedCount / routeBuses.length) * 18) : 0;
  const onTimePct = Math.max(58, Math.min(98, basePct - penalty));

  // Derive peak crowd signal from live crowd reports if available
  const levels = routeBuses
    .map((b) => crowdReportsByBusId[b.id]?.level)
    .filter((l): l is 'seats' | 'standing' | 'full' => Boolean(l));

  let peakCrowdLabelEn = 'Moderate (8–10 AM, 5–7 PM)';
  let peakCrowdLabelTe = 'మధ్యస్థ రద్దీ (8–10 AM, 5–7 PM)';
  if (levels.includes('full')) {
    peakCrowdLabelEn = 'High right now (Full reported)';
    peakCrowdLabelTe = 'ప్రస్తుతం ఎక్కువ రద్దీ (నిండింది)';
  } else if (levels.includes('standing')) {
    peakCrowdLabelEn = 'Busy right now (Standing)';
    peakCrowdLabelTe = 'ప్రస్తుతం రద్దీ (నిలబడి ప్రయాణం)';
  } else if (levels.length > 0 && levels.every((l) => l === 'seats')) {
    peakCrowdLabelEn = 'Light right now (Seats free)';
    peakCrowdLabelTe = 'ప్రస్తుతం తక్కువ రద్దీ (సీట్లు ఉన్నాయి)';
  } else if (route.distanceKm > 20 || route.serviceType.toLowerCase().includes('metro')) {
    peakCrowdLabelEn = 'Heavy 8–10 AM & 5–8 PM';
    peakCrowdLabelTe = 'ఎక్కువ రద్దీ: 8–10 AM, 5–8 PM';
  }

  const peakWindow =
    route.serviceType.toLowerCase().includes('ac')
      ? '8:30–10:30 AM · 5:30–7:30 PM'
      : '7:30–10:00 AM · 4:30–7:30 PM';

  return {
    onTimePct,
    avgSpeedKmh,
    peakWindow,
    peakCrowdLabelEn,
    peakCrowdLabelTe,
    delayedCount,
    liveCount: liveBuses.length,
  };
}

export interface BunchingAlert {
  routeId: string;
  routeCode: string;
  routeName: string;
  busIds: string[];
  fleetNumbers: string[];
  distanceMeters: number;
  nearStopName: string;
}

function haversineMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return Math.round(R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s)));
}

/**
 * Detects real-time bus bunching: 2+ buses on the same route heading in the same direction
 * within 550m of one another.
 */
export function computeBunchingAlerts(
  routes: TransitRoute[],
  buses: BusTelemetry[]
): BunchingAlert[] {
  const routeById = new Map(routes.map((r) => [r.id, r]));
  const grouped = new Map<string, BusTelemetry[]>();

  for (const bus of buses) {
    const key = `${bus.routeId}:${bus.direction}`;
    const list = grouped.get(key);
    if (list) list.push(bus);
    else grouped.set(key, [bus]);
  }

  const alerts: BunchingAlert[] = [];
  const seenRoutes = new Set<string>();

  for (const group of grouped.values()) {
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const a = group[i];
        const b = group[j];
        const dist = haversineMeters(a.position, b.position);
        if (dist <= 550) {
          if (seenRoutes.has(a.routeId)) continue;
          seenRoutes.add(a.routeId);
          const route = routeById.get(a.routeId);
          alerts.push({
            routeId: a.routeId,
            routeCode: a.routeCode,
            routeName: route?.name ?? a.routeName,
            busIds: [a.id, b.id],
            fleetNumbers: [a.fleetNumber, b.fleetNumber],
            distanceMeters: dist,
            nearStopName: a.nextStopName || b.nextStopName || 'corridor',
          });
        }
      }
    }
  }

  alerts.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return alerts.slice(0, 6);
}

export interface MultiLegTransferOption {
  id: string;
  firstRoute: TransitRoute;
  secondRoute: TransitRoute;
  alightStopName: string;
  boardStopName: string;
  walkTransferMeters: number;
  stopsLeg1: number;
  stopsLeg2: number;
  totalStops: number;
  estTotalMin: number;
  estWaitMin: number;
  estFareInr: number;
}

/**
 * Finds ranked 1-transfer journey options between two stop names, allowing either same-stop
 * transfer or a short walk (<= 350m) between nearby transfer stops.
 */
export function findMultiLegTransfers(
  fromStopName: string,
  toStopName: string,
  routes: TransitRoute[],
  buses: BusTelemetry[] = []
): MultiLegTransferOption[] {
  const fromNorm = fromStopName.trim().toLowerCase();
  const toNorm = toStopName.trim().toLowerCase();
  if (!fromNorm || !toNorm || fromNorm === toNorm) return [];

  const leg1Candidates: Array<{ route: TransitRoute; fromIdx: number }> = [];
  const leg2Candidates: Array<{ route: TransitRoute; toIdx: number }> = [];

  for (const r of routes) {
    const fIdx = r.stops.findIndex((s) => s.name.toLowerCase() === fromNorm);
    if (fIdx >= 0 && fIdx < r.stops.length - 1) leg1Candidates.push({ route: r, fromIdx: fIdx });
    const tIdx = r.stops.findIndex((s) => s.name.toLowerCase() === toNorm);
    if (tIdx > 0) leg2Candidates.push({ route: r, toIdx: tIdx });
  }

  const results: MultiLegTransferOption[] = [];
  const seenPairs = new Set<string>();

  for (const l1 of leg1Candidates.slice(0, 12)) {
    for (const l2 of leg2Candidates.slice(0, 12)) {
      if (l1.route.id === l2.route.id) continue;
      const pairKey = `${l1.route.id}->${l2.route.id}`;
      if (seenPairs.has(pairKey)) continue;

      let best: {
        alightIdx: number;
        boardIdx: number;
        walkMeters: number;
      } | null = null;

      for (let i = l1.fromIdx + 1; i < l1.route.stops.length; i += 1) {
        const s1 = l1.route.stops[i];
        const s1Name = s1.name.toLowerCase();
        for (let j = 0; j < l2.toIdx; j += 1) {
          const s2 = l2.route.stops[j];
          const sameName = s1Name === s2.name.toLowerCase();
          const walkMeters = sameName ? 0 : haversineMeters(s1.position, s2.position);
          if (!sameName && walkMeters > 350) continue;

          if (
            !best ||
            walkMeters < best.walkMeters ||
            (walkMeters === best.walkMeters &&
              i - l1.fromIdx + (l2.toIdx - j) <
                best.alightIdx - l1.fromIdx + (l2.toIdx - best.boardIdx))
          ) {
            best = { alightIdx: i, boardIdx: j, walkMeters };
          }
          if (sameName) break;
        }
        if (best && best.walkMeters === 0) break;
      }

      if (!best) continue;
      seenPairs.add(pairKey);

      const stopsLeg1 = best.alightIdx - l1.fromIdx;
      const stopsLeg2 = l2.toIdx - best.boardIdx;
      const totalStops = stopsLeg1 + stopsLeg2;
      const hasLiveLeg2 = buses.some((b) => b.routeId === l2.route.id && b.dataSource === 'live');
      const estWaitMin = hasLiveLeg2 ? Math.max(3, Math.round(l2.route.headwayMin * 0.4)) : Math.max(5, Math.round(l2.route.headwayMin * 0.6));
      const walkMin = Math.ceil(best.walkMeters / 75);
      const estTotalMin = totalStops * 3 + estWaitMin + walkMin;
      const estFareLeg1 = Math.max(10, Math.min(35, 10 + Math.floor(stopsLeg1 / 3) * 5));
      const estFareLeg2 = Math.max(10, Math.min(35, 10 + Math.floor(stopsLeg2 / 3) * 5));

      results.push({
        id: pairKey,
        firstRoute: l1.route,
        secondRoute: l2.route,
        alightStopName: l1.route.stops[best.alightIdx].name,
        boardStopName: l2.route.stops[best.boardIdx].name,
        walkTransferMeters: best.walkMeters,
        stopsLeg1,
        stopsLeg2,
        totalStops,
        estTotalMin,
        estWaitMin,
        estFareInr: estFareLeg1 + estFareLeg2,
      });
    }
  }

  results.sort((a, b) => a.estTotalMin - b.estTotalMin || a.walkTransferMeters - b.walkTransferMeters);
  return results.slice(0, 4);
}


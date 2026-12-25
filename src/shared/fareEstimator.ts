/**
 * APSRTC Visakhapatnam (Vizag) city fare estimator, 1-transfer trip finder,
 * and offline localStorage snapshot cache for stops & routes.
 */
import { getHubGroupIndex } from './stopMatch.ts';
import { computeDistanceMeters } from './transitEngine.ts';
import type { BusStop, TransitRoute } from './types.ts';

export interface EstimatedFareBands {
  distanceKm: number;
  ordinary: number;
  metroExpress: number;
  ac: number;
  studentOrdinary: number;
  seniorOrdinary: number;
}

/**
 * Estimates APSRTC Visakhapatnam city bus fare bands from route distance (km).
 * Values are approximate indicative stages (ordinary minimum ₹10, metro ₹15, AC ₹25).
 * Includes indicative Student (~50%) and Senior Citizen (~25%) concession previews.
 */
export function estimateVizagBusFare(distanceKm: number): EstimatedFareBands {
  const safeKm = Math.max(0.5, Number.isFinite(distanceKm) ? distanceKm : 3);
  const roundTo5 = (val: number) => Math.max(10, Math.round(val / 5) * 5);

  const ordinaryRaw = safeKm <= 2 ? 10 : safeKm <= 5 ? 15 : 15 + (safeKm - 5) * 1.45;
  const metroRaw = safeKm <= 2 ? 15 : safeKm <= 5 ? 20 : 20 + (safeKm - 5) * 1.95;
  const acRaw = safeKm <= 3 ? 25 : safeKm <= 6 ? 35 : 35 + (safeKm - 6) * 2.8;
  const ordinary = Math.min(60, roundTo5(ordinaryRaw));

  return {
    distanceKm: Number(safeKm.toFixed(1)),
    ordinary,
    metroExpress: Math.min(80, Math.max(15, roundTo5(metroRaw))),
    ac: Math.min(130, Math.max(25, roundTo5(acRaw))),
    studentOrdinary: Math.max(5, Math.round((ordinary * 0.5) / 5) * 5),
    seniorOrdinary: Math.max(5, Math.round((ordinary * 0.75) / 5) * 5),
  };
}

/**
 * Estimates road distance between two Vizag coordinates using Haversine × 1.32 road factor.
 */
export function estimateRoadDistanceKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const straightMeters = computeDistanceMeters(a, b);
  return Math.max(0.5, Number(((straightMeters * 1.32) / 1000).toFixed(1)));
}

export interface RideAlternativeFares {
  autoMin: number;
  autoMax: number;
  cabMin: number;
  cabMax: number;
}

/**
 * Indicative Visakhapatnam Auto-rickshaw and Cab fare ranges vs APSRTC bus.
 */
export function estimateRideAlternatives(distanceKm: number): RideAlternativeFares {
  const km = Math.max(1, Number.isFinite(distanceKm) ? distanceKm : 3);
  const autoBase = km <= 1.5 ? 30 : 30 + (km - 1.5) * 14;
  const cabBase = km <= 3 ? 95 : 95 + (km - 3) * 17;
  const round10 = (v: number) => Math.max(30, Math.round(v / 10) * 10);
  return {
    autoMin: round10(autoBase * 0.9),
    autoMax: round10(autoBase * 1.18),
    cabMin: round10(cabBase * 0.92),
    cabMax: round10(cabBase * 1.2),
  };
}

export interface MonthlyPassComparison {
  singleFare: number;
  monthlyPayPerRide: number;
  generalPassPrice: number;
  studentPassPrice: number;
  generalSavings: number;
  studentSavings: number;
}

/**
 * Compares 26-day monthly commute spend against indicative APSRTC city bus pass rates.
 */
export function calculateMonthlyPassSavings(
  singleFare: number,
  tripsPerDay = 2,
  tier: 'ordinary' | 'metro' = 'ordinary'
): MonthlyPassComparison {
  const safeTrips = Math.max(1, Math.min(6, Math.round(tripsPerDay)));
  const monthlyPayPerRide = Math.round(singleFare * safeTrips * 26);
  const generalPassPrice = tier === 'metro' ? 1200 : 880;
  const studentPassPrice = tier === 'metro' ? 450 : 280;
  return {
    singleFare,
    monthlyPayPerRide,
    generalPassPrice,
    studentPassPrice,
    generalSavings: Math.max(0, monthlyPayPerRide - generalPassPrice),
    studentSavings: Math.max(0, monthlyPayPerRide - studentPassPrice),
  };
}

export interface TransferSuggestion {
  firstLeg: {
    routeId: string;
    routeCode: string;
    routeName: string;
    destination: string;
  };
  transferStopId: string;
  transferStopName: string;
  secondLeg: {
    routeId: string;
    routeCode: string;
    routeName: string;
    destination: string;
  };
  totalDistanceKm: number;
  stopsCount: number;
  isMajorHub?: boolean;
  transferBufferMin?: number;
  combinedFareMinRs?: number;
}

interface RouteLite {
  id: string;
  code: string;
  name: string;
  destination: string;
  stopIds: string[];
}

/**
 * Finds up to `maxResults` one-transfer route suggestions connecting `fromStopId` to `toStopId`
 * including same-hub Vizag stop variants (e.g. Old Gajuwaka / Gajuwaka, NAD X Road variants,
 * Simhachalam / Simhachalam Depot) and prioritizing major interchange hubs.
 */
export function findOneTransferOptions(
  fromStopId: string,
  toStopId: string,
  routes: RouteLite[],
  stopNameById: Map<string, string>,
  stopCoordsById: Map<string, { lat: number; lng: number }>,
  maxResults = 4
): TransferSuggestion[] {
  if (!fromStopId || !toStopId || fromStopId === toStopId) return [];

  const fromName = stopNameById.get(fromStopId) ?? fromStopId;
  const toName = stopNameById.get(toStopId) ?? toStopId;
  const fromHub = getHubGroupIndex(fromName);
  const toHub = getHubGroupIndex(toName);

  const matchesEndpoint = (stopId: string, targetId: string, targetHub: number) => {
    if (stopId === targetId) return true;
    if (targetHub < 0) return false;
    const nm = stopNameById.get(stopId);
    return nm ? getHubGroupIndex(nm) === targetHub : false;
  };

  const fromRoutes: { route: RouteLite; fromIdx: number }[] = [];
  const toRoutes: { route: RouteLite; toIdx: number }[] = [];

  for (const r of routes) {
    if (!r.stopIds || r.stopIds.length < 2) continue;
    const fIdx = r.stopIds.findIndex((sid) => matchesEndpoint(sid, fromStopId, fromHub));
    const tIdx = r.stopIds.findIndex((sid) => matchesEndpoint(sid, toStopId, toHub));
    if (fIdx !== -1 && tIdx !== -1 && fIdx < tIdx) {
      // Direct route exists — skip suggesting transfers unless caller wants them
      continue;
    }
    if (fIdx !== -1) fromRoutes.push({ route: r, fromIdx: fIdx });
    if (tIdx !== -1) toRoutes.push({ route: r, toIdx: tIdx });
  }

  const results: TransferSuggestion[] = [];
  const seenKeys = new Set<string>();

  for (const first of fromRoutes) {
    const firstForwardMap = new Map<string, number>();
    const firstForwardHubMap = new Map<number, { idx: number; stopId: string }>();

    for (let i = first.fromIdx + 1; i < first.route.stopIds.length; i += 1) {
      const sid = first.route.stopIds[i];
      if (!firstForwardMap.has(sid)) firstForwardMap.set(sid, i);
      const hubIdx = getHubGroupIndex(stopNameById.get(sid) ?? '');
      if (hubIdx >= 0 && !firstForwardHubMap.has(hubIdx)) {
        firstForwardHubMap.set(hubIdx, { idx: i, stopId: sid });
      }
    }

    for (const second of toRoutes) {
      if (first.route.id === second.route.id) continue;
      for (let idx = 0; idx < second.toIdx; idx += 1) {
        const transferId = second.route.stopIds[idx];
        let firstTransferIdx = firstForwardMap.get(transferId);
        let isMajorHub = false;
        let resolvedHubId = transferId;

        const hubIdx = getHubGroupIndex(stopNameById.get(transferId) ?? '');
        if (hubIdx >= 0) isMajorHub = true;

        if (firstTransferIdx === undefined && hubIdx >= 0) {
          const hubMatch = firstForwardHubMap.get(hubIdx);
          if (hubMatch) {
            firstTransferIdx = hubMatch.idx;
            resolvedHubId = hubMatch.stopId;
          }
        }
        if (firstTransferIdx === undefined) continue;

        const transferName = stopNameById.get(resolvedHubId) ?? stopNameById.get(transferId) ?? transferId;
        const key = `${first.route.code}->${hubIdx >= 0 ? `hub-${hubIdx}` : transferId}->${second.route.code}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);

        const fromCoord = stopCoordsById.get(fromStopId);
        const midCoord = stopCoordsById.get(resolvedHubId) ?? stopCoordsById.get(transferId);
        const toCoord = stopCoordsById.get(toStopId);

        let leg1Km = 3;
        let leg2Km = 3;
        if (fromCoord && midCoord && toCoord) {
          leg1Km = estimateRoadDistanceKm(fromCoord, midCoord);
          leg2Km = estimateRoadDistanceKm(midCoord, toCoord);
        }
        const distKm = Number((leg1Km + leg2Km).toFixed(1));
        const fare1 = estimateVizagBusFare(leg1Km);
        const fare2 = estimateVizagBusFare(leg2Km);
        const stopsCount = firstTransferIdx - first.fromIdx + (second.toIdx - idx);

        results.push({
          firstLeg: {
            routeId: first.route.id,
            routeCode: first.route.code,
            routeName: first.route.name,
            destination: transferName,
          },
          transferStopId: resolvedHubId,
          transferStopName: transferName,
          secondLeg: {
            routeId: second.route.id,
            routeCode: second.route.code,
            routeName: second.route.name,
            destination: second.route.destination || toName,
          },
          totalDistanceKm: distKm,
          stopsCount,
          isMajorHub,
          transferBufferMin: isMajorHub ? 6 : 10,
          combinedFareMinRs: fare1.ordinary + fare2.ordinary,
        });
        break;
      }
    }
  }

  return results
    .sort((a, b) => {
      const hubBoostA = a.isMajorHub ? -4 : 0;
      const hubBoostB = b.isMajorHub ? -4 : 0;
      return (a.stopsCount + hubBoostA) - (b.stopsCount + hubBoostB) || a.totalDistanceKm - b.totalDistanceKm;
    })
    .slice(0, maxResults);
}

export {
  loadOfflineRoutesCache,
  loadOfflineStopsCache,
  saveOfflineRoutesCache,
  saveOfflineStopsCache,
} from '../utils/offlineCache.ts';

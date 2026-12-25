/**
 * Pure utilities for computing real-time headway spacing between buses on the
 * same Vizag route, detecting bunching, finding the next peer bus, and picking
 * the best bus to board based on punctuality, crowd, AC signals, and live GPS.
 */
import type { BusTelemetry, CrowdReport, RiderSignalReport } from './types.ts';

export interface BusSpacingSummary {
  peerCount: number;
  positionLabel: string;
  gapAheadMin: number | null;
  gapBehindMin: number | null;
  isBunched: boolean;
  nextBus: BusTelemetry | null;
  recommendedBusId: string | null;
  recommendationReason: string | null;
}

function estimateGapMinutes(deltaProgress: number, speedKmh: number | null): number {
  const safeSpeed = speedKmh && speedKmh >= 8 ? speedKmh : 24;
  // Assume ~14km typical Vizag corridor length if route distance isn't available
  const distKm = Math.max(0.15, Math.abs(deltaProgress) * 14);
  return Math.max(1, Math.round((distKm / safeSpeed) * 60));
}

export function pickBestBusOnRoute(
  routeBuses: BusTelemetry[],
  crowdByBusId: Record<string, CrowdReport>,
  riderSignals: RiderSignalReport[]
): { busId: string | null; reason: string | null } {
  if (routeBuses.length <= 1) return { busId: routeBuses[0]?.id ?? null, reason: null };

  let best: BusTelemetry | null = null;
  let bestScore = -999;
  let bestReason = 'Best balance';

  for (const b of routeBuses) {
    let score = 0;
    const reasons: string[] = [];

    if (b.dataSource === 'live') {
      score += 12;
    }
    if (b.delayMinutes <= 1) {
      score += 10;
      reasons.push('on time');
    } else if (b.delayMinutes >= 8) {
      score -= 10;
    } else {
      score -= b.delayMinutes;
    }

    const crowd = crowdByBusId[b.id];
    if (crowd?.level === 'seats') {
      score += 14;
      reasons.push('seats open');
    } else if (crowd?.level === 'standing') {
      score += 2;
    } else if (crowd?.level === 'full') {
      score -= 14;
    }

    const busSignals = riderSignals.filter((s) => s.busId === b.id);
    if (busSignals.some((s) => s.tag === 'ac_ok')) {
      score += 8;
      reasons.push('AC working');
    }
    if (busSignals.some((s) => s.tag === 'breakdown')) {
      score -= 40;
    }
    if (busSignals.some((s) => s.tag === 'traffic')) {
      score -= 6;
    }
    if (busSignals.some((s) => s.tag === 'ac_off')) {
      score -= 4;
    }

    if (score > bestScore) {
      bestScore = score;
      best = b;
      bestReason = reasons.length > 0 ? reasons.slice(0, 2).join(' · ') : 'Live on schedule';
    }
  }

  return { busId: best?.id ?? null, reason: best ? bestReason : null };
}

export function computeRouteBusSpacing(
  targetBus: BusTelemetry,
  allBuses: BusTelemetry[],
  crowdByBusId: Record<string, CrowdReport>,
  riderSignals: RiderSignalReport[]
): BusSpacingSummary {
  const peers = allBuses
    .filter(
      (b) =>
        (b.routeId === targetBus.routeId ||
          b.routeCode.toUpperCase() === targetBus.routeCode.toUpperCase()) &&
        b.direction === targetBus.direction
    )
    .sort((a, b) => b.progressRatio - a.progressRatio);

  if (peers.length <= 1) {
    return {
      peerCount: peers.length,
      positionLabel: 'Only active bus on this direction',
      gapAheadMin: null,
      gapBehindMin: null,
      isBunched: false,
      nextBus: null,
      recommendedBusId: targetBus.id,
      recommendationReason: null,
    };
  }

  const idx = peers.findIndex((p) => p.id === targetBus.id);
  const aheadBus = idx > 0 ? peers[idx - 1] : null;
  const behindBus = idx >= 0 && idx < peers.length - 1 ? peers[idx + 1] : null;

  const gapAheadMin = aheadBus
    ? estimateGapMinutes(aheadBus.progressRatio - targetBus.progressRatio, targetBus.speedKmh)
    : null;
  const gapBehindMin = behindBus
    ? estimateGapMinutes(targetBus.progressRatio - behindBus.progressRatio, behindBus.speedKmh)
    : null;

  const isBunched =
    (gapAheadMin !== null && gapAheadMin <= 2) || (gapBehindMin !== null && gapBehindMin <= 2);

  const nextBus = behindBus ?? aheadBus ?? null;

  let positionLabel = `Bus ${idx + 1} of ${peers.length}`;
  if (idx === 0) {
    positionLabel = `Leading bus (${peers.length} on route)`;
  } else if (gapAheadMin !== null) {
    positionLabel = `~${gapAheadMin}m behind bus ahead`;
  }

  const rec = pickBestBusOnRoute(peers, crowdByBusId, riderSignals);

  return {
    peerCount: peers.length,
    positionLabel,
    gapAheadMin,
    gapBehindMin,
    isBunched,
    nextBus,
    recommendedBusId: rec.busId,
    recommendationReason: rec.reason,
  };
}

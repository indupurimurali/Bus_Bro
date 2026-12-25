/**
 * Local monthly ride log and APSRTC Vizag pass break-even tracker.
 * Indicative monthly pass benchmarks: Ordinary ₹1,100, Metro Express ₹1,350.
 */
export interface LoggedRide {
  id: string;
  routeCode: string;
  fareRs: number;
  createdAt: string;
}

const RIDE_LOG_KEY = 'busbro_vizag_ride_log_v1';

export const ORDINARY_PASS_RS = 1100;
export const METRO_PASS_RS = 1350;
export const STUDENT_PASS_RS = 280;

export function loadRideLog(): LoggedRide[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RIDE_LOG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (r): r is LoggedRide =>
          Boolean(r) &&
          typeof r.id === 'string' &&
          typeof r.routeCode === 'string' &&
          typeof r.fareRs === 'number' &&
          Number.isFinite(r.fareRs)
      )
      .slice(0, 200);
  } catch {
    return [];
  }
}

export function saveRideLog(items: LoggedRide[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RIDE_LOG_KEY, JSON.stringify(items.slice(0, 200)));
  } catch {
    // Ignore storage quota errors
  }
}

export function getMonthlyRideStats(items: LoggedRide[], now: Date = new Date()) {
  const year = now.getFullYear();
  const month = now.getMonth();
  const monthRides = items.filter((r) => {
    const d = new Date(r.createdAt);
    return !Number.isNaN(d.getTime()) && d.getFullYear() === year && d.getMonth() === month;
  });

  const totalSpentRs = monthRides.reduce((sum, r) => sum + r.fareRs, 0);
  const ordinaryPct = Math.min(100, Math.round((totalSpentRs / ORDINARY_PASS_RS) * 100));
  const metroPct = Math.min(100, Math.round((totalSpentRs / METRO_PASS_RS) * 100));
  const studentPct = Math.min(100, Math.round((totalSpentRs / STUDENT_PASS_RS) * 100));
  const ordinarySavingsRs = totalSpentRs - ORDINARY_PASS_RS;
  const metroSavingsRs = totalSpentRs - METRO_PASS_RS;
  const studentSavingsRs = totalSpentRs - STUDENT_PASS_RS;

  return {
    rideCount: monthRides.length,
    totalSpentRs,
    ordinaryPct,
    metroPct,
    studentPct,
    ordinaryPassRs: ORDINARY_PASS_RS,
    metroPassRs: METRO_PASS_RS,
    studentPassRs: STUDENT_PASS_RS,
    ordinarySavingsRs,
    metroSavingsRs,
    studentSavingsRs,
    recentRides: monthRides.slice(0, 3),
  };
}

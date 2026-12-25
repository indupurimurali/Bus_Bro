/**
 * Full-day APSRTC city route timetable estimator.
 * Derives consistent first bus, last bus, peak/off-peak headway, and next departures
 * from each route's service category and corridor length.
 */
export interface RouteTimetableSummary {
  firstBus: string;
  lastBus: string;
  peakFreqMin: number;
  offPeakFreqMin: number;
  isPeakNow: boolean;
  upcomingDepartures: string[];
  allSlotsCount: number;
}

function formatMinutesToClock(totalMin: number): string {
  const norm = ((totalMin % 1440) + 1440) % 1440;
  const h24 = Math.floor(norm / 60);
  const m = norm % 60;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${period}`;
}

export function buildRouteTimetable(params: {
  serviceType: string;
  distanceKm: number;
  activeVehicleCount: number;
  now?: Date;
}): RouteTimetableSummary {
  const svc = params.serviceType.toLowerCase();
  const isAc = svc.includes('ac') || svc.includes('garuda') || svc.includes('luxury');
  const isMetro = svc.includes('metro') || svc.includes('express') || svc.includes('city');

  const firstMin = isAc ? 6 * 60 : isMetro ? 5 * 60 + 15 : 5 * 60;
  const lastMin = isAc ? 22 * 60 : isMetro ? 22 * 60 + 45 : 22 * 60 + 30;

  let baseFreq = isAc ? 35 : isMetro ? 15 : 20;
  if (params.activeVehicleCount >= 4) baseFreq = Math.max(10, baseFreq - 5);
  else if (params.distanceKm > 25) baseFreq += 10;

  const peakFreqMin = Math.max(10, Math.round(baseFreq / 5) * 5);
  const offPeakFreqMin = Math.min(60, Math.round((baseFreq * 1.45) / 5) * 5);

  const slots: number[] = [];
  let cursor = firstMin;
  while (cursor <= lastMin) {
    slots.push(cursor);
    const hour = Math.floor(cursor / 60);
    const isPeak = (hour >= 7 && hour < 10) || (hour >= 16 && hour < 20);
    cursor += isPeak ? peakFreqMin : offPeakFreqMin;
  }

  const nowDate = params.now ?? new Date();
  const nowMin = nowDate.getHours() * 60 + nowDate.getMinutes();
  const nowHour = nowDate.getHours();
  const isPeakNow = (nowHour >= 7 && nowHour < 10) || (nowHour >= 16 && nowHour < 20);

  const nextSlots = slots.filter((m) => m >= nowMin).slice(0, 8);
  const displaySlots =
    nextSlots.length > 0
      ? nextSlots
      : slots.slice(0, 6);

  return {
    firstBus: formatMinutesToClock(firstMin),
    lastBus: formatMinutesToClock(lastMin),
    peakFreqMin,
    offPeakFreqMin,
    isPeakNow,
    upcomingDepartures: displaySlots.map(formatMinutesToClock),
    allSlotsCount: slots.length,
  };
}

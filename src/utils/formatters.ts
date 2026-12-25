import type { AlertSeverity, BusStatus } from '../shared/types.ts';

export function formatEta(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) {
    return 'Live GPS';
  }
  if (seconds <= 20) return 'Arriving';
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins === 0) return `${secs}s`;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `${hrs}h ${remMins}m`;
  }
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return '—';
  if (meters < 1000) return `${meters} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatCompass(headingDeg: number): string {
  if (!Number.isFinite(headingDeg)) return 'N';
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const normalized = ((headingDeg % 360) + 360) % 360;
  const idx = Math.round(normalized / 45) % 8;
  return dirs[idx];
}

export function formatTimeShort(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '--:--:--';
  }
}

export function formatEpochIst(epochSec: number | null | undefined): string {
  if (!epochSec) return 'Unavailable';
  try {
    return new Date(epochSec * 1000).toLocaleString('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch {
    return 'Unavailable';
  }
}

export function formatRelativeEpoch(epochSec: number | null | undefined): string {
  if (!epochSec) return 'Timestamp unavailable';
  const diff = Math.max(0, Math.floor(Date.now() / 1000 - epochSec));
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

export function getBusStatusMeta(status: BusStatus, delayMinutes: number): {
  label: string;
  textClass: string;
} {
  switch (status) {
    case 'alert':
      return {
        label: `Delayed (+${delayMinutes}m)`,
        textClass: 'text-red-700 font-semibold',
      };
    case 'delayed':
      return {
        label: `Behind (+${delayMinutes}m)`,
        textClass: 'text-amber-700 font-semibold',
      };
    case 'boarding':
      return {
        label: 'At Stop',
        textClass: 'text-teal-700 dark:text-teal-400 font-medium',
      };
    default:
      return {
        label: 'In Transit',
        textClass: 'text-emerald-700 dark:text-emerald-400 font-medium',
      };
  }
}

export function getAlertSeverityMeta(severity: AlertSeverity): {
  label: string;
  textClass: string;
  surfaceClass: string;
} {
  switch (severity) {
    case 'disruption':
      return {
        label: 'Major Delay',
        textClass: 'text-red-700 dark:text-red-300',
        surfaceClass: 'bg-red-50/70 dark:bg-red-950/35 border-red-200 dark:border-red-900/60',
      };
    case 'delay':
      return {
        label: 'Schedule Delay',
        textClass: 'text-amber-800 dark:text-amber-300',
        surfaceClass: 'bg-amber-50/70 dark:bg-amber-950/35 border-amber-200 dark:border-amber-900/60',
      };
    default:
      return {
        label: 'Service Advisory',
        textClass: 'text-teal-800 dark:text-teal-300',
        surfaceClass: 'bg-teal-50/60 dark:bg-teal-950/35 border-teal-200 dark:border-teal-900/60',
      };
  }
}

export function computeBearingDegrees(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number }
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
}

export function buildGoogleMapsWalkingUrl(
  origin: { lat: number; lng: number } | null | undefined,
  dest: { lat: number; lng: number }
): string {
  const base = 'https://www.google.com/maps/dir/?api=1&travelmode=walking';
  const d = `&destination=${dest.lat.toFixed(6)},${dest.lng.toFixed(6)}`;
  if (!origin) return `${base}${d}`;
  return `${base}&origin=${origin.lat.toFixed(6)},${origin.lng.toFixed(6)}${d}`;
}

export function getCrowdLabel(level: 'seats' | 'standing' | 'full', lang: 'en' | 'te'): {
  label: string;
  badgeClass: string;
} {
  if (level === 'seats') {
    return {
      label: lang === 'te' ? 'సీట్లు ఉన్నాయి' : 'Seats',
      badgeClass:
        'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
    };
  }
  if (level === 'standing') {
    return {
      label: lang === 'te' ? 'నిలబడి ప్రయాణం' : 'Standing',
      badgeClass:
        'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/35',
    };
  }
  return {
    label: lang === 'te' ? 'నిండిపోయింది' : 'Full',
    badgeClass:
      'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/35',
  };
}

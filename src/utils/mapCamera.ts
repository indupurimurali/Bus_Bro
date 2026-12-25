import L from 'leaflet';

export type CameraMoveMode = 'switch' | 'jump' | 'follow' | 'fit' | 'zoom';

export interface EaseMapToOptions {
  mode?: CameraMoveMode;
  minDurationSec?: number;
  maxDurationSec?: number;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function isValidLatLng(latLng: L.LatLngExpression): boolean {
  try {
    const resolved = L.latLng(latLng);
    return Number.isFinite(resolved.lat) && Number.isFinite(resolved.lng);
  } catch {
    return false;
  }
}

/**
 * Smoothly eases a Leaflet map camera to a target coordinate and zoom level.
 * Uses distance- and zoom-scaled durations, cancels conflicting animations cleanly,
 * switches between `panTo` (short moves) and parabolic `flyTo` (cross-city jumps),
 * and honors `prefers-reduced-motion`.
 *
 * Returns the approximate animation duration in milliseconds.
 */
export function easeMapTo(
  map: L.Map,
  target: L.LatLngExpression,
  zoom?: number,
  options: EaseMapToOptions = {}
): number {
  if (!isValidLatLng(target)) return 0;

  const { mode = 'jump', minDurationSec = 0.5, maxDurationSec = 1.35 } = options;
  const targetLatLng = L.latLng(target);
  const currentCenter = map.getCenter();
  const currentZoom = map.getZoom();
  const targetZoom = Number.isFinite(zoom) ? (zoom as number) : currentZoom;

  const distanceMeters = currentCenter.distanceTo(targetLatLng);
  const zoomDelta = Math.abs(targetZoom - currentZoom);

  // Skip redundant micro-adjustments to prevent jitter
  if (mode === 'follow' && distanceMeters < 20 && zoomDelta < 0.05) {
    return 0;
  }
  if (distanceMeters < 12 && zoomDelta < 0.05) {
    return 0;
  }

  // Cancel any previous fly/pan animation so rapid switches transition smoothly
  map.stop();

  if (prefersReducedMotion()) {
    map.setView(targetLatLng, targetZoom, { animate: false });
    return 0;
  }

  // Short same-zoom tracking or nearby nudge: smooth ease pan without zoom bounce
  if (
    (mode === 'follow' && distanceMeters < 2200 && zoomDelta < 0.25) ||
    ((mode === 'switch' || mode === 'jump') && distanceMeters < 900 && zoomDelta < 0.35)
  ) {
    const panDuration = mode === 'follow' ? 0.55 : 0.5;
    map.panTo(targetLatLng, {
      animate: true,
      duration: panDuration,
      easeLinearity: 0.22,
      noMoveStart: mode === 'follow',
    });
    return Math.round(panDuration * 1000);
  }

  // Distance- and zoom-aware parabolic flight curve
  let durationSec: number;
  if (mode === 'fit') {
    durationSec = 0.9;
  } else if (mode === 'zoom') {
    durationSec = 0.65;
  } else {
    const computed =
      0.55 + Math.min(0.55, distanceMeters / 16000) + Math.min(0.28, zoomDelta * 0.12);
    durationSec = Math.min(maxDurationSec, Math.max(minDurationSec, computed));
  }

  map.flyTo(targetLatLng, targetZoom, {
    animate: true,
    duration: durationSec,
    easeLinearity: 0.2,
  });

  return Math.round(durationSec * 1000);
}

/**
 * Smoothly eases a Leaflet map camera to fit the given bounds while respecting
 * `prefers-reduced-motion`.
 */
export function easeMapFitBounds(
  map: L.Map,
  bounds: L.LatLngBoundsExpression,
  options: L.FitBoundsOptions = {}
): number {
  map.stop();

  if (prefersReducedMotion()) {
    map.fitBounds(bounds, { ...options, animate: false });
    return 0;
  }

  const durationSec = options.duration ?? 0.85;
  map.flyToBounds(bounds, {
    ...options,
    animate: true,
    duration: durationSec,
    easeLinearity: options.easeLinearity ?? 0.22,
  });

  return Math.round(durationSec * 1000);
}

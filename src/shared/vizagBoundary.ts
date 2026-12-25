/**
 * Visakhapatnam (GVMC Metropolitan Area) GeoJSON boundary polygon and
 * ray-casting point-in-polygon check used to filter APSRTC stops and live buses.
 */

export interface GeoJsonPolygon {
  type: 'Feature';
  properties: {
    name: string;
    region: string;
  };
  geometry: {
    type: 'Polygon';
    coordinates: [number, number][][]; // [lng, lat] per GeoJSON RFC 7946
  };
}

// Outer metropolitan ring covering Bheemunipatnam, Tagarapuvalasa, Pendurthi,
// Sabbavaram, Anakapalli, Parawada, Gangavaram, Yarada, RK Beach & Rushikonda.
const VIZAG_RING: [number, number][] = [
  [83.465, 17.955], // Bheemunipatnam / Tagarapuvalasa north-east coast
  [83.395, 17.985], // Anandapuram north
  [83.285, 17.955], // Kothavalasa / north-west corridor
  [83.145, 17.885], // Sabbavaram / Pendurthi west
  [83.005, 17.805], // Kasimkota / Anakapalli north-west
  [82.970, 17.695], // Anakapalli west
  [83.015, 17.575], // Parawada / Atchutapuram north
  [83.125, 17.535], // Gangavaram / Steel Plant south
  [83.235, 17.615], // Yarada / Dolphin's Nose coast
  [83.335, 17.710], // RK Beach / Visakhapatnam Port coast
  [83.395, 17.785], // Rushikonda / Sagar Nagar coast
  [83.445, 17.865], // Mangamaripeta / Thotlakonda coast
  [83.465, 17.955], // Close ring
];

export const VIZAG_BOUNDARY_GEOJSON: GeoJsonPolygon = {
  type: 'Feature',
  properties: {
    name: 'Visakhapatnam Metropolitan Region (GVMC)',
    region: 'Andhra Pradesh, India',
  },
  geometry: {
    type: 'Polygon',
    coordinates: [VIZAG_RING],
  },
};

// Fast bounding-box pre-filter derived directly from the GeoJSON ring
const MIN_LNG = Math.min(...VIZAG_RING.map(([lng]) => lng));
const MAX_LNG = Math.max(...VIZAG_RING.map(([lng]) => lng));
const MIN_LAT = Math.min(...VIZAG_RING.map(([, lat]) => lat));
const MAX_LAT = Math.max(...VIZAG_RING.map(([, lat]) => lat));

export function isInsideVizagPolygon(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < MIN_LAT || lat > MAX_LAT || lng < MIN_LNG || lng > MAX_LNG) {
    return false;
  }

  let inside = false;
  for (let i = 0, j = VIZAG_RING.length - 1; i < VIZAG_RING.length; j = i, i += 1) {
    const xi = VIZAG_RING[i][0];
    const yi = VIZAG_RING[i][1];
    const xj = VIZAG_RING[j][0];
    const yj = VIZAG_RING[j][1];

    const intersects =
      yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

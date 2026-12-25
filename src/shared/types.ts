export interface LatLng {
  lat: number;
  lng: number;
}

export interface BusStop {
  id: string;
  name: string;
  code: string;
  position: LatLng;
  pathIndex: number;
}

export interface TransitRoute {
  id: string;
  code: string;
  name: string;
  origin: string;
  destination: string;
  serviceType: string;
  color: string;
  headwayMin: number;
  distanceKm: number;
  activeVehicleCount: number;
  path: LatLng[];
  stops: BusStop[];
}

export type BusStatus = 'on_time' | 'boarding' | 'delayed' | 'alert';

export interface SpeedSample {
  timestamp: string;
  speedKmh: number;
}

export interface UpcomingStopEta {
  stopId: string;
  stopName: string;
  stopCode: string;
  etaSeconds: number;
  distanceMeters: number;
  position?: LatLng;
}

export interface BusTelemetry {
  id: string;
  fleetNumber: string;
  tripId: string | null;
  routeId: string;
  routeCode: string;
  routeName: string;
  routeColor: string;
  driverName: string;
  vehicleType: string;
  position: LatLng;
  heading: number;
  speedKmh: number | null;
  status: BusStatus;
  delayMinutes: number;
  passengers: number | null;
  capacity: number | null;
  nextStopId: string;
  nextStopName: string;
  etaSeconds: number | null;
  progressRatio: number;
  direction: 1 | -1;
  destination?: string;
  dataSource?: 'live' | 'scheduled';
  snappedToRoute?: boolean;
  fixTimestampEpoch: number | null;
  lastUpdated: string;
  speedHistory: SpeedSample[];
  upcomingStops: UpcomingStopEta[];
}

export interface StopArrivalEntry {
  busId: string | null;
  fleetNumber: string;
  routeId: string;
  routeCode: string;
  routeName: string;
  destination: string;
  etaSeconds: number;
  arrivalTimeIso: string;
  isLive: boolean;
  distanceMeters: number | null;
}

export type AlertSeverity = 'advisory' | 'delay' | 'disruption';

export interface ServiceAlert {
  id: string;
  routeId: string;
  routeCode: string;
  busId?: string;
  severity: AlertSeverity;
  title: string;
  detail: string;
  createdAt: string;
  active: boolean;
  source?: 'live_feed' | 'dispatcher';
}

export interface FeedMeta {
  provider: string;
  regionName: string;
  feedTimeEpoch: number | null;
  newestFixEpoch: number | null;
  isFresh: boolean;
  isScheduledFallback?: boolean;
  isStaleFallback?: boolean;
  rejectedJumpCount?: number;
  freshnessWindowSec: number;
  vizagVehicleCount: number;
  totalFeedVehicles: number;
  matchedTripCount: number;
  localRouteCount: number;
  localStopCount: number;
  pollIntervalMs: number;
  lastCheckedIso: string;
  error: string | null;
}

export interface SimulationState {
  running: boolean;
  speedMultiplier: 1 | 2 | 5;
  tickIntervalMs: number;
  serverTime: string;
  activeConnections: number;
}

export interface FleetSnapshot {
  buses: BusTelemetry[];
  routes: TransitRoute[];
  alerts: ServiceAlert[];
  feed: FeedMeta;
  simulation: SimulationState;
}

export type UserRole = 'commuter' | 'dispatcher';
export type AuthProviderType = 'google' | 'direct' | 'email';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  provider?: AuthProviderType;
  photoUrl?: string | null;
  savedRouteIds: string[];
  savedStopIds: string[];
}

export type SearchHistoryCategory = 'bus' | 'route' | 'stop' | 'ai';

export interface SearchHistoryItem {
  id: string;
  query: string;
  category: SearchHistoryCategory;
  resultSummary: string;
  createdAt: string;
  syncedToCloud?: boolean;
}

export interface GeminiTransitResponse {
  answer: string;
  model: string;
  liveContextCount: {
    vizagBuses: number;
    activeRoutes: number;
    alerts: number;
  };
  generatedAt: string;
}

export interface WatchedStopSubscription {
  routeId: string;
  stopId: string;
  /** Lead time threshold in seconds (default: 120s = 2 minutes) */
  thresholdSeconds: number;
  enabled: boolean;
}

export interface ArrivalPushNotification {
  id: string;
  busId: string;
  fleetNumber: string;
  routeId: string;
  routeCode: string;
  routeName: string;
  routeColor: string;
  stopId: string;
  stopName: string;
  stopCode: string;
  etaSeconds: number;
  distanceMeters: number;
  createdAt: string;
}

export type CrowdLevel = 'seats' | 'standing' | 'full';

export interface CrowdReport {
  busId: string;
  routeCode: string;
  level: CrowdLevel;
  reportedAt: string;
  count: number;
}

export type RiderSignalTag = 'traffic' | 'ac_ok' | 'ac_off' | 'breakdown' | 'missed_stop';

export interface RiderSignalReport {
  busId: string;
  routeCode: string;
  tag: RiderSignalTag;
  reportedAt: string;
  count: number;
}

export interface ArrivalConfirmation {
  key: string; // `${routeId}:${stopId}`
  routeId: string;
  stopId: string;
  up: number;
  down: number;
  updatedAt: string;
}

export interface StopNote {
  id: string;
  stopId: string;
  text: string;
  createdAt: string;
}

export type StartTabPreference = 'auto' | 'search' | 'dashboard' | 'map' | 'routes';
export type RefreshIntervalSec = 12 | 30 | 60 | 0; // 0 = manual only

export type CorridorHealthStatus = 'smooth' | 'bunched' | 'delayed' | 'sparse';

export interface RouteIntelligence {
  routeId: string;
  routeCode: string;
  routeName: string;
  serviceType: string;
  color: string;
  activeBuses: number;
  liveBuses: number;
  delayedBuses: number;
  scheduledHeadwayMin: number;
  observedHeadwayMin: number | null;
  headwayRatio: number | null;
  bunchingPairs: number;
  avgDelayMin: number;
  avgSpeedKmh: number | null;
  reliabilityScore: number;
  status: CorridorHealthStatus;
  sampleBusId: string | null;
}

export interface TransitIntelligenceReport {
  computedAt: string;
  totalActiveRoutes: number;
  avgReliabilityScore: number;
  smoothCorridors: number;
  bunchedCorridors: number;
  delayedCorridors: number;
  sparseCorridors: number;
  totalBunchingPairs: number;
  corridors: RouteIntelligence[];
}

export interface IntelligenceHistoryPoint {
  ts: string;
  avgReliabilityScore: number;
  activeBuses: number;
  delayedBuses: number;
  bunchedPairs: number;
  avgSpeedKmh: number | null;
}



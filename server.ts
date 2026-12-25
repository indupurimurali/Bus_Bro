import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import express, { type Request, type Response } from 'express';
import { ApsrtcFeedService } from './src/server/apsrtcFeedService.ts';
import { askGeminiTransitAssistant } from './src/server/geminiTransitService.ts';
import { computeTransitIntelligence } from './src/shared/transitIntelligence.ts';
import { computeSnappedEtaSeconds, formatSnappedEta } from './src/shared/eta.ts';
import { VIZAG_BOUNDARY_GEOJSON } from './src/shared/vizagBoundary.ts';
import { buildCompactFleetDelta } from './src/shared/sseDelta.ts';
import type {
  AuthUser,
  FleetSnapshot,
  IntelligenceHistoryPoint,
  UserRole,
} from './src/shared/types.ts';

interface StoredUser extends AuthUser {
  passwordHash: string;
  passwordSalt: string;
}

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const SERVER_STARTED_AT_MS = Date.now();
const APP_VERSION = (() => {
  if (process.env.APP_VERSION && process.env.APP_VERSION.trim()) {
    return process.env.APP_VERSION.trim();
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as {
      version?: string;
    };
    return pkg.version?.trim() || '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

const apsrtcFeed = new ApsrtcFeedService();
const sseClients = new Set<Response>();
const SSE_SOFT_THROTTLE_THRESHOLD = Number(process.env.SSE_THROTTLE_THRESHOLD || 40);
const SSE_MAX_CLIENTS = Number(process.env.SSE_MAX_CLIENTS || 250);
const SSE_NORMAL_INTERVAL_MS = 12_000;
const SSE_THROTTLED_INTERVAL_MS = 20_000;
let lastBroadcastAtMs = 0;
let lastNotifiedThrottleState: boolean | null = null;
let totalRateLimitedCount = 0;

function getClientIp(req: Request): string {
  return (req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
}

function createRateLimiter(options: {
  keyPrefix: string;
  windowMs: number;
  max: number;
  label: string;
}) {
  const buckets = new Map<string, number[]>();
  const MAX_KEYS = 5_000;
  return (req: Request, res: Response, next: () => void) => {
    const now = Date.now();
    const key = `${options.keyPrefix}:${getClientIp(req)}`;
    if (buckets.size >= MAX_KEYS && !buckets.has(key)) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey) buckets.delete(oldestKey);
    }
    const cutoff = now - options.windowMs;
    const prev = buckets.get(key) ?? [];
    const active = prev.filter((ts) => ts > cutoff);
    if (active.length >= options.max) {
      totalRateLimitedCount += 1;
      const oldestActive = active[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldestActive + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: `Too many ${options.label} requests. Please retry in ${retryAfterSec}s.`,
        throttled: true,
        retryAfterSec,
      });
      return;
    }
    active.push(now);
    buckets.set(key, active);
    next();
  };
}

const authRateLimiter = createRateLimiter({
  keyPrefix: 'auth',
  windowMs: 60_000,
  max: 20,
  label: 'authentication',
});
const reportRateLimiter = createRateLimiter({
  keyPrefix: 'report',
  windowMs: 60_000,
  max: 30,
  label: 'report submission',
});
const aiRateLimiter = createRateLimiter({
  keyPrefix: 'ai',
  windowMs: 60_000,
  max: 15,
  label: 'AI assistant',
});
const refreshRateLimiter = createRateLimiter({
  keyPrefix: 'refresh',
  windowMs: 60_000,
  max: 12,
  label: 'live refresh',
});
const controlRateLimiter = createRateLimiter({
  keyPrefix: 'control',
  windowMs: 60_000,
  max: 20,
  label: 'simulation control',
});

function getSseThrottleState() {
  const activeConnections = sseClients.size;
  const throttled = activeConnections >= SSE_SOFT_THROTTLE_THRESHOLD;
  const broadcastIntervalMs = throttled ? SSE_THROTTLED_INTERVAL_MS : SSE_NORMAL_INTERVAL_MS;
  return {
    throttled,
    activeConnections,
    broadcastIntervalMs,
    softThreshold: SSE_SOFT_THROTTLE_THRESHOLD,
    maxClients: SSE_MAX_CLIENTS,
  };
}

function broadcastStreamMeta(): void {
  if (sseClients.size === 0) return;
  const meta = getSseThrottleState();
  lastNotifiedThrottleState = meta.throttled;
  const retryMs = meta.throttled ? 15_000 : 5_000;
  const payload = `retry: ${retryMs}\nevent: stream_meta\ndata: ${JSON.stringify(meta)}\n\n`;
  for (const client of sseClients) {
    writeSseSafely(client, payload);
  }
}

// In-memory auth store with async scrypt password hashing and expiring session tokens
const usersByEmail = new Map<string, StoredUser>();
const sessionsByToken = new Map<string, { email: string; expiresAtMs: number }>();
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
const MAX_SESSIONS = 15_000;
const MAX_USERS = 20_000;
const MAX_MAP_ENTRIES = 2_000;
const SSE_SKIP_FRAME_BYTES = 512 * 1024;
const SSE_DROP_CLIENT_BYTES = 6 * 1024 * 1024;
const MIN_FORCE_POLL_GAP_MS = 5_000;

let activePollPromise: Promise<FleetSnapshot> | null = null;
let lastForcedPollAtMs = 0;

// Rolling 60-second request-per-minute counter (1-second buckets, zero unbounded growth)
const rpmBuckets = new Array<number>(60).fill(0);
let lastRpmSecond = Math.floor(Date.now() / 1000);
let peakRequestsPerMinute = 0;

function recordApiRequest(): void {
  const sec = Math.floor(Date.now() / 1000);
  if (sec > lastRpmSecond) {
    const delta = Math.min(60, sec - lastRpmSecond);
    for (let i = 1; i <= delta; i += 1) {
      rpmBuckets[(lastRpmSecond + i) % 60] = 0;
    }
    lastRpmSecond = sec;
  }
  rpmBuckets[sec % 60] += 1;
}

function getRequestsPerMinute(): number {
  const sec = Math.floor(Date.now() / 1000);
  if (sec - lastRpmSecond >= 60) {
    rpmBuckets.fill(0);
    lastRpmSecond = sec;
    return 0;
  }
  let total = 0;
  for (let i = 0; i < 60; i += 1) {
    total += rpmBuckets[i];
  }
  if (total > peakRequestsPerMinute) peakRequestsPerMinute = total;
  return total;
}

function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxEntries = MAX_MAP_ENTRIES): void {
  if (map.size >= maxEntries && !map.has(key)) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, value);
}

function writeSseSafely(client: Response, payload: string): boolean {
  if (client.writableEnded || client.destroyed) {
    sseClients.delete(client);
    return false;
  }
  if (client.writableLength > SSE_DROP_CLIENT_BYTES) {
    sseClients.delete(client);
    try {
      client.destroy();
    } catch {
      // Ignore destroy errors
    }
    return false;
  }
  // Skip non-critical frame for slow mobile sockets so RAM never spikes
  if (client.writableLength > SSE_SKIP_FRAME_BYTES) {
    return true;
  }
  try {
    client.write(payload);
    return true;
  } catch {
    sseClients.delete(client);
    return false;
  }
}

function createSessionToken(email: string): string {
  const now = Date.now();
  if (sessionsByToken.size >= MAX_SESSIONS) {
    // Evict expired first, then oldest entries
    for (const [k, v] of sessionsByToken.entries()) {
      if (v.expiresAtMs <= now) sessionsByToken.delete(k);
    }
    if (sessionsByToken.size >= MAX_SESSIONS) {
      const oldest = sessionsByToken.keys().next().value;
      if (oldest) sessionsByToken.delete(oldest);
    }
  }
  const token = crypto.randomBytes(32).toString('hex');
  sessionsByToken.set(token, { email, expiresAtMs: now + SESSION_TTL_MS });
  return token;
}

function hashPasswordSync(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function hashPasswordAsync(password: string, salt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey.toString('hex'));
    });
  });
}

function sendCompressedJson(req: Request, res: Response, data: unknown): void {
  const json = JSON.stringify(data);
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (json.length >= 2048 && /\bgzip\b/i.test(acceptEncoding)) {
    zlib.gzip(json, (err, compressed) => {
      if (err || res.headersSent) {
        if (!res.headersSent) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.send(json);
        }
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.send(compressed);
    });
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.send(json);
}

let cachedBusesPayload: {
  key: string;
  etag: string;
  json: string;
  gzip: Buffer;
} | null = null;

function buildOrGetCachedBusesPayload(snapshot: FleetSnapshot): {
  key: string;
  etag: string;
  json: string;
  gzip: Buffer;
} {
  const key = `${snapshot.feed.lastCheckedIso ?? ''}|${snapshot.feed.feedTimeEpoch ?? 0}|${snapshot.buses.length}|${snapshot.routes.length}|${snapshot.alerts.length}`;
  if (cachedBusesPayload && cachedBusesPayload.key === key) {
    return cachedBusesPayload;
  }
  const json = JSON.stringify({
    buses: snapshot.buses,
    routes: snapshot.routes,
    alerts: snapshot.alerts,
    feed: snapshot.feed,
    simulation: snapshot.simulation,
  });
  const gzip = zlib.gzipSync(json);
  const etag = `"${crypto.createHash('sha1').update(gzip).digest('hex').slice(0, 16)}"`;
  cachedBusesPayload = { key, etag, json, gzip };
  return cachedBusesPayload;
}

const staticPayloadCache = new Map<
  string,
  { cachedAtMs: number; etag: string; json: string; gzip: Buffer }
>();

let latestWarmLiveCacheKey: string | null = null;

function warmLivePayloadCache(snapshot: FleetSnapshot): void {
  const rawPayload = apsrtcFeed.getRawLivePayload();
  if (!rawPayload) return;
  const cacheKey = `live:${snapshot.feed.lastCheckedIso ?? ''}`;
  const now = Date.now();
  const json = JSON.stringify(rawPayload);
  const gzip = zlib.gzipSync(json);
  const etag = `"${crypto.createHash('sha1').update(gzip).digest('hex').slice(0, 16)}"`;
  setBoundedMapEntry(staticPayloadCache, cacheKey, { cachedAtMs: now, etag, json, gzip }, 32);
  latestWarmLiveCacheKey = cacheKey;
}

function sendCachedCompressedJson(
  req: Request,
  res: Response,
  cacheKey: string,
  ttlMs: number,
  buildData: () => unknown
): void {
  const now = Date.now();
  let entry = staticPayloadCache.get(cacheKey);
  if (!entry || now - entry.cachedAtMs > ttlMs) {
    const json = JSON.stringify(buildData());
    const gzip = zlib.gzipSync(json);
    const etag = `"${crypto.createHash('sha1').update(gzip).digest('hex').slice(0, 16)}"`;
    entry = { cachedAtMs: now, etag, json, gzip };
    setBoundedMapEntry(staticPayloadCache, cacheKey, entry, 32);
  }
  res.setHeader('ETag', entry.etag);
  res.setHeader('Vary', 'Accept-Encoding');
  if (req.headers['if-none-match'] === entry.etag) {
    res.status(304).end();
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (/\bgzip\b/i.test(acceptEncoding)) {
    res.setHeader('Content-Encoding', 'gzip');
    res.send(entry.gzip);
  } else {
    res.send(entry.json);
  }
}

function createUserRecord(
  id: string,
  name: string,
  email: string,
  password: string,
  role: UserRole,
  savedRouteIds: string[] = [],
  savedStopIds: string[] = []
): StoredUser {
  const salt = crypto.randomBytes(16).toString('hex');
  return {
    id,
    name,
    email: email.toLowerCase(),
    role,
    savedRouteIds,
    savedStopIds,
    passwordSalt: salt,
    passwordHash: hashPasswordSync(password, salt),
  };
}

function sanitizeUser(user: StoredUser): AuthUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    savedRouteIds: [...user.savedRouteIds],
    savedStopIds: [...user.savedStopIds],
  };
}

// Seed default Visakhapatnam commuter and dispatcher demo accounts
const demoCommuter = createUserRecord(
  'usr-commuter-1',
  'Maya Patel',
  'commuter@busbro.app',
  'BusBro2026!',
  'commuter',
  [],
  []
);
const demoDispatcher = createUserRecord(
  'usr-dispatcher-1',
  'Jordan Brooks',
  'dispatch@busbro.app',
  'Dispatch2026!',
  'dispatcher',
  [],
  []
);
usersByEmail.set(demoCommuter.email, demoCommuter);
usersByEmail.set(demoDispatcher.email, demoDispatcher);

function getAuthenticatedUser(req: Request): StoredUser | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const session = sessionsByToken.get(token);
  if (!session) return null;
  if (session.expiresAtMs <= Date.now()) {
    sessionsByToken.delete(token);
    return null;
  }
  return usersByEmail.get(session.email) ?? null;
}

let lastBroadcastRouteSignature = '';

function broadcastSnapshot(snapshot: FleetSnapshot, force = false): void {
  if (sseClients.size === 0) return;
  const meta = getSseThrottleState();
  const now = Date.now();
  if (!force && meta.throttled && now - lastBroadcastAtMs < meta.broadcastIntervalMs) {
    return;
  }
  lastBroadcastAtMs = now;

  // Send full snapshot only when route catalog changes; otherwise omit static ~1 MB
  // routes array (polylines + stop lists) so ongoing ticks drop ~68% in bandwidth.
  const routeSignature = `${snapshot.routes.length}:${snapshot.routes[0]?.id ?? ''}:${snapshot.routes[snapshot.routes.length - 1]?.id ?? ''}`;
  const sendFullSnapshot = routeSignature !== lastBroadcastRouteSignature;
  lastBroadcastRouteSignature = routeSignature;

  const payload = sendFullSnapshot
    ? `event: fleet_update\ndata: ${JSON.stringify(snapshot)}\n\n`
    : `event: fleet_delta\ndata: ${JSON.stringify(buildCompactFleetDelta(snapshot))}\n\n`;

  for (const client of sseClients) {
    writeSseSafely(client, payload);
  }
  if (lastNotifiedThrottleState !== meta.throttled) {
    broadcastStreamMeta();
  }
}

async function pollAndBroadcast(force = false): Promise<FleetSnapshot> {
  if (!force && !apsrtcFeed.isPollingEnabled()) {
    return apsrtcFeed.getSnapshot();
  }
  const now = Date.now();
  // Coalesce concurrent polls so 2,000 simultaneous refresh clicks hit upstream only once
  if (force && now - lastForcedPollAtMs < MIN_FORCE_POLL_GAP_MS && apsrtcFeed.getSnapshot().feed.feedTimeEpoch) {
    return apsrtcFeed.getSnapshot();
  }
  if (activePollPromise) {
    return activePollPromise;
  }
  if (force) {
    lastForcedPollAtMs = now;
    apsrtcFeed.invalidateLiveCache();
  }
  apsrtcFeed.setActiveConnections(Math.max(1, sseClients.size));
  activePollPromise = apsrtcFeed
    .pollLiveFeed(force)
    .then((snapshot) => {
      // Pre-build gzipped /api/live and /api/buses caches off the user request path
      try {
        warmLivePayloadCache(snapshot);
        buildOrGetCachedBusesPayload(snapshot);
      } catch (err) {
        apsrtcFeed.recordHealthError(
          err instanceof Error ? `Cache warm error: ${err.message}` : 'Cache warm error'
        );
      }
      broadcastSnapshot(snapshot, force);
      recordIntelligenceHistoryIfDue(snapshot);
      return snapshot;
    })
    .finally(() => {
      activePollPromise = null;
    });
  return activePollPromise;
}

const HISTORY_FILE = path.resolve(process.cwd(), '.cache', 'intelligence-history.json');
const HISTORY_INTERVAL_MS = 5 * 60 * 1000; // 5-minute buckets
const HISTORY_MAX_POINTS = 288; // 24 hours
let intelligenceHistory: IntelligenceHistoryPoint[] = [];
let lastHistoryRecordedMs = 0;

try {
  if (fs.existsSync(HISTORY_FILE)) {
    const raw = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')) as unknown;
    if (Array.isArray(raw)) {
      intelligenceHistory = raw
        .filter(
          (p): p is IntelligenceHistoryPoint =>
            Boolean(p) &&
            typeof p === 'object' &&
            typeof (p as IntelligenceHistoryPoint).ts === 'string' &&
            typeof (p as IntelligenceHistoryPoint).avgReliabilityScore === 'number'
        )
        .slice(-HISTORY_MAX_POINTS);
      const last = intelligenceHistory[intelligenceHistory.length - 1];
      if (last) {
        const parsed = Date.parse(last.ts);
        if (Number.isFinite(parsed)) lastHistoryRecordedMs = parsed;
      }
    }
  }
} catch {
  intelligenceHistory = [];
}

function recordIntelligenceHistoryIfDue(snapshot: FleetSnapshot): void {
  if (snapshot.buses.length === 0 || snapshot.routes.length === 0) return;
  const now = Date.now();
  if (now - lastHistoryRecordedMs < HISTORY_INTERVAL_MS) return;
  lastHistoryRecordedMs = now;

  try {
    const report = computeTransitIntelligence(snapshot.routes, snapshot.buses);
    const delayedBuses = snapshot.buses.filter(
      (b) => b.status === 'delayed' || b.delayMinutes >= 5
    ).length;
    const speeds = snapshot.buses
      .map((b) => b.speedKmh)
      .filter((s): s is number => typeof s === 'number' && Number.isFinite(s) && s > 0);
    const avgSpeedKmh =
      speeds.length > 0
        ? Math.round(speeds.reduce((sum, v) => sum + v, 0) / speeds.length)
        : null;

    intelligenceHistory.push({
      ts: new Date(now).toISOString(),
      avgReliabilityScore: report.avgReliabilityScore,
      activeBuses: snapshot.buses.length,
      delayedBuses,
      bunchedPairs: report.totalBunchingPairs,
      avgSpeedKmh,
    });
    if (intelligenceHistory.length > HISTORY_MAX_POINTS) {
      intelligenceHistory = intelligenceHistory.slice(-HISTORY_MAX_POINTS);
    }

    fs.mkdirSync(path.dirname(HISTORY_FILE), { recursive: true });
    const tmp = `${HISTORY_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(intelligenceHistory));
    fs.renameSync(tmp, HISTORY_FILE);
  } catch {
    // Non-fatal trend persistence failure
  }
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  const rawTrustProxy = process.env.TRUST_PROXY_HOPS;
  if (rawTrustProxy === 'false' || rawTrustProxy === '0') {
    app.set('trust proxy', false);
  } else if (rawTrustProxy && Number.isFinite(Number(rawTrustProxy))) {
    app.set('trust proxy', Math.max(0, Math.floor(Number(rawTrustProxy))));
  } else {
    app.set('trust proxy', 1);
  }
  app.use(express.json({ limit: '64kb' }));

  // Browser security headers (no X-Frame-Options so embedded preview iframe works)
  app.use((_req: Request, res: Response, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('Permissions-Policy', 'geolocation=(self), microphone=(self), camera=(), payment=(), usb=()');
    next();
  });

  // CORS headers for public /api/* endpoints; omit wildcard origin on /api/auth/* routes
  app.use('/api', (req: Request, res: Response, next) => {
    recordApiRequest();
    if (!req.path.startsWith('/auth')) {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Prime APSRTC GTFS static + live data immediately on boot, then poll every 12 seconds
  pollAndBroadcast(true).catch((err) => {
    apsrtcFeed.recordHealthError(
      err instanceof Error ? `Initial poll failed: ${err.message}` : 'Initial poll failed'
    );
    console.error('Initial APSRTC live poll failed:', err);
  });

  setInterval(() => {
    pollAndBroadcast(false).catch((err) => {
      apsrtcFeed.recordHealthError(
        err instanceof Error ? `Scheduled poll failed: ${err.message}` : 'Scheduled poll failed'
      );
    });
  }, 12000);

  // --- Live Visakhapatnam APSRTC GTFS + GTFS-Realtime API ---

  app.get('/api/health', (_req: Request, res: Response) => {
    const snap = apsrtcFeed.getSnapshot();
    const healthMetrics = apsrtcFeed.getHealthMetrics();
    const sseMeta = getSseThrottleState();
    const mem = process.memoryUsage();
    const rpm = getRequestsPerMinute();
    const feedAgeSec = healthMetrics.feedTimeAgeSeconds;
    const isFeedStale = feedAgeSec === null || feedAgeSec > 180;
    const hasVizagLiveBuses = healthMetrics.vehiclesInVizag > 0;
    const healthStatus: 'ok' | 'down' | 'starting' = !healthMetrics.hasCompletedInitialPoll
      ? 'starting'
      : !isFeedStale && hasVizagLiveBuses
        ? 'ok'
        : 'down';
    const httpStatus = healthStatus === 'down' ? 503 : 200;
    const uptimeSeconds = Math.max(0, Math.round((Date.now() - SERVER_STARTED_AT_MS) / 1000));

    res.status(httpStatus).json({
      ok: healthStatus === 'ok',
      status: healthStatus,
      service: 'BUS_BRO Live APSRTC Telemetry API (Visakhapatnam)',
      time: Math.floor(Date.now() / 1000),
      feed_time_age_seconds: feedAgeSec,
      vehicles_in_feed: healthMetrics.vehiclesInFeed,
      vehicles_in_vizag: healthMetrics.vehiclesInVizag,
      matched_trip_pct: healthMetrics.matchedTripPct,
      dropped_gps_points: healthMetrics.droppedGpsPoints,
      dropped_gps_points_last_poll: healthMetrics.droppedGpsPointsLastPoll,
      last_error: healthMetrics.lastError,
      last_error_at: healthMetrics.lastErrorAt,
      app_version: APP_VERSION,
      uptime_seconds: uptimeSeconds,
      // Existing diagnostic fields retained for compatibility
      feedFresh: snap.feed.isFresh,
      isScheduledFallback: Boolean(snap.feed.isScheduledFallback),
      liveVehicles: snap.buses.filter((b) => b.dataSource === 'live').length,
      scheduledVehicles: snap.buses.filter((b) => b.dataSource === 'scheduled').length,
      vizagVehicles: snap.feed.vizagVehicleCount,
      totalFeedVehicles: snap.feed.totalFeedVehicles,
      connections: sseMeta.activeConnections,
      sseThrottled: sseMeta.throttled,
      sseBroadcastIntervalMs: sseMeta.broadcastIntervalMs,
      sseSoftThreshold: sseMeta.softThreshold,
      sseMaxClients: sseMeta.maxClients,
      rateLimitedCount: totalRateLimitedCount,
      requestsPerMinute: rpm,
      peakRequestsPerMinute,
      memoryRssMb: Math.round(mem.rss / (1024 * 1024)),
      heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024)),
      cachedUsers: usersByEmail.size,
      activeSessions: sessionsByToken.size,
      durableSnapshot: {
        enabled: true,
        restoredCount: runtimeStateRestoredCount,
        lastSavedAt: runtimeStateLastSavedIso,
        crowdReports: crowdReports.size,
        riderSignals: riderSignals.size,
        arrivalConfirmations: arrivalConfirmations.size,
        stopNotes: stopNotes.length,
      },
      tileCacheStats: {
        memoryEntries: tileCache.size,
        diskHits: tileDiskHits,
        staleFallbacks: tileStaleFallbacks,
      },
      timestamp: new Date().toISOString(),
    });
  });

  // Live corridor reliability, observed headway, and bunching intelligence API
  app.get('/api/intelligence', (_req: Request, res: Response) => {
    const snap = apsrtcFeed.getSnapshot();
    const cacheKey = `intelligence:${snap.feed.lastCheckedIso}:${snap.buses.length}`;
    res.setHeader('Cache-Control', 'public, max-age=10');
    sendCachedCompressedJson(_req, res, cacheKey, 15_000, () =>
      computeTransitIntelligence(snap.routes, snap.buses)
    );
  });

  app.get('/api/intelligence/history', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=60');
    sendCachedCompressedJson(
      req,
      res,
      `intel-history:${intelligenceHistory.length}:${lastHistoryRecordedMs}`,
      60_000,
      () => ({
        intervalMinutes: 5,
        points: intelligenceHistory,
      })
    );
  });

  // Real APSRTC Visakhapatnam route schedules & ordered stops (for mobile turn-by-turn navigation)
  const handleScheduleJson = async (req: Request, res: Response) => {
    try {
      await apsrtcFeed.ensureStaticDataLoaded();
      const routeQuery = typeof req.query.route === 'string' ? req.query.route : undefined;
      res.setHeader('Cache-Control', 'public, max-age=60');
      if (!routeQuery) {
        sendCachedCompressedJson(req, res, 'schedule:all', 60_000, () =>
          apsrtcFeed.getSchedulePayload(undefined)
        );
      } else {
        sendCompressedJson(req, res, apsrtcFeed.getSchedulePayload(routeQuery));
      }
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to load APSRTC schedule.json',
      });
    }
  };
  app.get('/schedule.json', handleScheduleJson);
  app.get('/api/schedule.json', handleScheduleJson);

  // Route-snapped GTFS ETA endpoint (matching eta.py & FastAPI /api/eta)
  app.get('/api/eta', async (req: Request, res: Response) => {
    const routeParam = typeof req.query.route === 'string' ? req.query.route.trim() : '';
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon ?? req.query.lng);
    const speedRaw = req.query.speed_kmh ?? req.query.speedKmh;
    const recentSpeedKmh =
      speedRaw !== undefined && speedRaw !== '' && Number.isFinite(Number(speedRaw))
        ? Number(speedRaw)
        : null;

    if (!routeParam || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      res.status(400).json({ error: 'route, lat, and lon query parameters are required' });
      return;
    }

    try {
      await apsrtcFeed.ensureStaticDataLoaded();
      const schedule = apsrtcFeed.getSchedulePayload(routeParam);
      const q = routeParam.toLowerCase();
      const matched =
        schedule.routes.find(
          (r) => r.routeNumber.toLowerCase() === q || r.routeId.toLowerCase() === q
        ) ?? schedule.routes[0];

      if (!matched) {
        res.status(404).json({ error: `APSRTC route '${routeParam}' not found` });
        return;
      }

      const stopIdParam = typeof req.query.stop_id === 'string' ? req.query.stop_id.trim() : '';
      const stopIdxRaw = req.query.stop_index ?? req.query.stopIndex;
      let targetIdx =
        stopIdxRaw !== undefined && stopIdxRaw !== '' && Number.isInteger(Number(stopIdxRaw))
          ? Number(stopIdxRaw)
          : -1;
      if (targetIdx < 0 && stopIdParam) {
        targetIdx = matched.stops.findIndex((s) => s.id === stopIdParam);
      }
      if (targetIdx < 0) {
        targetIdx = matched.stops.length - 1;
      }
      if (targetIdx < 0 || targetIdx >= matched.stops.length) {
        res.status(400).json({ error: 'Target stop index out of range' });
        return;
      }

      const stopPoints = matched.stops.map((s) => ({ lat: s.lat, lng: s.lng }));
      const eta = computeSnappedEtaSeconds(stopPoints, lat, lon, targetIdx, recentSpeedKmh);
      if (!eta) {
        res.json({
          routeNumber: matched.routeNumber,
          stop: matched.stops[targetIdx],
          on_route: false,
          eta: null,
        });
        return;
      }

      res.json({
        routeNumber: matched.routeNumber,
        stop: matched.stops[targetIdx],
        on_route: true,
        eta: {
          ...eta,
          formatted: formatSnappedEta(eta.eta_s),
        },
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to compute route ETA',
      });
    }
  });

  // Validated server-side OpenStreetMap tile proxy with bounded memory + persistent disk cache
  // and stale fallback when upstream OSM hiccups or mobile networks drop.
  const tileCache = new Map<string, { buf: Buffer; contentType: string; at: number }>();
  const TILE_CACHE_MAX = 400;
  const TILE_CACHE_TTL_MS = 1000 * 60 * 30;
  const TILE_DISK_DIR = path.resolve(process.cwd(), '.cache', 'tiles');
  const TILE_DISK_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
  const TILE_DISK_MAX_FILES = 2_500;
  let tileDiskHits = 0;
  let tileStaleFallbacks = 0;
  let tileWritesSincePrune = 0;

  try {
    fs.mkdirSync(TILE_DISK_DIR, { recursive: true });
  } catch {
    // Disk cache optional if filesystem is read-only
  }

  function getDiskTilePath(z: number, x: number, y: number): string {
    return path.join(TILE_DISK_DIR, `${z}_${x}_${y}.png`);
  }

  function pruneDiskTilesIfNeeded(): void {
    tileWritesSincePrune += 1;
    if (tileWritesSincePrune < 150) return;
    tileWritesSincePrune = 0;
    try {
      const files = fs.readdirSync(TILE_DISK_DIR);
      if (files.length <= TILE_DISK_MAX_FILES) return;
      const stats = files
        .filter((name) => /^\d+_\d+_\d+\.png$/.test(name))
        .map((name) => {
          const full = path.join(TILE_DISK_DIR, name);
          try {
            return { full, mtimeMs: fs.statSync(full).mtimeMs };
          } catch {
            return null;
          }
        })
        .filter((entry): entry is { full: string; mtimeMs: number } => entry !== null)
        .sort((a, b) => a.mtimeMs - b.mtimeMs);
      const excess = stats.length - Math.floor(TILE_DISK_MAX_FILES * 0.85);
      for (let i = 0; i < excess; i += 1) {
        try {
          fs.unlinkSync(stats[i].full);
        } catch {
          // Ignore individual unlink failures
        }
      }
    } catch {
      // Ignore prune failures
    }
  }

  app.get('/api/tiles/osm/:z/:x/:y.png', async (req: Request, res: Response) => {
    const z = Number.parseInt(req.params.z, 10);
    const x = Number.parseInt(req.params.x, 10);
    const y = Number.parseInt(req.params.y, 10);

    if (
      !Number.isInteger(z) ||
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      z < 0 ||
      z > 19
    ) {
      res.status(400).end();
      return;
    }

    const maxTile = 2 ** z;
    if (x < 0 || x >= maxTile || y < 0 || y >= maxTile) {
      res.status(400).end();
      return;
    }

    const key = `${z}/${x}/${y}`;
    const cached = tileCache.get(key);
    if (cached && Date.now() - cached.at < TILE_CACHE_TTL_MS) {
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('X-Tile-Cache', 'memory');
      res.send(cached.buf);
      return;
    }

    const diskPath = getDiskTilePath(z, x, y);
    let staleDiskBuf: Buffer | null = null;
    try {
      const st = fs.statSync(diskPath);
      const buf = fs.readFileSync(diskPath);
      if (buf.length > 0) {
        if (Date.now() - st.mtimeMs < TILE_DISK_TTL_MS) {
          tileDiskHits += 1;
          if (tileCache.size >= TILE_CACHE_MAX) {
            const oldestKey = tileCache.keys().next().value;
            if (oldestKey) tileCache.delete(oldestKey);
          }
          tileCache.set(key, { buf, contentType: 'image/png', at: Date.now() });
          res.setHeader('Content-Type', 'image/png');
          res.setHeader('Cache-Control', 'public, max-age=86400');
          res.setHeader('X-Tile-Cache', 'disk');
          res.send(buf);
          return;
        }
        staleDiskBuf = buf;
      }
    } catch {
      // Cache miss on disk
    }

    try {
      const upstreamUrl = `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
      const upstream = await fetch(upstreamUrl, {
        headers: {
          'User-Agent': 'BUS_BRO-VizagTracker/1.0 (https://github.com/reclaimchennai/apsrtc)',
          Accept: 'image/png,image/*;q=0.8',
        },
        signal: AbortSignal.timeout(10_000),
      });

      if (!upstream.ok) {
        if (staleDiskBuf || cached?.buf) {
          tileStaleFallbacks += 1;
          res.setHeader('Content-Type', 'image/png');
          res.setHeader('Cache-Control', 'public, max-age=3600');
          res.setHeader('X-Tile-Cache', 'stale');
          res.send(staleDiskBuf ?? cached!.buf);
          return;
        }
        res.status(upstream.status).end();
        return;
      }

      const contentType = upstream.headers.get('content-type') || 'image/png';
      const buf = Buffer.from(await upstream.arrayBuffer());

      if (tileCache.size >= TILE_CACHE_MAX) {
        const oldestKey = tileCache.keys().next().value;
        if (oldestKey) tileCache.delete(oldestKey);
      }
      tileCache.set(key, { buf, contentType, at: Date.now() });

      try {
        const tmpPath = `${diskPath}.${process.pid}.tmp`;
        fs.writeFileSync(tmpPath, buf);
        fs.renameSync(tmpPath, diskPath);
        pruneDiskTilesIfNeeded();
      } catch {
        // Disk persistence failure is non-fatal
      }

      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('X-Tile-Cache', 'upstream');
      res.send(buf);
    } catch {
      if (staleDiskBuf || cached?.buf) {
        tileStaleFallbacks += 1;
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.setHeader('X-Tile-Cache', 'stale');
        res.send(staleDiskBuf ?? cached!.buf);
        return;
      }
      res.status(502).end();
    }
  });

  // Vizag Bus Finder API compatible endpoints (/api/static-data, /api/live, /api/refresh)
  app.get('/api/static-data', async (req: Request, res: Response) => {
    await apsrtcFeed.ensureStaticDataLoaded();
    if (!apsrtcFeed.hasStaticData()) {
      res.status(502).json({
        detail: `Could not load APSRTC static GTFS: ${apsrtcFeed.getStaticLoadError() || 'Unavailable'}`,
      });
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    sendCachedCompressedJson(req, res, 'static-data', 300_000, () =>
      apsrtcFeed.getStaticDataPayload()
    );
  });

  app.get('/api/live', async (req: Request, res: Response) => {
    const currentKey = `live:${apsrtcFeed.getSnapshot().feed.lastCheckedIso ?? ''}`;
    const warmKey = staticPayloadCache.has(currentKey) ? currentKey : latestWarmLiveCacheKey;
    const warmEntry = warmKey ? staticPayloadCache.get(warmKey) : undefined;
    res.setHeader('Cache-Control', 'no-cache');

    // Serve warm pre-gzipped payload immediately (~2-15ms) and refresh silently in background if stale
    if (warmEntry && warmKey) {
      if (!apsrtcFeed.isLiveCacheFresh()) {
        void pollAndBroadcast(false).catch(() => {});
      }
      sendCachedCompressedJson(req, res, warmKey, Number.MAX_SAFE_INTEGER, () => null);
      return;
    }

    if (!apsrtcFeed.isLiveCacheFresh()) {
      await pollAndBroadcast(false);
    }
    const cacheKey = `live:${apsrtcFeed.getSnapshot().feed.lastCheckedIso ?? ''}`;
    const cachedEntry = staticPayloadCache.get(cacheKey);
    if (cachedEntry) {
      sendCachedCompressedJson(req, res, cacheKey, Number.MAX_SAFE_INTEGER, () => null);
      return;
    }
    const payload = apsrtcFeed.getRawLivePayload();
    if (!payload) {
      const errDetail = apsrtcFeed.getSnapshot().feed.error || 'Upstream unreachable';
      res.status(502).json({
        detail: `APSRTC live feed is temporarily unavailable: ${errDetail}`,
      });
      return;
    }
    latestWarmLiveCacheKey = cacheKey;
    sendCachedCompressedJson(req, res, cacheKey, 60_000, () => payload);
  });

  app.get('/api/refresh', refreshRateLimiter, async (req: Request, res: Response) => {
    await pollAndBroadcast(true);
    const cacheKey = `live:${apsrtcFeed.getSnapshot().feed.lastCheckedIso}`;
    const cachedEntry = staticPayloadCache.get(cacheKey);
    res.setHeader('Cache-Control', 'no-cache');
    if (cachedEntry && Date.now() - cachedEntry.cachedAtMs <= 12_000) {
      sendCachedCompressedJson(req, res, cacheKey, 12_000, () => null);
      return;
    }
    const payload = apsrtcFeed.getRawLivePayload();
    if (!payload) {
      const errDetail = apsrtcFeed.getSnapshot().feed.error || 'Upstream unreachable';
      res.status(502).json({
        detail: `APSRTC live feed is temporarily unavailable: ${errDetail}`,
      });
      return;
    }
    sendCachedCompressedJson(req, res, cacheKey, 12_000, () => payload);
  });

  app.post('/api/live/refresh', refreshRateLimiter, async (_req: Request, res: Response) => {
    const snapshot = await pollAndBroadcast(true);
    res.json(snapshot);
  });

  app.get('/api/routes', async (req: Request, res: Response) => {
    await apsrtcFeed.ensureStaticDataLoaded();
    res.setHeader('Cache-Control', 'public, max-age=60');
    sendCachedCompressedJson(req, res, 'routes', 60_000, () => ({
      routes: apsrtcFeed.getSnapshot().routes,
    }));
  });

  app.get('/api/stops', async (req: Request, res: Response) => {
    await apsrtcFeed.ensureStaticDataLoaded();
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    sendCachedCompressedJson(req, res, 'stops', 300_000, () => ({
      stops: apsrtcFeed.getVizagStops(),
    }));
  });

  app.get('/api/stops/:stopId/arrivals', async (req: Request, res: Response) => {
    await apsrtcFeed.ensureStaticDataLoaded();
    const stopId = req.params.stopId;
    const stop = apsrtcFeed.getStopById(stopId);
    if (!stop) {
      res.status(404).json({ error: 'Bus stop not found in Visakhapatnam' });
      return;
    }
    const maxResults = Math.min(20, Math.max(1, Number(req.query.limit) || 3));
    const arrivals = apsrtcFeed.getStopArrivals(stopId, maxResults);
    res.json({
      stop,
      arrivals,
      feed: apsrtcFeed.getSnapshot().feed,
    });
  });

  app.get('/api/boundary', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    sendCachedCompressedJson(req, res, 'boundary', 3_600_000, () => VIZAG_BOUNDARY_GEOJSON);
  });

  app.get('/api/buses', async (req: Request, res: Response) => {
    let snapshot = apsrtcFeed.getSnapshot();
    if (!snapshot.feed.feedTimeEpoch && !snapshot.feed.error) {
      snapshot = await pollAndBroadcast(true);
    }
    const routeId = typeof req.query.routeId === 'string' ? req.query.routeId : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const isUnfiltered = (!routeId || routeId === 'all') && (!status || status === 'all');

    if (isUnfiltered) {
      const entry = buildOrGetCachedBusesPayload(snapshot);
      res.setHeader('ETag', entry.etag);
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Cache-Control', 'no-cache');
      if (req.headers['if-none-match'] === entry.etag) {
        res.status(304).end();
        return;
      }
      const acceptEncoding = String(req.headers['accept-encoding'] || '');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (/\bgzip\b/i.test(acceptEncoding)) {
        res.setHeader('Content-Encoding', 'gzip');
        res.send(entry.gzip);
      } else {
        res.send(entry.json);
      }
      return;
    }

    let buses = snapshot.buses;
    if (routeId && routeId !== 'all') {
      buses = buses.filter((b) => b.routeId === routeId);
    }
    if (status && status !== 'all') {
      buses = buses.filter((b) => b.status === status);
    }

    sendCompressedJson(req, res, {
      buses,
      routes: snapshot.routes,
      alerts: snapshot.alerts,
      feed: snapshot.feed,
      simulation: snapshot.simulation,
    });
  });

  app.get('/api/buses/:id', (req: Request, res: Response) => {
    const snapshot = apsrtcFeed.getSnapshot();
    const bus = snapshot.buses.find((b) => b.id === req.params.id);
    if (!bus) {
      res.status(404).json({ error: 'Bus not found' });
      return;
    }
    res.json({ bus, serverTime: snapshot.simulation.serverTime });
  });

  app.get('/api/alerts', (_req: Request, res: Response) => {
    const snapshot = apsrtcFeed.getSnapshot();
    res.json({ alerts: snapshot.alerts });
  });

  app.get('/api/stream', (req: Request, res: Response) => {
    if (sseClients.size >= SSE_MAX_CLIENTS) {
      const retryAfterSec = 10 + Math.floor(Math.random() * 11);
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(503).json({
        error: 'Live stream capacity reached under heavy traffic. Retrying shortly.',
        throttled: true,
        retryAfterSec,
      });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const prevThrottled = getSseThrottleState().throttled;
    sseClients.add(res);
    const meta = getSseThrottleState();
    apsrtcFeed.setActiveConnections(meta.activeConnections);

    const retryMs = meta.throttled ? 15_000 : 5_000;
    res.write(`retry: ${retryMs}\nevent: stream_meta\ndata: ${JSON.stringify(meta)}\n\n`);

    const skipSnapshot = req.query.skipSnapshot === '1' || req.query.skipSnapshot === 'true';
    if (!skipSnapshot) {
      const initialSnapshot = apsrtcFeed.getSnapshot();
      res.write(`event: fleet_update\ndata: ${JSON.stringify(initialSnapshot)}\n\n`);
    }

    if (prevThrottled !== meta.throttled) {
      broadcastStreamMeta();
    }

    const keepAlive = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 20000);

    req.on('close', () => {
      clearInterval(keepAlive);
      const wasThrottled = getSseThrottleState().throttled;
      sseClients.delete(res);
      const nextMeta = getSseThrottleState();
      apsrtcFeed.setActiveConnections(Math.max(1, nextMeta.activeConnections));
      if (wasThrottled !== nextMeta.throttled) {
        broadcastStreamMeta();
      }
    });
  });

  app.post('/api/simulation', controlRateLimiter, async (req: Request, res: Response) => {
    const { running } = req.body ?? {};
    if (typeof running === 'boolean') {
      apsrtcFeed.setPollingEnabled(running);
    }
    const snapshot = apsrtcFeed.getSnapshot();
    broadcastSnapshot(snapshot);
    res.json(snapshot);
  });

  app.post('/api/simulation/incident', reportRateLimiter, (req: Request, res: Response) => {
    const { busId, delayMinutes, reason } = req.body ?? {};
    if (typeof busId !== 'string' || !busId.trim()) {
      res.status(400).json({ error: 'busId is required' });
      return;
    }
    const clampedDelay =
      typeof delayMinutes === 'number' && Number.isFinite(delayMinutes)
        ? Math.max(2, Math.min(45, Math.round(delayMinutes)))
        : 10;
    const safeReason = typeof reason === 'string' ? reason.slice(0, 140) : undefined;
    const alert = apsrtcFeed.addManualAlert(busId, clampedDelay, safeReason);
    if (!alert) {
      res.status(404).json({ error: 'Target bus not found' });
      return;
    }
    const snapshot = apsrtcFeed.getSnapshot();
    broadcastSnapshot(snapshot);
    res.status(201).json({ alert, snapshot });
  });

  app.post('/api/reports', reportRateLimiter, (req: Request, res: Response) => {
    const { routeId, severity, title, detail } = req.body ?? {};
    if (typeof routeId !== 'string' || !routeId.trim()) {
      res.status(400).json({ error: 'routeId is required' });
      return;
    }
    const safeSeverity =
      severity === 'disruption' || severity === 'delay' || severity === 'advisory'
        ? severity
        : 'delay';
    const safeTitle =
      typeof title === 'string' && title.trim() ? title.trim().slice(0, 140) : 'Commuter report';
    const safeDetail =
      typeof detail === 'string' && detail.trim()
        ? detail.trim().slice(0, 260)
        : 'Incident reported from live navigation.';

    const alert = apsrtcFeed.addRouteIncidentAlert(routeId.trim(), safeSeverity, safeTitle, safeDetail);
    const snapshot = apsrtcFeed.getSnapshot();
    broadcastSnapshot(snapshot);
    res.status(201).json({ alert, snapshot });
  });

  app.post('/api/simulation/resolve-alert', controlRateLimiter, (req: Request, res: Response) => {
    const { alertId } = req.body ?? {};
    if (typeof alertId !== 'string' || !alertId.trim()) {
      res.status(400).json({ error: 'alertId is required' });
      return;
    }
    const ok = apsrtcFeed.resolveAlert(alertId);
    if (!ok) {
      res.status(404).json({ error: 'Alert not found' });
      return;
    }
    const snapshot = apsrtcFeed.getSnapshot();
    broadcastSnapshot(snapshot);
    res.json({ snapshot });
  });

  app.post('/api/simulation/reset', controlRateLimiter, async (_req: Request, res: Response) => {
    const snapshot = await pollAndBroadcast(true);
    res.json(snapshot);
  });

  // --- Lightweight Rider Crowd Reports API (Seats / Standing / Full, 45m TTL) ---
  const CROWD_TTL_MS = 45 * 60 * 1000;
  const crowdReports = new Map<
    string,
    { busId: string; routeCode: string; level: 'seats' | 'standing' | 'full'; reportedAtMs: number; count: number }
  >();

  app.get('/api/crowd-reports', (_req: Request, res: Response) => {
    const now = Date.now();
    const list: { busId: string; routeCode: string; level: string; reportedAt: string; count: number }[] = [];
    for (const [id, item] of crowdReports.entries()) {
      if (now - item.reportedAtMs > CROWD_TTL_MS) {
        crowdReports.delete(id);
        continue;
      }
      list.push({
        busId: item.busId,
        routeCode: item.routeCode,
        level: item.level,
        reportedAt: new Date(item.reportedAtMs).toISOString(),
        count: item.count,
      });
    }
    res.json({ reports: list });
  });

  app.post('/api/crowd-reports', reportRateLimiter, (req: Request, res: Response) => {
    const { busId, routeCode, level } = req.body ?? {};
    if (typeof busId !== 'string' || !busId.trim() || busId.length > 100) {
      res.status(400).json({ error: 'Valid busId is required.' });
      return;
    }
    if (level !== 'seats' && level !== 'standing' && level !== 'full') {
      res.status(400).json({ error: 'level must be seats, standing, or full.' });
      return;
    }
    const cleanBusId = busId.trim();
    const cleanRoute = typeof routeCode === 'string' ? routeCode.trim().slice(0, 24) : '';
    const existing = crowdReports.get(cleanBusId);
    const now = Date.now();
    const nextCount =
      existing && now - existing.reportedAtMs <= CROWD_TTL_MS && existing.level === level
        ? existing.count + 1
        : 1;
    const entry = {
      busId: cleanBusId,
      routeCode: cleanRoute,
      level,
      reportedAtMs: now,
      count: nextCount,
    };
    setBoundedMapEntry(crowdReports, cleanBusId, entry);
    scheduleSaveRuntimeState();
    res.status(201).json({
      report: {
        busId: entry.busId,
        routeCode: entry.routeCode,
        level: entry.level,
        reportedAt: new Date(entry.reportedAtMs).toISOString(),
        count: entry.count,
      },
    });
  });

  // --- Lightweight Rider Signals, Arrival Confirmations & Stop Notes API ---
  const SIGNAL_TTL_MS = 45 * 60 * 1000;
  const CONFIRM_TTL_MS = 60 * 60 * 1000;
  const NOTE_TTL_MS = 2 * 60 * 60 * 1000;

  const VALID_SIGNAL_TAGS = new Set(['traffic', 'ac_ok', 'ac_off', 'breakdown', 'missed_stop']);
  const riderSignals = new Map<
    string,
    { busId: string; routeCode: string; tag: string; reportedAtMs: number; count: number }
  >();
  const arrivalConfirmations = new Map<
    string,
    { key: string; routeId: string; stopId: string; up: number; down: number; updatedAtMs: number }
  >();
  const stopNotes: Array<{ id: string; stopId: string; text: string; createdAtMs: number }> = [];

  // Atomic, debounced persistence for non-PII community reports across restarts
  const RUNTIME_STATE_DIR = path.resolve(process.cwd(), '.cache');
  const RUNTIME_STATE_PATH = path.join(RUNTIME_STATE_DIR, 'runtime-state.json');
  let runtimeStateRestoredCount = 0;
  let runtimeStateLastSavedIso: string | null = null;
  let runtimeSaveTimer: ReturnType<typeof setTimeout> | null = null;

  const restoreRuntimeState = () => {
    try {
      if (!fs.existsSync(RUNTIME_STATE_PATH)) return;
      const raw = JSON.parse(fs.readFileSync(RUNTIME_STATE_PATH, 'utf8')) as {
        crowdReports?: Array<{ busId: string; routeCode: string; level: 'seats' | 'standing' | 'full'; reportedAtMs: number; count: number }>;
        riderSignals?: Array<{ busId: string; routeCode: string; tag: string; reportedAtMs: number; count: number }>;
        arrivalConfirmations?: Array<{ key: string; routeId: string; stopId: string; up: number; down: number; updatedAtMs: number }>;
        stopNotes?: Array<{ id: string; stopId: string; text: string; createdAtMs: number }>;
      };
      const now = Date.now();
      let restored = 0;
      for (const item of raw.crowdReports ?? []) {
        if (item?.busId && now - item.reportedAtMs <= CROWD_TTL_MS && (item.level === 'seats' || item.level === 'standing' || item.level === 'full')) {
          setBoundedMapEntry(crowdReports, item.busId, item);
          restored += 1;
        }
      }
      for (const item of raw.riderSignals ?? []) {
        if (item?.busId && VALID_SIGNAL_TAGS.has(item.tag) && now - item.reportedAtMs <= SIGNAL_TTL_MS) {
          setBoundedMapEntry(riderSignals, `${item.busId}:${item.tag}`, item);
          restored += 1;
        }
      }
      for (const item of raw.arrivalConfirmations ?? []) {
        if (item?.key && now - item.updatedAtMs <= CONFIRM_TTL_MS) {
          setBoundedMapEntry(arrivalConfirmations, item.key, item);
          restored += 1;
        }
      }
      for (const note of raw.stopNotes ?? []) {
        if (note?.id && note.stopId && note.text && now - note.createdAtMs <= NOTE_TTL_MS) {
          stopNotes.push(note);
          restored += 1;
        }
      }
      if (stopNotes.length > 150) stopNotes.length = 150;
      runtimeStateRestoredCount = restored;
    } catch {
      // Ignore corrupt snapshot files; start fresh cleanly
    }
  };

  const flushRuntimeState = () => {
    try {
      fs.mkdirSync(RUNTIME_STATE_DIR, { recursive: true });
      const now = Date.now();
      const payload = {
        savedAt: new Date(now).toISOString(),
        crowdReports: Array.from(crowdReports.values()).filter((x) => now - x.reportedAtMs <= CROWD_TTL_MS),
        riderSignals: Array.from(riderSignals.values()).filter((x) => now - x.reportedAtMs <= SIGNAL_TTL_MS),
        arrivalConfirmations: Array.from(arrivalConfirmations.values()).filter((x) => now - x.updatedAtMs <= CONFIRM_TTL_MS),
        stopNotes: stopNotes.filter((n) => now - n.createdAtMs <= NOTE_TTL_MS).slice(0, 150),
      };
      const tmpPath = `${RUNTIME_STATE_PATH}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmpPath, RUNTIME_STATE_PATH);
      runtimeStateLastSavedIso = payload.savedAt;
    } catch {
      // Best-effort snapshot write; never interrupt API responses
    }
  };

  const scheduleSaveRuntimeState = () => {
    if (runtimeSaveTimer) return;
    runtimeSaveTimer = setTimeout(() => {
      runtimeSaveTimer = null;
      flushRuntimeState();
    }, 1_500);
    if (typeof runtimeSaveTimer.unref === 'function') runtimeSaveTimer.unref();
  };

  restoreRuntimeState();

  app.get('/api/rider-signals', (req: Request, res: Response) => {
    const now = Date.now();
    const signalList: Array<{ busId: string; routeCode: string; tag: string; reportedAt: string; count: number }> = [];
    for (const [k, item] of riderSignals.entries()) {
      if (now - item.reportedAtMs > SIGNAL_TTL_MS) {
        riderSignals.delete(k);
        continue;
      }
      signalList.push({
        busId: item.busId,
        routeCode: item.routeCode,
        tag: item.tag,
        reportedAt: new Date(item.reportedAtMs).toISOString(),
        count: item.count,
      });
    }

    const confirmList: Array<{
      key: string;
      routeId: string;
      stopId: string;
      up: number;
      down: number;
      updatedAt: string;
    }> = [];
    for (const [k, item] of arrivalConfirmations.entries()) {
      if (now - item.updatedAtMs > CONFIRM_TTL_MS) {
        arrivalConfirmations.delete(k);
        continue;
      }
      confirmList.push({
        key: item.key,
        routeId: item.routeId,
        stopId: item.stopId,
        up: item.up,
        down: item.down,
        updatedAt: new Date(item.updatedAtMs).toISOString(),
      });
    }

    const filterStopId = typeof req.query.stopId === 'string' ? req.query.stopId.trim() : '';
    const activeNotes = stopNotes.filter((n) => now - n.createdAtMs <= NOTE_TTL_MS);
    if (activeNotes.length !== stopNotes.length) {
      stopNotes.splice(0, stopNotes.length, ...activeNotes);
    }
    const notesOut = (filterStopId ? activeNotes.filter((n) => n.stopId === filterStopId) : activeNotes)
      .slice(0, 40)
      .map((n) => ({
        id: n.id,
        stopId: n.stopId,
        text: n.text,
        createdAt: new Date(n.createdAtMs).toISOString(),
      }));

    res.json({ signals: signalList, confirmations: confirmList, notes: notesOut });
  });

  app.post('/api/rider-signals', reportRateLimiter, (req: Request, res: Response) => {
    const { busId, routeCode, tag } = req.body ?? {};
    if (typeof busId !== 'string' || !busId.trim() || busId.length > 100) {
      res.status(400).json({ error: 'Valid busId is required.' });
      return;
    }
    if (typeof tag !== 'string' || !VALID_SIGNAL_TAGS.has(tag)) {
      res.status(400).json({ error: 'Invalid signal tag.' });
      return;
    }
    const cleanBusId = busId.trim();
    const cleanRoute = typeof routeCode === 'string' ? routeCode.trim().slice(0, 24) : '';
    const mapKey = `${cleanBusId}:${tag}`;
    const existing = riderSignals.get(mapKey);
    const now = Date.now();
    const nextCount = existing && now - existing.reportedAtMs <= SIGNAL_TTL_MS ? existing.count + 1 : 1;
    const entry = { busId: cleanBusId, routeCode: cleanRoute, tag, reportedAtMs: now, count: nextCount };
    setBoundedMapEntry(riderSignals, mapKey, entry);
    scheduleSaveRuntimeState();
    res.status(201).json({
      signal: {
        busId: entry.busId,
        routeCode: entry.routeCode,
        tag: entry.tag,
        reportedAt: new Date(entry.reportedAtMs).toISOString(),
        count: entry.count,
      },
    });
  });

  app.post('/api/arrival-confirm', reportRateLimiter, (req: Request, res: Response) => {
    const { routeId, stopId, vote } = req.body ?? {};
    if (typeof routeId !== 'string' || !routeId.trim() || typeof stopId !== 'string' || !stopId.trim()) {
      res.status(400).json({ error: 'routeId and stopId are required.' });
      return;
    }
    if (vote !== 'up' && vote !== 'down') {
      res.status(400).json({ error: 'vote must be up or down.' });
      return;
    }
    const key = `${routeId.trim().slice(0, 80)}:${stopId.trim().slice(0, 80)}`;
    const now = Date.now();
    const existing = arrivalConfirmations.get(key);
    const fresh = existing && now - existing.updatedAtMs <= CONFIRM_TTL_MS;
    const entry = {
      key,
      routeId: routeId.trim().slice(0, 80),
      stopId: stopId.trim().slice(0, 80),
      up: (fresh ? existing.up : 0) + (vote === 'up' ? 1 : 0),
      down: (fresh ? existing.down : 0) + (vote === 'down' ? 1 : 0),
      updatedAtMs: now,
    };
    setBoundedMapEntry(arrivalConfirmations, key, entry);
    scheduleSaveRuntimeState();
    res.status(201).json({
      confirmation: {
        key: entry.key,
        routeId: entry.routeId,
        stopId: entry.stopId,
        up: entry.up,
        down: entry.down,
        updatedAt: new Date(entry.updatedAtMs).toISOString(),
      },
    });
  });

  app.get('/api/stop-notes', (req: Request, res: Response) => {
    const stopId = typeof req.query.stopId === 'string' ? req.query.stopId.trim() : '';
    const now = Date.now();
    const active = stopNotes.filter((n) => now - n.createdAtMs <= NOTE_TTL_MS);
    const out = (stopId ? active.filter((n) => n.stopId === stopId) : active)
      .slice(0, 20)
      .map((n) => ({
        id: n.id,
        stopId: n.stopId,
        text: n.text,
        createdAt: new Date(n.createdAtMs).toISOString(),
      }));
    res.json({ notes: out });
  });

  app.post('/api/stop-notes', reportRateLimiter, (req: Request, res: Response) => {
    const { stopId, text } = req.body ?? {};
    if (typeof stopId !== 'string' || !stopId.trim() || stopId.length > 80) {
      res.status(400).json({ error: 'Valid stopId is required.' });
      return;
    }
    const cleanText = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, 140) : '';
    if (cleanText.length < 3) {
      res.status(400).json({ error: 'Note must be at least 3 characters.' });
      return;
    }
    const now = Date.now();
    const note = {
      id: `note-${now}-${crypto.randomUUID().slice(0, 6)}`,
      stopId: stopId.trim(),
      text: cleanText,
      createdAtMs: now,
    };
    stopNotes.unshift(note);
    if (stopNotes.length > 150) stopNotes.length = 150;
    scheduleSaveRuntimeState();
    res.status(201).json({
      note: {
        id: note.id,
        stopId: note.stopId,
        text: note.text,
        createdAt: new Date(note.createdAtMs).toISOString(),
      },
    });
  });

  // --- Authentication & Commuter Account API ---

  app.post('/api/auth/register', authRateLimiter, async (req: Request, res: Response) => {
    const { name, email, password } = req.body ?? {};
    const cleanName = typeof name === 'string' ? name.trim().slice(0, 60) : '';
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase().slice(0, 120) : '';
    const cleanPassword = typeof password === 'string' ? password.slice(0, 256) : '';
    // Public sign-ups always receive the least-privileged commuter role
    const cleanRole: UserRole = 'commuter';

    if (cleanName.length < 2) {
      res.status(400).json({ error: 'Please enter a full name (at least 2 characters).' });
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    if (cleanPassword.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters long.' });
      return;
    }
    if (usersByEmail.has(cleanEmail)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    try {
      const salt = crypto.randomBytes(16).toString('hex');
      const passwordHash = await hashPasswordAsync(cleanPassword, salt);
      if (usersByEmail.has(cleanEmail)) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }
      const user: StoredUser = {
        id: `usr-${crypto.randomUUID().slice(0, 8)}`,
        name: cleanName,
        email: cleanEmail,
        role: cleanRole,
        savedRouteIds: [],
        savedStopIds: [],
        passwordSalt: salt,
        passwordHash,
      };
      if (usersByEmail.size >= MAX_USERS) {
        res.status(503).json({
          error: 'Demo registration capacity reached. Please sign in with Google.',
          throttled: true,
        });
        return;
      }
      usersByEmail.set(cleanEmail, user);
      const token = createSessionToken(cleanEmail);
      res.status(201).json({ token, user: sanitizeUser(user) });
    } catch {
      res.status(500).json({ error: 'Unable to create account right now. Please try again.' });
    }
  });

  app.post('/api/auth/login', authRateLimiter, async (req: Request, res: Response) => {
    const { email, password } = req.body ?? {};
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanPassword = typeof password === 'string' ? password.slice(0, 256) : '';

    const user = usersByEmail.get(cleanEmail);
    if (!user) {
      // Equalize timing with a dummy scrypt computation so unknown emails aren't enumerable
      await hashPasswordAsync(cleanPassword || 'invalid', '00000000000000000000000000000000').catch(() => {});
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    try {
      const candidateHash = await hashPasswordAsync(cleanPassword, user.passwordSalt);
      const isMatch = crypto.timingSafeEqual(
        Buffer.from(candidateHash, 'hex'),
        Buffer.from(user.passwordHash, 'hex')
      );
      if (!isMatch) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      const token = createSessionToken(cleanEmail);
      res.json({ token, user: sanitizeUser(user) });
    } catch {
      res.status(500).json({ error: 'Unable to sign in right now. Please try again.' });
    }
  });

  app.get('/api/auth/me', (req: Request, res: Response) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    res.json({ user: sanitizeUser(user) });
  });

  app.put('/api/auth/preferences', authRateLimiter, (req: Request, res: Response) => {
    const user = getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Sign in required to save preferences.' });
      return;
    }
    const { savedRouteIds, savedStopIds } = req.body ?? {};

    if (Array.isArray(savedRouteIds)) {
      user.savedRouteIds = savedRouteIds
        .filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 120)
        .slice(0, 20);
    }
    if (Array.isArray(savedStopIds)) {
      user.savedStopIds = savedStopIds
        .filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 48)
        .slice(0, 30);
    }

    res.json({ user: sanitizeUser(user) });
  });

  app.post('/api/auth/direct', authRateLimiter, (req: Request, res: Response) => {
    const requestedRole: UserRole = req.body?.role === 'dispatcher' ? 'dispatcher' : 'commuter';
    const targetEmail =
      requestedRole === 'dispatcher' ? 'dispatch@busbro.app' : 'commuter@busbro.app';
    const user = usersByEmail.get(targetEmail);
    if (!user) {
      res.status(500).json({ error: 'Direct login account unavailable.' });
      return;
    }
    const token = createSessionToken(user.email);
    res.json({ token, user: { ...sanitizeUser(user), provider: 'direct' } });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      sessionsByToken.delete(authHeader.slice(7).trim());
    }
    res.json({ ok: true });
  });

  // --- Server-Side Gemini AI Live Transit Assistant ---

  app.post('/api/ai/transit-assistant', aiRateLimiter, async (req: Request, res: Response) => {
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (!question) {
      res.status(400).json({ error: 'Please enter a question about Visakhapatnam buses or routes.' });
      return;
    }
    if (question.length > 500) {
      res.status(400).json({ error: 'Please keep your question under 500 characters.' });
      return;
    }

    try {
      await apsrtcFeed.ensureStaticDataLoaded();
      const snapshot = apsrtcFeed.getSnapshot();
      const stops = apsrtcFeed.getVizagStops();
      const result = await askGeminiTransitAssistant(question, snapshot, stops);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gemini AI request failed.';
      const status =
        msg.includes('GEMINI_API_KEY')
          ? 503
          : msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')
            ? 429
            : msg.includes('403') || msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID')
              ? 403
              : 502;
      res.status(status).json({ error: msg });
    }
  });

  // --- Frontend Serving (Vite Middleware in Dev / Static Dist in Prod) ---

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    // Vite 8 still executes transport.connect() in /@vite/client even when hmr/ws are false,
    // which throws "WebSocket closed without opened." behind proxies that block HMR sockets.
    app.get('/@vite/client', async (_req: Request, res: Response, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result?.code) {
          next();
          return;
        }
        const patched = result.code
          .replace(
            'transport.connect(createHMRHandler(handleMessage));',
            '/* HMR disabled: skip unused Vite WebSocket connection */'
          )
          .replace('await wsTransport.connect(handlers);', '/* HMR disabled: no-op connect */')
          .replace('wsTransport.send(data);', '/* HMR disabled: no-op send */')
          .replace('await wsTransport.disconnect();', '/* HMR disabled: no-op disconnect */')
          .replace(
            'else throw new SendBeforeConnectError("send was called before connect");',
            'else return; /* HMR disabled */'
          )
          .replace(
            'else throw new SendBeforeConnectError("invoke was called before connect");',
            'else return; /* HMR disabled */'
          );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(patched);
      } catch {
        next();
      }
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`BUS_BRO Live APSRTC server listening on http://0.0.0.0:${PORT}`);
  });
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 30_000;
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection guarded:', reason instanceof Error ? reason.message : String(reason));
});
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception guarded:', err.message);
});

startServer().catch((err) => {
  console.error('Failed to start BUS_BRO server:', err);
  process.exit(1);
});

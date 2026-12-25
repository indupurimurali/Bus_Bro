import assert from 'node:assert/strict';
import test from 'node:test';

const BASE_URL = process.env.API_TEST_BASE_URL || 'http://127.0.0.1:3000';

async function isServerReachable(): Promise<boolean> {
  try {
    const res = await fetch(`${BASE_URL}/api/health`, { signal: AbortSignal.timeout(2500) });
    return res.status === 200 || res.status === 503;
  } catch {
    return false;
  }
}

test('live server API smoke checks (health, intelligence, gzip, validation)', async (t) => {
  if (!(await isServerReachable())) {
    t.skip(`Local server not reachable at ${BASE_URL}`);
    return;
  }

  // Health & intelligence (returns 503 when upstream GPS is stale > 180s or 0 live Vizag buses)
  const healthRes = await fetch(`${BASE_URL}/api/health`);
  assert.ok(healthRes.status === 200 || healthRes.status === 503);
  const health = (await healthRes.json()) as {
    ok: boolean;
    status: 'ok' | 'down' | 'starting';
    feed_time_age_seconds: number | null;
    vehicles_in_feed: number;
    vehicles_in_vizag: number;
    matched_trip_pct: number;
    dropped_gps_points: number;
    last_error: string | null;
    last_error_at: string | null;
    app_version: string;
    uptime_seconds: number;
    tileCacheStats?: { memoryEntries: number };
    durableSnapshot?: { enabled: boolean };
  };
  assert.ok(['ok', 'down', 'starting'].includes(health.status));
  if (health.status === 'down') {
    assert.equal(healthRes.status, 503);
    assert.equal(health.ok, false);
  } else if (health.status === 'ok') {
    assert.equal(healthRes.status, 200);
    assert.equal(health.ok, true);
    assert.ok(health.vehicles_in_vizag > 0);
    assert.ok(health.feed_time_age_seconds !== null && health.feed_time_age_seconds <= 180);
  }
  assert.equal(typeof health.vehicles_in_feed, 'number');
  assert.equal(typeof health.vehicles_in_vizag, 'number');
  assert.equal(typeof health.matched_trip_pct, 'number');
  assert.equal(typeof health.dropped_gps_points, 'number');
  assert.equal(typeof health.app_version, 'string');
  assert.equal(typeof health.uptime_seconds, 'number');
  assert.equal(health.durableSnapshot?.enabled, true);
  assert.equal(typeof health.tileCacheStats?.memoryEntries, 'number');

  const intelRes = await fetch(`${BASE_URL}/api/intelligence`);
  assert.equal(intelRes.status, 200);
  const intel = (await intelRes.json()) as {
    totalActiveRoutes: number;
    avgReliabilityScore: number;
    corridors: unknown[];
  };
  assert.ok(Array.isArray(intel.corridors));
  assert.ok(intel.avgReliabilityScore >= 0 && intel.avgReliabilityScore <= 100);

  // Input validation & error status codes
  const badTile = await fetch(`${BASE_URL}/api/tiles/osm/99/0/0.png`);
  assert.equal(badTile.status, 400);

  const badStop = await fetch(`${BASE_URL}/api/stops/nonexistent-stop-xyz/arrivals`);
  assert.equal(badStop.status, 404);

  const badBus = await fetch(`${BASE_URL}/api/buses/nonexistent-bus-xyz`);
  assert.equal(badBus.status, 404);

  const unauthMe = await fetch(`${BASE_URL}/api/auth/me`);
  assert.equal(unauthMe.status, 401);

  const badAi = await fetch(`${BASE_URL}/api/ai/transit-assistant`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(badAi.status, 400);

  // Gzip compression check on /api/live (note: node fetch auto-decompresses, so inspect content-encoding header)
  const liveRes = await fetch(`${BASE_URL}/api/live`, {
    headers: { 'Accept-Encoding': 'gzip' },
  });
  assert.equal(liveRes.status, 200);
  assert.equal(liveRes.headers.get('content-encoding'), 'gzip');
  await liveRes.arrayBuffer();
});

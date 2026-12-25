import assert from 'node:assert/strict';
import test from 'node:test';

const BASE_URL = process.env.API_TEST_BASE_URL || 'http://127.0.0.1:3000';

function randomTestIp(): string {
  const a = 1 + Math.floor(Math.random() * 250);
  const b = 1 + Math.floor(Math.random() * 250);
  return `198.51.${a}.${b}`;
}

async function isServerReachable(): Promise<boolean> {
  try {
    const res = await fetch(`${BASE_URL}/api/health`, { signal: AbortSignal.timeout(2500) });
    return res.status === 200 || res.status === 503;
  } catch {
    return false;
  }
}

test('resilience: CORS scoping, cache-first live gzip, and ETag 304', async (t) => {
  if (!(await isServerReachable())) {
    t.skip(`Local server not reachable at ${BASE_URL}`);
    return;
  }

  const authRes = await fetch(`${BASE_URL}/api/auth/me`);
  assert.equal(authRes.status, 401);
  assert.equal(authRes.headers.get('access-control-allow-origin'), null);

  const liveRes = await fetch(`${BASE_URL}/api/live`, {
    headers: { 'Accept-Encoding': 'gzip' },
  });
  assert.equal(liveRes.status, 200);
  assert.equal(liveRes.headers.get('access-control-allow-origin'), '*');
  assert.equal(liveRes.headers.get('content-encoding'), 'gzip');
  const etag = liveRes.headers.get('etag');
  assert.ok(etag && etag.length > 4);
  await liveRes.arrayBuffer();

  const revalRes = await fetch(`${BASE_URL}/api/live`, {
    headers: { 'Accept-Encoding': 'gzip', 'If-None-Match': etag },
  });
  assert.equal(revalRes.status, 304);
});

test('resilience: trust proxy blocks leftmost X-Forwarded-For spoofing on AI limiter', async (t) => {
  if (!(await isServerReachable())) {
    t.skip(`Local server not reachable at ${BASE_URL}`);
    return;
  }

  const fixedProxyIp = randomTestIp();
  const statuses: number[] = [];
  let sawRetryAfter = false;
  for (let i = 0; i < 18; i++) {
    const res = await fetch(`${BASE_URL}/api/ai/transit-assistant`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': `203.0.113.${(i % 200) + 1}, ${fixedProxyIp}`,
      },
      body: '{}',
    });
    statuses.push(res.status);
    if (res.status === 429 && Number(res.headers.get('retry-after')) >= 1) {
      sawRetryAfter = true;
    }
  }

  assert.equal(statuses.filter((s) => s === 400).length, 15);
  assert.equal(statuses.filter((s) => s === 429).length, 3);
  assert.equal(sawRetryAfter, true);
});

test('resilience: refresh, control, and auth preferences routes enforce 429 cutoffs', async (t) => {
  if (!(await isServerReachable())) {
    t.skip(`Local server not reachable at ${BASE_URL}`);
    return;
  }

  // POST /api/live/refresh (12/min)
  const refreshIp = randomTestIp();
  const refreshStatuses: number[] = [];
  for (let i = 0; i < 14; i++) {
    const res = await fetch(`${BASE_URL}/api/live/refresh`, {
      method: 'POST',
      headers: { 'X-Forwarded-For': refreshIp },
    });
    refreshStatuses.push(res.status);
    if (res.status === 429) {
      assert.ok(Number(res.headers.get('retry-after')) >= 1);
    }
  }
  assert.equal(refreshStatuses.filter((s) => s === 200).length, 12);
  assert.equal(refreshStatuses.filter((s) => s === 429).length, 2);

  // POST /api/simulation/resolve-alert (20/min)
  const controlIp = randomTestIp();
  const controlStatuses: number[] = [];
  for (let i = 0; i < 22; i++) {
    const res = await fetch(`${BASE_URL}/api/simulation/resolve-alert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': controlIp },
      body: '{}',
    });
    controlStatuses.push(res.status);
  }
  assert.equal(controlStatuses.filter((s) => s === 400).length, 20);
  assert.equal(controlStatuses.filter((s) => s === 429).length, 2);

  // PUT /api/auth/preferences (20/min)
  const authIp = randomTestIp();
  const authStatuses: number[] = [];
  for (let i = 0; i < 22; i++) {
    const res = await fetch(`${BASE_URL}/api/auth/preferences`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': authIp },
      body: '{}',
    });
    authStatuses.push(res.status);
  }
  assert.equal(authStatuses.filter((s) => s === 401).length, 20);
  assert.equal(authStatuses.filter((s) => s === 429).length, 2);
});

test('resilience: concurrent GET /api/refresh requests coalesce cleanly', async (t) => {
  if (!(await isServerReachable())) {
    t.skip(`Local server not reachable at ${BASE_URL}`);
    return;
  }

  const refreshIp = randomTestIp();
  const results = await Promise.all(
    Array.from({ length: 8 }, async () => {
      const res = await fetch(`${BASE_URL}/api/refresh`, {
        headers: { 'Accept-Encoding': 'gzip', 'X-Forwarded-For': refreshIp },
      });
      await res.arrayBuffer();
      return res.status;
    })
  );
  assert.ok(results.every((s) => s === 200), `Expected all 200, got ${results.join(',')}`);
});

test('resilience: SSE stream soft-throttle activates at 40+ clients and recovers', async (t) => {
  if (!(await isServerReachable())) {
    t.skip(`Local server not reachable at ${BASE_URL}`);
    return;
  }

  const controllers: AbortController[] = [];
  let sawThrottledMeta = false;
  let sawRetry15000 = false;

  const drainStream = (res: Response, signal: AbortSignal) => {
    if (!res.body) return;
    const reader = res.body.getReader();
    void (async () => {
      try {
        while (!signal.aborted) {
          const { done } = await reader.read();
          if (done) break;
        }
      } catch {
        // Expected on abort
      }
    })();
  };

  try {
    const openWave1 = await Promise.all(
      Array.from({ length: 41 }, async () => {
        const ac = new AbortController();
        controllers.push(ac);
        const res = await fetch(`${BASE_URL}/api/stream`, { signal: ac.signal });
        if (res.status === 200) drainStream(res, ac.signal);
        return res.status;
      })
    );
    assert.equal(openWave1.filter((s) => s === 200).length, 41);

    const openWave2 = await Promise.all(
      Array.from({ length: 3 }, async () => {
        const ac = new AbortController();
        controllers.push(ac);
        const res = await fetch(`${BASE_URL}/api/stream`, { signal: ac.signal });
        if (res.status !== 200 || !res.body) return res.status;
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        try {
          let buf = '';
          const deadline = Date.now() + 2500;
          while (Date.now() < deadline && buf.length < 4096) {
            const chunk = await Promise.race([
              reader.read(),
              new Promise<{ done: boolean; value: undefined }>((resolve) =>
                setTimeout(() => resolve({ done: true, value: undefined }), 500)
              ),
            ]);
            if (chunk.done || !chunk.value) break;
            buf += dec.decode(chunk.value, { stream: true });
            if (buf.includes('"throttled":true') && buf.includes('retry: 15000')) {
              sawThrottledMeta = true;
              sawRetry15000 = true;
              break;
            }
          }
          if (buf.includes('"throttled":true')) sawThrottledMeta = true;
          if (buf.includes('retry: 15000')) sawRetry15000 = true;
        } catch {
          // Ignore stream abort/termination while asserting aggregate soft-throttle state
        }
        return 200;
      })
    );
    assert.equal(openWave2.filter((s) => s === 200).length, 3);

    const healthDuring = (await (await fetch(`${BASE_URL}/api/health`)).json()) as {
      sseThrottled: boolean;
      sseBroadcastIntervalMs: number;
    };
    assert.equal(healthDuring.sseThrottled, true);
    assert.equal(healthDuring.sseBroadcastIntervalMs, 20000);
    assert.equal(sawThrottledMeta, true);
    assert.equal(sawRetry15000, true);
  } finally {
    for (const ac of controllers) ac.abort();
  }

  // Wait briefly for socket close handlers to decrement sseClients
  await new Promise((r) => setTimeout(r, 350));
  const healthAfter = (await (await fetch(`${BASE_URL}/api/health`)).json()) as {
    sseThrottled: boolean;
    connections: number;
  };
  assert.equal(healthAfter.sseThrottled, false);
  assert.ok(healthAfter.connections < 40);
});

test('resilience: security headers, input caps, and fast SSE skipSnapshot=1', async (t) => {
  if (!(await isServerReachable())) {
    t.skip(`Local server not reachable at ${BASE_URL}`);
    return;
  }

  const healthRes = await fetch(`${BASE_URL}/api/health`);
  assert.ok(healthRes.status === 200 || healthRes.status === 503);
  assert.equal(healthRes.headers.get('x-powered-by'), null);
  assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(healthRes.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
  const permissions = healthRes.headers.get('permissions-policy') ?? '';
  assert.ok(permissions.includes('geolocation=(self)'), `Unexpected Permissions-Policy: ${permissions}`);
  assert.ok(!permissions.includes('geolocation=*'));

  const shortPwRes = await fetch(`${BASE_URL}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': randomTestIp() },
    body: JSON.stringify({ name: 'Test Rider', email: 'shortpw@example.com', password: 'short' }),
  });
  assert.equal(shortPwRes.status, 400);

  const oversizedPromptRes = await fetch(`${BASE_URL}/api/ai/transit-assistant`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': randomTestIp() },
    body: JSON.stringify({ question: 'x'.repeat(550) }),
  });
  assert.equal(oversizedPromptRes.status, 400);

  // Fast-connect SSE skips duplicate ~1.5-2.2 MB initial fleet_update snapshot
  const ac = new AbortController();
  try {
    const streamRes = await fetch(`${BASE_URL}/api/stream?skipSnapshot=1`, { signal: ac.signal });
    assert.equal(streamRes.status, 200);
    const reader = streamRes.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const first = await Promise.race([
      reader.read(),
      new Promise<{ done: boolean; value: undefined }>((resolve) =>
        setTimeout(() => resolve({ done: true, value: undefined }), 800)
      ),
    ]);
    if (!first.done && first.value) {
      buf += dec.decode(first.value, { stream: true });
    }
    assert.ok(buf.includes('event: stream_meta'), 'Expected immediate stream_meta frame');
    assert.ok(!buf.includes('event: fleet_update'), 'Expected no duplicate fleet_update with skipSnapshot=1');
    assert.ok(buf.length < 4096, `Expected tiny fast-connect frame, got ${buf.length} bytes`);
  } finally {
    ac.abort();
  }
});


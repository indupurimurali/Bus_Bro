import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

/**
 * Easy-to-edit selectors & thresholds.
 * Update these if you rename a button, placeholder, or marker class in the UI.
 */
const SELECTORS = {
  // Bottom navigation tabs on phone screens (390x844)
  mobileMapTab: 'nav[aria-label="Mobile navigation"] button:has-text("Map")',
  mobileRoutesTab: 'nav[aria-label="Mobile navigation"] button:has-text("Routes")',
  mobileSearchTab: 'nav[aria-label="Mobile navigation"] button:has-text("Search")',
  // Map container & live bus markers rendered by Leaflet
  mapContainer: '.leaflet-container',
  mapTile: '.leaflet-tile',
  busMarker: '.busbro-bus-shell, .busbro-leaflet-marker',
  // Search box inside Routes & Stops view (accepts stop names and route numbers)
  routesSearchInput:
    'input[aria-label*="Search routes" i], input[placeholder*="Search routes" i], input[placeholder*="Search stop" i]',
  // Route or stop result row shown after typing a search query
  searchResultItem: 'main button, main article, [role="list"] li',
  // Visible "Last updated" text on the map or dashboard header
  lastUpdatedText: /Last updated[:\s]+(.+)/i,
};

const THRESHOLDS = {
  maxLoadTimeMs: 5_000,
  maxFeedAgeSeconds: 180,
};

const ALL_SEARCH_QUERIES = ['Gajuwaka', 'RTC Complex', 'Maddilapalem', 'Scindia', '400'];
const HOURLY_SEARCH_QUERIES = ['Gajuwaka', 'RTC Complex'];
const SEARCH_QUERIES =
  process.env.SEARCH_MODE === 'hourly' ? HOURLY_SEARCH_QUERIES : ALL_SEARCH_QUERIES;

const ARTIFACT_DIR = path.resolve(process.cwd(), 'monitor-artifacts');
const SCREENSHOT_DIR = path.join(ARTIFACT_DIR, 'screenshots');

function ensureArtifactDirs(): void {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

function parseLastUpdatedAgeSeconds(text: string): number | null {
  const lower = text.toLowerCase();
  if (lower.includes('just now') || lower.includes('now')) return 0;

  const secMatch = lower.match(/(\d+)\s*(?:s|sec|secs|second|seconds)\s*ago/);
  if (secMatch) return Number(secMatch[1]);

  const minMatch = lower.match(/(\d+)\s*(?:m|min|mins|minute|minutes)\s*ago/);
  if (minMatch) return Number(minMatch[1]) * 60;

  const hrMatch = lower.match(/(\d+)\s*(?:h|hr|hrs|hour|hours)\s*ago/);
  if (hrMatch) return Number(hrMatch[1]) * 3600;

  const clockMatch = lower.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (clockMatch) {
    const now = new Date();
    let hours = Number(clockMatch[1]);
    const mins = Number(clockMatch[2]);
    const secs = clockMatch[3] ? Number(clockMatch[3]) : 0;
    const meridiem = clockMatch[4]?.toLowerCase();
    if (meridiem === 'pm' && hours < 12) hours += 12;
    if (meridiem === 'am' && hours === 12) hours = 0;
    const candidate = new Date(now);
    candidate.setHours(hours, mins, secs, 0);
    let diff = Math.round((now.getTime() - candidate.getTime()) / 1000);
    if (diff < -60) diff += 24 * 3600;
    return Math.max(0, diff);
  }

  return null;
}

test.describe('BUS_BRO Vizag Mobile Self-Monitoring', () => {
  test.beforeAll(() => {
    ensureArtifactDirs();
  });

  test('loads fast, zero console errors, valid map tiles, live buses, searches, and freshness', async ({
    page,
    request,
    baseURL,
  }) => {
    const targetUrl = baseURL || 'http://127.0.0.1:3000';
    const consoleErrors: string[] = [];
    const failedTileUrls: string[] = [];
    const badCartoUrls: string[] = [];
    const loadedTileUrls: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      consoleErrors.push(`pageerror: ${err.message}`);
    });
    page.on('response', (res) => {
      const url = res.url();
      const isTile =
        /\/api\/tiles\/osm\//i.test(url) ||
        /basemaps\.cartocdn\.com\//i.test(url) ||
        /tile\.openstreetmap\.org\//i.test(url);
      if (!isTile) return;

      if (/basemaps\.cartocdn\.com\//i.test(url)) {
        try {
          const parsed = new URL(url);
          const key = parsed.searchParams.get('key');
          if (!key || !key.trim()) {
            badCartoUrls.push(url);
          }
        } catch {
          badCartoUrls.push(url);
        }
      }

      if (res.status() >= 400) {
        failedTileUrls.push(`${res.status()} ${url}`);
      } else {
        loadedTileUrls.push(url);
      }
    });

    // 1. Fetch & save /api/health snapshot (check freshness under 3 minutes)
    const healthRes = await request.get(`${targetUrl}/api/health`, { timeout: 10_000 });
    const healthBody = await healthRes.json().catch(() => ({}));
    fs.writeFileSync(
      path.join(ARTIFACT_DIR, 'health-snapshot.json'),
      JSON.stringify(
        {
          checkedAtIso: new Date().toISOString(),
          targetUrl,
          httpStatus: healthRes.status(),
          body: healthBody,
        },
        null,
        2
      )
    );

    // 2. Measure mobile page load (< 5 seconds)
    const loadStart = Date.now();
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
    await page.waitForSelector(SELECTORS.mobileMapTab, { timeout: 10_000 });
    const loadMs = Date.now() - loadStart;
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01-home-mobile.png') });
    expect(loadMs, `Page took ${loadMs}ms to load (max ${THRESHOLDS.maxLoadTimeMs}ms)`).toBeLessThan(
      THRESHOLDS.maxLoadTimeMs
    );

    // 3. Open Map tab, verify tiles load without errors, CARTO key present, and >= 1 live bus marker
    await page.locator(SELECTORS.mobileMapTab).click();
    await page.waitForSelector(SELECTORS.mapContainer, { timeout: 15_000 });
    await page.waitForTimeout(3_000);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02-map-mobile.png') });

    const tileCountOnDom = await page.locator(SELECTORS.mapTile).count();
    expect(tileCountOnDom, 'Expected map tiles to render on screen').toBeGreaterThan(0);
    expect(failedTileUrls, `Map tile HTTP errors: ${failedTileUrls.join(', ')}`).toEqual([]);
    expect(
      badCartoUrls,
      `CARTO tile URLs missing ?key=: ${badCartoUrls.join(', ')}`
    ).toEqual([]);

    const busMarkerCount = await page.locator(SELECTORS.busMarker).count();
    expect(busMarkerCount, 'Expected at least 1 bus marker on the live map').toBeGreaterThan(0);

    // Check visible "Last updated" text on screen (< 3 minutes)
    const bodyText = await page.locator('body').innerText();
    const lastUpdatedMatch = bodyText.match(SELECTORS.lastUpdatedText);
    expect(lastUpdatedMatch, 'Expected visible "Last updated" text on screen').not.toBeNull();
    if (lastUpdatedMatch) {
      const uiAgeSec = parseLastUpdatedAgeSeconds(lastUpdatedMatch[1]);
      if (uiAgeSec !== null) {
        expect(
          uiAgeSec,
          `On-screen Last updated age (${uiAgeSec}s) exceeded ${THRESHOLDS.maxFeedAgeSeconds}s`
        ).toBeLessThanOrEqual(THRESHOLDS.maxFeedAgeSeconds);
      }
    }

    // 4. Search stops / routes on phone screen
    await page.locator(SELECTORS.mobileRoutesTab).click();
    const searchInput = page.locator(SELECTORS.routesSearchInput).first();
    await searchInput.waitFor({ state: 'visible', timeout: 10_000 });

    for (const query of SEARCH_QUERIES) {
      await searchInput.fill(query);
      await page.waitForTimeout(600);
      const resultText = await page.locator('main').innerText();
      expect(
        resultText.toLowerCase(),
        `Search for "${query}" did not show matching stop/route results`
      ).toContain(query.toLowerCase());
    }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03-search-mobile.png') });

    // 5. Verify /api/health freshness and live Vizag buses (strict 3-minute rule)
    expect(
      healthRes.status(),
      `/api/health returned HTTP ${healthRes.status()} (expected 200). Snapshot: ${JSON.stringify(healthBody)}`
    ).toBe(200);
    expect(healthBody.status, 'Expected /api/health status === "ok"').toBe('ok');
    expect(
      healthBody.feed_time_age_seconds,
      `feed_time age exceeded ${THRESHOLDS.maxFeedAgeSeconds}s`
    ).toBeLessThanOrEqual(THRESHOLDS.maxFeedAgeSeconds);
    expect(healthBody.vehicles_in_vizag, 'Expected >= 1 live Vizag bus in /api/health').toBeGreaterThan(0);

    // 6. Verify zero console or uncaught page errors
    expect(consoleErrors, `Browser console errors detected:\n${consoleErrors.join('\n')}`).toEqual([]);

    // Save summary log for artifact download & Telegram alert attachment
    fs.writeFileSync(
      path.join(ARTIFACT_DIR, 'monitor-summary.json'),
      JSON.stringify(
        {
          passed: true,
          checkedAtIso: new Date().toISOString(),
          targetUrl,
          loadMs,
          searchQueries: SEARCH_QUERIES,
          tileCountOnDom,
          loadedTileCount: loadedTileUrls.length,
          busMarkerCount,
          healthStatus: healthBody.status,
          feedAgeSeconds: healthBody.feed_time_age_seconds,
        },
        null,
        2
      )
    );
  });
});

# Changelog — BUS_BRO (Visakhapatnam APSRTC Live Bus Tracker)

Every bug fix, decision, timestamp, and version is recorded here.

## 0.2.0 — 2026-12-25 (IST 16:45 / UTC 11:15)
### Added
- **Self-monitoring `/api/health` endpoint:** Returns `status` (`ok` / `down` / `starting`), `feed_time_age_seconds`, `vehicles_in_feed`, `vehicles_in_vizag`, `matched_trip_pct`, `dropped_gps_points`, `last_error`, `last_error_at`, `app_version`, and `uptime_seconds`. Returns HTTP `503` whenever the feed is older than 3 minutes (`180s`) or no live Vizag buses are found. Updates after every live-feed refresh, dropped GPS point, and caught error.
- **Playwright mobile E2E monitor (`tests/e2e/monitor.spec.ts`):** Runs at `390x844` phone viewport checking load time (`< 5s`), zero console errors, map tile health and CARTO `?key=` parameter, stop/route searches (`Gajuwaka`, `RTC Complex`, `Maddilapalem`, `Scindia`, `400`), live bus markers, and `"Last updated"` freshness under 3 minutes.
- **GitHub Actions scheduled monitoring (`.github/workflows/monitor.yml`):** Hourly check (2 searches) and nightly `02:00 IST` (`20:30 UTC`) check (all 5 searches), uploading logs, screenshots, and health snapshots as downloadable artifacts, sending Telegram alerts with log attachment, and maintaining a single `needs-approval` GitHub issue (commenting on new failures).
- **Owner-approval workflow:** PR check workflow (`.github/workflows/pr-preview.yml`), post-release 1-hour watch & rollback alert workflow (`.github/workflows/post-release-monitor.yml`), PR template, issue template, and `CODEOWNERS`.
- **Decision:** Keep Playwright out of the app's runtime `package.json` and install it in CI only so the production app bundle stays small and existing app features remain unchanged.

## 0.1.3 — 2026-12-25 (IST 16:38 / UTC 11:08)
### Fixed
- **Crash on undefined `routes.length` (`App.tsx`):** Stopped `apiFetch` in `busApiClient.ts` from returning `{}` on malformed HTTP 200 responses, added strict `isValidFleetSnapshot` validation, and added defensive array guards before reading `.length`.
- **Transient lazy-view load failure (`SearchBusesVizagView.tsx`):** Added `lazyWithRetry` (2 retries with short delay) so brief network/frame hiccups do not trip the error boundary.

## 0.1.2 — 2026-12-25 (IST 16:32 / UTC 11:02)
### Fixed
- **Map tooltip escaping (`RoutePathPreviewMap.tsx`):** Escaped dynamic stop names, labels, and bus fleet numbers before passing to Leaflet HTML tooltips.
- **Offline pack error handling (`OfflinePackPanel.tsx`):** Added `catch` handling for failed saves while offline and cleaned up the confirmation timer on unmount.
- **Route comparison ranking (`routeCompare.ts` / `RouteComparePanel.tsx`):** Prevented scheduled buses from outranking live buses, ignored zero-bus routes when scoring lowest delay, displayed honest `sched` labels during fallback, and showed `—` for delay with zero active buses.
- **Scheduled ETA confidence (`StopArrivalSheet.tsx` / `BusTelemetryInspector.tsx`):** Stopped double-flagging scheduled IST timetable buses as stale live GPS data.

## 0.1.1 — 2026-12-25 (IST 16:25 / UTC 10:55)
### Added
- **One-tap Telugu/English commute voice briefing (`CommuteBriefingButton.tsx` / `commuteBriefing.ts`):** Added spoken Dashboard briefing covering live vs scheduled GPS status, IST traffic period, next arrivals for up to 2 pinned favourite stops, and active alerts.

## 0.1.0 — 2026-12-25
### Verified
- **Upstream GPS check (`maps.reclaim.city`):** Confirmed upstream APSRTC collector snapshot was ~233 min stale (`vehicles: 0`, `stale_vehicle_dropped: 3620`). Added columnar `live/vehicles.json` parser (`parseLiveVehiclesPayload`) with 15-minute freshness cutoff and honest `isScheduledFallback` / `feedFresh: false` reporting.
- **Decision:** Never show stale or scheduled positions as live GPS; live markers automatically resume as soon as upstream pushes fixes newer than 15 minutes.

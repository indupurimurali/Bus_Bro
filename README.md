# BUS_BRO — Visakhapatnam (Vizag) Live APSRTC Bus Tracker

Real-time Visakhapatnam bus tracking application powered by live APSRTC GTFS static + GTFS-Realtime feeds, a responsive Leaflet/OpenStreetMap map, commuter authentication, and 2-minute stop arrival push notifications.

## Key Capabilities

- **APSRTC Static GTFS Data:** Loads `stops.txt`, `routes.txt`, `trips.txt`, and `stop_times.txt` from the public Reclaim City APSRTC GTFS feed filtered to the Visakhapatnam metropolitan bounding box (`17.50–18.00°N, 82.95–83.55°E`).
- **APSRTC GTFS-Realtime Feeds:** Polls live `vehicle_positions.json`, `trip_updates.json`, and `status.json` every 15 seconds with Server-Sent Events (`/api/stream`) streaming updates to all connected clients.
- **Feed Freshness Check:** Verifies `feed_time` against a 3-minute (180-second) freshness window and displays live freshness indicators.
- **Responsive Leaflet / OpenStreetMap Map:** Interactive live map centered on Visakhapatnam with directional APSRTC bus markers, selected-bus upcoming corridor polylines, toggleable APSRTC stops overlay, OpenStreetMap & Clean Light basemaps, geolocation, Follow Bus, and Fit Vizag controls.
- **2-Minute Stop Arrival Push Notifications:** Save any APSRTC route and arm any stop along it to trigger simulated push notification toasts when a bus comes within 2 minutes (120 seconds).
- **Commuter & Dispatcher Accounts:** Sign in or register to persist saved routes and watched stops, or publish dispatcher advisories.

## Requirements

- Node.js 20+
- Internet connection (the backend downloads APSRTC GTFS static data and polls the public live feeds; map tiles stream from OpenStreetMap)

## Run Locally

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:3000` in your browser.

To build for production:

```bash
npm run build
npm start
```

## API Routes

- `GET /api/health` — backend health check (`ok`, `time`, feed freshness, live Vizag vehicle count)
- `GET /api/static-data` — local APSRTC stops and routes in the Visakhapatnam bounding box (`{ stops, routes, loaded_at }`)
- `GET /api/live` — normalized live vehicle positions, trip updates, feed status, and timestamps (15-second cache)
- `GET /api/refresh` — invalidate the 15-second cache and force a live-feed refresh
- `POST /api/live/refresh` — force a live refresh and return the full `BUS_BRO` fleet snapshot
- `GET /api/stream` — live Server-Sent Events (`fleet_update`) stream
- `GET /api/buses`, `GET /api/routes`, `GET /api/stops`, `GET /api/alerts` — structured transit endpoints
- `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `PUT /api/auth/preferences`, `POST /api/auth/logout` — commuter and dispatcher account endpoints

## Important Notes

- The frontend does not create simulated buses. It only plots vehicle positions received from the live APSRTC GTFS-Realtime feed.
- The geographic filter is an approximate Visakhapatnam bounding box (`VIZAG_BOUNDS` in `src/server/apsrtcFeedService.ts`) and can be widened or narrowed as needed.
- APSRTC is a statewide feed. The backend filters vehicles by coordinates near Visakhapatnam; some GPS vehicles may be unmatched to a static route or trip.
- A live position is considered fresh when `feed_time` is within 3 minutes. This is a display warning threshold, not a guarantee of arrival accuracy.
- The live feed is a third-party public data mirror, not an official APSRTC-operated API. Availability and coverage can change.
- Map tiles require internet access. OpenStreetMap attribution is displayed directly on the map.

## Data Sources

- APSRTC dataset: https://github.com/reclaimchennai/apsrtc (ODbL 1.0)
- Feed/API documentation: https://api.reclaim.city/docs/
- GTFS-Realtime reference: https://gtfs.org/documentation/realtime/

---

## Self-Monitoring & Owner-Approval Setup Guide

This project includes automated monitoring, Telegram failure alerts, and a PR owner-approval workflow. **Never put API keys, bot tokens, or secrets inside code files.**

### 1. Files Included

Keep all of these files in your GitHub repository:

- `server.ts` & `src/server/apsrtcFeedService.ts` — `/api/health` endpoint returning `status` (`ok` / `down` / `starting`), `feed_time_age_seconds`, `vehicles_in_feed`, `vehicles_in_vizag`, `matched_trip_pct`, `dropped_gps_points`, `last_error`, `last_error_at`, `app_version`, and `uptime_seconds` (returns HTTP `503` when the feed is older than 3 minutes or no live Vizag buses are found)
- `playwright.config.ts` — phone-size (`390×844`) Playwright setup
- `tests/e2e/monitor.spec.ts` — automated checks (selectors are grouped in `SELECTORS` at the top of the file so they are easy to edit)
- `.github/scripts/send-telegram-alert.mjs` — sends Telegram failure message + error log attachment
- `.github/workflows/monitor.yml` — runs hourly (2 searches) and nightly at `02:00 IST` (all 5 searches)
- `.github/workflows/pr-preview.yml` — checks every pull request and posts a preview link + owner checklist
- `.github/workflows/post-release-monitor.yml` — watches the live site for 1 hour after release (4 checks, 15 minutes apart)
- `.github/pull_request_template.md` — mandatory owner verification checklist
- `.github/ISSUE_TEMPLATE/needs-approval.md` — issue template for failed checks
- `.github/CODEOWNERS` — replace `@REPLACE_WITH_YOUR_GITHUB_USERNAME` with your GitHub username
- `CHANGELOG.md` — log of every bug, decision, time, and version

### 2. GitHub Secrets to Create

In GitHub, open your repository → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**, and add:

| Secret Name | What to Put Here |
| --- | --- |
| `BASE_URL` | Your live site URL (no trailing slash), e.g. `https://your-app.example.com` |
| `TELEGRAM_BOT_TOKEN` | Token given by `@BotFather` when you create your Telegram bot |
| `TELEGRAM_CHAT_ID` | Your personal Telegram chat ID number |
| `PREVIEW_URL` *(optional)* | Preview deployment URL posted on pull requests |
| `ROLLBACK_WEBHOOK_URL` *(optional)* | Hosting webhook URL to automatically revert if post-release checks fail |

### 3. How to Create Your Telegram Bot

1. Open Telegram and search for **`@BotFather`** (verified blue tick).
2. Send `/newbot` and follow the prompts to choose a display name and username ending in `bot`.
3. Copy the **HTTP API token** `@BotFather` gives you → save it as the `TELEGRAM_BOT_TOKEN` GitHub secret.
4. Search for your new bot in Telegram, open the chat, and tap **Start** (or send `hello`).
5. Visit `https://api.telegram.org/bot<YOUR_TOKEN>/getUpdates` in your browser (replace `<YOUR_TOKEN>` without sharing the link), find `"chat":{"id":123456789}`, and copy that number → save it as the `TELEGRAM_CHAT_ID` GitHub secret.

### 4. Protect `main` (Owner-Approval Rule)

1. Edit `.github/CODEOWNERS` and replace `@REPLACE_WITH_YOUR_GITHUB_USERNAME` with your GitHub username.
2. In GitHub, go to **Settings** → **Branches** → **Add branch protection rule** for `main`.
3. Turn on **Require a pull request before merging** and **Require review from Code Owners**.
4. Only merge changes after checking the PR checklist (**map loads**, **live buses appear**, **search works**, **dark mode works**). Changes to API keys, login, data licences, or feature deletions always require a separate, explicit approval from you.

### 5. How to Test the Alert (Using a Wrong `BASE_URL`)

1. Temporarily edit `BASE_URL` in GitHub → **Settings** → **Secrets and variables** → **Actions** to an invalid URL such as `https://wrong-url-test.invalid`.
2. Open the **Actions** tab → select **BUS_BRO Scheduled Self-Monitoring** → click **Run workflow** → choose `hourly` → click **Run workflow**.
3. Wait ~1–2 minutes for the run to fail. Verify that:
   - You receive a **Telegram message** with `monitor-log.txt` attached.
   - A single GitHub Issue labelled **`needs-approval`** opens (or receives a new comment if one is already open).
   - Logs, screenshots, and `health-snapshot.json` are downloadable under **Artifacts**.
4. Change `BASE_URL` **back** to your real live URL and close the test issue once verified.

### 6. How to Roll Back a Bad Release

- **Automatic option:** If `ROLLBACK_WEBHOOK_URL` is configured, `.github/workflows/post-release-monitor.yml` calls it automatically when any check fails within the first hour after release and alerts you on Telegram.
- **Manual option (Hosting dashboard):** Open your hosting platform (for example Cloud Run → **Revisions**), select the previous healthy revision, and route 100% of traffic back to it.
- **Manual option (Git):** On a new branch, run `git revert <bad-commit-sha>`, open a pull request, approve it, and merge so `main` returns to the previous working version cleanly with full history in `CHANGELOG.md`.


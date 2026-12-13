---
name: verify
description: How to run and drive ArkLaTex Weather Live to verify changes end-to-end (dev server + headless Chrome via puppeteer-core).
---

# Verifying ArkLaTex Weather Live

The surface is a 1920×1080 broadcast page rendered in a browser — verify by
driving a real browser and screenshotting, never by importing modules.

## Launch

- `npm run dev` (background). Vite prints the port — usually 5173, but it
  falls back to 5174+ if Jim already has a dev server up. **Parse the port
  from the output; don't assume.**
- No test framework in this repo. `npx vite build` is a syntax/import check
  only, not verification.

## Drive

- `npm i puppeteer-core` in the session scratchpad (NOT the repo — it will
  dirty package.json; `cd` there explicitly and confirm with `Test-Path`).
- Chrome lives at `C:\Program Files\Google\Chrome\Application\chrome.exe`
  (Edge at `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`).
- Launch headless with `defaultViewport: { width: 1920, height: 1080 }` and
  `--disable-background-timer-throttling` (the app is timer-driven).
- Capture `page.on('console')` — the app logs failures as `[alerts]`,
  `[watchdog]`, `[soak]`, etc. A maplibre warning "Expected value to be of
  type number, but found null" is pre-existing basemap noise; a favicon 404
  is noise too.

## Useful entry points

- `/` — live mode. Give it ~20 s after load for first polls + radar tiles.
- `/?replay=demo-outbreak` — staged outbreak (~94 min script).
- `/?replay=loop-smoke&loop` — two warnings, wraps every ~70 s; fastest way
  to see issue → expiry → re-issue churn.
- `/?soak` — logs one JSON memory sample per minute; `window.__soak` array.
- `/?cam=lat,lon,zoom`, `/?lsr`, `/?mcd`, `/?panel` (regional 3-day outlook),
  `/?panel=city` (7-day spotlight), `/?temps` (current-temps map),
  `/?outlook=day1|day2|day3` (categorical outlook + its corner card) — dev
  park modes.
- To render a past outlook (risk days on a quiet day), intercept
  `/api/spc/dayNotlk_<hz>.lyr.geojson` in puppeteer and respond with
  `https://www.spc.noaa.gov/products/outlook/archive/YYYY/dayNotlk_YYYYMMDD_HHMM_<hz>.lyr.geojson`
  (Day 1 1630, Day 2 1730, Day 3 0730). Pre-2025 files hatch with `SIGN`,
  not `CIG1` — rewrite the label to exercise the intensity tags.

## Cleanup gotcha

TaskStop kills the `npm run dev` wrapper but the vite node child survives on
Windows and keeps its port. After stopping, kill the listener:
`Get-NetTCPConnection -LocalPort <port> -State Listen` → `Stop-Process` (only
if the owning process is `node`; port 5173 may be Jim's own dev server).

## Inspection hooks

- `window.__map` (dev server only) — the Leaflet map. Drive the camera
  directly (`flyToBounds`, `setView`); a hard cut like the director's is
  `_suppressMotionDrop = true` around a non-animated `fitBounds`. The GL
  basemaps are `Object.values(__map._layers).filter(l => l.getMaplibreMap)`.
  For camera-move visuals, record with CDP `Page.startScreencast` — the
  headless glide runs ~4 s instead of 2.4 s, so sample by timestamp.
- `window.__scout` (dev server only) — the precip scout: `get()` = echo
  clusters, `dry()` = true only once a complete scan found none (drives the
  satellite overview + "Radar is quiet" caption).
- `window.__health()` — per-feed freshness (lastAttempt/lastOk) from the
  health registry. First check when something looks dead.
- Chip state: `document.getElementById('mode-chip')` innerText + className
  (`stale` class when data is old).
- Banner/popup: `#banner` innerText, `#popup-root .warn-card` presence —
  good signals for "is an alert on air" when sampling a timeline.

## Probes that work

- **Staleness/watchdog**: shift the page clock —
  `Date.now = () => realNow() + 6*60*1000` — the chip goes amber within one
  5 s tick, and the watchdog usually reloads the page within 30 s (races the
  real 30 s alert poll resetting the beat; either observation is valid).
  Watchdog reload sets localStorage `wx-watchdog-reload-at`.
- **Replay wrap**: sample `#banner` every 5 s for ~100 s on
  `?replay=loop-smoke&loop` — alerts end near t≈60 s and reappear ≈70 s.

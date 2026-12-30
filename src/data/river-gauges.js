// NWS/NOAA river gauge flood status via the NWPS API (api.water.noaa.gov —
// the successor to AHPS). Its documented `bbox`/`state`/`wfo` filters either
// no-op or 500 — the query params that actually work are undocumented in the
// swagger description text but present in the schema: bbox.xmin/ymin/xmax/
// ymax + srid=EPSG_4326. That returns every gauge (name, coordinates, current
// stage, flood category) inside the box directly — no separate per-station
// fetch needed. ~220 stations / ~225 KB for the ArkLaTex. Every current level
// is kept for River Watch (river-watch.js); get() is just the gauges at action
// stage or higher. No CORS headers — proxied like SPC/WPC.
//
// The API enforces a hard 10 requests/5 min rate limit (server-side, returns
// a plain-JSON 429 that isn't part of the documented schema) — don't hammer
// it manually while debugging. One fetch per REFRESH_MS is nowhere close.
import { fetchWithTimeout } from '../utils/net.js';
import { RIVER_META } from '../map/river-gauge-layer.js';

const IS_DEV = import.meta.env.DEV;
const NWPS_GAUGES = 'https://api.water.noaa.gov/nwps/v1/gauges';
const REFRESH_MS = 20 * 60 * 1000; // river response is slow — no need to poll like radar
const RETRY_MS = 5 * 60 * 1000;

function url(bbox) {
  const [w, s, e, n] = bbox;
  const params = new URLSearchParams({
    'bbox.xmin': w, 'bbox.ymin': s, 'bbox.xmax': e, 'bbox.ymax': n,
    srid: 'EPSG_4326',
  });
  if (IS_DEV) return `/api/nwps?${params}`;
  return `/proxy.php?url=${encodeURIComponent(`${NWPS_GAUGES}?${params}`)}`;
}

export function createRiverGaugeSource(geo) {
  let gauges = [];        // action stage and up: { lid, name, lat, lon, category, order, fcstOrder, stage, unit }
  let rising = [];        // at or forecast to reach flood stage, worst first
  let levels = new Map(); // every gauge with a stage: lid → { v, t, category }

  async function poll() {
    let delay = REFRESH_MS;
    try {
      const res = await fetchWithTimeout(url(geo.bbox), { timeoutMs: 45_000 });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const all = (data.gauges ?? [])
        .filter(g => g.latitude && g.longitude)
        .map(g => ({
          lid: g.lid,
          name: g.name,
          lat: g.latitude,
          lon: g.longitude,
          category: g.status?.observed?.floodCategory,
          stage: g.status?.observed?.primary,
          unit: g.status?.observed?.primaryUnit,
          at: Date.parse(g.status?.observed?.validTime),
          order: RIVER_META[g.status?.observed?.floodCategory]?.order ?? 0,
          fcstOrder: RIVER_META[g.status?.forecast?.floodCategory]?.order ?? 0, // the forecast's peak
        }));
      levels = new Map(all
        .filter(g => g.unit === 'ft' && g.stage > -900 && Number.isFinite(g.at))
        .map(g => [g.lid, { v: g.stage, t: g.at, category: g.category }]));
      gauges = all.filter(g => g.order >= 1);
      const worst = g => Math.max(g.order, g.fcstOrder);
      rising = all.filter(g => worst(g) >= RIVER_META.minor.order).sort((a, b) => worst(b) - worst(a));
    } catch (err) {
      console.warn('[river-gauges] fetch failed:', err);
      if (!levels.size) delay = RETRY_MS;
    } finally {
      setTimeout(poll, delay);
    }
  }

  function start() {
    poll();
  }

  // Worst station present as a RIVER_META entry plus its station name/reading,
  // or null when every gauge is below action stage.
  function worst() {
    if (!gauges.length) return null;
    const g = gauges.reduce((a, b) =>
      RIVER_META[b.category].order > RIVER_META[a.category].order ? b : a);
    return { ...RIVER_META[g.category], lid: g.lid, name: g.name, lat: g.lat, lon: g.lon, stage: g.stage, unit: g.unit };
  }

  return { start, get: () => gauges, worst, flooding: () => rising, level: lid => levels.get(lid) ?? null };
}

// River Watch: the region's main rivers, one gauge each stretch, with the past
// weeks of levels and the NWS forecast (NWPS /gauges/{lid}/stageflow). Feeds
// the river page (ui/forecast-panel.js showRiver) and its map chips.
//
// NWPS allows 10 requests / 5 min and river-gauges.js already polls the list
// from the same budget, so this fetches one thing at a time, PACE_MS apart:
// at most 7 per 5 min, and every river is in about six minutes after boot.
import { fetchWithTimeout } from '../utils/net.js';
import { RIVER_META } from '../map/river-gauge-layer.js';

const IS_DEV = import.meta.env.DEV;
const NWPS_GAUGES = 'https://api.water.noaa.gov/nwps/v1/gauges';
const PACE_MS = 45_000;
const REFRESH_MS = 60 * 60 * 1000;
const FLOOD_REFRESH_MS = 20 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MAX_AGE_MS = 6 * HOUR_MS;  // an older reading than this isn't "now"
const PAST_MS = 7 * 24 * HOUR_MS;
const EXTRA_MAX = 2;             // flooding gauges beyond the regulars that get a page too
const FLOOD = RIVER_META.minor.order;
const MOVE_FT = 0.5;             // smaller forecast changes read as steady
const TREND_FT = 0.3;            // same, for the 24-hour arrow

// Flood stages, record and highest-since-2000 are static, copied from the
// gauge's NWPS detail (/gauges/{lid}) so the rate limit goes to live levels.
const WATCH = [
  { lid: 'SVPL1', river: 'Red River', prep: 'at', place: 'Shreveport', lat: 32.515, lon: -93.740,
    stages: { action: 26, minor: 30, moderate: 31.5, major: 33 }, record: [45.9, '1849-08'], recent: [37.14, '2015-06'] },
  { lid: 'FLTA4', river: 'Red River', prep: 'at', place: 'Fulton', lat: 33.607, lon: -93.814,
    stages: { action: 25, minor: 27, moderate: 30, major: 32.5 }, record: [37.4, '1945-04'], recent: [32.12, '2015-06'] },
  { lid: 'ARCT2', river: 'Red River', prep: 'at', place: 'Arthur City', lat: 33.875, lon: -95.502,
    stages: { action: 25, minor: 27, moderate: 30, major: 33 }, record: [43.2, '1908-05'], recent: [36.99, '2015-05'] },
  { lid: 'MLUL1', river: 'Ouachita River', prep: 'at', place: 'Monroe', lat: 32.500, lon: -92.120,
    stages: { action: 35.5, minor: 40, moderate: 43, major: 45 }, record: [48.6, '1927-05'], recent: [47.8, '2009-11'] },
  { lid: 'CAMA4', river: 'Ouachita River', prep: 'at', place: 'Camden', lat: 33.596, lon: -92.818,
    stages: { action: 25.5, minor: 26, moderate: 36, major: 40 }, record: [43.87, '1958-05'], recent: [42.29, '2025-04'] },
  { lid: 'HAKT2', river: 'Sabine River', prep: 'near', place: 'Hawkins', lat: 32.560, lon: -95.206,
    stages: { action: 22.5, minor: 23, moderate: 32, major: 37 }, record: [37.2, '2015-12'], recent: [37.2, '2015-12'] },
  { lid: 'TLCT2', river: 'Sulphur River', prep: 'near', place: 'Talco', lat: 33.386, lon: -95.132,
    stages: { action: 19.5, minor: 20, moderate: 26, major: 27.5 }, record: [30.99, '2001-12'], recent: [30.99, '2001-12'] },
  { lid: 'JFET2', river: 'Big Cypress Creek', prep: 'above', place: 'Jefferson', lat: 32.749, lon: -94.499,
    stages: { action: 20, minor: 20, moderate: 21, major: 22 }, record: [19.98, '2001-03'], recent: [19.98, '2001-03'] },
];

function url(path) {
  if (IS_DEV) return `/api/nwps/${path}`;
  return `/proxy.php?url=${encodeURIComponent(`${NWPS_GAUGES}/${path}`)}`;
}

async function getJson(path) {
  const res = await fetchWithTimeout(url(path), { timeoutMs: 45_000 });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

// NWPS marks missing values with -999 / -9999.
const real = v => (Number.isFinite(v) && v > -900 ? v : null);

const points = side => (side?.primaryUnits && side.primaryUnits !== 'ft' ? [] : side?.data ?? [])
  .map(p => ({ t: Date.parse(p.validTime), v: real(p.primary) }))
  .filter(p => p.v != null && Number.isFinite(p.t));

// "Red River at Shreveport" → river, joining word, place.
function splitName(name) {
  const m = name.match(/^(.+?) (at|near|above|below) (.+)$/);
  return m ? { river: m[1], prep: m[2], place: m[3] } : { river: name, prep: '', place: '' };
}

function fromDetail(d) {
  const cat = d.flood?.categories ?? {};
  const stages = Object.fromEntries(['action', 'minor', 'moderate', 'major'].map(k => [k, real(cat[k]?.stage)]));
  const crests = [...(d.flood?.crests?.historic ?? []), ...(d.flood?.crests?.recent ?? [])]
    .filter(c => real(c.stage) != null && !c.olddatum)
    .map(c => [c.stage, c.occurredTime.slice(0, 7)]);
  const top = list => list.reduce((a, b) => (!a || b[0] > a[0] ? b : a), null);
  return {
    lid: d.lid, ...splitName(d.name), lat: d.latitude, lon: d.longitude, stages,
    record: top(crests), recent: top(crests.filter(c => c[1] >= '2000')),
  };
}

function stageMeta(v, stages) {
  for (const k of ['major', 'moderate', 'minor', 'action']) {
    if (stages[k] != null && v >= stages[k]) return RIVER_META[k];
  }
  return null;
}

const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' });
const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'long' });
function dayName(t) {
  const k = dayKey.format(t);
  if (k === dayKey.format(Date.now())) return 'today';
  if (k === dayKey.format(Date.now() + 24 * HOUR_MS)) return 'tomorrow';
  return weekday.format(t);
}

const ft = v => `${v.toFixed(1).replace('-', '−')} ft`;

// The one-line read: what the river is doing and where NWS says it's headed.
function headline(now, trend, fcst, stages) {
  const flood = stages.minor;
  if (!fcst.length) {
    if (trend == null) return null;
    return Math.abs(trend) < TREND_FT ? 'Little change since yesterday.'
      : `${trend > 0 ? 'Up' : 'Down'} ${ft(Math.abs(trend))} since yesterday.`;
  }
  const peak = fcst.reduce((a, b) => (b.v > a.v ? b : a));
  const end = fcst.at(-1);
  if (flood != null && now >= flood) {
    const below = fcst.find(p => p.t > peak.t && p.v < flood) ?? (peak.v < flood ? fcst[0] : null);
    const crest = peak.v >= now + TREND_FT ? `Expected to crest ${dayName(peak.t)} near <b>${ft(peak.v)}</b>. ` : '';
    return `${crest}${below ? `Should drop below flood stage <b>${dayName(below.t)}</b>.` : `Still above flood stage ${dayName(end.t)}.`}`;
  }
  if (flood != null && peak.v >= flood) {
    return `Forecast to reach flood stage <b>${dayName(fcst.find(p => p.v >= flood).t)}</b>, cresting near <b>${ft(peak.v)}</b>.`;
  }
  if (peak.v - now >= MOVE_FT) {
    return end.v < peak.v - TREND_FT
      ? `Rising, then easing: expected to peak <b>${dayName(peak.t)}</b> near <b>${ft(peak.v)}</b>.`
      : `Rising to about <b>${ft(end.v)}</b> by <b>${dayName(end.t)}</b>.`;
  }
  if (now - end.v >= MOVE_FT) return `Falling to about <b>${ft(end.v)}</b> by <b>${dayName(end.t)}</b>.`;
  return `Holding steady near <b>${ft(now)}</b> through <b>${dayName(end.t)}</b>.`;
}

export function createRiverWatch(gaugeSource) {
  const series = new Map();  // lid → { at, obs, fcst }
  const tried = new Map();   // lid → last attempt
  const details = new Map(); // lid → station, for flooding gauges outside WATCH
  let idx = 0;

  const extras = () => gaugeSource.flooding()
    .filter(g => !WATCH.some(w => w.lid === g.lid))
    .slice(0, EXTRA_MAX);

  // Everything the page needs for one river, or null without a current level.
  function view(st) {
    const live = gaugeSource.level(st.lid);
    const s = series.get(st.lid);
    const latest = [live, s?.obs.at(-1)].filter(p => p && Date.now() - p.t < MAX_AGE_MS)
      .reduce((a, b) => (!a || b.t > a.t ? b : a), null);
    if (!latest) return null;
    const now = latest.v;
    const meta = stageMeta(now, st.stages) ?? (live?.category === 'low_threshold' ? RIVER_META.low_threshold : null);
    const obs = s?.obs ?? [];
    const before = obs.findLast(p => p.t <= latest.t - 24 * HOUR_MS);
    const trend = before && latest.t - before.t < 30 * HOUR_MS ? now - before.v : null;
    const fcst = (s?.fcst ?? []).filter(p => p.t > latest.t);
    const peak = fcst.length ? Math.max(...fcst.map(p => p.v)) : now;
    return {
      ...st, now, at: latest.t, meta, trend,
      dir: trend == null ? null : trend >= TREND_FT ? 'up' : trend <= -TREND_FT ? 'down' : 'flat',
      obs, fcst,
      order: Math.max(meta?.order ?? 0, stageMeta(peak, st.stages)?.order ?? 0),
      headline: headline(now, trend, fcst, st.stages),
    };
  }

  const all = () => [...WATCH, ...extras().map(g => details.get(g.lid)).filter(Boolean)].map(view).filter(Boolean);
  const pageable = () => all().filter(v => v.obs.length > 24);
  const flooding = () => pageable().filter(v => v.order >= FLOOD).sort((a, b) => b.order - a.order);

  // The next river to feature: whatever is flooding (or forecast to), else the
  // regulars in turn.
  function next() {
    const hot = flooding();
    const list = hot.length ? hot : pageable();
    return list.length ? list[idx++ % list.length] : null;
  }

  async function step() {
    const now = Date.now();
    const hot = extras();
    const wait = lid => (!series.has(lid) || now - series.get(lid).at > REFRESH_MS * 2 ? RETRY_MS
      : hot.some(g => g.lid === lid) || flooding().some(v => v.lid === lid) ? FLOOD_REFRESH_MS : REFRESH_MS);
    const lid = [...hot, ...WATCH].map(g => g.lid)
      .filter(l => now - (tried.get(l) ?? 0) >= wait(l))
      .sort((a, b) => (tried.get(a) ?? 0) - (tried.get(b) ?? 0))[0];
    if (!lid) return;
    try {
      if (!WATCH.some(w => w.lid === lid) && !details.has(lid)) {
        tried.set(lid, now);
        details.set(lid, fromDetail(await getJson(lid)));
        tried.delete(lid); // its levels are the next request
        return;
      }
      tried.set(lid, now);
      const d = await getJson(`${lid}/stageflow`);
      const obs = points(d.observed).filter(p => p.t >= now - PAST_MS).sort((a, b) => a.t - b.t);
      const fcst = points(d.forecast).sort((a, b) => a.t - b.t);
      if (!obs.length) throw new Error(`${lid}: no current readings`);
      series.set(lid, { at: now, obs, fcst });
    } catch (err) {
      console.warn('[river-watch] fetch failed:', err);
    }
  }

  function start() {
    step().finally(() => setTimeout(start, PACE_MS));
  }

  return { start, ready: () => pageable().length > 0, flooding, next, all };
}

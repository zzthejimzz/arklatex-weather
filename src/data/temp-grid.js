// Temperature field for the quiet-day map: turns the hourly model grid that
// data/instability.js already fetches (Open-Meteo bills per grid point, so one
// shared request, not two) into renderable frames — "now", and the next 24
// hours with whatever rain, snow or ice the model puts in them.
//
// The model's current hour never quite agrees with the airport thermometers
// whose readings sit on top of it, so the field is nudged toward the live
// observations: each station's error spreads to nearby grid points, and fades
// out over the first hours of the forecast.
import { nearestPlaceLabel } from '../map/cities.js';
import { feelsLikeF } from '../utils/feels-like.js';
import { STATIONS } from './observations.js';

const HOUR_MS = 60 * 60 * 1000;
const MAX_AGE_MS = 6 * HOUR_MS; // older model data than this isn't "now"
const NUDGE_DEG = 0.9;          // reach of a station's correction
const NUDGE_MAX_F = 12;         // a bigger miss is a bad sensor, not a bad model
const NUDGE_FADE_H = 5;
export const PRECIP_MIN_MM = 0.2; // hourly; below this the model is drizzling at nothing

const FREEZING = new Set([56, 57, 66, 67]); // WMO codes: freezing drizzle / rain
const SNOW_MM_PER_CM = 10 / 7; // Open-Meteo: 7 cm of snow = 10 mm of water

// Bilinear value at a point on the regular grid (row 0 = north).
export function sampleGrid(g, values, lat, lon) {
  const { lats, lons, cols, rows } = g;
  const fr = ((lats[0] - lat) / (lats[0] - lats[rows - 1])) * (rows - 1);
  const fc = ((lon - lons[0]) / (lons[cols - 1] - lons[0])) * (cols - 1);
  const r = Math.max(0, Math.min(rows - 2, Math.floor(fr)));
  const c = Math.max(0, Math.min(cols - 2, Math.floor(fc)));
  const tr = Math.max(0, Math.min(1, fr - r));
  const tc = Math.max(0, Math.min(1, fc - c));
  const k = r * cols + c;
  return (values[k] * (1 - tc) + values[k + 1] * tc) * (1 - tr)
    + (values[k + cols] * (1 - tc) + values[k + cols + 1] * tc) * tr;
}

// Relative humidity (%) from temperature and dew point in °F (Magnus).
const vap = f => { const c = (f - 32) / 1.8; return Math.exp((17.625 * c) / (243.04 + c)); };
const rhFrom = (t, td) => Math.min(100, (100 * vap(td)) / vap(t));

const KIND = {
  tempF: p => p.t,
  dewF: p => p.td,
};

export function createTempGrid(gridSource, obsFeed) {
  const raw = () => {
    const d = gridSource.raw();
    return d && Date.now() - d.fetchedAt < MAX_AGE_MS ? d : null;
  };

  const nowIndex = d => {
    const i = d.times.findIndex(t => t + HOUR_MS / 2 > Date.now());
    return i < 0 ? null : i;
  };

  function values(d, i, kind) {
    if (kind === 'feelsF') {
      return d.pts.map(p => (p.t[i] == null || p.td[i] == null ? null
        : feelsLikeF(p.t[i], rhFrom(p.t[i], p.td[i]), (p.s10[i] ?? 0) * 1.151)));
    }
    return d.pts.map(p => KIND[kind](p)[i]);
  }

  // Per-grid-point correction that pulls the current hour onto the live obs.
  function nudge(d, base, kind) {
    const miss = (obsFeed?.get() ?? []).filter(o => o[kind] != null).map(o => ({
      lat: o.lat, lon: o.lon,
      err: Math.max(-NUDGE_MAX_F, Math.min(NUDGE_MAX_F, o[kind] - sampleGrid(d, base, o.lat, o.lon))),
    }));
    return base.map((_, k) => {
      const lat = d.lats[Math.floor(k / d.cols)];
      const lon = d.lons[k % d.cols];
      let w = 0.25, sum = 0;
      for (const m of miss) {
        const g = Math.exp(-(((m.lat - lat) ** 2 + (m.lon - lon) ** 2) / NUDGE_DEG ** 2));
        w += g;
        sum += g * m.err;
      }
      return sum / w;
    });
  }

  function precip(d, i) {
    const rain = [], snow = [], ice = [];
    let any = false;
    for (const p of d.pts) {
      const total = p.pr[i] ?? 0;
      const frozen = Math.min(total, (p.sn[i] ?? 0) * SNOW_MM_PER_CM);
      const liquid = total - frozen;
      const icy = FREEZING.has(p.wx[i]);
      snow.push(frozen);
      ice.push(icy ? liquid : 0);
      rain.push(icy ? 0 : liquid);
      if (total >= PRECIP_MIN_MM) any = true;
    }
    return any ? { rain, snow, ice } : null;
  }

  const wrap = (d, i, kind, vals, extra) => ({
    key: `${kind}:${d.times[i]}`,
    kind, time: new Date(d.times[i]), values: vals,
    lats: d.lats, lons: d.lons, cols: d.cols, rows: d.rows, inRegion: d.inRegion,
    ...extra,
  });

  // The field right now, or null when there's no current model run.
  // kind: 'tempF' | 'dewF' | 'feelsF' (the observation keys).
  function now(kind = 'tempF') {
    const d = raw();
    const i = d && nowIndex(d);
    if (i == null) return null;
    const base = values(d, i, kind);
    if (base.some(v => v == null)) return null;
    const fix = nudge(d, base, kind);
    return wrap(d, i, kind, base.map((v, k) => v + fix[k]));
  }

  // Hourly temperature frames for the next `hours`, each with its precip grids
  // and a reading per station town. null unless the whole span is there.
  function forecast(hours = 24) {
    const d = raw();
    const i0 = d && nowIndex(d);
    if (i0 == null || i0 + hours >= d.times.length) return null;
    const frames = [];
    let fix = null;
    for (let h = 0; h <= hours; h++) {
      const base = values(d, i0 + h, 'tempF');
      if (base.some(v => v == null)) return null;
      fix ??= nudge(d, base, 'tempF');
      const fade = Math.exp(-h / NUDGE_FADE_H);
      const vals = base.map((v, k) => v + fix[k] * fade);
      frames.push(wrap(d, i0 + h, 'tempF', vals, {
        precip: precip(d, i0 + h),
        towns: STATIONS.map(([id, city, lat, lon]) => ({ id, city, lat, lon, tempF: Math.round(sampleGrid(d, vals, lat, lon)) })),
      }));
    }
    return frames;
  }

  // First winter precipitation the model puts inside the region over those
  // frames: { type, time, place }, or null.
  function winter(frames) {
    for (const f of frames ?? []) {
      if (!f.precip) continue;
      const { rain, snow, ice } = f.precip;
      const hit = f.inRegion
        .filter(k => snow[k] + ice[k] >= PRECIP_MIN_MM)
        .sort((a, b) => (snow[b] + ice[b]) - (snow[a] + ice[a]))[0];
      if (hit == null) continue;
      const type = ice[hit] >= snow[hit] ? 'Freezing rain' : rain[hit] > snow[hit] * 0.5 ? 'Wintry mix' : 'Snow';
      return { type, time: f.time, place: nearestPlaceLabel(f.lats[Math.floor(hit / f.cols)], f.lons[hit % f.cols]) };
    }
    return null;
  }

  return { now, forecast, winter };
}

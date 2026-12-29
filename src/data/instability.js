// "Storm fuel" grid for the severe-ingredients map: CAPE (the energy a rising
// storm can tap) plus a deep-layer wind shear estimate (what organizes storms
// into supercells and lines), sampled on a regular lat/lon grid over the
// region from Open-Meteo's forecast API (CORS-open, no key — same provider as
// data/aqi.js). `gfs_seamless` is HRRR for the first ~18 h, GFS beyond.
//
// Shear is the 500 mb wind minus the 10 m wind — a stand-in for the 0–6 km
// bulk shear SPC uses (500 mb sits ~5.5 km up). Open-Meteo has no helicity,
// so no tornado composites (STP etc.) — CAPE + shear is the honest read.
//
// The same request carries the surface temperature / precip hours behind the
// quiet-day temperature map (data/temp-grid.js, via raw()): Open-Meteo bills by
// grid point up to 10 variables, so they ride free here and would double the
// daily quota as a request of their own.
//
// One request covers every grid point and the next 48 hours; frame(day) then
// picks, inside that SPC convective day's window (12Z–12Z), the hour with the
// most fuel over the region — "how primed is the atmosphere at its peak".
import { fetchWithTimeout } from '../utils/net.js';

const ENDPOINT = 'https://api.open-meteo.com/v1/forecast';
const REFRESH_MS = 60 * 60 * 1000; // HRRR runs hourly
const RETRY_MS = 10 * 60 * 1000;
const COLS = 16;
const ROWS = 11;
// Grid reaches past the region bbox so the 16:9 regional shot (wider than the
// region is tall) is shaded edge to edge.
const PAD_LON = 3.2;
const PAD_LAT = 1.2;
const HOUR_S = 3600;

const rad = Math.PI / 180;

// Shear vector between two winds given as (speed, from-direction). Returns
// magnitude (kt) and the compass heading the vector points *toward*.
function shear(s0, d0, s1, d1) {
  const du = -s1 * Math.sin(d1 * rad) + s0 * Math.sin(d0 * rad);
  const dv = -s1 * Math.cos(d1 * rad) + s0 * Math.cos(d0 * rad);
  return { kt: Math.round(Math.hypot(du, dv)), heading: (Math.atan2(du, dv) / rad + 360) % 360 };
}

// SPC convective day N (1-based) runs 12Z→12Z; Day 1 is the one in progress.
function dayWindow(day, now = new Date()) {
  const start = new Date(now);
  start.setUTCHours(12, 0, 0, 0);
  if (now < start) start.setUTCDate(start.getUTCDate() - 1);
  start.setUTCDate(start.getUTCDate() + (day - 1));
  const end = new Date(start.getTime() + 24 * HOUR_S * 1000);
  return [day === 1 ? now : start, end];
}

const dowFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'long' });
const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' });
const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric' });

// "Now", "Today 3 PM", "Tonight 9 PM", "Saturday 2 PM".
function whenLabel(t, now = new Date()) {
  if (Math.abs(t - now) < HOUR_S * 1000) return 'Now';
  const hr = hourFmt.format(t);
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' }).format(t));
  if (dateFmt.format(t) === dateFmt.format(now)) return `${hour >= 18 ? 'Tonight' : 'Today'} ${hr}`;
  return `${dowFmt.format(t)} ${hr}`;
}

export function createInstabilitySource(geo) {
  const [w, s, e, n] = geo.bbox;
  const west = w - PAD_LON, east = e + PAD_LON, south = s - PAD_LAT, north = n + PAD_LAT;
  const lats = Array.from({ length: ROWS }, (_, r) => north - (r * (north - south)) / (ROWS - 1)); // row 0 = north
  const lons = Array.from({ length: COLS }, (_, c) => west + (c * (east - west)) / (COLS - 1));
  // Grid points inside the region bbox — what "peak hour" and the caption rank on.
  const inRegion = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (lats[r] >= s && lats[r] <= n && lons[c] >= w && lons[c] <= e) inRegion.push(r * COLS + c);
    }
  }

  let data = null; // { times: [epoch ms], pts: [{ cape, s10, d10, s500, d500 } per point, arrays by hour] }

  function url() {
    const la = [], lo = [];
    for (const lat of lats) for (const lon of lons) { la.push(lat.toFixed(3)); lo.push(lon.toFixed(3)); }
    return `${ENDPOINT}?${new URLSearchParams({
      latitude: la.join(','),
      longitude: lo.join(','),
      hourly: 'cape,wind_speed_10m,wind_direction_10m,wind_speed_500hPa,wind_direction_500hPa,temperature_2m,dew_point_2m,precipitation,snowfall,weather_code',
      models: 'gfs_seamless',
      forecast_hours: '48',
      wind_speed_unit: 'kn',
      temperature_unit: 'fahrenheit',
      timeformat: 'unixtime',
    })}`;
  }

  async function poll() {
    let delay = REFRESH_MS;
    try {
      const res = await fetchWithTimeout(url(), { timeoutMs: 30_000 });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = await res.json();
      if (!Array.isArray(rows) || rows.length !== ROWS * COLS) throw new Error('grid size mismatch');
      data = {
        fetchedAt: Date.now(),
        times: rows[0].hourly.time.map(t => t * 1000),
        pts: rows.map(p => ({
          cape: p.hourly.cape,
          s10: p.hourly.wind_speed_10m,
          d10: p.hourly.wind_direction_10m,
          s500: p.hourly.wind_speed_500hPa,
          d500: p.hourly.wind_direction_500hPa,
          t: p.hourly.temperature_2m,
          td: p.hourly.dew_point_2m,
          pr: p.hourly.precipitation,
          sn: p.hourly.snowfall,
          wx: p.hourly.weather_code,
        })),
      };
    } catch (err) {
      console.warn('[instability] fetch failed:', err);
      if (!data) delay = RETRY_MS;
    } finally {
      setTimeout(poll, delay);
    }
  }

  // The peak-fuel hour of SPC Day 1 or 2 (1 | 2) as a renderable frame, or
  // null when the data is missing or doesn't reach that window.
  function frame(day) {
    if (!data) return null;
    const [from, to] = dayWindow(day);
    let best = -1;
    let bestScore = -1;
    data.times.forEach((t, i) => {
      // Hour i covers [t, t+1h) — the current hour is still "now".
      if (t + HOUR_S * 1000 <= from || t >= to) return;
      const score = inRegion.reduce((sum, k) => sum + (data.pts[k].cape[i] ?? 0), 0);
      if (score > bestScore) { bestScore = score; best = i; }
    });
    if (best < 0) return null;

    const cape = data.pts.map(p => p.cape[best] ?? 0);
    const shr = data.pts.map(p => (
      [p.s10[best], p.d10[best], p.s500[best], p.d500[best]].some(v => v == null)
        ? null
        : shear(p.s10[best], p.d10[best], p.s500[best], p.d500[best])
    ));
    const peakK = inRegion.reduce((a, k) => (cape[k] > cape[a] ? k : a), inRegion[0]);
    const maxShear = Math.max(0, ...inRegion.map(k => shr[k]?.kt ?? 0));
    const time = new Date(data.times[best]);
    return {
      time,
      label: whenLabel(time),
      lats, lons, cols: COLS, rows: ROWS,
      cape,
      shear: shr,
      peak: { cape: cape[peakK], lat: lats[Math.floor(peakK / COLS)], lon: lons[peakK % COLS] },
      maxShear,
    };
  }

  return {
    start() { poll(); },
    ready: () => data != null,
    raw: () => data && { ...data, lats, lons, cols: COLS, rows: ROWS, inRegion },
    frame,
  };
}

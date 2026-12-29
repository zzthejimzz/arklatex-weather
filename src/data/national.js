// "Where's the Weather?" — finds which states have rain and snow on radar right
// now, so a dry day here can pull back and show where it is active. Only works
// when asked (the director calls prepare() at the top of a dry lap): there's
// no reason to scan the country while there's weather at home.
import { boundsToLeaflet } from '../utils/geometry.js';
import { fetchWithTimeout } from '../utils/net.js';
import { loadTile, lon2tile, lat2tile, tile2lon, tile2lat, RADAR_TILES } from './precip-scout.js';
import { ptypeNear } from '../map/radar-loop.js';
import { n0qDbz } from '../map/radar-render.js';

export const CONUS_BBOX = [-125, 24.4, -66.8, 49.5];
const ZOOM = 5;
const STRIDE = 2;
const FRESH_MS = 10 * 60 * 1000;
const RESCAN_MS = 4 * 60 * 1000;
const MIN_RAIN = 40; // weighted samples (~65 km² each) before a state counts
const MIN_SNOW = 25;
// Thresholds track where the on-air palettes start to show.
const SNOW_DBZ = 12;
const RAIN_DBZ = 20;
const MODERATE_DBZ = 35;
const HEAVY_DBZ = 45;

// Zone-based winter warnings carry no polygon, only state-prefixed zone codes.
const WINTER_URL = 'https://api.weather.gov/alerts/active?status=actual&event=' +
  encodeURIComponent('Winter Storm Warning,Ice Storm Warning,Blizzard Warning');
const OFF_MAP = new Set(['AK', 'HI', 'PR', 'GU', 'VI', 'AS', 'MP']);

export function createNationalSource({ latestMask }) {
  let states = null; // raster lookup, built once
  let result = null; // { at, rain: [...], snow: [...], warned: ['ME', …] }
  let busy = false;
  let lastTry = 0;

  const [w, s, e, n] = CONUS_BBOX;
  const x0 = lon2tile(w, ZOOM), x1 = lon2tile(e, ZOOM);
  const y0 = lat2tile(n, ZOOM), y1 = lat2tile(s, ZOOM);
  const width = (x1 - x0 + 1) * 256, height = (y1 - y0 + 1) * 256;
  const world = 256 * 2 ** ZOOM;
  const lonAt = px => tile2lon(x0 + px / 256, ZOOM);
  const latAt = py => tile2lat(y0 + py / 256, ZOOM);

  function newCtx() {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    return c.getContext('2d', { willReadFrequently: true });
  }

  // Every state filled with its own index as a color: one pixel read answers
  // "which state is this echo in".
  async function loadStates() {
    if (states) return states;
    const geo = await (await fetch('/geo/us-states.json')).json();
    const ctx = newCtx();
    const project = ([lon, lat]) => {
      const sin = Math.sin((lat * Math.PI) / 180);
      return [((lon + 180) / 360) * world - x0 * 256,
        (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world - y0 * 256];
    };
    const names = geo.features.map((f, i) => {
      const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
      ctx.fillStyle = `rgb(${i + 1}, ${255 - i}, 0)`;
      ctx.beginPath();
      for (const ring of polys.flat()) ring.forEach((pt, j) => ctx[j ? 'lineTo' : 'moveTo'](...project(pt)));
      ctx.fill('evenodd');
      return f.properties.name;
    });
    states = { names, px: ctx.getImageData(0, 0, width, height).data };
    return states;
  }

  async function scanRadar() {
    const ctx = newCtx();
    const jobs = [];
    let missing = 0;
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        jobs.push(loadTile(`${RADAR_TILES}/${ZOOM}/${x}/${y}.png?_natl=${Date.now()}`).then(img => {
          if (img) ctx.drawImage(img, (x - x0) * 256, (y - y0) * 256);
          else missing++;
        }));
      }
    }
    const [mask, st] = await Promise.all([latestMask(), loadStates(), ...jobs]);
    // Without the precip-type grid, clear-air clutter and snow can't be told
    // from rain — no shot beats a wrong one.
    if (!mask || missing > 3) throw new Error(mask ? `${missing} radar tiles missing` : 'no precip-type grid');
    const { data } = ctx.getImageData(0, 0, width, height);
    const tally = new Map();
    for (let py = 0; py < height; py += STRIDE) {
      const lat = latAt(py);
      for (let px = 0; px < width; px += STRIDE) {
        const o = (py * width + px) * 4;
        if (data[o + 3] === 0) continue;
        const dbz = n0qDbz(data[o], data[o + 1], data[o + 2]) ?? 0;
        if (dbz < SNOW_DBZ) continue;
        const id = st.px[o] - 1;
        if (id < 0 || st.px[o + 1] !== 255 - id || st.px[o + 3] !== 255) continue; // off land, or a blended border pixel
        const lon = lonAt(px);
        const type = ptypeNear(mask, lon, lat, 1);
        if (!type) continue;
        // Snow returns are inherently weak, so snow counts by area, not echo strength.
        if (type === 'rain' && dbz < RAIN_DBZ) continue;
        const wgt = type === 'snow' || dbz < MODERATE_DBZ ? 1 : dbz < HEAVY_DBZ ? 4 : 8;
        const t = tally.get(id) ?? { rain: 0, snow: 0, heavy: 0, at: { rain: [0, 0], snow: [0, 0] } };
        t[type] += wgt;
        if (type === 'rain' && wgt >= 8) t.heavy++;
        t.at[type][0] += lat * wgt;
        t.at[type][1] += lon * wgt;
        tally.set(id, t);
      }
    }
    const rank = (type, min) => [...tally]
      .filter(([, t]) => t[type] >= min)
      .sort((a, b) => b[1][type] - a[1][type])
      .map(([id, t]) => ({ name: st.names[id], weight: t[type], heavy: t.heavy, lat: t.at[type][0] / t[type], lon: t.at[type][1] / t[type] }));
    return { rain: rank('rain', MIN_RAIN), snow: rank('snow', MIN_SNOW) };
  }

  async function winterWarnings() {
    try {
      const res = await fetchWithTimeout(WINTER_URL, { headers: { Accept: 'application/geo+json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { features } = await res.json();
      const codes = features.flatMap(f => f.properties.geocode?.UGC ?? []).map(z => z.slice(0, 2));
      return [...new Set(codes)].filter(c => !OFF_MAP.has(c)).sort();
    } catch (err) {
      console.warn('[national] winter warnings unavailable:', err.message);
      return [];
    }
  }

  async function prepare() {
    if (busy || Date.now() - lastTry < RESCAN_MS) return;
    busy = true;
    lastTry = Date.now();
    try {
      const [radar, warned] = await Promise.all([scanRadar(), winterWarnings()]);
      result = { at: Date.now(), ...radar, warned };
    } catch (err) {
      console.warn('[national] scan failed:', err.message);
    } finally {
      busy = false;
    }
  }

  return {
    prepare,
    // null when stale, or when the whole country is dry.
    get: () => (result && Date.now() - result.at < FRESH_MS && (result.rain.length || result.snow.length) ? result : null),
    bounds: boundsToLeaflet(CONUS_BBOX),
  };
}

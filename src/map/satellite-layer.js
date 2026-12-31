// Satellite map mode: GOES-East imagery — the view from space between
// radar-driven shots. The headline channels are animated loops from NASA
// GIBS, which keeps every 10-minute frame addressable by timestamp: GeoColor
// (true color by day, IR + city lights at night) and clean infrared. IEM's
// tile cache supplies water vapor plus the fallbacks — those are latest-frame
// only (no time-lag offsets), so they air as stills. Either way the
// reflectivity loop keeps animating on top — the classic satellite/radar
// composite.
import L from 'leaflet';
import { safeTmsLayer } from './tms-tile.js';
import { sunTimes, sunElevation } from '../utils/sun.js';
import { fetchWithTimeout } from '../utils/net.js';

const BASE = 'https://iem.weather.im/cache/tile.py/1.0.0';
// NASA GIBS GOES-East imagery: full-hemisphere (frames a Gulf storm anywhere
// it forms, where IEM's fixed CONUS sector can cut it off), WMTS {z}/{y}/{x}
// order, CORS-open. The time slot takes `default` (latest frame) or an ISO
// stamp on the 10-minute cadence. Each layer only exists in one tile matrix
// set — asking Band13 for Level7 is a 400. Tiles are served no-store, so loop
// frames must stay mounted for the whole shot; there's no cache to lean on.
// GIBS publishes ~50 minutes behind real time.
const GIBS = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';
const gibsUrl = (layer, level, time) =>
  `${GIBS}/${layer}/default/${time}/GoogleMapsCompatible_Level${level}/{z}/{y}/{x}.png`;

export const CHANNELS = [
  // GIBS loops. `fallback` is the IEM still that takes the slot in the
  // rotation while GIBS isn't answering.
  { key: 'geocolor', gibs: 'GOES-East_ABI_GeoColor', level: 7, dayOnly: true, fallback: 'vis', label: 'GeoColor Satellite', sub: 'true color as seen from space' },
  { key: 'irloop', gibs: 'GOES-East_ABI_Band13_Clean_Infrared', level: 6, fallback: 'ir', label: 'Infrared Satellite', sub: 'cloud-top temperature — brightest white = coldest, tallest tops' },
  // IEM stills. vis/ir only air as fallbacks for the loops above.
  { key: 'wv', tiles: 'goes-east-wv-4km-900913', label: 'Water Vapor', sub: 'upper-level moisture — orange = dry air aloft' },
  { key: 'vis', tiles: 'goes-east-vis-1km-900913', dayOnly: true, rotation: false, label: 'Visible Satellite', sub: 'clouds as seen from space in daylight' },
  { key: 'ir', tiles: 'goes-east-ir-4km-900913', rotation: false, label: 'Infrared Satellite', sub: 'cloud-top temperature — bright colors = tall storm tops' },
];

const MAX_ZOOM = 14;
const OPACITY = 0.9;
// Visible imagery near the terminator is half-dark and reads on air as a
// broken feed — require the sun comfortably up, not merely risen.
const DAY_BUFFER_MS = 45 * 60 * 1000;
// GIBS GeoColor keeps its night blend (IR + city lights) until the sun is
// well up — calibrated Dec 2026 over the ArkLaTex: still city lights at ~17°
// elevation, clean daylight by ~18°. It's gated on frame time, not wall clock
// (the loop runs 2 h deep and GIBS lags ~50 min), at the region's worst corner.
const GEOCOLOR_MIN_ELEV = 20;
const GIBS_LAG_MS = 50 * 60 * 1000;

// Loop shape: 12 frames = the last 2 hours. A day-only loop trims to its
// daylit frames (newest back), and airs only with at least MIN_DAY_FRAMES —
// an hour of motion — so it isn't limited to the few hours a whole 2-hour
// loop clears the elevation gate. Hard cuts, not crossfades —
// cloud fields jump 10 minutes per frame, so a blend just ghosts them, and a
// cut costs the software renderer nothing.
const LOOP_FRAMES = 12;
const MIN_DAY_FRAMES = 7;
const STEP_MS = 10 * 60 * 1000;
const FRAME_MS = 500;
const HOLD_NEWEST_MS = 1800;
// Don't start cycling until every frame has painted (or failed) — a loop that
// starts early jumps from 2 h ago straight to now. Past this, cycle whatever
// is ready rather than sit on a still for the whole shot.
const READY_WAIT_MS = 8000;
const PROBE_FRESH_MS = 3 * 60 * 1000;
const PROBE_EVERY_MS = 10 * 60 * 1000;
// Probe tile: a z5 tile over the ArkLaTex — exists in every matrix set.
const PROBE_TILE = '5/12/7';

export function createSatelliteLayer(map, geo) {
  // Own pane above the outlook fills, below the radar loop; state borders
  // and labels stay on top.
  map.createPane('satellite');
  const pane = map.getPane('satellite');
  pane.style.zIndex = 440;
  pane.style.pointerEvents = 'none';

  const [w, s, e, n] = geo.bbox;
  const center = { lat: (s + n) / 2, lon: (w + e) / 2 };

  function isDaylight(now = new Date()) {
    const { sunrise, sunset } = sunTimes(now, center.lat, center.lon);
    if (!sunrise || !sunset) return false;
    return now.getTime() >= sunrise.getTime() + DAY_BUFFER_MS
        && now.getTime() <= sunset.getTime() - DAY_BUFFER_MS;
  }

  // Newest GIBS frame time per layer, read off the `default` tile's
  // Layer-Time-Actual header (CORS-exposed). Doubles as the health check
  // that decides loop vs IEM fallback in the rotation.
  const latest = new Map(); // gibs layer → { time: ms|null, at: ms }
  async function probe(ch) {
    try {
      const res = await fetchWithTimeout(gibsUrl(ch.gibs, ch.level, 'default').replace('{z}/{y}/{x}', PROBE_TILE), { timeoutMs: 8000, cache: 'no-store' });
      const t = Date.parse(res.headers.get('layer-time-actual') ?? '');
      if (!res.ok || !Number.isFinite(t)) throw new Error(`GIBS probe ${res.status}`);
      latest.set(ch.gibs, { time: t, at: Date.now() });
      return t;
    } catch (err) {
      console.warn('[satellite]', ch.gibs, err.message);
      latest.set(ch.gibs, { time: null, at: Date.now() });
      return null;
    }
  }
  const probeAll = () => CHANNELS.filter(c => c.gibs).forEach(probe);
  probeAll();
  setInterval(probeAll, PROBE_EVERY_MS);

  const gibsOk = (ch) => latest.get(ch.gibs)?.time != null;

  // Daylit frames of a day-only GIBS loop, newest back: stops at the first
  // frame not daylit at every corner of the region (0 when even the newest
  // isn't — the night blend is near-black with city lights).
  const corners = [[s, w], [s, e], [n, w], [n, e]];
  const daylitAt = t => corners.every(([lat, lon]) => sunElevation(new Date(t), lat, lon) >= GEOCOLOR_MIN_ELEV);
  const newestTime = ch => latest.get(ch.gibs)?.time ?? Date.now() - GIBS_LAG_MS;
  function daylitFrames(ch, newest = newestTime(ch)) {
    let n = 0;
    while (n < LOOP_FRAMES && daylitAt(newest - n * STEP_MS)) n++;
    return n;
  }
  // Loop depth on air: day-only loops trim to their daylit frames. Shots that
  // air GeoColor whatever the hour (a tropical system from space) get the
  // full loop when there aren't enough — a night loop beats a night still.
  function loopFrames(ch, newest) {
    const d = ch.dayOnly ? daylitFrames(ch, newest) : LOOP_FRAMES;
    return d >= MIN_DAY_FRAMES ? d : LOOP_FRAMES;
  }

  // Channels airable right now — the director rotates through these. Day-only
  // channels drop out after dark (GeoColor needs an hour of daylit frames,
  // ~11:30 am–3:30 pm CST in December, 9 am–6 pm in June); a GIBS loop that
  // failed its last probe airs as its IEM still instead.
  function channels() {
    const day = isDaylight();
    return CHANNELS
      .filter(c => c.rotation !== false)
      .map(c => (c.gibs && !gibsOk(c) ? CHANNELS.find(f => f.key === c.fallback) : c))
      .filter(c => c && (!c.dayOnly || (c.gibs ? daylitFrames(c) >= MIN_DAY_FRAMES : day)));
  }

  // True when `key` itself (not its IEM fallback) can air right now.
  const airable = key => channels().some(c => c.key === key);

  // Map motion gate (same idea as the radar loop): no frame cuts and no new
  // frame layers while the camera is flying — the software renderer is busy.
  let moving = false;
  map.on('movestart', () => { moving = true; });
  map.on('moveend', () => { moving = false; });

  let loop = null; // { frames, idx, timer, ... } for the channel on air

  function makeLayer(tpl, ch, extra = {}) {
    const lyr = safeTmsLayer(tpl, {
      pane: 'satellite',
      opacity: OPACITY,
      maxZoom: MAX_ZOOM,
      ...(ch.level ? { maxNativeZoom: ch.level } : {}), // GIBS is native to z6/z7 — upsample past it rather than blank out
      keepBuffer: 2,
      crossOrigin: 'anonymous',
      ...extra,
    });
    // These tiles are served no-store, so a tile that 4xx's transiently or
    // whose request is dropped mid-fly stays blank with no cache to fall back
    // on. Retry a failed tile a few times with a cache-buster (both hosts 200
    // on an extra query param) so the frame fills in instead of holding the
    // hole. A loop frame that still can't fill is dropped from the cycle.
    lyr.on('tileerror', ev => {
      const el = ev?.tile;
      if (!el || !map.hasLayer(lyr)) return;
      const k = (el._satRetry = (el._satRetry || 0) + 1);
      if (k > 3) { lyr._satBad = true; return; }
      const base = (el.src || '').split('?')[0];
      if (!base) return;
      setTimeout(() => {
        if (map.hasLayer(lyr) && el.isConnected) el.src = `${base}?_r=${Date.now()}`;
      }, 350 * k);
    });
    // "Loaded" isn't "paintable": Chrome decodes images lazily at raster time,
    // and with GPU raster an undecoded image draws blank for a frame first —
    // so the first pass through a loop flashed each frame as it was revealed.
    // Force-decode every tile before the frame counts as ready.
    let gen = 0;
    lyr.on('loading', () => { gen++; lyr._satReady = false; });
    lyr.on('load', () => {
      const g = gen;
      const tiles = Object.values(lyr._tiles ?? {}).map(t => t.el?.decode?.().catch(() => {}));
      Promise.all(tiles).then(() => { if (g === gen) lyr._satReady = true; });
    });
    return lyr;
  }

  const setVisible = (lyr, on) => {
    const el = lyr.getContainer?.();
    if (el) el.style.visibility = on ? '' : 'hidden';
  };

  // Older frames for a GIBS channel, built once the newest frame time is
  // known and the camera has landed (a layer added mid-flight fetches tiles
  // for a view it's about to leave). Hidden frames still load — visibility
  // only skips painting — so cutting between them is instant.
  async function buildLoop(ch, l) {
    const fresh = latest.get(ch.gibs);
    const t = fresh?.time != null && Date.now() - fresh.at < PROBE_FRESH_MS ? fresh.time : await probe(ch);
    if (t == null || loop !== l) return; // GIBS down: the newest frame airs as a still
    while (moving) {
      await new Promise(r => map.once('moveend', r));
      if (loop !== l) return;
    }
    // Oldest → newest; the `default` layer already on air is the last frame.
    for (let i = loopFrames(ch, t) - 1; i >= 1; i--) {
      const iso = new Date(t - i * STEP_MS).toISOString().replace('.000Z', 'Z');
      const lyr = makeLayer(gibsUrl(ch.gibs, ch.level, iso), ch).addTo(map);
      setVisible(lyr, false);
      l.frames.splice(l.frames.length - 1, 0, lyr);
    }
    l.idx = l.frames.length - 1;
    const builtAt = Date.now();
    let nextAt = 0;
    l.timer = setInterval(() => {
      if (loop !== l || moving) return;
      const now = Date.now();
      if (now < nextAt) return;
      const usable = (f) => f._satReady && !f._satBad;
      // Hold the still until the whole set has painted (or the wait runs out).
      if (now - builtAt < READY_WAIT_MS && l.frames.some(f => !f._satReady && !f._satBad)) return;
      for (let k = 1; k <= l.frames.length; k++) {
        const j = (l.idx + k) % l.frames.length;
        if (j === l.frames.length - 1 || usable(l.frames[j])) {
          if (j !== l.idx) {
            setVisible(l.frames[j], true); // show first, then hide — never a gap
            setVisible(l.frames[l.idx], false);
            l.idx = j;
          }
          break;
        }
      }
      nextAt = now + (l.idx === l.frames.length - 1 ? HOLD_NEWEST_MS : FRAME_MS);
    }, 100);
  }

  function show(key) {
    hide();
    const channel = CHANNELS.find(c => c.key === key) ?? CHANNELS.find(c => c.key === 'irloop');
    // IEM channels are a 5-min sector cache (bust with a timestamp); GIBS
    // `default` is already no-store.
    const tpl = channel.gibs
      ? gibsUrl(channel.gibs, channel.level, 'default')
      : `${BASE}/${channel.tiles}/{z}/{x}/{y}.png?_ts=${Date.now()}`;
    const l = { frames: [makeLayer(tpl, channel, { updateWhenIdle: false }).addTo(map)], idx: 0, timer: null, channel };
    loop = l;
    if (channel.gibs) buildLoop(channel, l);

    // Fade the pane in over the grey basemap — a hard cut to full-frame
    // imagery flashes.
    const t0 = performance.now();
    pane.style.opacity = '0';
    const step = (now) => {
      if (loop !== l) return; // hidden/replaced mid-fade
      const t = Math.min(1, (now - t0) / 350);
      pane.style.opacity = String(t);
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    return channel.gibs ? { ...channel, spanMin: loopFrames(channel, newestTime(channel)) * STEP_MS / 60_000 } : channel;
  }

  function hide() {
    if (!loop) return;
    clearInterval(loop.timer);
    loop.frames.forEach(f => map.removeLayer(f));
    loop = null;
  }

  // Infrared and water vapor color the clouds themselves, in the same greens
  // and blues as radar: a rain key beside them would mislabel cloud tops.
  const falseColor = () => !!loop && !['geocolor', 'vis'].includes(loop.channel.key);

  return { show, hide, channels, airable, falseColor };
}

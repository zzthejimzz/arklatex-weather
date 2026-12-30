// Edge-to-edge color temperature map (data/temp-grid.js frames), with the
// forecast's rain / snow / ice painted over it. This is what sits behind a
// quiet day instead of the bare grey basemap.
//
// One small canvas, repainted in place and stretched over the grid's bounds:
// stepping the 24-hour loop is a single putImageData, with no image decode to
// flash and nothing animating between steps (the VPS has no GPU).
import L from 'leaflet';
import { PRECIP_MIN_MM } from '../data/temp-grid.js';

const W = 480;
const H = 330;
const ALPHA = 0.76;
const STEP_F = 2; // shade in 2° bands — reads as a weather map, not a blur

const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const stops = list => list.map(([v, c]) => [v, hex(c)]);
// Same hues as the chips' banded ramps (temps-layer.js), anchored mid-band and
// blended between, so a town's number and the ground under it agree.
// The 30s–50s carry extra steps: a mild winter night only spans ~15°, and
// should still show where it's colder.
const TEMP = stops([[8, '#9a6be8'], [22, '#6d4fd8'], [32, '#3b5bdb'], [39, '#2589e0'], [45, '#1fb0d8'], [51, '#1fb893'],
  [58, '#55ba4c'], [66, '#a3c93a'], [76, '#f0be35'], [87, '#ee861d'], [97, '#dc3535'], [108, '#a11d4a']]);
const DEW = stops([[35, '#2ea3e6'], [51, '#22b896'], [57, '#8fc43f'], [62, '#f0be35'], [67, '#ee861d'], [72, '#dc3535'], [78, '#b823c9']]);
const RAMPS = { tempF: TEMP, feelsF: TEMP, dewF: DEW };
const TITLES = { tempF: 'Temperature', feelsF: 'Feels like', dewF: 'Dew point' };

export const PRECIP_COLORS = { rain: '#0f6b35', snow: '#f1f6ff', mix: '#a855f7', ice: '#ff4fa3' };
const PRECIP_RGB = Object.fromEntries(Object.entries(PRECIP_COLORS).map(([k, c]) => [k, hex(c)]));

function rampColor(ramp, v) {
  if (v <= ramp[0][0]) return ramp[0][1];
  for (let i = 1; i < ramp.length; i++) {
    const [v1, b] = ramp[i];
    if (v > v1) continue;
    const [v0, a] = ramp[i - 1];
    const t = (v - v0) / (v1 - v0);
    return a.map((x, j) => Math.round(x + (b[j] - x) * t));
  }
  return ramp.at(-1)[1];
}

// 1 byte-triple per STEP_F band from -40 up.
const BAND0 = -40;
const BANDS = 90;
const LUTS = Object.fromEntries(Object.entries(RAMPS).map(([kind, ramp]) => [
  kind, Array.from({ length: BANDS }, (_, i) => rampColor(ramp, BAND0 + (i + 0.5) * STEP_F)),
]));

const mercY = lat => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const unMercY = y => (360 / Math.PI) * Math.atan(Math.exp(y)) - 90;

// Cubic (Catmull-Rom) weights for each output row/column. The grid is ~70 km
// apart; plain bilinear leaves visible diamonds at every grid point.
function axis(n, cells, posOf) {
  return Array.from({ length: n }, (_, i) => {
    const f = Math.max(0, Math.min(cells - 1, posOf(i)));
    const b = Math.min(cells - 2, Math.floor(f));
    const t = f - b;
    const w = [
      -0.5 * t + t * t - 0.5 * t ** 3,
      1 - 2.5 * t * t + 1.5 * t ** 3,
      0.5 * t + 2 * t * t - 1.5 * t ** 3,
      -0.5 * t * t + 0.5 * t ** 3,
    ];
    return { idx: [b - 1, b, b + 1, b + 2].map(k => Math.max(0, Math.min(cells - 1, k))), w };
  });
}

const CanvasOverlay = L.ImageOverlay.extend({
  _initImage() {
    const c = this._image = this._url;
    L.DomUtil.addClass(c, 'leaflet-image-layer');
    if (this._zoomAnimated) L.DomUtil.addClass(c, 'leaflet-zoom-animated');
    c.onselectstart = L.Util.falseFn;
    c.onmousemove = L.Util.falseFn;
  },
});

export function createTempFieldLayer(map) {
  // Above the outlook fills, below radar: any real echo still reads on top.
  map.createPane('tempField');
  const pane = map.getPane('tempField');
  pane.style.zIndex = 430;
  pane.style.pointerEvents = 'none';

  // Legend, top-left: the shading airs behind pages whose own title is about
  // something else, so it has to name itself.
  const keyEl = document.createElement('div');
  keyEl.id = 'field-key';
  keyEl.className = 'map-key';
  document.getElementById('map-keys')?.prepend(keyEl);

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(W, H);

  let overlay = null;
  let painted = null; // frame object on the canvas
  let axes = null;

  function resample(values, out) {
    const { cols, rows, ax, ay } = axes;
    // Columns first (rows × W), then rows.
    const mid = new Float32Array(rows * W);
    for (let r = 0; r < rows; r++) {
      for (let x = 0; x < W; x++) {
        const { idx, w } = ax[x];
        mid[r * W + x] = values[r * cols + idx[0]] * w[0] + values[r * cols + idx[1]] * w[1]
          + values[r * cols + idx[2]] * w[2] + values[r * cols + idx[3]] * w[3];
      }
    }
    for (let y = 0; y < H; y++) {
      const { idx, w } = ay[y];
      const [a, b, c, d] = idx.map(k => k * W);
      for (let x = 0; x < W; x++) {
        out[y * W + x] = mid[a + x] * w[0] + mid[b + x] * w[1] + mid[c + x] * w[2] + mid[d + x] * w[3];
      }
    }
    return out;
  }

  const buf = { v: new Float32Array(W * H), rain: new Float32Array(W * H), snow: new Float32Array(W * H), ice: new Float32Array(W * H) };

  function paint(f) {
    if (!axes || axes.lats !== f.lats) {
      const yN = mercY(f.lats[0]), yS = mercY(f.lats[f.rows - 1]);
      const latSpan = f.lats[0] - f.lats[f.rows - 1];
      axes = {
        lats: f.lats, cols: f.cols, rows: f.rows,
        ax: axis(W, f.cols, x => ((x + 0.5) / W) * (f.cols - 1)),
        ay: axis(H, f.rows, y => ((f.lats[0] - unMercY(yN + ((y + 0.5) / H) * (yS - yN))) / latSpan) * (f.rows - 1)),
      };
    }
    resample(f.values, buf.v);
    const p = f.precip;
    if (p) for (const k of ['rain', 'snow', 'ice']) resample(p[k], buf[k]);
    const lut = LUTS[f.kind];
    const px = img.data;
    for (let i = 0, o = 0; i < buf.v.length; i++, o += 4) {
      const c = lut[Math.max(0, Math.min(BANDS - 1, Math.floor((buf.v[i] - BAND0) / STEP_F)))];
      let r = c[0], g = c[1], b = c[2], a = ALPHA;
      if (p) {
        const rain = Math.max(0, buf.rain[i]), snow = Math.max(0, buf.snow[i]), ice = Math.max(0, buf.ice[i]);
        const total = rain + snow + ice;
        if (total >= PRECIP_MIN_MM) {
          const type = ice > 0.25 * total ? 'ice'
            : snow > 0.7 * total ? 'snow'
            : snow > 0.25 * total ? 'mix' : 'rain';
          const q = PRECIP_RGB[type];
          const m = Math.min(1, (total - PRECIP_MIN_MM) / 0.3) * Math.min(0.9, 0.62 + total * 0.1); // soft edge; heavier = more solid
          r = r * (1 - m) + q[0] * m;
          g = g * (1 - m) + q[1] * m;
          b = b * (1 - m) + q[2] * m;
          a = ALPHA + 0.08;
        }
      }
      px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = a * 255;
    }
    ctx.putImageData(img, 0, 0);
    painted = f;
  }

  // `span` fixes the legend's range (the loop spans all its frames).
  function showKey(f, { label = 'now', span } = {}) {
    const local = f.inRegion.map(k => f.values[k]);
    const [lo, hi] = (span ?? [Math.min(...local), Math.max(...local)]).map(Math.round);
    const a = Math.floor((lo - 2) / 5) * 5;
    const b = Math.max(a + 15, Math.ceil((hi + 2) / 5) * 5);
    const bar = Array.from({ length: 9 }, (_, i) => `rgb(${rampColor(RAMPS[f.kind], a + ((b - a) * i) / 8)})`).join(', ');
    const html = `<b>${TITLES[f.kind]} <span>${label}</span></b><i style="background:linear-gradient(90deg, ${bar})"></i>` +
      `<em><span>${a}°</span><span>${Math.round((a + b) / 2)}°</span><span>${b}°</span></em>`;
    if (keyEl._html !== html) keyEl.innerHTML = keyEl._html = html;
    keyEl.style.display = 'block';
  }

  function show(f, keyOpts) {
    if (painted !== f) paint(f);
    showKey(f, keyOpts);
    if (!overlay) {
      const bounds = [[f.lats[f.rows - 1], f.lons[0]], [f.lats[0], f.lons[f.cols - 1]]];
      overlay = new CanvasOverlay(canvas, bounds, { pane: 'tempField', interactive: false }).addTo(map);
    }
  }

  function hide() {
    keyEl.style.display = 'none';
    overlay?.remove();
    overlay = null;
  }

  return { show, hide };
}

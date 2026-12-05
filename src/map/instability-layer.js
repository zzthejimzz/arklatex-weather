// Storm-fuel map mode: CAPE shaded in hard-edged bands (filled-contour look)
// plus deep-layer shear arrows, from data/instability.js. The shading is
// rasterized once per shot to a canvas and laid down as a static image
// overlay — nothing animates, so it costs the software renderer nothing
// between camera moves (see STYLE_GUIDE motion rules).
import L from 'leaflet';

// CAPE (J/kg) → band color. Under 250 is left clear: the basemap showing
// through *is* the "no fuel" read. Bands follow the usual forecaster
// breakpoints — 1000 decent, 2000 strong, 3000+ extreme.
export const CAPE_BANDS = [
  [250, null],
  [500, '#4ade80'],
  [1000, '#a3e635'],
  [1500, '#facc15'],
  [2000, '#fb923c'],
  [3000, '#ef4444'],
  [4000, '#d946ef'],
  [Infinity, '#a855f7'],
];
const FILL_ALPHA = 0.5;

export function capeColor(v) {
  for (const [max, color] of CAPE_BANDS) if (v < max) return color;
  return CAPE_BANDS[CAPE_BANDS.length - 1][1];
}

// Shear (kt) → arrow tint: weak shear stays quiet; 40+ kt (supercell
// territory) and 55+ kt stand out.
function shearColor(kt) {
  if (kt < 25) return '#94a3b8';
  if (kt < 40) return '#e2e8f0';
  if (kt < 55) return '#fde047';
  return '#fb923c';
}

// Every Nth grid point gets an arrow — the full grid would be a hedge.
const ARROW_STEP_COL = 3;
const ARROW_STEP_ROW = 2;
const ARROW = '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M12 2 18 12h-4v10h-4V12H6Z" fill="currentColor" style="stroke: var(--map-ink)" stroke-width="1.2" stroke-linejoin="round"/></svg>';

const CANVAS_W = 640;
const CANVAS_H = 480;

const toRgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const BAND_RGB = CAPE_BANDS.map(([max, c]) => [max, c && toRgb(c)]);
const mercY = lat => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const unMercY = y => (360 / Math.PI) * Math.atan(Math.exp(y)) - 90;

// Bilinear CAPE at (lat, lon) on the regular grid (row 0 = north edge).
function sample(f, lat, lon) {
  const { lats, lons, cols, rows, cape } = f;
  const fr = ((lats[0] - lat) / (lats[0] - lats[rows - 1])) * (rows - 1);
  const fc = ((lon - lons[0]) / (lons[cols - 1] - lons[0])) * (cols - 1);
  const r0 = Math.max(0, Math.min(rows - 2, Math.floor(fr)));
  const c0 = Math.max(0, Math.min(cols - 2, Math.floor(fc)));
  const tr = Math.max(0, Math.min(1, fr - r0));
  const tc = Math.max(0, Math.min(1, fc - c0));
  const v = (r, c) => cape[r * cols + c];
  const top = v(r0, c0) * (1 - tc) + v(r0, c0 + 1) * tc;
  const bot = v(r0 + 1, c0) * (1 - tc) + v(r0 + 1, c0 + 1) * tc;
  return top * (1 - tr) + bot * tr;
}

// The image overlay is stretched linearly in Web Mercator, so rows are spaced
// in mercator y (not latitude) to land each pixel where its value belongs.
function render(f) {
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(CANVAS_W, CANVAS_H);
  const west = f.lons[0], east = f.lons[f.cols - 1];
  const yN = mercY(f.lats[0]), yS = mercY(f.lats[f.rows - 1]);
  const a = Math.round(FILL_ALPHA * 255);
  for (let py = 0; py < CANVAS_H; py++) {
    const lat = unMercY(yN + ((py + 0.5) / CANVAS_H) * (yS - yN));
    for (let px = 0; px < CANVAS_W; px++) {
      const lon = west + ((px + 0.5) / CANVAS_W) * (east - west);
      const v = sample(f, lat, lon);
      let rgb = null;
      for (const [max, c] of BAND_RGB) if (v < max) { rgb = c; break; }
      if (!rgb) continue;
      const o = (py * CANVAS_W + px) * 4;
      img.data[o] = rgb[0]; img.data[o + 1] = rgb[1]; img.data[o + 2] = rgb[2]; img.data[o + 3] = a;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

export function createInstabilityLayer(map) {
  // Shading sits with the other product rasters (above the hidden radar,
  // below state borders); arrows sit under the city labels.
  for (const [name, z] of [['instability', 452], ['shear', 630]]) {
    map.createPane(name);
    const pane = map.getPane(name);
    pane.style.zIndex = z;
    pane.style.pointerEvents = 'none';
  }
  let overlay = null;
  const arrows = L.layerGroup();

  // Paint one frame; returns the chip legend entries.
  function show(f) {
    hide();
    const bounds = [[f.lats[f.rows - 1], f.lons[0]], [f.lats[0], f.lons[f.cols - 1]]];
    overlay = L.imageOverlay(render(f), bounds, { pane: 'instability', interactive: false }).addTo(map);
    for (let r = 1; r < f.rows; r += ARROW_STEP_ROW) {
      for (let c = 1; c < f.cols; c += ARROW_STEP_COL) {
        const sh = f.shear[r * f.cols + c];
        if (!sh || sh.kt < 10) continue;
        // Arrow length grows with shear so strong flow reads at a glance.
        const size = Math.round(18 + Math.min(sh.kt, 70) * 0.3);
        arrows.addLayer(L.marker([f.lats[r], f.lons[c]], {
          pane: 'shear',
          interactive: false,
          keyboard: false,
          icon: L.divIcon({
            className: 'temp-anchor',
            html: `<div class="shear-mark" style="color:${shearColor(sh.kt)}">` +
              `<span class="shear-arrow" style="width:${size}px;height:${size}px;transform:rotate(${Math.round(sh.heading)}deg)">${ARROW}</span>` +
              `<b>${sh.kt}</b></div>`,
            iconSize: [0, 0],
          }),
        }));
      }
    }
    arrows.addTo(map);
    return CAPE_BANDS.slice(1).map(([max, color], i) => ({ color, label: `${CAPE_BANDS[i][0].toLocaleString()}+` }));
  }

  function hide() {
    if (overlay) { overlay.remove(); overlay = null; }
    arrows.remove();
    arrows.clearLayers();
  }

  return { show, hide };
}

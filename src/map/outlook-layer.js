// SPC outlook overlay (categorical + Day 1/2 tornado/wind/hail probabilities).
// Sits in its own "outlook" pane (z 400) below the radar pane so echoes read on top of
// the risk fills. Day 1 categorical stays on at low opacity as ambient
// context, except General Thunder (TSTM), whose green can be mistaken for
// radar echoes; the idle tour re-shows days 1–3 (and the Day 1/2 hazard
// probabilities) emphasized with every tier visible.
import L from 'leaflet';
import { fetchOutlook } from '../utils/spc-api.js';
import { styleForFeature, normalizeLabel } from '../utils/map-colors.js';
import { summarizeOutlook } from '../utils/outlook-summary.js';

// Opacity of the whole outlook pane. Features paint opaque inside it, so
// nested tiers (MRGL under SLGT under ENH…) keep SPC's exact colors and only
// the finished stack blends with the basemap.
// Ambient (regular radar shots) is a chosen compromise: an exact SPC match
// needs the emphasized ~85%, where light green/yellow echoes vanish into the
// Marginal/Slight fills; a faint tint keeps the radar clean but reads
// tan/olive. Half strength keeps the hues recognizable and light rain
// readable, and a full-strength outline (outlookLine pane) carries the exact
// tier color.
const AMBIENT_OPACITY = 0.5;
const EMPHASIZED_OPACITY = 0.85;
const AMBIENT_LINE_WEIGHT = 3;
const REFRESH_MS = 15 * 60 * 1000;

export function createOutlookLayer(map, geo) {
  // Same slot as overlayPane (under radar at 450), but its own element so
  // the opacity applies to the group rather than to each polygon.
  map.createPane('outlook');
  const pane = map.getPane('outlook');
  pane.style.zIndex = 400;
  pane.style.pointerEvents = 'none';
  // Ambient tier outlines, unfaded, just above the tint and still under radar.
  map.createPane('outlookLine');
  const linePane = map.getPane('outlookLine');
  linePane.style.zIndex = 401;
  linePane.style.pointerEvents = 'none';

  const hull = { type: 'Polygon', coordinates: [geo.hull] };
  const summarize = (data, hazard) => summarizeOutlook(data, hazard, hull);
  let layer = null;
  let currentDay = null;
  let currentHazard = 'cat';
  let emphasized = false;
  let lastKey = null;
  let lastSummary = null;
  let gen = 0; // bumped by every show()/hide() — an in-flight show that lost the race must not paint

  async function show(day = 'day1', { emphasize = false, force = false, hazard = 'cat' } = {}) {
    // The director calls show('day1') on every overview pass — skip the
    // re-render when nothing changed (the refresh timer passes force).
    const key = `${day}:${hazard}:${emphasize ? 1 : 0}`;
    if (!force && key === lastKey && layer) return lastSummary;
    const myGen = ++gen;

    let data;
    try {
      data = await fetchOutlook(day, hazard);
    } catch (err) {
      console.warn(`[outlook] ${day}/${hazard} fetch failed:`, err);
      return null;
    }
    // A hide() (drought/fire shot) or newer show() happened while we awaited —
    // painting now would resurrect the layer under someone else's fills.
    if (myGen !== gen) return null;

    const filter = f => emphasize || hazard !== 'cat' || normalizeLabel(f) !== 'TSTM';
    // On air each tier gets its full SPC fill + outline. Ambient: fill only
    // here (the tint), and the outline drawn separately in the tier's bright
    // fill color — SPC's dark stroke colors (#005500, #DDAA00) vanish on the
    // dark basemap.
    const fills = L.geoJSON(data, {
      pane: 'outlook',
      interactive: false,
      filter,
      style: f => {
        const s = styleForFeature(hazard, f);
        return emphasize ? s : { ...s, stroke: false };
      },
    });
    const next = emphasize ? fills : L.layerGroup([fills, L.geoJSON(data, {
      pane: 'outlookLine',
      interactive: false,
      filter,
      style: f => {
        const s = styleForFeature(hazard, f);
        const bright = s.fillColor?.startsWith('#') ? s.fillColor : s.color;
        return { ...s, fill: false, color: bright, weight: AMBIENT_LINE_WEIGHT, opacity: 1 };
      },
    })]);

    if (layer) layer.remove();
    pane.style.opacity = emphasize ? EMPHASIZED_OPACITY : AMBIENT_OPACITY;
    layer = next.addTo(map);
    currentDay = day;
    currentHazard = hazard;
    emphasized = emphasize;
    lastKey = key;
    lastSummary = summarize(data, hazard);
    return lastSummary;
  }

  // Fetch + summarize without painting — the director checks that a hazard
  // has a local area before committing the camera (and the screen) to the
  // shot. fetchOutlook caches, so the show() that follows a good peek is free.
  async function peek(day, hazard) {
    try {
      return summarize(await fetchOutlook(day, hazard), hazard);
    } catch (err) {
      console.warn(`[outlook] ${day}/${hazard} peek failed:`, err);
      return null;
    }
  }

  // Fully off — for shots whose own fills would collide with the risk colors
  // (the drought monitor and fire weather outlook run the same
  // yellow→orange→red ramp). currentDay is
  // cleared so the refresh timer can't resurrect the layer mid-shot; the next
  // show() call brings it back.
  function hide() {
    gen++;
    if (layer) layer.remove();
    layer = null;
    currentDay = null;
    lastKey = null;
  }

  // Keep the ambient layer current — outlooks are reissued several times a day.
  setInterval(() => {
    if (currentDay) show(currentDay, { emphasize: emphasized, force: true, hazard: currentHazard });
  }, REFRESH_MS);

  return { show, hide, peek };
}

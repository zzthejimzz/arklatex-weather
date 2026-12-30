// Vector basemap: OpenFreeMap (OpenMapTiles schema) rendered by MapLibre GL,
// hosted inside Leaflet via @maplibre/maplibre-gl-leaflet so every existing
// Leaflet layer (radar loop, outlooks, alert polygons, panes) survives as-is.
//
// Why vector: CARTO raster tiles can't label county roads at broadcast zooms,
// and their free tier is non-commercial. OpenFreeMap is free for commercial
// use, and vector text stays crisp at any fractional zoom.
//
// Architecture — TWO GL layers sharing the same tiles:
//   1. base   (tilePane, z200): every non-symbol layer, recolored to the grey
//      "Pivotal" palette (land #595959 / water #191919 — same targets the old
//      CSS filter hit, so radar saturation/blur tuning still reads the same).
//   2. labels (labels pane, z650): symbol layers only, transparent background,
//      white text + dark halos, sizes scaled up for 1080p broadcast. Living in
//      the labels pane keeps names ABOVE radar, exactly like the old CARTO
//      label tiles.
//
// GL zoom = Leaflet zoom - 1 (the plugin offsets automatically). Every
// min/max zoom below is a GL zoom; comments give the Leaflet equivalent.
import L from 'leaflet';
import 'maplibre-gl/dist/maplibre-gl.css';
import '@maplibre/maplibre-gl-leaflet';

const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';
const FETCH_TIMEOUT_MS = 8000;
// The plugin default is 0.1, making each GL canvas 120% of the map in both
// dimensions (44% more pixels). Camera updates keep the canvases aligned, so
// a narrow overscan is enough while materially reducing SwiftShader work.
const GL_PADDING = 0.02;

// ---- grey Pivotal palette ---------------------------------------------------
const LAND = '#595959';
const WATER = '#191919';

const BASE_RECOLOR = {
  background: LAND,
  water: WATER,
  waterway: WATER,
  landuse_residential: '#626262', // urban footprint slightly lighter — towns read as blobs
  'aeroway-taxiway': '#4a4a4a',
  'aeroway-runway': '#4a4a4a',
  'aeroway-area': '#4f4f4f',
  road_area_pier: LAND,
  road_pier: '#4a4a4a',
  highway_minor: '#494949',
  highway_major_inner: '#404040',
  highway_major_subtle: '#464646',
  highway_motorway_inner: '#383838',
  highway_motorway_subtle: '#3f3f3f',
  highway_motorway_bridge_inner: '#383838',
  tunnel_motorway_inner: '#444444',
  boundary_2: '#808080',
  boundary_3: '#787878', // counties — see filter override below
};

// Positron layers that don't belong on a broadcast weather map: building
// footprints, foot paths, railways, road casings (roads render as single
// dark lines on grey), landcover + parks, disputed borders. Parks/woods used
// to get a faintly green grey, but OpenMapTiles' `park` layer includes the
// Oklahoma tribal nations (as nature_reserve) and the Ouachita/Ozark national
// forests — on wide shots that read as a green wash over OK/AR that viewers
// took for outlook/radar color. Flat land grey instead, and fewer fills for
// SwiftShader.
const BASE_DROP =
  /^(building|highway_path|railway|.*_casing$|landcover|park|boundary_disputed)/;

// ---- label styling ----------------------------------------------------------
const TEXT_SCALE = 1.25; // broadcast legibility at 1080p

// When labels/roads are restored after a camera move (see addVectorBasemap),
// ramp their opacity instead of hard-popping — the "populating" beat reads as a
// deliberate reveal rather than a stutter. Baked as a paint-opacity transition
// on every fadeable layer so the runtime only has to toggle the opacity value.
const FADE_MS = 220;

// Per-layer text colors; everything else gets plain white.
const TEXT_COLOR = {
  waterway_line_label: '#a8c3d4',
  water_name_point_label: '#a8c3d4',
  water_name_line_label: '#a8c3d4',
  label_other: '#dcdcdc',
  label_state: '#c9c9c9',
};

// GL minzoom overrides (Leaflet = GL + 1):
//  - city/town/village labels start at GL 7.45 = Leaflet 8.45, the exact
//    cutoff where the curated overlay in map/cities.js hands off (keep in
//    sync!). GL can't collision-avoid DOM markers, so the overview band
//    belongs entirely to curated labels. State capitals (label_city_capital)
//    stay GL at all zooms — the curated list never includes them.
//  - road names/shields are pulled WAY down from their street-app defaults
//    (12.2–15) so they populate at warning-tour zoom.
const LABEL_MINZOOM = {
  label_city: 7.45,
  label_town: 7.45,
  label_village: 8.2,
  label_other: 9,
  'highway-name-major': 9,
  'highway-name-minor': 11,
  'highway-shield-us-interstate': 7,
  road_shield_us: 8,
};

const LABEL_DROP = /^(highway-name-path)$/;

// Scale a text-size / icon-size value by `f`, whatever legal form it takes:
// plain number, {stops:[[z,v],…]}, or interpolate/step expressions.
function scaleSize(value, f) {
  if (typeof value === 'number') return Math.round(value * f * 100) / 100;
  if (Array.isArray(value)) {
    const op = value[0];
    if (op === 'interpolate') {
      const out = value.slice();
      for (let i = 4; i < out.length; i += 2) out[i] = scaleSize(out[i], f);
      return out;
    }
    if (op === 'step') {
      const out = value.slice();
      out[2] = scaleSize(out[2], f);
      for (let i = 4; i < out.length; i += 2) out[i] = scaleSize(out[i], f);
      return out;
    }
    return value; // unknown expression — leave untouched
  }
  if (value && typeof value === 'object' && Array.isArray(value.stops)) {
    return { ...value, stops: value.stops.map(([z, v]) => [z, scaleSize(v, f)]) };
  }
  return value;
}

function buildBaseStyle(style) {
  const layers = [];
  for (const src of style.layers) {
    if (src.type === 'symbol' || BASE_DROP.test(src.id)) continue;
    const layer = structuredClone(src);
    layer.paint = layer.paint || {};
    const color = BASE_RECOLOR[layer.id];
    if (color) {
      if (layer.type === 'background') layer.paint['background-color'] = color;
      else if (layer.type === 'fill') layer.paint['fill-color'] = color;
      else if (layer.type === 'line') layer.paint['line-color'] = color;
    }
    // Arm the settle fade-in (roads are lines; landuse is a fill).
    if (layer.type === 'line') layer.paint['line-opacity-transition'] = { duration: FADE_MS, delay: 0 };
    else if (layer.type === 'fill') layer.paint['fill-opacity-transition'] = { duration: FADE_MS, delay: 0 };
    // boundary_3 ships as admin_level 3–6, which includes state lines we
    // already draw in white above the radar. Restrict to 5–6: county lines.
    if (layer.id === 'boundary_3') {
      layer.filter = [
        'all',
        ['>=', ['get', 'admin_level'], 5],
        ['<=', ['get', 'admin_level'], 6],
        ['!=', ['get', 'maritime'], 1],
      ];
    }
    layers.push(layer);
  }
  layers.push(FLIGHT_STATE_LINE);
  return {
    version: 8,
    sources: { openmaptiles: style.sources.openmaptiles },
    sprite: style.sprite,
    glyphs: style.glyphs,
    layers,
  };
}

// GL stand-in for the white state borders during a camera glide. The real
// ones are Leaflet SVG (basemap.js addStateBorders), which flight-veil.js
// takes off air mid-flight; GL re-renders every frame, so this copy holds the
// geography in place until the SVG lines fade back in. Matches their look
// (1.5px white @ 0.75). Opacity 0 at rest — GL skips drawing a zero-opacity
// line, so it's free between flights — and toggled by paint only, never
// visibility, which would make GL re-parse every tile of the source.
const FLIGHT_STATE_OPACITY = 0.75;
const FLIGHT_STATE_LINE = {
  id: 'boundary_state_flight',
  type: 'line',
  source: 'openmaptiles',
  'source-layer': 'boundary',
  filter: ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]],
  layout: { 'line-join': 'round', 'line-cap': 'round' },
  paint: { 'line-color': '#ffffff', 'line-width': 1.5, 'line-opacity': 0 },
};

function buildLabelsStyle(style) {
  const layers = [];
  for (const src of style.layers) {
    if (src.type !== 'symbol' || LABEL_DROP.test(src.id)) continue;
    const layer = structuredClone(src);
    layer.paint = layer.paint || {};
    layer.layout = layer.layout || {};
    layer.paint['text-color'] = TEXT_COLOR[layer.id] || '#ffffff';
    layer.paint['text-halo-color'] = '#0a0a0a';
    layer.paint['text-halo-width'] = 1.5;
    layer.paint['text-halo-blur'] = 0.75;
    // Arm the settle fade-in.
    layer.paint['text-opacity-transition'] = { duration: FADE_MS, delay: 0 };
    layer.paint['icon-opacity-transition'] = { duration: FADE_MS, delay: 0 };
    if (layer.layout['text-size'] != null)
      layer.layout['text-size'] = scaleSize(layer.layout['text-size'], TEXT_SCALE);
    if (layer.layout['icon-size'] != null)
      layer.layout['icon-size'] = scaleSize(layer.layout['icon-size'], TEXT_SCALE);
    if (LABEL_MINZOOM[layer.id] != null) layer.minzoom = LABEL_MINZOOM[layer.id];
    layers.push(layer);
  }
  return {
    version: 8,
    sources: { openmaptiles: style.sources.openmaptiles },
    sprite: style.sprite,
    glyphs: style.glyphs,
    layers, // no background layer → transparent canvas over the radar
  };
}

/**
 * Add the vector base + label layers to a Leaflet map.
 * Throws if the style can't be fetched — caller falls back to raster.
 */
export async function addVectorBasemap(map) {
  const res = await fetch(STYLE_URL, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`style HTTP ${res.status}`);
  const style = await res.json();

  const baseStyle = buildBaseStyle(style);
  const base = L.maplibreGL({
    style: baseStyle,
    padding: GL_PADDING,
    attribution: '', // Leaflet attribution set once in basemap.js
  }).addTo(map);

  const labelsStyle = buildLabelsStyle(style);
  const labels = L.maplibreGL({
    pane: 'labels',
    style: labelsStyle,
    padding: GL_PADDING,
    attribution: '',
  }).addTo(map);

  // Cut GL repaint cost while the camera flies. Under software rendering (no GPU
  // on the VPS) every frame of a flyTo re-rasters the whole scene, and the
  // parabola's wide zoom-out frames are the priciest — that's the zoom stutter.
  // Two things dominate a repaint and are both useless mid-flight, so drop them
  // for the duration of the move and restore on settle:
  //   1. Labels — symbol placement/collision is the single most expensive step,
  //      and text is illegible while moving anyway.
  //   2. Heavy base geometry — roads, landuse, aeroway: the bulk of the line
  //      tessellation. Land/water/boundaries stay so the map keeps its shape.
  const HEAVY_BASE = /^(highway|road|tunnel|bridge|landuse|landcover|aeroway|park)/;
  const glBase = base.getMaplibreMap();
  const glLabels = labels.getMaplibreMap();

  // The opacity paint property to ramp, by layer type.
  const opacityProps = type =>
    type === 'symbol' ? ['text-opacity', 'icon-opacity']
    : type === 'line' ? ['line-opacity']
    : type === 'fill' ? ['fill-opacity']
    : [];

  // Every layer dropped during a move and faded back on settle: all labels
  // (isLabel — these can also be suppressed for a whole shot, see below), plus
  // the heavy base geometry (roads/landuse/aeroway).
  const motionLayers = [
    ...labelsStyle.layers.map(l => ({ gl: glLabels, id: l.id, props: opacityProps(l.type), isLabel: true })),
    ...baseStyle.layers
      .filter(l => HEAVY_BASE.test(l.id))
      .map(l => ({ gl: glBase, id: l.id, props: opacityProps(l.type), isLabel: false })),
  ].filter(s => s.props.length);

  // When true, basemap labels stay hidden even after the camera settles — the
  // precip-tracking shot wants a clean map with only its own ringed town label,
  // not a duplicate GL name underneath. Base geometry still restores as usual.
  let labelsSuppressed = false;
  // The motion drop is in effect (set at takeoff, cleared on landing).
  let dropped = false;

  // Every mutation below guards on layer existence, not isStyleLoaded(): on a
  // live map glyphs/tiles keep streaming, so isStyleLoaded() reports false long
  // after the layers are registered and mutable — gating on it skipped the drop
  // on any flight that took off mid-load, and (worse) skipped the restore on
  // any landing while the new view's tiles were still arriving, leaving roads
  // and labels off for the whole shot.
  //
  // Labels hide outright (visibility:none skips symbol placement, which runs
  // even at opacity 0). Base geometry fades out by paint opacity instead: GL
  // skips drawing zero-opacity lines/fills just the same, and a visibility
  // change would make GL re-parse every tile of the source — at takeoff and
  // again on landing, right when the shot needs the CPU.
  // A hard cut (director's instant fitBounds for severe shots) fires the move
  // lifecycle synchronously with no animated frames to economize, so there is
  // nothing to drop — leave roads and labels up so they're present the
  // instant the camera lands.
  const hideForMove = () => {
    if (map._suppressMotionDrop) return;
    dropped = true;
    for (const s of motionLayers) {
      if (!s.gl.getLayer(s.id)) continue;
      if (s.isLabel) s.gl.setLayoutProperty(s.id, 'visibility', 'none');
      else for (const p of s.props) s.gl.setPaintProperty(s.id, p, 0); // fades via -transition
    }
    // The SVG state lines vanish instantly (flight-veil.js) — the GL stand-in
    // must appear just as fast, so drop its transition for the switch-on.
    if (glBase.getLayer(FLIGHT_STATE_LINE.id)) {
      glBase.setPaintProperty(FLIGHT_STATE_LINE.id, 'line-opacity-transition', { duration: 0, delay: 0 });
      glBase.setPaintProperty(FLIGHT_STATE_LINE.id, 'line-opacity', FLIGHT_STATE_OPACITY);
    }
  };

  // On settle, reveal labels at opacity 0 then ramp to 1 — the baked
  // -transition turns that into a fade, so the one-time populate reads as a
  // reveal, not a pop. Suppressed labels are left hidden. Runs on any landing
  // after a drop, including a hard cut that interrupted the glide.
  const showOnSettle = () => {
    if (!dropped) return;
    dropped = false;
    for (const s of motionLayers) {
      if (!s.isLabel || labelsSuppressed || !s.gl.getLayer(s.id)) continue;
      for (const p of s.props) s.gl.setPaintProperty(s.id, p, 0); // instant: still hidden
      s.gl.setLayoutProperty(s.id, 'visibility', 'visible');
    }
    requestAnimationFrame(() => {
      if (dropped) return; // already took off again
      for (const s of motionLayers) {
        if (!s.gl.getLayer(s.id) || (s.isLabel && labelsSuppressed)) continue;
        for (const p of s.props) s.gl.setPaintProperty(s.id, p, 1); // ramps via -transition
      }
      // Crossfade back: the SVG state lines fade in as the GL stand-in fades out.
      if (glBase.getLayer(FLIGHT_STATE_LINE.id)) {
        glBase.setPaintProperty(FLIGHT_STATE_LINE.id, 'line-opacity-transition', { duration: FADE_MS, delay: 0 });
        glBase.setPaintProperty(FLIGHT_STATE_LINE.id, 'line-opacity', 0);
      }
    });
  };

  // Director-driven per-shot label suppression. Applies immediately if the
  // camera is already settled; if a move is in flight, showOnSettle honors the
  // flag on landing either way.
  const setLabelsHidden = (on) => {
    if (on === labelsSuppressed) return;
    labelsSuppressed = on;
    if (!on && dropped) return; // mid-flight: showOnSettle brings them back
    for (const s of motionLayers) {
      if (!s.isLabel || !s.gl.getLayer(s.id)) continue;
      if (on) {
        s.gl.setLayoutProperty(s.id, 'visibility', 'none');
      } else {
        for (const p of s.props) s.gl.setPaintProperty(s.id, p, 0);
        s.gl.setLayoutProperty(s.id, 'visibility', 'visible');
      }
    }
    if (!on) {
      requestAnimationFrame(() => {
        for (const s of motionLayers) {
          if (!s.isLabel || !s.gl.getLayer(s.id)) continue;
          for (const p of s.props) s.gl.setPaintProperty(s.id, p, 1);
        }
      });
    }
  };
  // Reachable by anything holding the map (the director toggles it per shot).
  map.setBasemapLabelsHidden = setLabelsHidden;

  // Rivers and lakes lit blue for the River Watch page. Paint only, so no tile
  // is re-parsed.
  const RIVER_LIT = '#38bdf8';
  const LAKE_LIT = '#1d6fa5';
  const riverWidth = baseStyle.layers.find(l => l.id === 'waterway')?.paint['line-width'] ?? 1;
  let riversLit = false;
  map.setRiversLit = (on) => {
    if (on === riversLit) return;
    riversLit = on;
    if (glBase.getLayer('waterway')) {
      glBase.setPaintProperty('waterway', 'line-color', on ? RIVER_LIT : WATER);
      glBase.setPaintProperty('waterway', 'line-width', on ? 2.6 : riverWidth);
    }
    if (glBase.getLayer('water')) glBase.setPaintProperty('water', 'fill-color', on ? LAKE_LIT : WATER);
  };

  // A Leaflet zoom also emits movestart/moveend. Listening to both lifecycle
  // pairs hid every layer twice and ran the settle/fade property loop twice.
  map.on('movestart', hideForMove);
  map.on('moveend', showOnSettle);

  return { base, labels, setLabelsHidden };
}

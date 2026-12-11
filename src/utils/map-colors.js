// Official SPC fill/stroke pairs — the `fill`/`stroke` properties SPC ships in
// its own outlook GeoJSON (MDT/HIGH read from an archived High-risk day).
// Fills are opaque here; outlook-layer.js fades the whole pane as one group so
// nested tiers keep these exact colors instead of mixing where they stack.
// State lines and city labels render in panes above — same layering as SPC/Pivotal maps.
export const CATEGORICAL = {
  TSTM: { fill: '#C1E9C1', color: '#55BB55', weight: 2.5, label: 'General Thunder', order: 0 },
  MRGL: { fill: '#66A366', color: '#005500', weight: 2.5, label: 'Marginal',         order: 1 },
  SLGT: { fill: '#FFE066', color: '#DDAA00', weight: 2.5, label: 'Slight',           order: 2 },
  ENH:  { fill: '#FFA366', color: '#FF6600', weight: 2.5, label: 'Enhanced',         order: 3 },
  MDT:  { fill: '#E06666', color: '#CC0000', weight: 2.5, label: 'Moderate',         order: 4 },
  HIGH: { fill: '#EE99EE', color: '#CC00CC', weight: 2.5, label: 'High',             order: 5 },
};

// Official SPC probability colors — sourced from NOAA MapServer renderer (mapservices.weather.noaa.gov)
// Conditional Intensity Group (CIGn) tiers replace the legacy SIGN hatch; LABEL values are "CIG1"/"CIG2"/"CIG3".
const CIG1 = { fill: 'url(#cig1-hatch)', color: '#000000', weight: 1.5, label: 'Intensity 1', isHatch: true };
const CIG2 = { fill: 'url(#cig2-hatch)', color: '#000000', weight: 1.5, label: 'Intensity 2', isHatch: true };
const CIG3 = { fill: 'url(#cig3-hatch)', color: '#000000', weight: 1.5, label: 'Intensity 3', isHatch: true };

export const TORNADO = {
  '2':  { fill: '#79BA7A', color: '#1A731D', weight: 2.5, label: '2%' },
  '5':  { fill: '#BD998A', color: '#7F3F27', weight: 2.5, label: '5%' },
  '10': { fill: '#FFE481', color: '#FD8A2B', weight: 2.5, label: '10%' },
  '15': { fill: '#FF8080', color: '#FF0000', weight: 2.5, label: '15%' },
  '30': { fill: '#FF80FF', color: '#FF00FF', weight: 2.5, label: '30%' },
  '45': { fill: '#C896F7', color: '#912CEE', weight: 2.5, label: '45%' },
  '60': { fill: '#104E8B', color: '#083358', weight: 2.5, label: '60%' },
  CIG1, CIG2, CIG3,
};

// Shared 5–60% color ramp used by both hail and wind (NOAA MapServer values)
const HAIL_WIND_RAMP = {
  '5':  { fill: '#C5A392', color: '#8B4726', weight: 2.5, label: '5%' },
  '15': { fill: '#FFEB7F', color: '#FF9600', weight: 2.5, label: '15%' },
  '30': { fill: '#FF7F7F', color: '#FF0000', weight: 2.5, label: '30%' },
  '45': { fill: '#FF7FFF', color: '#FF00FF', weight: 2.5, label: '45%' },
  '60': { fill: '#C895F6', color: '#912CEE', weight: 2.5, label: '60%' },
};

export const WIND = {
  ...HAIL_WIND_RAMP,
  '75': { fill: '#5C85D6', color: '#2952A3', weight: 2.5, label: '75%' },
  '90': { fill: '#1AFFFF', color: '#00CCCC', weight: 2.5, label: '90%' },
  CIG1, CIG2, CIG3,
};

export const HAIL = {
  ...HAIL_WIND_RAMP,
  CIG1, CIG2,
};

// Day 3 any-severe probability — same ramp as hail/wind.
export const PROB = {
  ...HAIL_WIND_RAMP,
  CIG1, CIG2,
};

export const HAZARD_MAPS = { cat: CATEGORICAL, torn: TORNADO, wind: WIND, hail: HAIL, prob: PROB };

export const HAZARD_META = {
  cat:  { label: 'Categorical',  unit: 'risk level' },
  torn: { label: 'Tornado',      unit: 'probability' },
  wind: { label: 'Wind',         unit: 'probability' },
  hail: { label: 'Hail',         unit: 'probability' },
};

// SPC GeoJSON encodes probability as decimals (e.g. LABEL=0.05 for 5%).
// Convert to the integer string keys used in HAZARD_MAPS ("5", "15", …);
// non-numeric labels (TSTM, MRGL, CIG1…) pass through uppercased.
export function normalizeLabel(feature) {
  let raw = String(feature.properties?.LABEL ?? feature.properties?.label ?? '').trim().toUpperCase().replace('%', '');
  const num = parseFloat(raw);
  if (!isNaN(num)) raw = num < 1 ? String(Math.round(num * 100)) : String(Math.round(num));
  return raw;
}

export function styleForFeature(hazard, feature) {
  const colorMap = HAZARD_MAPS[hazard];
  if (!colorMap) return { fillColor: '#fff', fillOpacity: 0.2, color: '#888', weight: 1 };

  const entry = colorMap[normalizeLabel(feature)];
  if (!entry) return { fillColor: '#ffffff', fillOpacity: 0.1, color: '#555', weight: 1 };

  return {
    fillColor:   entry.fill,
    fillOpacity: 1,
    color:       entry.color,
    weight:      entry.weight ?? 1,
    dashArray:   entry.dashArray ?? null,
    opacity:     1,
  };
}

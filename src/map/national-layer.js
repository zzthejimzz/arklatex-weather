// Labels for the national radar shot: the states with the most going on, each
// at its echoes (snow in ice blue), plus an ArkLaTex marker for bearings. The
// regular city labels and basemap names step aside — at this zoom they crowd
// our corner of the map and name none of the places with weather.
import L from 'leaflet';
import { icon } from '../ui/icons.js';

const MAX_LABELS = 6;
const MIN_GAP_X = 150;
const MIN_GAP_Y = 46;

export function createNationalLayer(map, center) {
  const group = L.layerGroup();
  let on = false;

  function setLabelPanes(display) {
    for (const pane of ['cities', 'labels']) map.getPane(pane).style.display = display;
  }

  const mark = (lat, lon, html) => group.addLayer(L.marker([lat, lon], {
    pane: 'temps', interactive: false, keyboard: false,
    icon: L.divIcon({ className: 'temp-anchor', html, iconSize: [0, 0] }),
  }));

  // `zoom` = where the camera will land: spacing is judged there, since the
  // labels go up before the flight.
  function show({ rain, snow }, zoom) {
    hide();
    on = true;
    document.getElementById('map-keys')?.classList.add('national');
    setLabelPanes('none');
    mark(center.lat, center.lng, '<div class="natl-home"><i></i>ArkLaTex</div>');
    const placed = [map.project(center, zoom)];
    // Alternate the lists so a rainy day can't crowd the snow off the map.
    const queue = [];
    for (let i = 0; i < Math.max(rain.length, snow.length); i++) {
      for (const [s, type] of [[snow[i], 'snow'], [rain[i], 'rain']]) {
        if (!s) continue;
        // One tag per state: a state with both carries both icons.
        const same = queue.find(q => q.name === s.name);
        if (same) same.types.push(type);
        else queue.push({ ...s, types: [type] });
      }
    }
    for (const s of queue) {
      if (placed.length > MAX_LABELS) break;
      const p = map.project([s.lat, s.lon], zoom);
      if (placed.some(q => Math.abs(q.x - p.x) < MIN_GAP_X && Math.abs(q.y - p.y) < MIN_GAP_Y)) continue;
      placed.push(p);
      mark(s.lat, s.lon, `<div class="natl-tag${s.types.includes('snow') ? ' snowy' : ''}">${s.types.map(t => `<span class="${t}">${icon(t)}</span>`).join('')}${s.name}</div>`);
    }
    group.addTo(map);
  }

  function hide() {
    if (!on) return;
    on = false;
    document.getElementById('map-keys')?.classList.remove('national');
    group.remove();
    group.clearLayers();
    setLabelPanes('');
  }

  return { show, hide };
}

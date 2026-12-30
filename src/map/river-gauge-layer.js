// River Watch map mode: a chip per main river gauge (data/river-watch.js) with
// its level and a rising/falling arrow, plus a colored pin at any other gauge
// running action stage or higher. Shares the temps pane + chip styling; city
// labels hide while it airs because the chips carry their own names.
import L from 'leaflet';
import { icon } from '../ui/icons.js';

// AHPS' own flood-category colors (their national map legend): yellow →
// orange → red → purple as stage rises. Low water reuses the drought-monitor
// tan since it's the same "dry" story, not a flood one. `chip` is a
// readable-on-dark variant for chip text.
// Icons escalate by shape too (STYLE_GUIDE.md §11): cracked drop → empty
// drop → one band → two bands → solid + alert mark, so stage stays legible
// even where the ring hue doesn't register (downscaling, color-blindness,
// stream compression banding).
export const RIVER_META = {
  low_threshold: { order: 0, label: 'Low Water',       icon: icon('river-low'),      color: '#c9a227', chip: '#e0c168' },
  action:        { order: 1, label: 'Action Stage',    icon: icon('river-action'),   color: '#ffe066', chip: '#fff0a3' },
  minor:         { order: 2, label: 'Minor Flooding',  icon: icon('river-minor'),    color: '#ffa500', chip: '#ffc266' },
  moderate:      { order: 3, label: 'Moderate Flooding', icon: icon('river-moderate'), color: '#ff3b3b', chip: '#ff8080' },
  major:         { order: 4, label: 'Major Flooding',  icon: icon('river-major'),    color: '#c724ff', chip: '#e29bff' },
};

const ARROWS = {
  up: '<path d="M12 4 20 15H4Z" fill="currentColor"/>',
  down: '<path d="M12 20 4 9h16Z" fill="currentColor"/>',
  flat: '<path d="M4 10h16v4H4Z" fill="currentColor"/>',
};
export const riverArrow = dir => (ARROWS[dir]
  ? `<svg class="rv-arrow ${dir}" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">${ARROWS[dir]}</svg>` : '');

export function createRiverGaugeLayer(map) {
  const group = L.layerGroup().addTo(map);
  let visible = false;

  function setLabelPanes(display) {
    for (const pane of ['cities', 'labels']) {
      const el = map.getPane(pane);
      if (el) el.style.display = display;
    }
  }

  // `rivers` are river-watch views, `featuredLid` the one in the panel, and
  // `gauges` the list feed's action-stage-and-up stations.
  function show(rivers, featuredLid = null, gauges = []) {
    group.clearLayers();
    const add = (g, opts, zIndexOffset = 0) => group.addLayer(L.marker([g.lat, g.lon], {
      icon: L.divIcon(opts), pane: 'temps', interactive: false, keyboard: false, zIndexOffset,
    }));
    for (const g of gauges) {
      const meta = RIVER_META[g.category];
      if (!meta || rivers.some(r => r.lid === g.lid)) continue;
      add(g, {
        className: 'river-marker',
        html: `<div class="river-pin" style="--river-color:${meta.color}">${meta.icon}</div>`,
        iconSize: [30, 30],
        iconAnchor: [15, 15],
      });
    }
    for (const r of rivers) {
      add(r, {
        className: 'temp-anchor',
        html: `
          <div class="temp-chip river-chip${r.lid === featuredLid ? ' featured' : ''}">
            <b style="color:${r.meta?.chip ?? '#7dd3fc'}">${r.now.toFixed(1).replace('-', '−')}<small>ft</small>${riverArrow(r.dir)}</b>
            <span>${r.river}</span>
            <span class="rc-place">${r.place}</span>
          </div>`,
        iconSize: [0, 0],
      }, r.lid === featuredLid ? 1000 : 500);
    }
    setLabelPanes('none');
    visible = true;
  }

  function hide() {
    if (!visible) return;
    visible = false;
    group.clearLayers();
    setLabelPanes('');
  }

  return { show, hide };
}

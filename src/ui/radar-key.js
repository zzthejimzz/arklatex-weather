// Radar color key, top-left of the map: up only while the loop is on air with
// echoes in the frame. Rain and snow each get a bar when they're showing.
import { RAIN_KEY, SNOW_KEY } from '../map/radar-render.js';

const TICK_MS = 500;
// Echo on screen, in square pixels. Two levels so a shower hovering around the
// line can't blink the key on and off.
const SHOW_PX = 500;
const HIDE_PX = 150;

const bar = (label, colors, scale) =>
  `<b>${label} <span>radar</span></b><i style="background:linear-gradient(90deg, ${colors.join(', ')})"></i>` +
  `<em>${scale.map(s => `<span>${s}</span>`).join('')}</em>`;

const BARS = {
  rain: bar('Rain', RAIN_KEY, ['Light', 'Heavy', 'Extreme']),
  snow: bar('Snow', SNOW_KEY, ['Light', 'Moderate', 'Heavy']),
};

// `mute()` true keeps the key down whatever the radar shows.
export function createRadarKey(radar, { mute = () => false } = {}) {
  const el = document.createElement('div');
  el.id = 'radar-key';
  el.className = 'map-key';
  document.getElementById('map-keys')?.append(el);
  const on = { rain: false, snow: false };
  let shown = '';

  setInterval(() => {
    const seen = mute() ? { rain: 0, snow: 0, settled: true } : radar.echoes();
    if (!seen) return; // camera moving: leave it be
    for (const k of ['rain', 'snow']) {
      if (seen[k] >= SHOW_PX) on[k] = true;
      else if (seen.settled && seen[k] < HIDE_PX) on[k] = false;
    }
    const html = ['rain', 'snow'].filter(k => on[k]).map(k => BARS[k]).join('');
    if (html === shown) return;
    shown = html;
    if (html) el.innerHTML = html;
    el.style.display = html ? 'block' : 'none';
  }, TICK_MS);
}

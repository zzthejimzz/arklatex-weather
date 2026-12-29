// Social-media graphic for weather-active days (scripts/social.js drives it).
// The broadcast's own pieces — basemap, city labels, SPC outlook layer and
// outlook card — in a portrait frame, plus a per-city timing strip from the
// NWS hourly forecasts. Copy is auto-written from the data; window.SOCIAL_COPY
// (set by the script before load) overrides any of headline / summary /
// timing / kicker.
//
//   /social.html?day=day2&format=feed     4:5 (Instagram / Facebook feed)
//   /social.html?day=day2&format=story    9:16 (Stories / Snapchat)
import 'leaflet/dist/leaflet.css';
import '../broadcast.css';
import './social.css';
import L from 'leaflet';
import { createBroadcastMap, addStateBorders } from '../map/basemap.js';
import { createOutlookLayer } from '../map/outlook-layer.js';
import { addCityLabels } from '../map/cities.js';
import { createOutlookCard, peekThreats, rankThreats } from '../ui/outlook-card.js';
import { CITIES } from '../data/forecast.js';
import { boundsToLeaflet } from '../utils/geometry.js';

const params = new URLSearchParams(location.search);
const DAY = /^day[123]$/.test(params.get('day')) ? params.get('day') : 'day1';
const FORMAT = params.get('format') === 'story' ? 'story' : 'feed';
const COPY = window.SOCIAL_COPY ?? {};
const $ = id => document.getElementById(id);

const TZ = 'America/Chicago';
const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric' });
const hourOf = t => Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(t));
const weekday = t => new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'long' }).format(t);
const monthDay = t => new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric' }).format(t);
const stamp = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', hour: 'numeric', minute: '2-digit' });

const HOUR = 3600_000;

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/geo+json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

// Each anchor city's hourly forecast, bucketed into the convective day's
// hours: 'storm' (thunder in the wording), 'rain' (other precip) or null.
// Hours under 30% PoP count as dry — the strip shows likely weather only.
async function cityHours(city, from, to) {
  const pt = await getJson(`https://api.weather.gov/points/${city.lat},${city.lon}`);
  const periods = (await getJson(pt.properties.forecastHourly)).properties.periods ?? [];
  const hours = [];
  for (let t = from; t < to; t += HOUR) {
    const p = periods.find(p => Date.parse(p.startTime) <= t && t < Date.parse(p.endTime));
    const pop = p?.probabilityOfPrecipitation?.value ?? 0;
    const kind = !p || pop < 30 ? null : /thunder/i.test(p.shortForecast) ? 'storm' : 'rain';
    hours.push({ t, kind, pop });
  }
  return { name: city.name, hours };
}

// The regional storm window, "6 PM – 3 AM": earliest → latest hour that
// has storms (≥ 40%) in at least a third of the cities, so one city's early
// round or a stray hour doesn't stretch it. The strip shows each city's own.
function stormWindow(cities) {
  const need = Math.max(1, Math.ceil(cities.length / 3));
  const hits = new Map();
  for (const c of cities) for (const h of c.hours) {
    if (h.kind === 'storm' && h.pop >= 40) hits.set(h.t, (hits.get(h.t) ?? 0) + 1);
  }
  const ts = [...hits].filter(([, n]) => n >= need).map(([t]) => t);
  if (!ts.length) return null;
  const a = Math.min(...ts);
  const b = Math.max(...ts) + HOUR;
  return { from: a, to: b, text: `${hourFmt.format(a)} – ${hourFmt.format(b)}` };
}

function partOfDay(t) {
  const h = hourOf(t);
  return h < 5 ? 'overnight' : h < 12 ? 'morning' : h < 17 ? 'afternoon' : h < 21 ? 'evening' : 'night';
}

const THREAT_WORDS = { torn: 'a few tornadoes', wind: 'damaging wind gusts', hail: 'large hail', prob: 'severe storms' };
const MAIN_WORDS = { torn: 'Tornadoes', wind: 'Damaging wind gusts', hail: 'Large hail', prob: 'Severe storms' };

function listJoin(words) {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

// Default copy from the data — good enough to post, meant to be rewritten
// (the social-graphic skill does) when there's more to say.
function autoCopy({ level, ranked, win, validT }) {
  const day = DAY === 'day1' ? 'today' : weekday(validT);
  if (level < 1) {
    return { headline: `No severe weather expected ${day}`, summary: 'SPC has no severe risk over the ArkLaTex.' };
  }
  const when = win ? `${day} ${partOfDay(win.from)}`.replace('today night', 'tonight').replace('today evening', 'this evening') : day;
  const headline = `Severe storms ${level >= 3 ? 'likely' : 'possible'} ${when}`;
  const live = ranked.rows.filter(r => r.level > 0);
  const main = live.filter(r => r.level === ranked.top);
  const rest = live.filter(r => r.level < ranked.top);
  let summary;
  if (!ranked.standout || !rest.length) {
    summary = main.length > 1
      ? `${listJoin(main.map(r => THREAT_WORDS[r.hz])).replace(/^./, c => c.toUpperCase())} are all possible.`
      : `${MAIN_WORDS[main[0]?.hz ?? 'prob']} the main threat.`;
  } else {
    summary = `${listJoin(main.map(r => THREAT_WORDS[r.hz])).replace(/^./, c => c.toUpperCase())} ${main.length > 1 ? 'are the main threats' : 'is the main threat'}; ${listJoin(rest.map(r => THREAT_WORDS[r.hz]))} can't be ruled out.`;
  }
  return { headline, summary };
}

// Per-city strip across the convective day, 6 AM → 6 AM.
function renderTiming(cities, from, to) {
  const n = Math.round((to - from) / HOUR);
  const ticks = [];
  for (let i = 0; i <= n; i += 3) ticks.push(`<span style="left:${(i / n) * 100}%">${hourFmt.format(from + i * HOUR).replace(' ', '')}</span>`);
  const nowPct = (Date.now() - from) / (to - from);
  const now = nowPct > 0 && nowPct < 1 ? `<i class="t-now" style="left:${nowPct * 100}%"></i>` : '';
  const rows = cities.map(c => `
    <div class="t-row">
      <span class="t-city">${c.name}</span>
      <span class="t-track">${c.hours.map(h => `<i class="${h.kind ?? ''}"></i>`).join('')}${now}</span>
    </div>`).join('');
  $('s-timing').innerHTML = `
    <div class="t-head"><span class="t-label">Timing · NWS hourly forecast</span>
      <span class="t-key"><i class="rain"></i>Rain <i class="storm"></i>Storms</span></div>
    ${rows}
    <div class="t-row t-axis"><span class="t-city"></span><span class="t-ticks">${ticks.join('')}</span></div>`;
}

// Resolves once the vector basemap has drawn (or after a timeout — a slow
// tile server shouldn't hang the render).
function basemapIdle(map, ms = 15_000) {
  return new Promise(resolve => {
    const t0 = Date.now();
    const poll = setInterval(() => {
      const gl = Object.values(map._layers).find(l => l.getMaplibreMap)?.getMaplibreMap();
      if ((gl?.loaded() && gl.areTilesLoaded()) || Date.now() - t0 > ms) { clearInterval(poll); resolve(); }
    }, 250);
  });
}

async function boot() {
  document.body.classList.add(`fmt-${FORMAT}`);
  const geo = await (await fetch('/geo/arklatex.json')).json();

  const map = createBroadcastMap($('s-map'), geo.bbox);
  addStateBorders(map);
  addCityLabels(map);
  // The map hasn't seen the card or strip yet — the real framing happens
  // once they're filled in (frame() below).
  map.attributionControl.remove(); // credited in the footer instead
  const frame = () => {
    map.invalidateSize();
    map.fitBounds(L.latLngBounds(boundsToLeaflet(geo.bbox)).pad(FORMAT === 'story' ? -0.01 : 0.08));
  };
  frame();

  const outlookLayer = createOutlookLayer(map, geo);
  const cat = await outlookLayer.show(DAY, { emphasize: true });
  if (!cat) throw new Error(`SPC ${DAY} outlook unavailable`);
  const threats = await peekThreats(outlookLayer, DAY);
  const card = createOutlookCard();
  const level = cat.worst?.order ?? -1;
  if (level >= 1) card.showRisk(DAY, cat, threats);
  else card.showQuiet([{ n: DAY.slice(3), info: cat }]);

  // The convective day: 12Z → 12Z.
  const validT = Date.parse(cat.valid);
  const expireT = Date.parse(cat.expire);
  const results = await Promise.allSettled(CITIES.map(c => cityHours(c, validT, expireT)));
  for (const r of results) if (r.status === 'rejected') console.warn('[social] hourly:', r.reason.message);
  const cities = results.filter(r => r.status === 'fulfilled').map(r => r.value);
  const win = stormWindow(cities);

  const ranked = level >= 1 ? rankThreats(cat, threats) : { rows: [], top: 0, standout: false };
  const auto = autoCopy({ level, ranked, win, validT });
  const copy = {
    kicker: `${weekday(validT)} · ${monthDay(validT)}`,
    headline: auto.headline,
    summary: auto.summary,
    timing: win ? `Storms ${win.text}` : null,
    ...COPY,
  };

  $('s-updated').textContent = `Updated ${stamp.format(new Date())} CT`;
  $('s-kicker').textContent = copy.kicker;
  $('s-headline').textContent = copy.headline;
  $('s-summary').textContent = copy.summary ?? '';
  $('s-timing-chip').textContent = copy.timing ?? '';
  $('s-timing-chip').hidden = !copy.timing;
  if (cities.length) renderTiming(cities, validT, expireT);
  else $('s-timing').hidden = true;

  await document.fonts.ready;
  frame();
  await basemapIdle(map);
  window.__socialFacts = {
    day: DAY, format: FORMAT, level,
    risk: cat.worst?.label ?? null,
    issued: cat.issued, valid: cat.valid, expire: cat.expire,
    threats: ranked.rows.map(r => ({ hazard: r.hz, prob: r.prob, level: r.level, hatched: r.sig })),
    window: win && { from: new Date(win.from).toISOString(), to: new Date(win.to).toISOString(), text: win.text },
    cities: cities.map(c => ({
      name: c.name,
      storms: c.hours.filter(h => h.kind === 'storm').map(h => hourFmt.format(h.t)),
    })),
    copy,
  };
  window.__socialReady = true;
}

boot().catch(err => {
  console.error('[social]', err);
  window.__socialError = err.message;
});

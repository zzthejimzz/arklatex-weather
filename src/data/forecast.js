// 3-day forecasts for the region's anchor cities via the NWS daily-periods
// endpoint (api.weather.gov, CORS-open, no auth), plus each point's raw grid
// (forecastGridData) for the numbers the daily text only hints at: rain
// totals, peak gusts, snow and ice. Point URLs are resolved once per city and
// cached; forecasts refresh every 30 minutes. Feeds the idle-cycle forecast
// panel (ui/forecast-panel.js) — the regional outlook card via
// regionOutlook() below, and the per-city 7-day spotlight.
export const CITIES = [
  { name: 'Shreveport', state: 'LA',    lat: 32.525, lon: -93.750 },
  { name: 'Texarkana',  state: 'TX/AR', lat: 33.425, lon: -94.048 },
  { name: 'Longview',   state: 'TX',    lat: 32.500, lon: -94.740 },
  { name: 'Tyler',      state: 'TX',    lat: 32.351, lon: -95.301 },
  { name: 'Monroe',     state: 'LA',    lat: 32.510, lon: -92.119 },
  { name: 'Lufkin',     state: 'TX',    lat: 31.338, lon: -94.729 },
];

import { fetchWithTimeout } from '../utils/net.js';
import { track } from '../utils/health.js';
import { icon } from '../ui/icons.js';

const REFRESH_MS = 30 * 60_000;
const RETRY_MS = 5 * 60_000;

// shortForecast → icon (ui/icons.js SVG mark); first match wins, so storms
// outrank rain and rain outranks sky cover ("Showers then Sunny" reads as
// the weather that matters).
const ICONS = [
  [/tornado/i, 'tornado'],
  [/thunder/i, 'storm'],
  [/blizzard|snow|flurr/i, 'ice'],
  [/sleet|freezing|ice/i, 'ice'],
  [/slight chance.*(rain|shower|drizzle)/i, 'rain'],
  [/rain|shower|drizzle/i, 'rain'],
  [/fog|haze|smoke/i, 'fog'],
  [/windy|breezy|blustery/i, 'wind'],
  [/mostly cloudy/i, 'cloud'],
  [/partly|mostly sunny/i, 'partly-cloudy'],
  [/cloudy|overcast/i, 'cloud'],
  [/hot/i, 'hot'],
  [/sunny|clear|fair/i, 'sun'],
];

export function iconFor(shortForecast = '') {
  for (const [re, name] of ICONS) if (re.test(shortForecast)) return icon(name);
  return icon('hot'); // thermometer — neutral conditions fallback
}

const dowFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'short' });
const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'long' });
const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }); // YYYY-MM-DD

const windMax = s => { const m = String(s ?? '').match(/(\d+)(?!.*\d)/); return m ? +m[1] : null; };
const pop = p => p?.probabilityOfPrecipitation?.value ?? 0;
// The NWS text generator's own severe wording ("Some of the storms could be
// severe", "Severe storms possible") — the daily periods carry no flag for it.
export const SEVERE_RE = /could be severe|severe (thunder)?storms? (are )?(possible|likely)/i;

// Daytime periods anchor each card; the following night supplies the low and
// its precip chance. Booting in the evening (first period = "Tonight") simply
// means the first card is tomorrow. Keeps the full week — the outlook card
// reads the front three, the per-city spotlight airs all seven.
const SUMMARY_DAYS = 7;
function summarize(periods) {
  const days = [];
  for (let i = 0; i < periods.length && days.length < SUMMARY_DAYS; i++) {
    const p = periods[i];
    if (!p.isDaytime) continue;
    const night = periods[i + 1] && !periods[i + 1].isDaytime ? periods[i + 1] : null;
    const start = new Date(p.startTime);
    days.push({
      dow: p.number === 1 ? 'Today' : dowFmt.format(start),
      name: p.number === 1 ? 'Today' : dayFmt.format(start),
      date: dateFmt.format(start),
      start: start.getTime(),
      end: Date.parse((night ?? p).endTime),
      icon: iconFor(p.shortForecast),
      short: p.shortForecast,
      hi: p.temperature,
      lo: night?.temperature ?? null,
      precip: Math.max(pop(p), pop(night)),
      wind: windMax(p.windSpeed),
      severe: SEVERE_RE.test(p.detailedForecast ?? '') || SEVERE_RE.test(night?.detailedForecast ?? ''),
    });
  }
  return days;
}

// Grid layer values come as ISO "start/duration" intervals ("…/PT6H",
// "…/P1DT6H"). Returns [startMs, endMs].
function interval(validTime) {
  const [t, dur] = validTime.split('/');
  const m = dur.match(/P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/);
  const ms = ((+m[1] || 0) * 24 + (+m[2] || 0)) * 3_600_000 + (+m[3] || 0) * 60_000;
  const start = Date.parse(t);
  return [start, start + ms];
}

// Accumulation over [a, b): each grid block contributes the share of its
// interval that falls inside the window (blocks are 6 h; the day window runs
// from the daytime period's start to the end of the following night).
export function sumOver(layer, a, b) {
  let total = 0;
  for (const v of layer?.values ?? []) {
    if (v.value == null) continue;
    const [s, e] = interval(v.validTime);
    const overlap = Math.min(b, e) - Math.max(a, s);
    if (overlap > 0) total += v.value * overlap / (e - s);
  }
  return total;
}

export function maxOver(layer, a, b) {
  let max = null;
  for (const v of layer?.values ?? []) {
    if (v.value == null) continue;
    const [s, e] = interval(v.validTime);
    if (Math.min(b, e) > Math.max(a, s)) max = Math.max(max ?? -Infinity, v.value);
  }
  return max;
}

export const MM_TO_IN = 1 / 25.4;
export const KMH_TO_MPH = 0.621371;

function addGridNumbers(days, grid) {
  for (const d of days) {
    d.qpf = sumOver(grid.quantitativePrecipitation, d.start, d.end) * MM_TO_IN;
    d.snow = sumOver(grid.snowfallAmount, d.start, d.end) * MM_TO_IN;
    d.ice = sumOver(grid.iceAccumulation, d.start, d.end) * MM_TO_IN;
    const gust = maxOver(grid.windGust, d.start, d.end);
    d.gust = gust == null ? null : Math.round(gust * KMH_TO_MPH);
  }
}

export function createCityForecasts() {
  const points = new Map(); // city name → { forecast, grid } URLs
  let latest = null;
  let timer = null;
  const beat = track('forecast', { pollMs: REFRESH_MS });

  async function fetchJson(url) {
    const res = await fetchWithTimeout(url, { headers: { Accept: 'application/geo+json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    return res.json();
  }

  async function forecastFor(city) {
    if (!points.has(city.name)) {
      const pt = await fetchJson(`https://api.weather.gov/points/${city.lat},${city.lon}`);
      points.set(city.name, { forecast: pt.properties.forecast, grid: pt.properties.forecastGridData });
    }
    const urls = points.get(city.name);
    const [fc, grid] = await Promise.allSettled([fetchJson(urls.forecast), fetchJson(urls.grid)]);
    if (fc.status === 'rejected') throw fc.reason;
    const days = summarize(fc.value.properties.periods ?? []);
    // The grid only adds detail — a failed grid fetch still airs the city,
    // just without totals/gusts (the card shows those as missing).
    if (grid.status === 'fulfilled') addGridNumbers(days, grid.value.properties);
    else console.warn('[forecast] grid', city.name, grid.reason);
    return { ...city, days };
  }

  async function refresh() {
    beat.attempt();
    const results = await Promise.allSettled(CITIES.map(forecastFor));
    const failed = results.filter(r => r.status === 'rejected');
    for (const f of failed) console.error('[forecast]', f.reason);
    const cities = results
      .filter(r => r.status === 'fulfilled')
      .map(r => r.value)
      .filter(c => c.days.length >= 3); // outlook needs 3; spotlight airs what exists
    // Keep stale-but-complete data over a partial refresh; the panel only
    // airs when most of the cities resolved.
    const ok = cities.length >= 4;
    if (ok) { latest = { cities, at: Date.now() }; beat.ok(); }
    timer = setTimeout(refresh, ok ? REFRESH_MS : RETRY_MS);
  }

  return {
    // Resolves once the first fetch settles — the page ignores it, the
    // thumbnail script awaits it for a one-shot read.
    start() { return refresh(); },
    stop() { clearTimeout(timer); },
    get: () => latest,
  };
}

// ── Regional 3-day outlook ───────────────────────────────────────────────
// Rolls the cities into one column per day (ranges, peaks, the most common
// sky) and writes the "story" lines from it. `spc` is the SPC categorical
// summary per outlook day ({ day1, day2, day3 } from outlookLayer.peek),
// mapped onto columns by calendar date — booting in the evening shifts the
// first column to tomorrow, which is then Day 2.

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

function mode(list) {
  const counts = new Map();
  for (const v of list) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best = null;
  for (const [v, n] of counts) if (best == null || n > counts.get(best)) best = v; // ties → first city's
  return best;
}

const range = vals => {
  const v = vals.filter(x => x != null);
  return v.length ? { min: Math.min(...v), max: Math.max(...v) } : null;
};

// Inches to the nearest 0.05 under an inch, tenths above: 0.25, 0.5, 1.2.
function fmtInches(v) {
  const r = v < 1 ? Math.round(v * 20) / 20 : Math.round(v * 10) / 10;
  return String(+r.toFixed(2));
}

// A city-range of totals as on-air text: `0.25–0.5"`, `up to 0.3"`, `trace`.
export function fmtAmount(rng) {
  if (!rng || rng.max < 0.01) return null;
  if (rng.max < 0.05) return 'trace';
  const lo = fmtInches(rng.min);
  const hi = fmtInches(rng.max);
  return rng.min < 0.05 ? `up to ${hi}"` : lo === hi ? `${hi}"` : `${lo}–${hi}"`;
}

const when = name => (name === 'Today' ? 'today' : name);
const nightOf = name => (name === 'Today' ? 'tonight' : `${name} night`);
const decade = t => `${Math.floor(t / 10) * 10}s`;
// SPC's own coverage wording per categorical tier (MRGL → HIGH).
const RISK_COVERAGE = [null, 'Isolated', 'Scattered', 'Numerous', 'Widespread', 'Widespread'];

export function regionOutlook(cities, spc = {}) {
  if (!cities?.length) return null;
  const today = dateFmt.format(new Date());
  const dates = cities[0].days.slice(0, 3).map(d => d.date);
  const cols = dates.map(date => {
    const days = cities
      .map(c => ({ ...c.days.find(d => d.date === date), city: c.name }))
      .filter(d => d.hi != null);
    const short = mode(days.map(d => d.short));
    const risk = spc[`day${daysBetween(today, date) + 1}`]?.worst;
    return {
      dow: days[0].dow,
      name: days[0].name,
      short,
      icon: iconFor(short),
      hi: range(days.map(d => d.hi)),
      lo: range(days.map(d => d.lo)),
      precip: Math.max(...days.map(d => d.precip)),
      qpf: range(days.map(d => d.qpf)),
      snow: range(days.map(d => d.snow)),
      ice: range(days.map(d => d.ice)),
      gust: range(days.map(d => d.gust))?.max ?? null,
      severe: days.some(d => d.severe),
      // General thunder isn't a severe risk — only Marginal and up get a tag.
      risk: risk?.order >= 1 ? risk : null,
      days,
    };
  });

  let warmest = null;
  let coolest = null;
  for (const c of cols) {
    for (const d of c.days) {
      if (!warmest || d.hi > warmest.temp) warmest = { temp: d.hi, city: d.city, when: c.dow };
      if (d.lo != null && (!coolest || d.lo < coolest.temp)) {
        coolest = { temp: d.lo, city: d.city, when: c.name === 'Today' ? 'Tonight' : `${c.dow} night` };
      }
    }
  }
  return { cols, story: story(cols), warmest, coolest };
}

// Up to three plain-language lines, most consequential first: severe risk,
// winter precip, rain (or the lack of it), wind, then the temperature story.
function story(cols) {
  const lines = [];
  const add = (ic, html) => { if (lines.length < 3) lines.push({ icon: icon(ic), html }); };

  // Worst SPC day wins (earliest on a tie); the NWS text flag is the fallback
  // when SPC has nothing Marginal+ over the region.
  const svr = cols.reduce((a, b) => ((b.risk?.order ?? 0) > (a?.risk?.order ?? 0) ? b : a), null)
    ?? cols.find(c => c.severe);
  if (svr) {
    add('storm', svr.risk
      ? `${RISK_COVERAGE[svr.risk.order]} severe storms possible <b>${when(svr.name)}</b> — SPC <b style="color:${svr.risk.color}">${svr.risk.label}</b> risk.`
      : `Some storms could be severe <b>${when(svr.name)}</b>.`);
  }

  const winter = cols.find(c => (c.snow?.max ?? 0) >= 0.1 || (c.ice?.max ?? 0) >= 0.01);
  if (winter) {
    const parts = [];
    if ((winter.snow?.max ?? 0) >= 0.1) parts.push(`snow ${fmtAmount(winter.snow)}`);
    if ((winter.ice?.max ?? 0) >= 0.01) parts.push(`ice ${fmtAmount(winter.ice)}`);
    add('snow', `Wintry weather <b>${when(winter.name)}</b> — ${parts.join(', ')}.`);
  }

  const wet = cols.reduce((a, b) => (b.precip > a.precip ? b : a));
  if (wet.precip >= 40) {
    const amt = fmtAmount(wet.qpf);
    add('rain', `Rain ${wet.precip >= 70 ? 'likely' : 'possible'} <b>${when(wet.name)}</b> (${wet.precip}%)${amt && amt !== 'trace' ? ` — ${amt} of rain` : ''}.`);
  } else if (wet.precip < 25 && !winter) {
    add('sun', 'Dry stretch — no meaningful rain in the next three days.');
  }

  const windy = cols.reduce((a, b) => ((b.gust ?? 0) > (a.gust ?? 0) ? b : a));
  if ((windy.gust ?? 0) >= 30) add('wind-gust', `Gusty <b>${when(windy.name)}</b> — gusts to <b>${windy.gust} mph</b>.`);

  const lows = cols.map(c => c.lo?.min).filter(v => v != null);
  const minLo = lows.length ? Math.min(...lows) : null;
  const maxHi = Math.max(...cols.map(c => c.hi.max));
  const first = cols[0].hi.max;
  const last = cols.at(-1);
  if (minLo != null && minLo <= 32) {
    const c = cols.find(x => x.lo?.min === minLo);
    add('freeze', `Freezing ${nightOf(c.name)} — lows as cold as <b>${minLo}°</b>.`);
  } else if (maxHi >= 98) {
    const c = cols.find(x => x.hi.max === maxHi);
    add('hot', `Hot — highs up to <b>${maxHi}°</b> ${c.name === 'Today' ? 'today' : `on ${c.name}`}.`);
  } else if (last.hi.max - first >= 6) {
    add('hot', `Warming up — highs near <b>${last.hi.max}°</b> by ${last.name}.`);
  } else if (first - last.hi.max >= 6) {
    add('freeze', `Cooling down — highs only near <b>${last.hi.max}°</b> by ${last.name}.`);
  } else {
    add('hot', `Highs holding in the <b>${decade(Math.round((first + last.hi.max) / 2))}</b> through ${last.name}.`);
  }
  return lines;
}

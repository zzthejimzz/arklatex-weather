// Part-of-day forecast windows for the thumbnail: rolls the six anchor
// cities' NWS hourly forecasts (plus each point's grid, for rain/snow/ice
// totals and gusts) into one regional summary per window — the same shape
// scenario.js reads (hi/lo ranges, precip, qpf, snow, ice, gust, short,
// thunder, severe) plus the trend inside the window ("rain ending by 1 PM",
// "storms moving in ~4 PM"). Pure: scripts/thumbnail.js does the fetching.
import { sumOver, maxOver, SEVERE_RE, MM_TO_IN, KMH_TO_MPH } from '../src/data/forecast.js';

const TZ = 'America/Chicago';

// CT hours from the date's midnight; past 24 runs into the next day.
export const PARTS = {
  am:    { from: 6,  to: 12 }, // 5:30 AM run
  pm:    { from: 12, to: 18 }, // noon run (after SPC's 1630Z Day 1 update)
  night: { from: 18, to: 30 }, // 6 PM run, through 6 AM
  day:   { from: 6,  to: 30 }, // the whole day + night, as one window
};

const offsetFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'shortOffset' });
const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric' });
const hourOfFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' });

function offsetMinutes(ms) {
  const name = offsetFmt.formatToParts(ms).find(p => p.type === 'timeZoneName')?.value ?? 'GMT';
  const m = name.match(/GMT([+-]\d+)(?::(\d+))?/);
  return m ? Number(m[1]) * 60 + Math.sign(Number(m[1])) * (Number(m[2]) || 0) : 0;
}

// Epoch ms of `hour` o'clock CT on `date` (YYYY-MM-DD); hour may exceed 24.
export function ctTime(date, hour) {
  const [y, mo, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, mo - 1, d, hour);
  return guess - offsetMinutes(guess) * 60_000;
}

// Which window a run at `now` should describe: the one it's about to air
// through. Also covers a catch-up run after a reboot.
export function autoPart(now = Date.now()) {
  const h = Number(hourOfFmt.format(now));
  return h < 11 ? 'am' : h < 17 ? 'pm' : 'night';
}

const hourLabel = ms => (hourOfFmt.format(ms) === '12' ? 'NOON' : hourFmt.format(ms).toUpperCase());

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

const pop = p => p.probabilityOfPrecipitation?.value ?? 0;
const inWindow = (p, a, b) => { const t = Date.parse(p.startTime); return t >= a && t < b; };

function cityWindow(city, a, b) {
  const hours = city.hourly.filter(p => inWindow(p, a, b));
  if (!hours.length) return null;
  const temps = hours.map(p => p.temperature);
  // The wet hours' wording when there are any ("Rain Showers Likely" beats
  // the dry hours' "Mostly Sunny"), else the most common sky.
  const wet = hours.filter(p => pop(p) >= 50);
  const gust = maxOver(city.grid?.windGust, a, b);
  return {
    hours,
    hi: Math.max(...temps),
    lo: Math.min(...temps),
    precip: Math.max(...hours.map(pop)),
    short: mode((wet.length ? wet : hours).map(p => p.shortForecast)),
    thunder: hours.some(p => /thunder/i.test(p.shortForecast) && pop(p) >= 30),
    severe: city.daily.some(p => Date.parse(p.startTime) < b && Date.parse(p.endTime) > a && SEVERE_RE.test(p.detailedForecast ?? '')),
    qpf: sumOver(city.grid?.quantitativePrecipitation, a, b) * MM_TO_IN,
    snow: sumOver(city.grid?.snowfallAmount, a, b) * MM_TO_IN,
    ice: sumOver(city.grid?.iceAccumulation, a, b) * MM_TO_IN,
    gust: gust == null ? null : Math.round(gust * KMH_TO_MPH),
  };
}

// Wet-to-dry or dry-to-wet inside the window, judged on the region's
// wettest city each hour: "clearing" once every city is below 20%,
// "arriving" when the first city reaches 50%.
function trend(per) {
  const times = [...new Set(per.flatMap(c => c.hours.map(p => Date.parse(p.startTime))))].sort((x, y) => x - y);
  if (times.length < 4) return {};
  const series = times.map(t => Math.max(...per.map(c => pop(c.hours.find(p => Date.parse(p.startTime) === t) ?? {}))));
  const head = Math.max(series[0], series[1]);
  const tail = Math.max(series.at(-1), series.at(-2));
  if (head >= 50 && tail <= 20) {
    const lastWet = series.findLastIndex(v => v >= 50);
    return { clearing: hourLabel(times[lastWet] + 3_600_000) };
  }
  if (head <= 20 && tail >= 50) return { arriving: hourLabel(times[series.findIndex(v => v >= 50)]) };
  return {};
}

// Regional summary for [a, b), or null when too few cities have hours in it
// (a window that has already passed).
export function regionWindow(cities, a, b) {
  const per = cities.map(c => cityWindow(c, a, b)).filter(Boolean);
  if (per.length < Math.min(4, cities.length)) return null;
  return {
    short: mode(per.map(c => c.short)),
    hi: range(per.map(c => c.hi)),
    lo: range(per.map(c => c.lo)),
    precip: Math.max(...per.map(c => c.precip)),
    qpf: range(per.map(c => c.qpf)),
    snow: range(per.map(c => c.snow)),
    ice: range(per.map(c => c.ice)),
    gust: range(per.map(c => c.gust))?.max ?? null,
    thunder: per.some(c => c.thunder),
    severe: per.some(c => c.severe),
    ...trend(per),
  };
}

// Regional extremes over [a, b): the warmest city's high, coldest city's low.
const extreme = (cities, a, b, pick) => {
  const vals = cities.flatMap(c => c.hourly.filter(p => inWindow(p, a, b)).map(p => p.temperature));
  return vals.length ? pick(...vals) : null;
};

// Lows tonight per city, as a range (the freeze rule's input).
export function tonightLows(cities, date) {
  const a = ctTime(date, 18), b = ctTime(date, 30);
  return range(cities.map(c => {
    const t = c.hourly.filter(p => inWindow(p, a, b)).map(p => p.temperature);
    return t.length ? Math.min(...t) : null;
  }));
}

// The temps card: today's high + tonight's low by day; tonight's low +
// tomorrow's high for the night run.
export function tempsCard(cities, date, part, now = Date.now()) {
  const todayHi = extreme(cities, Math.max(now, ctTime(date, 6)), ctTime(date, 18), Math.max);
  const tonightLo = extreme(cities, ctTime(date, 18), ctTime(date, 30), Math.min);
  const tmrwHi = extreme(cities, ctTime(date, 30), ctTime(date, 42), Math.max);
  return part === 'night'
    ? [{ label: 'LOW', value: tonightLo, kind: 'lo' }, { label: 'TMRW HIGH', value: tmrwHi, kind: 'hi' }]
    : [{ label: 'HIGH', value: todayHi, kind: 'hi' }, { label: 'LOW', value: tonightLo, kind: 'lo' }];
}

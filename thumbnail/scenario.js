// Picks the YouTube thumbnail's story for one forecast window from the same
// data the broadcast airs. Pure: scripts/thumbnail.js gathers the facts, this
// turns them into words + a background choice, template.html draws them.
//
// facts = {
//   date: 'YYYY-MM-DD', name: 'Thursday', isToday,
//   spc:  { cat, torn, wind, hail } — summarizeOutlook() results (or null),
//   ero:  0–4 (WPC excessive-rain category over the region, 0 = none),
//   alerts: [event names in effect during the window],
//   col:  regionOutlook() column for the date (hi/lo ranges, precip, qpf,
//         snow, ice, gust, short, severe),
// }
//
// Rules run most-consequential first; the first match wins. A later
// morning/afternoon split only needs a facts builder for a part-day window —
// the rules don't care how long the window is.
import { CATEGORICAL } from '../src/utils/map-colors.js';
import { styleForEvent, textColorFor } from '../src/utils/alert-style.js';
import { fmtAmount } from '../src/data/forecast.js';

const ERO_LABELS = ['', 'Marginal', 'Slight', 'Moderate', 'High'];
const SPC_BY_ORDER = Object.values(CATEGORICAL); // order 0 (TSTM) → 5 (HIGH)

const has = (alerts, re) => alerts.find(e => re.test(e));
const deg = r => (r ? (r.min === r.max ? `${r.max}°` : `${r.min}–${r.max}°`) : null);
const tempWord = hi => (hi < 45 ? 'COLD' : hi < 62 ? 'COOL' : hi < 80 ? 'MILD' : hi < 90 ? 'WARM' : 'HOT');

export function seasonOf(date) {
  const m = Number(date.slice(5, 7));
  return m <= 2 || m === 12 ? 'winter' : m <= 5 ? 'spring' : m <= 8 ? 'summer' : 'fall';
}

// An alert as a badge in its broadcast map color.
function alertBadge(event) {
  const { color } = styleForEvent(event);
  return { text: event.toUpperCase(), bg: color, fg: textColorFor(color) };
}

// SPC probability summaries → hazard words, likeliest first. A 2% tornado
// line is "a tornado or two"; hatched (CIG) tornado areas say "strong".
function severeHazards(spc) {
  const pct = s => (s?.worst ? parseInt(s.worst.label, 10) || 0 : 0);
  const list = [];
  const torn = pct(spc.torn);
  if (torn) list.push({ p: torn, text: spc.torn.sig ? 'STRONG TORNADOES' : torn >= 5 ? 'TORNADOES' : 'ISOLATED TORNADO' });
  if (pct(spc.wind)) list.push({ p: pct(spc.wind), text: 'DAMAGING WINDS' });
  if (pct(spc.hail)) list.push({ p: pct(spc.hail), text: 'LARGE HAIL' });
  return list.sort((a, b) => b.p - a.p).map(h => h.text);
}

function rainDetails(col) {
  const amt = fmtAmount(col.qpf);
  return [
    `${col.precip}% CHANCE`,
    amt && amt !== 'trace' ? `${amt.toUpperCase()} OF RAIN` : null,
    `HIGHS ${deg(col.hi)}`,
  ];
}

const RULES = [
  // ── Severe storms: SPC Marginal+ over the region, a severe watch, or the
  // NWS text's own "could be severe" when SPC has nothing local.
  facts => {
    const { spc, alerts, col, ero } = facts;
    const order = spc.cat?.worst?.order ?? 0;
    const watch = has(alerts, /tornado watch|severe thunderstorm watch/i);
    if (order < 1 && !watch && !col.severe) return null;
    const hazards = severeHazards(spc);
    if (ero >= 2 && hazards.length < 3) hazards.push('FLOODING RAIN');
    const tier = order >= 1 ? SPC_BY_ORDER[order] : null;
    return {
      key: 'severe',
      tone: order >= 3 ? 'danger' : 'storm',
      art: ['severe', 'storms', 'rain'],
      headline: order >= 3 ? ['SEVERE', 'STORM THREAT'] : order === 2 || watch ? ['SEVERE STORMS', 'POSSIBLE'] : ['STRONG STORMS', 'POSSIBLE'],
      details: hazards.length ? hazards : rainDetails(col),
      short: order >= 2 || watch ? 'SEVERE STORMS' : 'STRONG STORMS', // title: "Enhanced Risk: Severe Storms"
      badge: watch ? alertBadge(watch)
        : tier ? { text: `${tier.label.toUpperCase()} RISK · ${order}/5`, bg: tier.fill, fg: textColorFor(tier.fill) }
        : null,
    };
  },

  // ── Winter: warnings/advisories first, then the grid's own snow/ice.
  facts => {
    const { alerts, col } = facts;
    const alert = has(alerts, /ice storm|blizzard|winter storm|winter weather/i);
    const snow = (col.snow?.max ?? 0) >= 0.1;
    const ice = (col.ice?.max ?? 0) >= 0.01;
    if (!alert && !snow && !ice) return null;
    const details = [];
    if (snow) details.push(`SNOW ${fmtAmount(col.snow).toUpperCase()}`);
    if (ice) details.push(`ICE ${fmtAmount(col.ice).toUpperCase()}`);
    details.push('SLICK ROADS');
    const headline = /ice storm/i.test(alert ?? '') ? ['ICE STORM', 'WARNING']
      : /blizzard|winter storm warning/i.test(alert ?? '') ? ['WINTER STORM', 'WARNING']
      : ice && !snow ? ['ICY ROADS', 'POSSIBLE']
      : ['WINTER', 'WEATHER'];
    return {
      key: 'winter', tone: 'ice', art: ['winter', 'freeze'],
      headline, details, badge: alert ? alertBadge(alert) : null,
    };
  },

  // ── Flooding rain: WPC Slight+ or a flood watch.
  facts => {
    const { alerts, col, ero } = facts;
    const watch = has(alerts, /flood watch/i);
    if (ero < 2 && !watch) return null;
    const amt = fmtAmount(col.qpf);
    return {
      key: 'flood', tone: 'storm', art: ['flood', 'rain', 'storms'],
      headline: ['FLOODING', 'RAIN'],
      details: [amt && amt !== 'trace' ? `${amt.toUpperCase()} OF RAIN` : `${col.precip}% CHANCE`, 'FLASH FLOODING POSSIBLE'],
      badge: watch ? alertBadge(watch)
        : { text: `${ERO_LABELS[ero].toUpperCase()} FLOOD RISK · ${ero}/4`, bg: '#ffd700', fg: '#111827' },
    };
  },

  // ── Heat.
  facts => {
    const { alerts, col } = facts;
    const alert = has(alerts, /heat/i);
    if (!alert && col.hi.max < 98) return null;
    return {
      key: 'heat', tone: 'heat', art: ['heat', 'clear'],
      headline: /warning/i.test(alert ?? '') ? ['EXTREME', 'HEAT'] : alert ? ['HEAT', 'ADVISORY'] : col.hi.max >= 100 ? ['TRIPLE DIGIT', 'HEAT'] : ['HOT', 'AFTERNOON'],
      details: [`HIGHS ${deg(col.hi)}`, 'STAY HYDRATED', 'LIMIT TIME OUTDOORS'],
      badge: alert ? alertBadge(alert) : null,
    };
  },

  // ── Freeze: the following night's lows (col.lo) or a freeze product.
  facts => {
    const { alerts, col } = facts;
    const alert = has(alerts, /freeze|extreme cold|cold weather/i);
    if (!alert && (col.lo?.min ?? 99) > 32) return null;
    const hard = /hard freeze/i.test(alert ?? '') || (col.lo?.min ?? 99) <= 25;
    return {
      key: 'freeze', tone: 'ice', art: ['freeze', 'winter', 'clear'],
      headline: /warning/i.test(alert ?? '') ? [hard ? 'HARD FREEZE' : 'FREEZE', 'WARNING'] : [hard ? 'HARD FREEZE' : 'FREEZING', 'TONIGHT'],
      details: [`LOWS ${deg(col.lo)}`, 'PROTECT PLANTS, PETS & PIPES'],
      badge: alert ? alertBadge(alert) : null,
    };
  },

  // ── Fog (morning product — only meaningful for today's run).
  facts => {
    const alert = has(facts.alerts, /dense fog/i);
    if (!alert) return null;
    return {
      key: 'fog', tone: 'calm', art: ['fog', 'cloudy'],
      headline: ['DENSE FOG', 'ADVISORY'],
      details: ['LOW VISIBILITY', 'USE LOW BEAMS', `HIGHS ${deg(facts.col.hi)}`],
      badge: alertBadge(alert),
    };
  },

  // ── Wind.
  facts => {
    const { alerts, col } = facts;
    const alert = has(alerts, /high wind|wind advisory/i);
    if (!alert && (col.gust ?? 0) < 35) return null;
    return {
      key: 'wind', tone: 'gold', art: ['wind', 'cloudy', 'clear'],
      headline: alert ? ['WIND', /warning/i.test(alert) ? 'WARNING' : 'ADVISORY'] : ['WINDY', 'DAY AHEAD'],
      details: [col.gust ? `GUSTS TO ${col.gust} MPH` : null, 'SECURE LOOSE ITEMS', `HIGHS ${deg(col.hi)}`],
      badge: alert ? alertBadge(alert) : null,
    };
  },

  // ── Ordinary wet day.
  ({ col }) => {
    if (col.precip < 50) return null;
    const storms = /thunder/i.test(col.short);
    return {
      key: storms ? 'storms' : 'rain', tone: 'storm',
      art: storms ? ['storms', 'rain'] : ['rain', 'cloudy'],
      headline: storms ? ['STORMS', col.precip >= 70 ? 'LIKELY' : 'POSSIBLE'] : col.precip >= 70 ? ['RAINY', 'DAY'] : ['RAIN', 'CHANCES'],
      details: rainDetails(col),
    };
  },

  // ── Quiet weather: sky + how it feels.
  ({ col }) => {
    const cloudy = /cloudy|overcast/i.test(col.short) && !/mostly sunny|partly cloudy/i.test(col.short);
    const word = tempWord(col.hi.max);
    return {
      key: cloudy ? 'cloudy' : 'clear', tone: cloudy ? 'calm' : 'gold',
      art: cloudy ? ['cloudy', 'clear'] : ['clear'],
      headline: [cloudy ? 'CLOUDY' : /partly|mostly cloudy/i.test(col.short) ? 'SUN & CLOUDS' : 'SUNNY', word === 'HOT' ? '& HOT' : `& ${word}`],
      details: [`HIGHS ${deg(col.hi)}`, col.lo ? `LOWS ${deg(col.lo)}` : null, col.precip < 20 ? 'STAYING DRY' : `${col.precip}% RAIN CHANCE`],
    };
  },
];

const titleCase = s => s.toLowerCase().replace(/(^|[\s(/-])([a-z])/g, (_, a, b) => a + b.toUpperCase());

// Weather phrases for the video title, best first — the caller takes the
// first that fits YouTube's 100-character limit next to the channel's own
// title. The badge rides along when there's room and the headline doesn't
// already say it ("Hard Freeze Warning" needs no "– Hard Freeze Warning").
export function titlePhrases(s) {
  const head = titleCase(s.headline.join(' '));
  const badge = s.badge ? titleCase(s.badge.text.replace(/\s*·.*$/, '')) : null;
  const out = [];
  if (badge && !head.toLowerCase().includes(badge.toLowerCase())) {
    out.push(`${head} – ${badge}`);
    if (s.short) out.push(`${badge}: ${titleCase(s.short)}`);
  }
  out.push(head);
  return out;
}

const shortDate = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });

export function pickScenario(facts) {
  let s = null;
  for (const rule of RULES) if ((s = rule(facts))) break;
  return {
    ...s,
    details: s.details.filter(Boolean).slice(0, 3),
    when: `${facts.isToday ? 'TODAY' : facts.name.toUpperCase()} · ${shortDate.format(new Date(`${facts.date}T12:00:00Z`)).toUpperCase()}`,
    temps: { hi: facts.col.hi.max, lo: facts.col.lo?.min ?? null },
    season: seasonOf(facts.date),
  };
}

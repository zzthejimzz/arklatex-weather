// Picks the YouTube thumbnail's story for one forecast window from the same
// data the broadcast airs. Pure: scripts/thumbnail.js gathers the facts, this
// turns them into words + a background choice, template.html draws them.
//
// facts = {
//   date: 'YYYY-MM-DD', name: 'Thursday', isToday,
//   part: 'am' | 'pm' | 'night' | 'day' — the window (thumbnail/windows.js),
//   spc:  { cat, torn, wind, hail } — summarizeOutlook() results (or null),
//   ero:  0–4 (WPC excessive-rain category over the region, 0 = none),
//   alerts: [event names in effect during the window],
//   col:  regionWindow() for the window (hi/lo ranges, precip, qpf, snow,
//         ice, gust, short, thunder, severe, clearing/arriving hour),
//   ahead: regionWindow() from the window's start through 6 AM (falls back
//         to col for older sidecars),
//   tonightLo: tonight's lows as a range (the freeze rule),
//   temps: the temps card, [{ label, value, kind: 'hi' | 'lo' }],
// }
//
// Rules run most-consequential first; the first match wins. The part only
// changes wording ("LATER TODAY", "FREEZING START") — what counts as
// severe/winter/etc. is the same for every window.
import { CATEGORICAL } from '../src/utils/map-colors.js';
import { styleForEvent, textColorFor } from '../src/utils/alert-style.js';
import { fmtAmount } from '../src/data/forecast.js';

const ERO_LABELS = ['', 'Marginal', 'Slight', 'Moderate', 'High'];
const SPC_BY_ORDER = Object.values(CATEGORICAL); // order 0 (TSTM) → 5 (HIGH)

const has = (alerts, re) => alerts.find(e => re.test(e));
const deg = r => (r ? (r.min === r.max ? `${r.max}°` : `${r.min}–${r.max}°`) : null);
const tempWord = hi => (hi < 45 ? 'COLD' : hi < 62 ? 'COOL' : hi < 80 ? 'MILD' : hi < 90 ? 'WARM' : 'HOT');
const nightWord = lo => (lo < 40 ? 'COLD' : lo < 50 ? 'CHILLY' : lo < 62 ? 'COOL' : lo < 70 ? 'MILD' : 'MUGGY');

// "THIS MORNING" etc. for the headline's second line; null for a whole day.
const PART_WORD = { am: 'THIS MORNING', pm: 'THIS AFTERNOON', night: 'TONIGHT', day: null };

// The window's temperature line: the morning's climb, the afternoon's highs,
// the night's lows.
function tempDetail({ part, col }) {
  if (part === 'am' && col.lo && col.hi) return `TEMPS ${col.lo.min}° → ${col.hi.max}°`;
  if (part === 'night' && col.lo) return `LOWS ${deg(col.lo)}`;
  return `HIGHS ${deg(col.hi)}`;
}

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

function rainDetails(facts) {
  const amt = fmtAmount(facts.col.qpf);
  return [
    `${facts.col.precip}% CHANCE`,
    amt && amt !== 'trace' ? `${amt.toUpperCase()} OF RAIN` : null,
    tempDetail(facts),
  ];
}

const RULES = [
  // ── Severe storms: SPC Marginal+ over the region, a severe watch, or the
  // NWS text's own "could be severe" when SPC has nothing local. SPC's Day 1
  // covers the whole day, so after a morning line has cleared a Marginal or
  // Slight still clips the region: those count only while NWS still has
  // thunder (or severe wording) somewhere between now and 6 AM. Enhanced+
  // always counts.
  facts => {
    const { spc, alerts, col, ero } = facts;
    const ahead = facts.ahead ?? col;
    const order = spc.cat?.worst?.order ?? 0;
    const watch = has(alerts, /tornado watch|severe thunderstorm watch/i);
    const spcLive = order >= 3 || (order >= 1 && (ahead.thunder || ahead.severe));
    if (!spcLive && !watch && !col.severe) return null;
    const hazards = severeHazards(spc);
    if (ero >= 2 && hazards.length < 3) hazards.push('FLOODING RAIN');
    const tier = order >= 1 ? SPC_BY_ORDER[order] : null;
    // A quiet window ahead of later storms says when; so does the night.
    const when = facts.part === 'am' && !col.thunder ? 'LATER TODAY'
      : facts.part === 'night' || (facts.part === 'pm' && !watch && !col.thunder && !col.severe && ahead.thunder) ? 'TONIGHT' : null;
    const kind = order >= 2 || watch ? 'SEVERE STORMS' : 'STRONG STORMS';
    return {
      key: 'severe',
      tone: order >= 3 ? 'danger' : 'storm',
      art: ['severe', 'storms', 'rain'],
      headline: order >= 3 ? (when ? ['SEVERE THREAT', when] : ['SEVERE', 'STORM THREAT']) : [kind, when ?? 'POSSIBLE'],
      details: hazards.length ? hazards : rainDetails(facts),
      short: kind, // title: "Enhanced Risk: Severe Storms"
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
      details: [tempDetail(facts), 'STAY HYDRATED', 'LIMIT TIME OUTDOORS'],
      badge: alert ? alertBadge(alert) : null,
    };
  },

  // ── Freeze: this morning's temps for the morning run, tonight's lows
  // otherwise — or a freeze product in effect during the window.
  facts => {
    const { alerts, col, part } = facts;
    const alert = has(alerts, /freeze|extreme cold|cold weather/i);
    const lows = part === 'am' ? col.lo : facts.tonightLo ?? col.lo;
    if (!alert && (lows?.min ?? 99) > 32) return null;
    const hard = /hard freeze/i.test(alert ?? '') || (lows?.min ?? 99) <= 25;
    return {
      key: 'freeze', tone: 'ice', art: ['freeze', 'winter', 'clear'],
      headline: /warning/i.test(alert ?? '') ? [hard ? 'HARD FREEZE' : 'FREEZE', 'WARNING']
        : part === 'am' ? [hard ? 'HARD FREEZE' : 'FREEZING', 'START']
        : [hard ? 'HARD FREEZE' : 'FREEZING', 'TONIGHT'],
      details: [lows ? `${part === 'am' ? 'MORNING LOWS' : 'LOWS'} ${deg(lows)}` : null, 'PROTECT PLANTS, PETS & PIPES'],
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
      details: ['LOW VISIBILITY', 'USE LOW BEAMS', tempDetail(facts)],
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
      headline: alert ? ['WIND', /warning/i.test(alert) ? 'WARNING' : 'ADVISORY'] : ['WINDY', PART_WORD[facts.part] ?? 'DAY AHEAD'],
      details: [col.gust ? `GUSTS TO ${col.gust} MPH` : null, 'SECURE LOOSE ITEMS', tempDetail(facts)],
      badge: alert ? alertBadge(alert) : null,
    };
  },

  // ── Rain changing inside the window: the morning/afternoon split's whole
  // point — a wet morning that dries out reads differently from a wet one.
  facts => {
    const { col, part } = facts;
    if (part === 'day') return null;
    if (col.clearing) {
      return {
        key: 'clearing', tone: 'gold', art: ['clearing', 'clear', 'cloudy'],
        headline: ['CLEARING', 'SKIES'],
        details: [`RAIN ENDING BY ${col.clearing}`, tempDetail(facts)],
      };
    }
    if (col.arriving) {
      const amt = fmtAmount(col.qpf);
      return {
        key: col.thunder ? 'storms' : 'rain', tone: 'storm',
        art: col.thunder ? ['storms', 'rain'] : ['rain', 'cloudy'],
        headline: [col.thunder ? 'STORMS' : 'RAIN', 'MOVING IN'],
        details: [`ARRIVING ~${col.arriving}`, amt && amt !== 'trace' ? `${amt.toUpperCase()} OF RAIN` : `${col.precip}% CHANCE`, tempDetail(facts)],
      };
    }
    return null;
  },

  // ── Ordinary wet window.
  facts => {
    const { col, part } = facts;
    if (col.precip < 50) return null;
    const storms = /thunder/i.test(col.short);
    const word = PART_WORD[part];
    const rainy = { am: 'MORNING', pm: 'AFTERNOON', night: 'NIGHT', day: 'DAY' }[part];
    return {
      key: storms ? 'storms' : 'rain', tone: 'storm',
      art: storms ? ['storms', 'rain'] : ['rain', 'cloudy'],
      headline: storms ? ['STORMS', word ?? (col.precip >= 70 ? 'LIKELY' : 'POSSIBLE')]
        : col.precip >= 70 ? ['RAINY', rainy] : ['SHOWERS', word ?? 'POSSIBLE'],
      details: rainDetails(facts),
    };
  },

  // ── Quiet weather: sky + how it feels (the day's high by day, the low at
  // night — "SUNNY & COOL" shouldn't describe a morning that warms to 75).
  facts => {
    const { col, part } = facts;
    const cloudy = /cloudy|overcast/i.test(col.short) && !/mostly sunny|mostly clear|partly/i.test(col.short);
    const partly = /partly|mostly cloudy/i.test(col.short);
    const night = part === 'night';
    const dayHi = facts.temps?.find(t => t.kind === 'hi')?.value ?? col.hi.max;
    const word = night ? nightWord(col.lo?.min ?? col.hi.min) : tempWord(dayHi);
    const sky = cloudy ? 'CLOUDY' : partly ? (night ? 'PARTLY CLOUDY' : 'SUN & CLOUDS') : night ? 'CLEAR' : 'SUNNY';
    return {
      key: cloudy ? 'cloudy' : 'clear', tone: cloudy ? 'calm' : 'gold',
      art: cloudy ? ['cloudy', 'clear'] : ['clear'],
      headline: [sky, `& ${word}`],
      details: [tempDetail(facts), col.precip < 20 ? 'STAYING DRY' : `${col.precip}% RAIN CHANCE`],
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

const WHEN_TODAY = { am: 'THIS MORNING', pm: 'THIS AFTERNOON', night: 'TONIGHT', day: 'TODAY' };
const WHEN_LATER = { am: 'MORNING', pm: 'AFTERNOON', night: 'NIGHT', day: '' };

export function pickScenario(input) {
  // Facts saved before the part-of-day split: a whole day, temps from col.
  const facts = { part: 'day', ...input };
  facts.tonightLo ??= facts.col.lo;
  facts.temps ??= [{ label: 'HIGH', value: facts.col.hi.max, kind: 'hi' }, { label: 'LOW', value: facts.col.lo?.min ?? null, kind: 'lo' }];

  let s = null;
  for (const rule of RULES) if ((s = rule(facts))) break;
  const when = facts.isToday ? WHEN_TODAY[facts.part] : `${facts.name.toUpperCase()} ${WHEN_LATER[facts.part]}`.trim();
  return {
    ...s,
    details: s.details.filter(Boolean).slice(0, 3),
    when: `${when} · ${shortDate.format(new Date(`${facts.date}T12:00:00Z`)).toUpperCase()}`,
    temps: facts.temps.filter(t => t.value != null),
    season: seasonOf(facts.date),
  };
}

// Convective outlook card, bottom-right on the categorical outlook shots.
// Risk days: the local tier as SPC's "Level N of 5" plus the greatest
// threats, ranked from the tornado/wind/hail probabilities (Day 3 has only
// an any-severe probability). Quiet days: a compact "No Severe Risk" card,
// one day or Days 1–3 together.
import { icon } from './icons.js';
import { CATEGORICAL } from '../utils/map-colors.js';
import { formatDate, formatLocalTime } from '../utils/time.js';

const TIERS = Object.values(CATEGORICAL).filter(t => t.order >= 1); // MRGL…HIGH → levels 1–5

// SPC's own public one-liners for each tier.
const BLURB = [
  null,
  'Isolated severe storms possible',
  'Scattered severe storms possible',
  'Numerous severe storms possible',
  'Widespread severe storms likely',
  'Widespread severe storms expected',
];

// The categorical level each probability maps to (SPC's conversion table),
// so a 15% wind and a 5% tornado rank as the same threat level. Hatched
// intensity areas lift the upper probabilities a level (`sig`).
const THREATS = {
  torn: { name: 'Tornadoes', icon: 'tornado', levels: { 2: 1, 5: 2, 10: 3, 15: 3, 30: 4, 45: 5, 60: 5 }, sig: { 15: 4, 30: 5 }, intense: 'EF2+ possible' },
  wind: { name: 'Damaging wind', icon: 'wind', levels: { 5: 1, 15: 2, 30: 3, 45: 3, 60: 4, 75: 4, 90: 5 }, sig: { 45: 4, 60: 5, 75: 5 }, intense: '75+ mph possible' },
  hail: { name: 'Large hail', icon: 'hail', levels: { 5: 1, 15: 2, 30: 3, 45: 3, 60: 4 }, sig: { 45: 4 }, intense: '2"+ possible' },
  prob: { name: 'Any severe', icon: 'storm', levels: { 5: 1, 15: 2, 30: 3, 45: 4, 60: 5 }, sig: {}, intense: 'Intense storms possible' },
};

export const THREAT_HAZARDS = { day1: ['torn', 'wind', 'hail'], day2: ['torn', 'wind', 'hail'], day3: ['prob'] };

// Peek a day's threat files (cached by fetchOutlook — the hazard stops that
// follow reuse them). Resolves to [{ hz, info }], info null on a failed fetch.
export async function peekThreats(outlookLayer, day) {
  const hzs = THREAT_HAZARDS[day] ?? [];
  const infos = await Promise.all(hzs.map(hz => outlookLayer.peek(day, hz)));
  return hzs.map((hz, i) => ({ hz, info: infos[i] }));
}

// The convective day runs 12Z–12Z: the date 12 h before EXPIRE is the
// calendar day it covers in Central time.
export function outlookDate(info) {
  const t = Date.parse(info?.expire ?? '');
  return isNaN(t) ? null : formatDate(new Date(t - 12 * 3600_000));
}

// Threat rows for a risk day, ranked: highest level first, ties keep
// tornado → wind → hail. `top` is the leading level; `standout` is false
// when every threat ties. Shared with the social graphic's copy.
export function rankThreats(cat, threats) {
  const level = cat.worst.order;
  const rows = threats.map(({ hz, info }) => {
    const t = THREATS[hz];
    const prob = info?.worst?.prob ?? null;
    const sig = !!info?.sig;
    // The hatch flag is region-wide, not tied to the top polygon — never
    // let it rank a threat above the day's own headline, and only tag
    // threats at Enhanced level or higher (where SPC draws hatching).
    const raw = prob ? ((sig && t.sig[prob]) || t.levels[prob] || 0) : 0;
    return { hz, t, prob, level: Math.min(raw, level), sig, missing: !info };
  });
  const top = Math.max(0, ...rows.map(r => r.level));
  const standout = rows.some(r => r.level < top);
  rows.sort((a, b) => b.level - a.level);
  return { rows, top, standout };
}

function pips(level) {
  return `<span class="oc-pips">${TIERS.map((t, i) =>
    `<i${i < level ? ` style="background:${TIERS[level - 1].fill}"` : ''}></i>`).join('')}</span>`;
}

export function createOutlookCard() {
  const el = document.getElementById('outlook-card');

  function open(html, cls) {
    if (!el) return;
    el.className = cls;
    el.innerHTML = html;
    el.classList.add('open');
  }

  // `cat` is the categorical summary (worst.order ≥ 1), `threats` from
  // peekThreats().
  function showRisk(day, cat, threats) {
    const level = cat.worst.order;
    const tier = TIERS[level - 1];
    const n = day.slice(3);
    const date = outlookDate(cat);

    // The leaders get a highlight — unless every threat ties.
    const { rows, top, standout } = rankThreats(cat, threats);
    const rowHtml = rows.map(r => `
      <div class="oc-threat${r.level === 0 ? ' none' : ''}${standout && r.level > 0 && r.level === top ? ' main' : ''}">
        <span class="oc-ico">${icon(r.t.icon)}</span>
        <span class="oc-name">${r.t.name}${r.sig && r.level >= 3 ? `<em>${r.t.intense}</em>` : ''}</span>
        ${pips(r.level)}
        <span class="oc-pct">${r.prob ? `${r.prob}%` : r.missing ? '—' : 'Low'}</span>
      </div>`).join('');

    const issued = cat.issued ? ` · Issued ${formatLocalTime(cat.issued)}` : '';
    open(`
      <div class="oc-head" style="border-color:${tier.fill}">
        <div class="oc-kicker">Day ${n} Severe Outlook${date ? ` · ${date}` : ''}</div>
        <div class="oc-tier"><span class="oc-title" style="color:${tier.fill}">${tier.label} Risk</span><span class="oc-level">Level ${level} of 5</span></div>
        <div class="oc-blurb">${BLURB[level]}</div>
      </div>
      ${rows.length ? `<div class="oc-label">${rows.length > 1 ? 'Greatest threats' : 'Severe chance'}</div>${rowHtml}` : ''}
      <div class="oc-foot">% = chance within 25 mi of a point · SPC${issued}</div>`, 'risk');
  }

  // One or more days (Day 1 alone, or Days 1–3 together) with no Marginal+
  // risk over the region. General Thunder still gets a mention — its green
  // fill is on the map.
  function showQuiet(days) {
    const tstm = d => d.info?.worst?.order === 0;
    const body = days.length > 1
      ? `<div class="oc-sub">SPC Severe Outlook · Days 1–${days.length} · ArkLaTex</div>
         <div class="oc-days">${days.map(d => `
           <div class="oc-day${tstm(d) ? ' tstm' : ''}"><b>Day ${d.n}</b><span>${tstm(d) ? 'Thunder' : 'Quiet'}</span></div>`).join('')}
         </div>`
      : `<div class="oc-sub">SPC Day ${days[0].n} Severe Outlook · ArkLaTex</div>
         ${tstm(days[0]) ? '<div class="oc-note">General thunderstorms possible</div>' : ''}`;
    open(`<div class="oc-quiet-head"><span class="oc-check">${icon('check-circle')}</span><span class="oc-title">No Severe Risk</span></div>${body}`, 'quiet');
  }

  function hide() {
    el?.classList.remove('open');
  }

  return { showRisk, showQuiet, hide };
}

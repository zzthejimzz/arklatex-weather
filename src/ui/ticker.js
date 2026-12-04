// Bottom rotating ticker. One item shows at a time as a static full-width
// line; every DWELL_MS the next item rolls up into place (~ROLL_MS). This
// replaced the continuous scroll: the VPS's software renderer + fixed-30fps
// capture can't keep perpetual motion smooth (any missed frame reads as
// judder), but text that is stationary between brief transitions hides a
// dropped frame completely. Rotation order, most urgent first:
//   active alerts → SPC mesoscale discussions → SPC Day 1 risk (+ Day 2 when
//   Marginal or higher), each with its tornado/wind/hail odds → river
//   flooding → 3-day forecast story → live city observations → regional
//   extremes → air quality/pollen/UV → aurora → today's climate almanac →
//   sun/moon almanac → branding line.
// Pages marked "gated" only appear when there's something worth saying, so
// a quiet day doesn't pad the rotation. Every page reads a feed the page
// already polls — the ticker makes no requests of its own beyond the SPC
// outlook files (shared cache with the outlook layer). A brand-new alert
// jumps the rotation to its page immediately instead of waiting its turn.
import { styleForEvent } from '../utils/alert-style.js';
import { formatLocalTime } from '../utils/time.js';
import { fetchOutlook } from '../utils/spc-api.js';
import { summarizeOutlook } from '../utils/outlook-summary.js';
import { regionOutlook } from '../data/forecast.js';
import { G_SCALE, LOCAL_THRESHOLD } from '../data/aurora.js';
import { sunTimes } from '../utils/sun.js';
import { moonInfo } from '../utils/moon.js';
import { icon } from './icons.js';

// Ticker's six anchor cities, pulled from the shared observations feed
// (data/observations.js) — it fetches these stations plus the wider set the
// temps map mode uses.
const TICKER_CITIES = ['Shreveport', 'Texarkana', 'Tyler', 'Longview', 'Monroe', 'Lufkin'];
// Almanac anchor: Shreveport. Sunrise varies under two minutes across the CWA.
const SUN_LAT = 32.52;
const SUN_LON = -93.75;
const BRAND = 'ARKLATEX WEATHER LIVE · 24/7 coverage for NE Texas · NW Louisiana · SW Arkansas · SE Oklahoma';
const SEP = ' &nbsp;·&nbsp; ';
const OUTLOOK_MS = 15 * 60 * 1000;
const DWELL_MS = 8000; // static hold per page
const ROLL_MS = 350;   // matches .tk-roll transition in broadcast.css

// Gate thresholds for the conditional pages.
const STORY_MAX = 2;      // forecast story lines aired (of up to 3)
const GUST_MIN = 25;      // mph — below this a "peak gust" isn't news
const CHILL_GAP = 5;      // °F wind chill below air temp before it's worth a mention
const HEAT_MIN = 100;     // °F heat index
const AQI_MIN = 101;      // Unhealthy for Sensitive Groups and up
const POLLEN_MIN = 7.3;   // Medium-High and up
const UV_MIN = 6;         // High and up…
const UV_LAST_HOUR = 15;  // …and only while the day's peak is still ahead
const RIVER_MIN = 2;      // RIVER_META order: Minor Flooding and up

const maxBy = (list, f) => list.reduce((a, b) => (f(b) > f(a) ? b : a), list[0]);
const minBy = (list, f) => list.reduce((a, b) => (f(b) < f(a) ? b : a), list[0]);
const tag = (ic, html) => `<span class="tk-icon">${ic}</span>${html}`;
// Domain art (moon, pollen plants) keeps its own colors in the ticker.
const art = ic => `<span class="tk-icon domain-colored">${ic}</span>`;

// feeds: { obs, forecasts, almanac, mcds, rivers, aqi, uv, pollen, aurora }
// — any may be missing; its page just never airs.
export function createTicker(el, { geo, feeds = {} } = {}, { live = true } = {}) {
  el.innerHTML = `
    <div class="ticker-page tk-live"></div>
    <div class="ticker-page" aria-hidden="true"></div>`;
  const pages = [...el.querySelectorAll('.ticker-page')];
  let cur = 0;        // which page is on screen
  let idx = 0;        // which item it shows
  let items = [];
  let alerts = [];
  let knownAlerts = new Set();
  let outlookPages = []; // SPC Day 1 (always) + Day 2 (when Marginal+)
  let spc = {};       // { day1, day2, day3 } SPC categorical summaries for the story
  let dwellTimer = null;

  function alertItems() {
    return alerts.map(a => {
      const areas = (a.props.areaDesc ?? '').split(';').map(s => s.trim()).filter(Boolean);
      const areaText = areas.length > 3
        ? `${areas.slice(0, 3).join(', ')} +${areas.length - 3}`
        : areas.join(', ');
      const s = styleForEvent(a.props.event);
      return tag(s.icon, `<b style="color:${s.color}">${a.props.event}</b> ${areaText} · until ${formatLocalTime(a.props.expires)}`);
    });
  }

  // Gated: SPC mesoscale discussions over the region (the source already
  // drops ones that miss the hull). "Severe potential...watch likely" →
  // "Severe potential — watch likely".
  function mcdItems() {
    const now = Date.now();
    return (feeds.mcds?.all() ?? [])
      .filter(m => !m.expire || new Date(m.expire) > now)
      .map(m => {
        const concern = m.concerning.replace(/\s*\.{3}\s*/g, ' — ');
        const prob = m.watchProb != null ? `${SEP}<b>${m.watchProb}%</b> chance of a watch` : '';
        return tag(icon('speech'), `<b>SPC Mesoscale Discussion #${m.num}</b>${concern ? ` · ${concern}` : ''}${prob}`);
      });
  }

  // Gated: worst river gauge at Minor Flooding or worse.
  function riverItem() {
    const w = feeds.rivers?.worst();
    if (!w || w.order < RIVER_MIN) return null;
    const more = (feeds.rivers.get() ?? []).filter(g => g.lid !== w.lid && g.order >= RIVER_MIN).length;
    const stage = w.stage != null ? ` · ${w.stage} ${w.unit ?? 'ft'}` : '';
    return tag(w.icon, `<b style="color:${w.color}">${w.label}</b> ${w.name}${stage}${more ? ` <span class="tk-dim">+${more} more gauge${more > 1 ? 's' : ''}</span>` : ''}`);
  }

  // The regional 3-day outlook's plain-language lines (same text as the
  // forecast panel's story), most consequential first.
  function storyItems() {
    const cities = feeds.forecasts?.get()?.cities;
    const out = cities?.length ? regionOutlook(cities, spc) : null;
    return (out?.story ?? []).slice(0, STORY_MAX).map(l => tag(l.icon, l.html));
  }

  function obsItem(obs) {
    const parts = TICKER_CITIES
      .map(city => obs.find(o => o.city === city))
      .filter(o => o?.tempF != null)
      .map(o => `${o.city} <b>${o.tempF}°</b>${o.windMph ? ` <span class="tk-dim">${o.windMph} mph</span>` : ''}`);
    return parts.length ? tag(icon('hot'), parts.join(SEP)) : null;
  }

  // Region-wide extremes across every station in the feed, not just the six
  // anchor cities: warmest/coolest always; gusts and feels-like when notable.
  function extremesItem(obs) {
    const temps = obs.filter(o => o.tempF != null);
    if (temps.length < 5) return null;
    const hi = maxBy(temps, o => o.tempF);
    const lo = minBy(temps, o => o.tempF);
    const parts = [`Warmest ${hi.city} <b>${hi.tempF}°</b>`, `Coolest ${lo.city} <b>${lo.tempF}°</b>`];
    const chill = minBy(temps.filter(o => o.feelsF != null && o.feelsF <= o.tempF - CHILL_GAP), o => o.feelsF);
    if (chill) parts.push(`Wind chill ${chill.city} <b>${chill.feelsF}°</b>`);
    const heat = maxBy(temps.filter(o => o.feelsF != null && o.feelsF >= HEAT_MIN && o.feelsF > o.tempF), o => o.feelsF);
    if (heat) parts.push(`Heat index ${heat.city} <b>${heat.feelsF}°</b>`);
    const gust = maxBy(obs.filter(o => (o.gustMph ?? 0) >= GUST_MIN), o => o.gustMph);
    if (gust) parts.push(`Peak gust ${gust.city} <b>${gust.gustMph} mph</b>`);
    return tag(icon('chart'), `Across the ArkLaTex${SEP}${parts.join(SEP)}`);
  }

  // Gated: air quality, pollen and UV — each only when it's at a level that
  // changes what people do outside; all three share one page.
  function healthItem() {
    const parts = [];
    const aqi = feeds.aqi?.get() ?? [];
    const badAir = aqi.length ? maxBy(aqi, c => c.aqi) : null;
    if (badAir?.aqi >= AQI_MIN) {
      parts.push(`${art(icon('fog'))}Air quality <b style="color:${badAir.color}">${badAir.label}</b> <span class="tk-dim">AQI ${badAir.aqi} in ${badAir.name}</span>`);
    }
    const pollen = (feeds.pollen?.get() ?? []).filter(c => c.index != null);
    const worstPollen = pollen.length ? maxBy(pollen, c => c.index) : null;
    if (worstPollen?.index >= POLLEN_MIN) {
      const trig = worstPollen.triggers?.[0];
      parts.push(`${art(trig?.icon ?? icon('tree'))}Pollen <b style="color:${worstPollen.color}">${worstPollen.label}</b>${trig ? ` <span class="tk-dim">${trig.name}</span>` : ''}`);
    }
    const uv = feeds.uv?.get() ?? [];
    const peakUv = uv.length ? maxBy(uv, c => c.index) : null;
    if (peakUv?.index >= UV_MIN && new Date().getHours() < UV_LAST_HOUR) {
      parts.push(`${art(icon('sun'))}UV index <b style="color:${peakUv.color}">${peakUv.index} ${peakUv.label}</b>`);
    }
    return parts.length ? parts.join(SEP) : null;
  }

  // Gated: a geomagnetic storm strong enough to put aurora over the region.
  function auroraItem() {
    const a = feeds.aurora?.get();
    if (!a || a.worstScale < LOCAL_THRESHOLD) return null;
    const g = G_SCALE[Math.min(5, a.worstScale)];
    const day = a.days.find(d => d.scale === a.worstScale);
    return tag(icon('aurora'), `<b style="color:${g.color}">${g.label.split(' — ')[1]} (G${g.scale})</b> geomagnetic storm${day ? ` ${day.day.toLowerCase()}` : ''} — northern lights possible; look north after dark`);
  }

  // Today's normals and records for the almanac anchor city.
  function climateItem() {
    if (!feeds.almanac?.ready()) return null;
    const c = feeds.almanac.get().find(x => x.name === 'Shreveport') ?? feeds.almanac.get()[0];
    if (!c) return null;
    const rec = (v, y) => `<b>${v}°</b>${y ? ` <span class="tk-dim">(${y})</span>` : ''}`;
    return tag(icon('calendar'),
      `${c.name} on ${feeds.almanac.dateLabel()}${SEP}Normal <b>${c.normalHi}° / ${c.normalLo}°</b>` +
      `${SEP}Record high ${rec(c.recordHi, c.recordHiYear)}${SEP}Record low ${rec(c.recordLo, c.recordLoYear)}`);
  }

  function sunMoonItem() {
    const { sunrise, sunset } = sunTimes(new Date(), SUN_LAT, SUN_LON);
    if (!sunrise || !sunset) return null;
    const moon = moonInfo();
    return tag(icon('sunrise'), `Sunrise <b>${formatLocalTime(sunrise)}</b>`) +
      `${SEP}${tag(icon('sunset'), `Sunset <b>${formatLocalTime(sunset)}</b>`)}` +
      `${SEP}${art(moon.icon)}${moon.name} <span class="tk-dim">${Math.round(moon.fraction * 100)}% lit</span>`;
  }

  function buildItems() {
    const obs = feeds.obs?.get() ?? [];
    // A feed that throws (bad upstream shape) drops its page, not the ticker.
    const safe = f => { try { return f(); } catch (err) { console.warn('[ticker]', err); return null; } };
    return [
      ...alertItems(),
      ...(safe(mcdItems) ?? []),
      ...outlookPages,
      safe(riverItem),
      ...(safe(storyItems) ?? []),
      safe(() => obsItem(obs)),
      safe(() => extremesItem(obs)),
      safe(healthItem),
      safe(auroraItem),
      safe(climateItem),
      safe(sunMoonItem),
      tag(icon('broadcast'), BRAND),
    ].filter(Boolean);
  }

  const pageHtml = i => `<span class="tk-item">${items[i]}</span>`;

  function rebuild() {
    items = buildItems();
    if (idx >= items.length) idx = 0;
    if (!pages[cur].innerHTML) pages[cur].innerHTML = pageHtml(idx); // first fill
  }

  // Roll the page at items[nextIdx] up into view. The incoming line is parked
  // below the frame with transitions off, then both lines translate up one
  // full ticker height together. Transform-only, and static the rest of the
  // dwell — nothing for the software compositor to resample frame-to-frame.
  function rollTo(nextIdx) {
    idx = nextIdx;
    const html = pageHtml(idx);
    if (html === pages[cur].innerHTML) return; // same content — hold, don't roll to itself
    const outgoing = pages[cur];
    const incoming = pages[1 - cur];
    clearTimeout(incoming.tkCleanup); // a still-pending cleanup would snap a re-armed line
    clearTimeout(outgoing.tkCleanup);
    incoming.classList.remove('tk-roll', 'tk-live', 'tk-out');
    incoming.innerHTML = html;
    void incoming.offsetWidth; // commit the parked position before animating
    incoming.classList.add('tk-roll', 'tk-live');
    incoming.removeAttribute('aria-hidden');
    outgoing.classList.add('tk-roll', 'tk-out');
    outgoing.classList.remove('tk-live');
    outgoing.setAttribute('aria-hidden', 'true');
    cur = 1 - cur;
    // Disarm both transitions once the roll lands: the outgoing line snaps
    // back to its parked spot, and the live line goes fully static.
    outgoing.tkCleanup = incoming.tkCleanup = setTimeout(() => {
      outgoing.classList.remove('tk-roll', 'tk-out');
      incoming.classList.remove('tk-roll');
    }, ROLL_MS + 50);
  }

  function scheduleDwell() {
    clearTimeout(dwellTimer);
    dwellTimer = setTimeout(() => {
      // Rebuild at each page turn so gated pages (a new MCD, the almanac
      // landing, fresh obs) join the rotation within one dwell.
      rebuild();
      if (items.length) rollTo((idx + 1) % items.length);
      scheduleDwell();
    }, DWELL_MS);
  }

  // SPC convective outlooks over the region. Day 1 always gets a page (a
  // quiet "no severe risk" is news too); Day 2 only at Marginal or higher.
  // At Marginal+ the page adds the tornado/wind/hail probabilities — the
  // highest touching the region, flagged when SPC hatches an area for
  // intense (significant-severe) potential. Day 1–3 categoricals also tag
  // the forecast story's severe line the same way the outlook panel does.
  const hull = geo?.hull ? { type: 'Polygon', coordinates: [geo.hull] } : null;
  const HAZARDS = [['torn', 'tornado', 'Tornado'], ['wind', 'wind', 'Wind'], ['hail', 'hail', 'Hail']];
  const dayName = iso => {
    if (!iso) return null;
    const fmt = d => d.toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
    const valid = new Date(iso); // 12Z start of SPC's convective day = 6–7 AM Central
    return fmt(valid) === fmt(new Date())
      ? 'Today'
      : valid.toLocaleDateString('en-US', { timeZone: 'America/Chicago', weekday: 'long' });
  };

  async function summarize(day, hazard) {
    try {
      const data = await fetchOutlook(day, hazard);
      const valid = data.features?.find(f => f.properties?.VALID_ISO)?.properties.VALID_ISO;
      return { ...summarizeOutlook(data, hazard, hull), when: dayName(valid) };
    } catch (err) {
      console.warn(`[ticker] SPC ${day}/${hazard}:`, err);
      return null;
    }
  }

  async function outlookPage(day, n, cat) {
    const head = `SPC outlook <b>${cat.when ?? `Day ${n}`}</b>${SEP}`;
    if (!cat.worst) return tag(icon('lightning'), `${head}No severe risk outlined for the ArkLaTex`);
    const parts = [`<b style="color:${cat.worst.color}">${cat.worst.label}</b> risk`];
    if (cat.worst.order >= 1) {
      const probs = await Promise.all(HAZARDS.map(([h]) => summarize(day, h)));
      HAZARDS.forEach(([, ic, label], i) => {
        const p = probs[i];
        if (!p?.worst) return;
        parts.push(`<span class="tk-icon">${icon(ic)}</span>${label} <b style="color:${p.worst.color}">${p.worst.label}</b>` +
          (p.sig ? ' <span class="tk-dim">intense possible</span>' : ''));
      });
    }
    return tag(icon('lightning'), head + parts.join(SEP));
  }

  async function refreshOutlook() {
    if (!hull) return;
    const [day1, day2, day3] = await Promise.all(['day1', 'day2', 'day3'].map(d => summarize(d, 'cat')));
    spc = { day1, day2, day3 };
    const pages = await Promise.all([
      day1 ? outlookPage('day1', 1, day1) : null,
      day2?.worst?.order >= 1 ? outlookPage('day2', 2, day2) : null,
    ]);
    outlookPages = pages.filter(Boolean);
    rebuild();
  }

  function setAlerts(list) {
    alerts = list;
    // Jump the rotation to a never-before-seen alert (alerts are items[0..n-1],
    // in list order) rather than waiting up to a full cycle to reach it.
    const fresh = list.findIndex(a => !knownAlerts.has(a.id ?? a.key));
    knownAlerts = new Set(list.map(a => a.id ?? a.key));
    rebuild();
    if (fresh >= 0 && live) {
      rollTo(fresh);
      scheduleDwell(); // restart the hold so the new alert gets a full dwell
    }
  }

  rebuild();
  if (live) {
    refreshOutlook();
    setInterval(refreshOutlook, OUTLOOK_MS);
    scheduleDwell();
  }

  return { setAlerts };
}

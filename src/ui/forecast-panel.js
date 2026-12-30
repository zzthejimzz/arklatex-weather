// Slide-in forecast panel for the idle cycle. The map snaps narrower
// the moment the panel starts sliding in (the resize reads as part of the
// panel motion on air), and the director re-frames the region right after —
// so invalidateSize must run synchronously here, before that fly starts.
import { formatLocalTime, formatDate } from '../utils/time.js';
import { tempColor, rampGradient } from '../map/temps-layer.js';
import { moonInfo, nextPhases } from '../utils/moon.js';
import { sunInfo } from '../utils/sun.js';
import { LOCAL_THRESHOLD } from '../data/aurora.js';
import { ytdStyle, ytdRange } from '../map/warnings-ytd-layer.js';
import { icon } from './icons.js';
import { riverPage } from './river-page.js';
import { regionOutlook, fmtAmount } from '../data/forecast.js';

// Sun & Daylight anchor: Shreveport-ish center of the CWA. Sunrise/sunset vary
// under two minutes across the region, so one point speaks for all of it.
const SUN_LAT = 32.52;
const SUN_LON = -93.75;

// "2 min 12 sec" / "48 sec" for a signed day-length change in seconds.
function fmtDaylightDelta(sec) {
  const a = Math.abs(sec);
  const mm = Math.floor(a / 60);
  const ss = a % 60;
  if (mm && ss) return `${mm} min ${ss} sec`;
  if (mm) return `${mm} min`;
  return `${ss} sec`;
}

// "69–73°" across the cities, or one number when they all agree.
const tempRange = r => (r.min === r.max ? `${r.max}°` : `${r.min}–${r.max}°`);

// One column of the regional outlook. Optional rows (winter totals, the SPC
// tag) render in every column whenever any column has them, so the stat
// rows stay aligned across the three days.
function outlookCol(c, { winter, risk }) {
  const miss = '<span class="ro-miss">—</span>';
  const amount = fmtAmount(c.qpf);
  const snowIce = [
    (c.snow?.max ?? 0) >= 0.1 && `${fmtAmount(c.snow)} snow`,
    (c.ice?.max ?? 0) >= 0.01 && `${fmtAmount(c.ice)} ice`,
  ].filter(Boolean).join(' · ');
  return `
    <div class="ro-day${c.risk ? ' risk' : ''}"${c.risk ? ` style="--risk:${c.risk.color}"` : ''}>
      <div class="ro-top">
        <div class="ro-dow">${c.dow}</div>
        <div class="fc-ico ro-ico">${c.icon}</div>
        <div class="ro-short">${c.short}</div>
      </div>
      <div class="ro-temps">
        <div class="ro-hi" style="color:${tempColor(c.hi.max)}">${tempRange(c.hi)}</div>
        <div class="ro-lo">${c.lo ? `low ${tempRange(c.lo)}` : '&nbsp;'}</div>
      </div>
      <div class="ro-stats">
        <div>${icon('drop')} <b>${c.precip}%</b> chance</div>
        <div>${icon('heavy-rain')} ${amount ? `<b>${amount}</b> rain` : c.qpf ? 'no rain' : miss}</div>
        <div>${icon('wind-gust')} ${c.gust != null ? `gusts <b>${c.gust}</b> mph` : miss}</div>
        ${winter ? `<div>${icon('snow')} ${snowIce ? `<b>${snowIce}</b>` : 'none'}</div>` : ''}
      </div>
      ${risk ? `<div class="ro-risk">${c.risk ? `<span class="an-pill" style="color:${c.risk.color};background:${c.risk.color}1f;border-color:${c.risk.color}66">${c.risk.label} Risk</span>` : '<span class="ro-miss">no severe risk</span>'}</div>` : ''}
    </div>`;
}

// One row per day of the single-city 7-day spotlight.
function spotRow(d) {
  const lo = d.lo != null ? ` / <span class="lo">${d.lo}°</span>` : '';
  const wind = d.wind >= 15 ? ` ${icon('wind')} ${d.wind}` : '';
  return `
    <div class="fc-spot-row">
      <div class="sr-dow">${d.dow}</div>
      <div class="sr-ico">${d.icon}</div>
      <div class="sr-short">${d.short}</div>
      <div class="sr-temp"><b>${d.hi}°</b>${lo}</div>
      <div class="sr-meta">${icon('drop')} ${d.precip}%${wind}</div>
    </div>`;
}

export function createForecastPanel({ root, map, forecasts }) {
  const stage = document.getElementById('stage');
  let open = false;

  function ready() {
    return !!forecasts.get();
  }

  // Regional 3-day outlook — the six cities rolled into one column per day
  // (data/forecast.js regionOutlook), the story lines, and the region's
  // warmest/coolest spot. `spc` is the Day 1–3 categorical summary per day.
  function show({ spc } = {}) {
    const data = forecasts.get();
    const o = regionOutlook(data?.cities, spc);
    if (!o) return false;
    const opts = {
      winter: o.cols.some(c => (c.snow?.max ?? 0) >= 0.1 || (c.ice?.max ?? 0) >= 0.01),
      risk: o.cols.some(c => c.risk),
    };
    const ext = (cls, label, e) => e ? `
      <div class="ro-ext-cell ${cls}">
        <span class="ac-label">${label}</span>
        <b style="color:${tempColor(e.temp)}">${e.temp}°</b>
        <span class="ro-ext-where">${e.city} · ${e.when}</span>
      </div>` : '';
    root.innerHTML = `
      <div class="fc-head">
        <div class="fc-title">${icon('calendar')} ArkLaTex 3-Day <span class="grad">Outlook</span></div>
        <div class="fc-sub">${data.cities.length} cities · National Weather Service · updated ${formatLocalTime(data.at)}</div>
      </div>
      <div class="ro-days">${o.cols.map(c => outlookCol(c, opts)).join('')}</div>
      <div class="alm-sec">The Story</div>
      <div class="ro-story">${o.story.map(l => `<div class="ro-line"><span class="rl-ico weather-colored">${l.icon}</span><span>${l.html}</span></div>`).join('')}</div>
      <div class="ro-ext">
        ${ext('hot', 'Warmest', o.warmest)}
        ${ext('cold', 'Coolest', o.coolest)}
      </div>`;
    stage.classList.add('forecast-open');
    root.classList.add('open');
    map.invalidateSize({ animate: false });
    open = true;
    return true;
  }

  // Single-city 7-day spotlight — same slide-in panel, one city per idle
  // cycle (the director hands us a rotation index).
  function showCity(idx) {
    const data = forecasts.get();
    if (!data?.cities.length) return false;
    const c = data.cities[idx % data.cities.length];
    root.innerHTML = `
      <div class="fc-head">
        <div class="fc-title">${icon('calendar')} ${c.name} <span class="grad">7-Day</span></div>
        <div class="fc-sub">${c.state} · National Weather Service · updated ${formatLocalTime(data.at)}</div>
      </div>
      <div class="fc-spot">${c.days.map(spotRow).join('')}</div>`;
    stage.classList.add('forecast-open');
    root.classList.add('open');
    map.invalidateSize({ animate: false });
    open = true;
    return true;
  }

  // Daily climate almanac page — one city's normals + records for today,
  // with the live temp up top when the obs feed has one for this city, and
  // a record-span meter showing where right now sits between the extremes.
  function showAlmanac(c, { nowF, dateLabel }) {
    if (!c) return false;
    const cell = (cls, label, val, year) => `
      <div class="alm-cell${cls ? ` ${cls}` : ''}">
        <div class="ac-label">${label}</div>
        <div class="ac-val"${val == null ? '' : ` style="color:${tempColor(val)}"`}>${val == null ? '—' : `${val}°`}</div>
        ${year ? `<div class="ac-year">${year}</div>` : ''}
      </div>`;
    let now = '';
    if (nowF != null) {
      const dev = nowF - c.normalHi;
      const pill = dev === 0
        ? '<span class="an-pill even">right at the normal high</span>'
        : `<span class="an-pill ${dev > 0 ? 'above' : 'below'}">${dev > 0 ? '▲' : '▼'} ${Math.abs(dev)}° ${dev > 0 ? 'above' : 'below'} normal high</span>`;
      now = `
        <div class="alm-now">
          <div class="an-label">Right Now</div>
          <div class="an-read"><b style="color:${tempColor(nowF)}">${nowF}°</b>${pill}</div>
        </div>`;
    }
    // The span meter needs the full record range plus the normal band; skip
    // it (rather than draw a half-scale) when any corner is missing.
    let meter = '';
    if (c.recordLo != null && c.recordHi != null && c.normalLo != null && c.normalHi != null) {
      const lo = c.recordLo;
      const span = Math.max(c.recordHi - lo, 1);
      const pos = t => Math.max(0, Math.min(100, ((t - lo) / span) * 100));
      const bandL = pos(c.normalLo);
      const bandW = Math.max(pos(c.normalHi) - bandL, 2);
      // Marker sits at the true reading; its tag clamps inward so a reading
      // near a record doesn't push the label out of the panel.
      const nowMark = nowF == null ? '' : `
          <div class="am-now" style="left:${pos(nowF)}%"></div>
          <div class="am-now-tag" style="left:${Math.min(Math.max(pos(nowF), 10), 90)}%">NOW ${nowF}°</div>`;
      meter = `
        <div class="alm-meter">
          <div class="am-track" style="background:${rampGradient(lo, c.recordHi)}">
            <div class="am-band" style="left:${bandL}%;width:${bandW}%"></div>${nowMark}
          </div>
          <div class="am-scale">
            <span class="am-end lo">${c.recordLo}°</span>
            <span class="am-band-tag" style="left:${Math.min(Math.max(bandL + bandW / 2, 20), 80)}%">normal ${c.normalLo}–${c.normalHi}°</span>
            <span class="am-end hi">${c.recordHi}°</span>
          </div>
        </div>`;
    }
    root.innerHTML = `
      <div class="fc-head">
        <div class="fc-title">${icon('book')} ${c.name} <span class="grad">Almanac</span></div>
        <div class="fc-sub">${c.state} · ${dateLabel}${c.since ? ` · records back to ${c.since}` : ''} · NWS climate data</div>
      </div>
      ${now}
      ${meter}
      <div class="alm-sec">Today's Normals</div>
      <div class="alm-row">
        ${cell('', 'High', c.normalHi)}
        ${cell('', 'Low', c.normalLo)}
      </div>
      <div class="alm-sec">All-Time Records</div>
      <div class="alm-row alm-rec">
        ${cell('hot', `${icon('fire')} High`, c.recordHi, c.recordHiYear)}
        ${cell('cold', `${icon('ice')} Low`, c.recordLo, c.recordLoYear)}
      </div>`;
    stage.classList.add('forecast-open');
    root.classList.add('open');
    map.invalidateSize({ animate: false });
    open = true;
    return true;
  }

  // Frost/freeze & growing-season page — one city's spring/fall 32°F freeze
  // normals plus the growing-season length, from NCEI climate normals. The
  // bar plots the frost-free window on a Jan→Dec axis; the tip line reads
  // the 80%-of-years bounds as plain planting/protecting guidance.
  function showFrost(c) {
    if (!c) return false;
    const bandL = (c.lastFreeze.median.doy / 365) * 100;
    const bandW = Math.max(((c.firstFreeze.median.doy - c.lastFreeze.median.doy) / 365) * 100, 2);
    const freezeCell = (icon, label, f) => `
      <div class="alm-cell frost-cell">
        <div class="ac-label">${icon} ${label}</div>
        <div class="ac-val">${f.median.label}</div>
        <div class="ac-year">${f.early.label} – ${f.late.label}</div>
      </div>`;
    const hard = c.hardFreeze.last && c.hardFreeze.first
      ? `<div class="fc-sub frost-hard">${icon('freeze')} Hard freeze (28°F) normals: ends ${c.hardFreeze.last.label} · begins ${c.hardFreeze.first.label}</div>`
      : '';
    root.innerHTML = `
      <div class="fc-head">
        <div class="fc-title">${icon('sprout')} ${c.name} <span class="grad">Growing Season</span></div>
        <div class="fc-sub">${c.state} · NCEI 1991–2020 Climate Normals · 32°F threshold</div>
      </div>
      <div class="alm-now">
        <div class="an-label">Frost-Free Growing Season</div>
        <div class="an-read"><b>${c.growingSeasonDays}</b><span class="an-pill even">days, average</span></div>
      </div>
      <div class="alm-meter frost-meter">
        <div class="am-track frost-track">
          <div class="am-band frost-band" style="left:${bandL}%;width:${bandW}%"></div>
        </div>
        <div class="am-scale">
          <span class="am-end lo">Jan</span>
          <span class="am-band-tag" style="left:${Math.min(Math.max(bandL + bandW / 2, 20), 80)}%">frost-free</span>
          <span class="am-end hi">Dec</span>
        </div>
      </div>
      <div class="alm-sec">Freeze Dates (32°F)</div>
      <div class="alm-row">
        ${freezeCell(icon('sprout'), 'Last Freeze — Spring', c.lastFreeze)}
        ${freezeCell(icon('leaf'), 'First Freeze — Fall', c.firstFreeze)}
      </div>
      ${hard}
      <div class="frost-tip">${icon('flower')} Typically safe to set out tender plants after <b>${c.lastFreeze.late.label}</b> &nbsp;·&nbsp; bring them back in by <b>${c.firstFreeze.early.label}</b></div>`;
    stage.classList.add('forecast-open');
    root.classList.add('open');
    map.invalidateSize({ animate: false });
    open = true;
    return true;
  }

  // UV Index page — one city's EPA daily UV forecast on a 0–11+ meter
  // (colored by category, like the almanac's record-span meter), with the
  // EPA's own sun-safety guidance for that category as the tip line.
  function showUv(c) {
    if (!c) return false;
    const AXIS_MAX = 12; // headroom past the 11+ Extreme threshold
    const pos = i => Math.max(0, Math.min(100, (i / AXIS_MAX) * 100));
    const nowPos = pos(c.index);
    const alertLine = c.alert
      ? `<div class="fc-sub uv-alert">${icon('warning')} EPA UV Alert in effect for ${c.name}</div>` : '';
    root.innerHTML = `
      <div class="fc-head">
        <div class="fc-title">${icon('sun')} ${c.name} <span class="grad">UV Index</span></div>
        <div class="fc-sub">${c.state} · EPA UV Forecast · ${c.date}</div>
      </div>
      <div class="alm-now">
        <div class="an-label">Today's Peak</div>
        <div class="an-read">
          <b style="color:${c.color}">${c.index}</b>
          <span class="an-pill" style="color:${c.color};background:${c.color}1f;border-color:${c.color}66">${c.label}</span>
        </div>
      </div>
      <div class="alm-meter">
        <div class="am-track uv-track">
          <div class="am-now" style="left:${nowPos}%"></div>
          <div class="am-now-tag" style="left:${Math.min(Math.max(nowPos, 10), 90)}%">UV ${c.index}</div>
        </div>
        <div class="am-scale">
          <span class="am-end lo">0</span>
          <span class="am-end hi">11+</span>
        </div>
      </div>
      ${alertLine}
      <div class="frost-tip uv-tip">${icon('sun')} ${c.advice}</div>`;
    stage.classList.add('forecast-open');
    root.classList.add('open');
    map.invalidateSize({ animate: false });
    open = true;
    return true;
  }

  // Air quality page — one city's current US AQI (Open-Meteo, EPA breakpoints)
  // on the same style meter, pollutant detail row, and EPA's health guidance
  // for that category as the tip line.
  function showAqi(c) {
    if (!c) return false;
    const AXIS_MAX = 400; // headroom past the 300+ Hazardous threshold
    const pos = v => Math.max(0, Math.min(100, (v / AXIS_MAX) * 100));
    const nowPos = pos(c.aqi);
    const detail = (label, val, unit) => `
      <div class="alm-cell aqi-cell">
        <div class="ac-label">${label}</div>
        <div class="ac-val">${val != null ? val.toFixed(1) : '—'}<span class="aqi-unit">${unit}</span></div>
      </div>`;
    root.innerHTML = `
      <div class="fc-head">
        <div class="fc-title">${icon('fog')} ${c.name} <span class="grad">Air Quality</span></div>
        <div class="fc-sub">${c.state} · U.S. AQI · updated now</div>
      </div>
      <div class="alm-now">
        <div class="an-label">Current AQI</div>
        <div class="an-read">
          <b style="color:${c.color}">${c.aqi}</b>
          <span class="an-pill" style="color:${c.color};background:${c.color}1f;border-color:${c.color}66">${c.label}</span>
        </div>
      </div>
      <div class="alm-meter">
        <div class="am-track aqi-track">
          <div class="am-now" style="left:${nowPos}%"></div>
          <div class="am-now-tag" style="left:${Math.min(Math.max(nowPos, 10), 90)}%">AQI ${c.aqi}</div>
        </div>
        <div class="am-scale">
          <span class="am-end lo">0</span>
          <span class="am-end hi">400+</span>
        </div>
      </div>
      <div class="alm-sec">Pollutant Detail</div>
      <div class="alm-row aqi-row">
        ${detail('PM2.5', c.pm25, 'µg/m³')}
        ${detail('PM10', c.pm10, 'µg/m³')}
        ${detail('Ozone', c.ozone, 'µg/m³')}
      </div>
      <div class="frost-tip aqi-tip">${icon('fog')} ${c.advice}</div>`;
    stage.classList.add('forecast-open');
    root.classList.add('open');
    map.invalidateSize({ animate: false });
    open = true;
    return true;
  }

  // Pollen page — one city's Pollen.com (IQVIA) index on a 0–12 meter, the
  // dominant allergens named as chips, and the 5-day trend strip. The map
  // beside it shows every climate city's index dot (pollen-layer), so this
  // card doubles as the shared scale for those dots.
  function showPollen(c) {
    if (!c) return false;
    const AXIS_MAX = 12;
    const pos = i => Math.max(0, Math.min(100, (i / AXIS_MAX) * 100));
    const nowPos = pos(c.index);
    const trigs = c.triggers.length
      ? c.triggers.map(t => `<span class="pollen-trig">${t.icon} ${t.name}</span>`).join('')
      : '<span class="pollen-trig none">None reported today</span>';
    const day = d => `
      <div class="pollen-day">
        <div class="pd-dow">${d.dow}</div>
        <div class="pd-val" style="color:${d.color}">${d.index.toFixed(1)}</div>
      </div>`;
    const trend = c.days.length ? `
      <div class="alm-sec">5-Day Trend</div>
      <div class="pollen-days">${c.days.map(day).join('')}</div>` : '';
    root.innerHTML = `
      <div class="fc-head">
        <div class="fc-title">${icon('flower')} ${c.name} <span class="grad">Pollen</span></div>
        <div class="fc-sub">${c.state} · Pollen.com (IQVIA) forecast${c.date ? ` · ${c.date}` : ''}</div>
      </div>
      <div class="alm-now">
        <div class="an-label">Today's Index</div>
        <div class="an-read">
          <b style="color:${c.color}">${c.index.toFixed(1)}</b>
          <span class="an-pill" style="color:${c.color};background:${c.color}1f;border-color:${c.color}66">${c.label}</span>
        </div>
      </div>
      <div class="alm-meter">
        <div class="am-track pollen-track">
          <div class="am-now" style="left:${nowPos}%"></div>
          <div class="am-now-tag" style="left:${Math.min(Math.max(nowPos, 10), 90)}%">${c.index.toFixed(1)}</div>
        </div>
        <div class="am-scale">
          <span class="am-end lo">0</span>
          <span class="am-end hi">12</span>
        </div>
      </div>
      <div class="alm-sec">Top Allergens</div>
      <div class="pollen-trigs">${trigs}</div>
      ${trend}
      <div class="frost-tip pollen-tip">${icon('flower')} ${c.advice}</div>`;
    stage.classList.add('forecast-open');
    root.classList.add('open');
    map.invalidateSize({ animate: false });
    open = true;
    return true;
  }

  // Aurora / geomagnetic-storm outlook — current Kp + NOAA G-scale on a
  // 0-9 meter (colored by G-level, like the almanac's record-span meter),
  // the highest scale forecast the next 3 days, and a day-by-day G-scale
  // list. The tip line calls out whether the ArkLaTex itself is in range
  // (G4+ only — see LOCAL_THRESHOLD in data/aurora.js).
  function showAurora(data) {
    if (!data) return false;
    const { current, currentG, peak, days, worstScale } = data;
    const pos = kp => Math.max(0, Math.min(100, (kp / 9) * 100));
    const nowPos = pos(current.kp);
    const threshPos = pos(8); // Kp 8 = where NOAA's G4 (Severe) band begins
    const showPeak = peak && peak.kp > current.kp + 0.34; // a full 1/3-Kp step, not noise
    const dayRow = d => `
      <div class="aur-row">
        <div class="ar-day">${d.day}</div>
        <div class="ar-pill" style="color:${d.color};background:${d.color}1f;border-color:${d.color}66">${d.label}</div>
        <div class="ar-vis">${d.visible}</div>
      </div>`;
    const tip = worstScale >= LOCAL_THRESHOLD
      ? `${icon('aurora')} Aurora may be visible from the ArkLaTex over the next few nights — look north after dark, away from city lights.`
      : `${icon('aurora')} Quiet stretch — a G${LOCAL_THRESHOLD}+ (Severe) storm is needed to see aurora this far south, and those are rare.`;
    root.innerHTML = `
      <div class="fc-head">
        <div class="fc-title">${icon('aurora')} Aurora <span class="grad">Forecast</span></div>
        <div class="fc-sub">NOAA Space Weather Prediction Center · updated ${formatLocalTime(data.updatedAt)}</div>
      </div>
      <div class="alm-now">
        <div class="an-label">Right Now</div>
        <div class="an-read">
          <b style="color:${currentG.color}">Kp ${current.kp.toFixed(1)}</b>
          <span class="an-pill" style="color:${currentG.color};background:${currentG.color}1f;border-color:${currentG.color}66">${currentG.label}</span>
        </div>
      </div>
      <div class="alm-meter aur-meter">
        <div class="am-track aur-track">
          <div class="am-now" style="left:${nowPos}%"></div>
          <div class="am-now-tag" style="left:${Math.min(Math.max(nowPos, 10), 90)}%">NOW Kp ${current.kp.toFixed(1)}</div>
          <div class="aur-thresh" style="left:${threshPos}%"></div>
        </div>
        <div class="am-scale">
          <span class="am-end lo">Kp 0</span>
          <span class="am-band-tag" style="left:${Math.min(threshPos, 78)}%">G${LOCAL_THRESHOLD}+ reaches here</span>
          <span class="am-end hi">Kp 9</span>
        </div>
      </div>
      ${showPeak ? `<div class="fc-sub aur-peak-line">${icon('chart')} Highest forecast in the next 3 days: <b style="color:${peak.color}">Kp ${peak.kp.toFixed(1)} (${peak.label})</b> — ${formatDate(peak.time)} ${formatLocalTime(peak.time)}</div>` : ''}
      <div class="alm-sec">Next 3 Days — NOAA G-Scale</div>
      <div class="aur-list">${days.map(dayRow).join('')}</div>
      <div class="frost-tip aur-tip">${tip}</div>`;
    stage.classList.add('forecast-open');
    root.classList.add('open');
    map.invalidateSize({ animate: false });
    open = true;
    return true;
  }

  // Heat-safety page — surfaces the NWS's own preparedness advice while a heat
  // warning/advisory/watch is in effect (heat.js picks the top product). The
  // tips are the canonical NWS heat-safety messaging; the card header ties them
  // to the live alert, and the tier drives the accent color + pill.
  function showHeat(heat) {
    if (!heat) return false;
    const TIER_LABEL = {
      warning: 'Warning in effect',
      advisory: 'Advisory in effect',
      watch: 'Watch — dangerous heat possible',
    };
    const tips = [
      { icon: 'drop', text: 'Drink plenty of water — don\'t wait until you\'re thirsty.' },
      { icon: 'hot', text: 'Stay in air conditioning during the hottest part of the day.' },
      { icon: 'warning', text: 'Never leave children or pets in a parked vehicle.' },
      { icon: 'population', text: 'Check on elderly relatives, neighbors, and anyone without AC.' },
      { icon: 'clock', text: 'Save hard outdoor work for early morning or evening.' },
      { icon: 'sun', text: 'Wear light, loose clothing and rest often in the shade.' },
    ];
    const { color } = heat;
    const area = heat.count > 1 ? `${heat.count} areas under this alert` : 'In effect for the ArkLaTex';
    const tipRow = t => `
      <div class="heat-tip">
        <span class="ht-ico" style="color:${color}">${icon(t.icon)}</span>
        <span class="ht-text">${t.text}</span>
      </div>`;
    root.innerHTML = `
      <div class="fc-head">
        <div class="fc-title">${icon('hot')} Heat <span class="grad">Safety</span></div>
        <div class="fc-sub">${area} · National Weather Service</div>
      </div>
      <div class="alm-now heat-now" style="border-color:${color}66">
        <div class="an-label">${heat.event}</div>
        <div class="an-read">
          <span class="an-pill" style="color:${color};background:${color}1f;border-color:${color}66">${TIER_LABEL[heat.tier]}</span>
        </div>
      </div>
      <div class="alm-sec">Stay Safe in the Heat</div>
      <div class="heat-tips">${tips.map(tipRow).join('')}</div>
      <div class="frost-tip heat-illness">${icon('warning')} Heat stroke is a medical emergency — call <b>911</b> if someone has hot, dry skin, confusion, or stops sweating. Move them somewhere cool and cool them with water while you wait.</div>`;
    stage.classList.add('forecast-open');
    root.classList.add('open');
    map.invalidateSize({ animate: false });
    open = true;
    return true;
  }

  // Freeze-safety page — the cold-season twin of showHeat, while a freeze /
  // hard freeze warning or watch is in effect (freeze.js picks the top
  // product). Tips follow the NWS "protect the four P's" messaging: people,
  // pets, pipes, plants — plus the space-heater/CO warnings that come with
  // every hard freeze. Reuses the heat card's layout classes.
  function showFreeze(freeze) {
    if (!freeze) return false;
    const TIER_LABEL = {
      'hard-warning': 'Warning — 28°F or colder expected',
      warning: 'Warning — 32°F or colder expected',
      'hard-watch': 'Watch — hard freeze possible',
      watch: 'Watch — freezing temps possible',
    };
    const tips = [
      { icon: 'drop', text: 'Let faucets drip and open cabinet doors under sinks to keep pipes from bursting.' },
      { icon: 'freeze', text: 'Wrap exposed pipes, disconnect garden hoses, and cover outdoor faucets.' },
      { icon: 'paw', text: 'Bring pets inside — give livestock shelter and water that won\'t freeze.' },
      { icon: 'sprout', text: 'Cover tender plants or bring potted ones indoors before sunset.' },
      { icon: 'population', text: 'Check on elderly relatives, neighbors, and anyone without reliable heat.' },
      { icon: 'fire', text: 'Keep space heaters 3 feet from anything that can burn — never leave one running unattended.' },
    ];
    const { color } = freeze;
    const area = freeze.count > 1 ? `${freeze.count} areas under this alert` : 'In effect for the ArkLaTex';
    const tipRow = t => `
      <div class="heat-tip">
        <span class="ht-ico" style="color:${color}">${icon(t.icon)}</span>
        <span class="ht-text">${t.text}</span>
      </div>`;
    root.innerHTML = `
      <div class="fc-head">
        <div class="fc-title">${icon('freeze')} Freeze <span class="grad">Safety</span></div>
        <div class="fc-sub">${area} · National Weather Service</div>
      </div>
      <div class="alm-now heat-now" style="border-color:${color}66">
        <div class="an-label">${freeze.event}</div>
        <div class="an-read">
          <span class="an-pill" style="color:${color};background:${color}1f;border-color:${color}66">${TIER_LABEL[freeze.tier]}</span>
        </div>
      </div>
      <div class="alm-sec">Protect People, Pets, Pipes &amp; Plants</div>
      <div class="heat-tips">${tips.map(tipRow).join('')}</div>
      <div class="frost-tip heat-illness">${icon('warning')} Never heat your home with a gas oven, grill, or generator — carbon monoxide kills. Call <b>911</b> for hypothermia: intense shivering, confusion, slurred speech, or drowsiness.</div>`;
    stage.classList.add('forecast-open');
    root.classList.add('open');
    map.invalidateSize({ animate: false });
    open = true;
    return true;
  }

  // Year-to-date warnings & watches, from the IEM VTEC archive
  // (data/warnings-ytd.js): a hero total with last year's pace, one tile per
  // hazard, the season's shape by month, and three standout facts. The map
  // beside it (map/warnings-ytd-layer.js) shows where the storm warnings hit.
  // Until the new year has enough storm warnings to fill it (data.recap), the
  // same layout shows last year in full against the year before.
  const MONTH_INITIALS = 'JFMAMJJASOND';
  function ytdDelta(cur, prev, { pct = false, suffix = '' } = {}) {
    if (prev == null) return '';
    const diff = cur - prev;
    if (diff === 0) return `<span class="yd even">even${suffix}</span>`;
    const amt = pct && prev > 0 ? `${Math.round(Math.abs(diff) / prev * 100)}%` : Math.abs(diff);
    return `<span class="yd ${diff > 0 ? 'up' : 'down'}">${diff > 0 ? '▲' : '▼'} ${amt}${suffix}</span>`;
  }

  function showWarningsYtd(data) {
    if (!data?.categories?.length) return false;
    const by = Object.fromEntries(data.categories.map(c => [c.key, c]));
    const lastYr = `'${String(data.year - 1).slice(2)}`;
    const asOf = new Date(data.asOf ?? Date.now());

    const tiles = data.categories.map(c => `
      <div class="ytd-tile" style="--hz:${c.color}">
        <div class="yt-head">${c.iconHtml}<span>${c.label}</span></div>
        <div class="yt-num">${c.count}</div>
        <div class="yt-foot">${ytdDelta(c.count, c.prev, { suffix: ` vs ${lastYr}` })}</div>
      </div>`).join('') + `
      <div class="ytd-tile days">
        <div class="yt-head">${icon('calendar')}<span>Warning Days</span></div>
        <div class="yt-num">${data.warnDays}</div>
        <div class="yt-foot">${ytdDelta(data.warnDays, data.prevWarnDays, { suffix: ` vs ${lastYr}` })}</div>
      </div>`;

    // Storm warnings by month, stacked severe → flash flood → tornado.
    const totals = data.months.map(m => m.svr + m.ffw + m.tor);
    const peak = Math.max(...totals, 1);
    const peakIdx = totals.indexOf(Math.max(...totals));
    const cols = data.months.map((m, i) => {
      const future = !data.recap && i > data.monthNow;
      const seg = (n, key) => n ? `<i style="flex:${n};background:${by[key].color}"></i>` : '';
      const cls = ['ym-col', future && 'future', !data.recap && i === data.monthNow && 'now', i === peakIdx && totals[i] > 0 && 'peak']
        .filter(Boolean).join(' ');
      return `
        <div class="${cls}">
          <div class="ym-bar">
            <div class="ym-stack" style="height:${future ? 0 : Math.max(totals[i] ? 3 : 0, (totals[i] / peak) * 100)}%">
              ${i === peakIdx && totals[i] > 0 ? `<div class="ym-val">${totals[i]}</div>` : ''}
              ${seg(m.tor, 'tor')}${seg(m.ffw, 'ffw')}${seg(m.svr, 'svr')}
            </div>
          </div>
          <div class="ym-lab">${MONTH_INITIALS[i]}</div>
        </div>`;
    }).join('');
    const key = ['svr', 'ffw', 'tor'].map(k =>
      `<span><i style="background:${by[k].color}"></i>${by[k].label}</span>`).join('');

    const top = data.top[0];
    const torDays = data.lastTornado
      ? Math.floor((asOf - Date.parse(data.lastTornado)) / 86_400_000) : null;
    const facts = [
      data.busiest && { label: 'Busiest Day', val: data.busiest.date, mono: true, sub: `${data.busiest.count} storm warnings` },
      top && { label: 'Most Warned', val: `${top.name}${top.state ? `, ${top.state}` : ''}`, sub: `${top.count} storm warnings` },
      data.lastTornado && {
        label: 'Last Tornado Warning',
        mono: true,
        val: formatDate(new Date(data.lastTornado)).replace(/^\w+, /, ''),
        sub: torDays === 0 ? 'today' : `${torDays} day${torDays === 1 ? '' : 's'} ago`,
      },
    ].filter(Boolean).map(f => `
      <div class="ytd-fact">
        <div class="yf-label">${f.label}</div>
        <div class="yf-val${f.mono ? ' mono' : ''}">${f.val}</div>
        <div class="yf-sub">${f.sub}</div>
      </div>`).join('');

    // Map legend: the county ramp composited on the basemap tone, with the
    // fewest/most warned counts at its ends.
    const [lo, hi] = ytdRange(data.counties);
    const ramp = Array.from({ length: 9 }, (_, i) => i / 8).map(t => {
      const f = ytdStyle(lo + t * (hi - lo), lo, hi) ?? { color: 'rgb(0,0,0)', opacity: 0 };
      const [r, g, b] = f.color.match(/\d+/g).map(Number);
      const over = (c) => Math.round(c * f.opacity + 0x59 * (1 - f.opacity)); // land #595959
      return `rgb(${over(r)}, ${over(g)}, ${over(b)}) ${t * 100}%`;
    }).join(', ');

    const soFar = data.soFar
      ? `<div class="yh-prev">${data.soFar.year} so far: <b>${data.soFar.total}</b></div>` : '';
    root.innerHTML = `
      <div class="fc-head">
        <div class="fc-title">${icon('chart')} ${data.year} <span class="grad">${data.recap ? 'Year in Review' : 'Warnings &amp; Watches'}</span></div>
        <div class="fc-sub">NWS Shreveport area · ${data.recap ? 'Warnings &amp; watches, Jan 1 – Dec 31' : `Jan 1 – ${formatDate(asOf).replace(/^\w+, /, '')}`}</div>
      </div>
      <div class="alm-now ytd-hero">
        <div>
          <div class="an-label">${data.recap ? `Issued in ${data.year}` : 'Issued This Year'}</div>
          ${data.prevTotal != null ? `<div class="yh-prev">${data.year - 1} ${data.recap ? 'total' : 'at this date'}: <b>${data.prevTotal}</b></div>` : ''}
          ${soFar}
        </div>
        <div class="an-read"><b>${data.total}</b>${ytdDelta(data.total, data.prevTotal, { pct: true, suffix: data.recap ? ` vs ${lastYr}` : ' pace' }).replace('class="yd', 'class="an-pill yd')}</div>
      </div>
      <div class="ytd-tiles">${tiles}</div>
      <div class="alm-sec">Storm warnings by month</div>
      <div class="ytd-months">${cols}</div>
      <div class="ytd-key">${key}<span class="yk-map">${lo}<i style="background:linear-gradient(90deg, ${ramp})"></i>${hi} per county</span></div>
      <div class="ytd-facts">${facts}</div>`;
    stage.classList.add('forecast-open');
    root.classList.add('open');
    map.invalidateSize({ animate: false });
    open = true;
    return true;
  }

  // Moon-phases page — computed locally in moon.js, so unlike the other
  // pages there is no feed to wait on and this can never return false.
  function showMoon() {
    const now = new Date();
    const m = moonInfo(now);
    const fmtDate = d => d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    const inDays = d => {
      const n = Math.round((d - now) / 86_400_000);
      return n <= 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`;
    };
    const row = p => `
      <div class="moon-row">
        <div class="mr-ico">${p.icon}</div>
        <div class="mr-name">${p.name}</div>
        <div class="mr-date">${fmtDate(p.date)}</div>
        <div class="mr-in">${inDays(p.date)}</div>
      </div>`;
    root.innerHTML = `
      <div class="fc-head">
        <div class="fc-title">${icon('moon')} Moon <span class="grad">Phases</span></div>
        <div class="fc-sub">${now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</div>
      </div>
      <div class="moon-hero">
        <div class="mh-emoji">${m.icon}</div>
        <div>
          <div class="mh-name">${m.name}</div>
          <div class="mh-sub">${Math.round(m.fraction * 100)}% illuminated · ${m.waxing ? 'waxing — filling toward full' : 'waning — thinning toward new'}</div>
        </div>
      </div>
      <div class="alm-sec">Coming Up</div>
      <div class="moon-list">${nextPhases(now, 4).map(row).join('')}</div>`;
    stage.classList.add('forecast-open');
    root.classList.add('open');
    map.invalidateSize({ animate: false });
    open = true;
    return true;
  }

  // Sun & Daylight page — computed locally in sun.js, so like the moon page
  // there is no feed to wait on. Today's sunrise/sunset, the length of the day
  // (and night), and the day-over-day "gaining/losing X a day" delta — the read
  // that resonates most around the solstices and equinoxes, the natural
  // companion to the moon closer.
  function showSun() {
    const now = new Date();
    const info = sunInfo(now, SUN_LAT, SUN_LON);
    if (!info) return false; // polar day/night — never in the ArkLaTex, but guard
    const totalMin = Math.round(info.lengthMs / 60_000);
    const hm = m => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
    const noon = new Date((info.sunrise.getTime() + info.sunset.getTime()) / 2);
    // Day-over-day change. A small dead band keeps the near-standstill days
    // around each solstice from flapping between "gaining" and "losing".
    const dSec = info.deltaMs == null ? null : Math.round(info.deltaMs / 1_000);
    let pill, tip;
    if (dSec != null && dSec >= 20) {
      pill = `<span class="an-pill" style="color:#fbbf24;background:rgba(251,191,36,0.12);border-color:rgba(251,191,36,0.4)">▲ gaining ${fmtDaylightDelta(dSec)} a day</span>`;
      tip = `${icon('sunrise')} Days are getting longer — the ArkLaTex is gaining <b>${fmtDaylightDelta(dSec)}</b> of daylight a day right now, and the gain is fastest around the spring and fall equinoxes.`;
    } else if (dSec != null && dSec <= -20) {
      pill = `<span class="an-pill" style="color:#67e8f9;background:rgba(34,211,238,0.10);border-color:rgba(34,211,238,0.34)">▼ losing ${fmtDaylightDelta(-dSec)} a day</span>`;
      tip = `${icon('sunset')} Days are getting shorter — the ArkLaTex is losing <b>${fmtDaylightDelta(-dSec)}</b> of daylight a day, giving up more of the evening as the year winds toward winter.`;
    } else {
      pill = '<span class="an-pill even">holding steady</span>';
      tip = `${icon('sun')} Daylight is near its yearly turning point — the length of the day barely changes for a couple of weeks around each solstice before it swings back the other way.`;
    }
    const sunCell = (ic, label, val) => `
      <div class="alm-cell sun-cell">
        <div class="ac-label">${ic} ${label}</div>
        <div class="ac-val">${val}</div>
      </div>`;
    root.innerHTML = `
      <div class="fc-head">
        <div class="fc-title">${icon('sun')} Sun &amp; <span class="grad">Daylight</span></div>
        <div class="fc-sub">${now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })} · Central Time</div>
      </div>
      <div class="alm-now">
        <div class="an-label">Daylight Today</div>
        <div class="an-read"><b>${hm(totalMin)}</b>${pill}</div>
      </div>
      <div class="alm-sec">Today's Sun</div>
      <div class="alm-row">
        ${sunCell(icon('sunrise'), 'Sunrise', formatLocalTime(info.sunrise))}
        ${sunCell(icon('sunset'), 'Sunset', formatLocalTime(info.sunset))}
      </div>
      <div class="alm-row">
        ${sunCell(icon('sun'), 'Solar Noon', formatLocalTime(noon))}
        ${sunCell(icon('moon'), 'Night Length', hm(1440 - totalMin))}
      </div>
      <div class="frost-tip sun-tip">${tip}</div>`;
    stage.classList.add('forecast-open');
    root.classList.add('open');
    map.invalidateSize({ animate: false });
    open = true;
    return true;
  }

  // Lunar eclipse — rare "appointment viewing" card, live only on the
  // handful of nights a year data/lunar-eclipse.js has an active event.
  // Timeline reuses the aurora day-list layout (label / time pill / note);
  // maximum eclipse gets a copper-red pill to flag the moment that matters.
  // Viewing-chance readout borrows the almanac's now-reading treatment.
  function showEclipse(data) {
    if (!data) return false;
    const { event, viewingChance } = data;
    const stageColor = s => s.stage === 'Maximum eclipse' ? '#f0876a' : '#94a3b8';
    const stageRow = s => `
      <div class="aur-row">
        <div class="ar-day">${s.stage}</div>
        <div class="ar-pill" style="color:${stageColor(s)};background:${stageColor(s)}1f;border-color:${stageColor(s)}66">${formatLocalTime(s.time)}</div>
        <div class="ar-vis">${s.note}</div>
      </div>`;
    const vcBlock = viewingChance ? `
      <div class="alm-now" style="border-color:${viewingChance.color}66">
        <div class="an-label">ArkLaTex Viewing Chance</div>
        <div class="an-read">
          <span class="an-pill" style="color:${viewingChance.color};background:${viewingChance.color}1f;border-color:${viewingChance.color}66">${viewingChance.label}</span>
        </div>
      </div>
      <div class="frost-tip eclipse-tip">${icon('cloud')} ${viewingChance.blurb}</div>` : '';
    root.innerHTML = `
      <div class="fc-head">
        <div class="fc-title">${icon('eclipse')} Lunar <span class="grad">Eclipse</span></div>
        <div class="fc-sub">${event.type} · ${Math.round(event.magnitudePct)}% of the Moon covered at max · Central Time</div>
      </div>
      ${vcBlock}
      <div class="alm-sec">Tonight's Timeline</div>
      <div class="aur-list">${event.stages.map(stageRow).join('')}</div>
      <div class="frost-tip">${event.facts[0]}</div>`;
    stage.classList.add('forecast-open');
    root.classList.add('open');
    map.invalidateSize({ animate: false });
    open = true;
    return true;
  }

  // River Watch page — one river's cross-section and forecast (river-page.js).
  function showRiver(r) {
    if (!r?.obs.length) return false;
    root.innerHTML = riverPage(r);
    stage.classList.add('forecast-open');
    root.classList.add('open');
    map.invalidateSize({ animate: false });
    open = true;
    return true;
  }

  function hide() {
    if (!open) return;
    open = false;
    stage.classList.remove('forecast-open');
    root.classList.remove('open');
    map.invalidateSize({ animate: false });
  }

  return { show, showCity, showAlmanac, showFrost, showUv, showAqi, showPollen, showAurora, showHeat, showFreeze, showWarningsYtd, showMoon, showSun, showEclipse, showRiver, hide, ready };
}

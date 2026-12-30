// River Watch page body (rides the forecast panel): the river's cross-section
// filled to its level now, and a week of levels running into the NWS forecast.
import { icon } from './icons.js';
import { RIVER_META } from '../map/river-gauge-layer.js';

const W = 584;
const num = v => v.toFixed(1).replace('-', '−');
const monthYear = ym => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${ym}-15T00:00:00Z`));
const clock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' });
const dow = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'short' });

// Gauge heights the drawing marks on the bank, highest first.
function marks(r) {
  const s = r.stages;
  return [
    r.record && { v: r.record[0], label: 'Record', color: '#f1f5f9' },
    s.major != null && { v: s.major, label: 'Major', color: RIVER_META.major.chip },
    s.moderate != null && { v: s.moderate, label: 'Moderate', color: RIVER_META.moderate.chip },
    s.minor != null && { v: s.minor, label: 'Flood stage', color: RIVER_META.minor.chip },
    s.action != null && s.action !== s.minor && { v: s.action, label: 'Action', color: RIVER_META.action.chip },
  ].filter(Boolean).sort((a, b) => b.v - a.v);
}

function crossSection(r) {
  const H = 292, DRAW = 408; // the rest is the label gutter
  const list = marks(r);
  const flood = r.stages.minor;
  const low = Math.min(r.now, ...r.obs.map(p => p.v), ...r.fcst.map(p => p.v));
  const high = Math.max(r.now, ...list.map(m => m.v));
  // The channel floor is drawn a little under the lowest recent level: gauge
  // zero is an arbitrary mark, not the riverbed.
  const base = low - (high - low) * 0.16;
  const y = v => 16 + (1 - (v - base) / (high - base)) * (H - 30);
  const bank = y(flood ?? high * 0.8 + base * 0.2);
  const top = y(high) - 6;
  // Water leaves the channel at flood stage and spreads over the bottomland.
  const ground = `M0 ${top} C12 ${top} 14 ${bank - 8} 40 ${bank - 6} L128 ${bank} C156 ${bank + 3} 158 ${H - 12} 184 ${H - 12}`
    + ` L230 ${H - 12} C256 ${H - 12} 258 ${bank + 3} 286 ${bank} L368 ${bank - 6} C394 ${bank - 8} 396 ${top} ${DRAW} ${top}`;
  const yNow = y(r.now);

  // Labels keep to their line where they can, and push apart where they can't.
  const GAP = 23;
  let prev = -Infinity;
  const placed = list.map(m => ({ ...m, y: y(m.v), ty: (prev = Math.max(y(m.v), prev + GAP, 12)) }));
  for (let i = placed.length - 1, limit = H - 10; i >= 0; i--, limit -= GAP) placed[i].ty = Math.min(placed[i].ty, limit);
  const lines = placed.map(m => `
    <path d="M0 ${m.y}H${DRAW}" stroke="${m.color}" stroke-width="1.6" stroke-dasharray="7 6" opacity=".7"/>
    <path d="M${DRAW} ${m.y}L${DRAW + 16} ${m.ty}" stroke="${m.color}" stroke-width="1.6" opacity=".7"/>
    <text x="${DRAW + 22}" y="${m.ty + 5}" fill="${m.color}" class="rv-mark">${m.label}</text>
    <text x="${W}" y="${m.ty + 5}" fill="${m.color}" class="rv-mark" text-anchor="end">${num(m.v)}</text>`).join('');

  const tree = (x, h) => {
    const by = bank - 2;
    return `<path d="M${x} ${by}v${-h * 0.4}" stroke="#7c5a3a" stroke-width="4"/><path d="M${x} ${by - h}L${x + h * 0.34} ${by - h * 0.28}H${x - h * 0.34}Z" fill="#3f7d4b"/>`;
  };
  // Room to flood stage, as a dimension arrow — only when there's room to draw it.
  const gap = flood != null && r.now < flood && yNow - bank > 62 ? `
    <path d="M207 ${bank + 5}V${yNow - 5}M201 ${bank + 13}l6-8 6 8M201 ${yNow - 13}l6 8 6-8" fill="none" stroke="#fff" stroke-width="2"/>
    <rect x="164" y="${(bank + yNow) / 2 - 15}" width="86" height="30" rx="7" fill="#101010" stroke="#3a3a3a"/>
    <text x="207" y="${(bank + yNow) / 2 + 6}" text-anchor="middle" class="rv-gap">${num(flood - r.now)} ft</text>` : '';
  return `
    <svg class="rv-section" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" fill="none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <clipPath id="rv-valley"><path d="${ground}V0H0Z"/></clipPath>
        <linearGradient id="rv-water" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#38bdf8"/><stop offset="1" stop-color="#0c4a78"/></linearGradient>
        <linearGradient id="rv-earth" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#5a4632"/><stop offset="1" stop-color="#2b2119"/></linearGradient>
      </defs>
      <path d="${ground}V${H}H0Z" fill="url(#rv-earth)"/>
      ${tree(62, 27)}${tree(84, 36)}${tree(106, 25)}${tree(322, 32)}${tree(346, 24)}
      <g clip-path="url(#rv-valley)">
        <rect x="0" y="${yNow}" width="${DRAW}" height="${H - yNow}" fill="url(#rv-water)" opacity=".92"/>
        <path d="M0 ${yNow}H${DRAW}" stroke="#e0f2fe" stroke-width="3"/>
      </g>
      <path d="${ground}" stroke="#8a6d4d" stroke-width="2.5"/>
      ${lines}${gap}
    </svg>`;
}

function trendGraph(r) {
  const H = 232, L = 46, B = 26, T = 20;
  const pts = [...r.obs, ...r.fcst];
  const t0 = pts[0].t, t1 = pts.at(-1).t;
  let lo = Math.min(...pts.map(p => p.v)), hi = Math.max(...pts.map(p => p.v));
  const { minor } = r.stages;
  const showFlood = minor != null && minor - hi < Math.max(4, (hi - lo) * 0.8); // only once it's in reach
  if (showFlood) hi = Math.max(hi, minor);
  const pad = Math.max(0, 3 - (hi - lo)) / 2 + (hi - lo) * 0.08; // a 3 ft minimum: a few inches isn't a cliff
  lo -= pad; hi += pad;
  const x = t => L + ((t - t0) / (t1 - t0)) * (W - L - 6);
  const y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const path = list => list.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join('');
  const floor = H - B;
  const last = r.obs.at(-1);
  const fc = r.fcst.length ? [last, ...r.fcst] : [];

  const step = [1, 2, 5, 10, 20].find(s => (hi - lo) / s <= 5) ?? 40;
  let grid = '';
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    grid += `<path d="M${L} ${y(v)}H${W - 6}" stroke="#fff" opacity=".09"/><text x="${L - 9}" y="${y(v) + 5}" text-anchor="end" class="rv-axis">${String(v).replace('-', '−')}</text>`;
  }
  // Day names sit at each local noon.
  const noons = [];
  for (let t = t0; t <= t1; t += 3_600_000) {
    const h = +new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' }).format(t);
    if (h === 12) noons.push(t);
  }
  const days = noons.filter(t => x(t) > L + 14 && x(t) < W - 22)
    .map(t => `<text x="${x(t)}" y="${H - 5}" text-anchor="middle" class="rv-axis">${dow.format(t)}</text>`).join('');
  const nx = x(last.t);
  return `
    <svg class="rv-trend" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" fill="none" xmlns="http://www.w3.org/2000/svg">
      ${grid}${days}
      ${showFlood ? `<path d="M${L} ${y(minor)}H${W - 6}" stroke="${RIVER_META.minor.color}" stroke-width="2" stroke-dasharray="7 6"/><text x="${L + 6}" y="${y(minor) - 6}" fill="${RIVER_META.minor.chip}" class="rv-mark">Flood stage</text>` : ''}
      <path d="${path(r.obs)}L${nx} ${floor}L${x(t0)} ${floor}Z" fill="#38bdf8" opacity=".16"/>
      <path d="${path(r.obs)}" stroke="#38bdf8" stroke-width="3" stroke-linejoin="round"/>
      ${fc.length ? `<path d="${path(fc)}" stroke="#fbbf24" stroke-width="3" stroke-dasharray="3 7" stroke-linecap="round" stroke-linejoin="round"/>` : ''}
      <path d="M${nx} ${T - 2}V${floor}" stroke="#fff" stroke-width="1.5" opacity=".55"/>
      <text x="${nx - 8}" y="13" text-anchor="end" class="rv-key" fill="#7dd3fc">Past week</text>
      ${fc.length ? `<text x="${nx + 8}" y="13" class="rv-key" fill="#fbbf24">Forecast</text>` : ''}
      <circle cx="${nx}" cy="${y(last.v)}" r="6" fill="#fff" stroke="#0c4a78" stroke-width="2"/>
    </svg>`;
}

export function riverPage(r) {
  const flood = r.stages.minor;
  const color = r.meta?.chip ?? '#7dd3fc';
  const pill = r.meta?.order >= RIVER_META.minor.order ? `${r.meta.label}`
    : flood != null ? `${num(flood - r.now)} ft below flood stage` : r.meta?.label ?? 'No flooding';
  const notes = [];
  if (r.recent && (!r.record || r.recent[1] !== r.record[1])) notes.push(`Highest since 2000: <b>${num(r.recent[0])} ft</b> in ${monthYear(r.recent[1])}`);
  if (r.record) notes.push(`Record: <b>${num(r.record[0])} ft</b> in ${monthYear(r.record[1])}`);
  if (r.now < 0) notes.push('A minus reading is normal here: gauge zero isn’t the riverbed');
  else if (r.meta?.order === RIVER_META.low_threshold.order) notes.push('NWS lists this gauge as low water right now');
  return `
    <div class="fc-head">
      <div class="fc-title">${icon('drop')} ${r.river} <span class="grad">${r.prep} ${r.place}</span></div>
      <div class="fc-sub">River Watch · NWS river gauge · ${clock.format(r.at)}</div>
    </div>
    <div class="alm-now">
      <div class="an-label">Level Now</div>
      <div class="an-read">
        <b style="color:${color}">${num(r.now)}<small>ft</small></b>
        <span class="an-pill" style="color:${color};background:${color}1f;border:1px solid ${color}66">${pill}</span>
      </div>
    </div>
    ${crossSection(r)}
    <div class="alm-sec">Where It’s Headed</div>
    ${r.headline ? `<div class="rv-head">${r.headline}</div>` : ''}
    ${trendGraph(r)}
    <div class="frost-tip rv-notes">${notes.map(n => `<span>${n}</span>`).join('')}</div>`;
}

// YouTube thumbnail + title for one part of the day: read the weather from
// the same sources the broadcast uses, pick a story (thumbnail/scenario.js),
// draw it (thumbnail/template.html via headless Chromium) and optionally set
// it on the live broadcast. arklatex-thumbnail.timer runs it at 5:30 AM,
// noon and 6 PM CT; each run describes the window it will air through.
//
//   node scripts/thumbnail.js                   the current window → thumbnail/out/
//   node scripts/thumbnail.js --part pm         a specific window: am | pm | night | day
//   node scripts/thumbnail.js --day tomorrow    preview tomorrow (morning unless --part)
//   node scripts/thumbnail.js --facts f.json    render hand-written facts (try a scenario)
//   node scripts/thumbnail.js --upload          also set it (and the title) on the live stream
//
// Env: CHROMIUM_PATH (else a known Chrome/Chromium path), YT_* for --upload.
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';
import { CITIES } from '../src/data/forecast.js';
import { summarizeOutlook } from '../src/utils/outlook-summary.js';
import { geometriesIntersect } from '../src/utils/geometry.js';
import { ICONS } from '../src/ui/icons.js';
import { pickScenario, titlePhrases } from '../thumbnail/scenario.js';
import { PARTS, autoPart, ctTime, regionWindow, tempsCard, tonightLows } from '../thumbnail/windows.js';
import { accessToken, liveVideoId, setThumbnail, setTitle, composeTitle } from '../thumbnail/youtube.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const THUMB = join(ROOT, 'thumbnail');
const ART_DIR = join(THUMB, 'backgrounds');
const MAX_BYTES = 2 * 1024 * 1024; // YouTube's thumbnail limit

const { values: args } = parseArgs({
  options: {
    day: { type: 'string', default: 'today' },
    part: { type: 'string', default: 'auto' },
    facts: { type: 'string' },
    out: { type: 'string', default: join(THUMB, 'out', 'thumbnail.jpg') },
    upload: { type: 'boolean', default: false },
  },
});

const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }); // YYYY-MM-DD
const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'long' });
const TIMEOUT = 30_000;

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/geo+json, application/json' }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

// A failed optional source shouldn't sink the thumbnail — log and carry on
// with what's left (the forecast itself is the only hard requirement).
async function optional(label, fn) {
  try { return await fn(); } catch (err) { console.warn(`[thumbnail] ${label}:`, err.message); return null; }
}

// One city's NWS hourly + daily forecast and raw grid. The hourly forecast is
// the one hard requirement; daily (severe wording) and grid (totals, gusts)
// only add detail.
async function cityData(city) {
  const { forecast, forecastHourly, forecastGridData } = (await getJson(`https://api.weather.gov/points/${city.lat},${city.lon}`)).properties;
  const [hourly, daily, grid] = await Promise.all([
    getJson(forecastHourly),
    optional(`${city.name} daily`, () => getJson(forecast)),
    optional(`${city.name} grid`, () => getJson(forecastGridData)),
  ]);
  return { name: city.name, hourly: hourly.properties.periods ?? [], daily: daily?.properties.periods ?? [], grid: grid?.properties ?? null };
}

async function gatherFacts(dayArg, partArg) {
  const geo = JSON.parse(await readFile(join(ROOT, 'public/geo/arklatex.json'), 'utf8'));
  const hull = { type: 'Polygon', coordinates: [geo.hull] };

  const today = dateFmt.format(new Date());
  const date = dayArg === 'tomorrow' ? dateFmt.format(new Date(Date.now() + 86_400_000)) : today;
  let part = partArg === 'auto' ? (date === today ? autoPart() : 'am') : partArg;
  if (!PARTS[part]) throw new Error(`--part must be am, pm, night, day or auto (got ${partArg})`);

  const results = await Promise.allSettled(CITIES.map(cityData));
  for (const r of results) if (r.status === 'rejected') console.warn('[thumbnail] city forecast:', r.reason.message);
  const cities = results.filter(r => r.status === 'fulfilled').map(r => r.value);
  if (cities.length < 4) throw new Error(`NWS forecasts unavailable (${cities.length} of ${CITIES.length} cities resolved)`);

  // The window, clipped to now — and if it has already passed (a manual
  // --part am at 1 PM), fall back to the rest of the day.
  const now = Date.now();
  const bounds = p => [Math.max(now, ctTime(date, PARTS[p].from)), ctTime(date, PARTS[p].to)];
  let [a, b] = bounds(part);
  let col = regionWindow(cities, a, b);
  if (!col && part !== 'day') {
    console.warn(`[thumbnail] the ${part} window has passed — using the rest of the day`);
    part = 'day';
    [a, b] = bounds(part);
    col = regionWindow(cities, a, b);
  }
  if (!col) throw new Error(`no hourly forecast left for ${date}; try --day tomorrow`);

  const dayN = Math.round((Date.parse(date) - Date.parse(today)) / 86_400_000) + 1;
  const spcDay = `day${dayN}`;
  const SPC = 'https://www.spc.noaa.gov/products/outlook';
  const spcSummary = hazard => optional(`SPC ${spcDay} ${hazard}`, async () =>
    summarizeOutlook(await getJson(`${SPC}/${spcDay}otlk_${hazard}.lyr.geojson`), hazard, hull));
  const [cat, torn, wind, hail] = await Promise.all(
    ['cat', ...(dayN <= 2 ? ['torn', 'wind', 'hail'] : [])].map(spcSummary));

  const ero = (await optional('WPC ERO', async () => {
    const data = await getJson(`https://www.wpc.ncep.noaa.gov/exper/eromap/geojson/Day${dayN}_Latest.geojson`);
    return Math.max(0, ...(data.features ?? [])
      .filter(f => f.geometry && f.properties?.dn >= 1 && geometriesIntersect(f.geometry, hull))
      .map(f => Number(f.properties.dn)));
  })) ?? 0;

  // Alerts in effect at any point in the window, inside the region.
  const alerts = (await optional('NWS alerts', async () => {
    const data = await getJson('https://api.weather.gov/alerts/active?status=actual&area=AR,LA,TX,OK');
    return (data.features ?? []).filter(f => {
      const p = f.properties;
      if (p.messageType === 'Cancel') return false;
      const from = Date.parse(p.onset ?? p.effective);
      const to = Date.parse(p.ends ?? p.expires);
      if (!(from < b && to > a)) return false;
      if ((p.geocode?.UGC ?? []).some(c => geo.zones[c])) return true;
      return f.geometry ? geometriesIntersect(f.geometry, hull) : false;
    }).map(f => f.properties.event);
  })) ?? [];

  return {
    date, name: dayFmt.format(ctTime(date, 12)), isToday: date === today, part,
    spc: { cat, torn, wind, hail },
    ero,
    alerts: [...new Set(alerts)],
    col,
    // The window through 6 AM (SPC's Day 1 end): whether storms are still in
    // the forecast once a morning line has already come through.
    ahead: regionWindow(cities, a, ctTime(date, 30)) ?? col,
    tonightLo: tonightLows(cities, date),
    temps: tempsCard(cities, date, part, now),
  };
}

// Art lookup: each scenario lists scenes best-first; a season-specific file
// (storms-spring.jpg) beats the generic one (storms.jpg). Then default.jpg,
// then any art at all — a missing scene still renders, and says which file
// to add.
async function pickArt(scenes, season) {
  const files = existsSync(ART_DIR) ? await readdir(ART_DIR) : [];
  const find = base => files.find(f => /\.(jpe?g|png|webp)$/i.test(f) && f.replace(/\.[^.]+$/, '') === base);
  for (const [i, scene] of scenes.entries()) {
    const hit = find(`${scene}-${season}`) ?? find(scene);
    if (hit) {
      if (i > 0) console.warn(`[thumbnail] no ${scenes[0]}-${season} / ${scenes[0]} art yet — using ${hit}`);
      return join(ART_DIR, hit);
    }
  }
  const any = find(`default-${season}`) ?? find('default') ?? files.find(f => /\.(jpe?g|png|webp)$/i.test(f));
  console.warn(`[thumbnail] no art for ${scenes.join('/')} — ${any ? `falling back to ${any}` : 'rendering without art'}`);
  return any ? join(ART_DIR, any) : null;
}

// An unreadable scene file (bad copy, half-written) falls back to default.jpg
// rather than failing the morning run.
async function artUri(path) {
  if (!path) return null;
  try {
    return await dataUri(path);
  } catch (err) {
    const fallback = join(ART_DIR, 'default.jpg');
    console.warn(`[thumbnail] can't read ${path} (${err.message}) — using default.jpg`);
    return path !== fallback && existsSync(fallback) ? dataUri(fallback) : null;
  }
}

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const dataUri = async (path, type) => `data:${type ?? MIME[extname(path).toLowerCase()]};base64,${(await readFile(path)).toString('base64')}`;

const STRIP = [
  { icon: 'radar', label: 'LIVE<br>RADAR', color: '#2ee86f' },
  { icon: 'partly-cloudy', label: 'FORECAST', color: '#ffc93c' },
  { icon: 'warning', label: 'WEATHER<br>ALERTS', color: '#ff4b3e' },
  { icon: 'storm', label: 'STORM<br>TRACKING', color: '#6fd0ff' },
  { icon: 'hot', label: 'TEMP<br>TRENDS', color: '#ff8a3c' },
];

function findChromium() {
  const candidates = [
    process.env.CHROMIUM_PATH,
    '/usr/bin/chromium', '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  const hit = candidates.find(p => p && existsSync(p));
  if (!hit) throw new Error('no Chromium found — set CHROMIUM_PATH');
  return hit;
}

async function render(scenario, artPath) {
  const data = {
    ...scenario,
    art: await artUri(artPath),
    strip: STRIP.map(s => ({ ...s, svg: ICONS[s.icon] })),
  };
  const html = (await readFile(join(THUMB, 'template.html'), 'utf8'))
    .replace('__MONTSERRAT__', await dataUri(join(THUMB, 'fonts/Montserrat-Italic.ttf'), 'font/ttf'))
    .replace('__MANROPE__', await dataUri(join(ROOT, 'public/fonts/manrope/Manrope-ExtraBold.woff2'), 'font/woff2'))
    .replace('__DATA__', () => JSON.stringify(data).replace(/</g, '\\u003c'));

  const browser = await chromium.launch({ executablePath: findChromium(), args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    page.on('pageerror', err => console.error('[thumbnail] page error:', err.message));
    await page.setContent(html, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 15_000 });
    for (const quality of [92, 85, 75]) {
      const jpeg = await page.screenshot({ type: 'jpeg', quality });
      if (jpeg.length <= MAX_BYTES) return jpeg;
    }
    throw new Error('thumbnail over 2 MB even at quality 75');
  } finally {
    await browser.close();
  }
}

// --facts takes bare facts or a previous run's sidecar ({ facts, scenario, art }).
const loaded = args.facts ? JSON.parse(await readFile(args.facts, 'utf8')) : null;
const facts = loaded ? loaded.facts ?? loaded : await gatherFacts(args.day, args.part);
const scenario = pickScenario(facts);
const artPath = await pickArt(scenario.art, scenario.season);
const jpeg = await render(scenario, artPath);

await mkdir(dirname(args.out), { recursive: true });
await writeFile(args.out, jpeg);
await writeFile(args.out.replace(/\.jpe?g$/i, '.json'), JSON.stringify({ facts, scenario, art: artPath }, null, 2));
console.log(`[thumbnail] ${facts.date} ${facts.part ?? 'day'} → ${scenario.key}: "${scenario.headline.join(' ')}" | ${scenario.details.join(' • ')} → ${args.out} (${Math.round(jpeg.length / 1024)} KB)`);

// Preview the title against the channel's current base title (or
// YT_BASE_TITLE) so a local run shows exactly what --upload would set.
const phrases = titlePhrases(scenario);
const PREVIEW_BASE = process.env.YT_BASE_TITLE || 'ArkLaTex Weather LIVE 24/7 | Radar, Alerts & Local Forecasts';
console.log(`[thumbnail] title: ${composeTitle(PREVIEW_BASE, phrases)}`);

if (args.upload) {
  const token = await accessToken();
  const videoId = await liveVideoId(token);
  // Independent steps: a failed title update still leaves today's thumbnail.
  let failed = false;
  try {
    await setThumbnail(token, videoId, jpeg);
    console.log(`[thumbnail] thumbnail set on https://youtu.be/${videoId}`);
  } catch (err) { failed = true; console.error('[thumbnail] thumbnail:', err.message); }
  try {
    const { title, changed } = await setTitle(token, videoId, phrases);
    console.log(`[thumbnail] title ${changed ? 'set' : 'unchanged'}: ${title}`);
  } catch (err) { failed = true; console.error('[thumbnail] title:', err.message); }
  if (failed) process.exitCode = 1;
}

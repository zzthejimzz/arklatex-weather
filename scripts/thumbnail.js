// Daily YouTube thumbnail: read the day's weather from the same sources the
// broadcast uses, pick a story (thumbnail/scenario.js), draw it
// (thumbnail/template.html via headless Chromium) and optionally set it on
// the live broadcast.
//
//   node scripts/thumbnail.js                   today's thumbnail → thumbnail/out/
//   node scripts/thumbnail.js --day tomorrow    preview tomorrow's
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
import { createCityForecasts, regionOutlook } from '../src/data/forecast.js';
import { summarizeOutlook } from '../src/utils/outlook-summary.js';
import { geometriesIntersect } from '../src/utils/geometry.js';
import { ICONS } from '../src/ui/icons.js';
import { pickScenario, titlePhrases } from '../thumbnail/scenario.js';
import { accessToken, liveVideoId, setThumbnail, setTitle, composeTitle } from '../thumbnail/youtube.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const THUMB = join(ROOT, 'thumbnail');
const ART_DIR = join(THUMB, 'backgrounds');
const MAX_BYTES = 2 * 1024 * 1024; // YouTube's thumbnail limit

const { values: args } = parseArgs({
  options: {
    day: { type: 'string', default: 'today' },
    facts: { type: 'string' },
    out: { type: 'string', default: join(THUMB, 'out', 'thumbnail.jpg') },
    upload: { type: 'boolean', default: false },
  },
});

const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }); // YYYY-MM-DD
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

async function gatherFacts(dayArg) {
  const geo = JSON.parse(await readFile(join(ROOT, 'public/geo/arklatex.json'), 'utf8'));
  const hull = { type: 'Polygon', coordinates: [geo.hull] };

  const fc = createCityForecasts();
  await fc.start();
  fc.stop();
  const cities = fc.get()?.cities;
  if (!cities) throw new Error('NWS forecasts unavailable (fewer than 4 cities resolved)');

  const today = dateFmt.format(new Date());
  const date = dayArg === 'tomorrow' ? dateFmt.format(new Date(Date.now() + 86_400_000)) : today;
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

  const outlook = regionOutlook(cities, { [spcDay]: cat });
  const col = outlook.cols.find(c => c.days[0]?.date === date);
  if (!col) throw new Error(`no daytime forecast for ${date} — today's has passed this late; try --day tomorrow`);

  // Alerts in effect at any point in the window (the daytime period through
  // the following night), inside the region.
  const winStart = col.days[0].start;
  const winEnd = col.days[0].end;
  const alerts = (await optional('NWS alerts', async () => {
    const data = await getJson('https://api.weather.gov/alerts/active?status=actual&area=AR,LA,TX,OK');
    return (data.features ?? []).filter(f => {
      const p = f.properties;
      if (p.messageType === 'Cancel') return false;
      const from = Date.parse(p.onset ?? p.effective);
      const to = Date.parse(p.ends ?? p.expires);
      if (!(from < winEnd && to > winStart)) return false;
      if ((p.geocode?.UGC ?? []).some(c => geo.zones[c])) return true;
      return f.geometry ? geometriesIntersect(f.geometry, hull) : false;
    }).map(f => f.properties.event);
  })) ?? [];

  return {
    date, name: col.name, isToday: date === today,
    spc: { cat, torn, wind, hail },
    ero,
    alerts: [...new Set(alerts)],
    col: { ...col, days: undefined, icon: undefined },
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
const facts = loaded ? loaded.facts ?? loaded : await gatherFacts(args.day);
const scenario = pickScenario(facts);
const artPath = await pickArt(scenario.art, scenario.season);
const jpeg = await render(scenario, artPath);

await mkdir(dirname(args.out), { recursive: true });
await writeFile(args.out, jpeg);
await writeFile(args.out.replace(/\.jpe?g$/i, '.json'), JSON.stringify({ facts, scenario, art: artPath }, null, 2));
console.log(`[thumbnail] ${facts.date} → ${scenario.key}: "${scenario.headline.join(' ')}" | ${scenario.details.join(' • ')} → ${args.out} (${Math.round(jpeg.length / 1024)} KB)`);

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

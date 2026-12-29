// Social-media graphic for weather-active days: renders social.html (the
// broadcast's map, SPC outlook and outlook card in a portrait frame) to PNGs
// for Instagram / Facebook / Snapchat. Starts its own Vite dev server for the
// SPC proxy, so nothing else needs to be running.
//
//   node scripts/social.js                      today's outlook, feed + story
//   node scripts/social.js --day 2              tomorrow (SPC Day 2); --day 3 too
//   node scripts/social.js --format story       one format only (feed | story)
//   node scripts/social.js --copy copy.json     override the auto copy:
//                                               { headline, summary, timing, kicker }
//
// Output: social/out/<date>-day<N>-<format>.png (1080×1350 feed,
// 1080×1920 story) and <date>-day<N>.json with the facts and copy used.
// Env: CHROMIUM_PATH (else a known Chrome/Chromium path).
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'social', 'out');
const FORMATS = { feed: { width: 720, height: 900 }, story: { width: 720, height: 1280 } };
const SCALE = 1.5; // 720 CSS px → 1080 px

const { values: args } = parseArgs({
  options: {
    day: { type: 'string', default: '1' },
    format: { type: 'string', default: 'both' },
    copy: { type: 'string' },
  },
});

const day = `day${args.day.replace(/^day/, '')}`;
if (!/^day[123]$/.test(day)) throw new Error(`--day must be 1, 2 or 3 (got ${args.day})`);
const formats = args.format === 'both' ? Object.keys(FORMATS) : [args.format];
if (!formats.every(f => FORMATS[f])) throw new Error(`--format must be feed, story or both (got ${args.format})`);
const copy = args.copy ? JSON.parse(await readFile(args.copy, 'utf8')) : {};

function findChromium() {
  const hit = [
    process.env.CHROMIUM_PATH,
    '/usr/bin/chromium', '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ].find(p => p && existsSync(p));
  if (!hit) throw new Error('no Chromium found — set CHROMIUM_PATH');
  return hit;
}

const server = await createServer({ root: ROOT, logLevel: 'error', server: { port: 0, strictPort: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ executablePath: findChromium() });

try {
  await mkdir(OUT, { recursive: true });
  let facts = null;
  for (const format of formats) {
    const page = await browser.newPage({ viewport: FORMATS[format], deviceScaleFactor: SCALE });
    page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.warn(`[social:${format}]`, m.text()); });
    page.on('pageerror', err => console.error(`[social:${format}] page error:`, err.message));
    await page.addInitScript(c => { window.SOCIAL_COPY = c; }, copy);
    await page.goto(`${base}social.html?day=${day}&format=${format}`);
    await page.waitForFunction(() => window.__socialReady || window.__socialError, null, { timeout: 90_000 });
    const err = await page.evaluate(() => window.__socialError);
    if (err) throw new Error(err);
    facts = await page.evaluate(() => window.__socialFacts);
    const date = facts.valid.slice(0, 10);
    const file = join(OUT, `${date}-${day}-${format}.png`);
    await page.screenshot({ path: file });
    console.log(`[social] ${file}`);
    await page.close();
  }
  const sidecar = join(OUT, `${facts.valid.slice(0, 10)}-${day}.json`);
  await writeFile(sidecar, JSON.stringify(facts, null, 2));
  console.log(`[social] ${facts.risk ?? 'no'} risk · "${facts.copy.headline}" · ${facts.copy.timing ?? 'no storm window'} → ${sidecar}`);
} finally {
  await browser.close();
  await server.close();
}

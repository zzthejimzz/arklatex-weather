// Production static server + SPC proxy. No dependencies — plain node:http.
//
// Serves the built dist/ directory and implements the same /proxy.php?url=
// contract the Website's Apache host provides (spc-api.js calls it in prod
// builds), so the client code runs unchanged. Whitelist-only, 5-minute
// in-memory cache, because SPC/WPC/NWPS publish no CORS headers.
//
// Run: node deploy/serve.js [port]   (systemd: arklatex-serve.service)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.argv[2]) || 8080;
const DIST = join(fileURLToPath(import.meta.url), '../../dist');

// Current track title, written by mpv (deploy/nowplaying.lua) on the streaming
// box and surfaced to the banner widget. Keep this path in sync with
// NOWPLAYING_FILE in deploy/stream.sh.
const NOWPLAYING_FILE = process.env.NOWPLAYING_FILE || '/var/lib/arklatex/music/.nowplaying';

const ALLOWED_HOSTS = new Set(['www.spc.noaa.gov', 'www.wpc.ncep.noaa.gov', 'api.water.noaa.gov', 'www.pollen.com', 'www.ndbc.noaa.gov']);

// Pollen.com's keyless API 403s without a pollen.com Referer + browser
// User-Agent pair — attach them for that host only.
const HOST_HEADERS = {
  'www.pollen.com': {
    referer: 'https://www.pollen.com/',
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  },
};
// Last data-freshness report from the broadcast page (health.js startBeacon).
// In memory only — deploy/data-watchdog.sh reads it back via GET /beacon and
// holds off while serve_uptime_s is too short for a report to have arrived.
const startedAt = Date.now();
let beacon = null; // { at, alertsAgeMs }

const PROXY_TTL_MS = 5 * 60 * 1000;
const proxyCache = new Map(); // url → { at, status, type, body }

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.geojson': 'application/geo+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
};

async function handleProxy(req, res, target) {
  let url;
  try {
    url = new URL(target);
  } catch {
    res.writeHead(400).end('bad url');
    return;
  }
  if (url.protocol !== 'https:' || !ALLOWED_HOSTS.has(url.hostname)) {
    res.writeHead(403).end('host not allowed');
    return;
  }

  const hit = proxyCache.get(target);
  if (hit && Date.now() - hit.at < PROXY_TTL_MS) {
    res.writeHead(hit.status, { 'content-type': hit.type }).end(hit.body);
    return;
  }

  try {
    // identity: WPC's server sometimes pairs a fresh geojson with a stale
    // EMPTY gzip variant (200, zero bytes) — asking for gzip gets nothing.
    const upstream = await fetch(target, {
      headers: { 'accept-encoding': 'identity', ...(HOST_HEADERS[url.hostname] ?? {}) },
      signal: AbortSignal.timeout(15000),
    });
    const body = Buffer.from(await upstream.arrayBuffer());
    const type = upstream.headers.get('content-type') || 'application/octet-stream';
    // Cache misses too (404 during SPC product transitions) — retrying every
    // page poll would hammer SPC for nothing.
    proxyCache.set(target, { at: Date.now(), status: upstream.status, type, body });
    res.writeHead(upstream.status, { 'content-type': type }).end(body);
  } catch (err) {
    console.error('[proxy]', target, err.message);
    res.writeHead(502).end('upstream error');
  }
}

const server = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');

  if (u.pathname === '/proxy.php') {
    return handleProxy(req, res, u.searchParams.get('url') || '');
  }

  if (u.pathname === '/beacon') {
    if (req.method === 'POST') {
      let raw = '';
      req.on('data', c => { if (raw.length < 1024) raw += c; });
      req.on('end', () => {
        let ms = NaN;
        try { ms = Number(JSON.parse(raw).alertsAgeMs); } catch { /* junk body */ }
        if (Number.isFinite(ms)) beacon = { at: Date.now(), alertsAgeMs: ms };
        res.writeHead(204).end();
      });
      req.on('error', () => res.writeHead(400).end());
      return;
    }
    // Plain key=value lines so the bash watchdog can parse them; -1 = no
    // report yet. Alerts age is extrapolated past the last report.
    const now = Date.now();
    const s = ms => Math.round(ms / 1000);
    res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end([
      `serve_uptime_s=${s(now - startedAt)}`,
      `beacon_age_s=${beacon ? s(now - beacon.at) : -1}`,
      `alerts_age_s=${beacon ? s(beacon.alertsAgeMs + now - beacon.at) : -1}`,
    ].join('\n') + '\n');
    return;
  }

  if (u.pathname === '/nowplaying') {
    try {
      const t = await readFile(NOWPLAYING_FILE, 'utf8');
      res.writeHead(200, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
      }).end(t.trim());
    } catch {
      res.writeHead(204).end(); // no file yet (e.g. dev) — widget stays idle
    }
    return;
  }

  let path = normalize(u.pathname).replace(/^([/\\])+/, '');
  if (path === '' || path === '.') path = 'index.html';
  const file = join(DIST, path);
  if (!file.startsWith(DIST)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const body = await readFile(file);
    res
      .writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' })
      .end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[serve] dist on http://127.0.0.1:${PORT} (SPC proxy at /proxy.php)`);
});

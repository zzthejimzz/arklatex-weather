// YouTube Data API v3: swap the stored refresh token for an access token,
// find the channel's live broadcast, set its thumbnail. Credentials come from
// /etc/arklatex.env (scripts/youtube-auth.js mints the refresh token once).
//
// Quota per run: liveBroadcasts.list 1 + thumbnails.set 50 + videos.list 1 +
// videos.update 50 = 102 of the default 10,000/day.

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/youtube/v3';
const UPLOAD = 'https://www.googleapis.com/upload/youtube/v3';
export const SCOPE = 'https://www.googleapis.com/auth/youtube';

function env(name) {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set (see thumbnail/README.md)`);
  return v;
}

async function json(res, what) {
  const body = await res.text();
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status} ${body.slice(0, 400)}`);
  return JSON.parse(body);
}

export async function accessToken() {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: env('YT_CLIENT_ID'),
      client_secret: env('YT_CLIENT_SECRET'),
      refresh_token: env('YT_REFRESH_TOKEN'),
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(20_000),
  });
  return (await json(res, 'token refresh')).access_token;
}

// The video id changes whenever YouTube spins up a new broadcast (a cold
// restart after a "Preparing stream" orphan can do that), so look it up every
// run. YT_VIDEO_ID pins it instead, for a scheduled/premiere video or testing.
export async function liveVideoId(token) {
  if (process.env.YT_VIDEO_ID) return process.env.YT_VIDEO_ID;
  const url = `${API}/liveBroadcasts?part=id,snippet&broadcastStatus=active&broadcastType=all&maxResults=5`;
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
  const items = (await json(res, 'liveBroadcasts.list')).items ?? [];
  if (!items.length) throw new Error('no active live broadcast on the channel');
  return items[0].id;
}

// ── Title: "🔴 <weather> | <channel's own title>" ─────────────────────────
// The channel's own title is whatever follows a previous weather prefix (or
// the whole title when there's none — a fresh broadcast starts from the
// stream's default title). Stateless, so a lost state file or a new video id
// can never stack prefixes. Only caveat: the base title itself must not start
// with 🔴. YT_BASE_TITLE pins the base instead.
const TITLE_MAX = 100;
const PREFIX_RE = /^🔴 [^|]*\| /u;

export function baseTitle(current) {
  return process.env.YT_BASE_TITLE || current.replace(PREFIX_RE, '');
}

// First phrase (longest first) whose full title fits; a base that already
// fills the limit gets no prefix rather than a truncated one. Measured in
// UTF-16 units (🔴 = 2) — the stricter count, so YouTube can't reject it.
export function composeTitle(base, phrases) {
  for (const p of phrases) {
    const t = `🔴 ${p} | ${base}`;
    if (t.length <= TITLE_MAX) return t;
  }
  return base;
}

// videos.update replaces the whole snippet — anything not sent (description,
// tags) is wiped — so read it first and send every writable field back.
export async function setTitle(token, videoId, phrases) {
  const auth = { authorization: `Bearer ${token}` };
  const res = await fetch(`${API}/videos?part=snippet&id=${encodeURIComponent(videoId)}`, { headers: auth, signal: AbortSignal.timeout(20_000) });
  const snippet = (await json(res, 'videos.list')).items?.[0]?.snippet;
  if (!snippet) throw new Error(`video ${videoId} not found`);

  const title = composeTitle(baseTitle(snippet.title), phrases);
  if (title === snippet.title) return { title, changed: false };
  const { description, categoryId, tags, defaultLanguage, defaultAudioLanguage } = snippet;
  const put = await fetch(`${API}/videos?part=snippet`, {
    method: 'PUT',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ id: videoId, snippet: { title, description, categoryId, tags, defaultLanguage, defaultAudioLanguage } }),
    signal: AbortSignal.timeout(20_000),
  });
  await json(put, 'videos.update');
  return { title, changed: true };
}

export async function setThumbnail(token, videoId, jpeg) {
  const res = await fetch(`${UPLOAD}/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'image/jpeg' },
    body: jpeg,
    signal: AbortSignal.timeout(60_000),
  });
  return json(res, 'thumbnails.set');
}

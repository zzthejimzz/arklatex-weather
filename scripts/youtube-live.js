// Ask YouTube's API what the 24/7 broadcast is doing, and create one if it's
// missing. Used by deploy/yt-live-watchdog.sh.
//
//   node --env-file=/etc/arklatex.env scripts/youtube-live.js status
//   node --env-file=/etc/arklatex.env scripts/youtube-live.js create
//
// Prints "<state> <ingest> <broadcast id or ->":
//   live      a broadcast is on air
//   starting  YouTube is mid-transition; leave it alone
//   waiting   an auto-start broadcast is bound to our key but hasn't started
//             (auto-start only fires when video *begins* arriving)
//   manual    one is bound without auto-start, i.e. someone set it up by hand
//   missing   nothing for the video to go to (2026-12-29: YouTube ended the
//             broadcast at a VPS reboot and never made another)
// ingest is the stream key's own streamStatus: active = video is arriving.
import { pathToFileURL } from 'node:url';
import { accessToken, baseTitle } from '../thumbnail/youtube.js';

const API = 'https://www.googleapis.com/youtube/v3';
const PARTS = 'id,snippet,status,contentDetails';

function client(token) {
  return async (method, path, params, body) => {
    const res = await fetch(`${API}/${path}?${new URLSearchParams(params)}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : {};
  };
}

const list = async (api, params) =>
  (await api('GET', 'liveBroadcasts', { part: PARTS, broadcastType: 'all', maxResults: '50', ...params })).items ?? [];

// The stream resource our ffmpeg pushes to, matched on the key itself.
async function ourStream(api) {
  const items = (await api('GET', 'liveStreams', { part: 'id,cdn,status', mine: 'true', maxResults: '50' })).items ?? [];
  const s = items.find((x) => x.cdn?.ingestionInfo?.streamName === process.env.YOUTUBE_STREAM_KEY);
  if (!s) throw new Error('no YouTube stream matches YOUTUBE_STREAM_KEY');
  return s;
}

export async function status(api) {
  const [stream, active, upcoming] = await Promise.all([
    ourStream(api), list(api, { broadcastStatus: 'active' }), list(api, { broadcastStatus: 'upcoming' }),
  ]);
  const mine = [...active, ...upcoming].filter((b) => b.contentDetails?.boundStreamId === stream.id);
  const is = (...s) => mine.find((b) => s.includes(b.status.lifeCycleStatus));
  const pending = mine.filter((b) => ['created', 'ready'].includes(b.status.lifeCycleStatus));
  const auto = pending.find((b) => b.contentDetails.enableAutoStart);
  const [state, b] =
    is('live') ? ['live', is('live')]
    : is('liveStarting', 'testStarting', 'testing') ? ['starting', is('liveStarting', 'testStarting', 'testing')]
    : auto ? ['waiting', auto]
    : pending.length ? ['manual', pending[0]]
    : ['missing', null];
  return { state, ingest: stream.status.streamStatus, id: b?.id ?? '-', streamId: stream.id };
}

// New public broadcast modelled on the most recent one, bound to our key.
// Re-checks first, so it can't add a second if YouTube has just made its own.
export async function create(api) {
  const now = await status(api);
  if (now.state !== 'missing') return now;

  const past = (await list(api, { mine: 'true' }))
    .filter((b) => b.contentDetails?.boundStreamId === now.streamId && b.snippet.actualStartTime)
    .sort((a, b) => b.snippet.actualStartTime.localeCompare(a.snippet.actualStartTime))[0];
  if (!past) throw new Error('no previous broadcast to copy settings from');

  const c = past.contentDetails;
  const contentDetails = { enableAutoStart: true, enableAutoStop: true, monitorStream: { enableMonitorStream: false } };
  for (const k of ['enableDvr', 'enableEmbed', 'recordFromStart', 'closedCaptionsType', 'latencyPreference', 'projection']) {
    if (c[k] !== undefined) contentDetails[k] = c[k];
  }
  const made = await api('POST', 'liveBroadcasts', { part: PARTS }, {
    snippet: {
      title: baseTitle(past.snippet.title),
      description: past.snippet.description,
      scheduledStartTime: new Date(Date.now() + 30_000).toISOString(),
    },
    status: { privacyStatus: 'public', selfDeclaredMadeForKids: false },
    contentDetails,
  });
  try {
    await api('POST', 'liveBroadcasts/bind', { part: 'id,contentDetails', id: made.id, streamId: now.streamId });
  } catch (err) {
    // Unbound, it would sit on the channel as a dead "upcoming" video.
    await api('DELETE', 'liveBroadcasts', { id: made.id }).catch(() => {});
    throw err;
  }
  return { ...now, state: 'waiting', id: made.id };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = { status, create }[process.argv[2]];
  if (!run) {
    console.error('usage: youtube-live.js status|create');
    process.exit(2);
  }
  try {
    const r = await run(client(await accessToken()));
    console.log(`${r.state} ${r.ingest} ${r.id}`);
  } catch (err) {
    console.error(`youtube-live: ${err.message}`);
    process.exitCode = 1;
  }
}

// node --test tests/youtube-live.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { status, create } from '../scripts/youtube-live.js';

process.env.YOUTUBE_STREAM_KEY = 'key';
delete process.env.YT_BASE_TITLE;

const bc = (id, life, { stream = 's1', auto = true, start = '2026-12-03T00:00:00Z', title = 'Base' } = {}) => ({
  id, status: { lifeCycleStatus: life }, snippet: { title, description: 'desc', actualStartTime: start },
  contentDetails: { boundStreamId: stream, enableAutoStart: auto, enableDvr: false },
});

function fake({ active = [], upcoming = [], past = [], bindFails = false } = {}) {
  const calls = [];
  const api = async (method, path, params, body) => {
    calls.push({ method, path, params, body });
    if (path === 'liveStreams') return { items: [
      { id: 's0', cdn: { ingestionInfo: { streamName: 'other' } }, status: { streamStatus: 'inactive' } },
      { id: 's1', cdn: { ingestionInfo: { streamName: 'key' } }, status: { streamStatus: 'active' } }] };
    if (path === 'liveBroadcasts/bind') { if (bindFails) throw new Error('bind'); return {}; }
    if (method === 'POST') return { id: 'new' };
    if (method === 'DELETE') return {};
    return { items: params.mine ? past : params.broadcastStatus === 'active' ? active : upcoming };
  };
  return { api, writes: () => calls.filter((c) => c.method !== 'GET') };
}

test('states', async () => {
  const state = async (o) => (await status(fake(o).api)).state;
  assert.equal(await state({ active: [bc('a', 'live')], upcoming: [bc('b', 'ready')] }), 'live');
  assert.equal(await state({ active: [bc('a', 'liveStarting')] }), 'starting');
  assert.equal(await state({ upcoming: [bc('a', 'ready')] }), 'waiting');
  assert.equal(await state({ upcoming: [bc('a', 'ready', { auto: false })] }), 'manual');
  assert.equal(await state({ upcoming: [bc('a', 'ready', { stream: 's0' })] }), 'missing');
  assert.equal(await state({}), 'missing');
});

test('create copies the newest broadcast, strips the weather prefix, binds', async () => {
  const f = fake({ past: [bc('old', 'complete', { start: '2026-01-01T00:00:00Z', title: 'Old' }), bc('last', 'complete', { title: '🔴 Freezing Start | Base | Radar' })] });
  assert.deepEqual(await create(f.api), { state: 'waiting', ingest: 'active', id: 'new', streamId: 's1' });
  const [ins, bind, ...rest] = f.writes();
  assert.equal(rest.length, 0);
  assert.equal(ins.body.snippet.title, 'Base | Radar');
  assert.equal(ins.body.snippet.description, 'desc');
  assert.equal(ins.body.status.privacyStatus, 'public');
  assert.equal(ins.body.contentDetails.enableAutoStart, true);
  assert.deepEqual([bind.params.id, bind.params.streamId], ['new', 's1']);
});

test('create writes nothing when a broadcast already exists', async () => {
  for (const o of [{ active: [bc('a', 'live')] }, { upcoming: [bc('a', 'ready')] }]) {
    const f = fake(o);
    await create(f.api);
    assert.equal(f.writes().length, 0);
  }
});

test('failed bind deletes only the broadcast it just made', async () => {
  const f = fake({ past: [bc('last', 'complete')], bindFails: true });
  await assert.rejects(create(f.api), /bind/);
  assert.deepEqual(f.writes().at(-1), { method: 'DELETE', path: 'liveBroadcasts', params: { id: 'new' }, body: undefined });
});

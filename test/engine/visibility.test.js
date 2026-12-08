import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPublicChannel, canMemberSee, FAIL_LONG_MS, FAIL_SHORT_MS } from '../../engine/visibility.js';

const SID = 's1';

function rig({ channels = [{ id: 'c1', name: 'general' }], permissions = () => [], member = { id: 'u1', roles: [] } } = {}) {
  let t = 1_000_000;
  const calls = { channels: 0, permissions: 0, member: 0, direct: 0 };
  const started = [];
  const engine = {
    scheduler: { now: () => t },
    cache: { channels: async () => { calls.channels++; started.push('channels'); await null; return channels; } },
    perms: {
      member: async () => { calls.member++; started.push('member'); return member; },
      server: async () => ({ id: SID, owner_id: 'owner' }),
      permsOf: async () => ({}),
    },
    bot: {
      channelPermissions: async (cid) => { calls.permissions++; started.push('permissions'); return permissions(cid, calls.permissions); },
    },
  };
  return { engine, calls, started, advance(ms) { t += ms; } };
}

const err = (status, message = 'nope') => Object.assign(new Error(message), { status });

test('a refused permissions lookup is remembered instead of asked again on every message', async () => {
  const r = rig({ permissions: () => { throw err(403, 'Missing permission'); } });
  for (let i = 0; i < 5; i++) assert.equal(await isPublicChannel(r.engine, SID, 'c1'), false);
  assert.equal(r.calls.permissions, 1);
  r.advance(FAIL_LONG_MS - 1000);
  assert.equal(await isPublicChannel(r.engine, SID, 'c1'), false);
  assert.equal(r.calls.permissions, 1, 'still remembered just before five minutes');
  r.advance(2000);
  assert.equal(await isPublicChannel(r.engine, SID, 'c1'), false);
  assert.equal(r.calls.permissions, 2, 'asked again after five minutes');
  assert.equal(FAIL_LONG_MS, 5 * 60_000);
});

test('a passing hiccup is only remembered briefly', async () => {
  const r = rig({ permissions: (cid, n) => { if (n === 1) throw err(503, 'busy'); return []; } });
  assert.equal(await isPublicChannel(r.engine, SID, 'c1'), false);
  assert.equal(await isPublicChannel(r.engine, SID, 'c1'), false);
  assert.equal(r.calls.permissions, 1);
  r.advance(FAIL_SHORT_MS + 1);
  assert.equal(await isPublicChannel(r.engine, SID, 'c1'), true);
  assert.equal(r.calls.permissions, 2);
});

test('a failure never makes a channel look public or visible', async () => {
  const r = rig({ channels: [{ id: 'c1', name: 'secret' }], permissions: () => { throw err(403); } });
  assert.equal(await isPublicChannel(r.engine, SID, 'c1'), false);
  assert.equal(await canMemberSee(r.engine, SID, 'u1', 'c1'), false);
  assert.equal(await canMemberSee(r.engine, SID, 'u1', 'c1'), false);
  assert.equal(r.calls.permissions, 1, 'the refused answer is shared by both checks');
});

test('the channel list and the permissions are asked for together', async () => {
  const r = rig({ permissions: () => [{ role_id: null, deny: ['view_channel'] }] });
  const pending = isPublicChannel(r.engine, SID, 'c1');
  await new Promise((res) => setImmediate(res));
  assert.deepEqual(r.started.slice(0, 2).sort(), ['channels', 'permissions']);
  assert.equal(await pending, false, 'an @everyone deny still hides the channel');
  assert.equal(await isPublicChannel(r.engine, SID, 'c2'), false, 'an unknown channel is never public');
});

test('checks that run at the same time share one lookup, and good answers still work', async () => {
  const r = rig();
  const answers = await Promise.all([isPublicChannel(r.engine, SID, 'c1'), isPublicChannel(r.engine, SID, 'c1'), canMemberSee(r.engine, SID, 'u1', 'c1')]);
  assert.deepEqual(answers, [true, true, true]);
  assert.equal(r.calls.permissions, 1);
  assert.equal(r.calls.member, 1);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyCall, createSelfActions } from '../../engine/self-actions.js';
import { createHarness, IDS } from '../harness.js';

const S = IDS.server;
const U = IDS.member;
const R = IDS.roles.gamer;

test('classifyCall knows every call that changes members, roles, channels and invites', () => {
  const c = (m, p, b) => classifyCall(m, p, b);
  assert.deepEqual(c('POST', '/servers/s1/bans', { user_id: 'u1' }), { kind: 'ban', serverId: 's1', targetId: 'u1', roleId: null });
  assert.deepEqual(c('DELETE', '/servers/s1/bans/u1'), { kind: 'unban', serverId: 's1', targetId: 'u1', roleId: null });
  assert.equal(c('POST', '/servers/s1/kick', { user_id: 'u1' }).kind, 'kick');
  assert.equal(c('POST', '/servers/s1/timeouts', { user_id: 'u1', minutes: 5 }).targetId, 'u1');
  assert.deepEqual(c('PUT', '/servers/s1/members/u1/roles/r1'), { kind: 'role_add', serverId: 's1', targetId: 'u1', roleId: 'r1' });
  assert.deepEqual(c('DELETE', '/servers/s1/members/u1/roles/r1'), { kind: 'role_remove', serverId: 's1', targetId: 'u1', roleId: 'r1' });
  assert.equal(c('PATCH', '/servers/s1/members/u1', { nickname: 'x' }).kind, 'nick');
  assert.equal(c('POST', '/servers/s1/roles', { name: 'x' }).kind, 'role_create');
  assert.deepEqual(c('PATCH', '/servers/s1/roles/everyone', {}), { kind: 'role_update', serverId: 's1', targetId: 'everyone', roleId: 'everyone' });
  assert.equal(c('DELETE', '/servers/s1/roles/r1').roleId, 'r1');
  assert.equal(c('POST', '/servers/s1/channels', { name: 'x' }).kind, 'channel_create');
  assert.deepEqual(c('PATCH', '/channels/c1', {}), { kind: 'channel_update', serverId: null, targetId: 'c1', roleId: null });
  assert.equal(c('DELETE', '/channels/c1').kind, 'channel_delete');
  assert.equal(c('POST', '/servers/s1/invites').kind, 'invite_create');
  assert.equal(c('DELETE', '/servers/s1/invites/ab%20c').targetId, 'ab c');
  assert.equal(c('GET', '/servers/s1/bans'), null);
  assert.equal(c('POST', '/channels/c1/messages', { content: 'x' }), null);
  assert.equal(c('DELETE', '/channels/c1/messages/m1'), null);
  assert.equal(c('GET', '/servers/s1/members?limit=200'), null);
  assert.equal(c('post', '/servers/s1/kick?x=1', { user_id: 'u2' }).targetId, 'u2');
});

test('recent matches kind, server, target and role within the window', () => {
  let t = 0;
  const sa = createSelfActions({ now: () => t });
  const tok = sa.note({ kind: 'role_remove', serverId: 's1', targetId: 'u1', roleId: 'r1' });
  sa.resolve(tok, {});
  assert.equal(sa.recent('s1', 'role_remove', { targetId: 'u1', roleId: 'r1' }), true);
  assert.equal(sa.recent('s1', 'role_remove'), true);
  assert.equal(sa.recent('s1', 'role_remove', { roleId: 'r2' }), false);
  assert.equal(sa.recent('s1', 'role_remove', { targetId: 'u2' }), false);
  assert.equal(sa.recent('s2', 'role_remove'), false);
  assert.equal(sa.recent('s1', 'role_add'), false);
  const ch = sa.note({ kind: 'channel_delete', targetId: 'c1' });
  sa.resolve(ch, {});
  assert.equal(sa.recent('s9', 'channel_delete', { targetId: 'c1' }), true, 'a channel call has no server, so any server matches');
  t = 121_000;
  assert.equal(sa.recent('s1', 'role_remove', { targetId: 'u1' }), false, 'older than two minutes');
  assert.equal(sa.recent('s1', 'role_remove', { targetId: 'u1', withinMs: 200_000 }), true);
});

test('a create still waiting for its answer matches any target, then only its own', () => {
  const sa = createSelfActions();
  const tok = sa.note({ kind: 'role_create', serverId: 's1' });
  assert.equal(sa.recent('s1', 'role_create', { targetId: 'new-role' }), true);
  sa.resolve(tok, { targetId: 'r7' });
  assert.equal(sa.recent('s1', 'role_create', { targetId: 'new-role' }), false);
  assert.equal(sa.recent('s1', 'role_create', { targetId: 'r7' }), true);
  assert.equal(sa.recent('s1', 'role_create', { roleId: 'r7' }), true);
  sa.drop(tok);
  assert.equal(sa.recent('s1', 'role_create'), false);
});

test('old entries are pruned and the size is capped', () => {
  let t = 0;
  const sa = createSelfActions({ now: () => t, ttlMs: 1000, max: 3 });
  for (let i = 0; i < 5; i++) sa.note({ kind: 'kick', serverId: 's1', targetId: `u${i}` });
  assert.equal(sa.size, 3);
  t = 5000;
  sa.note({ kind: 'kick', serverId: 's1', targetId: 'late' });
  assert.equal(sa.size, 1);
});

test('install notes calls before they finish, resolves creates and drops failures', async () => {
  const sa = createSelfActions();
  let release;
  const seen = [];
  const bot = {
    async api(method, path, body) {
      seen.push(this === bot);
      if (path === '/servers/s1/roles') {
        assert.equal(sa.recent('s1', 'role_create', { targetId: 'r5' }), true, 'noted before the answer came back');
        await new Promise((r) => { release = r; setImmediate(r); });
        return { role: { id: 'r5', name: body.name } };
      }
      if (path === '/servers/s1/kick') throw Object.assign(new Error('Missing permission'), { status: 403 });
      if (path === '/servers/s1/invites') return { invite: { code: 'abc' } };
      if (path === '/servers/s1/channels') return { channel: { id: 'c5' } };
      return { ok: true };
    },
  };
  sa.install(bot);
  sa.install(bot);
  assert.equal(bot.api.yaposSelfActions, true);
  await bot.api('POST', '/servers/s1/roles', { name: 'New' });
  assert.equal(typeof release, 'function');
  assert.equal(sa.recent('s1', 'role_create', { targetId: 'r5' }), true);
  assert.equal(sa.recent('s1', 'role_create', { targetId: 'other' }), false);
  await assert.rejects(bot.api('POST', '/servers/s1/kick', { user_id: 'u1' }), /Missing permission/);
  assert.equal(sa.recent('s1', 'kick', { targetId: 'u1' }), false, 'a failed call is forgotten');
  await bot.api('POST', '/servers/s1/invites');
  assert.equal(sa.recent('s1', 'invite_create', { targetId: 'abc' }), true);
  await bot.api('POST', '/servers/s1/channels', { name: 'x' });
  assert.equal(sa.recent('s1', 'channel_create', { targetId: 'c5' }), true);
  await bot.api('GET', '/servers/s1/bans');
  assert.ok(seen.every(Boolean), 'the original api keeps its this');
});

test('the engine installs it first, so every SDK helper and engine call is seen', async () => {
  const h = await createHarness({ apps: ['mod'] });
  assert.ok(h.engine.selfActions);
  await h.bot.addRole(S, U, R);
  assert.equal(h.engine.selfActions.recent(S, 'role_add', { targetId: U, roleId: R }), true);
  await h.bot.removeRole(S, U, R);
  assert.equal(h.engine.selfActions.recent(S, 'role_remove', { targetId: U, roleId: R }), true);
  await h.bot.api('PUT', '/commands', { commands: [{ name: 'ban', description: 'Ban' }], interactions: true });
  await h.slash('ban', `<@${IDS.member2}> spam`, { user: IDS.admin });
  assert.equal(h.engine.selfActions.recent(S, 'ban', { targetId: IDS.member2 }), true);
  assert.equal(h.engine.selfActions.recent(S, 'ban', { targetId: U }), false);
});

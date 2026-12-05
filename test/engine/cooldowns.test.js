import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_COOLDOWNS, cooldownFor, createCooldowns } from '../../engine/cooldowns.js';
import { createHarness, IDS } from '../harness.js';

const G = IDS.channels.general;
const slowDown = (h, list) => list.filter((a) => /Slow down/.test(h.textOf(a)));

test('default cooldowns cover the heavy card commands', () => {
  assert.deepEqual({ ...DEFAULT_COOLDOWNS }, { profile: 5, rank: 3, leaderboard: 5, wrapped: 10, balance: 3, achievements: 3, quests: 3 });
  assert.equal(Object.isFrozen(DEFAULT_COOLDOWNS), true);
  assert.equal(cooldownFor('profile'), 5);
  assert.equal(cooldownFor('PROFILE'), 5);
  assert.equal(cooldownFor('menu'), 0);
  assert.equal(cooldownFor('toString'), 0);
  assert.equal(cooldownFor('menu', { cooldown: 7 }), 7);
  assert.equal(cooldownFor('profile', { cooldown: 0 }), 0, 'a command can turn its default off');
  assert.equal(cooldownFor('profile', { cooldown: 4000 }), 5, 'over an hour is ignored');
  assert.equal(cooldownFor('profile', { cooldown: -1 }), 5);
  assert.equal(cooldownFor('profile', { cooldown: '9' }), 5);
});

test('check sets the cooldown on a pass and warns once per window', () => {
  let t = 0;
  const cd = createCooldowns({ now: () => t });
  assert.deepEqual(cd.check('s1', 'u1', 'rank', 3), { ok: true });
  assert.deepEqual(cd.check('s1', 'u1', 'rank', 3), { ok: false, waitMs: 3000, warned: false });
  t = 1000;
  assert.deepEqual(cd.check('s1', 'u1', 'rank', 3), { ok: false, waitMs: 2000, warned: true });
  assert.deepEqual(cd.check('s1', 'u2', 'rank', 3), { ok: true }, 'per person');
  assert.deepEqual(cd.check('s2', 'u1', 'rank', 3), { ok: true }, 'per server');
  assert.deepEqual(cd.check(null, 'u1', 'rank', 3), { ok: true }, 'DMs have their own');
  assert.deepEqual(cd.check('s1', 'u1', 'profile', 3), { ok: true }, 'per command');
  t = 3000;
  assert.deepEqual(cd.check('s1', 'u1', 'rank', 3), { ok: true });
  assert.deepEqual(cd.check('s1', 'u1', 'rank', 3), { ok: false, waitMs: 3000, warned: false }, 'a new window warns again');
  assert.deepEqual(cd.check('s1', 'u1', 'menu', 0), { ok: true });
  assert.deepEqual(cd.check('s1', 'u1', 'menu', 0), { ok: true });
  assert.deepEqual(cd.check('s1', null, 'rank', 3), { ok: true });
});

test('expired entries are pruned past the size cap', () => {
  let t = 0;
  const cd = createCooldowns({ now: () => t, max: 3 });
  for (let i = 0; i < 3; i++) cd.check('s', `u${i}`, 'rank', 1);
  t = 5000;
  cd.check('s', 'u9', 'rank', 1);
  assert.equal(cd.size, 1);
  for (let i = 0; i < 6; i++) cd.check('s', `v${i}`, 'rank', 100);
  assert.ok(cd.size <= 3);
  cd.clear();
  assert.equal(cd.size, 0);
});

test('a slash command used too soon gets a friendly warning every time', async () => {
  const h = await createHarness({ apps: ['economy'], cooldowns: true });
  const first = await h.slash('balance');
  assert.equal(slowDown(h, first).length, 0);
  const second = await h.slash('balance');
  assert.equal(second.length, 1);
  assert.equal(second[0].type, 'ephemeral');
  assert.match(h.textOf(second[0]), /Slow down/);
  assert.match(h.textOf(second[0]), /You can use \*\*\/balance\*\* again in [123] seconds?\./);
  const third = await h.slash('balance');
  assert.equal(slowDown(h, third).length, 1, 'slash commands always get an answer');
});

test('a typed command used too soon is warned once, then ignored', async () => {
  const h = await createHarness({ apps: ['economy'], cooldowns: true });
  await h.message('!balance');
  const before = h.sent(G).length;
  await h.message('!balance');
  const after = h.sent(G);
  assert.equal(after.length, before + 1);
  assert.match(h.textOf(after.at(-1)), /Slow down/);
  await h.message('!balance');
  await h.message('!balance');
  assert.equal(h.sent(G).length, before + 1, 'no more warnings in the same window');
});

test('the bot owner skips cooldowns, other commands are not affected, and /yap is not either', async () => {
  const h = await createHarness({ apps: ['economy'], cooldowns: true });
  await h.slash('balance', '', { user: IDS.owner });
  const again = await h.slash('balance', '', { user: IDS.owner });
  assert.equal(slowDown(h, again).length, 0);
  await h.slash('menu');
  assert.equal(slowDown(h, await h.slash('menu')).length, 0);
  await h.slash('balance');
  const viaYap = await h.slash('yap', 'earn');
  assert.equal(slowDown(h, viaYap).length, 0, 'routes run from /yap skip the per-command cooldown');
});

test('cooldowns are off in the harness by default and when the config turns them off', async () => {
  const h = await createHarness({ apps: ['economy'] });
  await h.slash('balance');
  assert.equal(slowDown(h, await h.slash('balance')).length, 0);
  assert.equal(h.engine.config.cooldowns, false);
  assert.ok(h.engine.cooldowns);

  const on = await createHarness({ apps: ['economy'], cooldowns: true });
  on.engine.config.cooldowns = false;
  await on.slash('balance');
  assert.equal(slowDown(on, await on.slash('balance')).length, 0);
});

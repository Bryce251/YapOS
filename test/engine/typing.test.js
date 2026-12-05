import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTyping, TYPING_EVERY_MS, TYPING_MIN_GAP_MS, TYPING_MAX_MS } from '../../engine/typing.js';
import { createCaps } from '../../engine/caps.js';
import { createHarness, IDS, settle } from '../harness.js';

const S = IDS.server;
const G = IDS.channels.general;
const flush = () => new Promise((r) => setImmediate(r));

function rig({ fail = null, withTyping = true, maxSessions, everyMs } = {}) {
  let t = 1_000_000;
  const timers = [];
  const calls = [];
  const logs = [];
  const log = { debug: (...a) => logs.push(['debug', ...a]), info: (...a) => logs.push(['info', ...a]), warn: (...a) => logs.push(['warn', ...a]), error: (...a) => logs.push(['error', ...a]) };
  const caps = createCaps({ settings: { core: () => ({}) }, log, now: () => t });
  const send = async (cid) => {
    calls.push({ cid, at: t });
    const e = typeof fail === 'function' ? fail(calls.length) : fail;
    if (e) throw e;
    return { ok: true };
  };
  const bot = withTyping ? { typing: send } : { api: async (m, p) => { assert.equal(m, 'POST'); return send(p.split('/')[2]); } };
  const typing = createTyping({
    bot, caps, log, now: () => t,
    setTimer: (fn, ms) => { const x = { fn, at: t + ms, unref() {} }; timers.push(x); return x; },
    clearTimer: (x) => { const i = timers.indexOf(x); if (i >= 0) timers.splice(i, 1); },
    ...(maxSessions ? { maxSessions } : {}),
    ...(everyMs ? { everyMs } : {}),
  });
  const advance = async (ms) => {
    const end = t + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      timers.shift();
      t = next.at;
      next.fn();
      await flush();
      await flush();
    }
    t = end;
  };
  return { typing, caps, calls, logs, timers, advance, get now() { return t; }, set now(v) { t = v; } };
}

const err = (status, message, code) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

test('the constants match Yapin\'s typing rules', () => {
  assert.equal(TYPING_EVERY_MS, 5000);
  assert.equal(TYPING_MIN_GAP_MS, 3000);
  assert.equal(TYPING_MAX_MS, 60000);
});

test('ping sends once and skips a second ping within 3 seconds', async () => {
  const r = rig();
  assert.equal(await r.typing.ping('c1', { serverId: 's1' }), true);
  assert.equal(await r.typing.ping('c1', { serverId: 's1' }), false);
  assert.equal(r.calls.length, 1);
  assert.equal(await r.typing.ping('c2', { serverId: 's1' }), true, 'another channel is separate');
  r.now += 3000;
  assert.equal(await r.typing.ping('c1', { serverId: 's1' }), true);
  assert.equal(r.calls.length, 3);
  assert.equal(r.caps.state('s1', 'typing'), true);
  assert.equal(await r.typing.ping(null), false);
});

test('a session pings at once, then every 5 seconds, until stopped', async () => {
  const r = rig();
  const stop = r.typing.start('c1', { serverId: 's1' });
  await flush();
  assert.equal(r.calls.length, 1);
  assert.equal(r.typing.active, 1);
  await r.advance(5000);
  assert.equal(r.calls.length, 2);
  await r.advance(10_000);
  assert.equal(r.calls.length, 4);
  assert.deepEqual(r.calls.map((c) => c.at - r.calls[0].at), [0, 5000, 10_000, 15_000]);
  stop();
  stop();
  assert.equal(r.typing.active, 0);
  assert.equal(r.timers.length, 0);
  await r.advance(20_000);
  assert.equal(r.calls.length, 4);
});

test('a session ends by itself after maxMs', async () => {
  const r = rig();
  r.typing.start('c1', { serverId: 's1', maxMs: 12_000 });
  await flush();
  await r.advance(30_000);
  assert.equal(r.calls.length, 3, 'at 0, 5 and 10 seconds');
  assert.equal(r.typing.active, 0);
});

test('feature_off marks typing off for the server and later calls are skipped', async () => {
  const r = rig({ fail: err(403, "This isn't on for this server yet", 'feature_off') });
  r.typing.start('c1', { serverId: 's1' });
  await flush();
  assert.equal(r.typing.active, 0, 'the session ended');
  assert.equal(r.caps.state('s1', 'typing'), false);
  assert.equal(await r.typing.ping('c9', { serverId: 's1' }), false);
  r.typing.start('c8', { serverId: 's1' });
  assert.equal(r.calls.length, 1, 'no more calls while it is off');
  assert.equal(r.caps.state('s2', 'typing'), null, 'other servers are not affected');
  assert.equal(r.logs.filter((l) => l[0] === 'warn' || l[0] === 'error').length, 0);
});

test('missing permission, 404 and 429 end the session quietly without marking it off', async () => {
  for (const e of [err(403, 'Missing permission', 'missing_permission'), err(404, 'No such channel'), err(429, 'Slow down')]) {
    const r = rig({ fail: e });
    r.typing.start('c1', { serverId: 's1' });
    await flush();
    assert.equal(r.typing.active, 0);
    assert.notEqual(r.caps.state('s1', 'typing'), false);
    assert.equal(r.logs.length, 0, `quiet for ${e.status}`);
  }
});

test('other errors only go to the debug log and never throw', async () => {
  const r = rig({ fail: err(500, 'boom') });
  assert.equal(await r.typing.ping('c1', { serverId: 's1' }), false);
  assert.deepEqual(r.logs.map((l) => l[0]), ['debug']);
  const thrower = createTyping({ bot: { typing: () => { throw new Error('sync boom'); } }, caps: null, log: null });
  assert.equal(await thrower.ping('c1'), false);
  const broken = createTyping({ bot: null, caps: null, log: null });
  assert.equal(await broken.ping('c1'), false);
  assert.doesNotThrow(() => broken.start('c1')());
});

test('without bot.typing it posts to the typing route itself', async () => {
  const r = rig({ withTyping: false });
  assert.equal(await r.typing.ping('c7', { serverId: 's1' }), true);
  assert.equal(r.calls[0].cid, 'c7');
});

test('two sessions on one channel do not ping more than once every 3 seconds', async () => {
  const r = rig();
  r.typing.start('c1', { serverId: 's1' });
  r.typing.start('c1', { serverId: 's1' });
  await flush();
  assert.equal(r.calls.length, 1);
  assert.equal(r.typing.active, 2);
  r.typing.stopAll();
  assert.equal(r.typing.active, 0);
});

test('only so many sessions run at once', async () => {
  const r = rig({ maxSessions: 2 });
  r.typing.start('a', { serverId: 's1' });
  r.typing.start('b', { serverId: 's1' });
  const third = r.typing.start('c', { serverId: 's1' });
  await flush();
  assert.equal(r.typing.active, 2);
  assert.deepEqual(r.calls.map((c) => c.cid), ['a', 'b']);
  assert.doesNotThrow(() => third());
});

test('during returns the result, stops afterward and rethrows errors untouched', async () => {
  const r = rig();
  const out = await r.typing.during('c1', async () => { await flush(); return 42; }, { serverId: 's1' });
  assert.equal(out, 42);
  assert.equal(r.typing.active, 0);
  const boom = new Error('render failed');
  await assert.rejects(r.typing.during('c2', async () => { throw boom; }, { serverId: 's1' }), (e) => e === boom);
  assert.equal(r.typing.active, 0);
  assert.equal(await r.typing.during(null, () => 'no channel'), 'no channel');
});

test('ctx.typing shows typing in the harness and stops when the work is done', async () => {
  const h = await createHarness({ apps: [], features: { typing: true } });
  const ctx = h.engine.contextFor({ server_id: S, channel_id: G, user_id: IDS.member }, { app: 'sys' });
  const out = await ctx.typing(async () => { await settle(1); return 'done'; });
  assert.equal(out, 'done');
  assert.deepEqual(h.fake.state.typing.map((x) => x.channel_id), [G]);
  assert.equal(h.engine.typing.active, 0);
  assert.equal(h.engine.caps.state(S, 'typing'), true);
  const stop = ctx.typing();
  assert.equal(typeof stop, 'function');
  assert.equal(h.engine.typing.active, 1);
  stop();
  assert.equal(h.engine.typing.active, 0);
});

test('ctx.typing with typing off still runs the work, marks it off and logs nothing loud', async () => {
  const h = await createHarness({ apps: [], probeNewFeatures: true });
  const ctx = h.engine.contextFor({ server_id: S, channel_id: G, user_id: IDS.member }, { app: 'sys' });
  assert.equal(await ctx.typing(async () => 'still works'), 'still works');
  await settle(1);
  assert.equal(h.engine.caps.state(S, 'typing'), false);
  assert.equal(h.fake.callsTo('POST', /\/typing$/).length, 1);
  assert.equal(await ctx.typing(async () => 'again'), 'again');
  assert.equal(h.fake.callsTo('POST', /\/typing$/).length, 1, 'not asked again while off');
  assert.equal(h.lines.length, 0);
  const noChannel = h.engine.contextFor({ server_id: S, user_id: IDS.member }, { app: 'sys' });
  assert.equal(await noChannel.typing(() => 7), 7);
  assert.doesNotThrow(() => noChannel.typing()());
});

test('the harness keeps typing off by default so call logs stay the same', async () => {
  const h = await createHarness({ apps: [] });
  const ctx = h.engine.contextFor({ server_id: S, channel_id: G, user_id: IDS.member }, { app: 'sys' });
  await ctx.typing(async () => null);
  assert.equal(h.fake.callsTo('POST', /\/typing$/).length, 0);
});

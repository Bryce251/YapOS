import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLanes, laneKey, LANE_CAP } from '../../engine/index.js';
import { createHarness, IDS, settle } from '../harness.js';
import { defineApp } from '../../engine/apps.js';

const S = IDS.server;
const G = IDS.channels.general;

const gate = () => {
  let open;
  const p = new Promise((r) => { open = r; });
  return { p, open };
};

const ev = (server, n, extra = {}) => ({ id: n, type: 'message', data: { server_id: server, n, ...extra } });

function within(p, ms, what) {
  let t;
  const timer = new Promise((_, reject) => { t = setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms`)), ms); });
  return Promise.race([p, timer]).finally(() => clearTimeout(t));
}

test('lane keys follow the server, then the DM author, then one global lane', () => {
  assert.equal(laneKey({ type: 'message', data: { server_id: 's1', author_id: 'u1' } }), 's1');
  assert.equal(laneKey({ type: 'dm_message', data: { author_id: 'u1', author: 'sam' } }), 'dm:u1');
  assert.equal(laneKey({ type: 'dm_message', data: { author: { id: 'u2' } } }), 'dm:u2');
  assert.equal(laneKey({ type: 'interaction', data: { user_id: 'u3' } }), 'dm:u3');
  assert.equal(laneKey({ type: 'ready', data: {} }), 'global');
  assert.equal(laneKey(null), 'global');
});

test('a slow server does not hold up another server', async () => {
  const slow = gate();
  const done = [];
  const lanes = createLanes({ run: async (e) => { if (e.data.server_id === 'A') await slow.p; done.push(e.data.n); } });
  await lanes.dispatch(ev('A', 1));
  await lanes.dispatch(ev('B', 2));
  await settle(2);
  assert.deepEqual(done, [2], 'server B finished while server A was still busy');
  assert.equal(lanes.lanes, 1);
  slow.open();
  await lanes.idle();
  assert.deepEqual(done, [2, 1]);
  assert.equal(lanes.lanes, 0, 'idle lanes are cleaned up');
  assert.equal(lanes.size, 0);
});

test('dispatch returns as soon as the event is queued', async () => {
  const slow = gate();
  let finished = false;
  const lanes = createLanes({ run: async () => { await slow.p; finished = true; } });
  await within(lanes.dispatch(ev('A', 1)), 200, 'dispatch');
  assert.equal(finished, false);
  assert.equal(lanes.size, 1);
  slow.open();
  await lanes.idle();
  assert.equal(finished, true);
});

test('events for the same server run strictly in order', async () => {
  const order = [];
  const lanes = createLanes({
    run: async (e) => {
      order.push(`start ${e.data.n}`);
      await new Promise((r) => setTimeout(r, e.data.n === 1 ? 20 : 1));
      order.push(`end ${e.data.n}`);
    },
  });
  for (let n = 1; n <= 3; n++) await lanes.dispatch(ev('A', n));
  await lanes.idle();
  assert.deepEqual(order, ['start 1', 'end 1', 'start 2', 'end 2', 'start 3', 'end 3']);
});

test('no more lanes than the cap run at once, and the next server waits for a free slot', async () => {
  const gates = new Map();
  let running = 0;
  let peak = 0;
  const lanes = createLanes({
    cap: 3,
    run: async (e) => {
      running++;
      peak = Math.max(peak, running);
      const g = gate();
      gates.set(e.data.server_id, g);
      await g.p;
      running--;
    },
  });
  for (const s of ['A', 'B', 'C']) await lanes.dispatch(ev(s, 1));
  let fourthQueued = false;
  const fourth = lanes.dispatch(ev('D', 1)).then(() => { fourthQueued = true; });
  await settle(2);
  assert.equal(fourthQueued, false, 'the fourth server waits while three lanes are busy');
  assert.equal(lanes.waiting, 1);
  await within(lanes.dispatch(ev('A', 2)), 200, 'queueing into a lane that is already running');
  gates.get('B').open();
  await fourth;
  assert.equal(fourthQueued, true);
  await settle(2);
  assert.ok(gates.has('D'));
  for (const g of gates.values()) g.open();
  await settle(2);
  for (const g of gates.values()) g.open();
  await lanes.idle();
  assert.equal(peak, 3);
  assert.equal(LANE_CAP, 16);
});

test('an error in one event is reported and the lane keeps going', async () => {
  const failed = [];
  const done = [];
  const lanes = createLanes({
    run: async (e) => { if (e.data.n === 2) throw new Error('boom'); done.push(e.data.n); },
    fail: async (e) => { failed.push(e.message); },
  });
  for (let n = 1; n <= 3; n++) await lanes.dispatch(ev('A', n));
  await lanes.idle();
  assert.deepEqual(done, [1, 3]);
  assert.deepEqual(failed, ['boom']);
  const broken = createLanes({ run: async () => { throw new Error('first'); }, fail: async () => { throw new Error('fail broke too'); } });
  await broken.dispatch(ev('A', 1));
  await broken.dispatch(ev('A', 2));
  await within(broken.idle(), 200, 'a lane whose error handler throws');
});

test('the engine installs the lanes as bot.handle and reports errors through bot.fail', async () => {
  const h = await createHarness({ apps: [] });
  assert.equal(typeof h.engine.events.dispatch, 'function');
  assert.equal(h.engine.events.cap, LANE_CAP);
  const errors = [];
  h.bot.on('error', (e) => errors.push(e?.message));
  const slow = gate();
  const order = [];
  h.bot.on('member_update', async (e) => {
    if (e.server_id === 'other-server') { await slow.p; order.push('other'); } else order.push('home');
  });
  await within(h.engine.events.dispatch({ id: 1, type: 'member_update', data: { server_id: 'other-server', user_id: 'x' } }), 200, 'dispatch');
  await h.engine.events.dispatch({ id: 2, type: 'member_update', data: { server_id: S, user_id: IDS.member } });
  await settle(2);
  assert.deepEqual(order, ['home']);
  slow.open();
  await h.engine.events.idle();
  assert.deepEqual(order, ['home', 'other']);
  const broken = { id: 3, type: 'ready', created_at: new Date().toISOString() };
  Object.defineProperty(broken, 'data', { get() { throw new Error('event broke'); } });
  await h.engine.events.dispatch(broken);
  await h.engine.events.dispatch({ id: 4, type: 'member_update', data: { server_id: S, user_id: IDS.member } });
  await h.engine.events.idle();
  assert.deepEqual(errors, ['event broke']);
  assert.deepEqual(order, ['home', 'other', 'home']);
  assert.equal(h.engine.events.lanes, 0);
});

test('a chat form finishes when events are handled strictly one after another, like the live bot', async () => {
  const h = await createHarness({ apps: [], features: { modals: false } });
  const saved = [];
  const probe = defineApp({
    id: 'lanesprobe',
    name: 'Lanes probe',
    commands: {
      laneform: { description: 'Opens a two question form', run: (ctx) => ctx.form({ title: 'Probe', action: 'save', fields: [{ id: 'a', label: 'First' }, { id: 'b', label: 'Second' }] }) },
    },
    components: {
      save: { run: async (ctx) => { saved.push({ ...ctx.values }); return ctx.ok('Saved', 'Done.'); } },
    },
  });
  await probe.setup(h.bot);
  h.engine.caps.mark(S, 'modals', false);
  const { dispatch, idle } = h.engine.events;
  let n = 50_000;
  const now = () => new Date().toISOString();
  const handleFully = async (e) => { await dispatch(e); await within(idle(), 2000, `event ${e.type}`); };
  const say = (content) => handleFully({ id: ++n, type: 'message', data: { id: `m${n}`, server_id: S, channel_id: G, author_id: IDS.member, author: { id: IDS.member, username: 'sam' }, content, created_at: now() }, created_at: now() });

  await handleFully({ id: ++n, type: 'command', data: { id: `i${n}`, token: `t${n}`, command: 'laneform', args: '', channel_id: G, server_id: S, user_id: IDS.member, username: 'sam' }, created_at: now() });
  await settle();
  assert.ok(h.sent(G).some((m) => /\*\*First\*\*/.test(m.content || '')), 'the first question was asked');
  await say('one');
  await settle();
  assert.ok(h.sent(G).some((m) => /\*\*Second\*\*/.test(m.content || '')), 'the second question was asked');
  await say('two');
  await settle();
  assert.deepEqual(saved, [{ a: 'one', b: 'two' }]);
  assert.equal(h.sent(G).some((m) => /timed out/i.test(m.content || '')), false);
});

test('a chat form that fails shows a friendly error instead of breaking the lane', async () => {
  const h = await createHarness({ apps: [], features: { modals: false } });
  const probe = defineApp({
    id: 'lanesbroken',
    name: 'Broken probe',
    commands: {
      brokenform: { description: 'Opens a form whose save breaks', run: (ctx) => ctx.form({ title: 'Probe', action: 'save', fields: [{ id: 'a', label: 'Only' }] }) },
    },
    components: {
      save: { run: async () => { throw new Error('save went wrong'); } },
    },
  });
  await probe.setup(h.bot);
  h.engine.caps.mark(S, 'modals', false);
  await h.slash('brokenform');
  await h.message('answer');
  await settle();
  assert.ok(h.sent(G).length >= 2);
  await h.message('hello again');
  assert.equal(h.engine.events.lanes, 0);
});

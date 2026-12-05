import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS } from '../harness.js';
import { createDashboard, fieldValue } from '../../engine/dashboard.js';

const S = IDS.server;
const SECRET = 'test-secret-value-for-the-bank-page';

async function sale(h) {
  await h.slash('shop', 'add item "Golden ticket" 200', { user: IDS.admin });
  h.engine.service('economy').add(S, IDS.member, 500, 'seed');
  const ask = await h.slash('shop', 'buy golden', { user: IDS.member });
  await h.clickButton('Buy for 200', { user: IDS.member, in: ask });
}

test('the economy settings snapshot shows the bank read-only', async () => {
  const h = await createHarness({ apps: ['economy'], fakeClock: true });
  const empty = await h.engine.dashboard.snapshot(S);
  assert.equal(empty.settings.economy.values.bankBalance, '0 Shards · 0 paid out so far');
  assert.equal(empty.settings.economy.values.bankRecent, 'Nothing yet');
  await sale(h);
  await h.slash('shop', 'bank pay @riley 50 thanks', { user: IDS.admin });
  const snap = await h.engine.dashboard.snapshot(S);
  const { values, schema } = snap.settings.economy;
  assert.equal(values.bankBalance, '150 Shards · 50 paid out so far');
  assert.match(values.bankRecent, /Golden ticket/);
  assert.match(values.bankRecent, /Alex paid Riley · thanks/);
  assert.match(values.bankRecent, / \/ /);
  for (const key of ['bankBalance', 'bankRecent']) {
    const f = schema.find((x) => x.key === key);
    assert.ok(f, key);
    assert.equal(f.web, false, key);
    assert.equal(f.owner, true, key);
    assert.equal(f.type, 'string', key);
    assert.ok(f.note, key);
  }
});

test('fieldValue hands the server id to read', () => {
  const seen = [];
  const field = { key: 'x', read: (cfg, core, sid) => { seen.push([cfg, core, sid]); return sid; } };
  assert.equal(fieldValue(field, { a: 1 }, { b: 2 }, S), S);
  assert.equal(fieldValue(field, { a: 1 }, { b: 2 }), null);
  assert.deepEqual(seen, [[{ a: 1 }, { b: 2 }, S], [{ a: 1 }, { b: 2 }, null]]);
  assert.equal(fieldValue({ key: 'n' }, { n: 5 }, {}, S), 5);
  assert.equal(fieldValue({ key: 'core.logChannel' }, {}, { logChannel: 'c1' }, S), 'c1');
});

test('markDirty ignores bad ids and pushes a fresh snapshot for a server on the next tick', async () => {
  const h = await createHarness({ apps: ['economy'], fakeClock: true });
  const puts = [];
  const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body ?? {}) });
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (init.method === 'GET' && u.pathname === '/bot/poll') return reply(200, { jobs: [], hot: false, wanted: [] });
    if (init.method === 'PUT' && u.pathname.startsWith('/bot/snapshot/')) puts.push(decodeURIComponent(u.pathname.slice('/bot/snapshot/'.length)));
    return reply(200, { ok: true });
  };
  const dash = createDashboard({ engine: h.engine, url: 'https://dash.example.test', secret: SECRET, fetch, now: h.now, log: h.engine.log, setTimeout: () => ({ unref() { return this; } }), clearTimeout: () => {} });
  h.engine.dashboard = dash;
  for (const bad of [undefined, null, 5, '', 'not-a-server', `${S}x`, { id: S }]) assert.doesNotThrow(() => dash.markDirty(bad));
  await dash.tick();
  await h.settle();
  puts.length = 0;
  await dash.tick();
  await h.settle();
  assert.deepEqual(puts, []);
  await sale(h);
  await dash.tick();
  await h.settle();
  assert.ok(puts.includes(S), 'a sale marks the server for a fresh snapshot');
  puts.length = 0;
  assert.doesNotThrow(() => dash.markDirty(S));
  await dash.tick();
  await h.settle();
  assert.deepEqual(puts, [S]);
});

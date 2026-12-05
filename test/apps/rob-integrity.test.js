import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS } from '../harness.js';
import { GLOBAL_KEY, patchGlobalConfig } from '../../engine/global.js';
import { HARD_CAP } from '../../engine/limits.js';

const S = IDS.server;
const SAM = IDS.member;
const RILEY = IDS.member2;
const MO = IDS.mod;
const MS = 1;
const MIN = 60_000;
const HOUR = 60 * MIN;
const make = (opts = {}) => createHarness({ apps: ['economy'], fakeClock: true, ...opts });
const eco = (h) => h.engine.service('economy');
const bal = (h, uid) => eco(h).balance(S, uid);
const setBal = (h, uid, n) => eco(h).ownerAdjust(uid, 'set', n, 'seed');
const users = (h) => h.engine.store.get('economy', GLOBAL_KEY, {}).users || {};
const total = (h) => Object.values(users(h)).reduce((a, u) => a + (u.bal || 0), 0);
const bankBal = (h) => h.engine.store.get('economy', S, {})?.bank?.bal || 0;
const lastText = (h, ans) => h.textOf(ans[ans.length - 1]);
const publicReply = (ans) => ans.find((a) => a.type === 'reply' && /getaway|red-handed/.test(JSON.stringify(a)));
const chat = (h, user) => h.message('hey everyone, how is it going', { user });

async function withRandom(value, fn) {
  const real = Math.random;
  const list = [].concat(value);
  let i = 0;
  Math.random = () => list[Math.min(i++, list.length - 1)];
  try {
    return await fn();
  } finally {
    Math.random = real;
  }
}

const WIN = 0;
const LOSE = 0.9;

function noNegatives(h) {
  for (const [uid, u] of Object.entries(users(h))) assert.ok(Number.isSafeInteger(u.bal) && u.bal >= 0, `${uid} has ${u.bal}`);
}

test('a rob that races /balance pay never makes, loses or overdraws Shards', async () => {
  for (const roll of [WIN, LOSE]) {
    const h = await make();
    setBal(h, SAM, 1000);
    setBal(h, RILEY, 1000);
    setBal(h, MO, 1000);
    await chat(h, RILEY);
    const before = total(h);
    const [rob, pay] = await withRandom(roll, () => Promise.all([h.slash('rob', 'riley'), h.slash('balance', `pay <@${MO}> 1000`)]));
    assert.equal(total(h), before, `roll ${roll}`);
    noNegatives(h);
    const robbed = !!publicReply(rob);
    const paid = bal(h, MO) === 2000;
    assert.ok(robbed || paid, 'at least one of them went through');
    if (!robbed) assert.match(lastText(h, rob), /Not enough Shards to rob/);
    if (!paid) assert.match(lastText(h, pay), /Not enough Shards/);
    if (robbed && paid) assert.equal(bal(h, SAM), roll === WIN ? 50 : 0);
  }
});

test('a rob that races a server bank payout to the victim keeps wallets plus bank exact', async () => {
  const h = await make();
  setBal(h, SAM, 1000);
  setBal(h, RILEY, 1000);
  h.engine.store.update('economy', S, (d) => ({ ...(d || { users: {}, items: [], seq: 0, shopMsgs: [] }), bank: { bal: 800, hist: [], days: {}, role: null, income: 800, paid: 0, burned: 0 } }), null);
  await chat(h, RILEY);
  const before = total(h) + bankBal(h);
  await withRandom(WIN, () => Promise.all([h.slash('rob', 'riley'), h.slash('shop', `bank pay <@${RILEY}> 500 prize`, { user: IDS.admin })]));
  assert.equal(bankBal(h), 300);
  assert.equal(total(h) + bankBal(h), before);
  assert.equal(bal(h, SAM) + bal(h, RILEY), 2500);
  noNegatives(h);
});

test('cooldown and protection end at exactly one and two hours, also across a restart', async () => {
  const a = await make();
  setBal(a, SAM, 1000);
  setBal(a, RILEY, 1000);
  setBal(a, MO, 1000);
  await chat(a, RILEY);
  await chat(a, MO);
  const t0 = a.now();
  await withRandom(WIN, () => a.slash('rob', 'riley'));
  assert.equal(users(a)[SAM].lastRob, t0);
  assert.equal(users(a)[RILEY].robSafeUntil, t0 + 2 * HOUR);
  a.engine.scheduler.stop();
  const b = await make({ store: a.store });
  b.clock.t = t0 + HOUR - MS;
  let ans = await b.slash('rob', 'mo');
  assert.match(lastText(b, ans), /Lie low[\s\S]*\*\*1m\*\*/);
  b.clock.t = t0 + HOUR;
  ans = await withRandom(LOSE, () => b.slash('rob', 'mo'));
  assert.ok(publicReply(ans), 'exactly one hour later the robber can go again');
  b.clock.t = t0 + 2 * HOUR - MS;
  await chat(b, RILEY);
  ans = await b.slash('rob', 'riley', { user: MO });
  assert.match(lastText(b, ans), /They were just robbed/);
  b.clock.t = t0 + 2 * HOUR;
  ans = await withRandom(WIN, () => b.slash('rob', 'riley', { user: MO }));
  assert.ok(publicReply(ans), 'exactly two hours later the victim can be robbed again');
  noNegatives(b);
});

test('a full wallet stops the rob before anything moves and starts no cooldown', async () => {
  const h = await make();
  setBal(h, SAM, 1000);
  setBal(h, RILEY, HARD_CAP);
  await chat(h, RILEY);
  const before = total(h);
  let ans = await withRandom(LOSE, () => h.slash('rob', 'riley'));
  assert.match(lastText(h, ans), /Wallet limit reached/);
  assert.equal(total(h), before);
  assert.equal(users(h)[SAM].lastRob, undefined);
  setBal(h, SAM, HARD_CAP);
  setBal(h, RILEY, 1000);
  ans = await withRandom(WIN, () => h.slash('rob', 'riley'));
  assert.match(lastText(h, ans), /Wallet limit reached/);
  assert.equal(bal(h, RILEY), 1000);
  assert.equal(users(h)[RILEY].robSafeUntil, undefined);
  assert.equal(users(h)[SAM].lastRob, undefined);
});

test('a brand new account with no Shards cannot rob, and a refusal makes no wallet', async () => {
  const h = await make();
  setBal(h, RILEY, 1000);
  await chat(h, RILEY);
  const before = total(h);
  const ans = await withRandom(WIN, () => h.slash('rob', 'riley', { user: IDS.admin }));
  assert.match(lastText(h, ans), /Not enough Shards to rob[\s\S]*You have 0/);
  assert.equal(users(h)[IDS.admin], undefined);
  assert.equal(total(h), before);
});

test('moderators who are not admins cannot switch robbing off', async () => {
  const h = await make();
  const ans = await h.slash('economy', 'rob off', { user: MO });
  assert.match(lastText(h, ans), /Only admins/);
  assert.notEqual(h.engine.settings.appConfig(S, 'economy').robEnabled, false);
});

test('a rob fires no earning, daily or achievement events', async () => {
  const h = await make();
  setBal(h, SAM, 1000);
  setBal(h, RILEY, 1000);
  setBal(h, MO, 1000);
  await chat(h, RILEY);
  await chat(h, SAM);
  const seen = [];
  const emit = h.bot.emit.bind(h.bot);
  h.bot.emit = (name, ...rest) => {
    seen.push(name);
    return emit(name, ...rest);
  };
  await withRandom(WIN, () => h.slash('rob', 'riley'));
  await withRandom(LOSE, () => h.slash('rob', 'sam', { user: MO }));
  await h.settle();
  assert.deepEqual(seen.filter((n) => /shards:earned|economy:daily|achievement|quest|season/.test(n)), []);
});

test('when the wallet store is full, a rob never drops the robber and loses what moved', async () => {
  const h = await make();
  patchGlobalConfig(h.engine, 'economy', { startBalance: 100 });
  const t = h.now();
  const doc = { users: {}, items: [], seq: 0, shopMsgs: [] };
  for (let i = 0; i < 49_999; i++) doc.users[`f${i}`] = { bal: 60, streak: 0, lastDaily: 0, lastWork: 0, inv: {}, hist: [], seen: t };
  doc.users[SAM] = { bal: 50, streak: 0, lastDaily: 0, lastWork: 0, inv: {}, hist: [], seen: t - HOUR };
  h.engine.store.set('economy', GLOBAL_KEY, doc);
  await chat(h, RILEY);
  const before = total(h);
  const ans = await withRandom(WIN, () => h.slash('rob', 'riley'));
  assert.ok(publicReply(ans), lastText(h, ans));
  assert.equal(bal(h, RILEY), 95);
  assert.equal(bal(h, SAM), 55, 'the robber keeps their wallet and the take');
  assert.equal(total(h), before + 100, 'only the starting balance of the new wallet is added');
});

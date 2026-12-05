import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS } from '../harness.js';
import { ROB_RULES } from '../../apps/economy.js';
import { GLOBAL_KEY } from '../../engine/global.js';

const S = IDS.server;
const OTHER = '5e000000-0000-4000-8000-0000000000ff';
const SAM = IDS.member;
const RILEY = IDS.member2;
const MO = IDS.mod;
const MIN = 60_000;
const HOUR = 60 * MIN;
const make = (opts = {}) => createHarness({ apps: ['economy'], fakeClock: true, ...opts });
const eco = (h) => h.engine.service('economy');
const bal = (h, uid) => eco(h).balance(S, uid);
const setBal = (h, uid, n) => eco(h).ownerAdjust(uid, 'set', n, 'seed');
const users = (h) => h.engine.store.get('economy', GLOBAL_KEY, {}).users || {};
const total = (h) => Object.values(users(h)).reduce((a, u) => a + (u.bal || 0), 0);
const lastText = (h, ans) => h.textOf(ans[ans.length - 1]);
const publicReply = (ans) => ans.find((a) => a.type === 'reply');
const chat = (h, user, opts = {}) => h.message('hey everyone, how is it going', { user, ...opts });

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
const WIN_BIG = 0.44;
const LOSE = 0.9;

async function ready(h, amounts = { [SAM]: 1000, [RILEY]: 1000 }) {
  for (const [uid, n] of Object.entries(amounts)) setBal(h, uid, n);
  await chat(h, RILEY);
}

test('a successful rob moves 5 to 20 percent from the victim to the robber and posts a public card', async () => {
  const h = await make();
  await ready(h);
  const ans = await withRandom(WIN, () => h.slash('rob', `<@${RILEY}>`));
  const card = publicReply(ans);
  assert.ok(card, 'the result is a public reply');
  assert.equal(card.content, `<@${RILEY}>`, 'the victim is mentioned');
  const text = h.textOf(card);
  assert.match(text, /Clean getaway/);
  assert.match(text, /\*\*Sam\*\* snuck off with \*\*50\*\* Shards 💎 from \*\*Riley\*\*/);
  assert.match(text, /Riley is safe from robbers for 2h/);
  assert.match(text, /Sam can rob again in 1h/);
  assert.equal(bal(h, SAM), 1050);
  assert.equal(bal(h, RILEY), 950);
  const samHist = users(h)[SAM].hist.at(-1);
  const rileyHist = users(h)[RILEY].hist.at(-1);
  assert.deepEqual([samHist[1], samHist[2]], [50, 'Robbed Riley']);
  assert.deepEqual([rileyHist[1], rileyHist[2]], [-50, 'Robbed by Sam']);
});

test('the take scales with the roll and never goes over 500', async () => {
  const h = await make();
  await ready(h, { [SAM]: 1000, [RILEY]: 2000 });
  await withRandom(WIN_BIG, () => h.slash('rob', 'riley'));
  const pct = ROB_RULES.minPct + Math.floor(WIN_BIG * (ROB_RULES.maxPct - ROB_RULES.minPct + 1));
  assert.equal(pct, 12);
  assert.equal(bal(h, RILEY), 2000 - 240);
  const h2 = await make();
  await ready(h2, { [SAM]: 1000, [RILEY]: 100_000 });
  const ans = await withRandom(WIN_BIG, () => h2.slash('rob', 'riley'));
  assert.match(h2.textOf(publicReply(ans)), /\*\*500\*\* Shards/);
  assert.equal(bal(h2, SAM), 1500);
  assert.equal(bal(h2, RILEY), 99_500);
  const h3 = await make();
  await ready(h3, { [SAM]: 1000, [RILEY]: 100 });
  await withRandom([0, 0.999999], () => h3.slash('rob', 'riley'));
  assert.equal(bal(h3, RILEY), 80, 'the highest roll takes 20 percent');
  assert.equal(bal(h3, SAM), 1020);
});

test('a caught robber pays the victim 10 percent of their own Shards, at least 25, never more than they have', async () => {
  const h = await make();
  await ready(h, { [SAM]: 400, [RILEY]: 1000 });
  const ans = await withRandom(LOSE, () => h.slash('rob', `<@${RILEY}>`));
  const card = publicReply(ans);
  assert.equal(card.content, `<@${RILEY}>`);
  assert.match(h.textOf(card), /Caught red-handed/);
  assert.match(h.textOf(card), /\*\*Sam\*\* got caught and paid \*\*Riley\*\* a \*\*40\*\* Shard fine/);
  assert.equal(bal(h, SAM), 360);
  assert.equal(bal(h, RILEY), 1040);
  assert.equal(users(h)[SAM].hist.at(-1)[2], 'Rob fine paid to Riley');
  assert.equal(users(h)[RILEY].hist.at(-1)[2], 'Rob fine from Sam');

  setBal(h, MO, 60);
  const small = await withRandom(LOSE, () => h.slash('rob', 'riley', { user: MO }));
  assert.match(h.textOf(publicReply(small)), /a \*\*25\*\* Shard fine/, 'a failed rob after another failure still works, failures give no protection');
  assert.equal(bal(h, MO), 35);
  assert.equal(bal(h, RILEY), 1065);
});

test('you cannot rob yourself, a bot, nobody, or someone who is not here', async () => {
  const h = await make();
  await ready(h);
  await chat(h, SAM);
  const before = total(h);
  let ans = await h.slash('rob', `<@${SAM}>`);
  assert.match(lastText(h, ans), /can't rob yourself/);
  ans = await h.slash('rob', `<@${IDS.bot}>`);
  assert.match(lastText(h, ans), /Bots can't be robbed/);
  ans = await h.slash('rob', '');
  assert.match(lastText(h, ans), /Rob who\?/);
  ans = await h.slash('rob', 'zzzzqqq');
  assert.match(lastText(h, ans), /couldn't find them/);
  ans = await h.slash('rob', '<@a0000000-0000-4000-8000-0000000000aa>');
  assert.match(lastText(h, ans), /couldn't find them|aren't here/);
  assert.ok(ans.every((a) => a.type !== 'reply'), 'refusals are private');
  assert.equal(total(h), before);
  assert.equal(users(h)[SAM].lastRob, undefined, 'a refusal never starts the cooldown');
});

test('the robber needs 50 Shards and the victim needs 100', async () => {
  const h = await make();
  await ready(h, { [SAM]: 49, [RILEY]: 1000 });
  let ans = await h.slash('rob', 'riley');
  assert.match(lastText(h, ans), /Not enough Shards to rob/);
  assert.match(lastText(h, ans), /You have 49/);
  assert.match(lastText(h, ans), /\/daily/);
  setBal(h, SAM, 50);
  setBal(h, RILEY, 99);
  ans = await h.slash('rob', 'riley');
  assert.match(lastText(h, ans), /Their pockets are too light/);
  assert.match(lastText(h, ans), /Try someone else/);
  assert.equal(bal(h, SAM), 50);
  assert.equal(bal(h, RILEY), 99);
  setBal(h, RILEY, 100);
  ans = await withRandom(LOSE, () => h.slash('rob', 'riley'));
  assert.match(h.textOf(publicReply(ans)), /a \*\*25\*\* Shard fine/, 'exactly 50 is enough to try');
  assert.equal(bal(h, SAM), 25);
  assert.equal(bal(h, RILEY), 125);
});

test('only people who chatted in this server in the last 24 hours can be robbed', async () => {
  const h = await make();
  setBal(h, SAM, 1000);
  setBal(h, RILEY, 1000);
  let ans = await h.slash('rob', 'riley');
  assert.match(lastText(h, ans), /hasn't chatted in this server in the last 24 hours/);
  await h.message('/balance', { user: RILEY });
  ans = await h.slash('rob', 'riley');
  assert.match(lastText(h, ans), /hasn't chatted/, 'commands are not chatting');
  await h.message('hello from a bot', { user: RILEY, authorBot: true });
  ans = await h.slash('rob', 'riley');
  assert.match(lastText(h, ans), /hasn't chatted/, 'bot messages do not count');
  await chat(h, RILEY, { server: OTHER });
  ans = await h.slash('rob', 'riley');
  assert.match(lastText(h, ans), /hasn't chatted/, 'chatting in another server does not count here');
  await chat(h, RILEY);
  await h.advance(24 * HOUR + MIN);
  ans = await h.slash('rob', 'riley');
  assert.match(lastText(h, ans), /hasn't chatted/, 'a day of silence makes them safe again');
  await chat(h, RILEY);
  ans = await withRandom(WIN, () => h.slash('rob', 'riley'));
  assert.ok(publicReply(ans), lastText(h, ans));
  assert.equal(bal(h, RILEY), 950);
});

test('a robber waits an hour between robs, and a robbed victim is safe for two hours', async () => {
  const h = await make();
  await ready(h, { [SAM]: 1000, [RILEY]: 1000, [MO]: 1000, [IDS.owner]: 1000 });
  await chat(h, IDS.owner);
  await withRandom(WIN, () => h.slash('rob', 'riley'));
  let ans = await h.slash('rob', 'jolli');
  assert.match(lastText(h, ans), /Lie low for a bit/);
  assert.match(lastText(h, ans), /try again in \*\*1h\*\*/);
  ans = await withRandom(WIN, () => h.slash('rob', 'riley', { user: MO }));
  assert.match(lastText(h, ans), /They were just robbed/);
  assert.match(lastText(h, ans), /Try again in \*\*2h\*\*/);
  await h.advance(59 * MIN);
  ans = await h.slash('rob', 'jolli');
  assert.match(lastText(h, ans), /try again in \*\*1m\*\*/);
  ans = await h.slash('rob', 'riley', { user: MO });
  assert.match(lastText(h, ans), /Try again in \*\*1h 1m\*\*/);
  await h.advance(MIN);
  ans = await withRandom(LOSE, () => h.slash('rob', 'jolli'));
  assert.match(h.textOf(publicReply(ans)), /Caught red-handed/, 'the bot owner can be robbed like anyone');
  await h.advance(HOUR);
  await chat(h, RILEY);
  ans = await withRandom(WIN, () => h.slash('rob', 'riley', { user: MO }));
  assert.match(h.textOf(publicReply(ans)), /Clean getaway/, 'protection ends after two hours');
});

test('a failed rob still starts the robber cooldown', async () => {
  const h = await make();
  await ready(h);
  await withRandom(LOSE, () => h.slash('rob', 'riley'));
  const ans = await withRandom(WIN, () => h.slash('rob', 'riley'));
  assert.match(lastText(h, ans), /Lie low/);
  assert.equal(bal(h, SAM), 900);
  assert.equal(bal(h, RILEY), 1100);
});

test('admins can switch robbing off and on for their server', async () => {
  const h = await make();
  await ready(h);
  let ans = await h.slash('economy', 'rob off');
  assert.match(lastText(h, ans), /Only admins/);
  ans = await h.slash('economy', 'rob', { user: IDS.admin });
  assert.match(lastText(h, ans), /Robbing is on here/);
  ans = await h.slash('economy', 'rob off', { user: IDS.admin });
  assert.match(lastText(h, ans), /Robbing is off/);
  assert.equal(h.engine.settings.appConfig(S, 'economy').robEnabled, false);
  assert.equal(h.engine.settings.appConfig(OTHER, 'economy').robEnabled, true, 'other servers keep their own switch');
  ans = await withRandom(WIN, () => h.slash('rob', 'riley'));
  assert.match(lastText(h, ans), /Robbing is off here/);
  assert.equal(bal(h, RILEY), 1000);
  ans = await h.slash('balance', 'earn');
  assert.doesNotMatch(lastText(h, ans), /\/rob/, 'ways to earn skip /rob where it is off');
  ans = await h.slash('economy', '', { user: IDS.admin });
  assert.match(lastText(h, ans), /Robbing here[\s\S]*Off/);
  ans = await h.slash('economy', 'rob maybe', { user: IDS.admin });
  assert.match(lastText(h, ans), /On or off\?/);
  ans = await h.slash('economy', 'rob on', { user: IDS.admin });
  assert.match(lastText(h, ans), /Robbing is on/);
  ans = await withRandom(WIN, () => h.slash('rob', 'riley'));
  assert.ok(publicReply(ans));
  assert.equal(bal(h, RILEY), 950);
});

test('the dashboard has a per-server /rob switch that admins can change', async () => {
  const h = await make();
  const fields = h.engine.apps.get('economy').def.dashboard;
  const f = fields.find((x) => x.key === 'robEnabled');
  assert.ok(f);
  assert.equal(f.web, true);
  assert.notEqual(f.owner, true, 'server admins own this switch, not just the bot owner');
  assert.equal(f.type, 'boolean');
  const ctx = { engine: h.engine, serverId: S, userId: IDS.admin };
  assert.deepEqual(await f.validate(ctx, 'off'), { value: false });
  assert.ok((await f.validate(ctx, 'banana')).error);
  const saved = await f.save(ctx, false);
  assert.deepEqual(saved.applied, { robEnabled: false });
  assert.equal(h.engine.settings.appConfig(S, 'economy').robEnabled, false);
  await f.save(ctx, true);
  assert.equal(h.engine.settings.appConfig(S, 'economy').robEnabled, true);
});

test('/yap rob, /balance rob and plain names all work', async () => {
  const h = await make();
  await ready(h, { [SAM]: 1000, [RILEY]: 1000, [MO]: 1000 });
  let ans = await withRandom(WIN, () => h.slash('yap', 'rob @riley'));
  assert.match(h.textOf(publicReply(ans)), /snuck off with/);
  ans = await withRandom(WIN, () => h.slash('balance', 'rob ril', { user: MO }));
  assert.match(lastText(h, ans), /They were just robbed/);
  ans = await h.slash('yap', 'rob');
  assert.match(lastText(h, ans), /Rob who/);
});

test('two robbers hitting the same victim at once never break the balance or the protection', async () => {
  const h = await make();
  await ready(h, { [SAM]: 1000, [RILEY]: 1000, [MO]: 1000 });
  const before = total(h);
  const [a, b] = await withRandom(WIN, () => Promise.all([h.slash('rob', 'riley'), h.slash('rob', 'riley', { user: MO })]));
  const wins = [a, b].filter((x) => publicReply(x));
  assert.equal(wins.length, 1, 'only one rob lands while the victim is protected');
  assert.match(lastText(h, [a, b].find((x) => !publicReply(x))), /They were just robbed/);
  assert.equal(bal(h, RILEY), 950);
  assert.equal(total(h), before);

  const h2 = await make();
  await ready(h2, { [SAM]: 1000, [RILEY]: 1000, [MO]: 1000 });
  await chat(h2, MO);
  const sum2 = total(h2);
  const [c, d] = await withRandom(WIN, () => Promise.all([h2.slash('rob', 'riley'), h2.slash('rob', 'mo')]));
  assert.equal([c, d].filter((x) => publicReply(x)).length, 1, 'one robber cannot rob twice at once');
  assert.ok([c, d].some((x) => /Lie low/.test(lastText(h2, x))));
  assert.equal(bal(h2, SAM), 1050);
  assert.equal(total(h2), sum2);

  const h3 = await make();
  await ready(h3, { [SAM]: 1000, [RILEY]: 1000, [MO]: 1000 });
  const sum = total(h3);
  await withRandom(LOSE, () => Promise.all([h3.slash('rob', 'riley'), h3.slash('rob', 'riley', { user: MO })]));
  assert.equal(bal(h3, RILEY), 1200, 'two fines both land');
  assert.equal(total(h3), sum);
});

test('robbing only moves Shards: the total never changes, and it never counts as earning', async () => {
  const h = await make();
  const people = [SAM, RILEY, MO, IDS.owner, IDS.admin];
  for (const [i, uid] of people.entries()) setBal(h, uid, 100 + i * 400);
  const before = total(h);
  const earned = [];
  h.bot.on('shards:earned', (e) => earned.push(e));
  for (let round = 0; round < 25; round++) {
    for (const uid of people) await chat(h, uid);
    const robber = people[round % people.length];
    const victim = people[(round * 3 + 1) % people.length];
    if (robber !== victim) await h.slash('rob', `<@${victim}>`, { user: robber });
    assert.equal(total(h), before, `round ${round}`);
    for (const uid of people) assert.ok(Number.isInteger(bal(h, uid)) && bal(h, uid) >= 0);
    await h.advance(2 * HOUR + MIN);
  }
  assert.ok(people.some((uid) => users(h)[uid].hist.some((e) => /^Rob/.test(e[2]))), 'some robs happened');
  assert.equal(earned.length, 0, 'no shards:earned events');
  for (const uid of people) assert.equal(eco(h).seasonScore(uid), 0, 'no season points');
});

test('a rob is one storage step, so a restart keeps every Shard and the cooldowns', async () => {
  const a = await make();
  await ready(a, { [SAM]: 1000, [RILEY]: 1000, [MO]: 1000 });
  await withRandom(WIN, () => a.slash('rob', 'riley'));
  const sum = total(a);
  a.engine.scheduler.stop();
  const b = await make({ store: a.store });
  assert.equal(total(b), sum);
  assert.equal(bal(b, SAM), 1050);
  assert.equal(bal(b, RILEY), 950);
  let ans = await b.slash('rob', 'riley');
  assert.match(lastText(b, ans), /Lie low/);
  ans = await b.slash('rob', 'riley', { user: MO });
  assert.match(lastText(b, ans), /They were just robbed/);
  await b.advance(2 * HOUR);
  ans = await withRandom(WIN, () => b.slash('rob', 'riley', { user: MO }));
  assert.ok(publicReply(ans), 'chat activity survives the restart too');
});

test('the chat log for robbing stays small', async () => {
  const h = await make();
  const old = h.now() - 2 * 24 * HOUR;
  h.engine.store.update('economy', S, (d) => {
    const doc = d && typeof d === 'object' ? d : { users: {}, items: [], seq: 0, shopMsgs: [] };
    doc.chat = {};
    for (let i = 0; i < 6000; i++) doc.chat[`u${i}`] = old;
    return doc;
  }, null);
  await chat(h, RILEY);
  const kept = h.engine.store.get('economy', S, {}).chat;
  assert.ok(Object.keys(kept).length <= 4000, `${Object.keys(kept).length} kept`);
  assert.ok(kept[RILEY] > old);
});

test('help, /help economy and ways to earn all mention /rob', async () => {
  const h = await createHarness({ fakeClock: true });
  let ans = await h.slash('help', 'economy');
  assert.match(lastText(h, ans), /\/rob/);
  assert.match(lastText(h, ans), /only moves Shards/);
  assert.match(lastText(h, ans), /safe for 2 hours/);
  ans = await h.slash('help', '');
  assert.match(lastText(h, ans), /\/rob/);
  ans = await h.slash('balance', 'earn');
  assert.match(lastText(h, ans), /\/rob @sam/);
  ans = await h.slash('daily', 'earn');
  assert.match(lastText(h, ans), /\/rob @sam/);
  assert.ok(h.bot.commands.has('rob'));
  assert.equal(h.bot.commands.size, 60, 'rob takes the last free command slot');
  assert.ok(h.bot.commands.get('rob').description.length <= 100);
});

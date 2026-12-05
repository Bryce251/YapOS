import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS } from '../harness.js';
import { richList } from '../../apps/economy.js';
import { GLOBAL_KEY, allowGiver } from '../../engine/global.js';

const S = IDS.server;
const R = IDS.roles;
const G = IDS.channels.general;
const LOG = IDS.channels.modlog;
const DAY = 24 * 3600_000;
const make = (opts = {}) => createHarness({ apps: ['economy'], fakeClock: true, ...opts });
const lastText = (h, ans) => h.textOf(ans[ans.length - 1]);
const eco = (h) => h.engine.service('economy');
const bal = (h, uid) => eco(h).balance(S, uid);
const bank = (h) => eco(h).bank(S);
const userDoc = (h, uid) => h.engine.store.get('economy', GLOBAL_KEY, {}).users?.[uid];
const wallets = (h) => Object.values(h.engine.store.get('economy', GLOBAL_KEY, {}).users || {}).reduce((a, u) => a + (u.bal || 0), 0);
const supply = (h) => wallets(h) + bank(h).balance + bank(h).burned;

async function waitFor(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 5));
  }
  return fn();
}

function seedBank(h, n) {
  h.engine.store.update('economy', S, (d) => {
    const doc = d && typeof d === 'object' ? d : { users: {}, items: [], seq: 0, shopMsgs: [] };
    doc.bank = { ...(doc.bank && typeof doc.bank === 'object' ? doc.bank : {}), bal: n };
    return doc;
  }, null);
}

async function buy(h, query, user = IDS.member) {
  const ask = await h.slash('shop', `buy ${query}`, { user });
  const btn = h.findButton('Buy for', ask);
  assert.ok(btn, `a buy button for ${query}: ${lastText(h, ask)}`);
  const done = await h.clickButton(btn.label, { user, in: ask });
  return { ask, done };
}

test('an item sale puts the whole price in the server bank', async () => {
  const h = await make();
  await h.slash('shop', 'add item "Golden ticket" 200', { user: IDS.admin });
  eco(h).add(S, IDS.member, 500, 'seed');
  const { ask, done } = await buy(h, 'golden');
  assert.match(lastText(h, ask), /The price goes to this server's bank/);
  assert.match(lastText(h, done), /Bought Golden ticket/);
  assert.match(lastText(h, done), /200 💎 went to the server bank/);
  assert.equal(bal(h, IDS.member), 300);
  assert.equal(bank(h).balance, 200);
  await buy(h, 'golden');
  const b = bank(h);
  assert.equal(b.balance, 400);
  assert.equal(b.income, 400);
  assert.equal(b.burned, 0);
  assert.equal(b.history.length, 1);
  assert.equal(b.history[0].kind, 'sale');
  assert.equal(b.history[0].item, 'Golden ticket');
  assert.equal(b.history[0].n, 400);
  assert.equal(b.history[0].c, 2);
  assert.equal(bal(h, IDS.member), 100);
});

test('a role sale reaches the bank only once the role is given, and a failed grant leaves the bank alone', async () => {
  const h = await make();
  await h.slash('shop', `add role <@&${R.vip}> 500`, { user: IDS.admin });
  eco(h).add(S, IDS.member, 600, 'seed');
  const ask = await h.slash('shop', 'buy vip');
  h.fake.fail('PUT', /\/roles\//, { status: 403, times: 1 });
  const failed = await h.clickButton('Buy for 500', { user: IDS.member, in: ask });
  assert.match(lastText(h, failed), /went back to your wallet/);
  assert.equal(bal(h, IDS.member), 600);
  assert.equal(bank(h).balance, 0);
  assert.equal(bank(h).history.length, 0);
  const seen = [];
  const addRole = h.engine.bot.addRole.bind(h.engine.bot);
  h.engine.bot.addRole = async (...args) => { seen.push(bank(h).balance); return addRole(...args); };
  const { done } = await buy(h, 'vip');
  assert.match(lastText(h, done), /You now have the \*\*@VIP\*\* role/);
  assert.match(lastText(h, done), /500 💎 went to the server bank/);
  assert.deepEqual(seen, [0], 'the bank was still empty while the role was being given');
  assert.equal(bank(h).balance, 500);
  assert.equal(bal(h, IDS.member), 100);
});

test('only the bot owner sets the bank share; the rest of a sale is burned', async () => {
  const h = await make();
  await h.slash('shop', 'add item Cape 500', { user: IDS.admin });
  const set = await h.slash('economy', 'bank cut 80', { user: IDS.owner });
  assert.match(lastText(h, set), /Bank rules saved/);
  assert.match(lastText(h, set), /80% of each shop sale goes to that server's bank and 20% is burned/);
  assert.equal(eco(h).bankRules().cut, 80);
  eco(h).add(S, IDS.member, 2000, 'seed');
  const { ask, done } = await buy(h, 'cape');
  assert.match(lastText(h, ask), /80% of the price goes to this server's bank/);
  assert.match(lastText(h, done), /400 💎 went to the server bank/);
  assert.equal(bank(h).balance, 400);
  assert.equal(bank(h).burned, 100);

  const admin = await h.slash('economy', 'bank cut 50', { user: IDS.admin });
  assert.match(lastText(h, admin), /Only the bot owner can change how server banks work/);
  allowGiver(h.engine, IDS.admin);
  const giver = await h.slash('economy', 'bank 10 1k 1k', { user: IDS.admin });
  assert.match(lastText(h, giver), /Only the bot owner can change how server banks work/);
  assert.deepEqual(eco(h).bankRules(), { cut: 80, maxPay: 10000, daily: 50000 });

  await h.slash('economy', 'bank 0', { user: IDS.owner });
  const zero = await buy(h, 'cape');
  assert.doesNotMatch(lastText(h, zero.ask), /server's bank/);
  assert.doesNotMatch(lastText(h, zero.done), /went to the server bank/);
  assert.equal(bank(h).balance, 400);
  assert.equal(bank(h).burned, 600);

  const bad = await h.slash('economy', 'bank cut 150', { user: IDS.owner });
  assert.match(lastText(h, bad), /That share didn't work/);
  const badLimit = await h.slash('economy', 'bank daily 0', { user: IDS.owner });
  assert.match(lastText(h, badLimit), /That limit didn't work/);
  const named = await h.slash('economy', 'bank cut 90% daily 20k', { user: IDS.owner });
  assert.match(lastText(h, named), /Bank rules saved/);
  assert.deepEqual(eco(h).bankRules(), { cut: 90, maxPay: 10000, daily: 20000 });
  const show = await h.slash('economy', 'bank', { user: IDS.owner });
  assert.match(lastText(h, show), /Server banks/);
  assert.match(lastText(h, show), /\/economy bank 100 10k 50k/);
});

test('the Server banks form is for the bot owner only', async () => {
  const h = await make();
  const panel = await h.slash('economy', '', { user: IDS.owner });
  assert.match(lastText(h, panel), /Shop and bank/);
  assert.equal(panel[panel.length - 1].embeds[0].fields.length, 10);
  const btn = h.findButton('Server banks', panel);
  assert.ok(btn);
  const form = await h.click(btn.custom_id, { user: IDS.owner, messageId: btn.messageId });
  assert.match(lastText(h, form), /Server banks/);
  const saved = await h.submit('yo:economy:banksave', { cut: '75', max: '5k', daily: '20k' }, { user: IDS.owner });
  assert.match(lastText(h, saved), /Bank rules saved/);
  assert.deepEqual(eco(h).bankRules(), { cut: 75, maxPay: 5000, daily: 20000 });
  allowGiver(h.engine, IDS.admin);
  const sneaky = await h.submit('yo:economy:banksave', { cut: '0', max: '1', daily: '1' }, { user: IDS.admin });
  assert.match(lastText(h, sneaky), /Only the bot owner/);
  const sneakyForm = await h.click('yo:economy:bankform', { user: IDS.admin });
  assert.match(lastText(h, sneakyForm), /Only the bot owner/);
  const member = await h.submit('yo:economy:banksave', { cut: '0', max: '1', daily: '1' }, { user: IDS.member });
  assert.match(lastText(h, member), /Only admins/);
  assert.deepEqual(eco(h).bankRules(), { cut: 75, maxPay: 5000, daily: 20000 });
});

test('sales, refunds and payouts never create or lose Shards', async () => {
  const h = await make();
  await h.slash('shop', `add role <@&${R.vip}> 500`, { user: IDS.admin });
  await h.slash('shop', 'add item Cape 300', { user: IDS.admin });
  eco(h).add(S, IDS.member, 5000, 'seed');
  eco(h).add(S, IDS.member2, 700, 'seed');
  const start = supply(h);
  await buy(h, 'cape');
  assert.equal(supply(h), start);
  const ask = await h.slash('shop', 'buy vip');
  h.fake.fail('PUT', /\/roles\//, { status: 403, times: 1 });
  await h.clickButton('Buy for 500', { user: IDS.member, in: ask });
  assert.equal(supply(h), start);
  await buy(h, 'vip');
  assert.equal(supply(h), start);
  await h.slash('economy', 'bank cut 50', { user: IDS.owner });
  await buy(h, 'cape', IDS.member2);
  assert.equal(supply(h), start);
  await h.slash('shop', `bank pay <@${IDS.member2}> 300 thanks`, { user: IDS.admin });
  await h.slash('shop', `bank pay <@${IDS.member}> 5000`, { user: IDS.admin });
  await h.slash('shop', `bank pay <@${IDS.member}> 650`, { user: IDS.admin });
  assert.equal(bank(h).balance, 0);
  assert.equal(supply(h), start);
  assert.equal(bank(h).paid, 950);
  assert.equal(bank(h).burned, 150);
});

test('a typed payout moves exactly that much, replies in public and goes to the mod log', async () => {
  const h = await make();
  h.engine.settings.patchCore(S, { logChannel: LOG });
  seedBank(h, 1000);
  const before = bal(h, IDS.member);
  const ans = await h.slash('shop', `bank pay <@${IDS.member}> 200 event prize`, { user: IDS.admin });
  const last = ans[ans.length - 1];
  assert.equal(last.type, 'reply');
  assert.match(h.textOf(last), /Alex paid Sam from the bank/);
  assert.match(h.textOf(last), /\*\*200\*\* Shards 💎 sent/);
  assert.match(h.textOf(last), /Reason: event prize/);
  assert.match(h.textOf(last), /The bank has 800 💎 left/);
  assert.equal(bank(h).balance, 800);
  assert.equal(bal(h, IDS.member), before + 200);
  const hist = userDoc(h, IDS.member).hist;
  assert.equal(hist[hist.length - 1][1], 200);
  assert.equal(hist[hist.length - 1][2], 'Server bank: event prize');
  await h.settle();
  const log = h.textOf(h.lastSent(LOG));
  assert.match(log, /Bank payout/);
  assert.match(log, /Alex/);
  assert.match(log, /Sam/);
  assert.match(log, /event prize/);
  const entry = bank(h).history.at(-1);
  assert.deepEqual({ kind: entry.kind, n: entry.n, by: entry.by, to: entry.to, bn: entry.bn, tn: entry.tn, r: entry.r }, { kind: 'pay', n: 200, by: IDS.admin, to: IDS.member, bn: 'Alex', tn: 'Sam', r: 'event prize' });
});

test('payouts are transfers: no earned events, no season score, no bank on the leaderboard', async () => {
  const h = await make();
  seedBank(h, 1000);
  let earned = 0;
  h.bot.on('shards:earned', () => { earned++; });
  const season = eco(h).seasonScore(IDS.member);
  await h.slash('shop', `bank pay <@${IDS.member}> 300`, { user: IDS.admin });
  await h.settle();
  assert.equal(bal(h, IDS.member), 300);
  assert.equal(earned, 0);
  assert.equal(eco(h).seasonScore(IDS.member), season);
  const ids = richList(h.engine).map((x) => x.id);
  assert.deepEqual(ids, [IDS.member]);
  assert.ok(!eco(h).ranked(S).some((x) => x.id === S));
});

test('bad payouts are refused in plain words and change nothing', async () => {
  const h = await make();
  seedBank(h, 1000);
  const tries = [
    ['bank pay @sam 0', /That amount didn't work/],
    ['bank pay @sam -5', /Pay who, and how much/],
    ['bank pay @sam 1.5', /That amount didn't work/],
    ['bank pay @sam abc', /Pay who, and how much/],
    ['bank pay 200', /Pay who, and how much/],
    ['bank pay zzzzqqq 200', /couldn't find them/],
    [`bank pay <@${IDS.bot}> 50`, /Bots can't take Shards/],
    [`bank pay <@${IDS.admin}> 50`, /can't pay yourself/],
    ['bank pay @sam 5000', /The bank doesn't have that much/],
  ];
  for (const [args, re] of tries) {
    const ans = await h.slash('shop', args, { user: IDS.admin });
    assert.match(lastText(h, ans), re, args);
    assert.equal(bank(h).balance, 1000, args);
    assert.equal(bal(h, IDS.member), 0, args);
    assert.equal(bal(h, IDS.admin), 0, args);
  }
  assert.equal(bank(h).history.length, 0);
  const own = await h.slash('shop', `bank pay <@${IDS.owner}> 50 my own work`, { user: IDS.owner });
  assert.match(lastText(h, own), /Jolli paid Jolli from the bank/);
  assert.equal(bal(h, IDS.owner), 50);
  assert.equal(bank(h).balance, 950);
});

test('members need the bank manager role, which only admins set', async () => {
  const h = await make();
  h.engine.settings.patchCore(S, { logChannel: LOG });
  seedBank(h, 1000);
  const none = await h.slash('shop', 'bank pay @riley 10', { user: IDS.member });
  assert.match(lastText(h, none), /🔒 Admins only/);
  assert.match(lastText(h, none), /\/shop bank role @Treasurer/);
  const notMine = await h.slash('shop', `bank role <@&${R.gamer}>`, { user: IDS.member });
  assert.match(lastText(h, notMine), /Only admins/);
  assert.equal(bank(h).role, null);
  const set = await h.slash('shop', `bank role <@&${R.gamer}>`, { user: IDS.admin });
  assert.match(lastText(h, set), /Bank manager role saved/);
  assert.match(lastText(h, set), /@Gamer/);
  assert.equal(bank(h).role, R.gamer);
  await h.settle();
  assert.match(h.textOf(h.lastSent(LOG)), /let \*\*@Gamer\*\* pay from the server bank/);
  const info = await h.slash('shop', 'bank role', { user: IDS.admin });
  assert.match(lastText(h, info), /People with \*\*@Gamer\*\* can pay/);
  h.fake.memberOf(S, IDS.member2).roles.push(R.gamer);
  h.engine.perms.invalidate();
  const paid = await h.slash('shop', 'bank pay @sam 10', { user: IDS.member2 });
  assert.match(lastText(h, paid), /Riley paid Sam from the bank/);
  assert.equal(bal(h, IDS.member), 10);
  const still = await h.slash('shop', 'bank pay @riley 10', { user: IDS.member });
  assert.match(lastText(h, still), /Only admins and people with the bank manager role/);
  assert.match(lastText(h, still), /🔒 Admins and bank managers only/);
  const peek = await h.slash('shop', 'bank', { user: IDS.member });
  assert.match(lastText(h, peek), /admins and bank managers pay members from it/);
  const panel = await h.slash('shop', 'bank', { user: IDS.member2 });
  assert.match(lastText(h, panel), /Admins and @Gamer/);
  const off = await h.slash('shop', 'bank role off', { user: IDS.admin });
  assert.match(lastText(h, off), /Bank manager role removed/);
  assert.equal(bank(h).role, null);
  const after = await h.slash('shop', 'bank pay @sam 10', { user: IDS.member2 });
  assert.match(lastText(h, after), /🔒 Admins only/);
  assert.equal(bal(h, IDS.member), 10);
  assert.equal(bank(h).balance, 990);
  const missing = await h.slash('shop', 'bank role zzzzqq', { user: IDS.admin });
  assert.match(lastText(h, missing), /couldn't find that role/);
});

test('payout and daily limits hold for admins; the bot owner has none', async () => {
  const h = await make();
  seedBank(h, 100000);
  const big = await h.slash('shop', 'bank pay @sam 10001', { user: IDS.admin });
  assert.match(lastText(h, big), /That payout is too big/);
  assert.match(lastText(h, big), /10,000 💎/);
  const ownerAsk = await h.slash('shop', 'bank pay @sam 20k', { user: IDS.owner });
  await h.clickButton('Pay 20,000', { user: IDS.owner, in: ownerAsk });
  assert.equal(bal(h, IDS.member), 20000);
  await h.slash('economy', 'bank 100 10k 15k', { user: IDS.owner });
  const first = await h.slash('shop', 'bank pay @sam 10000', { user: IDS.admin });
  await h.clickButton('Pay 10,000', { user: IDS.admin, in: first });
  assert.equal(bal(h, IDS.member), 30000);
  const over = await h.slash('shop', 'bank pay @sam 6000', { user: IDS.admin });
  assert.match(lastText(h, over), /Daily bank limit reached/);
  assert.match(lastText(h, over), /5,000 💎 more today/);
  assert.match(lastText(h, over), /15,000 💎 a day/);
  const panel = await h.slash('shop', 'bank', { user: IDS.admin });
  assert.match(lastText(h, panel), /5,000 of 15,000 left/);
  await h.advance(DAY);
  const next = await h.slash('shop', 'bank pay @sam 6000', { user: IDS.admin });
  assert.match(lastText(h, next), /Big payout/);
  await h.clickButton('Pay 6,000', { user: IDS.admin, in: next });
  assert.equal(bal(h, IDS.member), 36000);
  assert.equal(bank(h).balance, 64000);
});

test('big payouts ask first; only the payer confirms, and only once', async () => {
  const h = await make();
  seedBank(h, 5000);
  const ask = await h.slash('shop', 'bank pay @sam 2,000 prize', { user: IDS.admin });
  assert.match(lastText(h, ask), /Big payout/);
  assert.match(lastText(h, ask), /The bank will have 3,000 💎 left/);
  assert.equal(bal(h, IDS.member), 0);
  const btn = h.findButton('Pay 2,000', ask);
  const stranger = await h.click(btn.custom_id, { user: IDS.member2 });
  assert.match(lastText(h, stranger), /Not yours|Not your panel/);
  assert.equal(bank(h).balance, 5000);
  const done = await h.clickButton('Pay 2,000', { user: IDS.admin, in: ask });
  assert.match(lastText(h, done), /Alex paid Sam from the bank/);
  assert.equal(bal(h, IDS.member), 2000);
  assert.equal(bank(h).balance, 3000);
  const twice = await h.click(btn.custom_id, { user: IDS.admin });
  assert.match(lastText(h, twice), /Already handled/);
  assert.equal(bank(h).balance, 3000);
  const ask2 = await h.slash('shop', 'bank pay @sam 1500', { user: IDS.admin });
  const cancel = await h.clickButton('Cancel', { user: IDS.admin, in: ask2 });
  assert.match(lastText(h, cancel), /Nothing was paid from the bank/);
  assert.equal(bank(h).balance, 3000);
  const ask3 = await h.slash('shop', 'bank pay @sam 1500', { user: IDS.admin });
  seedBank(h, 100);
  const late = await h.clickButton('Pay 1,500', { user: IDS.admin, in: ask3 });
  assert.match(lastText(h, late), /The bank doesn't have that much/);
  assert.equal(bank(h).balance, 100);
  assert.equal(bal(h, IDS.member), 2000);
});

test('two admins paying at once can never overdraw the bank', async () => {
  const h = await make();
  h.addSecondAdmin();
  seedBank(h, 300);
  const [a, b] = await Promise.all([
    h.slash('shop', `bank pay <@${IDS.member}> 200`, { user: IDS.admin }),
    h.slash('shop', `bank pay <@${IDS.member2}> 200`, { user: IDS.admin2 }),
  ]);
  const texts = [lastText(h, a), lastText(h, b)];
  assert.equal(texts.filter((t) => /paid .* from the bank/.test(t)).length, 1, texts.join(' | '));
  assert.equal(texts.filter((t) => /doesn't have that much/.test(t)).length, 1, texts.join(' | '));
  assert.equal(bank(h).balance, 100);
  assert.equal(bal(h, IDS.member) + bal(h, IDS.member2), 200);
});

test('the shop card has a Server bank button: members see the balance, admins get the panel and form', async () => {
  const h = await make();
  await h.slash('shop', 'add item Cape 300', { user: IDS.admin });
  seedBank(h, 1000);
  const shop = await h.slash('shop', '');
  const member = await h.clickButton('Server bank', { user: IDS.member2, in: shop });
  assert.match(lastText(h, member), /This server's bank has 1,000 💎/);
  assert.equal(h.allButtons(member).length, 0);
  const admin = await h.clickButton('Server bank', { user: IDS.admin, in: shop });
  const text = lastText(h, admin);
  assert.match(text, /Test Town bank/);
  assert.match(text, /1,000 Shards 💎/);
  assert.match(text, /Admins only/);
  const pay = h.findButton('Pay someone', admin);
  assert.ok(pay);
  assert.ok(h.findButton('History', admin));
  const form = await h.click(pay.custom_id, { user: IDS.admin, messageId: pay.messageId });
  assert.equal(form[0].type, 'modal');
  assert.match(lastText(h, form), /Pay from the bank/);
  const saved = await h.submit('yo:economy:bankpaysave', { user: '@sam', amount: '150', reason: 'helper of the week' }, { user: IDS.admin });
  assert.match(lastText(h, saved), /Alex paid Sam from the bank/);
  assert.equal(bal(h, IDS.member), 150);
  assert.equal(bank(h).balance, 850);
  const memberForm = await h.click('yo:economy:bankpayform', { user: IDS.member });
  assert.match(lastText(h, memberForm), /🔒 Admins only/);
  const memberSave = await h.submit('yo:economy:bankpaysave', { user: '@riley', amount: '100', reason: '' }, { user: IDS.member });
  assert.match(lastText(h, memberSave), /🔒 Admins only/);
  assert.equal(bank(h).balance, 850);
});

test('without modals the pay form asks in chat', async () => {
  const h = await make();
  seedBank(h, 1000);
  h.engine.caps.mark(S, 'modals', false);
  const panel = await h.slash('shop', 'bank', { user: IDS.admin });
  const pay = h.findButton('Pay someone', panel);
  const done = h.click(pay.custom_id, { user: IDS.admin, messageId: pay.messageId });
  const answers = ['@riley', '75', 'skip'];
  for (let i = 0; i < answers.length; i++) {
    assert.ok(await waitFor(() => h.sent(G).filter((m) => m.content.startsWith(`<@${IDS.admin}>`)).length === i + 1), `question ${i + 1} asked`);
    await h.message(answers[i], { user: IDS.admin });
  }
  await done;
  await h.settle();
  assert.ok(await waitFor(() => bal(h, IDS.member2) === 75));
  assert.equal(bank(h).balance, 925);
  assert.match(h.textOf(h.lastSent(G)), /Alex paid Riley from the bank/);
});

test('bank history keeps the last 100 entries', async () => {
  const h = await make();
  await h.slash('shop', 'add item Cape 10', { user: IDS.admin });
  await h.slash('shop', 'add item Hat 20', { user: IDS.admin });
  const t0 = h.now() - 200 * DAY;
  h.engine.store.update('economy', S, (d) => {
    d.bank = { bal: 0, hist: Array.from({ length: 99 }, (_, i) => ({ kind: 'sale', at: t0 + i * DAY, n: 1, item: `Old ${i}`, c: 1 })), days: {}, role: null, income: 99, paid: 0, burned: 0 };
    return d;
  }, null);
  eco(h).add(S, IDS.member, 1000, 'seed');
  await buy(h, 'cape');
  await buy(h, 'hat');
  await buy(h, 'cape');
  const hist = bank(h).history;
  assert.equal(hist.length, 100);
  assert.equal(hist[0].item, 'Old 2');
  assert.deepEqual(hist.slice(-3).map((e) => e.item), ['Cape', 'Hat', 'Cape']);
  const view = await h.slash('shop', 'bank history', { user: IDS.admin });
  const text = lastText(h, view);
  assert.match(text, /Bank history/);
  assert.match(text, /the last 100 entries are kept/);
  assert.ok(text.split('\n').filter((l) => l.startsWith('🛒')).length <= 20);
});

test('the bank stays when YapOS leaves the server or the app is uninstalled', async () => {
  const h = await make();
  await h.slash('shop', 'add item Cape 300', { user: IDS.admin });
  eco(h).add(S, IDS.member, 300, 'seed');
  await buy(h, 'cape');
  assert.equal(bank(h).balance, 300);
  await h.event('server_remove', { server_id: S });
  assert.equal(bank(h).balance, 300);
  h.engine.settings.setEnabled(S, 'economy', false);
  assert.equal(bank(h).balance, 300);
  const off = await h.slash('shop', 'bank', { user: IDS.admin });
  assert.match(lastText(h, off), /isn't installed/);
  h.engine.settings.setEnabled(S, 'economy', true);
  assert.equal(bank(h).balance, 300);
  assert.equal(bank(h).history.length, 1);
});

test('a full wallet refuses a payout and the bank keeps its Shards', async () => {
  const h = await make();
  seedBank(h, 500);
  const max = eco(h).maxBalance();
  h.engine.store.update('economy', GLOBAL_KEY, (d) => {
    d.users[IDS.member] = { bal: max, streak: 0, lastDaily: 0, lastWork: 0, inv: {}, hist: [], seen: 0 };
    return d;
  }, null);
  const ans = await h.slash('shop', 'bank pay @sam 100', { user: IDS.admin });
  assert.match(lastText(h, ans), /Their wallet is full/);
  assert.match(lastText(h, ans), /Nothing was paid/);
  assert.equal(bank(h).balance, 500);
  assert.equal(bank(h).paid, 0);
  assert.equal(bal(h, IDS.member), max);
});

test('history, /yap bank and unknown words', async () => {
  const h = await make();
  seedBank(h, 400);
  const denied = await h.slash('shop', 'bank history', { user: IDS.member });
  assert.match(lastText(h, denied), /🔒 Admins only/);
  const empty = await h.slash('shop', 'bank history', { user: IDS.admin });
  assert.match(lastText(h, empty), /No Shards have moved yet/);
  await h.slash('shop', 'bank pay @sam 50 cleanup crew', { user: IDS.admin });
  const hist = await h.slash('shop', 'bank log', { user: IDS.admin });
  assert.match(lastText(h, hist), /−50 💎 · Alex paid Sam · cleanup crew · just now/);
  const yapMember = await h.slash('yap', 'bank', { user: IDS.member });
  assert.match(lastText(h, yapMember), /This server's bank has 350 💎/);
  const yapAdmin = await h.slash('yap', 'treasury', { user: IDS.admin });
  assert.ok(h.findButton('Pay someone', yapAdmin));
  const yapPay = await h.slash('yap', 'bank pay @riley 25', { user: IDS.admin });
  assert.match(lastText(h, yapPay), /Alex paid Riley from the bank/);
  const typo = await h.slash('shop', 'bank paay @sam 5', { user: IDS.admin });
  assert.match(lastText(h, typo), /I didn't get that/);
  assert.match(lastText(h, typo), /Did you mean \*\*pay\*\*/);
  const chat = await h.message('!shop bank', { user: IDS.member });
  assert.ok(chat);
  await h.settle();
  assert.match(h.textOf(h.lastSent(G)), /This server's bank has 325 💎/);
  assert.equal(bank(h).balance, 325);
});

test('an empty shop still shows the Server bank button once the bank holds Shards', async () => {
  const h = await make();
  const bare = await h.slash('shop', '');
  assert.match(lastText(h, bare), /shop is empty/);
  assert.equal(h.allButtons(bare).length, 0);
  seedBank(h, 40);
  const shop = await h.slash('shop', '');
  assert.match(lastText(h, shop), /shop is empty/);
  const admin = await h.clickButton('Server bank', { user: IDS.admin, in: shop });
  assert.match(lastText(h, admin), /40 Shards 💎/);
  assert.ok(h.findButton('Pay someone', admin));
});

test('every payout reaches the mod log, even when the server is busy', async () => {
  const h = await make();
  h.addSecondAdmin();
  h.engine.settings.patchCore(S, { logChannel: LOG });
  seedBank(h, 1000);
  for (let i = 0; i < 26; i++) h.engine.budget.send({ serverId: S, channelId: G, content: `busy ${i}` }).catch(() => {});
  await h.settle();
  const coalesced = h.engine.budget.stats.coalesced;
  const queued = h.engine.budget.queued;
  await h.slash('shop', `bank pay <@${IDS.member}> 10 first`, { user: IDS.admin });
  await h.slash('shop', `bank pay <@${IDS.member2}> 20 second`, { user: IDS.admin2 });
  await h.slash('shop', `bank pay <@${IDS.owner}> 30 third`, { user: IDS.owner });
  assert.equal(h.engine.budget.stats.coalesced, coalesced, 'no payout log was replaced by a later one');
  assert.equal(h.engine.budget.queued, queued + 3, 'all three payout logs wait their turn');
  assert.equal(bank(h).balance, 940);
});

test('the server owner paying themselves from the bank is logged', async () => {
  const h = await make();
  h.engine.settings.patchCore(S, { logChannel: LOG });
  seedBank(h, 1000);
  await h.slash('shop', `bank pay <@${IDS.owner}> 30 my own prize`, { user: IDS.owner });
  await h.settle();
  const log = h.textOf(h.lastSent(LOG));
  assert.match(log, /Bank payout/);
  assert.match(log, /\*\*Jolli\*\* paid .* to \*\*Jolli\*\*/);
  assert.match(log, /my own prize/);
  assert.equal(bal(h, IDS.owner), 30);
  assert.equal(bank(h).history.at(-1).by, IDS.owner);
  assert.equal(bank(h).history.at(-1).to, IDS.owner);
});

test('the pay form only takes the amount from the amount box', async () => {
  const h = await make();
  seedBank(h, 1000);
  const words = await h.submit('yo:economy:bankpaysave', { user: '@sam', amount: 'lots', reason: '500 for the raffle' }, { user: IDS.admin });
  assert.match(lastText(h, words), /That amount didn't work/);
  const blank = await h.submit('yo:economy:bankpaysave', { user: '@sam', amount: '', reason: '300 for the raffle' }, { user: IDS.admin });
  assert.match(lastText(h, blank), /Pay who, and how much/);
  const numberName = await h.submit('yo:economy:bankpaysave', { user: '7', amount: '40', reason: '' }, { user: IDS.admin });
  assert.doesNotMatch(lastText(h, numberName), /paid/);
  assert.equal(bank(h).balance, 1000);
  assert.equal(bal(h, IDS.member), 0);
  const ok = await h.submit('yo:economy:bankpaysave', { user: '@sam', amount: '1,000', reason: '2 weeks of help' }, { user: IDS.admin });
  assert.match(lastText(h, ok), /Alex paid Sam from the bank/);
  assert.match(lastText(h, ok), /Reason: 2 weeks of help/);
  assert.equal(bal(h, IDS.member), 1000);
  assert.equal(bank(h).balance, 0);
  assert.equal(userDoc(h, IDS.member).hist.at(-1)[2], 'Server bank: 2 weeks of help');
});

test('only the bot owner skips the payout limits, not admins people can give Shards', async () => {
  const h = await make();
  seedBank(h, 100000);
  allowGiver(h.engine, IDS.admin);
  const big = await h.slash('shop', 'bank pay @sam 10001', { user: IDS.admin });
  assert.match(lastText(h, big), /That payout is too big/);
  await h.slash('economy', 'bank 100 10k 12k', { user: IDS.owner });
  const first = await h.slash('shop', 'bank pay @sam 10000', { user: IDS.admin });
  await h.clickButton('Pay 10,000', { user: IDS.admin, in: first });
  const over = await h.slash('shop', 'bank pay @sam 2001', { user: IDS.admin });
  assert.match(lastText(h, over), /Daily bank limit reached/);
  const panel = await h.slash('shop', 'bank', { user: IDS.admin });
  assert.match(lastText(h, panel), /2,000 of 12,000 left/);
  assert.equal(bal(h, IDS.member), 10000);
  assert.equal(bank(h).balance, 90000);
  const owner = await h.slash('shop', 'bank pay @sam 50000', { user: IDS.owner });
  await h.clickButton('Pay 50,000', { user: IDS.owner, in: owner });
  assert.equal(bal(h, IDS.member), 60000);
  assert.equal(bank(h).balance, 40000);
});

test('bank managers pay members but change nothing else and never pay themselves', async () => {
  const h = await make();
  seedBank(h, 1000);
  await h.slash('shop', `bank role <@&${R.gamer}>`, { user: IDS.admin });
  h.fake.memberOf(S, IDS.member2).roles.push(R.gamer);
  h.engine.perms.invalidate();
  const self = await h.slash('shop', `bank pay <@${IDS.member2}> 50`, { user: IDS.member2 });
  assert.match(lastText(h, self), /can't pay yourself/);
  const role = await h.slash('shop', 'bank role off', { user: IDS.member2 });
  assert.match(lastText(h, role), /Only admins|Admins only/);
  assert.equal(bank(h).role, R.gamer);
  const rules = await h.slash('economy', 'bank 0 1 1', { user: IDS.member2 });
  assert.doesNotMatch(lastText(h, rules), /Bank rules saved/);
  const form = await h.submit('yo:economy:banksave', { cut: '0', max: '1', daily: '1' }, { user: IDS.member2 });
  assert.doesNotMatch(lastText(h, form), /Bank rules saved/);
  assert.deepEqual(eco(h).bankRules(), { cut: 100, maxPay: 10000, daily: 50000 });
  assert.equal(bal(h, IDS.member2), 0);
  assert.equal(bank(h).balance, 1000);
});

test('payouts to people outside the server are refused', async () => {
  const h = await make();
  seedBank(h, 1000);
  const ghost = '9b0c7f1e-0000-4000-8000-00000000abcd';
  const ans = await h.slash('shop', `bank pay <@${ghost}> 50`, { user: IDS.admin });
  assert.match(lastText(h, ans), /isn't in this server|couldn't find them/);
  assert.equal(bank(h).balance, 1000);
  assert.equal(userDoc(h, ghost), undefined);
});

test('a server that leaves and comes back finds its bank as it was', async () => {
  const h = await make();
  seedBank(h, 700);
  await h.slash('shop', 'bank pay @sam 100 before', { user: IDS.admin });
  const before = bank(h);
  await h.event('server_remove', { server_id: S });
  await h.event('server_add', { id: S, server_id: S, name: 'Test Town', member_count: 5 });
  await h.settle();
  assert.deepEqual(bank(h), before);
  await h.slash('shop', 'bank pay @sam 100 after', { user: IDS.admin });
  assert.equal(bank(h).balance, 500);
  assert.equal(bal(h, IDS.member), 200);
});

test('a damaged bank record reads as safe values and never pays out more than it holds', async () => {
  const h = await make();
  const put = (b) => h.engine.store.update('economy', S, (d) => {
    const doc = d && typeof d === 'object' ? d : { users: {}, items: [], seq: 0, shopMsgs: [] };
    doc.bank = b;
    return doc;
  }, null);
  for (const junk of ['lots', 42, [1, 2], null, { bal: 'many', hist: 'x', days: [1], role: 7, income: -3, paid: NaN, burned: Infinity }, { bal: -500 }, { bal: Infinity }]) {
    put(junk);
    const b = bank(h);
    assert.equal(b.balance, 0, JSON.stringify(junk));
    assert.ok(Number.isSafeInteger(b.income) && b.income >= 0);
    assert.ok(Number.isSafeInteger(b.burned) && b.burned >= 0);
    assert.deepEqual(b.history, []);
    assert.equal(b.role, null);
    const ans = await h.slash('shop', 'bank pay @sam 1', { user: IDS.admin });
    assert.match(lastText(h, ans), /doesn't have that much/, JSON.stringify(junk));
    assert.equal(bal(h, IDS.member), 0);
  }
  put({ bal: 250.9, hist: [{ kind: 'pay', at: 'soon', n: 5 }, { kind: 'sale', at: 1, n: -4 }, { kind: 'mint', at: 1, n: 9 }, { kind: 'sale', at: 1, n: 3, item: 'Ok', c: 1 }], days: { [IDS.admin]: { d: 'bad', n: 99999 } } });
  assert.equal(bank(h).balance, 250);
  assert.equal(bank(h).history.length, 1);
  const tooMuch = await h.slash('shop', 'bank pay @sam 251', { user: IDS.admin });
  assert.match(lastText(h, tooMuch), /doesn't have that much/);
  await h.slash('shop', 'bank pay @sam 250', { user: IDS.admin });
  assert.equal(bal(h, IDS.member), 250);
  assert.equal(bank(h).balance, 0);
});

test('a long run of sales, failed grants, cut changes and payouts keeps every Shard accounted for', async () => {
  const h = await make();
  h.addSecondAdmin();
  await h.slash('shop', `add role <@&${R.vip}> 333`, { user: IDS.admin });
  await h.slash('shop', 'add item Cape 97', { user: IDS.admin });
  await h.slash('shop', 'add item Hat 41', { user: IDS.admin });
  eco(h).add(S, IDS.member, 50000, 'seed');
  eco(h).add(S, IDS.member2, 50000, 'seed');
  const start = supply(h);
  let seed = 7;
  const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const cuts = [100, 0, 33, 67, 99, 1, 50];
  for (let i = 0; i < 40; i++) {
    const step = rand(5);
    if (step === 0) {
      await h.slash('economy', `bank cut ${cuts[rand(cuts.length)]}`, { user: IDS.owner });
    } else if (step === 1) {
      await buy(h, rand(2) ? 'cape' : 'hat', rand(2) ? IDS.member : IDS.member2);
    } else if (step === 2) {
      h.fake.memberOf(S, IDS.member).roles = h.fake.memberOf(S, IDS.member).roles.filter((r) => r !== R.vip);
      h.engine.perms.invalidate();
      const ask = await h.slash('shop', 'buy vip', { user: IDS.member });
      if (rand(2)) h.fake.fail('PUT', /\/roles\//, { status: 403, times: 1 });
      const btn = h.findButton('Buy for', ask);
      if (btn) await h.clickButton(btn.label, { user: IDS.member, in: ask });
    } else if (step === 3) {
      const n = 1 + rand(400);
      await Promise.all([
        h.slash('shop', `bank pay <@${IDS.member}> ${n}`, { user: IDS.admin2 }),
        h.slash('shop', `bank pay <@${IDS.member2}> ${n}`, { user: IDS.admin }),
      ]);
    } else {
      await h.slash('shop', `bank pay <@${IDS.member2}> ${1 + rand(900)}`, { user: IDS.owner });
    }
    const b = bank(h);
    assert.equal(supply(h), start, `step ${i}`);
    assert.ok(b.balance >= 0 && Number.isSafeInteger(b.balance), `step ${i}`);
    assert.equal(b.income, b.balance + b.paid, `step ${i}`);
  }
  assert.ok(bank(h).income > 0);
  assert.ok(bank(h).paid > 0);
});

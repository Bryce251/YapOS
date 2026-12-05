import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BANK_HISTORY_MAX, BANK_CAP, BANK_DEFAULTS, bankRules, blankBank, fixBank, bankShare, utcDay, paidToday, addSale, debitBank, bankLines, bankDigest } from '../../engine/bank.js';
import { HARD_CAP } from '../../engine/limits.js';

const T = Date.parse('2026-11-07T12:00:00Z');
const DAY = 24 * 3600_000;
const pay = (over = {}) => ({ amount: 100, by: 'u1', byName: 'Alex', to: 'u2', toName: 'Sam', reason: 'prize', t: T, daily: 1000, ...over });

test('bank rules fall back to the defaults and clamp numbers', () => {
  assert.deepEqual(BANK_DEFAULTS, { cut: 100, maxPay: 10000, daily: 50000 });
  assert.ok(Object.isFrozen(BANK_DEFAULTS));
  assert.deepEqual(bankRules(), { cut: 100, maxPay: 10000, daily: 50000 });
  assert.deepEqual(bankRules(null), { cut: 100, maxPay: 10000, daily: 50000 });
  assert.deepEqual(bankRules({ bankCut: '50', bankMaxPay: 'lots', bankDaily: NaN }), { cut: 100, maxPay: 10000, daily: 50000 });
  assert.deepEqual(bankRules({ bankCut: 150, bankMaxPay: -5, bankDaily: Infinity }), { cut: 100, maxPay: 1, daily: 50000 });
  assert.deepEqual(bankRules({ bankCut: -3, bankMaxPay: 2.9, bankDaily: 7.5 }), { cut: 0, maxPay: 2, daily: 7 });
  assert.deepEqual(bankRules({ bankCut: 80.9, bankMaxPay: HARD_CAP * 10, bankDaily: 20000 }), { cut: 80, maxPay: HARD_CAP, daily: 20000 });
});

test('bank share rounds down and stays inside the price', () => {
  assert.equal(bankShare(500, 100), 500);
  assert.equal(bankShare(500, 0), 0);
  assert.equal(bankShare(10, 33), 3);
  assert.equal(bankShare(500, 80), 400);
  assert.equal(bankShare(7, 50), 3);
  assert.equal(bankShare(-10, 100), 0);
  assert.equal(bankShare(100, 250), 100);
  assert.equal(bankShare(100, -5), 0);
  assert.equal(bankShare('abc', 50), 0);
  assert.equal(bankShare(99.9, 100), 99);
});

test('utc days and payouts today', () => {
  assert.equal(utcDay(T), '2026-11-07');
  assert.equal(utcDay(Date.parse('2026-11-07T23:59:59Z')), '2026-11-07');
  assert.equal(utcDay(Date.parse('2026-11-08T00:00:00Z')), '2026-11-08');
  const bank = blankBank();
  bank.days.u1 = { d: '2026-11-07', n: 300 };
  assert.equal(paidToday(bank, 'u1', T), 300);
  assert.equal(paidToday(bank, 'u1', T + DAY), 0);
  assert.equal(paidToday(bank, 'u2', T), 0);
  assert.equal(paidToday(null, 'u1', T), 0);
});

test('a sale credits the bank and same-day sales of one item fold into one line', () => {
  const bank = blankBank();
  assert.equal(addSale(bank, { amount: 200, item: 'Golden ticket', t: T }), 200);
  assert.equal(addSale(bank, { amount: 200, item: 'Golden ticket', t: T + 60_000 }), 200);
  assert.equal(bank.bal, 400);
  assert.equal(bank.income, 400);
  assert.equal(bank.burned, 0);
  assert.equal(bank.hist.length, 1);
  assert.deepEqual(bank.hist[0], { kind: 'sale', at: T + 60_000, n: 400, item: 'Golden ticket', c: 2 });
  addSale(bank, { amount: 50, item: 'VIP', t: T + 120_000 });
  addSale(bank, { amount: 200, item: 'Golden ticket', t: T + 180_000 });
  assert.equal(bank.hist.length, 3, 'a different item in between starts a new line');
  addSale(bank, { amount: 200, item: 'Golden ticket', t: T + DAY });
  assert.equal(bank.hist.length, 4, 'the next UTC day starts a new line');
  assert.equal(bank.hist[3].c, 1);
});

test('a sale with a burned part and an empty share', () => {
  const bank = blankBank();
  assert.equal(addSale(bank, { amount: 400, burned: 100, item: 'VIP', t: T }), 400);
  assert.equal(bank.burned, 100);
  assert.equal(addSale(bank, { amount: 0, burned: 500, item: 'VIP', t: T }), 0);
  assert.equal(bank.burned, 600);
  assert.equal(bank.hist.length, 1, 'nothing credited adds no line');
  assert.equal(addSale(bank, { amount: -5, item: 'VIP', t: T }), 0);
  assert.equal(bank.bal, 400);
});

test('the bank caps at the safe limit and burns the rest', () => {
  const bank = blankBank();
  bank.bal = BANK_CAP - 10;
  assert.equal(addSale(bank, { amount: 50, item: 'Thing', t: T }), 10);
  assert.equal(bank.bal, BANK_CAP);
  assert.equal(bank.burned, 40);
  assert.equal(addSale(bank, { amount: 5, item: 'Thing', t: T }), 0);
  assert.equal(bank.burned, 45);
});

test('history keeps the last 100 entries', () => {
  const bank = blankBank();
  for (let i = 0; i < 130; i++) addSale(bank, { amount: 1, item: `Item ${i}`, t: T + i });
  assert.equal(bank.hist.length, BANK_HISTORY_MAX);
  assert.equal(bank.hist[0].item, 'Item 30');
  assert.equal(bank.hist[99].item, 'Item 129');
  assert.equal(bank.bal, 130);
});

test('debit refuses bad amounts, a short bank and the daily limit without changing anything', () => {
  const bank = blankBank();
  bank.bal = 500;
  const before = JSON.stringify(bank);
  for (const amount of [0, -5, 1.5, NaN, '100', Infinity, Number.MAX_SAFE_INTEGER + 2]) assert.deepEqual(debitBank(bank, pay({ amount })), { bad: true }, String(amount));
  assert.deepEqual(debitBank(bank, pay({ amount: 501 })), { short: 500 });
  bank.days.u1 = { d: '2026-11-07', n: 950 };
  const withDay = JSON.stringify(bank);
  assert.deepEqual(debitBank(bank, pay({ amount: 100 })), { overDaily: 50, daily: 1000 });
  bank.days.u1.n = 1200;
  assert.deepEqual(debitBank(bank, pay({ amount: 1 })), { overDaily: 0, daily: 1000 });
  bank.days.u1.n = 950;
  assert.equal(JSON.stringify(bank), withDay);
  delete bank.days.u1;
  assert.equal(JSON.stringify(bank), before);
});

test('a debit moves the balance, counts the day and writes history', () => {
  const bank = blankBank();
  bank.bal = 500;
  bank.days.old = { d: '2026-11-06', n: 99 };
  bank.days.u3 = { d: '2026-11-07', n: 10 };
  const r = debitBank(bank, pay({ amount: 200, reason: 'event prize' }));
  assert.deepEqual(r, { ok: true, bal: 300, left: 800 });
  assert.equal(bank.paid, 200);
  assert.deepEqual(bank.days, { u3: { d: '2026-11-07', n: 10 }, u1: { d: '2026-11-07', n: 200 } }, 'old days are pruned');
  assert.deepEqual(bank.hist[0], { kind: 'pay', at: T, n: 200, by: 'u1', bn: 'Alex', to: 'u2', tn: 'Sam', r: 'event prize' });
  assert.deepEqual(debitBank(bank, pay({ amount: 300, daily: null })), { ok: true, bal: 0, left: null });
  assert.deepEqual(debitBank(bank, pay({ amount: 1, daily: null })), { short: 0 });
  assert.equal(bank.bal, 0);
  const long = debitBank(Object.assign(blankBank(), { bal: 10 }), pay({ amount: 1, byName: 'x'.repeat(50), toName: 'y'.repeat(50), reason: 'z'.repeat(90) }));
  assert.equal(long.ok, true);
});

test('fixBank survives garbage', () => {
  for (const raw of [null, undefined, 5, 'bank', [1, 2], true]) assert.deepEqual(fixBank(raw), blankBank());
  const raw = {
    bal: -50, income: 'lots', paid: 12.7, burned: Infinity, role: '  ',
    hist: [null, 5, { kind: 'sale', at: T, n: 5, item: 'A', c: 1 }, { kind: 'steal', at: T, n: 5 }, { kind: 'pay', at: 'later', n: 5 }, { kind: 'pay', at: T, n: -1 }, { kind: 'pay', at: T, n: 2.5 }, [1]],
    days: { a: { d: '2026-11-07', n: 5 }, b: { d: 'yesterday', n: 5 }, c: null, d: { d: '2026-11-07', n: -1 } },
    extra: 'kept',
  };
  const fixed = fixBank(raw);
  assert.equal(fixed, raw, 'the same object comes back');
  assert.equal(fixed.bal, 0);
  assert.equal(fixed.income, 0);
  assert.equal(fixed.paid, 12);
  assert.equal(fixed.burned, 0);
  assert.equal(fixed.role, null);
  assert.equal(fixed.hist.length, 1);
  assert.deepEqual(fixed.days, { a: { d: '2026-11-07', n: 5 } });
  assert.deepEqual(fixBank({ bal: 1e300, days: [], hist: 'no', role: 'r1' }), { bal: BANK_CAP, days: {}, hist: [], role: 'r1', income: 0, paid: 0, burned: 0 });
  const many = fixBank({ hist: Array.from({ length: 150 }, (_, i) => ({ kind: 'sale', at: T + i, n: 1, item: `I${i}`, c: 1 })) });
  assert.equal(many.hist.length, BANK_HISTORY_MAX);
  assert.equal(many.hist[0].item, 'I50');
});

test('bank lines and the dashboard digest read newest first', () => {
  const bank = blankBank();
  assert.deepEqual(bankLines(bank, T), []);
  assert.equal(bankDigest(bank, T), 'Nothing yet');
  addSale(bank, { amount: 1500, item: 'VIP', t: T - 2 * 3600_000 });
  addSale(bank, { amount: 1500, item: 'VIP', t: T - 2 * 3600_000 });
  debitBank(bank, pay({ amount: 200, t: T - 30_000, reason: 'event prize' }));
  debitBank(bank, pay({ amount: 50, t: T, reason: '' }));
  const lines = bankLines(bank, T);
  assert.deepEqual(lines, [
    '💸 −50 💎 · Alex paid Sam · just now',
    '💸 −200 💎 · Alex paid Sam · event prize · just now',
    '🛒 +3,000 💎 · 2 sales of VIP · 2h ago',
  ]);
  assert.deepEqual(bankLines(bank, T, 1), ['💸 −50 💎 · Alex paid Sam · just now']);
  assert.equal(bankDigest(bank, T, 2), '−50 💎 · Alex paid Sam · just now / −200 💎 · Alex paid Sam · event prize · just now');
  const one = blankBank();
  addSale(one, { amount: 5, item: 'Pin', t: T });
  assert.equal(bankDigest(one, T + 3 * 60_000), '+5 💎 · 1 sale of Pin · 3m ago');
});

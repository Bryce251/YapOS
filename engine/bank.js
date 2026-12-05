import { HARD_CAP } from './limits.js';
import { clip, formatDuration } from './parse.js';
import { CURRENCY } from './global.js';

export const BANK_HISTORY_MAX = 100;
export const BANK_CAP = Number.MAX_SAFE_INTEGER;
export const BANK_DEFAULTS = Object.freeze({ cut: 100, maxPay: 10000, daily: 50000 });

const DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const fmt = (n) => Math.trunc(Number(n) || 0).toLocaleString('en-US');

function ruleNumber(v, lo, hi, fallback) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, Math.floor(v)));
}

export function bankRules(cfg = {}) {
  const c = plain(cfg) ? cfg : {};
  return {
    cut: ruleNumber(c.bankCut, 0, 100, BANK_DEFAULTS.cut),
    maxPay: ruleNumber(c.bankMaxPay, 1, HARD_CAP, BANK_DEFAULTS.maxPay),
    daily: ruleNumber(c.bankDaily, 1, HARD_CAP, BANK_DEFAULTS.daily),
  };
}

export function blankBank() {
  return { bal: 0, hist: [], days: {}, role: null, income: 0, paid: 0, burned: 0 };
}

function count(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(BANK_CAP, Math.floor(n));
}

const goodEntry = (e) => plain(e) && (e.kind === 'sale' || e.kind === 'pay') && Number.isFinite(e.at) && Number.isSafeInteger(e.n) && e.n >= 0;

export function fixBank(raw) {
  if (!plain(raw)) return blankBank();
  const bank = raw;
  for (const k of ['bal', 'income', 'paid', 'burned']) bank[k] = count(bank[k]);
  bank.hist = Array.isArray(bank.hist) ? bank.hist.filter(goodEntry) : [];
  if (bank.hist.length > BANK_HISTORY_MAX) bank.hist.splice(0, bank.hist.length - BANK_HISTORY_MAX);
  const days = {};
  if (plain(bank.days)) {
    for (const [uid, v] of Object.entries(bank.days)) {
      if (!uid || !plain(v) || typeof v.d !== 'string' || !DAY_SHAPE.test(v.d) || !Number.isSafeInteger(v.n) || v.n < 0) continue;
      days[uid] = { d: v.d, n: v.n };
    }
  }
  bank.days = days;
  bank.role = typeof bank.role === 'string' && bank.role.trim() ? bank.role : null;
  return bank;
}

export function bankShare(price, cut) {
  const p = Math.max(0, Math.floor(Number(price) || 0));
  const c = Math.max(0, Math.min(100, Math.floor(Number(cut) || 0)));
  const share = Math.floor((p * c) / 100);
  return Math.max(0, Math.min(p, share));
}

export function utcDay(t) {
  const n = Number(t);
  return new Date(Number.isFinite(n) ? n : 0).toISOString().slice(0, 10);
}

export function paidToday(bank, uid, t) {
  const e = bank?.days?.[uid];
  return e && e.d === utcDay(t) ? Math.max(0, Math.floor(Number(e.n) || 0)) : 0;
}

function trim(bank) {
  if (bank.hist.length > BANK_HISTORY_MAX) bank.hist.splice(0, bank.hist.length - BANK_HISTORY_MAX);
}

export function addSale(bank, { amount, burned = 0, item, t } = {}) {
  const a = Math.max(0, Math.floor(Number(amount) || 0));
  const credited = Math.max(0, Math.min(a, BANK_CAP - bank.bal));
  bank.bal += credited;
  bank.income = Math.min(BANK_CAP, bank.income + credited);
  bank.burned = Math.min(BANK_CAP, bank.burned + Math.max(0, Math.floor(Number(burned) || 0)) + (a - credited));
  if (credited > 0) {
    const name = clip(String(item || 'Item'), 40);
    const last = bank.hist[bank.hist.length - 1];
    if (last && last.kind === 'sale' && last.item === name && utcDay(last.at) === utcDay(t)) {
      last.n += credited;
      last.c = (Number.isSafeInteger(last.c) && last.c > 0 ? last.c : 1) + 1;
      last.at = t;
    } else {
      bank.hist.push({ kind: 'sale', at: t, n: credited, item: name, c: 1 });
    }
    trim(bank);
  }
  return credited;
}

export function debitBank(bank, { amount, by, byName, to, toName, reason = '', t, daily = null } = {}) {
  if (!Number.isSafeInteger(amount) || amount <= 0) return { bad: true };
  if (bank.bal < amount) return { short: bank.bal };
  const before = paidToday(bank, by, t);
  if (daily !== null && before + amount > daily) return { overDaily: Math.max(0, daily - before), daily };
  bank.bal -= amount;
  bank.paid = Math.min(BANK_CAP, bank.paid + amount);
  const day = utcDay(t);
  for (const [uid, e] of Object.entries(bank.days)) if (e?.d !== day) delete bank.days[uid];
  bank.days[by] = { d: day, n: before + amount };
  bank.hist.push({ kind: 'pay', at: t, n: amount, by, bn: clip(byName, 32), to, tn: clip(toName, 32), r: clip(reason, 60) });
  trim(bank);
  return { ok: true, bal: bank.bal, left: daily === null ? null : daily - (before + amount) };
}

const agoOf = (now, at) => (now - at < 60_000 ? 'just now' : `${formatDuration(now - at)} ago`);

function entryParts(e, now) {
  const ago = agoOf(now, e.at);
  if (e.kind === 'sale') {
    const c = Number.isSafeInteger(e.c) && e.c > 0 ? e.c : 1;
    return ['🛒', `+${fmt(e.n)} ${CURRENCY.emoji} · ${c} sale${c === 1 ? '' : 's'} of ${e.item || 'Item'} · ${ago}`];
  }
  return ['💸', `−${fmt(e.n)} ${CURRENCY.emoji} · ${e.bn || 'someone'} paid ${e.tn || 'someone'}${e.r ? ` · ${e.r}` : ''} · ${ago}`];
}

function newest(bank, limit) {
  const list = Array.isArray(bank?.hist) ? bank.hist : [];
  const n = Math.max(0, Math.floor(Number(limit) || 0));
  return list.slice(Math.max(0, list.length - n)).reverse();
}

export function bankLines(bank, now, limit = 20) {
  return newest(bank, limit).map((e) => entryParts(e, now).join(' '));
}

export function bankDigest(bank, now, limit = 4) {
  const lines = newest(bank, limit).map((e) => entryParts(e, now)[1]);
  return lines.length ? lines.join(' / ') : 'Nothing yet';
}

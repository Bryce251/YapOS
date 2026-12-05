import { PROMPTS, HAY_CATS } from '../../data/haystack.js';
import { cleanText, hidesWords, plainKey, editDistance } from '../text.js';
import { seededRandom } from '../daily.js';

export { PROMPTS, HAY_CATS };

export const HAY_PICKS_MAX = 8;
export const ANSWER_MAX = 32;
export const KEY_MAX = 40;
export const PRIOR_SHARE = Object.freeze({ 1: 0.3, 2: 0.1, 3: 0.03 });
export const PRIOR_WEIGHT = 25;
export const ROOM_BONUS = 25;
export const DAILY_PROMPTS = 3;
export const DAILY_PICKS = 5;
export const DAILY_TIMER = 40;
export const POINT_STEPS = Object.freeze([
  Object.freeze([0.3, 50, 'Common']),
  Object.freeze([0.15, 100, 'Popular']),
  Object.freeze([0.07, 150, 'Uncommon']),
  Object.freeze([0.03, 200, 'Rare']),
  Object.freeze([0.01, 250, 'Very rare']),
  Object.freeze([0, 300, 'Needle']),
]);
export const KEY_RE = /^[a-z0-9]{1,40}$/;

const byId = new Map(PROMPTS.map((p) => [p.id, p]));
const built = new Map();
let bank = null;

function bankKeys() {
  if (bank) return bank;
  bank = new Set();
  for (const p of PROMPTS) for (const row of p.a) for (const text of [row[0], ...row.slice(2)]) bank.add(answerKey(text));
  bank.delete('');
  return bank;
}

export function promptById(id) {
  return typeof id === 'string' ? byId.get(id) || null : null;
}

export function promptIndex(id) {
  return PROMPTS.findIndex((p) => p.id === id);
}

function foldPlural(k) {
  if (k.length > 4 && k.endsWith('ies')) return `${k.slice(0, -3)}y`;
  if (k.length > 4 && /(s|x|z|ch|sh)es$/.test(k)) return k.slice(0, -2);
  if (k.length > 3 && k.endsWith('s') && !k.endsWith('ss')) return k.slice(0, -1);
  return k;
}

export function answerKey(text) {
  const raw = String(text ?? '')
    .replace(/\+/g, ' plus ')
    .replace(/#/g, ' sharp ');
  const k = plainKey(raw).replace(/ /g, '');
  if (!k) return '';
  return foldPlural(k).slice(0, KEY_MAX);
}

function index(prompt) {
  if (!prompt) return null;
  const was = built.get(prompt.id);
  if (was) return was;
  const exact = new Map();
  const keys = [];
  const names = [];
  const tiers = [];
  const near = [];
  prompt.a.forEach((row, i) => {
    const k = answerKey(row[0]);
    keys.push(k);
    names.push(row[0]);
    tiers.push(row[1]);
    for (const text of [row[0], ...row.slice(2)]) {
      const key = answerKey(text);
      if (key && !exact.has(key)) exact.set(key, i);
    }
  });
  prompt.a.forEach((row, i) => {
    for (const text of [row[0], ...row.slice(2)]) {
      for (const extra of [`${text}s`, `${text}es`]) {
        const key = answerKey(extra);
        if (key && !exact.has(key) && !bankKeys().has(key)) exact.set(key, i);
      }
    }
  });
  const no = new Set();
  for (const text of prompt.no || []) {
    const key = answerKey(text);
    if (key && !exact.has(key)) no.add(key);
  }
  for (const [key, i] of exact) near.push([key, i]);
  for (const key of no) near.push([key, -1]);
  const out = { exact, keys, names, tiers, no, near, at: new Map(keys.map((k, i) => [k, i])) };
  built.set(prompt.id, out);
  return out;
}

export function answerKeys(promptId) {
  const ix = index(promptById(promptId));
  return ix ? ix.keys.slice() : [];
}

export function displayOf(promptId, key) {
  const ix = index(promptById(promptId));
  if (!ix || typeof key !== 'string') return null;
  const i = ix.at.get(key);
  return i === undefined ? null : ix.names[i];
}

export function answerAt(promptId, i) {
  const ix = index(promptById(promptId));
  if (!ix || !Number.isInteger(i) || i < 0 || i >= ix.keys.length) return null;
  return { k: ix.keys[i], name: ix.names[i], tier: ix.tiers[i] };
}

export function answerIndex(promptId, key) {
  const ix = index(promptById(promptId));
  if (!ix || typeof key !== 'string') return -1;
  const i = ix.at.get(key);
  return i === undefined ? -1 : i;
}

export function tierOf(promptId, key) {
  const ix = index(typeof promptId === 'string' ? promptById(promptId) : promptId);
  if (!ix) return 0;
  const i = ix.at.get(key);
  return i === undefined ? 0 : ix.tiers[i];
}

function allowance(n) {
  if (n >= 9) return 2;
  if (n >= 5) return 1;
  return 0;
}

const WRONG = Object.freeze({ k: null, name: null, code: 'wrong' });

export function judgeAnswer(promptId, raw) {
  const ix = index(promptById(promptId));
  const text = cleanText(typeof raw === 'string' ? raw : '', ANSWER_MAX);
  const k = answerKey(text);
  if (!text || !k) return { k: null, name: null, code: 'blank' };
  if (hidesWords(text)) return { k: null, name: null, code: 'hidden' };
  if (!ix) return { ...WRONG };
  const hit = ix.exact.get(k);
  if (hit !== undefined) return { k: ix.keys[hit], name: ix.names[hit], code: 'ok' };
  if (ix.no.has(k) || bankKeys().has(k)) return { ...WRONG };
  let best = Infinity;
  let found = new Set();
  for (const [key, i] of ix.near) {
    const allow = allowance(Math.min(k.length, key.length));
    if (!allow) continue;
    const d = editDistance(k, key, allow);
    if (d > allow) continue;
    if (d < best) {
      best = d;
      found = new Set([i]);
    } else if (d === best) found.add(i);
  }
  if (found.size !== 1) return { ...WRONG };
  const i = [...found][0];
  if (i < 0) return { ...WRONG };
  return { k: ix.keys[i], name: ix.names[i], code: 'ok' };
}

export function cleanStats(raw, promptId = null) {
  const out = { plays: 0, counts: {} };
  if (!raw || typeof raw !== 'object') return out;
  const plays = Number(raw.plays);
  out.plays = Number.isInteger(plays) && plays > 0 ? Math.min(plays, 1e9) : 0;
  const ix = promptId ? index(promptById(promptId)) : null;
  const counts = raw.counts && typeof raw.counts === 'object' && !Array.isArray(raw.counts) ? raw.counts : {};
  for (const [key, v] of Object.entries(counts)) {
    if (!KEY_RE.test(key)) continue;
    if (ix && !ix.at.has(key)) continue;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) continue;
    out.counts[key] = Math.min(n, out.plays);
  }
  for (const key of Object.keys(out.counts)) if (!out.counts[key]) delete out.counts[key];
  return out;
}

export function statsShare(prompt, key, stats) {
  const p = typeof prompt === 'string' ? promptById(prompt) : prompt;
  const tier = tierOf(p, key) || 3;
  const p0 = PRIOR_SHARE[tier];
  const s = stats && typeof stats === 'object' ? stats : {};
  const counts = s.counts && typeof s.counts === 'object' ? s.counts : {};
  const n = Math.max(0, Number(counts[key]) || 0);
  const plays = Math.max(0, Number(s.plays) || 0);
  return (n + PRIOR_WEIGHT * p0) / (plays + PRIOR_WEIGHT);
}

export function stepOf(share) {
  const x = Number.isFinite(share) ? share : 0;
  for (let i = 0; i < POINT_STEPS.length; i += 1) if (x >= POINT_STEPS[i][0]) return i;
  return POINT_STEPS.length - 1;
}

export function pointsFor(share) {
  return POINT_STEPS[stepOf(share)][1];
}

export function labelFor(points) {
  const row = POINT_STEPS.find((r) => r[1] === points);
  return row ? row[2] : '';
}

export function pipsFor(points) {
  const i = POINT_STEPS.findIndex((r) => r[1] === points);
  return i < 0 ? 0 : i + 1;
}

function shuffled(list, random) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1)) % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function dailyPrompts(date) {
  const random = seededRandom(`haystack:${date}`);
  const order = shuffled(PROMPTS, random);
  const out = [];
  const cats = new Set();
  for (const p of order) {
    if (out.length >= DAILY_PROMPTS) break;
    if (cats.has(p.cat)) continue;
    cats.add(p.cat);
    out.push(p.id);
  }
  for (const p of order) {
    if (out.length >= DAILY_PROMPTS) break;
    if (!out.includes(p.id)) out.push(p.id);
  }
  return out;
}

function statsFrom(statsById, id) {
  if (!statsById) return cleanStats(null);
  const raw = statsById instanceof Map ? statsById.get(id) : statsById[id];
  return cleanStats(raw, id);
}

export function scoreDaily(date, answers, statsById) {
  const ids = dailyPrompts(date);
  const list = Array.isArray(answers) ? answers : [];
  let score = 0;
  const rows = [];
  const hits = {};
  ids.forEach((id, pi) => {
    const stats = statsFrom(statsById, id);
    const seen = new Set();
    const picks = [];
    for (let j = 0; j < DAILY_PICKS; j += 1) {
      const raw = list[pi * DAILY_PICKS + j];
      const r = judgeAnswer(id, typeof raw === 'string' ? raw : '');
      if (r.code !== 'ok' || seen.has(r.k)) {
        picks.push({ k: null, pts: 0 });
        continue;
      }
      seen.add(r.k);
      const pts = pointsFor(statsShare(id, r.k, stats));
      score += pts;
      picks.push({ k: r.k, pts });
    }
    hits[id] = [...seen];
    rows.push({ p: id, picks });
  });
  return { score, rows, hits };
}

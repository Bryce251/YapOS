import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { room } from './activity-kit.test.js';
import { installDom, FakeEvent } from './dom-shim.js';
import { jsonBytes, MAX_VALUE_BYTES } from '../web/activity/js/limits.js';
import { decodeTerm } from '../web/activity/js/filter.js';
import { hidesWords } from '../web/activity/js/text.js';
import { dayKey } from '../web/activity/js/daily.js';
import { PROMPTS, HAY_CATS } from '../web/activity/data/haystack.js';
import * as core from '../web/activity/js/games/haystack-core.js';
import { setRareFetch, resetRare, loadStats, cachedStats, postTally, configureRare, RARE_URL, RARE_FAIL_MS, RARE_TTL_MS } from '../web/activity/js/games/haystack-rare.js';
import haystack, { KEY, REV, REVEAL_MS, GRACE_MS, LATE_MIN_MS, ROOM_BONUS, scoreSheets, topShares, missedGems, pickPrompt, promptPool } from '../web/activity/js/games/haystack.js';
import { createHaystackView, footText, localCheck, hsMoment, SHEET } from '../web/activity/js/views/haystack.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const activity = path.join(here, '..', 'web', 'activity');
const BANNED = [new RegExp('\\b(' + ['dmbvef', 'bouispqjd'].map((w) => [...w].map((c) => String.fromCharCode(c.charCodeAt(0) - 1)).join('')).join('|') + ')\\b', 'i'), /\bAI\b/, /\bgenerated\b/i];
const BRITISH = /\b(colour|favourite|centre|theatre|grey)\b/i;
const CALL_MAX = 64 * 1024;
const RUDE = decodeTerm('jybd');

function st(r) {
  return r.hub.state[KEY];
}

function slotOf(e) {
  return e.snapshot().meSlot;
}

async function settle(r, ms = 300) {
  for (let i = 0; i < 6; i += 1) await new Promise((done) => setImmediate(done));
  await r.clock.advance(ms);
}

async function startGame(n = 3, settings = {}) {
  const r = room(n, { games: [haystack] });
  await r.clock.advance(500);
  const host = r.engines[0];
  assert.equal(host.lobby.pick('haystack'), true);
  for (const [k, v] of Object.entries(settings)) assert.equal(host.lobby.setting(k, v), true, k);
  assert.equal(host.lobby.start().ok, true);
  await settle(r);
  return r;
}

function names(promptId) {
  return core.promptById(promptId).a.map((row) => row[0]);
}

function fits(r, label) {
  assert.deepEqual(r.hub.violations, [], label);
  let total = 0;
  for (const [k, v] of Object.entries(r.hub.state)) {
    const n = jsonBytes(v);
    total += n + k.length;
    assert.ok(n <= MAX_VALUE_BYTES, `${label}: ${k} is ${n} bytes`);
  }
  assert.ok(Object.keys(r.hub.state).length <= 256, label);
  assert.ok(total <= CALL_MAX, `${label}: ${total} bytes in the call`);
}

function statsFetch(calls, plays = 1000) {
  return async (url, init = {}) => {
    calls.push({ url, init });
    const id = url.slice(RARE_URL.length);
    if (init.method === 'POST') return { ok: true, status: 201, json: async () => ({ ok: true }) };
    const keys = core.answerKeys(id);
    return { ok: true, status: 200, json: async () => ({ p: id, plays, counts: { [keys[0]]: Math.round(plays * 0.9), [keys[1]]: Math.round(plays * 0.5) } }) };
  };
}

function all(root) {
  const out = [];
  const walk = (n) => {
    for (const c of n.children || []) {
      out.push(c);
      walk(c);
    }
  };
  walk(root);
  return out;
}

test('the prompt bank is big, original, varied and well formed', () => {
  assert.ok(PROMPTS.length >= 64, String(PROMPTS.length));
  assert.ok(HAY_CATS.length >= 6 && HAY_CATS.length <= 8);
  const ids = new Set();
  let short = 0;
  let wide = 0;
  for (const p of PROMPTS) {
    assert.match(p.id, /^[a-z0-9-]{2,32}$/, p.id);
    assert.equal(ids.has(p.id), false, p.id);
    ids.add(p.id);
    assert.ok(p.p.length <= 60, p.p);
    assert.ok(typeof p.e === 'string' && p.e.length, p.id);
    assert.ok(HAY_CATS.some((c) => c.id === p.cat), p.id);
    assert.ok(p.a.length >= 8, p.id);
    if (p.a.length < 25) short += 1;
    if (p.a.length >= 40) wide += 1;
    const keys = new Set();
    for (const row of p.a) {
      assert.ok([1, 2, 3].includes(row[1]), `${p.id} ${row[0]}`);
      assert.equal(BRITISH.test(row[0]), false, `${p.id} ${row[0]} uses a British spelling`);
      for (const text of [row[0], ...row.slice(2)]) {
        const k = core.answerKey(text);
        assert.ok(k, `${p.id} ${text}`);
        assert.equal(keys.has(k), false, `${p.id} has two answers that read as "${text}"`);
        keys.add(k);
        assert.ok(text.length <= core.ANSWER_MAX, `${p.id} ${text}`);
        assert.equal(hidesWords(text), false, `${p.id} ${text}`);
        for (const re of BANNED) assert.doesNotMatch(text, re, `${p.id} ${text}`);
      }
    }
    for (const n of p.no || []) assert.equal(keys.has(core.answerKey(n)), false, `${p.id} lists ${n} as wrong and right`);
    for (const re of BANNED) assert.doesNotMatch(p.p, re);
    assert.equal(hidesWords(p.p), false, p.p);
  }
  assert.ok(short <= 4, `${short} short prompts`);
  assert.ok(wide >= PROMPTS.length / 2, `${wide} prompts with 40+ answers`);
  for (const c of HAY_CATS) assert.ok(PROMPTS.filter((p) => p.cat === c.id).length >= 8, c.id);
  assert.equal(new Set(PROMPTS.map((p) => p.p)).size, PROMPTS.length);
});

test('every answer and alias judges to its own answer and every near miss judges wrong', () => {
  for (const p of PROMPTS) {
    for (const row of p.a) {
      const k = core.answerKey(row[0]);
      for (const text of [row[0], ...row.slice(2)]) {
        const r = core.judgeAnswer(p.id, text);
        assert.equal(r.code, 'ok', `${p.id} ${text}`);
        assert.equal(r.k, k, `${p.id} ${text}`);
        assert.equal(r.name, row[0]);
      }
    }
    for (const n of p.no || []) assert.equal(core.judgeAnswer(p.id, n).code, 'wrong', `${p.id} ${n}`);
  }
  const keys = core.answerKeys('fruit');
  assert.equal(keys.length, core.promptById('fruit').a.length);
  assert.equal(core.displayOf('fruit', 'banana'), 'Banana');
  assert.equal(core.displayOf('fruit', 'nope'), null);
  assert.equal(core.promptById('nope'), null);
  assert.deepEqual(core.answerKeys('nope'), []);
});

test('answers are judged with case, accents, articles, plurals and small typos', () => {
  const ok = (p, t, name) => {
    const r = core.judgeAnswer(p, t);
    assert.equal(r.code, 'ok', `${p} ${t}`);
    assert.equal(r.name, name, `${p} ${t}`);
  };
  const wrong = (p, t) => assert.equal(core.judgeAnswer(p, t).code, 'wrong', `${p} ${t}`);
  ok('fruit', 'BANANA', 'Banana');
  ok('fruit', '  the apple ', 'Apple');
  ok('fruit', 'Cherries', 'Cherry');
  ok('fruit', 'mangoes', 'Mango');
  ok('fruit', 'banan', 'Banana');
  ok('fruit', 'pitaya', 'Dragon fruit');
  ok('vegetable', 'jalapeno', 'Jalapeño');
  ok('vegetable', 'Jalapeño', 'Jalapeño');
  ok('dessert', 'cookies', 'Cookie');
  ok('europe', 'The Netherlands', 'Netherlands');
  ok('europe', 'holland', 'Netherlands');
  ok('mammal', 'mice', 'Mouse');
  ok('code', 'c++', 'C++');
  ok('code', 'C#', 'C#');
  ok('code', 'c', 'C');
  ok('color', 'grey', 'Gray');
  ok('pasta', 'tortelini', 'Tortellini');
  ok('africa', 'Zambia', 'Zambia');
  ok('africa', 'Gambia', 'Gambia');
  wrong('fruit', 'fog');
  wrong('fruit', 'potato');
  wrong('fruit', 'peanut');
  wrong('insect', 'spider');
  wrong('insect', 'spiders');
  wrong('usstate', 'washington dc');
  wrong('europe', 'australia');
  wrong('rhyme', 'cat');
  wrong('tree', 'beach');
  wrong('africa', 'nigera');
  assert.equal(core.judgeAnswer('fruit', '   ').code, 'blank');
  assert.equal(core.judgeAnswer('fruit', null).code, 'blank');
  assert.equal(core.judgeAnswer('fruit', '!!!').code, 'blank');
  assert.equal(core.judgeAnswer('fruit', RUDE).code, 'hidden');
  assert.equal(core.judgeAnswer('nope', 'apple').code, 'wrong');
  assert.equal(core.answerKey('Brussels Sprouts'), core.answerKey('brussels sprout'));
  assert.equal(core.answerKey(''), '');
  assert.ok(core.answerKey('x'.repeat(90)).length <= 40);
});

test('a real word from another prompt never sneaks in as a typo of a right answer', () => {
  const wrong = (p, t) => assert.equal(core.judgeAnswer(p, t).code, 'wrong', `${p} ${t}`);
  wrong('bird', 'moose');
  wrong('mammal', 'goose');
  wrong('bird', 'carrot');
  wrong('vegetable', 'parrot');
  wrong('fruit', 'perch');
  wrong('fish', 'peach');
  wrong('dogbreed', 'eagle');
  wrong('bird', 'beagle');
  wrong('dessert', 'mouse');
  wrong('greek', 'pie');
  wrong('rhyme', 'plate');
  const bank = new Set();
  for (const p of PROMPTS) p.a.forEach((row, i) => i % 5 === 0 && bank.add(row[0]));
  for (const p of PROMPTS) {
    const own = new Set();
    for (const row of p.a) for (const text of [row[0], ...row.slice(2)]) own.add(core.answerKey(text));
    for (const word of bank) {
      if (own.has(core.answerKey(word))) continue;
      assert.equal(core.judgeAnswer(p.id, word).code, 'wrong', `${p.id} ${word}`);
    }
  }
  const ok = (p, t, name) => assert.equal(core.judgeAnswer(p, t).name, name, `${p} ${t}`);
  ok('fruit', 'banan', 'Banana');
  ok('bird', 'pengin', 'Penguin');
  ok('dogbreed', 'beagles', 'Beagle');
});

test('rarity shares use priors until enough plays, and points rise as answers get rarer', () => {
  const fruit = core.promptById('fruit');
  const none = { plays: 0, counts: {} };
  assert.equal(core.statsShare(fruit, 'apple', none), core.PRIOR_SHARE[1]);
  assert.equal(core.statsShare('fruit', core.answerKey('Dragon fruit'), none), core.PRIOR_SHARE[3]);
  assert.equal(core.statsShare(fruit, 'apple', null), core.PRIOR_SHARE[1]);
  const busy = { plays: 5000, counts: { apple: 4000 } };
  assert.ok(core.statsShare(fruit, 'apple', busy) > 0.7);
  assert.ok(core.statsShare(fruit, 'banana', busy) < 0.01);
  let last = Infinity;
  for (const share of [1, 0.5, 0.3, 0.2, 0.15, 0.1, 0.07, 0.05, 0.03, 0.02, 0.01, 0.005, 0]) {
    const pts = core.pointsFor(share);
    assert.ok(pts >= (last === Infinity ? 0 : 0));
    if (last !== Infinity) assert.ok(pts >= last, `${share}`);
    last = pts;
  }
  assert.equal(core.pointsFor(0.9), 50);
  assert.equal(core.pointsFor(0), 300);
  assert.equal(core.pointsFor(core.PRIOR_SHARE[1]), 50);
  assert.equal(core.pointsFor(core.PRIOR_SHARE[2]), 150);
  assert.equal(core.pointsFor(core.PRIOR_SHARE[3]), 200);
  assert.equal(core.labelFor(300), 'Needle');
  assert.equal(core.labelFor(50), 'Common');
  assert.equal(core.labelFor(7), '');
  assert.equal(core.pipsFor(50), 1);
  assert.equal(core.pipsFor(300), 6);
});

test('stats from the network are cleaned', () => {
  assert.deepEqual(core.cleanStats(null), { plays: 0, counts: {} });
  assert.deepEqual(core.cleanStats({ plays: -3, counts: { apple: 2 } }), { plays: 0, counts: {} });
  const clean = core.cleanStats({ plays: 10, counts: { apple: 4, banana: 'x', 'BAD KEY': 3, cherry: -1, mango: 99, zzzz: 2 } }, 'fruit');
  assert.deepEqual(clean, { plays: 10, counts: { apple: 4, mango: 10 } });
  assert.deepEqual(core.cleanStats({ plays: 3.5, counts: [] }), { plays: 0, counts: {} });
});

test('daily prompts are the same for everyone, three distinct ones from different categories', () => {
  const a = core.dailyPrompts('2026-12-05');
  assert.deepEqual(a, core.dailyPrompts('2026-12-05'));
  assert.equal(a.length, core.DAILY_PROMPTS);
  assert.equal(new Set(a).size, 3);
  assert.equal(new Set(a.map((id) => core.promptById(id).cat)).size, 3);
  let differs = 0;
  for (let d = 1; d <= 20; d += 1) if (core.dailyPrompts(`2026-11-${String(d).padStart(2, '0')}`).join() !== a.join()) differs += 1;
  assert.ok(differs >= 19);
});

test('daily scoring counts each right answer once and scores by rarity', () => {
  const date = '2026-12-05';
  const ids = core.dailyPrompts(date);
  const answers = Array(15).fill('');
  const first = names(ids[0]);
  answers[0] = first[0];
  answers[1] = first[0].toUpperCase();
  answers[2] = 'zzzz not real';
  answers[3] = first[first.length - 1];
  const second = names(ids[1]);
  answers[5] = second[1];
  const offline = core.scoreDaily(date, answers, {});
  assert.equal(offline.rows.length, 3);
  assert.equal(offline.rows[0].picks.length, 5);
  assert.equal(offline.rows[0].picks[1].k, null, 'a repeat counts once');
  assert.equal(offline.rows[0].picks[2].pts, 0);
  assert.deepEqual(offline.hits[ids[0]].sort(), [core.answerKey(first[0]), core.answerKey(first[first.length - 1])].sort());
  const expect = [first[0], first[first.length - 1]].reduce((t, n) => t + core.pointsFor(core.statsShare(ids[0], core.answerKey(n), null)), 0) + core.pointsFor(core.statsShare(ids[1], core.answerKey(second[1]), null));
  assert.equal(offline.score, expect);
  const k0 = core.answerKey(first[0]);
  const busy = core.scoreDaily(date, answers, { [ids[0]]: { plays: 1000, counts: { [k0]: 990 } } });
  assert.equal(busy.rows[0].picks[0].pts, 50);
  const map = core.scoreDaily(date, answers, new Map([[ids[0], { plays: 1000, counts: { [k0]: 990 } }]]));
  assert.equal(map.score, busy.score);
  assert.equal(core.scoreDaily(date, null, null).score, 0);
});

test('the rarity client is offline by default and never throws', async (t) => {
  resetRare();
  t.after(resetRare);
  assert.equal(await loadStats('fruit'), null);
  assert.equal(await postTally('fruit', 2, { apple: 1 }), false);
  assert.equal(cachedStats('fruit'), null);
  configureRare({ win: {} });
  assert.equal(await loadStats('fruit'), null);
  let at = 1000;
  const calls = [];
  setRareFetch(statsFetch(calls), { now: () => at });
  const got = await loadStats('fruit');
  assert.equal(got.plays, 1000);
  assert.equal(calls[0].url, '/api/activity/haystack/fruit');
  assert.equal(calls[0].init.credentials, 'same-origin');
  await loadStats('fruit');
  assert.equal(calls.length, 1, 'cached for ten minutes');
  at += RARE_TTL_MS + 1;
  await loadStats('fruit');
  assert.equal(calls.length, 2);
  assert.equal(await loadStats('not-a-prompt'), null);
  assert.equal(calls.length, 2);
  assert.equal(await postTally('fruit', 2, { apple: 2, banana: 1 }), true);
  const post = calls[2];
  assert.equal(post.init.method, 'POST');
  assert.deepEqual(JSON.parse(post.init.body), { players: 2, hits: { apple: 2, banana: 1 } });
  assert.equal(cachedStats('fruit').plays, 1002);
  assert.equal(await postTally('fruit', 2, { apple: 3 }), false, 'more finds than players');
  assert.equal(await postTally('fruit', 2, { notafruit: 1 }), false);
  assert.equal(await postTally('fruit', 0, {}), false);
  assert.equal(calls.length, 3);
  setRareFetch(async () => {
    throw new Error('down');
  }, { now: () => at });
  at += RARE_TTL_MS + 1;
  const kept = await loadStats('fruit');
  assert.equal(kept.plays, 1002, 'old numbers are kept when the network fails');
  assert.equal(await loadStats('vegetable'), null);
  let tries = 0;
  setRareFetch(async () => {
    tries += 1;
    return { ok: false, status: 500 };
  }, { now: () => at });
  await loadStats('vegetable');
  assert.equal(tries, 0, 'failures are remembered for a short while');
  at += RARE_FAIL_MS + 1;
  await loadStats('vegetable');
  assert.equal(tries, 1);
  setRareFetch(() => {
    throw new Error('sync');
  }, { now: () => at });
  at += RARE_FAIL_MS + 1;
  assert.equal(await loadStats('cheese'), null);
  assert.equal(await postTally('fruit', 1, { apple: 1 }), false);
});

test('scoring helpers: room bonus only for lone answers, top shares and missed gems', () => {
  const k = core.answerKeys('fruit');
  const sheets = { 0: [k[0], k[50 % k.length], null], 1: [k[0], null], 2: [k[30]] };
  const off = scoreSheets('fruit', sheets, null, false);
  const on = scoreSheets('fruit', sheets, null, true);
  assert.equal(on.found[k[0]], 2);
  assert.equal(on.totals[0] - off.totals[0], ROOM_BONUS);
  assert.equal(on.totals[1], off.totals[1]);
  assert.deepEqual(on.rows[0][1][2], [-1, 0, 0]);
  assert.equal(on.detail[0].wrong, 1);
  const top = topShares('fruit', { plays: 100, counts: { [k[3]]: 90 } });
  assert.equal(top.length, 5);
  assert.equal(top[0][0], 3);
  assert.ok(top[0][1] > top[1][1]);
  const gems = missedGems('fruit', { [k[k.length - 1]]: 1 }, () => 0.5);
  assert.ok(gems.length <= 3 && gems.length > 0);
  for (const i of gems) assert.equal(core.promptById('fruit').a[i][1], 3);
  assert.equal(gems.includes(k.length - 1), false);
  assert.deepEqual(missedGems('nope', {}), []);
  assert.deepEqual(topShares('nope', null), []);
  const pool = promptPool(['science']);
  assert.ok(pool.every((p) => p.cat === 'science'));
  assert.equal(promptPool([]).length, PROMPTS.length);
  const used = pool.slice(1).map((p) => p.id);
  assert.equal(pickPrompt(['science'], used, () => 0.9), pool[0].id);
});

test('the game is a quiz with valid settings, cards and how to play', () => {
  assert.equal(haystack.id, 'haystack');
  assert.equal(haystack.category, 'quiz');
  assert.equal(haystack.emoji, '🌾');
  assert.equal(haystack.minPlayers, 1);
  assert.deepEqual(haystack.cards, ['swap', 'double', 'peek']);
  assert.ok(haystack.blurb.length <= 120);
  assert.ok(haystack.howTo.length >= 3 && haystack.howTo.length <= 6);
  for (const s of haystack.howTo) assert.ok(s.length <= 110, s);
  const byId = Object.fromEntries(haystack.settings.map((s) => [s.id, s]));
  assert.equal(byId.rounds.default, 5);
  assert.equal(byId.timer.default, 45);
  assert.equal(byId.picks.default, 5);
  assert.deepEqual(byId.cats.default, HAY_CATS.map((c) => c.id));
  assert.equal(byId.daily.daily, 'haystack');
  assert.equal(byId.daily.default, false);
  for (const s of haystack.settings) {
    if (s.type === 'choice') assert.ok(s.options.some((o) => o.value === s.default), s.id);
  }
  for (const re of BANNED) assert.doesNotMatch(`${haystack.name} ${haystack.blurb} ${haystack.howTo.join(' ')}`, re);
  assert.equal(haystack.model({ state: {}, players: [], meSlot: null }), null);
});

test('a round keeps answers off shared state, then rarer answers score more, misses score zero and lone answers get the bonus', async (t) => {
  resetRare();
  t.after(resetRare);
  const calls = [];
  setRareFetch(statsFetch(calls));
  const r = await startGame(3, { rounds: 3, timer: 45, picks: 3 });
  const s = st(r);
  assert.equal(s.phase, 'play');
  assert.equal(s.pk, 3);
  assert.equal(s.total, 3);
  assert.ok(cachedStats(s.p), 'the host loaded rarity numbers for the prompt');
  const list = names(s.p);
  const [a, b, c] = r.engines;
  a.act({ type: 'pick', n: s.n, t: list[0] });
  a.act({ type: 'pick', n: s.n, t: list[list.length - 1] });
  a.act({ type: 'pick', n: s.n, t: 'qqzzqq typed secret' });
  b.act({ type: 'pick', n: s.n, t: list[0] });
  b.act({ type: 'pick', n: s.n, t: list[0].toLowerCase() });
  b.act({ type: 'pick', n: s.n, t: 'another typed secret' });
  await settle(r);
  const mid = st(r);
  assert.equal(mid.phase, 'play');
  assert.equal(mid.cnt[slotOf(a)], 3);
  assert.equal(mid.cnt[slotOf(b)], 2, 'a repeat does not use a pick');
  assert.ok(mid.done.includes(slotOf(a)));
  const text = JSON.stringify(r.hub.state);
  assert.equal(text.includes('typed secret'), false);
  assert.equal(text.includes(core.answerKey(list[list.length - 1])), false);
  assert.equal(r.hub.state[REV], undefined);
  b.act({ type: 'done', n: s.n });
  c.act({ type: 'done', n: s.n });
  await settle(r);
  const after = st(r);
  assert.equal(after.phase, 'reveal');
  const rev = r.hub.state[REV];
  assert.equal(rev.n, s.n);
  assert.equal(rev.p, s.p);
  assert.equal(rev.tl, 1);
  const rowA = rev.rows.find((x) => x[0] === slotOf(a))[1];
  assert.deepEqual(rowA[0], [0, 50, 0]);
  assert.deepEqual(rowA[1], [list.length - 1, 300 + ROOM_BONUS, 1]);
  assert.deepEqual(rowA[2], [-1, 0, 0]);
  const rowB = rev.rows.find((x) => x[0] === slotOf(b))[1];
  assert.deepEqual(rowB, [[0, 50, 0], [-1, 0, 0]]);
  assert.equal(rev.rows.some((x) => x[0] === slotOf(c)), false);
  assert.equal(after.gained[slotOf(a)], 375);
  assert.equal(after.gained[slotOf(b)], 50);
  assert.equal(r.hub.state.scores.g[slotOf(a)], 375);
  assert.ok(rev.top.length === 5 && rev.top[0][0] === 0);
  const posts = calls.filter((x) => x.init.method === 'POST');
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(posts[0].init.body), { players: 2, hits: { [core.answerKey(list[0])]: 2, [core.answerKey(list[list.length - 1])]: 1 } });
  const m = haystack.model(a.snapshot(), {});
  assert.equal(m.phase, 'reveal');
  assert.equal(m.myGain, 375);
  assert.equal(m.groups[0].name, list[list.length - 1]);
  assert.equal(m.groups[0].pts, 300);
  assert.equal(m.groups[0].pips, 6);
  assert.equal(m.rarest.name, list[list.length - 1]);
  assert.equal(m.myPicks.length, 3);
  assert.equal(m.myPicks[2].ok, false);
  assert.equal(m.board[0].total, 375);
  fits(r, 'reveal');
  await r.clock.advance(REVEAL_MS + 300);
  const second = st(r);
  assert.equal(second.phase, 'play');
  assert.equal(second.i, 1);
  assert.notEqual(second.p, s.p);
  assert.equal(r.hub.state[REV], undefined);
  for (const e of r.engines) e.act({ type: 'pick', n: second.n, t: names(second.p)[2] });
  await r.clock.advance(45000 + GRACE_MS + 300);
  assert.equal(st(r).phase, 'reveal');
  assert.equal(calls.filter((x) => x.init.method === 'POST').length, 2, 'one tally per round');
  await r.clock.advance(REVEAL_MS + 300);
  await r.clock.advance(45000 + GRACE_MS + 300);
  await r.clock.advance(REVEAL_MS + 300);
  assert.equal(r.hub.state.room.phase, 'results');
  assert.ok(JSON.stringify(r.hub.state).includes('Needle finder'));
});

test('offline play scores from the priors and skips the tally', async () => {
  resetRare();
  const r = await startGame(2, { rounds: 3, picks: 3 });
  const s = st(r);
  const p = core.promptById(s.p);
  const common = p.a.find((row) => row[1] === 1)[0];
  const rare = p.a.find((row) => row[1] === 3)[0];
  const [a, b] = r.engines;
  a.act({ type: 'pick', n: s.n, t: common });
  a.act({ type: 'pick', n: s.n, t: rare });
  a.act({ type: 'done', n: s.n });
  b.act({ type: 'pick', n: s.n, t: common });
  b.act({ type: 'done', n: s.n });
  await settle(r);
  assert.equal(st(r).phase, 'reveal');
  assert.equal(st(r).gained[slotOf(a)], 50 + 200 + ROOM_BONUS);
  assert.equal(st(r).gained[slotOf(b)], 50);
  assert.equal(cachedStats(s.p), null);
});

test('a solo player gets no room bonus', async () => {
  resetRare();
  const r = await startGame(1, { picks: 3 });
  const s = st(r);
  const rare = core.promptById(s.p).a.find((row) => row[1] === 3)[0];
  r.engines[0].act({ type: 'pick', n: s.n, t: rare });
  r.engines[0].act({ type: 'done', n: s.n });
  await settle(r);
  assert.equal(st(r).gained[0], 200);
});

test('daily mode plays three set prompts with five picks and never posts a tally', async (t) => {
  resetRare();
  t.after(resetRare);
  const calls = [];
  setRareFetch(statsFetch(calls));
  const r = await startGame(2, { daily: true, rounds: 8, picks: 3, timer: 90 });
  const s = st(r);
  const date = dayKey(r.engines[0].now());
  assert.equal(s.daily, date);
  assert.equal(s.total, 3);
  assert.equal(s.pk, core.DAILY_PICKS);
  assert.equal(s.ends - s.starts, core.DAILY_TIMER * 1000);
  const ids = core.dailyPrompts(date);
  const seen = [];
  for (let i = 0; i < 3; i += 1) {
    const cur = st(r);
    seen.push(cur.p);
    const list = names(cur.p);
    r.engines[0].act({ type: 'pick', n: cur.n, t: list[list.length - 1] });
    r.engines[1].act({ type: 'pick', n: cur.n, t: list[list.length - 2] });
    for (const e of r.engines) e.act({ type: 'done', n: cur.n });
    await settle(r);
    assert.equal(st(r).phase, 'reveal');
    assert.equal(r.hub.state[REV].tl, 0);
    const cell = r.hub.state[REV].rows.find((x) => x[0] === 0)[1][0];
    assert.deepEqual(cell, [list.length - 1, 300, 0], 'no room bonus in the daily');
    if (i < 2) await r.clock.advance(REVEAL_MS + 300);
  }
  assert.deepEqual(seen, ids);
  assert.equal(calls.filter((x) => x.init.method === 'POST').length, 0);
  assert.deepEqual(haystack.results({ get: () => st(r) }), { extra: {}, daily: date });
  await r.clock.advance(REVEAL_MS + 300);
  assert.equal(r.hub.state.room.last.daily, date);
});

test('late joiners play now with time left, otherwise from the next round', async () => {
  resetRare();
  const r = await startGame(2, { timer: 45, rounds: 3 });
  r.add(3);
  await settle(r, 800);
  const late = r.engines[2];
  assert.ok(st(r).in.includes(slotOf(late)));
  late.act({ type: 'pick', n: st(r).n, t: names(st(r).p)[0] });
  await settle(r);
  assert.equal(st(r).cnt[slotOf(late)], 1);
  await r.clock.advance(st(r).ends - r.engines[0].now() - LATE_MIN_MS + 2000);
  r.add(4);
  await settle(r, 600);
  const later = r.engines[3];
  assert.ok(st(r).wait.includes(slotOf(later)));
  assert.equal(st(r).in.includes(slotOf(later)), false);
  later.act({ type: 'pick', n: st(r).n, t: names(st(r).p)[1] });
  await settle(r);
  assert.equal((st(r).cnt || {})[slotOf(later)], undefined);
  const m = haystack.model(later.snapshot(), {});
  assert.equal(m.waiting, true);
  assert.equal(m.canPick, false);
  assert.match(footText(m), /in from the next one/);
  await r.clock.advance(45000);
  await r.clock.advance(REVEAL_MS + 300);
  assert.equal(st(r).phase, 'play');
  assert.ok(st(r).in.includes(slotOf(later)));
});

test('a leaver closes the round when everyone left is done', async () => {
  resetRare();
  const r = await startGame(3, { timer: 60 });
  const s = st(r);
  r.engines[0].act({ type: 'done', n: s.n });
  r.engines[1].act({ type: 'done', n: s.n });
  await settle(r);
  assert.equal(st(r).phase, 'play');
  r.hub.leave(r.engines[2].snapshot().me);
  await settle(r, 600);
  assert.equal(st(r).phase, 'reveal');
});

test('the host leaving keeps the round and players send their picks again', async () => {
  resetRare();
  const r = await startGame(3, { timer: 60, picks: 5 });
  const s = st(r);
  const list = names(s.p);
  const [, b, c] = r.engines;
  b.act({ type: 'pick', n: s.n, t: list[0] });
  b.act({ type: 'pick', n: s.n, t: 'zzzz' });
  c.act({ type: 'pick', n: s.n, t: list[1] });
  await settle(r);
  assert.equal(st(r).cnt[slotOf(b)], 2);
  r.hub.leave(r.engines[0].snapshot().me);
  await settle(r, 2000);
  const after = st(r);
  assert.equal(after.phase, 'play');
  assert.equal(after.n, s.n);
  assert.equal(after.note, 'host');
  assert.equal(after.rq, (s.rq || 0) + 1);
  assert.deepEqual(after.cnt, {});
  assert.ok(after.ends - b.now() >= 7000);
  b.act({ type: 'sync', n: s.n, t: [list[0], 'zzzz'], d: true });
  b.act({ type: 'sync', n: s.n, t: [list[2], list[3], list[4]], d: true });
  c.act({ type: 'sync', n: s.n, t: [list[1]] });
  await settle(r);
  assert.equal(st(r).cnt[slotOf(b)], 2, 'a second sync cannot replace picks');
  c.act({ type: 'done', n: s.n });
  await settle(r);
  assert.equal(st(r).phase, 'reveal');
  const rev = r.hub.state[REV];
  assert.equal(rev.rows.find((x) => x[0] === slotOf(b))[1].length, 2);
  assert.equal(st(r).note, null);
});

function fakeApi({ slots = [0, 1, 2], settings = {} } = {}) {
  const api = {
    t: 5000,
    store: {},
    pts: {},
    finished: false,
    deadline: null,
    memory: {},
    settings: { rounds: 3, timer: 45, picks: 3, cats: HAY_CATS.map((c) => c.id), daily: false, ...settings },
    random: () => 0,
    now: () => api.t,
    players: () => slots.map((slot) => ({ slot, id: `p${slot}`, name: `P${slot}` })),
    nameOf: (slot) => `P${slot}`,
    get: (k) => (api.store[k] ? JSON.parse(JSON.stringify(api.store[k])) : null),
    put: (k, v) => {
      api.store[k] = v === null ? null : JSON.parse(JSON.stringify(v));
    },
    keys: () => Object.keys(api.store),
    setDeadline: (at) => {
      api.deadline = at;
    },
    clearDeadline: () => {
      api.deadline = null;
    },
    shift: (ends, ms) => Math.max(api.t, ends + ms),
    addPoints: (slot, n) => {
      api.pts[slot] = (api.pts[slot] || 0) + n;
      return n;
    },
    finish: () => {
      api.finished = true;
    },
  };
  return api;
}

test('admin skip and time, peek hints, and resume rebuilding a lost game', () => {
  resetRare();
  const api = fakeApi();
  haystack.start(api);
  const s = api.get(KEY);
  assert.equal(s.phase, 'play');
  assert.equal(api.deadline, s.ends + GRACE_MS);
  const hint = haystack.hint(api, 0);
  assert.match(hint, /^👀 One answer nobody here has found yet starts with "\S"\.$/);
  const firstMid = core.promptById(s.p).a.find((row) => row[1] >= 2)[0];
  assert.ok(hint.includes(`"${Array.from(firstMid)[0].toUpperCase()}"`));
  haystack.intent(api, 1, { type: 'pick', n: s.n, t: firstMid });
  const secondMid = core.promptById(s.p).a.filter((row) => row[1] >= 2)[1][0];
  assert.ok(haystack.hint(api, 0).includes(`"${Array.from(secondMid)[0].toUpperCase()}"`), 'found answers are never hinted');
  assert.equal(haystack.admin(api, { type: 'time', ms: 15000 }), true);
  assert.equal(api.get(KEY).ends, s.ends + 15000);
  assert.equal(api.deadline, s.ends + 15000 + GRACE_MS);
  assert.equal(haystack.admin(api, { type: 'skip' }), true);
  assert.equal(api.get(KEY).phase, 'reveal');
  assert.equal(haystack.hint(api, 0), null);
  assert.equal(api.pts[1] > 0, true);
  assert.equal(haystack.admin(api, { type: 'skip' }), true);
  assert.equal(api.get(KEY).phase, 'play');
  assert.equal(api.get(KEY).i, 1);
  assert.equal(haystack.admin(api, { type: 'nope' }), false);
  api.memory = {};
  haystack.resume(api);
  const back = api.get(KEY);
  assert.equal(back.note, 'host');
  assert.equal(back.rq, 1);
  const empty = fakeApi();
  haystack.resume(empty);
  assert.equal(empty.get(KEY).phase, 'play', 'resume with no state starts a game');
  assert.equal(haystack.hint({ get: () => null, memory: {}, random: () => 0 }, 0), null);
  assert.equal(haystack.admin({ get: () => null }, { type: 'skip' }), false);
  const end = fakeApi();
  haystack.start(end);
  for (let i = 0; i < 6; i += 1) haystack.deadline(end);
  assert.equal(end.finished, true);
});

test('sixteen players with eight long picks each stay inside the limits and keep typing private', async () => {
  resetRare();
  const r = room(16, { games: [haystack] });
  await r.clock.advance(500);
  const host = r.engines[0];
  assert.equal(host.lobby.pick('haystack'), true);
  assert.equal(host.lobby.setting('picks', 8), true);
  assert.equal(host.lobby.setting('timer', 90), true);
  assert.equal(host.lobby.start().ok, true);
  await settle(r);
  const s = st(r);
  assert.equal(s.pk, 8);
  const list = names(s.p);
  r.engines.forEach((e, i) => {
    for (let j = 0; j < 8; j += 1) {
      const right = j % 2 === 0;
      const t = right ? list[(i * 4 + j) % list.length] : `secret${String(i).padStart(2, '0')}x${j}${'q'.repeat(20)}`;
      e.act({ type: 'pick', n: s.n, t });
    }
  });
  await settle(r, 1500);
  assert.equal(st(r).phase, 'reveal');
  const text = JSON.stringify(r.hub.state);
  assert.equal(text.includes('secret'), false);
  fits(r, 'reveal');
  assert.equal(r.hub.state[REV].rows.length, 16);
  assert.ok(jsonBytes(r.hub.state[REV]) <= MAX_VALUE_BYTES);
});

test('the view loads its own sheet, judges answers instantly and shows the reveal', async () => {
  installDom({ url: 'https://yapos.dev/activity/' });
  resetRare();
  const r = await startGame(2, { timer: 60, picks: 3 });
  const engine = r.engines[0];
  const played = [];
  const view = createHaystackView({ engine, fx: { confetti() {} }, cues: { play: (n) => played.push(n), burst() {}, float() {} }, win: {} });
  const link = document.querySelector('link[data-haystack-sheet]');
  assert.ok(link);
  assert.equal(link.getAttribute('href'), '/activity/css/haystack.css');
  assert.equal(SHEET, '/activity/css/haystack.css');
  createHaystackView({ engine, win: {} }).destroy();
  assert.equal(document.querySelectorAll('link[data-haystack-sheet]').length, 1);
  engine.on('change', (snap) => view.update(snap));
  view.update(engine.snapshot());
  const s = st(r);
  const list = names(s.p);
  const nodes = () => all(view.el);
  const input = nodes().find((n) => n.dataset && n.dataset.key === 'hs-input');
  assert.ok(input);
  input.value = list[0];
  input.dispatchEvent(new FakeEvent('keydown', { key: 'Enter' }));
  assert.ok(view.el.textContent.includes('✓ Counts!'));
  input.value = list[0].toUpperCase();
  input.dispatchEvent(new FakeEvent('keydown', { key: 'Enter' }));
  assert.ok(view.el.textContent.includes('Already picked'));
  input.value = 'zzzz';
  nodes()
    .find((n) => n.dataset && n.dataset.key === 'hs-add')
    .click();
  assert.ok(view.el.textContent.includes('✗ Not on our list'));
  assert.ok(played.includes('correct') && played.includes('wrong'));
  await settle(r);
  assert.equal(st(r).cnt[slotOf(engine)], 2);
  assert.equal(nodes().filter((n) => n.classList && n.classList.contains('hs-dot')).length, 3);
  nodes()
    .find((n) => n.dataset && n.dataset.key === 'hs-done')
    .click();
  r.engines[1].act({ type: 'pick', n: s.n, t: list[0] });
  r.engines[1].act({ type: 'done', n: s.n });
  await settle(r);
  assert.equal(st(r).phase, 'reveal');
  view.update(engine.snapshot());
  const chips = nodes().filter((n) => n.classList && n.classList.contains('hs-answer'));
  assert.equal(chips.length, 1);
  assert.ok(nodes().some((n) => n.getAttribute && n.getAttribute('data-profile-id')));
  assert.ok(view.el.textContent.includes('Popular answers'));
  assert.ok(view.el.textContent.includes('Hidden gems nobody found'));
  assert.ok(played.includes('coin') || played.includes('reveal'));
  view.destroy();
});

test('footer text, local checks and moments', () => {
  assert.match(footText({ phase: 'play', done: 0, players: 3, pk: 5, left: 5, waiting: false, watching: false, iDone: false }), /^Pick 5 answers\. Rare ones score big!$/);
  assert.equal(footText({ phase: 'play', done: 3, players: 5, pk: 5, left: 0, waiting: false, watching: false, iDone: true }), 'Locked in! 3 of 5 players done');
  assert.equal(footText({ phase: 'play', done: 0, players: 2, waiting: true }), "You joined near the end of this round, so you're in from the next one.");
  assert.match(footText({ phase: 'reveal', playing: true, myGain: 125 }), /\+125/);
  assert.match(footText({ phase: 'reveal', daily: '2026-12-05', number: 3, total: 3 }), /last daily prompt/);
  const m = { canPick: true, pk: 2, prompt: { id: 'fruit' } };
  assert.equal(localCheck(m, [], ' ').code, 'blank');
  assert.equal(localCheck(m, [], 'apple').code, 'ok');
  assert.equal(localCheck(m, [{ k: 'apple' }], 'Apples').code, 'dupe');
  assert.equal(localCheck(m, [{ k: 'a' }, { k: 'b' }], 'pear').code, 'full');
  assert.equal(localCheck({ ...m, canPick: false }, [], 'pear').code, 'full');
  assert.equal(localCheck(m, [], 'zzzz').code, 'wrong');
  const was = hsMoment(null, { n: 1, phase: 'play' }).now;
  assert.equal(hsMoment(was, { n: 1, phase: 'reveal', playing: true, myGain: 0 }).cue, 'reveal');
  assert.equal(hsMoment(was, { n: 1, phase: 'reveal', playing: true, myGain: 50 }).cue, 'coin');
});

test('the files follow the house rules', () => {
  const files = ['data/haystack.js', 'js/games/haystack-core.js', 'js/games/haystack-rare.js', 'js/games/haystack.js', 'js/views/haystack.js', 'css/haystack.css'];
  for (const f of files) {
    const src = readFileSync(path.join(activity, f), 'utf8');
    assert.equal(/\/\*|(^|[^:'"\\])\/\/(?!\/)/m.test(src.replace(/'[^'\n]*'|"[^"\n]*"|`[^`\n]*`/g, "''")), false, `${f} has a comment`);
    assert.equal(/innerHTML|eval\(|style\.(width|height|top|left)\s*=|requestAnimationFrame/.test(src), false, f);
    for (const re of BANNED) assert.doesNotMatch(src, re, f);
  }
  const css = readFileSync(path.join(activity, 'css/haystack.css'), 'utf8');
  assert.ok(css.length <= 9000, String(css.length));
  assert.equal(/[^\x00-\x7f]/.test(css), false);
  assert.equal(/url\(|infinite/.test(css), false);
  assert.ok(readFileSync(path.join(activity, 'js/views/haystack.js'), 'utf8').includes("'/activity/css/haystack.css'"));
  assert.equal(readFileSync(path.join(activity, 'index.html'), 'utf8').includes('haystack.css'), false);
  const worker = readFileSync(path.join(activity, 'js/games/haystack-core.js'), 'utf8');
  for (const m of worker.matchAll(/from '([^']+)'/g)) assert.ok(['../../data/haystack.js', '../text.js', '../daily.js'].includes(m[1]), m[1]);
});

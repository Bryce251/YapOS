import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, advance, USERS } from './helpers.js';
import { PROMPTS } from '../web/activity/data/haystack.js';
import { answerKeys, displayOf, dailyPrompts, scoreDaily, DAILY_PROMPTS, DAILY_PICKS } from '../web/activity/js/games/haystack-core.js';
import { cleanTally, loadHayStats, HAY_DAY_PLAYERS } from '../worker/party-haystack.js';
import { cleanTally as clientTally, RARE_KEYS_MAX } from '../web/activity/js/games/haystack-rare.js';
import { DAILY_KINDS, ONE_TRY_KINDS } from '../worker/party-daily.js';

const uid = (i) => `77777777-7777-4777-8777-${String(i).padStart(12, '0')}`;
const TODAY = '2026-11-12';
const DAY = 24 * 60 * 60 * 1000;
const P = PROMPTS[0].id;
const P2 = PROMPTS[1].id;
const user = (i) => ({ id: uid(i), name: `Player ${i}`, username: `p${i}` });

function party() {
  return createHarness({ PARTY_OWNER_ID: USERS.alice.id });
}

function tally(h, prompt, body, { ip = '198.51.100.10', origin } = {}) {
  const headers = { Origin: origin === undefined ? h.base : origin };
  if (headers.Origin === null) delete headers.Origin;
  return h.request('POST', `/api/activity/haystack/${encodeURIComponent(prompt)}`, { headers, body, ip });
}

function stats(h, prompt, ip = '198.51.100.200') {
  return h.request('GET', `/api/activity/haystack/${encodeURIComponent(prompt)}`, { ip });
}

function submit(h, body, ip = '198.51.100.40') {
  return h.request('POST', '/api/activity/daily', { headers: { Origin: h.base }, body, ip });
}

function dailyAnswers(day, pick) {
  const out = [];
  for (const p of dailyPrompts(day)) {
    const keys = answerKeys(p);
    const row = pick(p, keys);
    for (let i = 0; i < DAILY_PICKS; i += 1) out.push(typeof row[i] === 'string' ? row[i] : '');
  }
  return out;
}

test('an unknown prompt is not found and a fresh prompt has empty stats', async () => {
  const h = party();
  const missing = await stats(h, 'no-such-prompt-here');
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, 'not_found');
  const res = await stats(h, P);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Cache-Control') || '', /max-age=60/);
  assert.deepEqual(await res.json(), { p: P, plays: 0, counts: {} });
  assert.equal((await h.request('PUT', `/api/activity/haystack/${P}`, { body: {} })).status, 405);
  assert.equal((await h.request('DELETE', `/api/activity/haystack/${P}`)).status, 405);
  assert.equal((await h.request('GET', `/api/activity/haystack/${P}/more`)).status, 404);
});

test('a tally adds to the counts and plays and the stats show it', async () => {
  const h = party();
  const [a, b, c] = answerKeys(P);
  const first = await tally(h, P, { players: 3, hits: { [a]: 2, [b]: 1 } });
  assert.equal(first.status, 201);
  assert.deepEqual(await first.json(), { ok: true });
  assert.equal((await tally(h, P, { players: 2, hits: { [a]: 1, [c]: 2 } }, { ip: '198.51.100.11' })).status, 201);
  assert.equal((await tally(h, P2, { players: 1, hits: {} }, { ip: '198.51.100.12' })).status, 201);
  const body = await (await stats(h, P)).json();
  assert.deepEqual(body, { p: P, plays: 5, counts: { [a]: 3, [b]: 1, [c]: 2 } });
  assert.deepEqual(await (await stats(h, P2)).json(), { p: P2, plays: 1, counts: {} });
  const map = await loadHayStats(h.db, [P, P2, 'nope']);
  assert.deepEqual([...map.keys()].sort(), [P, P2].sort());
  assert.equal(map.get(P).counts[a], 3);
});

test('only the prompt, the answer key and the counts are stored', async () => {
  const h = party();
  const [a] = answerKeys(P);
  await tally(h, P, { players: 4, hits: { [a]: 3 } });
  const cols = h.db.raw.prepare('SELECT name FROM pragma_table_info(?)').all('party_haystack_counts').map((r) => r.name).sort();
  assert.deepEqual(cols, ['answer', 'n', 'prompt', 'updated']);
  const plays = h.db.raw.prepare('SELECT name FROM pragma_table_info(?)').all('party_haystack_plays').map((r) => r.name).sort();
  assert.deepEqual(plays, ['plays', 'prompt', 'updated']);
  const rows = h.db.raw.prepare('SELECT * FROM party_haystack_counts').all().map((r) => ({ ...r }));
  assert.deepEqual(rows, [{ prompt: P, answer: a, n: 3, updated: h.clock.t }]);
  const dump = JSON.stringify(h.db.raw.prepare('SELECT * FROM party_haystack_plays').all());
  assert.equal(dump.includes('198.51.100'), false);
});

test('other origins are blocked', async () => {
  const h = party();
  const [a] = answerKeys(P);
  assert.equal((await tally(h, P, { players: 1, hits: { [a]: 1 } }, { origin: null })).status, 403);
  assert.equal((await tally(h, P, { players: 1, hits: { [a]: 1 } }, { origin: 'https://evil.example' })).status, 403);
  assert.equal(h.db.raw.prepare('SELECT COUNT(*) AS n FROM party_haystack_counts').get().n, 0);
});

test('tallies that do not add up are refused', async () => {
  const h = party();
  const keys = answerKeys(P);
  const [a, b] = keys;
  const many = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [keys[i % keys.length] + (i >= keys.length ? `x${i}` : ''), 1]));
  const nine = Object.fromEntries(keys.slice(0, 9).map((k) => [k, 1]));
  const cases = [
    { players: 2, hits: { notarealanswerxyz: 1 } },
    { players: 2, hits: { [a]: 3 } },
    { players: 2, hits: { [a]: 0 } },
    { players: 2, hits: { [a]: 1.5 } },
    { players: 2, hits: { [a]: '1' } },
    { players: 0, hits: {} },
    { players: 17, hits: {} },
    { players: '3', hits: {} },
    { players: 2, hits: [a] },
    { players: 2, hits: { [a]: 1 }, user: 'me' },
    { players: 2, hits: many },
    { players: 1, hits: nine },
    { players: 2, hits: { __proto__: null, [b]: 1, constructor: 1 } },
  ];
  let ip = 20;
  for (const body of cases) {
    const res = await tally(h, P, body, { ip: `198.51.100.${ip++}` });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
    assert.equal((await res.json()).error, 'bad_tally');
  }
  assert.equal(h.db.raw.prepare('SELECT COUNT(*) AS n FROM party_haystack_counts').get().n, 0);
  assert.equal(h.db.raw.prepare('SELECT COUNT(*) AS n FROM party_haystack_plays').get().n, 0);
  assert.throws(() => cleanTally(P, { players: 1, hits: { [a]: 2 } }));
  assert.deepEqual(cleanTally(P, { players: 2, hits: { [a]: 2 } }), { players: 2, hits: { [a]: 2 } });
});

test('tallies are rate limited per person, per prompt and overall', async () => {
  const h = party();
  const [a] = answerKeys(P);
  const body = { players: 1, hits: { [a]: 1 } };
  for (let i = 0; i < 3; i += 1) assert.equal((await tally(h, P, body)).status, 201);
  assert.equal((await tally(h, P, body)).status, 429);
  advance(h, 60 * 1000);
  let last;
  for (let i = 0; i < 21; i += 1) last = await tally(h, PROMPTS[i % 7].id, { players: 1, hits: {} }, { ip: '198.51.100.77' });
  assert.equal(last.status, 429);
  advance(h, 60 * 1000);
  h.db.raw.prepare('INSERT INTO rate (key, "window", count) VALUES (?, ?, ?)').run('haystack:all', Math.floor(h.clock.t / 60000), 600);
  assert.equal((await tally(h, P, body, { ip: '198.51.100.78' })).status, 429);
  let get;
  for (let i = 0; i < 121; i += 1) get = await stats(h, P, '198.51.100.79');
  assert.equal(get.status, 429);
});

test('one place can only add so many players to a prompt each day, so rarity is hard to skew', async () => {
  const h = party();
  const [a, b] = answerKeys(P);
  const full = { players: 16, hits: { [a]: 16 } };
  assert.equal((await tally(h, P, full)).status, 201);
  advance(h, 60 * 1000);
  assert.equal((await tally(h, P, full)).status, 201);
  advance(h, 60 * 1000);
  const over = await tally(h, P, { players: 1, hits: { [b]: 1 } });
  assert.equal(over.status, 429);
  assert.ok(Number((await over.json()).retryAfter) > 0);
  assert.equal((await tally(h, P2, { players: 1, hits: {} })).status, 201);
  assert.equal((await tally(h, P, { players: 1, hits: { [b]: 1 } }, { ip: '198.51.100.90' })).status, 201);
  let body = await (await stats(h, P)).json();
  assert.equal(body.plays, HAY_DAY_PLAYERS + 1);
  assert.deepEqual(body.counts, { [a]: 32, [b]: 1 });
  advance(h, DAY);
  assert.equal((await tally(h, P, { players: 2, hits: { [b]: 1 } })).status, 201);
  body = await (await stats(h, P, '198.51.100.203')).json();
  assert.equal(body.plays, HAY_DAY_PLAYERS + 3);
  const prompts = dailyPrompts(TODAY);
  const p0 = prompts[0];
  const k0 = answerKeys(p0)[0];
  const ans = dailyAnswers(TODAY, (p, keys) => (p === p0 ? [displayOf(p, keys[0])] : []));
  const h2 = party();
  for (let i = 0; i < HAY_DAY_PLAYERS + 4; i += 1) {
    if (i && i % 15 === 0) advance(h2, 60 * 1000);
    const res = await submit(h2, { date: TODAY, kind: 'haystack', user: user(100 + i), answers: ans, ms: 1000 }, '198.51.100.60');
    assert.equal(res.status, 200, String(i));
  }
  const s0 = await (await stats(h2, p0)).json();
  assert.equal(s0.plays, HAY_DAY_PLAYERS);
  assert.equal(s0.counts[k0], HAY_DAY_PLAYERS);
});

test('a huge room still sends a tally, keeping the most found answers', () => {
  const keys = answerKeys(P);
  const hits = {};
  keys.slice(0, 100).forEach((k, i) => {
    hits[k] = i < 10 ? 3 : 1;
  });
  const out = clientTally(P, 16, hits);
  assert.ok(out);
  assert.equal(Object.keys(out.hits).length, RARE_KEYS_MAX);
  for (const k of keys.slice(0, 10)) assert.equal(out.hits[k], 3);
  assert.doesNotThrow(() => cleanTally(P, out));
  assert.equal(clientTally(P, 2, { [keys[0]]: 3 }), null);
  assert.equal(clientTally(P, 2, { nope: 1 }), null);
});

test('the daily Haystack is scored on the server with the stored counts and allows one try', async () => {
  const h = party();
  assert.ok(DAILY_KINDS.includes('haystack'));
  assert.deepEqual([...ONE_TRY_KINDS], ['haystack']);
  const prompts = dailyPrompts(TODAY);
  assert.equal(prompts.length, DAILY_PROMPTS);
  const answers = dailyAnswers(TODAY, (p, keys) => [displayOf(p, keys[0]), displayOf(p, keys[1]), 'zzqqxxjj']);
  const priors = Object.fromEntries(prompts.map((p) => [p, { plays: 0, counts: {} }]));
  const want = scoreDaily(TODAY, answers, priors);
  const res = await submit(h, { date: TODAY, kind: 'haystack', user: user(1), answers, ms: 30000 });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.score, want.score);
  assert.ok(out.score > 0);
  assert.equal(out.found, prompts.length * 2);
  assert.equal(out.rank, 1);
  assert.equal(out.streak, 1);
  assert.ok(out.shards > 0);
  for (const p of prompts) {
    const s = await (await stats(h, p)).json();
    assert.equal(s.plays, 1, p);
    const keys = answerKeys(p);
    assert.deepEqual(s.counts, { [keys[0]]: 1, [keys[1]]: 1 }, p);
  }
  const again = await submit(h, { date: TODAY, kind: 'haystack', user: user(1), answers, ms: 1000 }, '198.51.100.41');
  assert.equal(again.status, 409);
  const body = await again.json();
  assert.equal(body.error, 'already_played');
  assert.equal(body.best, want.score);
  assert.match(body.message, /already played today's Haystack/);
  const paid = h.db.raw.prepare("SELECT COUNT(*) AS n FROM party_shards WHERE user_id = ? AND reason = 'daily' AND game = 'haystack'").get(uid(1)).n;
  assert.equal(paid, 1);
  for (const p of prompts) assert.equal((await (await stats(h, p, '198.51.100.201')).json()).plays, 1);
  const seen = {};
  for (const p of prompts) {
    const s = await (await stats(h, p, '198.51.100.202')).json();
    seen[p] = { plays: s.plays, counts: s.counts };
  }
  const second = dailyAnswers(TODAY, (p, keys) => [displayOf(p, keys[0]), displayOf(p, keys[keys.length - 1])]);
  const want2 = scoreDaily(TODAY, second, seen);
  const res2 = await (await submit(h, { date: TODAY, kind: 'haystack', user: user(2), answers: second, ms: 20000 }, '198.51.100.42')).json();
  assert.equal(res2.score, want2.score);
  const top = await (await h.request('GET', '/api/activity/daily/top?kind=haystack', { ip: '198.51.100.43' })).json();
  assert.equal(top.kind, 'haystack');
  assert.deepEqual(new Set(top.top.map((r) => r.id)), new Set([uid(1), uid(2)]));
  advance(h, DAY);
  const tomorrow = await submit(h, { date: '2026-11-13', kind: 'haystack', user: user(1), answers: dailyAnswers('2026-11-13', (p, keys) => [displayOf(p, keys[0])]), ms: 1000 }, '198.51.100.44');
  assert.equal(tomorrow.status, 200);
  assert.equal((await tomorrow.json()).streak, 2);
});

test('bad daily Haystack answers are refused and blank prompts are not counted as plays', async () => {
  const h = party();
  const base = { date: TODAY, kind: 'haystack', user: user(3), ms: 1000 };
  const long = await submit(h, { ...base, answers: Array(16).fill('a') }, '198.51.100.50');
  assert.equal(long.status, 400);
  assert.equal((await long.json()).error, 'bad_list');
  const wide = await submit(h, { ...base, answers: ['x'.repeat(33)] }, '198.51.100.51');
  assert.equal(wide.status, 400);
  const prompts = dailyPrompts(TODAY);
  const keys = answerKeys(prompts[0]);
  const only = [displayOf(prompts[0], keys[0])];
  const res = await submit(h, { ...base, answers: only }, '198.51.100.52');
  assert.equal(res.status, 200);
  assert.equal((await res.json()).found, 1);
  assert.equal((await (await stats(h, prompts[0])).json()).plays, 1);
  assert.equal((await (await stats(h, prompts[1])).json()).plays, 0);
  assert.equal((await (await stats(h, prompts[2])).json()).plays, 0);
});

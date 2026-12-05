import { HttpError, json, fail, readJson, isPlainObject, clientIp, publicOrigin, MINUTE, DAY } from './util.js';
import { hit, ipKey, tooMany, LIMITS } from './rate.js';
import { reportIpHash } from './reports.js';
import { promptById, answerKeys } from '../web/activity/js/games/haystack-core.js';

export const HAY_BODY_LIMIT = 4096;
export const HAY_MAX_PLAYERS = 16;
export const HAY_MAX_KEYS = 64;
export const HAY_PICKS = 8;
export const HAY_DAY_PLAYERS = 32;

const BODY_FIELDS = new Set(['players', 'hits']);
const keySets = new Map();

function knownKeys(promptId) {
  let set = keySets.get(promptId);
  if (!set) {
    set = new Set(answerKeys(promptId));
    keySets.set(promptId, set);
  }
  return set;
}

function promptOf(id) {
  return typeof id === 'string' && id.length <= 64 ? promptById(id) : null;
}

function badTally() {
  return new HttpError(400, 'bad_tally', "That tally doesn't look right.");
}

export function cleanTally(promptId, body) {
  if (!isPlainObject(body)) throw badTally();
  for (const k of Object.keys(body)) if (!BODY_FIELDS.has(k)) throw badTally();
  const players = body.players;
  if (!Number.isInteger(players) || players < 1 || players > HAY_MAX_PLAYERS) throw badTally();
  const raw = body.hits === undefined ? {} : body.hits;
  if (!isPlainObject(raw)) throw badTally();
  const keys = Object.keys(raw);
  if (keys.length > HAY_MAX_KEYS) throw badTally();
  const known = knownKeys(promptId);
  const hits = {};
  let sum = 0;
  for (const k of keys) {
    const v = raw[k];
    if (!known.has(k) || !Number.isInteger(v) || v < 1 || v > players) throw badTally();
    hits[k] = v;
    sum += v;
  }
  if (sum > players * HAY_PICKS) throw badTally();
  return { players, hits };
}

export function hayTallyStatements(db, promptId, players, hits, t) {
  const stmts = [];
  for (const [key, n] of Object.entries(hits || {})) {
    if (!Number.isInteger(n) || n < 1) continue;
    stmts.push(
      db
        .prepare('INSERT INTO party_haystack_counts (prompt, answer, n, updated) VALUES (?, ?, ?, ?) ON CONFLICT (prompt, answer) DO UPDATE SET n = party_haystack_counts.n + excluded.n, updated = excluded.updated')
        .bind(promptId, key, n, t),
    );
  }
  if (Number.isInteger(players) && players > 0) {
    stmts.push(
      db
        .prepare('INSERT INTO party_haystack_plays (prompt, plays, updated) VALUES (?, ?, ?) ON CONFLICT (prompt) DO UPDATE SET plays = party_haystack_plays.plays + excluded.plays, updated = excluded.updated')
        .bind(promptId, players, t),
    );
  }
  return stmts;
}

export async function loadHayStats(db, promptIds) {
  const ids = [...new Set((Array.isArray(promptIds) ? promptIds : []).filter((id) => promptOf(id)))];
  const out = new Map(ids.map((id) => [id, { plays: 0, counts: {} }]));
  if (!ids.length) return out;
  const marks = ids.map(() => '?').join(', ');
  const [plays, counts] = await Promise.all([
    db.prepare(`SELECT prompt, plays FROM party_haystack_plays WHERE prompt IN (${marks})`).bind(...ids).all(),
    db.prepare(`SELECT prompt, answer, n FROM party_haystack_counts WHERE prompt IN (${marks}) AND n > 0`).bind(...ids).all(),
  ]);
  for (const r of (plays && plays.results) || []) {
    const s = out.get(r.prompt);
    if (s) s.plays = Math.max(0, Number(r.plays) || 0);
  }
  for (const r of (counts && counts.results) || []) {
    const s = out.get(r.prompt);
    const n = Number(r.n) || 0;
    if (s && n > 0 && knownKeys(r.prompt).has(r.answer)) s.counts[r.answer] = n;
  }
  return out;
}

export async function hayDayRoom(db, ipHash, promptId, players, t) {
  const day = Math.floor(t / DAY);
  const window = (day + 1) * Math.round(DAY / MINUTE);
  const row = await db
    .prepare('INSERT INTO rate (key, "window", count) VALUES (?, ?, ?) ON CONFLICT (key, "window") DO UPDATE SET count = count + excluded.count RETURNING count')
    .bind(`haystack:day:${ipHash}:${promptId}`, window, players)
    .first();
  const count = row ? Number(row.count) : players;
  return { ok: count <= HAY_DAY_PLAYERS, retryAfter: Math.max(1, Math.ceil(((day + 1) * DAY - t) / 1000)) };
}

async function getStats(request, env, promptId, t) {
  const limit = await hit(env.DB, await ipKey('haystack', clientIp(request)), LIMITS.haystack, t);
  if (!limit.ok) return tooMany(limit.retryAfter);
  if (!promptOf(promptId)) return fail(404, 'not_found', "That prompt doesn't exist.");
  const stats = (await loadHayStats(env.DB, [promptId])).get(promptId) || { plays: 0, counts: {} };
  return json({ p: promptId, plays: stats.plays, counts: stats.counts }, 200, { 'Cache-Control': 'public, max-age=60' });
}

async function postTally(request, env, promptId, t) {
  const origin = request.headers.get('Origin');
  const expected = publicOrigin(env);
  if (!origin || !expected || origin !== expected) return fail(403, 'forbidden', 'This was blocked for your safety. Reload the game and try again.');
  if (!promptOf(promptId)) return fail(404, 'not_found', "That prompt doesn't exist.");
  const db = env.DB;
  const ipHash = await reportIpHash(env, clientIp(request));
  const slow = "You've sent a lot of answers. Try again in a minute.";
  const perIp = await hit(db, `haystack:ip:${ipHash}`, LIMITS.haystackPost, t);
  if (!perIp.ok) return tooMany(perIp.retryAfter, slow);
  const perPrompt = await hit(db, `haystack:ip:${ipHash}:${promptId}`, LIMITS.haystackPrompt, t);
  if (!perPrompt.ok) return tooMany(perPrompt.retryAfter, slow);
  const all = await hit(db, 'haystack:all', LIMITS.haystackAll, t);
  if (!all.ok) return tooMany(all.retryAfter);
  const body = await readJson(request, HAY_BODY_LIMIT);
  const tally = cleanTally(promptId, body);
  const today = await hayDayRoom(db, ipHash, promptId, tally.players, t);
  if (!today.ok) return tooMany(today.retryAfter, "That prompt has had plenty of answers from here today. Thanks for playing!");
  await db.batch(hayTallyStatements(db, promptId, tally.players, tally.hits, t));
  return json({ ok: true }, 201);
}

export function haystackRoute(request, env, segs, url, t) {
  if (segs.length !== 4) return fail(404, 'not_found', "That page of the dashboard doesn't exist.");
  const promptId = segs[3];
  if (request.method === 'GET') return getStats(request, env, promptId, t);
  if (request.method === 'POST') return postTally(request, env, promptId, t);
  return fail(405, 'method_not_allowed', 'That action is not allowed here.');
}

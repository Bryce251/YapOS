import { cleanStats, promptById, answerKeys, HAY_PICKS_MAX } from './haystack-core.js';

export const RARE_URL = '/api/activity/haystack/';
export const RARE_TTL_MS = 10 * 60 * 1000;
export const RARE_FAIL_MS = 30 * 1000;
export const RARE_KEEP = 64;
export const RARE_PLAYERS_MAX = 16;
export const RARE_KEYS_MAX = 64;

const env = { fetch: null, now: () => Date.now() };
const cache = new Map();
const waits = new Map();

export function configureRare({ win } = {}) {
  const w = win || globalThis;
  env.fetch = w && typeof w.fetch === 'function' ? (...a) => w.fetch(...a) : null;
}

export function setRareFetch(fn, { now } = {}) {
  env.fetch = typeof fn === 'function' ? fn : null;
  if (typeof now === 'function') env.now = now;
}

export function resetRare() {
  env.fetch = null;
  env.now = () => Date.now();
  cache.clear();
  waits.clear();
}

function remember(id, entry) {
  cache.delete(id);
  cache.set(id, entry);
  while (cache.size > RARE_KEEP) cache.delete(cache.keys().next().value);
}

function copy(stats) {
  return { plays: stats.plays, counts: { ...stats.counts } };
}

export function cachedStats(promptId) {
  const hit = cache.get(promptId);
  return hit && hit.stats ? copy(hit.stats) : null;
}

function fresh(hit, at) {
  if (!hit) return false;
  return at - hit.at < (hit.stats ? RARE_TTL_MS : RARE_FAIL_MS);
}

function call(url, init) {
  try {
    return Promise.resolve(env.fetch(url, init));
  } catch (e) {
    return Promise.reject(e);
  }
}

export function loadStats(promptId) {
  if (!promptById(promptId)) return Promise.resolve(null);
  const at = env.now();
  const hit = cache.get(promptId);
  if (fresh(hit, at)) return Promise.resolve(hit.stats ? copy(hit.stats) : null);
  if (waits.has(promptId)) return waits.get(promptId);
  if (!env.fetch) return Promise.resolve(hit && hit.stats ? copy(hit.stats) : null);
  const wait = call(`${RARE_URL}${promptId}`, { method: 'GET', credentials: 'same-origin', headers: { accept: 'application/json' } })
    .then((res) => (res && res.ok && typeof res.json === 'function' ? res.json() : null))
    .then((body) => {
      if (!body || typeof body !== 'object' || (body.p !== undefined && body.p !== promptId)) throw new Error('bad');
      const stats = cleanStats(body, promptId);
      remember(promptId, { at: env.now(), stats });
      return copy(stats);
    })
    .catch(() => {
      const old = cache.get(promptId);
      const stats = old && old.stats ? old.stats : null;
      remember(promptId, { at: stats ? env.now() - RARE_TTL_MS + RARE_FAIL_MS : env.now(), stats });
      return stats ? copy(stats) : null;
    })
    .finally(() => waits.delete(promptId));
  waits.set(promptId, wait);
  return wait;
}

export function cleanTally(promptId, players, hits) {
  const n = Number(players);
  if (!promptById(promptId) || !Number.isInteger(n) || n < 1 || n > RARE_PLAYERS_MAX) return null;
  if (!hits || typeof hits !== 'object' || Array.isArray(hits)) return null;
  const known = new Set(answerKeys(promptId));
  const rows = [];
  for (const [key, v] of Object.entries(hits)) {
    const c = Number(v);
    if (!known.has(key) || !Number.isInteger(c) || c < 1 || c > n) return null;
    rows.push([key, c]);
  }
  rows.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const out = {};
  let sum = 0;
  for (const [key, c] of rows.slice(0, RARE_KEYS_MAX)) {
    out[key] = c;
    sum += c;
  }
  if (sum > n * HAY_PICKS_MAX) return null;
  return { players: n, hits: out };
}

export function postTally(promptId, players, hits) {
  const body = cleanTally(promptId, players, hits);
  if (!body || !env.fetch) return Promise.resolve(false);
  return call(`${RARE_URL}${promptId}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
    .then((res) => {
      const ok = Boolean(res && res.ok);
      if (ok) {
        const hit = cache.get(promptId);
        if (hit && hit.stats) {
          hit.stats.plays += body.players;
          for (const [k, c] of Object.entries(body.hits)) hit.stats.counts[k] = (hit.stats.counts[k] || 0) + c;
        }
      }
      return ok;
    })
    .catch(() => false);
}

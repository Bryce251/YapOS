export const DEFAULT_COOLDOWNS = Object.freeze({ profile: 5, rank: 3, leaderboard: 5, wrapped: 10, balance: 3, achievements: 3, quests: 3 });

const MAX_SECONDS = 3600;

export function cooldownFor(name, commandDef) {
  const own = commandDef?.cooldown;
  if (typeof own === 'number' && Number.isFinite(own) && own >= 0 && own <= MAX_SECONDS) return own;
  const n = String(name ?? '').toLowerCase();
  return Object.hasOwn(DEFAULT_COOLDOWNS, n) ? DEFAULT_COOLDOWNS[n] : 0;
}

export function createCooldowns({ now = () => Date.now(), max = 10000 } = {}) {
  const until = new Map();

  function prune(t) {
    for (const [k, v] of until) if (v.until <= t) until.delete(k);
    while (until.size > max) until.delete(until.keys().next().value);
  }

  function check(serverId, userId, command, seconds) {
    const s = Number(seconds);
    if (!userId || !command || !(s > 0)) return { ok: true };
    const key = `${serverId || 'dm'}:${userId}:${String(command).toLowerCase()}`;
    const t = now();
    const hit = until.get(key);
    if (hit && hit.until > t) {
      const warned = hit.warned;
      hit.warned = true;
      return { ok: false, waitMs: hit.until - t, warned };
    }
    until.delete(key);
    until.set(key, { until: t + s * 1000, warned: false });
    if (until.size > max) prune(t);
    return { ok: true };
  }

  return {
    check,
    clear() { until.clear(); },
    get size() { return until.size; },
  };
}

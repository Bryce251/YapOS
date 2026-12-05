import { looksLikeFeatureOff, isMissingPermission } from './errors.js';

const sleepFor = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
const MAX_PAGES = 50;
const RETRY_WINDOW_MS = 3000;
const AFTER_MS = 10000;

function timeOf(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? (raw < 1e11 ? raw * 1000 : raw) : null;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : null;
}

const words = (text) => ` ${String(text || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim()} `;

export function auditKind(raw) {
  const a = words(raw?.action);
  const tk = words(raw?.target_kind).trim();
  const has = (re) => re.test(a);
  if (has(/ (unban|unbanned|ban remove|ban removed|ban lift|ban lifted|ban delete|ban revoke)/)) return 'unban';
  if (has(/ (ban|bans|banned|ban add|member ban)( |$)/)) return 'ban';
  const memberish = has(/ (member|members|user|users) /) || tk === 'member' || tk === 'user';
  if (memberish && has(/ roles? /)) {
    if (has(/ (add|added|grant|granted|give|given) /)) return 'role_add';
    if (has(/ (remove|removed|revoke|revoked|take|taken) /)) return 'role_remove';
    return 'member_roles';
  }
  const roleish = has(/ roles? /) || tk === 'role';
  if (roleish) {
    if (has(/ (delete|deleted|remove|removed|trash|trashed) /)) return 'role_delete';
    if (has(/ (create|created|add|added|new|restore|restored) /)) return 'role_create';
    if (has(/ (update|updated|edit|edited|change|changed|move|moved) /)) return 'role_update';
  }
  const channelish = has(/ (channel|channels|category|categories|thread|threads) /) || ['channel', 'category', 'thread'].includes(tk);
  if (channelish) {
    if (has(/ (delete|deleted|remove|removed|trash|trashed) /)) return 'channel_delete';
    if (has(/ (create|created|add|added|new|restore|restored) /)) return 'channel_create';
    if (has(/ (update|updated|edit|edited|change|changed|move|moved|rename|renamed) /)) return 'channel_update';
  }
  if (has(/ (nick|nickname|nickname change|nickname update) /) || /nick/.test(a)) return 'nick';
  if (has(/ (kick|kicked) /)) return 'kick';
  if (has(/ (timeout|timeouts|timed|mute|muted|untimeout) /) || /timeout/.test(a)) return 'timeout';
  if (has(/ (invite|invites) /) || tk === 'invite') {
    if (has(/ (delete|deleted|remove|removed|revoke|revoked) /)) return 'invite_delete';
    return 'invite_create';
  }
  return null;
}

export function normalizeEntry(raw) {
  return {
    id: raw?.id ?? null,
    actorId: raw?.actor_id ?? null,
    action: String(raw?.action || ''),
    kind: auditKind(raw),
    targetId: raw?.target_id ?? null,
    targetKind: raw?.target_kind ?? null,
    targetName: raw?.target_name ?? null,
    extra: raw?.extra ?? null,
    at: timeOf(raw?.created_at),
  };
}

function kindMatches(entryKind, kind) {
  if (entryKind === kind) return true;
  return (kind === 'role_add' || kind === 'role_remove') && entryKind === 'member_roles';
}

function mentionsRole(entry, roleId) {
  const rid = String(roleId);
  if (entry.targetId !== null && String(entry.targetId).includes(rid)) return true;
  if (entry.extra === null || entry.extra === undefined) return false;
  try { return JSON.stringify(entry.extra).includes(rid); } catch { return false; }
}

export function createAudit({ bot, caps, log, now = () => Date.now(), botId = () => bot?.me?.id ?? null, pageSize = 100, minGapMs = 5000, retryDelayMs = 2000, perMinute = 30, deniedMs = 1800000, sleep = sleepFor } = {}) {
  const pages = new Map();
  const inflight = new Map();
  const denied = new Map();
  const fetches = [];
  let blockedUntil = 0;

  const isDenied = (sid) => {
    const until = denied.get(sid);
    if (until === undefined) return false;
    if (until > now()) return true;
    denied.delete(sid);
    return false;
  };

  function keepPage(sid, page) {
    pages.delete(sid);
    pages.set(sid, page);
    while (pages.size > MAX_PAGES) pages.delete(pages.keys().next().value);
  }

  async function load(sid) {
    if (now() < blockedUntil) return { ok: false, reason: 'limited' };
    const cut = now() - 60000;
    while (fetches.length && fetches[0] <= cut) fetches.shift();
    if (fetches.length >= perMinute) return { ok: false, reason: 'limited' };
    fetches.push(now());
    try {
      const raw = typeof bot?.auditLog === 'function'
        ? await bot.auditLog(sid, { limit: pageSize })
        : (await bot.api('GET', `/servers/${sid}/audit-log?limit=${pageSize}`))?.entries;
      const entries = (Array.isArray(raw) ? raw : []).map(normalizeEntry);
      const page = { entries, fetchedAt: now() };
      keepPage(sid, page);
      denied.delete(sid);
      if (caps && caps.state(sid, 'audit_log') !== true) caps.mark(sid, 'audit_log', true);
      return { ok: true, entries, fetchedAt: page.fetchedAt };
    } catch (e) {
      if (looksLikeFeatureOff(e) || e?.status === 404) {
        caps?.mark?.(sid, 'audit_log', false, e?.message);
        return { ok: false, reason: 'off' };
      }
      if (e?.status === 429) {
        blockedUntil = now() + (Number(e?.retryAfter) > 0 ? Number(e.retryAfter) : 60) * 1000;
        return { ok: false, reason: 'limited' };
      }
      if (isMissingPermission(e)) {
        denied.set(sid, now() + deniedMs);
        return { ok: false, reason: 'denied' };
      }
      log?.debug?.('[audit] could not read the audit log', e?.message);
      return { ok: false, reason: 'failed' };
    }
  }

  async function recent(serverId, { since = 0 } = {}) {
    const sid = serverId ? String(serverId) : null;
    if (!sid) return { ok: false, reason: 'failed' };
    if (caps?.state?.(sid, 'audit_log') === false) return { ok: false, reason: 'off' };
    if (isDenied(sid)) return { ok: false, reason: 'denied' };
    const page = pages.get(sid);
    if (page && page.fetchedAt >= since && now() - page.fetchedAt < minGapMs) return { ok: true, entries: page.entries, fetchedAt: page.fetchedAt };
    if (inflight.has(sid)) return inflight.get(sid);
    const run = (async () => {
      if (page) {
        const wait = Math.min(minGapMs, page.fetchedAt + minGapMs - now());
        if (wait > 0) await sleep(wait);
      }
      return load(sid);
    })().catch((e) => {
      log?.debug?.('[audit] audit log lookup failed', e?.message);
      return { ok: false, reason: 'failed' };
    }).finally(() => inflight.delete(sid));
    inflight.set(sid, run);
    return run;
  }

  function pick(entries, { kind, targetId, roleId, at, windowMs }) {
    let best = null;
    const actors = new Set();
    for (const e of entries || []) {
      if (!kindMatches(e.kind, kind)) continue;
      if (targetId !== null && targetId !== undefined && String(e.targetId) !== String(targetId)) continue;
      if (roleId !== null && roleId !== undefined && !mentionsRole(e, roleId)) continue;
      if (e.at === null || e.at < at - windowMs || e.at > at + AFTER_MS) continue;
      actors.add(e.actorId === null || e.actorId === undefined ? null : String(e.actorId));
      if (!best || e.at > best.at) best = e;
    }
    return { best, ambiguous: actors.size > 1 };
  }

  async function find(serverId, { kind, targetId = null, roleId = null, at = now(), windowMs = 30000, retry = true } = {}) {
    return findFrom(serverId, { kind, targetId, roleId, at, windowMs, retry }, at);
  }

  async function findFrom(serverId, q, since) {
    const r = await recent(serverId, { since });
    if (!r.ok) return { ok: false, reason: r.reason };
    const { best: entry, ambiguous } = pick(r.entries, q);
    if (entry) return { ok: true, entry, ambiguous };
    if (q.retry && r.fetchedAt - q.at < RETRY_WINDOW_MS) {
      if (retryDelayMs > 0) await sleep(retryDelayMs);
      return findFrom(serverId, { ...q, retry: false }, r.fetchedAt + 1);
    }
    return { ok: true, entry: null };
  }

  async function who(serverId, kind, opts = {}) {
    const none = { known: false, actorId: null, byYapos: false, entry: null };
    try {
      const r = await find(serverId, { ...opts, kind });
      if (!r.ok || !r.entry || r.ambiguous) return none;
      const actorId = r.entry.actorId ?? null;
      const me = botId();
      return { known: true, actorId, byYapos: !!actorId && !!me && String(actorId) === String(me), entry: r.entry };
    } catch (e) {
      log?.debug?.('[audit] who lookup failed', e?.message);
      return none;
    }
  }

  function available(serverId) {
    const sid = serverId ? String(serverId) : null;
    if (!sid) return null;
    const state = caps?.state?.(sid, 'audit_log');
    if (state === false || isDenied(sid)) return false;
    if (pages.has(sid) || state === true) return true;
    return null;
  }

  function forget(serverId) {
    const sid = String(serverId);
    pages.delete(sid);
    denied.delete(sid);
  }

  return { recent, find, who, available, forget };
}

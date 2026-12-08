import { looksLikeFeatureOff } from './errors.js';

const TTL_MS = 60_000;
export const FAIL_LONG_MS = 5 * 60_000;
export const FAIL_SHORT_MS = 30_000;
const MAX_ENTRIES = 5000;

const lastingFailure = (e) => e?.status === 401 || e?.status === 403 || e?.status === 404 || looksLikeFeatureOff(e);

const caches = new WeakMap();
function cacheOf(engine) {
  let c = caches.get(engine);
  if (!c) { c = new Map(); caches.set(engine, c); }
  return c;
}

const nowOf = (engine) => engine.scheduler?.now?.() ?? Date.now();

function store(c, key, entry) {
  c.delete(key);
  c.set(key, entry);
  while (c.size > MAX_ENTRIES) c.delete(c.keys().next().value);
}

function remember(engine, key, fn) {
  const c = cacheOf(engine);
  const now = nowOf(engine);
  const hit = c.get(key);
  if (hit?.p) return hit.p;
  if (hit && now - hit.at < (hit.ttl ?? TTL_MS)) return hit.error ? Promise.reject(hit.error) : Promise.resolve(hit.value);
  const p = (async () => fn())().then(
    (value) => { if (c.get(key)?.p === p) store(c, key, { at: now, value }); return value; },
    (error) => { if (c.get(key)?.p === p) store(c, key, { at: now, error: error ?? new Error('Lookup failed'), ttl: lastingFailure(error) ? FAIL_LONG_MS : FAIL_SHORT_MS }); throw error; },
  );
  c.set(key, { p });
  return p;
}

export function forgetVisibility(engine) {
  cacheOf(engine).clear();
}

const listOf = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.keys(v).filter((k) => v[k]) : []);
const denies = (o, perm) => listOf(o?.deny).includes(perm);
const allows = (o, perm) => listOf(o?.allow).includes(perm);
const isEveryone = (o, sid) => o?.role_id === null || o?.role_id === undefined || o?.role_id === 'everyone' || o?.role_id === sid;

async function channelOf(engine, sid, channelId) {
  const all = await engine.cache.channels(sid).catch(() => null);
  return Array.isArray(all) ? all.find((c) => c.id === channelId) || null : null;
}

async function overridesOf(engine, channelId) {
  return remember(engine, `o:${channelId}`, async () => {
    const list = await engine.bot.channelPermissions(channelId);
    return Array.isArray(list) ? list : [];
  });
}

export async function isPublicChannel(engine, sid, channelId) {
  if (!sid || !channelId) return false;
  try {
    return await remember(engine, `p:${sid}:${channelId}`, async () => {
      const [ch, overrides] = await Promise.all([channelOf(engine, sid, channelId), overridesOf(engine, channelId).catch((e) => ({ failed: e }))]);
      if (!ch || ch.private) return false;
      if (!Array.isArray(overrides)) throw overrides.failed ?? new Error('Channel permissions lookup failed');
      return !overrides.some((o) => isEveryone(o, sid) && denies(o, 'view_channel'));
    });
  } catch {
    return false;
  }
}

async function isRealAdmin(engine, sid, uid) {
  const server = await engine.perms.server(sid).catch(() => null);
  if (server?.owner_id && server.owner_id === uid) return true;
  const p = await engine.perms.permsOf(sid, uid).catch(() => ({}));
  return !!p.administrator;
}

async function fallbackCanSee(engine, sid, uid, ch, member) {
  if (await isRealAdmin(engine, sid, uid)) return true;
  const mine = new Set(member.roles || []);
  if (ch.private) {
    const allowed = ch.role_ids || ch.roleIds || ch.allowed_role_ids || null;
    if (!Array.isArray(allowed) || !allowed.some((r) => mine.has(r))) return false;
  }
  const overrides = await overridesOf(engine, ch.id);
  const roleAllows = overrides.some((o) => !isEveryone(o, sid) && mine.has(o.role_id) && allows(o, 'view_channel'));
  if (roleAllows) return true;
  const roleDenies = overrides.some((o) => !isEveryone(o, sid) && mine.has(o.role_id) && denies(o, 'view_channel'));
  if (roleDenies) return false;
  return !overrides.some((o) => isEveryone(o, sid) && denies(o, 'view_channel'));
}

export async function canMemberSee(engine, sid, uid, channelId) {
  if (!sid || !uid || !channelId) return false;
  try {
    return await remember(engine, `s:${sid}:${channelId}:${uid}`, async () => {
      const directOf = async () => (typeof engine.bot.getPermissions === 'function' ? engine.bot.getPermissions(sid, uid, channelId) : null);
      const [member, ch, direct] = await Promise.all([
        engine.perms.member(sid, uid).catch(() => null),
        channelOf(engine, sid, channelId),
        directOf().catch(() => null),
      ]);
      if (!member) return false;
      if (!ch) return false;
      if (direct && typeof direct === 'object') {
        if (direct.owner || direct.administrator) return true;
        const view = direct.permissions?.view_channel;
        if (view === true) return true;
        if (view === false) return false;
      }
      return await fallbackCanSee(engine, sid, uid, ch, member);
    });
  } catch {
    return false;
  }
}

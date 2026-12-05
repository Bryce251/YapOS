const dec = (v) => {
  try { return decodeURIComponent(v); } catch { return v; }
};
const str = (v) => (v === undefined || v === null || v === '' ? null : String(v));

const RULES = [
  ['POST', /^\/servers\/([^/]+)\/bans$/, (m, b) => ({ kind: 'ban', serverId: m[1], targetId: str(b?.user_id) })],
  ['DELETE', /^\/servers\/([^/]+)\/bans\/([^/]+)$/, (m) => ({ kind: 'unban', serverId: m[1], targetId: dec(m[2]) })],
  ['POST', /^\/servers\/([^/]+)\/kick$/, (m, b) => ({ kind: 'kick', serverId: m[1], targetId: str(b?.user_id) })],
  ['POST', /^\/servers\/([^/]+)\/timeouts$/, (m, b) => ({ kind: 'timeout', serverId: m[1], targetId: str(b?.user_id) })],
  ['PUT', /^\/servers\/([^/]+)\/members\/([^/]+)\/roles\/([^/]+)$/, (m) => ({ kind: 'role_add', serverId: m[1], targetId: dec(m[2]), roleId: dec(m[3]) })],
  ['DELETE', /^\/servers\/([^/]+)\/members\/([^/]+)\/roles\/([^/]+)$/, (m) => ({ kind: 'role_remove', serverId: m[1], targetId: dec(m[2]), roleId: dec(m[3]) })],
  ['PATCH', /^\/servers\/([^/]+)\/members\/([^/]+)$/, (m) => ({ kind: 'nick', serverId: m[1], targetId: dec(m[2]) })],
  ['POST', /^\/servers\/([^/]+)\/roles$/, (m) => ({ kind: 'role_create', serverId: m[1] })],
  ['PATCH', /^\/servers\/([^/]+)\/roles\/([^/]+)$/, (m) => ({ kind: 'role_update', serverId: m[1], targetId: dec(m[2]), roleId: dec(m[2]) })],
  ['DELETE', /^\/servers\/([^/]+)\/roles\/([^/]+)$/, (m) => ({ kind: 'role_delete', serverId: m[1], targetId: dec(m[2]), roleId: dec(m[2]) })],
  ['POST', /^\/servers\/([^/]+)\/channels$/, (m) => ({ kind: 'channel_create', serverId: m[1] })],
  ['PATCH', /^\/channels\/([^/]+)$/, (m) => ({ kind: 'channel_update', serverId: null, targetId: dec(m[1]) })],
  ['DELETE', /^\/channels\/([^/]+)$/, (m) => ({ kind: 'channel_delete', serverId: null, targetId: dec(m[1]) })],
  ['POST', /^\/servers\/([^/]+)\/invites$/, (m) => ({ kind: 'invite_create', serverId: m[1] })],
  ['DELETE', /^\/servers\/([^/]+)\/invites\/([^/]+)$/, (m) => ({ kind: 'invite_delete', serverId: m[1], targetId: dec(m[2]) })],
];

export function classifyCall(method, path, body) {
  const verb = String(method || '').toUpperCase();
  const p = String(path || '').split('?')[0];
  for (const [m, re, build] of RULES) {
    if (m !== verb) continue;
    const hit = re.exec(p);
    if (!hit) continue;
    const out = build(hit, body);
    return { kind: out.kind, serverId: out.serverId ?? null, targetId: out.targetId ?? null, roleId: out.roleId ?? null };
  }
  return null;
}

function createdId(kind, out) {
  if (kind === 'role_create') return out?.role?.id ?? out?.id ?? null;
  if (kind === 'channel_create') return out?.channel?.id ?? out?.id ?? null;
  if (kind === 'invite_create') return out?.invite?.code ?? out?.code ?? null;
  return null;
}

export function createSelfActions({ now = () => Date.now(), ttlMs = 600000, max = 5000 } = {}) {
  const entries = new Map();
  let seq = 0;

  function prune() {
    const cut = now() - ttlMs;
    for (const [k, e] of entries) {
      if (entries.size <= max && e.at >= cut) break;
      entries.delete(k);
    }
  }

  function note({ kind, serverId = null, targetId = null, roleId = null } = {}) {
    const token = ++seq;
    entries.set(token, { kind: String(kind || ''), serverId: str(serverId), targetId: str(targetId), roleId: str(roleId), at: now(), pending: true });
    prune();
    return token;
  }

  function resolve(token, { targetId } = {}) {
    const e = entries.get(token);
    if (!e) return;
    e.pending = false;
    const id = str(targetId);
    if (id && !e.targetId) {
      e.targetId = id;
      if (e.kind.startsWith('role_') && !e.roleId) e.roleId = id;
    }
  }

  function drop(token) { entries.delete(token); }

  function recent(serverId, kind, { targetId = null, roleId = null, withinMs = 120000 } = {}) {
    const cut = now() - withinMs;
    const sid = str(serverId);
    const tid = str(targetId);
    const rid = str(roleId);
    for (const e of entries.values()) {
      if (e.kind !== kind || e.at < cut) continue;
      if (e.serverId !== null && e.serverId !== sid) continue;
      const open = e.pending && e.targetId === null;
      if (tid !== null && e.targetId !== tid && !open) continue;
      if (rid !== null && e.roleId !== rid && !(open && e.roleId === null)) continue;
      return true;
    }
    return false;
  }

  function install(bot) {
    if (!bot || typeof bot.api !== 'function' || bot.api.yaposSelfActions) return;
    const base = bot.api;
    const wrapped = async function selfActionsApi(method, path, body, opts) {
      const c = classifyCall(method, path, body);
      if (!c) return base.call(bot, method, path, body, opts);
      const token = note(c);
      let out;
      try {
        out = await base.call(bot, method, path, body, opts);
      } catch (e) {
        drop(token);
        throw e;
      }
      resolve(token, { targetId: createdId(c.kind, out) });
      return out;
    };
    wrapped.yaposSelfActions = true;
    bot.api = wrapped;
  }

  return {
    note,
    resolve,
    drop,
    recent,
    install,
    get size() { return entries.size; },
  };
}

import { card } from './ui.js';
import { clip, parseDuration, parseBool } from './parse.js';

export const LOG_WINDOW_MS = 5000;
export const LOG_MIN_GAP_MS = 20_000;
export const LOG_MAX_PENDING = 200;
export const LOG_DETAIL_MAX = 3;
export const LOG_LINES_MAX = 15;
export const WHO_PER_FLUSH = 10;
export const LATE_SKIP_MS = 10 * 60_000;
export const MAX_TRACKERS = 2000;
export const MAX_LAST_KNOWN = 5000;
export const NUKE = Object.freeze({ count: 5, minutes: 3, countMin: 3, countMax: 50, minutesMin: 1, minutesMax: 60, pingMax: 5 });
export const NUKE_KINDS = ['channel_delete', 'role_delete', 'ban_add'];

const noPing = (text) => String(text ?? '').replace(/@/g, '@​');
const plain = (text, n) => clip(noPing(text).replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim(), n);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const idOf = (x) => (typeof x === 'string' ? x : x && typeof x === 'object' ? x.id ?? x.role_id ?? null : null);

export function roleIdsOf(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const r of list) {
    const id = idOf(r);
    if (id && !out.includes(String(id))) out.push(String(id));
  }
  return out;
}

export function memberUpdateShape(ev) {
  const e = ev || {};
  const userId = e.user_id ?? e.member?.id ?? e.user?.id ?? null;
  const hasNick = Object.prototype.hasOwnProperty.call(e, 'nickname') || (e.member && Object.prototype.hasOwnProperty.call(e.member, 'nickname'));
  const rawNick = e.nickname !== undefined ? e.nickname : e.member?.nickname;
  const nickname = rawNick === undefined || rawNick === null || rawNick === '' ? null : String(rawNick);
  const roles = roleIdsOf(Array.isArray(e.roles) ? e.roles : Array.isArray(e.role_ids) ? e.role_ids : e.member?.roles);
  const username = e.username ?? e.user?.username ?? e.member?.username ?? null;
  return { serverId: e.server_id ?? null, userId: userId ? String(userId) : null, nickname, hasNick: !!hasNick, roles, username };
}

export function roleShape(ev) {
  const e = ev || {};
  const role = e.role && typeof e.role === 'object' ? e.role : e;
  const roleId = role.id ?? e.role_id ?? null;
  return { serverId: e.server_id ?? role.server_id ?? null, roleId: roleId ? String(roleId) : null, name: role.name ?? e.name ?? null };
}

export function banShape(ev) {
  const e = ev || {};
  const userId = e.user_id ?? e.user?.id ?? null;
  return { serverId: e.server_id ?? null, userId: userId ? String(userId) : null, name: e.username ?? e.user?.username ?? null };
}

export function channelShape(ev) {
  const e = ev || {};
  const ch = e.channel && typeof e.channel === 'object' ? e.channel : e;
  const channelId = ch.id ?? e.channel_id ?? null;
  return { serverId: e.server_id ?? ch.server_id ?? null, channelId: channelId ? String(channelId) : null, name: ch.name ?? e.name ?? null, event: e.event ?? null };
}

export function diffRoles(before, after) {
  const a = new Set(before || []);
  const b = new Set(after || []);
  return { added: [...b].filter((r) => !a.has(r)), removed: [...a].filter((r) => !b.has(r)) };
}

export const isEveryoneRole = (role, serverId) => !!role && (/^@?everyone$/i.test(role.name || '') || role.roleId === 'everyone' || role.id === 'everyone' || (serverId && (role.roleId === serverId || role.id === serverId)));

const userText = (id, name) => (id ? `<@${id}>${name ? ` (${plain(name, 40)})` : ''}` : name ? plain(name, 40) : 'Someone');
const roleText = (name, id) => (name ? `**@${plain(name, 60)}**` : id ? `<@&${id}>` : '**a role**');
const channelText = (name, id) => (name ? `**#${plain(name, 60)}**` : id ? `<#${id}>` : '**a channel**');
const byText = (actorId) => (actorId ? ` by <@${actorId}>` : '');

function roleNames(ids, roleName) {
  return ids.map((id) => {
    const n = roleName?.(id);
    return n ? `**@${plain(n, 40)}**` : `<@&${id}>`;
  });
}

function joinList(parts) {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export const ITEM_TITLES = {
  ban: '🔨 Member banned',
  unban: '🔓 Ban lifted',
  role_create: '🆕 Role created',
  role_update: '✏️ Role changed',
  role_delete: '🗑️ Role deleted',
  channel_create: '#️⃣ Channel created',
  channel_delete: '🗑️ Channel deleted',
  member_roles: '🎭 Roles changed',
  member: '🎭 Roles or nickname changed',
  nick: '🏷️ Nickname changed',
};

const ITEM_COLORS = {
  ban: 'mod', unban: 'ok', role_create: 'info', role_update: 'info', role_delete: 'warn', channel_create: 'info', channel_delete: 'warn', member_roles: 'muted', member: 'muted', nick: 'muted',
};

export function itemText(item, { roleName } = {}) {
  const by = byText(item.actorId);
  switch (item.kind) {
    case 'ban':
    case 'unban':
      return `${userText(item.userId, item.name)}${by}`;
    case 'role_create':
    case 'role_delete':
      return `${roleText(item.name, item.kind === 'role_delete' ? null : item.roleId)}${by}`;
    case 'role_update':
      return `${roleText(item.name, item.roleId)}${by}${item.times > 1 ? ` (${item.times} changes)` : ''}`;
    case 'channel_create':
      return `${channelText(item.name, item.channelId)}${by}`;
    case 'channel_delete':
      return `${channelText(item.name, null)}${by}`;
    case 'member_roles': {
      const parts = [];
      if (item.added?.length) parts.push(`added ${joinList(roleNames(item.added, roleName))}`);
      if (item.removed?.length) parts.push(`removed ${joinList(roleNames(item.removed, roleName))}`);
      return `<@${item.userId}>: ${parts.join(', ') || 'roles changed'}${by}`;
    }
    case 'member': {
      const list = roleNames(item.roles || [], roleName);
      const nick = item.nickname ? `\nNickname: **${plain(item.nickname, 40)}**` : '';
      return `<@${item.userId}> now has: ${list.length ? list.join(', ') : 'no roles'}${by}${nick}`;
    }
    case 'nick': {
      if (item.after === null) return `<@${item.userId}>: nickname cleared${item.before ? ` (was **${plain(item.before, 40)}**)` : ''}${by}`;
      if (!item.beforeKnown) return `<@${item.userId}> is now called **${plain(item.after, 40)}**${by}`;
      return `<@${item.userId}>: **${item.before ? plain(item.before, 40) : 'no nickname'}** → **${plain(item.after, 40)}**${by}`;
    }
    default:
      return '';
  }
}

export function itemEmbed(item, opts = {}) {
  return card({ title: ITEM_TITLES[item.kind] || '📝 Server change', body: clip(itemText(item, opts), 3000), color: ITEM_COLORS[item.kind] || 'muted' });
}

export function itemLine(item, opts = {}) {
  const title = ITEM_TITLES[item.kind] || '📝 Server change';
  const icon = title.split(' ')[0];
  const label = title.slice(icon.length + 1);
  return `${icon} ${label}: ${itemText(item, opts).replace(/\n/g, ' · ')}`;
}

export function serverLogEmbeds(items, dropped = 0, opts = {}) {
  if (!items.length) return [];
  if (items.length <= LOG_DETAIL_MAX && !dropped) return items.map((it) => itemEmbed(it, opts));
  const lines = items.slice(0, LOG_LINES_MAX).map((it) => clip(itemLine(it, opts), 240));
  const more = items.length - LOG_LINES_MAX + dropped;
  if (more > 0) lines.push(`…and ${more} more.`);
  const total = items.length + dropped;
  return [card({ title: `📝 Server log: ${plural(total, 'change')}`, body: clip(lines.join('\n'), 3800), color: 'muted' })];
}

export function nukeParts(counts = {}) {
  const parts = [];
  if (counts.channel_delete) parts.push(`deleted ${plural(counts.channel_delete, 'channel')}`);
  if (counts.role_delete) parts.push(`deleted ${plural(counts.role_delete, 'role')}`);
  if (counts.ban_add) parts.push(`banned ${plural(counts.ban_add, 'member')}`);
  return joinList(parts);
}

export const UNKNOWN_ACTOR = "Someone (I can't see who. Yapin's audit log isn't on here yet, or my role needs **View Audit Log**.)";
export const ALERT_TITLE = '🚨 Lots of deletions';
export const ALERT_FOOTER = 'Mass deletion alert · change it in /mod settings';

export function alertEmbed({ actorId = null, counts = {}, minutes = NUKE.minutes } = {}) {
  const who = actorId ? `<@${actorId}>` : UNKNOWN_ACTOR;
  const m = Number(minutes) || NUKE.minutes;
  const body = `${who} ${nukeParts(counts)} in the last ${m} minute${m === 1 ? '' : 's'}.\nI don't punish anyone by myself. If this wasn't planned, take away their roles or ban them, then check Server settings. Deleted roles can be restored from the trash there.`;
  return card({ title: ALERT_TITLE, body, color: 'error', footer: ALERT_FOOTER });
}

export const alertContent = (roleIds = []) => (roleIds || []).filter(Boolean).map((id) => `<@&${id}>`).join(' ');

export function createAlertTracker({ now = () => Date.now(), max = MAX_TRACKERS } = {}) {
  const trackers = new Map();

  function prune(t, windowMs, at) {
    for (const k of NUKE_KINDS) t.times[k] = t.times[k].filter((x) => at - x < windowMs);
  }

  function sweep(at) {
    for (const [key, t] of trackers) if (at - t.last >= t.windowMs) trackers.delete(key);
  }

  function hit(key, kind, { minutes = NUKE.minutes } = {}) {
    if (!NUKE_KINDS.includes(kind)) return null;
    const at = now();
    const windowMs = Math.max(1, Number(minutes) || NUKE.minutes) * 60_000;
    let t = trackers.get(key);
    if (t && at - t.last >= t.windowMs) {
      trackers.delete(key);
      t = null;
    }
    if (!t) {
      if (trackers.size >= max) sweep(at);
      while (trackers.size >= max) trackers.delete(trackers.keys().next().value);
      t = { key, times: Object.fromEntries(NUKE_KINDS.map((k) => [k, []])), totals: Object.fromEntries(NUKE_KINDS.map((k) => [k, 0])), last: at, startedAt: at, windowMs, alert: null };
      trackers.set(key, t);
    }
    t.windowMs = windowMs;
    t.last = at;
    prune(t, windowMs, at);
    t.times[kind].push(at);
    t.totals[kind]++;
    const total = NUKE_KINDS.reduce((n, k) => n + t.times[k].length, 0);
    return { tracker: t, total, counts: { ...t.totals }, windowCounts: Object.fromEntries(NUKE_KINDS.map((k) => [k, t.times[k].length])) };
  }

  return {
    hit,
    get: (key) => trackers.get(key) || null,
    clearServer(sid) { for (const k of [...trackers.keys()]) if (k.startsWith(`${sid}:`)) trackers.delete(k); },
    reset() { trackers.clear(); },
    get size() { return trackers.size; },
  };
}

export function createLogQueue({ windowMs = LOG_WINDOW_MS, minGapMs = LOG_MIN_GAP_MS, maxPending = LOG_MAX_PENDING, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout, onDue = () => {} } = {}) {
  const pending = new Map();
  const lastFlush = new Map();
  let wait = windowMs;

  function push(sid, item) {
    let p = pending.get(sid);
    if (!p) pending.set(sid, (p = { items: [], dropped: 0, timer: null }));
    const same = item.kind === 'role_update' && item.roleId ? p.items.find((x) => x.kind === 'role_update' && x.roleId === item.roleId) : null;
    if (same) {
      same.times = (same.times || 1) + 1;
      if (item.name) same.name = item.name;
    } else if (p.items.length >= maxPending) p.dropped++;
    else p.items.push({ ...item, times: item.times || 1 });
    if (!p.timer) {
      const delay = Math.max(wait, (lastFlush.get(sid) ?? -Infinity) + minGapMs - now());
      p.timer = setTimer(() => onDue(sid), Math.max(0, delay));
      p.timer?.unref?.();
    }
    return p.items.length + p.dropped;
  }

  function take(sid) {
    const p = pending.get(sid);
    if (!p) return null;
    if (p.timer) clearTimer(p.timer);
    pending.delete(sid);
    return { items: p.items, dropped: p.dropped };
  }

  function clear(sid) {
    const p = pending.get(sid);
    if (p?.timer) clearTimer(p.timer);
    pending.delete(sid);
    lastFlush.delete(sid);
  }

  function clearAll() {
    for (const p of pending.values()) if (p.timer) clearTimer(p.timer);
    pending.clear();
    lastFlush.clear();
  }

  return {
    push,
    take,
    clear,
    clearAll,
    flushed(sid) { lastFlush.set(sid, now()); },
    pending: (sid) => pending.get(sid)?.items.length ?? 0,
    setWindow(ms) { wait = Math.max(0, Number(ms) || 0); },
    get windowMs() { return wait; },
  };
}

export function parseAlertArgs(tokens = []) {
  const words = tokens.map((t) => String(t ?? '').trim()).filter(Boolean);
  if (!words.length) return { show: true };
  const first = words[0].toLowerCase();
  if (/^(ping|pings|mention|mentions|notify)$/.test(first)) {
    const rest = words.slice(1);
    if (!rest.length) return { error: 'ping' };
    if (rest.length === 1 && /^(off|none|clear|remove|nobody|no|stop)$/i.test(rest[0])) return { ping: [] };
    return { ping: rest };
  }
  if (words.length === 1 && parseBool(first) !== null && !/^\d+$/.test(first)) return { on: parseBool(first) };
  if (/^\d+$/.test(first)) {
    const count = Number(first);
    if (count < NUKE.countMin || count > NUKE.countMax) return { error: 'count' };
    if (words.length === 1) return { count };
    if (words.length > 2) return { error: 'usage' };
    const ms = parseDuration(words[1], { bareUnit: 'm' });
    if (!ms || ms % 60_000 !== 0) return { error: 'minutes' };
    const minutes = ms / 60_000;
    if (minutes < NUKE.minutesMin || minutes > NUKE.minutesMax) return { error: 'minutes' };
    return { count, minutes };
  }
  return { error: 'usage' };
}

export function checkCount(v) {
  const s = String(v ?? '').trim();
  if (!/^\d{1,3}$/.test(s)) return null;
  const n = Number(s);
  return n >= NUKE.countMin && n <= NUKE.countMax ? n : null;
}

export function checkMinutes(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const ms = /^\d+$/.test(s) ? Number(s) * 60_000 : parseDuration(s, { bareUnit: 'm' });
  if (!ms || ms % 60_000 !== 0) return null;
  const n = ms / 60_000;
  return n >= NUKE.minutesMin && n <= NUKE.minutesMax ? n : null;
}

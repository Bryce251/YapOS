import { VERSION, hideSecret } from './config.js';
import { parseBool, parseDuration } from './parse.js';
import { avatarUrl, avatarOf, pickAvatar } from './links.js';
import { HARD_CAP } from './limits.js';
import { canGiveCurrency, CURRENCY, GLOBAL_KEY, withGiftBadges, badgeGifts, customBadges, customBadgeVersion, setCustomBadges, FOUNDER_BADGE, onBoards } from './global.js';
import { profileSync } from './profiles-sync.js';
import { createOwnerActions } from './owner-actions.js';

const IDLE_MS = 5_000;
const HOT_MS = 2_000;
const AFTER_JOBS_MS = 250;
const FOLLOW_MS = 700;
const FOLLOW_WINDOW_MS = 4_000;
const JOB_WORKERS = 4;
const BG_HEAD_START_MS = 250;
const ACCESS_SNAPSHOT_MS = 2 * 60_000;
const WRITE_JOBS = new Set(['change', 'modaction', 'ticketaction']);
const FIRST_BACKOFF_MS = 5_000;
const MAX_BACKOFF_MS = 60_000;
const START_DELAY_MS = 1_000;
const REQUEST_TIMEOUT_MS = 15_000;
const SNAPSHOT_EVERY_MS = 10 * 60_000;
const GRANT_FRESH_MS = 60 * 60_000;
const PUBLIC_EVERY_MS = 15 * 60_000;
const REFRESH_PER_TICK = 3;
const PART_MAX_BYTES = 512 * 1024;
const MAX_CASES = 2000;
const MAX_JOBS = 25;
const MAX_KEYS = 60;
const MAX_STRING = 4000;
const MAX_VALUE_CHARS = 20_000;
const MAX_DATA_CHARS = 100_000;
const MAX_PENDING_RESULTS = 100;
const TOP = 100;
const BOARD_SERVERS = 25;
const RECENT = 10;
const MEMBER_CASES = 50;
const APP_RE = /^[a-z0-9_-]{1,32}$/;
const SAFE_ID = /^[\w-]{1,64}$/;
const GRANT_LEVELS = new Set(['admin', 'owner']);
const NOT_ADMIN = 'You need to be an admin of this server.';
const LOOKUP_FAILED = "YapOS couldn't check your role just now. Try again in a minute.";
const TOO_BIG = 'YapOS sent an answer that was too big.';
const SERVER_ID = /^[0-9a-f-]{36}$/i;
const RESULT_MAX_BYTES = 500 * 1024;
const RESULTS_BATCH_BYTES = 1_500_000;
const RESULTS_PER_POST = 100;
const BOT_SERVERS_MS = 5 * 60_000;
const PAGE_SIZE = 50;
const MAX_PAGE = 100;
const MAX_QUERY = 100;
const MAX_REASON = 500;
const MAX_DURATION = 20;
const MAX_NICK = 32;
const MAX_NOTE = 500;
const MAX_CASE_NUMBER = 1_000_000_000;
const MEMBER_CACHE_CAP = 2000;
const STATS_DAYS = 14;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const YEAR_MS = 365 * DAY_MS;
const RESULT_ROOM = RESULT_MAX_BYTES - 8 * 1024;
const MEMBER_SORTS = new Set(['joined_new', 'joined_old', 'name']);
const TICKET_STATUSES = new Set(['open', 'closed', 'all']);
const TICKET_ACTIONS = new Set(['claim', 'unclaim', 'close']);
const MOD_ACTIONS = new Set(['warn', 'timeout', 'untimeout', 'kick', 'ban', 'unban', 'unwarn', 'role_add', 'role_remove', 'nick', 'note']);
const NO_CAN = Object.freeze({ warn: false, unwarn: false, timeout: false, kick: false, ban: false, unban: false, role: false, nick: false, note: false });
const MOD_OFF = "Mod isn't installed here. Install it first.";
const TICKETS_OFF = "Tickets isn't installed here. Install it first.";
const UNKNOWN_JOB = "I don't know that job.";
const BAD_LENGTH = "I couldn't read that length. Try something like 10m, 2h or 3d.";
const OWNER_ONLY = 'Only the bot owner can change this.';
const MAX_WANTED = 25;
const PROFILE_WORKERS = 4;
const SERVER_WORKERS = 6;
const PEOPLE_TTL_MS = 12 * 60 * 60 * 1000;
const PEOPLE_GONE_TTL_MS = 6 * 60 * 60 * 1000;
const PEOPLE_PER_BOARD = 80;
const PEOPLE_MAX = 2000;
const PEOPLE_WAIT_MS = 15_000;
const PROFILE_LOOKUP_MS = 5_000;
const PROFILE_QUEUE_MAX = 200;
const PROFILE_RETRIES = 3;
const PROFILE_TEXT_MAX = 64;
const PARTY_ROWS = 100;
const PARTY_XP_MAX = 200;
const PARTY_APPLIED_KEEP = 1000;
const PARTY_STATS_IDS = 25;
const PARTY_STATS_MS = 60_000;
const PARTY_STATS_CACHE = 2000;
export const CLANS_PER_POST = 100;
export const CLAN_IDS_PER_POST = 5000;
const CLAN_JOINS_MAX = 50;
const CLAN_RESULTS_KEEP = 500;
const CLAN_RETRY_MS = 60_000;
const CLAN_CODES = new Set(['joined', 'already', 'invite_only', 'in_clan', 'gone', 'bot', 'failed']);
const CLAN_ACTIONS_MAX = 50;
const CLAN_ACTION_CODE = /^[a-z_]{1,24}$/;
const CLAN_EVENTS_PER_POST = 500;
const PARTY_BADGES_MAX = 40;
const PARTY_REASON = 'YapOS Party';
const PARTY_NS = 'party';
const PARTY_GAME_RE = /^[a-z0-9_-]{1,32}$/;
const PARTY_BADGE_RE = /^[A-Za-z0-9_.:-]{1,48}$/;
const PARTY_SHARDS_MAX = 10000;
const PARTY_SHARD_REASONS = new Set(['play', 'win', 'place', 'winstreak', 'tournament', 'prediction', 'daily', 'streak']);
const PARTY_RATE_KEYS = Object.freeze(['play', 'win', 'tournament', 'prediction']);

export const SLUG_RE = /^[a-z0-9-]{3,32}$/;

export const accept = (value) => ({ value });
export const reject = (error) => ({ error });
export const isBlank = (v) => v === null || v === undefined || (typeof v === 'string' && !v.trim());
export const plainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

export function toBool(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number' && (v === 0 || v === 1)) return v === 1;
  return typeof v === 'string' ? parseBool(v) : null;
}

export function boolField(spec) {
  return {
    type: 'boolean',
    web: true,
    ...spec,
    validate: spec.validate || ((ctx, v) => {
      const b = toBool(v);
      return b === null ? reject('Use on or off.') : accept(b);
    }),
  };
}

export const safeId = (v) => {
  const s = String(v ?? '').trim();
  const m = /^<(?:#|@&|@!?)([\w-]+)>$/.exec(s);
  const id = m ? m[1] : s;
  return SAFE_ID.test(id) ? id : null;
};

export function idList(v) {
  if (v === null || v === undefined || v === '') return [];
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const x of v) {
    const id = safeId(x);
    if (!id) return null;
    out.push(id);
  }
  return out;
}

export async function channelById(ctx, v, kind = 'text') {
  const id = safeId(v);
  if (!id) return null;
  const ch = await ctx.findChannel(`<#${id}>`, kind).catch(() => null);
  if (!ch || ch.id !== id) return null;
  if (ch.server_id && ch.server_id !== ctx.serverId) return null;
  return ch;
}

export async function roleById(ctx, v) {
  const id = safeId(v);
  if (!id) return null;
  const role = await ctx.findRole(`<@&${id}>`).catch(() => null);
  return role && role.id === id ? role : null;
}

function readPath(obj, key) {
  let cur = obj;
  for (const part of key.split('.')) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

export function fieldValue(field, cfg, core, sid = null) {
  if (typeof field.read === 'function') return field.read(cfg, core, sid);
  if (field.key.startsWith('core.')) return readPath(core, field.key.slice(5));
  return readPath(cfg, field.key);
}

export async function saveField(ctx, field, value, all) {
  if (typeof field.save === 'function') return field.save(ctx, value, all);
  if (field.key.startsWith('core.')) {
    ctx.engine.settings.patchCore(ctx.serverId, { [field.key.slice(5)]: value });
    return undefined;
  }
  const dot = field.key.indexOf('.');
  if (dot < 0) {
    ctx.patchConfig({ [field.key]: value });
    return undefined;
  }
  const top = field.key.slice(0, dot);
  const rest = field.key.slice(dot + 1);
  const cur = ctx.config()[top];
  ctx.patchConfig({ [top]: { ...(plainObject(cur) ? cur : {}), [rest]: value } });
  return undefined;
}

function withLabels(out, field, cfg, core) {
  if (typeof field.labels !== 'function') return out;
  try {
    const labels = field.labels(cfg, core);
    if (plainObject(labels)) out.labels = Object.fromEntries(Object.entries(labels).filter(([, v]) => typeof v === 'string').slice(0, 50).map(([k, v]) => [k, v.slice(0, 60)]));
  } catch {}
  return out;
}

export function jsonSafe(value, depth = 0) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : value === Infinity ? 'inf' : null;
  if (depth > 6) return value;
  if (Array.isArray(value)) return value.map((v) => jsonSafe(v, depth + 1));
  if (plainObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, jsonSafe(v, depth + 1)]));
  return value;
}

export function publicSchema(field, defaults = {}) {
  const out = { key: field.key, label: field.label || field.key, help: field.help || '', type: field.type || 'string' };
  const def = field.default !== undefined ? field.default : field.key.startsWith('core.') ? null : readPath(defaults, field.key);
  out.default = def === undefined ? null : jsonSafe(structuredClone(def));
  for (const k of ['min', 'max', 'step', 'maxLength']) {
    const v = field[k];
    if (typeof v !== 'number') continue;
    if (Number.isFinite(v)) out[k] = v;
    else if (k === 'max') out[k] = HARD_CAP;
  }
  if (field.unlimited === true) out.unlimited = true;
  if (Array.isArray(field.options)) out.options = field.options.map((o) => (typeof o === 'object' ? { value: o.value, label: String(o.label ?? o.value) } : { value: o, label: String(o) }));
  out.web = field.web === true;
  out.owner = field.owner === true;
  if (typeof field.editor === 'string') out.editor = field.editor;
  if (field.note) out.note = field.note;
  return out;
}

function tooBig(value) {
  let big = false;
  const walk = (v, depth) => {
    if (big) return;
    if (depth > 6) { big = true; return; }
    if (typeof v === 'string') { if (v.length > MAX_STRING) big = true; return; }
    if (Array.isArray(v)) { if (v.length > 1000) big = true; else v.forEach((x) => walk(x, depth + 1)); return; }
    if (v && typeof v === 'object') { const e = Object.entries(v); if (e.length > 200) big = true; else e.forEach(([k, x]) => { if (k.length > 100) big = true; walk(x, depth + 1); }); }
  };
  walk(value, 0);
  if (big) return true;
  try { return JSON.stringify(value ?? null).length > MAX_VALUE_CHARS; } catch { return true; }
}

const plainName = (text) => String(text ?? '').replace(/<[@#][!&]?[\w-]+>/g, '').replace(/[*_~`|\\<>@#]/g, '').replace(/\s+/g, ' ').trim().slice(0, 64) || 'Someone';
const memberName = (m) => plainName(m?.nickname || m?.display_name || m?.username || 'Someone');

function cleanBase(url) {
  if (!url || typeof url !== 'string') return { base: null, reason: null };
  let u;
  try { u = new URL(url.trim()); } catch { return { base: null, reason: "the dashboard address isn't a valid link" }; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return { base: null, reason: 'the dashboard address has to start with https://' };
  return { base: `${u.origin}${u.pathname.replace(/\/+$/, '')}`, reason: null };
}

const blank = (v) => v === undefined || v === null || v === '';

function textArg(v, max) {
  if (blank(v)) return '';
  return typeof v === 'string' && v.length <= max ? v : null;
}

function intArg(v, min, max, fallback) {
  if (blank(v)) return fallback;
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,10}$/.test(v.trim()) ? Number(v.trim()) : NaN;
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function optionalId(v) {
  if (blank(v)) return '';
  return typeof v === 'string' ? safeId(v) : null;
}

function durationArg(text) {
  const s = text.trim().toLowerCase();
  if (!s) return 0;
  const years = /^(\d{1,2})\s*(?:y|yr|yrs|year|years)$/.exec(s);
  if (years) return Number(years[1]) * YEAR_MS;
  const ms = parseDuration(s);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

const isBotMember = (m, botId) => !!m && (m.id === botId || m.bot === true || m.is_bot === true || (Array.isArray(m.badges) && m.badges.includes('bot')));
const joinedAt = (m) => { const t = Date.parse(m?.joined_at ?? ''); return Number.isFinite(t) ? t : null; };
const isEveryone = (r, sid) => /^@?everyone$/i.test(r?.name || '') || r?.id === sid || r?.id === 'everyone';

function utcDayStart(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function emptyDays(t) {
  const first = utcDayStart(t) - (STATS_DAYS - 1) * DAY_MS;
  return Array.from({ length: STATS_DAYS }, (_, i) => ({ day: new Date(first + i * DAY_MS).toISOString().slice(0, 10), count: 0 }));
}

function sizeOf(value) {
  try { return Buffer.byteLength(JSON.stringify(value ?? null)); } catch { return Infinity; }
}

export function createDashboard({ engine, url, secret, fetch: fetchImpl = globalThis.fetch, now = () => Date.now(), setTimeout: setT = setTimeout, clearTimeout: clearT = clearTimeout, log = engine.log } = {}) {
  hideSecret(secret);
  const { base, reason } = cleanBase(url);
  const key = typeof secret === 'string' ? secret.trim() : '';
  const enabled = !!(base && key && typeof fetchImpl === 'function');
  const state = {
    timer: null, stopped: true, busy: false, failures: 0, delay: null, hot: false,
    used: new Map(), snapped: new Map(), published: new Map(), pending: [],
    gone: new Set(), botIds: null, botIdsAt: -Infinity, dirty: new Set(), boardAt: -Infinity, profileRun: null, profileQueue: new Set(), profileRetry: new Set(), profileTries: new Map(),
    reportsOpen: 0, partyStats: new Map(), partyAcks: [], shardAcks: [], ratesDirty: true, ratesRun: null,
    catalogDirty: true, catalogRun: null, catalogMonth: null, people: new Map(), peopleRun: null,
    clanRev: null, clanSent: new Map(), clanFull: false, clanRetryAt: -Infinity, clanResults: new Map(), clanActionResults: new Map(), clanFeedSent: 0, clanFeedId: null, clanSettingsSig: null,
    bgRun: null, bgWaited: 0, followUntil: -Infinity, snapGen: new Map(), pubGen: new Map(),
  };

  const bump = (map, sid) => {
    const n = (map.get(sid) ?? 0) + 1;
    map.set(sid, n);
    return n;
  };

  async function request(method, path, body) {
    const headers = { authorization: `Bearer ${key}`, accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetchImpl(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    let data = null;
    try {
      const text = await res.text();
      data = text ? JSON.parse(text) : null;
    } catch { data = null; }
    return { ok: !!res.ok, status: res.status, data };
  }

  async function levelOf(sid, uid) {
    const { perms } = engine;
    perms.invalidateKey(`m:${sid}:${uid}`);
    let member;
    try {
      member = await perms.member(sid, uid);
    } catch (e) {
      throw Object.assign(new Error(LOOKUP_FAILED), { lookup: true, cause: e });
    }
    if (!member) return { level: 'member', member: null };
    const level = await perms.level(sid, uid).catch(() => 'member');
    return { level, member };
  }

  function ctxFor(sid, uid, member, app) {
    return engine.contextFor({ server_id: sid, user_id: uid, username: memberName(member), channel_id: null, dashboard: true }, { app, kind: 'dashboard', args: '' });
  }

  function compactCase(c) {
    const out = {
      n: c.id,
      type: c.action,
      user: { id: c.targetId ?? null, name: String(c.targetName ?? '') },
      mod: { id: c.actorId ?? null, name: String(c.actorName ?? '') },
      reason: String(c.reason ?? ''),
      at: c.at,
    };
    if (c.durationMs) out.duration = c.durationMs;
    const t = now();
    if (c.undone) out.active = false;
    else if (c.action === 'timeout' && c.durationMs) out.active = c.at + c.durationMs > t;
    else if (c.action === 'ban' && c.meta?.until) out.active = c.meta.until > t;
    return out;
  }

  function casesOf(sid) {
    const data = engine.store.get('mod', sid, null);
    const list = Array.isArray(data?.cases) ? data.cases : [];
    return list.slice(-MAX_CASES).reverse().map(compactCase);
  }

  async function overview(sid) {
    const { perms, settings, apps, stats, budget } = engine;
    const server = await perms.server(sid).catch(() => null);
    const counts = await engine.bot.memberCounts?.(sid).catch(() => null);
    const list = apps.list();
    const tickets = engine.store.get('tickets', sid, null);
    const stars = engine.store.get('starboard', `${sid}.posts`, null);
    const cases = casesOf(sid);
    const out = {
      id: sid,
      name: server?.name || 'Server',
      icon_url: avatarUrl(server?.icon_path ?? server?.icon ?? null),
      member_count: counts?.member_count ?? server?.member_count ?? 0,
      bot: {
        version: VERSION.full,
        uptimeSec: Math.max(0, Math.floor((Date.now() - engine.startedAt) / 1000)),
        gateway: engine.gatewayState(),
        latencyMs: stats.lastLatencyMs ?? null,
        verified: !!budget.verified,
      },
      apps: { enabled: list.filter((a) => settings.isEnabled(sid, a.meta.id)).length, total: list.length },
      recent: cases.slice(0, RECENT),
      counts: {
        cases: cases.length,
        openTickets: Object.values(tickets?.tickets || {}).filter((t) => t?.status === 'open' || t?.status === 'closing').length,
        starboardPosts: Object.keys(stars || {}).length,
      },
      stats: await overviewStats(sid),
    };
    const online = counts?.online_count ?? server?.online_count;
    if (typeof online === 'number') out.online_count = online;
    return out;
  }

  async function overviewStats(sid) {
    const t = now();
    const mod = engine.service('mod');
    let base = null;
    try { base = mod?.stats ? mod.stats(sid) : null; } catch (e) { log.debug('[dashboard] mod stats failed', e?.message); }
    const tickets = Object.values(engine.store.get('tickets', sid, null)?.tickets || {}).filter(plainObject);
    const members = await engine.cache.members(sid).catch(() => null);
    const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
    const days = Array.isArray(base?.casesByDay) && base.casesByDay.length ? base.casesByDay.map((d) => ({ day: String(d?.day ?? ''), count: count(d?.count) })) : emptyDays(t);
    return {
      casesByDay: days,
      casesByType: plainObject(base?.casesByType) ? Object.fromEntries(Object.entries(base.casesByType).map(([k, v]) => [k, count(v)])) : {},
      activeWarns: count(base?.activeWarns),
      activeTimeouts: Number.isInteger(base?.activeTimeouts) ? base.activeTimeouts : null,
      tempBans: count(base?.tempBans),
      tickets: {
        open: tickets.filter((x) => x.status === 'open' || x.status === 'closing').length,
        closed7d: tickets.filter((x) => x.status === 'closed' && Number(x.closedAt) >= t - WEEK_MS).length,
      },
      newMembers7d: Array.isArray(members) && members.length ? members.filter((m) => (joinedAt(m) ?? -Infinity) >= t - WEEK_MS).length : null,
    };
  }

  function appsPart(sid) {
    return engine.apps.list().map(({ meta, def }) => ({
      id: meta.id,
      name: meta.name,
      icon: meta.icon,
      category: meta.category,
      description: meta.description,
      enabled: engine.settings.isEnabled(sid, meta.id),
      canDisable: !meta.core,
      settingsCount: (def.dashboard || []).length,
    }));
  }

  async function lookups(sid) {
    const channels = await engine.cache.channels(sid).catch(() => []);
    const cats = await engine.bot.categories?.(sid).catch(() => []) || [];
    const roles = await engine.perms.roles(sid).catch(() => []);
    const outRoles = [];
    for (const r of roles) {
      const everyone = /^@?everyone$/i.test(r.name || '') || r.id === sid || r.id === 'everyone';
      const can = everyone ? { ok: false } : await engine.perms.canManageRole(sid, r.id).catch(() => ({ ok: false }));
      outRoles.push({ id: r.id, name: r.name, color: r.color ?? null, position: r.position ?? 0, manageable: !!can.ok });
    }
    return {
      channels: [
        ...channels.map((c) => ({ id: c.id, name: c.name, kind: c.type || c.kind || 'text', category: c.category_id ?? null })),
        ...cats.filter((c) => c?.id).map((c) => ({ id: c.id, name: c.name, kind: 'category', category: null })),
      ],
      roles: outRoles,
    };
  }

  async function settingsPart(sid) {
    const core = engine.settings.core(sid);
    const out = {};
    for (const { meta, def } of engine.apps.list()) {
      const fields = Array.isArray(def.dashboard) ? def.dashboard : [];
      const cfg = engine.settings.appConfig(sid, meta.id);
      const values = {};
      for (const f of fields) {
        try { values[f.key] = jsonSafe(structuredClone(fieldValue(f, cfg, core, sid) ?? null)); } catch { values[f.key] = null; }
      }
      out[meta.id] = { values, schema: fields.map((f) => withLabels(publicSchema(f, meta.defaults), f, cfg, core)) };
    }
    out.lookups = await lookups(sid);
    return out;
  }

  async function snapshot(sid) {
    const cases = casesOf(sid);
    while (cases.length && sizeOf(cases) > PART_MAX_BYTES) cases.splice(Math.floor(cases.length * 0.9));
    return { overview: await overview(sid), apps: appsPart(sid), settings: await settingsPart(sid), cases, updatedAt: now() };
  }

  async function pushSnapshot(sid) {
    const gen = bump(state.snapGen, sid);
    const body = await snapshot(sid);
    if (state.snapGen.get(sid) !== gen) {
      state.dirty.add(sid);
      return body;
    }
    const r = await request('PUT', `/bot/snapshot/${encodeURIComponent(sid)}`, body);
    if (r.ok) state.snapped.set(sid, now());
    else log.debug(`[dashboard] snapshot push for ${sid} answered ${r.status}`);
    if (state.snapGen.get(sid) !== gen) state.dirty.add(sid);
    return body;
  }

  async function namesFor(sid) {
    const members = await engine.cache.members(sid).catch(() => []);
    return new Map(members.map((m) => [m.id, m]));
  }

  function serverIds() {
    return engine.settings.servers().filter((sid) => sid !== GLOBAL_KEY && SERVER_ID.test(sid));
  }

  async function knownPeople() {
    const out = new Map();
    let left = BOARD_SERVERS;
    for (const sid of serverIds()) {
      if (left-- <= 0) break;
      for (const m of (await namesFor(sid).catch(() => new Map())).values()) if (m?.id && !out.has(m.id)) out.set(m.id, m);
    }
    return out;
  }

  function freshPerson(id, t) {
    const hit = state.people.get(id);
    return hit && t - hit.at < (hit.user ? PEOPLE_TTL_MS : PEOPLE_GONE_TTL_MS) ? hit : null;
  }

  async function lookUpPeople(ids) {
    if (typeof engine.bot?.user !== 'function') return;
    const t = now();
    const todo = [...new Set(ids)].filter((id) => SAFE_ID.test(id) && !freshPerson(id, t)).slice(0, PEOPLE_PER_BOARD);
    let next = 0;
    async function worker() {
      while (next < todo.length) {
        const id = todo[next++];
        const out = await lookupProfile(id);
        if (out.user) state.people.set(id, { at: now(), user: { name: profileText(out.user.display_name ?? out.user.displayName ?? null) || profileText(out.user.username), avatar: avatarOf(out.user) } });
        else if (out.gone) state.people.set(id, { at: now(), user: null });
      }
    }
    await Promise.all(Array.from({ length: Math.min(PROFILE_WORKERS, todo.length) }, worker));
    if (state.people.size > PEOPLE_MAX) {
      for (const key of [...state.people.keys()].slice(0, state.people.size - PEOPLE_MAX)) state.people.delete(key);
    }
  }

  async function globalBoard() {
    const known = await knownPeople();
    const levelsSvc = engine.service('levels');
    const econSvc = engine.service('economy');
    const levelRows = onBoards(engine, levelsSvc?.ranked?.() || []).slice(0, TOP);
    const econRows = onBoards(engine, econSvc?.ranked?.() || []).slice(0, TOP);
    const unknown = [...levelRows, ...econRows].map((u) => u.id).filter((id) => typeof id === 'string' && (!known.has(id) || !pickAvatar(known.get(id)).known));
    if (unknown.length) {
      if (!state.peopleRun) state.peopleRun = lookUpPeople(unknown).catch(() => null).finally(() => { state.peopleRun = null; });
      let timer;
      const wait = new Promise((resolve) => {
        timer = setTimeout(resolve, PEOPLE_WAIT_MS);
        timer.unref?.();
      });
      await Promise.race([state.peopleRun, wait]);
      clearTimeout(timer);
    }
    const who = (u) => {
      const m = known.get(u.id);
      const found = state.people.get(u.id)?.user || null;
      const saved = typeof u.name === 'string' && u.name.trim() ? plainName(u.name) : null;
      const name = m ? memberName(m) : found?.name ? plainName(found.name) : saved || 'Someone';
      return { name, avatar_url: avatarOf(m) ?? avatarUrl(found?.avatar ?? null) ?? avatarOf(u) };
    };
    const levels = levelRows.map((u, i) => ({ rank: i + 1, id: u.id, ...who(u), level: u.level, xp: u.xp, messages: u.messages || 0 }));
    const economy = econRows.map((u, i) => ({ rank: i + 1, id: u.id, ...who(u), balance: u.bal }));
    return { levels, economy, currency: { ...CURRENCY }, updatedAt: now() };
  }

  async function publicPage(sid) {
    const core = engine.settings.core(sid);
    const page = plainObject(core.publicPage) ? core.publicPage : {};
    const server = await engine.perms.server(sid).catch(() => null);
    return {
      enabled: page.enabled === true,
      slug: typeof page.slug === 'string' ? page.slug : null,
      name: server?.name || 'Server',
      icon: avatarUrl(server?.icon_path ?? server?.icon ?? null),
      global: await globalBoard(),
      updatedAt: now(),
    };
  }

  async function publishGlobal() {
    if (!enabled) return { ok: false, status: 0 };
    const r = await request('PUT', '/bot/global', await globalBoard());
    if (r.ok) state.boardAt = now();
    else log.debug(`[dashboard] the global board answered ${r.status}`);
    return { ok: r.ok, status: r.status };
  }

  function pageLive(sid, slug) {
    const page = engine.settings.core(sid).publicPage;
    return plainObject(page) && page.enabled === true && (slug === undefined || page.slug === slug);
  }

  async function putPublic(sid, background) {
    if (!enabled) return { ok: false, status: 0 };
    const gen = bump(state.pubGen, sid);
    const body = await publicPage(sid);
    if (background && (state.pubGen.get(sid) !== gen || !pageLive(sid, body.slug))) return { ok: true, status: 0, skipped: true };
    const r = await request('PUT', `/bot/public/${encodeURIComponent(sid)}`, body);
    if (r.ok) {
      state.published.set(sid, now());
      state.boardAt = now();
    }
    if (background && state.pubGen.get(sid) !== gen) {
      state.published.delete(sid);
      if (!pageLive(sid)) await unpublishPublic(sid).catch((e) => log.debug('[dashboard] taking down an old public page failed', e?.message));
    }
    return { ok: r.ok, status: r.status };
  }

  const publishPublic = (sid) => putPublic(sid, false);

  async function unpublishPublic(sid) {
    if (!enabled) return { ok: false, status: 0 };
    bump(state.pubGen, sid);
    state.published.delete(sid);
    const r = await request('DELETE', `/bot/public/${encodeURIComponent(sid)}`);
    return { ok: r.ok || r.status === 404, status: r.status };
  }

  async function botServers() {
    const list = await engine.bot.servers().catch(() => null);
    return Array.isArray(list) ? list : [];
  }

  async function botServerIds() {
    const t = now();
    if (state.botIds && t - state.botIdsAt < BOT_SERVERS_MS) return state.botIds;
    const list = await engine.bot.servers().catch(() => null);
    if (!Array.isArray(list)) return state.botIds;
    state.botIds = new Set(list.map((s) => s?.id).filter(Boolean));
    state.botIdsAt = t;
    return state.botIds;
  }

  async function serverGone(sid) {
    state.used.delete(sid);
    state.snapped.delete(sid);
    state.botIds?.delete(sid);
    state.gone.add(sid);
    return unpublishPublic(sid);
  }

  async function modLog(sid, member, appName, labels) {
    const channelId = engine.settings.core(sid).logChannel;
    if (!channelId || !labels.length) return;
    const content = `⚙️ ${memberName(member)} changed ${plainName(appName)}: ${labels.join(', ')} on the dashboard`;
    await engine.budget.send({ serverId: sid, channelId, content: content.slice(0, 2000), priority: 'low' }).catch((e) => log.debug('[dashboard] mod log line failed', e?.message));
  }

  async function runChange(sid, uid, data) {
    const { level, member } = await levelOf(sid, uid);
    if (!GRANT_LEVELS.has(level)) return { result: { grant: false, level, error: NOT_ADMIN }, error: NOT_ADMIN };
    const applied = {};
    const errors = {};
    const labels = [];
    const appId = typeof data.app === 'string' && APP_RE.test(data.app) ? data.app : null;
    const app = appId ? engine.apps.get(appId) : null;
    if (!app) {
      errors.app = "That app doesn't exist.";
      return { result: { grant: true, level, applied, errors, snapshot: null } };
    }
    const { meta, def } = app;
    state.used.set(sid, now());
    if (data.enabled !== undefined) {
      if (typeof data.enabled !== 'boolean') errors.enabled = 'Use true or false.';
      else if (meta.core) errors.enabled = 'System apps are always on.';
      else {
        const was = engine.settings.isEnabled(sid, meta.id);
        engine.settings.setEnabled(sid, meta.id, data.enabled);
        applied.enabled = data.enabled;
        if (was !== data.enabled) labels.push(data.enabled ? 'installed' : 'uninstalled');
      }
    }
    if (data.settings !== undefined && data.settings !== null) {
      if (!plainObject(data.settings)) errors.settings = 'Settings have to be a list of names and values.';
      else {
        const entries = Object.entries(data.settings);
        if (entries.length > MAX_KEYS) errors.settings = 'That is too many settings at once.';
        else {
          const fields = Array.isArray(def.dashboard) ? def.dashboard : [];
          const ctx = ctxFor(sid, uid, member, meta.id);
          for (const [k, value] of entries) {
            const field = k.length <= 100 ? fields.find((f) => f.key === k) : null;
            if (!field) { errors[k.slice(0, 100)] = "That setting doesn't exist."; continue; }
            if (field.web !== true || typeof field.validate !== 'function') { errors[k] = field.note || "That setting can't be changed on the dashboard."; continue; }
            if (field.owner === true && !canGiveCurrency(engine, uid)) { errors[k] = OWNER_ONLY; continue; }
            if (!engine.settings.isEnabled(sid, meta.id)) { errors[k] = `${meta.name} isn't installed here. Install it first.`; continue; }
            if (tooBig(value)) { errors[k] = 'That value is too long.'; continue; }
            try {
              const checked = await field.validate(ctx, value, data.settings);
              if (!checked || checked.error) { errors[k] = checked?.error || "That value didn't work."; continue; }
              const safe = jsonSafe(checked.value);
              const saved = await saveField(ctx, field, safe, data.settings);
              if (saved?.error) { errors[k] = saved.error; continue; }
              if (saved?.applied) Object.assign(applied, jsonSafe(saved.applied));
              else applied[k] = safe;
              labels.push(field.label || k);
            } catch (e) {
              if (!e?.friendly) log.warn(`[dashboard] saving ${meta.id}.${k} failed:`, e);
              errors[k] = e?.friendly ? String(e.message) : "That didn't save. Try again in a minute.";
            }
          }
        }
      }
    }
    if (labels.length) modLog(sid, member, meta.name, [...new Set(labels)]).catch((e) => log.debug('[dashboard] mod log line failed', e?.message));
    bump(state.snapGen, sid);
    state.dirty.add(sid);
    const fresh = { apps: appsPart(sid), settings: await settingsPart(sid) };
    return { result: { grant: true, level, applied, errors, snapshot: fresh } };
  }

  const denied = (level) => ({ result: { grant: false, level, error: NOT_ADMIN }, error: NOT_ADMIN });

  function guarded(fn) {
    return async (sid, uid, data) => {
      const { level, member } = await levelOf(sid, uid);
      if (!GRANT_LEVELS.has(level)) return denied(level);
      state.used.set(sid, now());
      return fn(sid, uid, data, { level, member });
    };
  }

  function fallbackDetail(m) {
    return { username: m?.username ?? null, nickname: m?.nickname ?? null, joined_at: m?.joined_at ?? null, roles: [], timeout: null, banned: false, tempBan: null, notes: [], can: { ...NO_CAN } };
  }

  function lastKnownName(cases) {
    const hit = cases.find((c) => c.user?.name);
    return hit ? plainName(hit.user.name) : null;
  }

  async function memberInfo(sid, uid, target) {
    engine.perms.invalidateKey(`m:${sid}:${target}`);
    const m = await engine.perms.member(sid, target).catch(() => null);
    const mod = engine.service('mod');
    const levels = engine.settings.isEnabled(sid, 'levels') ? engine.service('levels') : null;
    const econ = engine.settings.isEnabled(sid, 'economy') ? engine.service('economy') : null;
    const cases = casesOf(sid).filter((c) => c.user.id === target).slice(0, MEMBER_CASES);
    const warnings = (mod?.activeWarns?.(sid, target) || []).map((w) => ({ case: w.caseId, at: w.at, reason: w.reason || '' }));
    let lv = null;
    try { lv = levels?.getUser ? levels.getUser(sid, target) : null; } catch { lv = null; }
    let bal = null;
    try { bal = econ?.balance ? econ.balance(sid, target) : null; } catch { bal = null; }
    let detail = null;
    try { detail = mod?.memberDetail ? await mod.memberDetail(sid, target, uid) : null; } catch (e) { log.debug('[dashboard] member detail failed', e?.message); }
    if (!plainObject(detail)) detail = fallbackDetail(m);
    const can = plainObject(detail.can) && engine.settings.isEnabled(sid, 'mod') ? detail.can : NO_CAN;
    return {
      ...detail,
      id: target,
      name: m ? memberName(m) : lastKnownName(cases) || (detail.banned ? 'Banned member' : 'Not in the server'),
      avatar_url: avatarOf(m),
      bot: isBotMember(m, engine.bot.me?.id ?? null),
      warnings,
      cases,
      levels: lv ? { level: lv.level, xp: lv.xp, messages: lv.messages || 0, voiceSeconds: lv.voiceSeconds || 0 } : null,
      economy: bal === null ? null : { balance: bal },
      can: Object.fromEntries(Object.keys(NO_CAN).map((k) => [k, can[k] === true])),
    };
  }

  async function runMember(sid, uid, data, { level }) {
    const target = typeof data.user_id === 'string' ? safeId(data.user_id) : null;
    if (!target) return { result: { grant: true, level, member: null, error: "That member id doesn't look right." } };
    return { result: { grant: true, level, member: await memberInfo(sid, uid, target) } };
  }

  async function roleOrder(sid) {
    const roles = await engine.perms.roles(sid).catch(() => null);
    if (!Array.isArray(roles)) return null;
    return new Map(roles.filter((r) => r?.id && !isEveryone(r, sid)).map((r) => [r.id, typeof r.position === 'number' ? r.position : 0]));
  }

  function caseCounts(sid) {
    const data = engine.store.get('mod', sid, null);
    const counts = new Map();
    for (const c of Array.isArray(data?.cases) ? data.cases : []) if (c?.targetId) counts.set(c.targetId, (counts.get(c.targetId) || 0) + 1);
    return counts;
  }

  function sortMembers(list, sort) {
    const byName = (a, b) => memberName(a).toLowerCase().localeCompare(memberName(b).toLowerCase()) || String(a.id).localeCompare(String(b.id));
    if (sort === 'name') return list.sort(byName);
    const dir = sort === 'joined_old' ? 1 : -1;
    return list.sort((a, b) => {
      const x = joinedAt(a);
      const y = joinedAt(b);
      if (x === y) return byName(a, b);
      if (x === null) return 1;
      if (y === null) return -1;
      return (x - y) * dir;
    });
  }

  function memberRow(sid, m, { order, cases, mod, botId }) {
    const ids = (Array.isArray(m.roles) ? m.roles : []).filter((r) => typeof r === 'string' && r !== sid && (!order || order.has(r)));
    if (order) ids.sort((a, b) => order.get(b) - order.get(a));
    let warnings = 0;
    try { warnings = mod?.activeWarns ? mod.activeWarns(sid, m.id).length : 0; } catch { warnings = 0; }
    return {
      id: m.id,
      name: memberName(m),
      username: typeof m.username === 'string' ? m.username.slice(0, 64) : '',
      avatar_url: avatarOf(m),
      joined_at: typeof m.joined_at === 'string' ? m.joined_at : null,
      roles: ids,
      bot: isBotMember(m, botId),
      warnings,
      cases: cases.get(m.id) || 0,
    };
  }

  async function runMembers(sid, uid, data, { level }) {
    const empty = { members: [], total: 0, page: 1, pages: 1, pageSize: PAGE_SIZE, capped: false };
    const bad = (error) => ({ result: { grant: true, level, ...empty, error } });
    const q = textArg(data.q, MAX_QUERY);
    if (q === null) return bad('That search is too long.');
    const role = optionalId(data.role);
    if (role === null) return bad("That role id doesn't look right.");
    const sort = blank(data.sort) ? 'joined_new' : MEMBER_SORTS.has(data.sort) ? data.sort : null;
    if (!sort) return bad('Sort by newest, oldest or name.');
    const page = intArg(data.page, 1, MAX_PAGE, 1);
    if (page === null) return bad(`Pick a page from 1 to ${MAX_PAGE}.`);
    const all = await engine.cache.members(sid).catch(() => null);
    if (!Array.isArray(all)) return bad("I couldn't load the member list just now. Try again in a minute.");
    const needle = q.trim().toLowerCase();
    const hit = (m) => !needle || [m.nickname, m.display_name, m.username, m.id].some((x) => typeof x === 'string' && x.toLowerCase().includes(needle));
    const hasRole = (m) => !role || (Array.isArray(m.roles) && m.roles.includes(role));
    const list = sortMembers(all.filter((m) => plainObject(m) && typeof m.id === 'string' && hasRole(m) && hit(m)), sort);
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    const at = Math.min(page, pages);
    const ctx = { order: await roleOrder(sid), cases: caseCounts(sid), mod: engine.service('mod'), botId: engine.bot.me?.id ?? null };
    const members = list.slice((at - 1) * PAGE_SIZE, at * PAGE_SIZE).map((m) => memberRow(sid, m, ctx));
    const counts = await engine.bot.memberCounts?.(sid).catch(() => null);
    const total = counts?.member_count ?? (await engine.perms.server(sid).catch(() => null))?.member_count;
    const capped = all.length >= MEMBER_CACHE_CAP || (typeof total === 'number' && total > all.length);
    return { result: { grant: true, level, members, total: list.length, page: at, pages, pageSize: PAGE_SIZE, capped } };
  }

  function modArgs(data) {
    const action = typeof data.action === 'string' && MOD_ACTIONS.has(data.action) ? data.action : null;
    if (!action) return { error: "I don't know that action." };
    const target = typeof data.user_id === 'string' ? safeId(data.user_id) : null;
    if (!target) return { error: "That member id doesn't look right." };
    const reason = textArg(data.reason, MAX_REASON);
    if (reason === null) return { error: `Keep the reason under ${MAX_REASON} characters.` };
    const duration = textArg(data.duration, MAX_DURATION);
    if (duration === null) return { error: BAD_LENGTH };
    const nickname = textArg(data.nickname, MAX_NICK);
    if (nickname === null) return { error: `Nicknames can be up to ${MAX_NICK} characters.` };
    const note = textArg(data.note, MAX_NOTE);
    if (note === null) return { error: `Keep the note under ${MAX_NOTE} characters.` };
    const roleId = optionalId(data.role_id);
    if (roleId === null) return { error: "That role id doesn't look right." };
    const caseNumber = intArg(data.case, 1, MAX_CASE_NUMBER, 0);
    if (caseNumber === null) return { error: "That case number doesn't look right." };
    let durationMs = null;
    if (action === 'timeout' || action === 'ban') {
      const ms = durationArg(duration);
      if (ms === null) return { error: BAD_LENGTH };
      if (action === 'timeout' && !ms) return { error: 'Pick how long the timeout should last.' };
      durationMs = ms || null;
    }
    if ((action === 'role_add' || action === 'role_remove') && !roleId) return { error: 'Pick a role first.' };
    if (action === 'unwarn' && !caseNumber) return { error: 'Pick the warning to remove.' };
    if (action === 'note' && !note.trim()) return { error: 'The note was empty, so nothing was saved.' };
    return { value: { action, target, reason: reason.trim(), durationMs, nickname, note: note.trim(), roleId: roleId || null, caseNumber: caseNumber || null } };
  }

  async function modError(sid, mod, e, a) {
    if (!e?.friendly) log.debug(`[dashboard] ${a.action} from the dashboard failed`, e?.message);
    const who = await engine.perms.member(sid, a.target).catch(() => null);
    let text = null;
    try { text = typeof mod.explainError === 'function' ? mod.explainError(e, a.action, who ? memberName(who) : 'that member') : null; } catch { text = null; }
    return String(text || (e?.friendly ? e.message : "That didn't work. Try again in a minute.")).slice(0, 1000);
  }

  async function runModAction(sid, uid, data, { level }) {
    const no = (error) => ({ result: { grant: true, level, ok: false, error } });
    const args = modArgs(data);
    if (args.error) return no(args.error);
    const a = args.value;
    const mod = engine.service('mod');
    if (!engine.settings.isEnabled(sid, 'mod') || typeof mod?.act !== 'function') return no(MOD_OFF);
    let out;
    try {
      out = await mod.act(sid, {
        actorId: uid, kind: a.action, targetId: a.target, durationMs: a.durationMs, reason: a.reason,
        roleId: a.roleId, nickname: a.nickname, note: a.note, caseNumber: a.caseNumber, source: 'dashboard',
      });
    } catch (e) {
      return no(await modError(sid, mod, e, a));
    }
    const member = await memberInfo(sid, uid, a.target);
    state.dirty.add(sid);
    return {
      result: {
        grant: true,
        level,
        ok: true,
        action: a.action,
        case: plainObject(out?.case) ? compactCase(out.case) : null,
        message: String(out?.message || 'Done.').slice(0, 1000),
        member,
      },
    };
  }

  function ticketsService(sid) {
    if (!engine.settings.isEnabled(sid, 'tickets')) return null;
    const svc = engine.service('tickets');
    return svc && typeof svc.list === 'function' ? svc : null;
  }

  async function runTickets(sid, uid, data, { level }) {
    const empty = { tickets: [], total: 0, page: 1, pages: 1, pageSize: PAGE_SIZE, counts: { open: 0, closed: 0 }, rating: { average: null, count: 0 } };
    const bad = (error) => ({ result: { grant: true, level, ...empty, error } });
    const status = blank(data.status) ? 'open' : TICKET_STATUSES.has(data.status) ? data.status : null;
    if (!status) return bad('Show open, closed or all tickets.');
    const q = textArg(data.q, MAX_QUERY);
    if (q === null) return bad('That search is too long.');
    const page = intArg(data.page, 1, MAX_PAGE, 1);
    if (page === null) return bad(`Pick a page from 1 to ${MAX_PAGE}.`);
    const svc = ticketsService(sid);
    if (!svc) return bad(TICKETS_OFF);
    const out = await svc.list(sid, { status, q: q.trim(), page });
    return { result: { grant: true, level, ...empty, ...(plainObject(out) ? out : {}) } };
  }

  function fitTranscript(result) {
    let size = sizeOf(result);
    while (size > RESULT_ROOM && result.transcript?.text) {
      const text = result.transcript.text;
      result.transcript = { ...result.transcript, text: text.slice(Math.min(text.length, Math.max(1024, size - RESULT_ROOM))) };
      size = sizeOf(result);
    }
    return result;
  }

  async function runTicket(sid, uid, data, { level }) {
    const bad = (error) => ({ result: { grant: true, level, ticket: null, transcript: null, error } });
    const number = intArg(data.number, 1, MAX_CASE_NUMBER, null);
    if (!number) return bad("That ticket number doesn't look right.");
    const svc = ticketsService(sid);
    if (!svc) return bad(TICKETS_OFF);
    const ticket = await svc.get(sid, number);
    if (!plainObject(ticket)) return bad("I couldn't find that ticket.");
    let raw = null;
    try { raw = await svc.transcript(sid, number); } catch (e) { log.debug('[dashboard] ticket transcript failed', e?.message); }
    const transcript = plainObject(raw) && typeof raw.text === 'string'
      ? { text: raw.text, count: Number.isInteger(raw.count) ? raw.count : 0, live: raw.live === true }
      : null;
    return { result: fitTranscript({ grant: true, level, ticket, transcript }) };
  }

  async function ticketCall(svc, sid, number, uid, action, reason) {
    if (action === 'close') return svc.close(sid, number, { by: uid, reason });
    return action === 'claim' ? svc.claim(sid, number, uid) : svc.unclaim(sid, number, uid);
  }

  async function runTicketAction(sid, uid, data, { level }) {
    const no = (error) => ({ result: { grant: true, level, ok: false, message: error, error, ticket: null } });
    const number = intArg(data.number, 1, MAX_CASE_NUMBER, null);
    if (!number) return no("That ticket number doesn't look right.");
    const action = typeof data.action === 'string' && TICKET_ACTIONS.has(data.action) ? data.action : null;
    if (!action) return no('Pick claim, unclaim or close.');
    const reason = textArg(data.reason, MAX_REASON);
    if (reason === null) return no(`Keep the reason under ${MAX_REASON} characters.`);
    const svc = ticketsService(sid);
    if (!svc) return no(TICKETS_OFF);
    const out = await ticketCall(svc, sid, number, uid, action, reason.trim());
    const ok = out?.ok === true;
    const message = String(out?.message || (ok ? 'Done.' : "That didn't work.")).slice(0, 1000);
    if (ok) state.dirty.add(sid);
    const error = ok ? {} : { error: String(out?.error || message).slice(0, 1000) };
    return { result: { grant: true, level, ok, message, ...error, ticket: plainObject(out?.ticket) ? out.ticket : null } };
  }

  async function runServers(uid) {
    const list = (await botServers()).filter((s) => s?.id);
    const levels = new Array(list.length).fill(null);
    let next = 0;
    async function worker() {
      while (next < list.length) {
        const i = next++;
        levels[i] = (await levelOf(list[i].id, uid).catch(() => ({ level: null }))).level;
      }
    }
    await Promise.all(Array.from({ length: Math.min(SERVER_WORKERS, list.length) }, worker));
    const out = [];
    list.forEach((s, i) => {
      if (!GRANT_LEVELS.has(levels[i])) return;
      out.push({ id: s.id, name: s.name || 'Server', icon_url: avatarUrl(s.icon_path ?? s.icon ?? null), member_count: s.member_count ?? 0, level: levels[i] });
    });
    return { result: { servers: out } };
  }

  async function runAccess(sid, uid) {
    const { level } = await levelOf(sid, uid);
    const grant = GRANT_LEVELS.has(level);
    if (grant) {
      state.used.set(sid, now());
      const last = state.snapped.get(sid);
      if (last === undefined || now() - last > ACCESS_SNAPSHOT_MS) await pushSnapshot(sid).catch((e) => log.debug('[dashboard] snapshot for access failed', e?.message));
      else state.dirty.add(sid);
    }
    return { result: { grant, level } };
  }

  const handlers = Object.assign(Object.create(null), {
    servers: (sid, uid) => runServers(uid),
    access: (sid, uid) => runAccess(sid, uid),
    change: (sid, uid, data) => runChange(sid, uid, data),
    member: guarded(runMember),
    members: guarded(runMembers),
    modaction: guarded(runModAction),
    tickets: guarded(runTickets),
    ticket: guarded(runTicket),
    ticketaction: guarded(runTicketAction),
  });
  const jobTypes = new Set(Object.keys(handlers));

  function jobData(raw) {
    if (raw === null || raw === undefined) return {};
    if (typeof raw === 'string') {
      if (raw.length > MAX_DATA_CHARS) return null;
      try { const v = JSON.parse(raw); return plainObject(v) ? v : null; } catch { return null; }
    }
    return plainObject(raw) && sizeOf(raw) <= MAX_DATA_CHARS ? raw : null;
  }

  async function runJob(job) {
    if (!plainObject(job)) return null;
    const id = typeof job.id === 'string' || typeof job.id === 'number' ? job.id : null;
    if (id === null || String(id).length > 100) return null;
    const fail = (error) => ({ id, ok: false, error });
    if (typeof job.type !== 'string' || !jobTypes.has(job.type)) return fail(UNKNOWN_JOB);
    const uid = safeId(job.user_id);
    if (!uid) return fail('That job has no user.');
    const data = jobData(job.data);
    if (!data) return fail('That job has bad data.');
    let sid = null;
    if (job.type !== 'servers') {
      sid = safeId(job.server_id);
      if (!sid || !SERVER_ID.test(sid)) return fail('That job has no server.');
    }
    try {
      const out = await handlers[job.type](sid, uid, data);
      return { id, ok: true, result: out.result, ...(out.error ? { error: out.error } : {}) };
    } catch (e) {
      if (e?.lookup) {
        log.debug(`[dashboard] role lookup for a ${job.type} job failed`, e.cause?.message);
        return fail(LOOKUP_FAILED);
      }
      log.warn(`[dashboard] ${job.type} job failed:`, e);
      return fail('YapOS ran into a problem. Try again in a minute.');
    }
  }

  function fitResult(r) {
    if (sizeOf(r) <= RESULT_MAX_BYTES) return r;
    if (plainObject(r.result) && r.result.snapshot) {
      const slim = { ...r, result: { ...r.result, snapshot: null } };
      if (sizeOf(slim) <= RESULT_MAX_BYTES) return slim;
    }
    return { id: r.id, ok: false, error: TOO_BIG };
  }

  function nextBatch() {
    const batch = [];
    let bytes = 16;
    for (const r of state.pending) {
      const n = sizeOf(r) + 1;
      if (batch.length && (batch.length >= RESULTS_PER_POST || bytes + n > RESULTS_BATCH_BYTES)) break;
      batch.push(r);
      bytes += n;
    }
    return batch;
  }

  const retryable = (status) => status >= 500 || status === 401 || status === 403 || status === 408 || status === 429 || !status;

  function queueResult(result) {
    if (!result) return;
    state.pending.push(fitResult(result));
    if (state.pending.length > MAX_PENDING_RESULTS) state.pending.splice(0, state.pending.length - MAX_PENDING_RESULTS);
  }

  async function drainResults() {
    while (state.pending.length) {
      const batch = nextBatch();
      const r = await request('POST', '/bot/results', { results: batch });
      if (!r.ok && retryable(r.status)) throw Object.assign(new Error(`results answered ${r.status}`), { status: r.status });
      if (!r.ok) log.warn(`[dashboard] the dashboard refused ${batch.length} job result(s) (${r.status}); dropping them.`);
      const sent = new Set(batch);
      state.pending = state.pending.filter((x) => !sent.has(x));
    }
  }

  function resultPoster() {
    let flushing = null;
    let failure = null;
    const kick = () => {
      if (failure || flushing) return;
      flushing = drainResults()
        .catch((e) => { failure ??= e; })
        .finally(() => {
          flushing = null;
          if (state.pending.length) kick();
        });
    };
    return {
      kick,
      async done() {
        kick();
        while (flushing) await flushing;
        if (failure) throw failure;
      },
    };
  }

  function jobLanes(jobs) {
    const lanes = [];
    const writes = new Map();
    for (const job of jobs) {
      const sid = plainObject(job) && WRITE_JOBS.has(job.type) ? safeId(job.server_id) : null;
      if (!sid) {
        lanes.push([job]);
        continue;
      }
      let lane = writes.get(sid);
      if (!lane) {
        lane = [];
        writes.set(sid, lane);
        lanes.push(lane);
      }
      lane.push(job);
    }
    return lanes;
  }

  async function runJobs(jobs, onResult) {
    const lanes = jobLanes(jobs);
    let next = 0;
    async function worker() {
      while (next < lanes.length) {
        for (const job of lanes[next++]) {
          const out = await runJob(job).catch((e) => {
            log.warn('[dashboard] a job failed:', e);
            const id = plainObject(job) && (typeof job.id === 'string' || typeof job.id === 'number') && String(job.id).length <= 100 ? job.id : null;
            return id === null ? null : { id, ok: false, error: 'YapOS ran into a problem. Try again in a minute.' };
          });
          onResult(out);
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(JOB_WORKERS, lanes.length) }, worker));
  }

  async function pushDirty() {
    for (const sid of [...state.dirty]) {
      state.dirty.delete(sid);
      await pushSnapshot(sid).catch((e) => log.debug('[dashboard] snapshot after a change failed', e?.message));
    }
  }

  async function refresh() {
    const t = now();
    let budget = REFRESH_PER_TICK;
    for (const [sid, at] of [...state.used]) {
      if (t - at > GRANT_FRESH_MS) { state.used.delete(sid); continue; }
      if (budget <= 0) break;
      if (t - (state.snapped.get(sid) ?? -Infinity) < SNAPSHOT_EVERY_MS) continue;
      budget--;
      await pushSnapshot(sid).catch((e) => log.debug('[dashboard] snapshot refresh failed', e?.message));
    }
    if (budget > 0 && t - state.boardAt >= PUBLIC_EVERY_MS) {
      budget--;
      const g = await publishGlobal().catch(() => ({ ok: false }));
      if (!g.ok) state.boardAt = t;
    }
    for (const sid of serverIds()) {
      if (budget <= 0) break;
      const page = engine.settings.core(sid).publicPage;
      if (!plainObject(page) || page.enabled !== true) { state.published.delete(sid); continue; }
      if (t - (state.published.get(sid) ?? -Infinity) < PUBLIC_EVERY_MS) continue;
      const ids = await botServerIds();
      if (ids && !ids.has(sid)) {
        if (!state.gone.has(sid)) {
          budget--;
          await serverGone(sid).catch((e) => log.debug('[dashboard] unpublishing a server I left failed', e?.message));
        }
        state.published.set(sid, t);
        continue;
      }
      state.gone.delete(sid);
      budget--;
      const r = await putPublic(sid, true).catch(() => ({ ok: false }));
      if (!r.ok) state.published.set(sid, t);
    }
  }

  function profileText(v) {
    if (typeof v !== 'string') return null;
    const text = v.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    return text ? Array.from(text).slice(0, PROFILE_TEXT_MAX).join('') : null;
  }

  async function lookupProfile(id) {
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ skip: true }), PROFILE_LOOKUP_MS);
      timer.unref?.();
    });
    const ask = Promise.resolve()
      .then(() => engine.bot.user(id))
      .then((user) => (user && typeof user === 'object' ? { user } : { gone: true }))
      .catch((e) => (e?.status === 404 ? { gone: true } : { skip: true }));
    try {
      return await Promise.race([ask, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  function profileRow(id, user) {
    return {
      id,
      username: profileText(user.username),
      display_name: profileText(user.display_name ?? user.displayName ?? user.nickname ?? null),
      avatar_url: avatarOf(user),
    };
  }

  async function profileBatch(ids) {
    const profiles = [];
    const missing = [];
    const skipped = [];
    let members = null;
    const memberOf = async (id) => {
      if (!members) members = await knownPeople().catch(() => new Map());
      return members.get(id) || null;
    };
    let next = 0;
    async function worker() {
      while (next < ids.length) {
        const id = ids[next++];
        const out = await lookupProfile(id);
        if (out.user) profiles.push(profileRow(id, out.user));
        else if (out.gone) {
          const m = await memberOf(id);
          if (m) profiles.push(profileRow(id, { ...m, username: m.username ?? m.user?.username ?? null, display_name: m.display_name ?? m.user?.display_name ?? null }));
          else missing.push(id);
        } else skipped.push(id);
      }
    }
    await Promise.all(Array.from({ length: Math.min(PROFILE_WORKERS, ids.length) }, worker));
    if (!profiles.length && !missing.length) return { profiles, missing, skipped, posted: false };
    const r = await request('POST', '/bot/profiles', { profiles, missing });
    if (!r.ok) log.debug(`[dashboard] profile upload answered ${r.status}`);
    return { profiles, missing, skipped, posted: r.ok };
  }

  function queueProfiles(list) {
    for (const id of Array.isArray(list) ? list : []) {
      if (typeof id !== 'string' || !SAFE_ID.test(id)) continue;
      if (state.profileQueue.size >= PROFILE_QUEUE_MAX && !state.profileQueue.has(id)) break;
      state.profileQueue.add(id);
    }
  }

  function settleTries(out) {
    for (const id of out?.skipped || []) {
      const tries = (state.profileTries.get(id) || 0) + 1;
      if (tries > PROFILE_RETRIES) {
        state.profileTries.delete(id);
        continue;
      }
      state.profileTries.set(id, tries);
      state.profileRetry.add(id);
    }
    for (const p of out?.profiles || []) state.profileTries.delete(p.id);
    for (const id of out?.missing || []) state.profileTries.delete(id);
    while (state.profileTries.size > PROFILE_QUEUE_MAX) state.profileTries.delete(state.profileTries.keys().next().value);
  }

  function startProfiles() {
    if (state.profileRun) return state.profileRun;
    if (!state.profileQueue.size || typeof engine.bot?.user !== 'function') return Promise.resolve(null);
    const ids = [...state.profileQueue].slice(0, MAX_WANTED);
    for (const id of ids) state.profileQueue.delete(id);
    const run = profileBatch(ids)
      .then((out) => {
        settleTries(out);
        return out;
      })
      .catch((e) => {
        log.debug('[dashboard] profile lookups failed', e?.message);
        return null;
      })
      .finally(() => {
        if (state.profileRun === run) state.profileRun = null;
        if (state.profileQueue.size) startProfiles();
      });
    state.profileRun = run;
    return run;
  }

  function lookupProfiles(list) {
    if (typeof engine.bot?.user !== 'function') return Promise.resolve(null);
    const retry = [...state.profileRetry];
    state.profileRetry.clear();
    queueProfiles([...(Array.isArray(list) ? list : []), ...retry]);
    return startProfiles();
  }

  function partyRow(raw) {
    if (!plainObject(raw)) return null;
    const id = typeof raw.id === 'string' || typeof raw.id === 'number' ? String(raw.id).trim() : '';
    if (!SAFE_ID.test(id)) return null;
    const user = typeof raw.user === 'string' ? raw.user.trim() : '';
    const xp = Number(raw.xp);
    const game = typeof raw.game === 'string' ? raw.game.trim().toLowerCase() : '';
    if (!SAFE_ID.test(user) || !Number.isInteger(xp) || xp < 1 || xp > PARTY_XP_MAX || !PARTY_GAME_RE.test(game)) return { id, bad: true };
    return { id, user, xp, game, won: raw.won === true };
  }

  function appliedParty() {
    const list = engine.store.get(PARTY_NS, 'applied', []);
    return Array.isArray(list) ? list : [];
  }

  function rememberParty(ids) {
    if (!ids.length) return;
    engine.store.update(PARTY_NS, 'applied', (cur) => {
      const list = Array.isArray(cur) ? cur.filter((x) => typeof x === 'string') : [];
      for (const id of ids) if (!list.includes(id)) list.push(id);
      if (list.length > PARTY_APPLIED_KEEP) list.splice(0, list.length - PARTY_APPLIED_KEEP);
      return list;
    }, []);
  }

  function shardRow(raw) {
    if (!plainObject(raw)) return null;
    const id = typeof raw.id === 'string' || typeof raw.id === 'number' ? String(raw.id).trim() : '';
    if (!SAFE_ID.test(id)) return null;
    const user = typeof raw.user === 'string' ? raw.user.trim() : '';
    const shards = Number(raw.shards);
    const reason = typeof raw.reason === 'string' ? raw.reason.trim().toLowerCase() : '';
    const game = typeof raw.game === 'string' && PARTY_GAME_RE.test(raw.game.trim().toLowerCase()) ? raw.game.trim().toLowerCase() : null;
    if (!SAFE_ID.test(user) || !Number.isInteger(shards) || shards < 1 || shards > PARTY_SHARDS_MAX || !PARTY_SHARD_REASONS.has(reason)) return { id, bad: true };
    return { id, user, shards, reason, game };
  }

  function appliedShards() {
    const list = engine.store.get(PARTY_NS, 'appliedShards', []);
    return Array.isArray(list) ? list : [];
  }

  function editShards(add, drop) {
    engine.store.update(PARTY_NS, 'appliedShards', (cur) => {
      const list = Array.isArray(cur) ? cur.filter((x) => typeof x === 'string' && x !== drop) : [];
      if (add && !list.includes(add)) list.push(add);
      if (list.length > PARTY_APPLIED_KEEP) list.splice(0, list.length - PARTY_APPLIED_KEEP);
      return list;
    }, []);
  }

  async function applyShards(rows) {
    const eco = engine.service('economy');
    const done = new Set(appliedShards());
    const ack = [];
    let paid = 0;
    for (const raw of rows) {
      const r = shardRow(raw);
      if (!r || ack.includes(r.id)) continue;
      if (r.bad || done.has(r.id)) { ack.push(r.id); continue; }
      if (!eco || typeof eco.add !== 'function') continue;
      try {
        editShards(r.id, null);
      } catch (e) {
        log.warn(`[dashboard] couldn't save which Party Shards were paid, so I'll try again later: ${e?.message}`);
        continue;
      }
      done.add(r.id);
      try {
        await eco.add(GLOBAL_KEY, r.user, r.shards, PARTY_REASON);
      } catch (e) {
        log.debug('[dashboard] paying Party Shards failed', e?.message);
        done.delete(r.id);
        try { editShards(null, r.id); } catch (err) { log.debug('[dashboard] undoing a Party Shards mark failed', err?.message); }
        continue;
      }
      ack.push(r.id);
      paid++;
    }
    return { ack, paid };
  }

  async function applyParty(party) {
    if (!plainObject(party)) return { applied: 0, acked: 0, paid: 0 };
    const open = Number(party.reportsOpen);
    if (Number.isInteger(open) && open >= 0) state.reportsOpen = Math.min(open, HARD_CAP);
    const rows = Array.isArray(party.xp) ? party.xp.slice(0, PARTY_ROWS) : [];
    const levels = engine.service('levels');
    const done = new Set(appliedParty());
    const ack = [];
    let applied = 0;
    for (const raw of rows) {
      const r = partyRow(raw);
      if (!r || ack.includes(r.id)) continue;
      if (r.bad || done.has(r.id)) { ack.push(r.id); continue; }
      if (!levels || typeof levels.addXp !== 'function') continue;
      try {
        await levels.addXp(null, r.user, r.xp, PARTY_REASON, { party: { game: r.game, won: r.won } });
      } catch (e) {
        log.debug('[dashboard] applying Party XP failed', e?.message);
        continue;
      }
      done.add(r.id);
      try {
        rememberParty([r.id]);
      } catch (e) {
        log.warn(`[dashboard] couldn't save which Party XP was applied: ${e?.message}`);
      }
      ack.push(r.id);
      applied++;
      try {
        await engine.bot.emit('party:played', { user: r.user, server_id: null, game: r.game, won: r.won });
      } catch (e) {
        log.debug('[dashboard] party:played listener failed', e?.message);
      }
    }
    const shardRows = Array.isArray(party.shards) ? party.shards.slice(0, PARTY_ROWS) : [];
    const shards = shardRows.length ? await applyShards(shardRows) : { ack: [], paid: 0 };
    const pending = [...new Set([...state.partyAcks, ...ack])].slice(-PARTY_APPLIED_KEEP);
    const pendingShards = [...new Set([...state.shardAcks, ...shards.ack])].slice(-PARTY_APPLIED_KEEP);
    state.partyAcks = pending;
    state.shardAcks = pendingShards;
    if (!pending.length && !pendingShards.length) return { applied, acked: 0, paid: shards.paid, shardsAcked: 0 };
    const body = { ids: pending.slice(0, PARTY_ROWS) };
    if (pendingShards.length) body.shardIds = pendingShards.slice(0, PARTY_ROWS);
    const res = await request('POST', '/bot/party/ack', body).catch((e) => ({ ok: false, status: 0, error: e }));
    if (res.ok) {
      state.partyAcks = pending.slice(PARTY_ROWS);
      state.shardAcks = pendingShards.slice(PARTY_ROWS);
    } else log.debug('[dashboard] Party ack failed', res.status);
    return {
      applied,
      acked: res.ok ? Math.min(pending.length, PARTY_ROWS) : 0,
      paid: shards.paid,
      shardsAcked: res.ok ? Math.min(pendingShards.length, PARTY_ROWS) : 0,
    };
  }

  function partyRatesBody() {
    const eco = engine.service('economy');
    if (!eco || typeof eco.partyRates !== 'function') return null;
    const r = eco.partyRates();
    if (!plainObject(r)) return null;
    const out = {};
    for (const k of PARTY_RATE_KEYS) {
      const n = Number(r[k]);
      if (!Number.isInteger(n) || n < 0) return null;
      out[k] = Math.min(n, PARTY_SHARDS_MAX);
    }
    return out;
  }

  async function sendPartyRates() {
    const body = partyRatesBody();
    if (!body) { state.ratesDirty = false; return false; }
    state.ratesDirty = true;
    const r = await request('POST', '/bot/party/rates', body).catch((e) => ({ ok: false, status: 0, error: e }));
    if (r.ok) state.ratesDirty = false;
    else log.debug('[dashboard] Party rates push failed', r.status);
    return r.ok;
  }

  async function pushPartyRates() {
    state.ratesDirty = true;
    if (!enabled || state.stopped) return false;
    return sendPartyRates();
  }

  function cleanPartyStats(raw) {
    if (!plainObject(raw)) return null;
    const count = (v) => (Number.isInteger(v) && v >= 0 ? Math.min(v, HARD_CAP) : 0);
    const byGame = {};
    if (plainObject(raw.byGame)) {
      for (const [g, v] of Object.entries(raw.byGame).slice(0, 64)) {
        if (!PARTY_GAME_RE.test(g) || !plainObject(v)) continue;
        byGame[g] = { p: count(v.p), w: count(v.w) };
      }
    }
    const fav = typeof raw.fav === 'string' && PARTY_GAME_RE.test(raw.fav) ? raw.fav : null;
    const badges = Array.isArray(raw.badges) ? [...new Set(raw.badges.filter((b) => typeof b === 'string' && PARTY_BADGE_RE.test(b)))].slice(0, PARTY_BADGES_MAX) : [];
    return { games: count(raw.games), wins: count(raw.wins), fav, byGame, badges };
  }

  function withGifts(id, value) {
    let gifts;
    try { gifts = badgeGifts(engine, id); } catch { return value; }
    if (!gifts.gift.length && !gifts.hide.length && !(Array.isArray(value?.badges) && value.badges.includes(FOUNDER_BADGE))) return value;
    const badges = withGiftBadges(engine, id, value?.badges);
    if (value) return { ...value, badges };
    return badges.length ? { games: 0, wins: 0, fav: null, byGame: {}, badges } : value;
  }

  async function partyStats(list) {
    const out = await partyStatsRaw(list);
    for (const id of Object.keys(out)) out[id] = withGifts(id, out[id]);
    return out;
  }

  async function partyStatsRaw(list) {
    const ids = [...new Set((Array.isArray(list) ? list : [list]).filter((x) => typeof x === 'string' && SAFE_ID.test(x)))].slice(0, PARTY_STATS_IDS);
    const out = {};
    if (!ids.length) return out;
    const t = now();
    const missing = [];
    for (const id of ids) {
      const hit = state.partyStats.get(id);
      if (hit && t - hit.at < PARTY_STATS_MS) out[id] = hit.value;
      else missing.push(id);
    }
    if (!missing.length || !enabled) return out;
    let r;
    try {
      r = await request('GET', `/bot/party/stats?ids=${missing.map(encodeURIComponent).join(',')}`);
    } catch (e) {
      log.debug('[dashboard] Party stats lookup failed', e?.message);
      return out;
    }
    if (!r.ok || !plainObject(r.data?.stats)) return out;
    if (state.partyStats.size >= PARTY_STATS_CACHE) state.partyStats.clear();
    for (const id of missing) {
      const value = cleanPartyStats(r.data.stats[id]);
      state.partyStats.set(id, { at: t, value });
      out[id] = value;
    }
    return out;
  }

  const owner = createOwnerActions(engine, { now, partyStats: (ids) => partyStats(ids) });
  try { customBadges(engine); } catch (e) { log.debug('[dashboard] reading custom badges failed', e?.message); }

  function applyCustomBadges(data) {
    if (!plainObject(data) || !Array.isArray(data.badges) || typeof data.version !== 'string') return null;
    const out = setCustomBadges(engine, data.badges, data.version);
    if (out.affected.length) {
      state.partyStats.clear();
      try {
        const sync = profileSync(engine, { fetch: fetchImpl });
        for (const id of out.affected) sync.markDirty(id);
        Promise.resolve(sync.push()).catch((e) => log.debug('[dashboard] pushing profiles after a badge change failed', e?.message));
      } catch (e) {
        log.debug('[dashboard] marking profiles after a badge change failed', e?.message);
      }
    }
    if (out.removed.length) log.info(`[dashboard] ${out.removed.length} custom ${out.removed.length === 1 ? 'badge was' : 'badges were'} deleted, taken off ${out.affected.length} ${out.affected.length === 1 ? 'person' : 'people'}`);
    return out;
  }

  async function sendCatalog() {
    const body = owner.catalog();
    if (!body.achievements.length && !body.badges.length) { state.catalogDirty = false; return false; }
    const month = owner.catalogMonth();
    const r = await request('POST', '/bot/owner/catalog', body).catch((e) => ({ ok: false, status: 0, error: e }));
    if (r.ok) {
      state.catalogDirty = false;
      state.catalogMonth = month;
    }
    else log.debug('[dashboard] owner catalog push failed', r.status);
    return r.ok;
  }

  async function syncOwner(rows) {
    const results = await owner.run(Array.isArray(rows) ? rows : []);
    if (!results.length) return { applied: 0, posted: 0 };
    if (results.some((x) => x.ok && plainObject(x.after) && ['shards', 'xp', 'level'].some((k) => k in x.after))) state.boardAt = -Infinity;
    const r = await request('POST', '/bot/owner/results', { results }).catch((e) => ({ ok: false, status: 0, error: e }));
    if (r.ok) owner.markPosted(results.map((x) => x.id));
    else log.debug('[dashboard] owner results post failed', r.status);
    return { applied: results.length, posted: r.ok ? results.length : 0 };
  }

  function clansService() {
    const svc = engine.service?.('clans');
    return svc && typeof svc.directory === 'function' && typeof svc.webJoin === 'function' ? svc : null;
  }

  async function syncClans() {
    const svc = clansService();
    if (!svc || !enabled) return { sent: 0, removed: 0 };
    if (now() < state.clanRetryAt) return { sent: 0, removed: 0 };
    const rev = typeof svc.rev === 'function' ? svc.rev() : null;
    const settings = typeof svc.settings === 'function' ? svc.settings() : null;
    const settingsSig = settings ? JSON.stringify(settings) : null;
    const settingsDirty = settingsSig !== null && settingsSig !== state.clanSettingsSig;
    if (state.clanFull && rev !== null && rev === state.clanRev && !settingsDirty) return { sent: 0, removed: 0 };
    const feed = typeof svc.feed === 'function' ? svc.feed() : null;
    const feedId = feed && typeof feed.id === 'string' ? feed.id : null;
    if (feedId && feedId !== state.clanFeedId) state.clanFeedSent = 0;
    const events = feedId && Array.isArray(feed.events) ? feed.events.filter((e) => e && Number.isInteger(e.seq) && e.seq > state.clanFeedSent).slice(-CLAN_EVENTS_PER_POST) : [];
    const extra = events.length > 0 || (settingsDirty && !(state.clanSettingsSig === null && settings.default === true));
    const list = svc.directory();
    const first = !state.clanFull;
    if (first && !list.length && !state.clanSent.size && !extra) {
      state.clanFull = true;
      state.clanRev = rev;
      return { sent: 0, removed: 0 };
    }
    const sigs = new Map(list.map((c) => [c.id, JSON.stringify(c)]));
    const changed = list.filter((c) => state.clanSent.get(c.id) !== sigs.get(c.id));
    const removed = [...state.clanSent.keys()].filter((id) => !sigs.has(id));
    if (!first && !changed.length && !removed.length && !extra) {
      state.clanRev = rev;
      return { sent: 0, removed: 0 };
    }
    const parts = [];
    for (const c of changed) {
      const total = c.members.length;
      if (total <= CLAN_IDS_PER_POST) {
        parts.push({ entry: c, last: true });
        continue;
      }
      for (let at = 0; at < total; at += CLAN_IDS_PER_POST) {
        const entry = { ...c, members: c.members.slice(at, at + CLAN_IDS_PER_POST) };
        if (at > 0) entry.append = true;
        parts.push({ entry, last: at + CLAN_IDS_PER_POST >= total });
      }
    }
    const chunks = [];
    let cur = [];
    let ids = 0;
    for (const p of parts) {
      if (cur.length && (cur.length >= CLANS_PER_POST || ids + p.entry.members.length > CLAN_IDS_PER_POST)) {
        chunks.push(cur);
        cur = [];
        ids = 0;
      }
      cur.push(p);
      ids += p.entry.members.length;
    }
    if (cur.length || !chunks.length) chunks.push(cur);
    let sent = 0;
    for (let i = 0; i < chunks.length; i++) {
      const body = { clans: chunks[i].map((p) => p.entry) };
      if (i === 0) {
        body.removed = removed;
        if (events.length) {
          body.feed = feedId;
          body.events = events;
        }
        if (settingsDirty) body.settings = settings;
        if (first) {
          body.full = true;
          body.known = list.map((c) => c.id);
        }
      }
      const r = await request('POST', '/bot/clans', body).catch((e) => ({ ok: false, status: 0, error: e }));
      if (!r.ok) {
        state.clanRetryAt = now() + CLAN_RETRY_MS;
        log.debug('[dashboard] clan directory push failed', r.status);
        return { sent, removed: 0, failed: true };
      }
      for (const p of chunks[i]) {
        if (!p.last) continue;
        state.clanSent.set(p.entry.id, sigs.get(p.entry.id));
        sent += 1;
      }
      if (i === 0) {
        for (const id of removed) state.clanSent.delete(id);
        if (events.length) {
          state.clanFeedId = feedId;
          state.clanFeedSent = Math.max(state.clanFeedSent, ...events.map((e) => e.seq));
        }
        if (settingsDirty) state.clanSettingsSig = settingsSig;
        if (first) state.clanFull = true;
      }
    }
    state.clanRev = rev;
    return { sent, removed: removed.length };
  }

  async function applyClanJoins(rows) {
    const list = Array.isArray(rows) ? rows.slice(0, CLAN_JOINS_MAX) : [];
    const svc = clansService();
    let applied = 0;
    for (const raw of list) {
      if (!plainObject(raw) || typeof raw.id !== 'string' || !SAFE_ID.test(raw.id) || state.clanResults.has(raw.id)) continue;
      let out;
      if (!svc) out = { ok: false, code: 'failed', message: "Clans aren't running on YapOS right now. Try again later." };
      else {
        try {
          out = await svc.webJoin(typeof raw.user === 'string' ? raw.user : '', typeof raw.clan === 'string' ? raw.clan : null, typeof raw.tag === 'string' ? raw.tag : null, raw.via === 'party' ? 'party' : 'web');
        } catch (e) {
          log.debug('[dashboard] applying a clan join failed', e?.message);
          out = { ok: false, code: 'failed', message: 'Something went wrong while adding you, so nothing changed. Try again.' };
        }
      }
      state.clanResults.set(raw.id, { id: raw.id, ok: out?.ok === true, code: CLAN_CODES.has(out?.code) ? out.code : out?.ok ? 'joined' : 'failed', message: typeof out?.message === 'string' ? out.message.slice(0, 300) : '' });
      applied += 1;
      while (state.clanResults.size > CLAN_RESULTS_KEEP) state.clanResults.delete(state.clanResults.keys().next().value);
    }
    if (!state.clanResults.size) return { applied, posted: 0 };
    const results = [...state.clanResults.values()].slice(0, RESULTS_PER_POST);
    const r = await request('POST', '/bot/clans/joins', { results }).catch((e) => ({ ok: false, status: 0, error: e }));
    if (r.ok) for (const x of results) state.clanResults.delete(x.id);
    else log.debug('[dashboard] clan join results post failed', r.status);
    return { applied, posted: r.ok ? results.length : 0 };
  }

  async function applyClanActions(rows) {
    const list = Array.isArray(rows) ? rows.slice(0, CLAN_ACTIONS_MAX) : [];
    const svc = clansService();
    let applied = 0;
    for (const raw of list) {
      if (!plainObject(raw) || typeof raw.id !== 'string' || !SAFE_ID.test(raw.id) || state.clanActionResults.has(raw.id)) continue;
      let out;
      if (!svc || typeof svc.webAction !== 'function') out = { ok: false, code: 'failed', message: "Clans aren't running on YapOS right now. Try again later." };
      else {
        try {
          out = await svc.webAction(typeof raw.user === 'string' ? raw.user : '', typeof raw.kind === 'string' ? raw.kind : '', typeof raw.clan === 'string' ? raw.clan : null, plainObject(raw.payload) ? raw.payload : {});
        } catch (e) {
          log.debug('[dashboard] applying a clan action failed', e?.message);
          out = { ok: false, code: 'failed', message: 'Something went wrong, so nothing changed. Try again.' };
        }
      }
      state.clanActionResults.set(raw.id, { id: raw.id, ok: out?.ok === true, code: typeof out?.code === 'string' && CLAN_ACTION_CODE.test(out.code) ? out.code : out?.ok ? 'done' : 'refused', message: typeof out?.message === 'string' ? out.message.slice(0, 300) : '' });
      applied += 1;
      while (state.clanActionResults.size > CLAN_RESULTS_KEEP) state.clanActionResults.delete(state.clanActionResults.keys().next().value);
    }
    if (!state.clanActionResults.size) return { applied, posted: 0 };
    const results = [...state.clanActionResults.values()].slice(0, RESULTS_PER_POST);
    const r = await request('POST', '/bot/clans/actions', { results }).catch((e) => ({ ok: false, status: 0, error: e }));
    if (r.ok) for (const x of results) state.clanActionResults.delete(x.id);
    else log.debug('[dashboard] clan action results post failed', r.status);
    return { applied, posted: r.ok ? results.length : 0 };
  }

  async function syncPoll(data) {
    if (data?.party !== undefined) await applyParty(data.party).catch((e) => log.debug('[dashboard] Party sync failed', e?.message));
    if (Array.isArray(data?.profileSettings) && data.profileSettings.length) await profileSync(engine, { fetch: fetchImpl }).applySettings(data.profileSettings).catch((e) => log.debug('[dashboard] profile settings sync failed', e?.message));
    if (data?.customBadges !== undefined) {
      try { applyCustomBadges(data.customBadges); } catch (e) { log.debug('[dashboard] custom badge sync failed', e?.message); }
    }
    await syncOwner(data?.owner).catch((e) => log.debug('[dashboard] owner sync failed', e?.message));
    if ((Array.isArray(data?.clanJoins) && data.clanJoins.length) || state.clanResults.size) await applyClanJoins(data?.clanJoins).catch((e) => log.debug('[dashboard] clan joins failed', e?.message));
    if ((Array.isArray(data?.clanActions) && data.clanActions.length) || state.clanActionResults.size) await applyClanActions(data?.clanActions).catch((e) => log.debug('[dashboard] clan actions failed', e?.message));
  }

  async function headStart(run) {
    if (!run) return;
    const started = now();
    let timer;
    const cap = new Promise((resolve) => {
      timer = setTimeout(resolve, BG_HEAD_START_MS);
      timer.unref?.();
    });
    await Promise.race([run, cap]);
    clearTimeout(timer);
    state.bgWaited = Math.max(0, now() - started);
  }

  function background() {
    if (state.bgRun) return null;
    state.bgRun = (async () => {
      await syncClans().catch((e) => log.debug('[dashboard] clan directory push failed', e?.message));
      await pushDirty();
      await refresh();
    })()
      .catch((e) => log.debug('[dashboard] background sync failed', e?.message))
      .finally(() => { state.bgRun = null; });
    return state.bgRun;
  }

  async function tick() {
    if (!enabled) return null;
    if (state.busy) return state.delay;
    state.busy = true;
    state.bgWaited = 0;
    let delay;
    try {
      const r = await request('GET', `/bot/poll?wait=0&badges=${encodeURIComponent(customBadgeVersion(engine))}`);
      if (!r.ok) throw Object.assign(new Error(`poll answered ${r.status}`), { status: r.status });
      const jobs = Array.isArray(r.data?.jobs) ? r.data.jobs.slice(0, MAX_JOBS) : [];
      state.hot = r.data?.hot === true;
      if ((Array.isArray(r.data?.wanted) && r.data.wanted.length) || state.profileRetry.size) lookupProfiles(Array.isArray(r.data?.wanted) ? r.data.wanted : []);
      const poster = resultPoster();
      try {
        await Promise.all([
          runJobs(jobs, (result) => { queueResult(result); poster.kick(); }),
          syncPoll(r.data),
        ]);
      } finally {
        await poster.done();
      }
      if (state.catalogMonth && state.catalogMonth !== owner.catalogMonth()) state.catalogDirty = true;
      if (state.catalogDirty && !state.catalogRun) state.catalogRun = sendCatalog().catch((e) => log.debug('[dashboard] owner catalog push failed', e?.message)).finally(() => { state.catalogRun = null; });
      if (state.ratesDirty && !state.ratesRun) state.ratesRun = sendPartyRates().catch((e) => log.debug('[dashboard] Party rates push failed', e?.message)).finally(() => { state.ratesRun = null; });
      await headStart(background());
      if (state.failures) log.info('[dashboard] connected again');
      state.failures = 0;
      if (jobs.length) state.followUntil = now() + FOLLOW_WINDOW_MS;
      delay = jobs.length >= MAX_JOBS ? 0 : jobs.length ? AFTER_JOBS_MS : now() < state.followUntil ? FOLLOW_MS : state.hot ? HOT_MS : IDLE_MS;
    } catch (e) {
      state.failures++;
      delay = Math.min(MAX_BACKOFF_MS, FIRST_BACKOFF_MS * 2 ** (state.failures - 1));
      const why = e?.status === 401 || e?.status === 403 ? 'the dashboard refused the bot secret' : e?.name === 'TimeoutError' ? 'it took too long to answer' : String(e?.message || e);
      if (state.failures === 1) log.warn(`[dashboard] couldn't reach the dashboard (${why}). Retrying in ${Math.round(delay / 1000)}s.`);
      else log.debug(`[dashboard] still can't reach the dashboard (${why})`);
    } finally {
      state.busy = false;
    }
    state.delay = delay;
    return delay;
  }

  function schedule(ms) {
    if (state.stopped) return;
    const t = setT(loop, ms);
    t?.unref?.();
    state.timer = t;
  }

  async function loop() {
    state.timer = null;
    if (state.stopped) return;
    const d = await tick();
    schedule(Math.max(0, (d ?? IDLE_MS) - state.bgWaited));
  }

  return {
    get enabled() { return enabled; },
    get delay() { return state.delay; },
    get hot() { return state.hot; },
    get running() { return !state.stopped; },
    get jobTypes() { return [...jobTypes]; },
    get reportsOpen() { return state.reportsOpen; },
    start() {
      if (!enabled) {
        log.info(reason ? `[dashboard] off: ${reason}.` : '[dashboard] off: set YAPOS_DASHBOARD_URL and YAPOS_DASHBOARD_SECRET to turn it on.');
        return false;
      }
      if (!state.stopped) return true;
      state.stopped = false;
      log.info(`[dashboard] connecting to ${base}`);
      schedule(START_DELAY_MS);
      return true;
    },
    stop() {
      state.stopped = true;
      if (state.timer) clearT(state.timer);
      state.timer = null;
      return state.bgRun ? state.bgRun.then(() => undefined) : Promise.resolve();
    },
    async idle() {
      while (state.bgRun) await state.bgRun;
    },
    get backgroundWork() { return state.bgRun; },
    get profileWork() { return state.profileRun; },
    get ratesWork() { return state.ratesRun; },
    get catalogWork() { return state.catalogRun; },
    syncOwner,
    syncClans,
    applyClanJoins,
    applyClanActions,
    ownerCatalog: () => owner.catalog(),
    tick,
    runJob,
    lookupProfiles,
    snapshot,
    publicPage,
    globalBoard,
    publishGlobal,
    publishPublic,
    unpublishPublic,
    serverGone,
    pushSnapshot,
    applyParty,
    partyStats,
    pushPartyRates,
    markDirty(sid) { if (typeof sid === 'string' && SERVER_ID.test(sid)) state.dirty.add(sid); },
  };
}

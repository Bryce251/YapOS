import { MINUTE, DAY, USER_BODY_LIMIT, HttpError, json, fail, readJson, isPlainObject, parseJsonSafe, randomToken, clientIp } from './util.js';
import { isPartyOwner, partyOwnerId, USER_ID_RE } from './party.js';
import { lookupProfiles, cleanText, MAX_PROFILE_IDS } from './profiles.js';
import { actorName } from './party-mod.js';
import { validatePattern } from '../web/activity/js/filter.js';
import { SAFETY_CATS, SAFETY_LEVELS, SAFETY_KINDS, SAFETY_MODES, LIMITS as MATCH_LIMITS, keywordKey, validateKeyword, compileKeywords } from '../../engine/safety-match.js';
import { defaultKeywords } from '../../engine/safety-seeds.js';

export const SAFETY_LEAD_ID = 'f1e42d68-12a0-43b0-956d-ed5b9f8fb9f2';
export const SAFETY_ROLES = Object.freeze(['viewer', 'reviewer', 'manager', 'lead', 'owner']);
export const PEOPLE_ROLES = Object.freeze(['viewer', 'reviewer', 'manager']);
export const FLAG_STATUSES = Object.freeze(['open', 'reviewed', 'false_positive', 'action_taken']);
export const LOG_AREAS = Object.freeze(['flags', 'keywords', 'people', 'settings', 'helpers', 'log']);
export const FLAGS_PAGE = 50;
export const LOG_PAGE = 50;
export const VIEW_WINDOW = 10 * MINUTE;
export const NOTE_MAX = 500;
export const BULK_MAX = 100;
export const PEOPLE_MAX = 100;
export const NOTIFY_MAX = 5;
export const KEYWORDS_MAX = (MATCH_LIMITS && MATCH_LIMITS.keywordsMax) || 500;
export const REGEX_MAX = (MATCH_LIMITS && MATCH_LIMITS.regexMax) || 50;
export const KEYWORD_CHARS = (MATCH_LIMITS && MATCH_LIMITS.keywordChars) || 60;
export const REGEX_CHARS = (MATCH_LIMITS && MATCH_LIMITS.regexChars) || 120;
export const UNLESS_MAX = (MATCH_LIMITS && MATCH_LIMITS.unlessMax) || 20;
export const UNLESS_CHARS = (MATCH_LIMITS && MATCH_LIMITS.unlessChars) || 30;
export const TEST_MAX = (MATCH_LIMITS && MATCH_LIMITS.textMax) || 4000;
export const ACCESS_LOG_KEEP = 365 * DAY;
export const CONFIG_TTL = 30_000;
export const BOT_STALE = 10 * MINUTE;
export const SWEAR_MESSAGE = 'Swearing is allowed on YapOS. That word is a swear, not a slur or sexual term.';
export const PRESENCE_NOTE = "Yapin' doesn't share online or offline status with bots, so this page uses messages and voice time instead.";
export const NO_ACCESS = "You don't have access to this page.";
export const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const RANK = Object.freeze({ viewer: 1, reviewer: 2, manager: 3, lead: 4, owner: 5 });
const KEYWORD_ID_RE = /^[A-Za-z0-9_:-]{1,64}$/;
const FLAG_CURSOR_RE = /^(\d{1,16}):([0-9a-fA-F-]{36})$/;
const LOG_CURSOR_RE = /^(\d{1,16}):([A-Za-z0-9_-]{1,64})$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const KEYWORD_FIELDS = new Set(['cat', 'kind', 'text', 'mode', 'level', 'unless', 'plural', 'enabled', 'force']);
const VALIDATED = new Set(['cat', 'kind', 'text', 'mode', 'unless', 'plural']);
const SETTINGS_FIELDS = new Set(['retention_days', 'digest_minutes', 'dm_per_hour', 'notify']);
const NAME_MAX = 64;
const DETAIL_MAX = 1000;
const LIKE_ESCAPE = /[\\%_]/g;
const configCache = new WeakMap();

const lower = (v) => String(v ?? '').toLowerCase();

function bad(code, message) {
  return new HttpError(400, code, message);
}

function nope() {
  return fail(405, 'method_not_allowed', 'That action is not allowed here.');
}

function notFound() {
  return fail(404, 'not_found', "That page of the dashboard doesn't exist.");
}

export function noAccess() {
  return fail(403, 'no_access', NO_ACCESS);
}

function denied(message) {
  return fail(403, 'not_allowed', message);
}

export function rankOf(role) {
  return RANK[role] || 0;
}

export function atLeast(role, min) {
  return rankOf(role) >= rankOf(min) && rankOf(min) > 0;
}

export function clampInt(value, min, max, dflt) {
  if (!Number.isInteger(value)) return dflt;
  return Math.min(max, Math.max(min, value));
}

export function safetyLeadId(env) {
  const raw = env && typeof env.SAFETY_LEAD_ID === 'string' ? env.SAFETY_LEAD_ID.trim() : '';
  return USER_ID_RE.test(raw) ? raw.toLowerCase() : SAFETY_LEAD_ID;
}

export function isUuid(value) {
  return typeof value === 'string' && USER_ID_RE.test(value);
}

export function cleanUserId(value) {
  if (typeof value !== 'string' || !value.trim()) throw bad('bad_id', 'Paste a user id first.');
  const id = value.trim().toLowerCase();
  if (!USER_ID_RE.test(id)) throw bad('bad_id', "That doesn't look like a Yapin' user id. It should look like 1a2b3c4d-1a2b-1a2b-1a2b-1a2b3c4d5e6f.");
  return id;
}

export function cleanIdList(list, max) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const v of list) {
    if (!isUuid(v)) continue;
    const id = v.toLowerCase();
    if (!out.includes(id)) out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

export function validTimeZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0);
    return true;
  } catch {
    return false;
  }
}

export async function safetyAccess(env, userId) {
  const none = { role: null, helpers: false };
  if (typeof userId !== 'string' || !userId) return none;
  const id = userId.toLowerCase();
  if (isPartyOwner(env, id)) return { role: 'owner', helpers: true };
  if (id === safetyLeadId(env)) return { role: 'lead', helpers: true };
  let role = null;
  const row = await env.DB.prepare('SELECT role FROM safety_people WHERE user_id = ?').bind(id).first();
  if (row && PEOPLE_ROLES.includes(row.role)) role = row.role;
  if (rankOf(role) < RANK.reviewer) {
    const admin = await env.DB.prepare('SELECT id FROM party_admins WHERE id = ?').bind(id).first();
    if (admin) role = 'reviewer';
  }
  return { role, helpers: false };
}

export async function safetyMeFields(env, userId) {
  try {
    const access = await safetyAccess(env, userId);
    if (!access.role) return { safety: null, safetyHelpers: false };
    let open = 0;
    try {
      const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM safety_flags WHERE status = 'open'").first();
      open = Number(row && row.n) || 0;
    } catch {
      open = 0;
    }
    return { safety: access.role, safetyHelpers: access.helpers, safetyOpen: open };
  } catch {
    return { safety: null, safetyHelpers: false };
  }
}

export async function readState(db, key) {
  const row = await db.prepare('SELECT value FROM safety_state WHERE key = ?').bind(key).first();
  return row ? parseJsonSafe(row.value, null) : null;
}

export function stateStatement(db, key, value, t) {
  return db
    .prepare('INSERT INTO safety_state (key, value, updated) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated = excluded.updated')
    .bind(key, JSON.stringify(value), t);
}

export function normalizeSettings(raw, lead = SAFETY_LEAD_ID) {
  const r = isPlainObject(raw) ? raw : {};
  return {
    retention_days: clampInt(r.retention_days, 7, 365, 90),
    digest_minutes: clampInt(r.digest_minutes, 1, 60, 5),
    dm_per_hour: clampInt(r.dm_per_hour, 1, 30, 6),
    notify: Array.isArray(r.notify) ? cleanIdList(r.notify, NOTIFY_MAX) : [lead],
    seeded: r.seeded === true,
  };
}

export function normalizeHelpers(raw, lead = SAFETY_LEAD_ID) {
  const r = isPlainObject(raw) ? raw : {};
  return {
    hq: isUuid(r.hq) ? r.hq.toLowerCase() : null,
    hq_name: isUuid(r.hq) ? cleanText(r.hq_name, 100) : null,
    time: typeof r.time === 'string' && TIME_RE.test(r.time) ? r.time : '09:00',
    tz: validTimeZone(r.tz) ? r.tz : null,
    inactive_days: clampInt(r.inactive_days, 1, 60, 3),
    notify: Array.isArray(r.notify) ? cleanIdList(r.notify, NOTIFY_MAX) : [lead],
    activity_days: clampInt(r.activity_days, 7, 365, 90),
  };
}

export async function readSettings(db, lead = SAFETY_LEAD_ID) {
  return normalizeSettings(await readState(db, 'settings'), lead);
}

export async function readHelpersSettings(db, lead = SAFETY_LEAD_ID) {
  return normalizeHelpers(await readState(db, 'helpers'), lead);
}

export function bumpSafetyConfig(db) {
  if (db) configCache.delete(db);
}

export function cachedConfig(db, t) {
  const entry = configCache.get(db);
  if (!entry || entry.at > t || entry.at + CONFIG_TTL <= t) return null;
  return entry.config;
}

export function storeConfig(db, t, config) {
  configCache.set(db, { at: t, config });
}

function detailText(detail) {
  if (detail === null || detail === undefined) return null;
  const text = JSON.stringify(isPlainObject(detail) ? detail : { value: detail });
  return text.length <= DETAIL_MAX ? text : JSON.stringify({ summary: 'Too long to keep' });
}

export function accessLogStatement(db, { actorId, actorName: name, area, action, target = null, detail = null, t }) {
  return db
    .prepare('INSERT INTO safety_access_log (id, actor_id, actor_name, area, action, target, detail, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(randomToken(12), lower(actorId), cleanText(name, NAME_MAX) || 'Staff', area, action, target ? String(target).slice(0, 120) : null, detailText(detail), t);
}

export function logChange(db, session, area, action, target, detail, t) {
  return accessLogStatement(db, { actorId: session.user_id, actorName: actorName(session), area, action, target, detail, t });
}

export async function logView(env, session, area, action, target, t) {
  const actor = lower(session.user_id);
  const tgt = target ? String(target).slice(0, 120) : '';
  try {
    await env.DB
      .prepare("INSERT INTO safety_access_log (id, actor_id, actor_name, area, action, target, detail, created) SELECT ?, ?, ?, ?, ?, ?, NULL, ? WHERE NOT EXISTS (SELECT 1 FROM safety_access_log WHERE actor_id = ? AND area = ? AND action = ? AND IFNULL(target, '') = ? AND created > ?)")
      .bind(randomToken(12), actor, actorName(session), area, action, tgt || null, t, actor, area, action, tgt, t - VIEW_WINDOW)
      .run();
  } catch {}
}

export async function namesFor(env, ids, t, ip) {
  const unique = [...new Set(ids.filter(isUuid).map((id) => id.toLowerCase()))];
  const out = new Map();
  for (let i = 0; i < unique.length; i += MAX_PROFILE_IDS) {
    const chunk = unique.slice(i, i + MAX_PROFILE_IDS);
    try {
      const found = await lookupProfiles(env, chunk, t, ip);
      for (const [id, p] of found.profiles) out.set(id.toLowerCase(), p);
    } catch {}
  }
  return out;
}

function personOut(id, profiles, fallback = null) {
  const p = profiles.get(lower(id)) || null;
  return {
    id: lower(id),
    name: (p && (p.display_name || p.username)) || fallback || null,
    username: (p && p.username) || null,
    avatar: (p && p.avatar) || null,
  };
}

function parseList(text) {
  const v = parseJsonSafe(text, []);
  return Array.isArray(v) ? v : [];
}

export function keywordOut(r) {
  return {
    id: r.id,
    cat: r.cat,
    kind: r.kind,
    text: r.text,
    mode: r.mode,
    level: r.level,
    unless: parseList(r.unless).filter((w) => typeof w === 'string'),
    plural: Boolean(Number(r.plural)),
    enabled: Boolean(Number(r.enabled)),
    seed: Boolean(Number(r.seed)),
    added_by: r.added_by,
    added_name: r.added_name || null,
    created: Number(r.created) || 0,
    updated: Number(r.updated) || 0,
  };
}

export function matcherEntry(k) {
  return { id: k.id, cat: k.cat, kind: k.kind, text: k.text, mode: k.mode, level: k.level, unless: k.unless, plural: k.plural, enabled: k.enabled !== false };
}

export async function readKeywords(db) {
  const res = await db.prepare('SELECT id, cat, kind, text, mode, level, unless, plural, enabled, seed, added_by, added_name, created, updated FROM safety_keywords ORDER BY created ASC, id ASC LIMIT ?').bind(KEYWORDS_MAX + REGEX_MAX).all();
  return ((res && res.results) || []).map(keywordOut);
}

function keywordInsert(db, k, by, byName, seed, t) {
  return db
    .prepare('INSERT OR IGNORE INTO safety_keywords (id, cat, kind, text, key, mode, level, unless, plural, enabled, seed, added_by, added_name, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(k.id, k.cat, k.kind, k.text, keywordKey(k), k.mode || 'word', k.level || 'normal', JSON.stringify(Array.isArray(k.unless) ? k.unless : []), k.plural === false ? 0 : 1, k.enabled === false ? 0 : 1, seed ? 1 : 0, by, byName, t, t);
}

export async function ensureSeeded(db, t) {
  const raw = await readState(db, 'settings');
  if (isPlainObject(raw) && raw.seeded === true) return false;
  const stmts = [];
  for (const k of defaultKeywords()) {
    if (!k || typeof k.id !== 'string' || typeof k.text !== 'string') continue;
    stmts.push(keywordInsert(db, { mode: 'word', level: 'normal', unless: [], plural: true, enabled: true, ...k }, 'system', 'YapOS', true, t));
  }
  stmts.push(stateStatement(db, 'settings', { ...(isPlainObject(raw) ? raw : {}), seeded: true }, t));
  await db.batch(stmts);
  bumpSafetyConfig(db);
  return true;
}

export function flagLink(r) {
  if (!isUuid(r.channel_id) || !isUuid(r.message_id)) return null;
  const q = new URLSearchParams();
  if (isUuid(r.server_id)) q.set('server', r.server_id);
  q.set('channel', r.channel_id);
  q.set('msg', r.message_id);
  return `https://www.yapper.website/?${q.toString()}`;
}

function contextLines(list) {
  return (Array.isArray(list) ? list : []).filter(isPlainObject).slice(0, 3).map((l) => ({
    author_id: typeof l.author_id === 'string' ? l.author_id : null,
    author_name: typeof l.author_name === 'string' ? l.author_name : null,
    content: typeof l.content === 'string' ? l.content : '',
    at: Number.isFinite(l.at) ? l.at : null,
  }));
}

export function flagOut(r) {
  const content = String(r.content || '');
  const matches = parseList(r.matches).filter((m) => isPlainObject(m) && Number.isInteger(m.start) && Number.isInteger(m.end) && m.start >= 0 && m.end > m.start && m.end <= content.length).map((m) => ({
    id: typeof m.id === 'string' ? m.id : null,
    cat: SAFETY_CATS.includes(m.cat) ? m.cat : 'custom',
    level: SAFETY_LEVELS.includes(m.level) ? m.level : 'normal',
    term: typeof m.term === 'string' ? m.term : '',
    start: m.start,
    end: m.end,
  }));
  const ctx = parseJsonSafe(r.context, {}) || {};
  return {
    id: r.id,
    server: { id: r.server_id, name: r.server_name || null },
    channel: { id: r.channel_id, name: r.channel_name || null },
    message_id: r.message_id,
    author: { id: r.author_id || null, name: r.author_name || null },
    content,
    edited: r.edited_at ? { at: Number(r.edited_at), content: typeof r.edited_content === 'string' ? r.edited_content : null } : null,
    files: parseList(r.files).filter((f) => typeof f === 'string'),
    matches,
    cat: r.cat,
    level: r.level,
    context: { before: contextLines(ctx.before), after: contextLines(ctx.after) },
    repeats: Number(r.repeats) || 0,
    deleted: r.deleted_at ? { at: Number(r.deleted_at), how: r.deleted_how === 'bulk' ? 'bulk' : 'single' } : null,
    status: r.status,
    review: r.status_at ? { by: r.status_by || null, name: r.status_name || null, at: Number(r.status_at) } : null,
    note: r.note || null,
    sent_at: Number(r.sent_at) || 0,
    created: Number(r.created) || 0,
    link: flagLink(r),
  };
}

export function botStatus(raw, t) {
  if (!isPlainObject(raw)) return null;
  const at = Number(raw.at) || 0;
  return { ...raw, at, stale: !at || t - at > BOT_STALE };
}

export function flagsBotStatus(raw, t, helpers) {
  const status = botStatus(raw, t);
  if (!status || helpers) return status;
  const { hq, summary, ...rest } = status;
  return rest;
}

const FLAG_COLUMNS = 'id, server_id, server_name, channel_id, channel_name, message_id, author_id, author_name, content, edited_content, edited_at, files, matches, cat, level, context, repeats, deleted_at, deleted_how, status, status_by, status_name, status_at, note, sent_at, created';

function flagFilters(params, { withStatus = true } = {}) {
  const where = [];
  const args = [];
  const status = (params.get('status') || 'open').trim();
  if (status !== 'all' && !FLAG_STATUSES.includes(status)) throw bad('bad_status', 'Show open, reviewed, false positive, action taken or all flags.');
  const cat = (params.get('cat') || '').trim();
  if (cat && !SAFETY_CATS.includes(cat)) throw bad('bad_cat', "That category doesn't exist.");
  const server = (params.get('server') || '').trim();
  if (server && !isUuid(server)) throw bad('bad_id', "That server id doesn't look right.");
  const q = (params.get('q') || '').trim().slice(0, 100);
  if (withStatus && status !== 'all') {
    where.push('status = ?');
    args.push(status);
  }
  if (cat) {
    where.push('cat = ?');
    args.push(cat);
  }
  if (server) {
    where.push('server_id = ?');
    args.push(server.toLowerCase());
  }
  if (q) {
    if (isUuid(q)) {
      where.push('author_id = ?');
      args.push(q.toLowerCase());
    } else {
      const like = `%${q.replace(LIKE_ESCAPE, (c) => `\\${c}`)}%`;
      where.push("(author_name LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\' OR server_name LIKE ? ESCAPE '\\' OR channel_name LIKE ? ESCAPE '\\')");
      args.push(like, like, like, like);
    }
  }
  return { where, args, status, cat, server: server.toLowerCase(), q };
}

const clause = (list) => (list.length ? ` WHERE ${list.join(' AND ')}` : '');

async function listFlags(ctx) {
  const { env, url, t, session } = ctx;
  const params = url.searchParams;
  const f = flagFilters(params);
  const rawLimit = Number.parseInt(params.get('limit') || '', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(FLAGS_PAGE, Math.max(1, rawLimit)) : FLAGS_PAGE;
  const where = [...f.where];
  const args = [...f.args];
  const before = params.get('before');
  if (before) {
    const m = FLAG_CURSOR_RE.exec(before);
    if (!m) throw bad('bad_cursor', 'That page of flags does not exist.');
    where.push('(created < ? OR (created = ? AND id < ?))');
    args.push(Number(m[1]), Number(m[1]), m[2].toLowerCase());
  }
  const rest = flagFilters(params, { withStatus: false });
  const statusOnly = f.status === 'all' ? { where: [], args: [] } : { where: ['status = ?'], args: [f.status] };
  const db = env.DB;
  const [res, counts, servers, bot] = await Promise.all([
    db.prepare(`SELECT ${FLAG_COLUMNS} FROM safety_flags${clause(where)} ORDER BY created DESC, id DESC LIMIT ?`).bind(...args, limit + 1).all(),
    db.prepare(`SELECT status, COUNT(*) AS n FROM safety_flags${clause(rest.where)} GROUP BY status`).bind(...rest.args).all(),
    db.prepare(`SELECT server_id, MAX(server_name) AS name, COUNT(*) AS n FROM safety_flags${clause(statusOnly.where)} GROUP BY server_id ORDER BY n DESC, server_id ASC LIMIT 100`).bind(...statusOnly.args).all(),
    readState(db, 'bot'),
  ]);
  const rows = (res && res.results) || [];
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const tally = { open: 0, reviewed: 0, false_positive: 0, action_taken: 0 };
  for (const r of (counts && counts.results) || []) if (r.status in tally) tally[r.status] = Number(r.n) || 0;
  await logView(env, session, 'flags', 'flags_list', null, t);
  return json({
    flags: page.map(flagOut),
    next: rows.length > limit && last ? `${Number(last.created)}:${last.id}` : null,
    counts: tally,
    servers: ((servers && servers.results) || []).map((s) => ({ id: s.server_id, name: s.name || null, count: Number(s.n) || 0 })),
    bot: flagsBotStatus(bot, t, ctx.helpers),
    filter: { status: f.status, cat: f.cat || null, server: f.server || null, q: f.q || null },
    role: ctx.role,
    can_review: atLeast(ctx.role, 'reviewer'),
  });
}

async function readFlag(db, id) {
  return db.prepare(`SELECT ${FLAG_COLUMNS} FROM safety_flags WHERE id = ?`).bind(id).first();
}

function checkFlagId(raw) {
  if (!isUuid(raw)) throw bad('bad_id', "That flag id doesn't look right.");
  return raw.toLowerCase();
}

async function getFlag(ctx, raw) {
  const id = checkFlagId(raw);
  const row = await readFlag(ctx.env.DB, id);
  if (!row) return fail(404, 'not_found', 'That flag was removed or never existed.');
  await logView(ctx.env, ctx.session, 'flags', 'flag_view', id, ctx.t);
  return json({ flag: flagOut(row), role: ctx.role, can_review: atLeast(ctx.role, 'reviewer') });
}

function cleanStatus(value) {
  if (typeof value !== 'string' || !FLAG_STATUSES.includes(value)) throw bad('bad_status', 'Pick open, reviewed, false positive or action taken.');
  return value;
}

function cleanNote(value) {
  if (value === null) return null;
  if (typeof value !== 'string') throw bad('bad_note', 'The note must be text.');
  const text = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim();
  if (Array.from(text).length > NOTE_MAX) throw bad('too_long', `Keep notes under ${NOTE_MAX} characters.`);
  return text || null;
}

async function patchFlag(ctx, raw) {
  const { env, session, t } = ctx;
  if (!atLeast(ctx.role, 'reviewer')) return denied('Viewers can read flags but not change them.');
  const id = checkFlagId(raw);
  const body = await readJson(ctx.request, USER_BODY_LIMIT);
  for (const k of Object.keys(body)) if (k !== 'status' && k !== 'note') throw bad('bad_request', `Unknown field "${k.slice(0, 40)}".`);
  if (!('status' in body) && !('note' in body)) throw bad('empty', 'There is nothing to change.');
  const status = 'status' in body ? cleanStatus(body.status) : null;
  const note = 'note' in body ? cleanNote(body.note) : undefined;
  const row = await readFlag(env.DB, id);
  if (!row) return fail(404, 'not_found', 'That flag was removed or never existed.');
  const nextStatus = status || row.status;
  const nextNote = note === undefined ? row.note : note;
  const name = actorName(session);
  await env.DB.batch([
    env.DB.prepare('UPDATE safety_flags SET status = ?, note = ?, status_by = ?, status_name = ?, status_at = ? WHERE id = ?').bind(nextStatus, nextNote, lower(session.user_id), name, t, id),
    logChange(env.DB, session, 'flags', status ? 'flag_status' : 'flag_note', id, { status: nextStatus, from: row.status, note: note === undefined ? 'kept' : note ? 'set' : 'cleared' }, t),
  ]);
  return json({ flag: flagOut(await readFlag(env.DB, id)) });
}

async function bulkFlags(ctx) {
  const { env, session, t } = ctx;
  if (!atLeast(ctx.role, 'reviewer')) return denied('Viewers can read flags but not change them.');
  const body = await readJson(ctx.request, USER_BODY_LIMIT);
  for (const k of Object.keys(body)) if (k !== 'ids' && k !== 'status') throw bad('bad_request', `Unknown field "${k.slice(0, 40)}".`);
  const status = cleanStatus(body.status);
  if (!Array.isArray(body.ids) || !body.ids.length) throw bad('bad_ids', 'Pick some flags first.');
  if (body.ids.length > BULK_MAX) throw bad('too_many', `Change at most ${BULK_MAX} flags at once.`);
  const ids = [...new Set(body.ids.map((v) => {
    if (!isUuid(v)) throw bad('bad_id', "One of those flag ids doesn't look right.");
    return v.toLowerCase();
  }))];
  const name = actorName(session);
  const stmts = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    stmts.push(env.DB.prepare(`UPDATE safety_flags SET status = ?, status_by = ?, status_name = ?, status_at = ? WHERE id IN (${chunk.map(() => '?').join(', ')})`).bind(status, lower(session.user_id), name, t, ...chunk));
  }
  stmts.push(logChange(env.DB, session, 'flags', 'flag_bulk', null, { status, count: ids.length, ids: ids.slice(0, 20), more: ids.length > 20 ? ids.length - 20 : undefined }, t));
  const out = await env.DB.batch(stmts);
  const changed = out.slice(0, -1).reduce((s, r) => s + Number((r && r.meta && r.meta.changes) || 0), 0);
  return json({ ok: true, changed, status });
}

function cleanUnless(value) {
  if (value === undefined || value === null) return [];
  const list = typeof value === 'string' ? value.split(',') : value;
  if (!Array.isArray(list)) throw bad('bad_unless', '"Unless" must be a list of words.');
  const out = [];
  for (const w of list) {
    if (typeof w !== 'string') throw bad('bad_unless', '"Unless" must be a list of words.');
    const word = w.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!word) continue;
    if (CONTROL.test(word)) throw bad('bad_unless', '"Unless" words can\'t have hidden characters.');
    if (Array.from(word).length > UNLESS_CHARS) throw bad('bad_unless', `Keep each "unless" word under ${UNLESS_CHARS} characters.`);
    if (!out.includes(word)) out.push(word);
  }
  if (out.length > UNLESS_MAX) throw bad('bad_unless', `Use at most ${UNLESS_MAX} "unless" words.`);
  return out;
}

export function readKeywordBody(body, base = null) {
  for (const k of Object.keys(body)) if (!KEYWORD_FIELDS.has(k)) throw bad('bad_request', `Unknown field "${k.slice(0, 40)}".`);
  const e = base ? { ...base, unless: [...(base.unless || [])] } : { cat: 'custom', kind: null, text: '', mode: 'word', level: 'normal', unless: [], plural: true, enabled: true };
  if ('cat' in body) {
    if (!SAFETY_CATS.includes(body.cat)) throw bad('bad_cat', 'Pick Slurs, Sexual or Custom.');
    e.cat = body.cat;
  }
  if ('kind' in body && body.kind !== null) {
    if (!SAFETY_KINDS.includes(body.kind)) throw bad('bad_kind', 'Pick a word, a phrase or a pattern.');
    e.kind = body.kind;
  }
  if ('text' in body) {
    if (typeof body.text !== 'string' || !body.text.trim()) throw bad('bad_text', 'Type the word or phrase first.');
    if (CONTROL.test(body.text)) throw bad('bad_text', "Keywords can't have line breaks or hidden characters.");
    e.text = e.kind === 'regex' ? body.text.trim() : body.text.normalize('NFC').trim().replace(/\s+/g, ' ');
  }
  if (!e.kind) e.kind = /\s/.test(e.text) ? 'phrase' : 'term';
  if (!e.text) throw bad('bad_text', 'Type the word or phrase first.');
  if ('mode' in body) {
    if (!SAFETY_MODES.includes(body.mode)) throw bad('bad_mode', 'Pick whole word, starts with or anywhere inside.');
    e.mode = body.mode;
  }
  if (e.kind !== 'term') e.mode = 'word';
  if ('level' in body) {
    if (!SAFETY_LEVELS.includes(body.level)) throw bad('bad_level', 'Pick high, normal or low.');
    e.level = body.level;
  }
  if ('unless' in body) e.unless = cleanUnless(body.unless);
  for (const key of ['plural', 'enabled']) {
    if (key in body) {
      if (typeof body[key] !== 'boolean') throw bad('bad_request', `"${key}" must be true or false.`);
      e[key] = body[key];
    }
  }
  const max = e.kind === 'regex' ? REGEX_CHARS : KEYWORD_CHARS;
  if (Array.from(e.text).length > max) throw bad('too_long', `Keep it under ${max} characters.`);
  return { entry: e, force: body.force === true, keys: Object.keys(body).filter((k) => k !== 'force') };
}

function keywordProblem(entry, { force, role }) {
  if (entry.kind === 'regex') {
    const problem = validatePattern(entry.text);
    if (problem) return { status: 400, code: problem.code, message: problem.message };
  }
  const problem = validateKeyword(entry);
  if (!problem) return null;
  if (problem.code === 'is_swear') {
    if (force && (role === 'owner' || role === 'lead')) return null;
    return { status: 409, code: 'is_swear', message: SWEAR_MESSAGE, can_force: role === 'owner' || role === 'lead' };
  }
  return { status: 400, code: problem.code, message: problem.message || "That keyword can't be used." };
}

async function keywordList(ctx, extra = {}, status = 200) {
  const { env, t } = ctx;
  await ensureSeeded(env.DB, t);
  const keywords = await readKeywords(env.DB);
  return json({
    keywords,
    count: keywords.length,
    regex_count: keywords.filter((k) => k.kind === 'regex').length,
    max: KEYWORDS_MAX,
    regex_max: REGEX_MAX,
    chars: KEYWORD_CHARS,
    regex_chars: REGEX_CHARS,
    can_edit: atLeast(ctx.role, 'manager'),
    can_regex: ctx.role === 'owner',
    can_force: ctx.role === 'owner' || ctx.role === 'lead',
    role: ctx.role,
    ...extra,
  }, status);
}

async function getKeywords(ctx) {
  const res = await keywordList(ctx);
  await logView(ctx.env, ctx.session, 'keywords', 'keywords_view', null, ctx.t);
  return res;
}

function keywordConflict(problem) {
  const extra = problem.can_force !== undefined ? { can_force: problem.can_force } : null;
  return fail(problem.status, problem.code, problem.message, extra);
}

async function countKeywords(db) {
  const row = await db.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN kind = 'regex' THEN 1 ELSE 0 END) AS r FROM safety_keywords").first();
  return { total: Number(row && row.n) || 0, regex: Number(row && row.r) || 0 };
}

async function addKeyword(ctx) {
  const { env, session, t } = ctx;
  if (!atLeast(ctx.role, 'manager')) return denied('Only safety managers, Shizu and the owner can change keywords.');
  await ensureSeeded(env.DB, t);
  const body = await readJson(ctx.request, USER_BODY_LIMIT);
  const { entry, force } = readKeywordBody(body);
  if (entry.kind === 'regex' && ctx.role !== 'owner') return denied('Only the owner can add patterns.');
  const problem = keywordProblem(entry, { force, role: ctx.role });
  if (problem) return keywordConflict(problem);
  const key = keywordKey(entry);
  const same = await env.DB.prepare('SELECT id, text FROM safety_keywords WHERE key = ?').bind(key).first();
  if (same) return fail(409, 'duplicate', `That's already on the list as "${same.text}".`);
  const counts = await countKeywords(env.DB);
  if (entry.kind === 'regex' ? counts.regex >= REGEX_MAX : counts.total - counts.regex >= KEYWORDS_MAX) {
    return fail(409, 'too_many', entry.kind === 'regex' ? `You can have up to ${REGEX_MAX} patterns. Remove one first.` : `You can have up to ${KEYWORDS_MAX} keywords. Remove one first.`);
  }
  const id = `kw_${randomToken(12)}`;
  const name = actorName(session);
  await env.DB.batch([
    keywordInsert(env.DB, { ...entry, id }, lower(session.user_id), name, false, t),
    logChange(env.DB, session, 'keywords', 'keyword_add', id, { cat: entry.cat, kind: entry.kind, mode: entry.mode, level: entry.level, forced: force || undefined }, t),
  ]);
  bumpSafetyConfig(env.DB);
  return keywordList(ctx, { added: id }, 201);
}

function checkKeywordId(raw) {
  if (typeof raw !== 'string' || !KEYWORD_ID_RE.test(raw)) throw bad('bad_id', "That keyword id doesn't look right.");
  return raw;
}

async function readKeyword(db, id) {
  const row = await db.prepare('SELECT id, cat, kind, text, mode, level, unless, plural, enabled, seed, added_by, added_name, created, updated FROM safety_keywords WHERE id = ?').bind(id).first();
  return row ? keywordOut(row) : null;
}

async function editKeyword(ctx, raw) {
  const { env, session, t } = ctx;
  if (!atLeast(ctx.role, 'manager')) return denied('Only safety managers, Shizu and the owner can change keywords.');
  const id = checkKeywordId(raw);
  const body = await readJson(ctx.request, USER_BODY_LIMIT);
  const current = await readKeyword(env.DB, id);
  if (!current) return fail(404, 'not_found', 'That keyword was already removed.');
  if (current.kind === 'regex' && ctx.role !== 'owner') return denied('Only the owner can change patterns.');
  const { entry, force, keys } = readKeywordBody(body, matcherEntry(current));
  if (entry.kind === 'regex' && ctx.role !== 'owner') return denied('Only the owner can add patterns.');
  if (!keys.length) throw bad('empty', 'There is nothing to change.');
  if (keys.some((k) => VALIDATED.has(k))) {
    const problem = keywordProblem(entry, { force, role: ctx.role });
    if (problem) return keywordConflict(problem);
  }
  const key = keywordKey(entry);
  const same = await env.DB.prepare('SELECT id, text FROM safety_keywords WHERE key = ? AND id != ?').bind(key, id).first();
  if (same) return fail(409, 'duplicate', `That's already on the list as "${same.text}".`);
  if (entry.kind === 'regex' && current.kind !== 'regex') {
    const counts = await countKeywords(env.DB);
    if (counts.regex >= REGEX_MAX) return fail(409, 'too_many', `You can have up to ${REGEX_MAX} patterns. Remove one first.`);
  }
  await env.DB.batch([
    env.DB.prepare('UPDATE safety_keywords SET cat = ?, kind = ?, text = ?, key = ?, mode = ?, level = ?, unless = ?, plural = ?, enabled = ?, updated = ? WHERE id = ?')
      .bind(entry.cat, entry.kind, entry.text, key, entry.mode, entry.level, JSON.stringify(entry.unless), entry.plural ? 1 : 0, entry.enabled ? 1 : 0, t, id),
    logChange(env.DB, session, 'keywords', 'keyword_edit', id, { fields: keys, enabled: entry.enabled, level: entry.level, cat: entry.cat, forced: force || undefined }, t),
  ]);
  bumpSafetyConfig(env.DB);
  return keywordList(ctx, { edited: id });
}

async function removeKeyword(ctx, raw) {
  const { env, session, t } = ctx;
  if (!atLeast(ctx.role, 'manager')) return denied('Only safety managers, Shizu and the owner can change keywords.');
  const id = checkKeywordId(raw);
  const current = await readKeyword(env.DB, id);
  if (!current) return keywordList(ctx, { removed: false });
  if (current.kind === 'regex' && ctx.role !== 'owner') return denied('Only the owner can remove patterns.');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM safety_keywords WHERE id = ?').bind(id),
    logChange(env.DB, session, 'keywords', 'keyword_remove', id, { cat: current.cat, kind: current.kind, seed: current.seed || undefined }, t),
  ]);
  bumpSafetyConfig(env.DB);
  return keywordList(ctx, { removed: true });
}

async function testKeywords(ctx) {
  const { env, t } = ctx;
  if (!atLeast(ctx.role, 'manager')) return denied('Only safety managers, Shizu and the owner can test keywords.');
  const body = await readJson(ctx.request, USER_BODY_LIMIT);
  for (const k of Object.keys(body)) if (k !== 'text') throw bad('bad_request', `Unknown field "${k.slice(0, 40)}".`);
  if (typeof body.text !== 'string') throw bad('bad_text', 'Type a message to test.');
  if (body.text.length > TEST_MAX) throw bad('too_long', `Keep test messages under ${TEST_MAX} characters.`);
  await ensureSeeded(env.DB, t);
  const list = (await readKeywords(env.DB)).filter((k) => k.enabled).map(matcherEntry);
  const text = body.text;
  let matches = [];
  try {
    matches = compileKeywords(list).match(text);
  } catch {
    matches = [];
  }
  return json({
    matches: matches.map((m) => ({ id: m.id ?? null, cat: m.cat, level: m.level, term: m.term, start: m.start, end: m.end, text: text.slice(m.start, m.end) })),
    checked: list.length,
  });
}

async function peopleList(ctx, extra = {}, status = 200) {
  const { env, t, request } = ctx;
  const db = env.DB;
  const [people, admins] = await Promise.all([
    db.prepare('SELECT user_id, role, added_by, added_name, created FROM safety_people ORDER BY created ASC, user_id ASC LIMIT ?').bind(PEOPLE_MAX).all(),
    db.prepare('SELECT id, added_at FROM party_admins ORDER BY added_at ASC, id ASC LIMIT 100').all(),
  ]);
  const rows = (people && people.results) || [];
  const adminRows = (admins && admins.results) || [];
  const owner = partyOwnerId(env);
  const lead = safetyLeadId(env);
  const ids = [owner, lead, ...rows.map((r) => r.user_id), ...adminRows.map((r) => r.id)].filter(Boolean);
  const profiles = await namesFor(env, ids, t, clientIp(request));
  return json({
    owner: owner ? personOut(owner, profiles) : null,
    lead: personOut(lead, profiles, 'Shizu'),
    people: rows.map((r) => ({ ...personOut(r.user_id, profiles), role: PEOPLE_ROLES.includes(r.role) ? r.role : 'viewer', added_by: r.added_by, added_name: r.added_name || null, created: Number(r.created) || 0 })),
    party_admins: adminRows.map((r) => personOut(r.id, profiles)),
    max: PEOPLE_MAX,
    role: ctx.role,
    can_manage: atLeast(ctx.role, 'manager'),
    can_add_managers: atLeast(ctx.role, 'lead'),
    ...extra,
  }, status);
}

async function addPerson(ctx) {
  const { env, session, t } = ctx;
  if (!atLeast(ctx.role, 'manager')) return denied('Only safety managers, Shizu and the owner can add people.');
  const body = await readJson(ctx.request, USER_BODY_LIMIT);
  for (const k of Object.keys(body)) if (k !== 'user_id' && k !== 'role') throw bad('bad_request', `Unknown field "${k.slice(0, 40)}".`);
  const id = cleanUserId(body.user_id);
  const role = body.role === undefined ? 'viewer' : body.role;
  if (!PEOPLE_ROLES.includes(role)) throw bad('bad_role', 'Pick viewer, reviewer or manager.');
  if (isPartyOwner(env, id)) return fail(400, 'is_owner', 'The owner can always see everything here.');
  if (id === safetyLeadId(env)) return fail(400, 'is_lead', 'Shizu can always see everything here.');
  if (role === 'manager' && !atLeast(ctx.role, 'lead')) return denied('Only Shizu and the owner can add managers.');
  const existing = await env.DB.prepare('SELECT role FROM safety_people WHERE user_id = ?').bind(id).first();
  if (existing && existing.role === 'manager' && !atLeast(ctx.role, 'lead')) return denied('Only Shizu and the owner can change a manager.');
  if (existing && existing.role === role) return peopleList(ctx, { added: false });
  if (!existing) {
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM safety_people').first();
    if (Number(count && count.n) >= PEOPLE_MAX) return fail(409, 'too_many', `You can add up to ${PEOPLE_MAX} people. Remove someone first.`);
  }
  await env.DB.batch([
    env.DB.prepare('INSERT INTO safety_people (user_id, role, added_by, added_name, created) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET role = excluded.role').bind(id, role, lower(session.user_id), actorName(session), t),
    logChange(env.DB, session, 'people', existing ? 'person_role' : 'person_add', id, { role, from: existing ? existing.role : undefined }, t),
  ]);
  return peopleList(ctx, { added: true }, existing ? 200 : 201);
}

async function removePerson(ctx, raw) {
  const { env, session, t } = ctx;
  if (!atLeast(ctx.role, 'manager')) return denied('Only safety managers, Shizu and the owner can remove people.');
  if (!isUuid(raw)) throw bad('bad_id', "That user id doesn't look right.");
  const id = raw.toLowerCase();
  const existing = await env.DB.prepare('SELECT role FROM safety_people WHERE user_id = ?').bind(id).first();
  if (!existing) return peopleList(ctx, { removed: false });
  if (existing.role === 'manager' && !atLeast(ctx.role, 'lead')) return denied('Only Shizu and the owner can remove a manager.');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM safety_people WHERE user_id = ?').bind(id),
    logChange(env.DB, session, 'people', 'person_remove', id, { role: existing.role }, t),
  ]);
  return peopleList(ctx, { removed: true });
}

async function settingsOut(ctx, extra = {}) {
  const { env } = ctx;
  const lead = safetyLeadId(env);
  const settings = await readSettings(env.DB, lead);
  const [profiles, bot] = await Promise.all([namesFor(env, settings.notify, ctx.t, clientIp(ctx.request)), readState(env.DB, 'bot')]);
  return json({
    bot: flagsBotStatus(bot, ctx.t, ctx.helpers),
    settings: { retention_days: settings.retention_days, digest_minutes: settings.digest_minutes, dm_per_hour: settings.dm_per_hour, notify: settings.notify },
    notify_people: settings.notify.map((id) => personOut(id, profiles, id === lead ? 'Shizu' : null)),
    lead_id: lead,
    owner_id: partyOwnerId(env),
    can_edit: atLeast(ctx.role, 'lead'),
    can_notify: ctx.role === 'owner',
    limits: { retention_days: [7, 365], digest_minutes: [1, 60], dm_per_hour: [1, 30], notify: NOTIFY_MAX },
    ...extra,
  });
}

function rangeInt(body, key, min, max, label) {
  const v = body[key];
  if (!Number.isInteger(v) || v < min || v > max) throw bad('bad_value', `${label} must be a whole number from ${min} to ${max}.`);
  return v;
}

async function patchSettings(ctx) {
  const { env, session, t } = ctx;
  if (!atLeast(ctx.role, 'lead')) return denied('Only Shizu and the owner can change these settings.');
  const body = await readJson(ctx.request, USER_BODY_LIMIT);
  for (const k of Object.keys(body)) if (!SETTINGS_FIELDS.has(k)) throw bad('bad_request', `Unknown field "${k.slice(0, 40)}".`);
  const raw = await readState(env.DB, 'settings');
  const base = isPlainObject(raw) ? raw : {};
  const current = normalizeSettings(base, safetyLeadId(env));
  const next = { ...base };
  const changed = {};
  if ('retention_days' in body) changed.retention_days = next.retention_days = rangeInt(body, 'retention_days', 7, 365, 'Days to keep flags');
  if ('digest_minutes' in body) changed.digest_minutes = next.digest_minutes = rangeInt(body, 'digest_minutes', 1, 60, 'Minutes between DMs');
  if ('dm_per_hour' in body) changed.dm_per_hour = next.dm_per_hour = rangeInt(body, 'dm_per_hour', 1, 30, 'DMs per hour');
  if ('notify' in body) {
    if (!Array.isArray(body.notify)) throw bad('bad_notify', 'Pick who gets the DMs.');
    if (body.notify.length > NOTIFY_MAX) throw bad('too_many', `Up to ${NOTIFY_MAX} people can get the DMs.`);
    for (const v of body.notify) if (!isUuid(v)) throw bad('bad_id', "One of those user ids doesn't look right.");
    const list = cleanIdList(body.notify, NOTIFY_MAX);
    const same = list.length === current.notify.length && list.every((id, i) => id === current.notify[i]);
    if (!same && ctx.role !== 'owner') return denied('Only the owner can change who gets the DMs.');
    next.notify = list;
    changed.notify = list.length;
  }
  if (!Object.keys(changed).length) throw bad('empty', 'There is nothing to change.');
  await env.DB.batch([stateStatement(env.DB, 'settings', next, t), logChange(env.DB, session, 'settings', 'settings_change', null, changed, t)]);
  bumpSafetyConfig(env.DB);
  return settingsOut(ctx, { saved: true });
}

async function getLog(ctx) {
  const { env, url, t, session } = ctx;
  if (!atLeast(ctx.role, 'lead')) return denied('Only Shizu and the owner can see the access log.');
  const params = url.searchParams;
  const area = (params.get('area') || '').trim();
  if (area && !LOG_AREAS.includes(area)) throw bad('bad_area', "That part of the log doesn't exist.");
  const where = [];
  const args = [];
  if (area) {
    where.push('area = ?');
    args.push(area);
  }
  const before = params.get('before');
  if (before) {
    const m = LOG_CURSOR_RE.exec(before);
    if (!m) throw bad('bad_cursor', 'That page of the log does not exist.');
    where.push('(created < ? OR (created = ? AND id < ?))');
    args.push(Number(m[1]), Number(m[1]), m[2]);
  }
  await logView(env, session, 'log', 'log_view', area || null, t);
  const res = await env.DB.prepare(`SELECT id, actor_id, actor_name, area, action, target, detail, created FROM safety_access_log${clause(where)} ORDER BY created DESC, id DESC LIMIT ?`).bind(...args, LOG_PAGE + 1).all();
  const rows = (res && res.results) || [];
  const page = rows.slice(0, LOG_PAGE);
  const last = page[page.length - 1];
  return json({
    entries: page.map((r) => ({
      id: r.id,
      actor: { id: r.actor_id, name: r.actor_name || null },
      area: r.area,
      action: r.action,
      target: r.target || null,
      detail: (() => {
        const d = parseJsonSafe(r.detail, null);
        return isPlainObject(d) ? d : null;
      })(),
      created: Number(r.created) || 0,
    })),
    next: rows.length > LOG_PAGE && last ? `${Number(last.created)}:${last.id}` : null,
    areas: LOG_AREAS,
    filter: { area: area || null },
  });
}

async function getMe(ctx) {
  const { env } = ctx;
  let open = 0;
  try {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM safety_flags WHERE status = 'open'").first();
    open = Number(row && row.n) || 0;
  } catch {}
  return json({ role: ctx.role, helpers: ctx.helpers, lead_id: safetyLeadId(env), owner: partyOwnerId(env), open });
}

export async function safetyRoute(request, env, session, route, url, t) {
  const access = await safetyAccess(env, session.user_id);
  if (!access.role) return noAccess();
  const ctx = { request, env, session, url, t, role: access.role, helpers: access.helpers };
  const method = request.method;
  const read = method === 'GET' || method === 'HEAD';
  const n = route.length;
  const area = route[1];
  if (n === 2 && area === 'me') return read ? getMe(ctx) : nope();
  if (area === 'flags') {
    if (n === 2) return read ? listFlags(ctx) : nope();
    if (n === 3 && route[2] === 'bulk') return method === 'POST' ? bulkFlags(ctx) : nope();
    if (n === 3) {
      if (read) return getFlag(ctx, route[2]);
      if (method === 'PATCH') return patchFlag(ctx, route[2]);
      return nope();
    }
    return notFound();
  }
  if (area === 'keywords') {
    if (n === 2) {
      if (read) return getKeywords(ctx);
      if (method === 'POST') return addKeyword(ctx);
      return nope();
    }
    if (n === 3 && route[2] === 'test') return method === 'POST' ? testKeywords(ctx) : nope();
    if (n === 3) {
      if (method === 'PATCH') return editKeyword(ctx, route[2]);
      if (method === 'DELETE') return removeKeyword(ctx, route[2]);
      return nope();
    }
    return notFound();
  }
  if (area === 'people') {
    if (n === 2) {
      if (read) return peopleList(ctx);
      if (method === 'POST') return addPerson(ctx);
      return nope();
    }
    if (n === 3) return method === 'DELETE' ? removePerson(ctx, route[2]) : nope();
    return notFound();
  }
  if (area === 'settings' && n === 2) {
    if (read) return atLeast(ctx.role, 'manager') ? settingsOut(ctx) : denied('Only safety managers, Shizu and the owner can see these settings.');
    if (method === 'PATCH') return patchSettings(ctx);
    return nope();
  }
  if (area === 'log' && n === 2) return read ? getLog(ctx) : nope();
  return notFound();
}

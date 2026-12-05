import { MINUTE, HOUR, DAY, ID_RE, json, isPlainObject, readJson, sha256Hex } from './util.js';
import { safetyLeadId, readSettings, readHelpersSettings, readKeywords, ensureSeeded, cachedConfig, storeConfig, stateStatement, isUuid, clampInt, matcherEntry, ACCESS_LOG_KEEP } from './safety.js';
import { helperIdList } from './safety-helpers.js';
import { SAFETY_CATS, SAFETY_LEVELS } from '../../engine/safety-match.js';

export const SYNC_LIMIT = 1024 * 1024;
export const SYNC_FLAGS = 50;
export const SYNC_EVENTS = 200;
export const SYNC_ROWS = 2000;
export const SYNC_LAST = 200;
export const SAFETY_CLEANUP_NAMES = Object.freeze(['safetyFlags', 'safetyActivity', 'safetyAccessLog']);
const EVENT_KINDS = new Set(['deleted', 'bulk_deleted', 'edited', 'repeat']);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const CHUNK = 50;

function uuid(v) {
  return isUuid(v) ? v.toLowerCase() : null;
}

function clip(v, max) {
  if (typeof v !== 'string') return null;
  const text = v.split(String.fromCharCode(0)).join('');
  return text.length > max ? text.slice(0, max) : text;
}

function name(v, max) {
  const text = clip(v, max * 2);
  if (!text) return null;
  const clean = text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  const chars = Array.from(clean);
  return chars.length > max ? chars.slice(0, max).join('') : clean;
}

function count(v, max) {
  return Number.isFinite(v) ? Math.min(max, Math.max(0, Math.floor(v))) : 0;
}

export function clampAt(v, t) {
  if (!Number.isFinite(v)) return t;
  return Math.min(t + 5 * MINUTE, Math.max(t - 7 * DAY, Math.floor(v)));
}

function optionalAt(v, t) {
  return Number.isFinite(v) && v > 0 ? clampAt(v, t) : null;
}

function contextLine(l, t) {
  if (!isPlainObject(l)) return null;
  const content = clip(l.content, 300);
  if (content === null) return null;
  return {
    author_id: typeof l.author_id === 'string' && ID_RE.test(l.author_id) ? l.author_id.toLowerCase() : null,
    author_name: name(l.author_name, 64),
    content,
    at: Number.isFinite(l.at) && l.at > 0 ? Math.min(t + 5 * MINUTE, Math.floor(l.at)) : null,
  };
}

function contextList(list, t) {
  return (Array.isArray(list) ? list : []).slice(0, 3).map((l) => contextLine(l, t)).filter(Boolean);
}

export function cleanFlag(f, t) {
  if (!isPlainObject(f)) return null;
  const id = uuid(f.id);
  const serverId = uuid(f.server_id);
  const channelId = uuid(f.channel_id);
  const messageId = uuid(f.message_id);
  if (!id || !serverId || !channelId || !messageId) return null;
  if (!SAFETY_CATS.includes(f.cat) || !SAFETY_LEVELS.includes(f.level)) return null;
  const content = clip(f.content, 4000);
  if (!content) return null;
  const matches = (Array.isArray(f.matches) ? f.matches : []).slice(0, 10).filter((m) => isPlainObject(m)
    && Number.isInteger(m.start) && Number.isInteger(m.end) && m.start >= 0 && m.end > m.start && m.end <= content.length
    && SAFETY_CATS.includes(m.cat) && SAFETY_LEVELS.includes(m.level)).map((m) => ({
    id: typeof m.id === 'string' && m.id.length <= 64 ? m.id : null,
    cat: m.cat,
    level: m.level,
    term: clip(m.term, 60) || '',
    start: m.start,
    end: m.end,
  }));
  const files = (Array.isArray(f.files) ? f.files : []).filter((x) => typeof x === 'string').slice(0, 4).map((x) => name(x, 100)).filter(Boolean);
  const at = clampAt(f.at, t);
  const deletedAt = optionalAt(f.deleted_at, t);
  return {
    id,
    server_id: serverId,
    server_name: name(f.server_name, 100),
    channel_id: channelId,
    channel_name: name(f.channel_name, 100),
    message_id: messageId,
    author_id: typeof f.author_id === 'string' && ID_RE.test(f.author_id) ? f.author_id.toLowerCase() : null,
    author_name: name(f.author_name, 64),
    content,
    files,
    matches,
    cat: f.cat,
    level: f.level,
    at,
    edited_at: f.edited === true ? at : null,
    deleted_at: deletedAt,
    deleted_how: deletedAt ? (f.deleted_how === 'bulk' ? 'bulk' : 'single') : null,
    repeats: count(f.repeats, 10000),
    context: { before: contextList(f.context_before, t), after: contextList(f.context_after, t) },
  };
}

function flagStatements(db, f, t) {
  const stmts = [
    db.prepare("INSERT OR IGNORE INTO safety_flags (id, server_id, server_name, channel_id, channel_name, message_id, author_id, author_name, content, edited_content, edited_at, files, matches, cat, level, context, repeats, deleted_at, deleted_how, status, sent_at, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)")
      .bind(f.id, f.server_id, f.server_name, f.channel_id, f.channel_name, f.message_id, f.author_id, f.author_name, f.content, f.edited_at, JSON.stringify(f.files), JSON.stringify(f.matches), f.cat, f.level, JSON.stringify(f.context), f.repeats, f.deleted_at, f.deleted_how, f.at, t),
  ];
  if (f.deleted_at) {
    stmts.push(db.prepare('UPDATE safety_flags SET deleted_at = COALESCE(deleted_at, ?), deleted_how = COALESCE(deleted_how, ?) WHERE message_id = ?').bind(f.deleted_at, f.deleted_how, f.message_id));
  }
  if (f.repeats) stmts.push(db.prepare('UPDATE safety_flags SET repeats = MAX(repeats, ?) WHERE message_id = ?').bind(f.repeats, f.message_id));
  if (f.context.after.length) {
    stmts.push(db.prepare("UPDATE safety_flags SET context = json_set(context, '$.after', json(?)) WHERE message_id = ? AND json_array_length(context, '$.after') < ?").bind(JSON.stringify(f.context.after), f.message_id, f.context.after.length));
  }
  return stmts;
}

export function cleanEvent(e, t) {
  if (!isPlainObject(e) || !EVENT_KINDS.has(e.kind)) return null;
  const flagId = uuid(e.flag_id);
  const messageId = uuid(e.message_id);
  if (!flagId && !messageId) return null;
  const out = { kind: e.kind, flag_id: flagId || '', message_id: messageId || '', at: clampAt(e.at, t) };
  if (e.kind === 'edited') {
    const content = clip(e.content, 4000);
    if (content === null) return null;
    out.content = content;
  }
  if (e.kind === 'repeat') {
    if (!Number.isFinite(e.count) || e.count < 1) return null;
    out.count = count(e.count, 10000);
  }
  return out;
}

function eventStatement(db, e) {
  const where = 'WHERE id = ? OR message_id = ?';
  if (e.kind === 'deleted' || e.kind === 'bulk_deleted') {
    return db.prepare(`UPDATE safety_flags SET deleted_at = COALESCE(deleted_at, ?), deleted_how = COALESCE(deleted_how, ?) ${where}`).bind(e.at, e.kind === 'bulk_deleted' ? 'bulk' : 'single', e.flag_id, e.message_id);
  }
  if (e.kind === 'edited') {
    return db.prepare(`UPDATE safety_flags SET edited_content = ?, edited_at = ? ${where}`).bind(e.content, e.at, e.flag_id, e.message_id);
  }
  return db.prepare(`UPDATE safety_flags SET repeats = MAX(repeats, ?) ${where}`).bind(e.count, e.flag_id, e.message_id);
}

export function cleanStatus(s, t) {
  if (!isPlainObject(s)) return null;
  const time = (v) => (Number.isFinite(v) && v > 0 ? Math.min(t + 5 * MINUTE, Math.floor(v)) : null);
  const dm = isPlainObject(s.dm) ? { ok: s.dm.ok === true, last_ok_at: time(s.dm.last_ok_at), failing_since: time(s.dm.failing_since), error: name(s.dm.error, 200) } : null;
  const summary = isPlainObject(s.summary) ? { last_day: typeof s.summary.last_day === 'string' && DAY_RE.test(s.summary.last_day) ? s.summary.last_day : null, ok: s.summary.ok === true, error: name(s.summary.error, 200) } : null;
  const hq = isPlainObject(s.hq) ? { id: uuid(s.hq.id), name: name(s.hq.name, 100), found: s.hq.found === true } : null;
  return {
    version: name(s.version, 40),
    servers: count(s.servers, 1e7),
    outbox: count(s.outbox, 1e7),
    dropped: count(s.dropped, 1e9),
    overflow: count(s.overflow, 1e9),
    dm,
    summary,
    hq,
    at: t,
  };
}

function activityRow(r, t) {
  if (!isPlainObject(r)) return null;
  const userId = uuid(r.user_id);
  if (!userId || !Number.isInteger(r.hour)) return null;
  const minHour = Math.floor((t - 92 * DAY) / HOUR);
  const maxHour = Math.floor((t + HOUR) / HOUR);
  if (r.hour < minHour || r.hour > maxHour) return null;
  if (!Number.isFinite(r.messages) || r.messages < 0 || !Number.isFinite(r.voice_seconds) || r.voice_seconds < 0) return null;
  return { user_id: userId, hour: r.hour, messages: count(r.messages, 1e6), voice_seconds: count(r.voice_seconds, 3600) };
}

function lastRow(l, t) {
  if (!isPlainObject(l)) return null;
  const userId = uuid(l.user_id);
  if (!userId) return null;
  const at = (v) => (Number.isFinite(v) && v > 0 ? Math.min(t + 5 * MINUTE, Math.floor(v)) : null);
  return { user_id: userId, message_at: at(l.message_at), voice_at: at(l.voice_at), name: name(l.name, 64) };
}

export async function buildSafetyConfig(env, t) {
  const db = env.DB;
  const hit = cachedConfig(db, t);
  if (hit) return hit;
  await ensureSeeded(db, t);
  const lead = safetyLeadId(env);
  const [keywords, settings, helpers, ids] = await Promise.all([readKeywords(db), readSettings(db, lead), readHelpersSettings(db, lead), helperIdList(db)]);
  const body = {
    keywords: keywords.filter((k) => k.enabled).map((k) => {
      const e = matcherEntry(k);
      return { id: e.id, cat: e.cat, kind: e.kind, text: e.text, mode: e.mode, level: e.level, unless: e.unless, plural: e.plural };
    }),
    settings: { digest_minutes: settings.digest_minutes, dm_per_hour: settings.dm_per_hour, notify: settings.notify },
    helpers: { hq: helpers.hq, ids: helpers.hq ? ids : [], time: helpers.time, tz: helpers.tz || 'UTC', inactive_days: helpers.inactive_days, notify: helpers.notify },
  };
  const v = (await sha256Hex(JSON.stringify(body))).slice(0, 16);
  const config = { v, ...body };
  storeConfig(db, t, config);
  return config;
}

async function runChunks(db, stmts) {
  for (let i = 0; i < stmts.length; i += CHUNK) await db.batch(stmts.slice(i, i + CHUNK));
}

export async function postSafetySync(request, env, t) {
  const body = await readJson(request, SYNC_LIMIT);
  const db = env.DB;
  let ignored = 0;
  const stmts = [];
  const ackFlags = [];
  const rawFlags = Array.isArray(body.flags) ? body.flags : [];
  for (const raw of rawFlags.slice(0, SYNC_FLAGS)) {
    const f = cleanFlag(raw, t);
    if (!f) {
      ignored += 1;
      const id = isPlainObject(raw) ? uuid(raw.id) : null;
      if (id) ackFlags.push(id);
      continue;
    }
    stmts.push(...flagStatements(db, f, t));
    ackFlags.push(f.id);
  }
  const rawEvents = Array.isArray(body.events) ? body.events.slice(0, SYNC_EVENTS) : [];
  for (const raw of rawEvents) {
    const e = cleanEvent(raw, t);
    if (!e) {
      ignored += 1;
      continue;
    }
    stmts.push(eventStatement(db, e));
  }
  let rowsAcked = 0;
  const act = isPlainObject(body.activity) ? body.activity : null;
  if (act) {
    const rows = Array.isArray(act.rows) ? act.rows.slice(0, SYNC_ROWS) : [];
    const last = Array.isArray(act.last) ? act.last.slice(0, SYNC_LAST) : [];
    rowsAcked = rows.length;
    const lead = safetyLeadId(env);
    const helpers = await readHelpersSettings(db, lead);
    const sid = uuid(act.server_id);
    const okServer = Boolean(sid && helpers.hq && sid === helpers.hq);
    const ids = okServer ? new Set(await helperIdList(db)) : new Set();
    for (const raw of rows) {
      const r = okServer ? activityRow(raw, t) : null;
      if (!r || !ids.has(r.user_id)) {
        ignored += 1;
        continue;
      }
      stmts.push(db
        .prepare('INSERT INTO safety_activity (server_id, user_id, hour, messages, voice_seconds) VALUES (?, ?, ?, ?, ?) ON CONFLICT (server_id, user_id, hour) DO UPDATE SET messages = excluded.messages, voice_seconds = excluded.voice_seconds')
        .bind(sid, r.user_id, r.hour, r.messages, r.voice_seconds));
    }
    for (const raw of last) {
      const l = okServer ? lastRow(raw, t) : null;
      if (!l || !ids.has(l.user_id)) {
        ignored += 1;
        continue;
      }
      stmts.push(db
        .prepare('UPDATE safety_helpers SET last_message_at = CASE WHEN ? IS NULL THEN last_message_at WHEN last_message_at IS NULL OR last_message_at < ? THEN ? ELSE last_message_at END, last_voice_at = CASE WHEN ? IS NULL THEN last_voice_at WHEN last_voice_at IS NULL OR last_voice_at < ? THEN ? ELSE last_voice_at END, name = COALESCE(?, name), updated = ? WHERE user_id = ?')
        .bind(l.message_at, l.message_at, l.message_at, l.voice_at, l.voice_at, l.voice_at, l.name, t, l.user_id));
    }
  }
  const status = cleanStatus(body.status, t);
  if (status) stmts.push(stateStatement(db, 'bot', status, t));
  await runChunks(db, stmts);
  const config = await buildSafetyConfig(env, t);
  const v = typeof body.v === 'string' ? body.v.slice(0, 40) : '';
  return json({
    ok: true,
    acked: { flags: ackFlags, events: rawEvents.length, rows: rowsAcked },
    ignored,
    ...(v !== config.v ? { config } : {}),
  });
}

export function safetyCleanupStatements(db, t, settings = {}, helpers = {}) {
  const keep = clampInt(settings && settings.retention_days, 7, 365, 90) * DAY;
  const activityDays = clampInt(helpers && helpers.activity_days, 7, 365, 90);
  return [
    db.prepare('DELETE FROM safety_flags WHERE created < ?').bind(t - keep),
    db.prepare('DELETE FROM safety_activity WHERE hour < ?').bind(Math.floor((t - activityDays * DAY) / HOUR)),
    db.prepare('DELETE FROM safety_access_log WHERE created < ?').bind(t - ACCESS_LOG_KEEP),
  ];
}

export async function safetyCleanup(db, t) {
  const [settings, helpers] = await Promise.all([readSettings(db), readHelpersSettings(db)]);
  const results = await db.batch(safetyCleanupStatements(db, t, settings, helpers));
  const removed = {};
  SAFETY_CLEANUP_NAMES.forEach((key, i) => {
    removed[key] = Number((results[i] && results[i].meta && results[i].meta.changes) || 0);
  });
  return removed;
}

import { HOUR, DAY, USER_BODY_LIMIT, HttpError, json, fail, readJson, isPlainObject, clientIp } from './util.js';
import { isPartyOwner, partyOwnerId } from './party.js';
import { cleanText } from './profiles.js';
import { actorName, personName } from './party-mod.js';
import { safetyAccess, safetyLeadId, readState, stateStatement, normalizeHelpers, readHelpersSettings, bumpSafetyConfig, logChange, logView, namesFor, cleanUserId, cleanIdList, isUuid, validTimeZone, botStatus, NO_ACCESS, PRESENCE_NOTE, TIME_RE, NOTIFY_MAX } from './safety.js';

export const HELPERS_MAX = 200;
export const HELPER_RANGES = Object.freeze([7, 30]);
const HELPER_FIELDS = new Set(['user_id', 'also_reviewer']);
const SETTINGS_FIELDS = new Set(['hq', 'hq_name', 'time', 'tz', 'inactive_days', 'notify']);
const formatters = new Map();

const lower = (v) => String(v ?? '').toLowerCase();

function bad(code, message) {
  return new HttpError(400, code, message);
}

function nope() {
  return fail(405, 'method_not_allowed', 'That action is not allowed here.');
}

function formatter(tz) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
    formatters.set(tz, f);
  }
  return f;
}

export function localParts(ms, tz) {
  const parts = formatter(tz).formatToParts(new Date(ms));
  const get = (type) => (parts.find((p) => p.type === type) || {}).value || '0';
  return { day: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) % 24 };
}

export function dayKeys(t, tz, days) {
  const today = localParts(t, tz).day;
  const [y, m, d] = today.split('-').map(Number);
  const out = [];
  for (let i = days - 1; i >= 0; i--) out.push(new Date(Date.UTC(y, m - 1, d - i)).toISOString().slice(0, 10));
  return out;
}

export function foldActivity(rows, { t, tz, days }) {
  const keys = dayKeys(t, tz, days);
  const index = new Map(keys.map((k, i) => [k, i]));
  const cache = new Map();
  const per = new Map();
  const lastHour = new Map();
  for (const r of rows) {
    const hour = Number(r.hour);
    if (!Number.isInteger(hour)) continue;
    const uid = lower(r.user_id);
    const messages = Math.max(0, Number(r.messages) || 0);
    const voice = Math.max(0, Number(r.voice_seconds) || 0);
    if (messages || voice) lastHour.set(uid, Math.max(lastHour.get(uid) ?? -Infinity, hour));
    let local = cache.get(hour);
    if (!local) {
      local = localParts(hour * HOUR, tz);
      cache.set(hour, local);
    }
    const i = index.get(local.day);
    if (i === undefined) continue;
    let p = per.get(uid);
    if (!p) {
      p = { daily: keys.map((day) => ({ day, messages: 0, voice_seconds: 0 })), hours: new Array(24).fill(0), voiceHours: new Array(24).fill(0) };
      per.set(uid, p);
    }
    p.daily[i].messages += messages;
    p.daily[i].voice_seconds += voice;
    p.hours[local.hour] += messages;
    p.voiceHours[local.hour] += voice;
  }
  return { keys, per, lastHour };
}

function emptyFold(keys) {
  return { daily: keys.map((day) => ({ day, messages: 0, voice_seconds: 0 })), hours: new Array(24).fill(0), voiceHours: new Array(24).fill(0) };
}

export function helperSummary(row, fold, { t, inactiveDays, keys, profile }) {
  const uid = lower(row.user_id);
  const p = fold.per.get(uid) || emptyFold(keys);
  const seenHour = fold.lastHour.get(uid);
  const fromRows = Number.isFinite(seenHour) ? Math.min(t, seenHour * HOUR) : 0;
  const lastMessage = Number(row.last_message_at) || 0;
  const lastVoice = Number(row.last_voice_at) || 0;
  const last = Math.max(lastMessage, lastVoice, fromRows);
  const never = !last;
  const since = never ? null : Math.max(0, Math.floor((t - last) / DAY));
  const added = Number(row.created) || t;
  const inactive = never ? t - added >= inactiveDays * DAY : t - last >= inactiveDays * DAY;
  const daily = p.daily.map((d) => ({ day: d.day, messages: d.messages, voice_minutes: Math.round(d.voice_seconds / 60) }));
  const messages = daily.reduce((s, d) => s + d.messages, 0);
  const voiceSeconds = p.daily.reduce((s, d) => s + d.voice_seconds, 0);
  return {
    id: uid,
    name: (profile && (profile.display_name || profile.username)) || row.name || null,
    username: (profile && profile.username) || null,
    avatar: (profile && profile.avatar) || null,
    last_message_at: lastMessage || null,
    last_voice_at: lastVoice || null,
    last_active_at: last || null,
    days_since: since,
    never_seen: never,
    inactive,
    added_at: added,
    totals: { messages, voice_minutes: Math.round(voiceSeconds / 60) },
    daily,
    hours: p.hours,
    voice_hours: p.voiceHours.map((s) => Math.round(s / 60)),
  };
}

async function helperRows(db) {
  const res = await db.prepare('SELECT user_id, name, last_message_at, last_voice_at, added_by, added_name, created, updated FROM safety_helpers ORDER BY created ASC, user_id ASC LIMIT ?').bind(HELPERS_MAX).all();
  return (res && res.results) || [];
}

export async function helperIdList(db) {
  const res = await db.prepare('SELECT user_id FROM safety_helpers ORDER BY created ASC, user_id ASC LIMIT ?').bind(HELPERS_MAX).all();
  return ((res && res.results) || []).map((r) => lower(r.user_id));
}

function parseDays(raw) {
  const n = Number(raw || 7);
  if (!HELPER_RANGES.includes(n)) throw bad('bad_days', 'Show the last 7 or 30 days.');
  return n;
}

async function helpersView(ctx) {
  const { env, url, t, request, session } = ctx;
  const days = parseDays(url.searchParams.get('days'));
  const lead = safetyLeadId(env);
  const settings = await readHelpersSettings(env.DB, lead);
  const tz = settings.tz || 'UTC';
  const rows = await helperRows(env.DB);
  let activity = [];
  if (settings.hq) {
    const from = Math.floor((t - (days + 2) * DAY) / HOUR);
    const res = await env.DB.prepare('SELECT user_id, hour, messages, voice_seconds FROM safety_activity WHERE server_id = ? AND hour >= ?').bind(settings.hq, from).all();
    activity = (res && res.results) || [];
  }
  const fold = foldActivity(activity, { t, tz, days });
  const profiles = await namesFor(env, [...rows.map((r) => r.user_id), ...settings.notify], t, clientIp(request));
  const helpers = rows.map((r) => helperSummary(r, fold, { t, inactiveDays: settings.inactive_days, keys: fold.keys, profile: profiles.get(lower(r.user_id)) }));
  const bot = botStatus(await readState(env.DB, 'bot'), t);
  const botHq = bot && isPlainObject(bot.hq) && bot.hq.id === settings.hq ? bot.hq : null;
  await logView(env, session, 'helpers', 'helpers_view', String(days), t);
  return json({
    hq: settings.hq ? { id: settings.hq, name: (botHq && botHq.name) || settings.hq_name || null, found: botHq ? botHq.found === true : null } : null,
    tz,
    tz_set: Boolean(settings.tz),
    time: settings.time,
    inactive_days: settings.inactive_days,
    notify: settings.notify.map((id) => {
      const p = profiles.get(id);
      return { id, name: (p && (p.display_name || p.username)) || (id === lead ? 'Shizu' : null) };
    }),
    days,
    range: fold.keys,
    bot,
    summary: bot && isPlainObject(bot.summary) ? bot.summary : null,
    presence_note: PRESENCE_NOTE,
    helpers,
    max: HELPERS_MAX,
    lead_id: lead,
    owner_id: partyOwnerId(env),
    role: ctx.role,
  });
}

async function patchHelperSettings(ctx) {
  const { env, session, t } = ctx;
  const body = await readJson(ctx.request, USER_BODY_LIMIT);
  for (const k of Object.keys(body)) if (!SETTINGS_FIELDS.has(k)) throw bad('bad_request', `Unknown field "${k.slice(0, 40)}".`);
  const lead = safetyLeadId(env);
  const raw = await readState(env.DB, 'helpers');
  const base = isPlainObject(raw) ? raw : {};
  const current = normalizeHelpers(base, lead);
  const next = { ...base };
  const changed = {};
  if ('hq' in body) {
    if (body.hq === null || body.hq === '') {
      next.hq = null;
      next.hq_name = null;
    } else {
      if (!isUuid(body.hq)) throw bad('bad_id', "That server id doesn't look right.");
      next.hq = body.hq.toLowerCase();
      if (next.hq !== current.hq) next.hq_name = null;
    }
    changed.hq = next.hq;
  }
  if ('hq_name' in body) {
    if (body.hq_name !== null && typeof body.hq_name !== 'string') throw bad('bad_name', 'The server name must be text.');
    next.hq_name = cleanText(body.hq_name, 100);
  }
  if ('time' in body) {
    if (typeof body.time !== 'string' || !TIME_RE.test(body.time)) throw bad('bad_time', 'Pick a time like 09:00.');
    changed.time = next.time = body.time;
  }
  if ('tz' in body) {
    if (body.tz === null || body.tz === '') next.tz = null;
    else if (!validTimeZone(body.tz)) throw bad('bad_tz', "That time zone isn't one we know.");
    else next.tz = body.tz;
    changed.tz = next.tz;
  }
  if ('inactive_days' in body) {
    const v = body.inactive_days;
    if (!Number.isInteger(v) || v < 1 || v > 60) throw bad('bad_value', 'Inactive after must be a whole number of days from 1 to 60.');
    changed.inactive_days = next.inactive_days = v;
  }
  if ('notify' in body) {
    if (!Array.isArray(body.notify)) throw bad('bad_notify', 'Pick who gets the daily summary.');
    if (body.notify.length > NOTIFY_MAX) throw bad('too_many', `Up to ${NOTIFY_MAX} people can get the daily summary.`);
    for (const v of body.notify) if (!isUuid(v)) throw bad('bad_id', "One of those user ids doesn't look right.");
    const list = cleanIdList(body.notify, NOTIFY_MAX);
    const addsOwner = list.some((id) => isPartyOwner(env, id)) && !current.notify.some((id) => isPartyOwner(env, id));
    if (addsOwner && ctx.role !== 'owner') return fail(403, 'not_allowed', 'Only the owner can send the summary to the owner.');
    next.notify = list;
    changed.notify = list.length;
  }
  if (!Object.keys(changed).length && !('hq_name' in body)) throw bad('empty', 'There is nothing to change.');
  await env.DB.batch([stateStatement(env.DB, 'helpers', next, t), logChange(env.DB, session, 'helpers', 'helpers_settings', null, changed, t)]);
  bumpSafetyConfig(env.DB);
  return json({ ok: true, settings: normalizeHelpers(next, lead) });
}

async function addHelper(ctx) {
  const { env, session, t } = ctx;
  const body = await readJson(ctx.request, USER_BODY_LIMIT);
  for (const k of Object.keys(body)) if (!HELPER_FIELDS.has(k)) throw bad('bad_request', `Unknown field "${k.slice(0, 40)}".`);
  const id = cleanUserId(body.user_id);
  if (body.also_reviewer !== undefined && typeof body.also_reviewer !== 'boolean') throw bad('bad_request', '"also_reviewer" must be true or false.');
  const existing = await env.DB.prepare('SELECT user_id FROM safety_helpers WHERE user_id = ?').bind(id).first();
  const stmts = [];
  if (!existing) {
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM safety_helpers').first();
    if (Number(count && count.n) >= HELPERS_MAX) return fail(409, 'too_many', `You can watch up to ${HELPERS_MAX} helpers. Remove someone first.`);
    const name = await personName(env.DB, id).catch(() => null);
    stmts.push(env.DB.prepare('INSERT INTO safety_helpers (user_id, name, last_message_at, last_voice_at, added_by, added_name, created, updated) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?) ON CONFLICT (user_id) DO NOTHING').bind(id, name, lower(session.user_id), actorName(session), t, t));
  }
  let reviewer = false;
  if (body.also_reviewer === true && !isPartyOwner(env, id) && id !== safetyLeadId(env)) {
    reviewer = true;
    stmts.push(env.DB.prepare("INSERT INTO safety_people (user_id, role, added_by, added_name, created) VALUES (?, 'reviewer', ?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET role = CASE WHEN safety_people.role = 'viewer' THEN 'reviewer' ELSE safety_people.role END").bind(id, lower(session.user_id), actorName(session), t));
  }
  if (!stmts.length) return json({ ok: true, added: false, reviewer: false });
  stmts.push(logChange(env.DB, session, 'helpers', existing ? 'helper_reviewer' : 'helper_add', id, { reviewer: reviewer || undefined }, t));
  await env.DB.batch(stmts);
  bumpSafetyConfig(env.DB);
  return json({ ok: true, added: !existing, reviewer }, existing ? 200 : 201);
}

async function removeHelper(ctx, raw) {
  const { env, session, t } = ctx;
  if (!isUuid(raw)) throw bad('bad_id', "That user id doesn't look right.");
  const id = raw.toLowerCase();
  const existing = await env.DB.prepare('SELECT user_id FROM safety_helpers WHERE user_id = ?').bind(id).first();
  if (!existing) return json({ ok: true, removed: false });
  await env.DB.batch([
    env.DB.prepare('DELETE FROM safety_helpers WHERE user_id = ?').bind(id),
    env.DB.prepare('DELETE FROM safety_activity WHERE user_id = ?').bind(id),
    logChange(env.DB, session, 'helpers', 'helper_remove', id, null, t),
  ]);
  bumpSafetyConfig(env.DB);
  return json({ ok: true, removed: true });
}

export async function safetyHelpersRoute(request, env, session, route, url, t) {
  const access = await safetyAccess(env, session.user_id);
  if (!access.helpers) return fail(403, 'no_access', NO_ACCESS);
  const ctx = { request, env, session, url, t, role: access.role };
  const method = request.method;
  const read = method === 'GET' || method === 'HEAD';
  const n = route.length;
  if (n === 2) {
    if (read) return helpersView(ctx);
    if (method === 'POST') return addHelper(ctx);
    return nope();
  }
  if (n === 3 && route[2] === 'settings') return method === 'PATCH' ? patchHelperSettings(ctx) : nope();
  if (n === 3) return method === 'DELETE' ? removeHelper(ctx, route[2]) : nope();
  return fail(404, 'not_found', "That page of the dashboard doesn't exist.");
}

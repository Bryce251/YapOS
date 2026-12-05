import crypto from 'node:crypto';
import { defineApp } from '../engine/apps.js';
import { createMessageCache, authorOf, attachmentNames } from '../engine/message-cache.js';
import { compileKeywords, maskTerm, primaryCat, signatureOf, LIMITS as MATCH_LIMITS } from '../engine/safety-match.js';
import { defaultKeywords } from '../engine/safety-seeds.js';
import { workerClient } from '../engine/worker-post.js';
import { partsAt, zonedTime, isTimeZone } from '../engine/scheduler.js';
import { VERSION } from '../engine/config.js';
import { clip } from '../engine/parse.js';

const ID = 'safety';
const NS = 'safety';
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const SAFETY_LEAD_ID = 'f1e42d68-12a0-43b0-956d-ed5b9f8fb9f2';
export const SYNC_PATH = '/bot/safety/sync';

export const SAFETY_LIMITS = Object.freeze({
  outboxMax: 500,
  outboxMs: 7 * DAY,
  eventsMax: 1000,
  flaggedMax: 5000,
  flaggedMs: 3 * DAY,
  pendingMax: 50,
  readyMs: 30_000,
  repeatMs: 10 * MIN,
  authorPerHour: 10,
  globalPerHour: 200,
  hoursKeepMs: 35 * DAY,
  sessionMaxMs: 12 * HOUR,
  tickMs: MIN,
  heartbeatMs: 5 * MIN,
  flushAt: 20,
  flagsPerSync: 50,
  eventsPerSync: 200,
  rowsPerSync: 2000,
  lastPerSync: 200,
  syncBytes: 900_000,
  syncRounds: 5,
  unackedTries: 5,
  contextLines: 3,
  contextChars: 300,
  afterMs: 5 * MIN,
  backoffMaxMs: 15 * MIN,
  refusedMs: 6 * HOUR,
  retryMs: 15 * MIN,
  digestLines: 8,
  summaryLines: 20,
  helpersMax: 200,
  notifyMax: 5,
  saveEveryMs: 30_000,
  lookupMs: 3000,
});

const L = SAFETY_LIMITS;
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const LEVEL_RANK = { high: 0, normal: 1, low: 2 };
const CAT_LABEL = { slur: '🔴 Slur', sexual: '🟠 Sexual', custom: '🔵 Custom' };
const REFUSED_TEXT = "Yapin' refused the DM (DMs may be off).";
const DAY_FMT = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'short', day: 'numeric' });

export const HELP_NOTE = "🛡️ YapOS checks messages in every server it's in for slurs and sexual content (swearing is fine). Matches, with a few nearby messages for context, go to the YapOS safety team for review. Nothing is deleted automatically and other messages aren't stored. **/help safety** has more.";

const states = new WeakMap();

const clock = (engine) => {
  const t = engine?.scheduler?.now?.();
  return Number.isFinite(t) ? t : Date.now();
};

const noPing = (text) => String(text ?? '').replace(/@(?!​)/g, '@​');
const plainObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const validId = (v) => typeof v === 'string' && ID_RE.test(v);
const clampInt = (v, lo, hi, fallback) => {
  const n = Number(v);
  return Number.isInteger(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};
const idList = (v, max) => (Array.isArray(v) ? [...new Set(v.filter(validId))].slice(0, max) : null);
const nameOf = (v, max = 100) => (typeof v === 'string' && v.trim() ? clip(v.replace(/\s+/g, ' ').trim(), max) : null);

function dashboardBase(engine) {
  const raw = String(engine.config?.dashboardUrl || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return null;
    return u.origin;
  } catch {
    return null;
  }
}

function hashOf(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

const byteSize = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8');

function within(promise, ms, fallback = null) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
    timer.unref?.();
  });
  return Promise.race([Promise.resolve(promise).catch(() => fallback), late]).finally(() => clearTimeout(timer));
}

function defaultConfig() {
  return {
    v: '',
    keywords: defaultKeywords(),
    settings: { digest_minutes: 5, dm_per_hour: 6, notify: [] },
    helpers: { hq: null, ids: [], time: '09:00', tz: 'UTC', inactive_days: 3, notify: [SAFETY_LEAD_ID] },
    fetchedAt: null,
  };
}

export function cleanConfig(raw) {
  const base = defaultConfig();
  if (!plainObj(raw)) return base;
  const set = plainObj(raw.settings) ? raw.settings : {};
  const hlp = plainObj(raw.helpers) ? raw.helpers : {};
  const time = typeof hlp.time === 'string' && TIME_RE.test(hlp.time.trim()) ? hlp.time.trim().padStart(5, '0') : '09:00';
  return {
    v: typeof raw.v === 'string' ? raw.v.slice(0, 64) : '',
    keywords: Array.isArray(raw.keywords) ? raw.keywords.filter(plainObj).slice(0, MATCH_LIMITS.keywordsMax + MATCH_LIMITS.regexMax) : base.keywords,
    settings: {
      digest_minutes: clampInt(set.digest_minutes, 1, 60, 5),
      dm_per_hour: clampInt(set.dm_per_hour, 1, 30, 6),
      notify: idList(set.notify, L.notifyMax) ?? [],
    },
    helpers: {
      hq: validId(hlp.hq) ? hlp.hq : null,
      ids: idList(hlp.ids, L.helpersMax) ?? [],
      time,
      tz: typeof hlp.tz === 'string' && isTimeZone(hlp.tz) ? hlp.tz : 'UTC',
      inactive_days: clampInt(hlp.inactive_days, 1, 60, 3),
      notify: idList(hlp.notify, L.notifyMax) ?? [SAFETY_LEAD_ID],
    },
    fetchedAt: Number.isFinite(raw.fetchedAt) ? raw.fetchedAt : null,
  };
}

function cleanDigest(raw) {
  const d = plainObj(raw) ? raw : {};
  return {
    pending: Array.isArray(d.pending) ? d.pending.filter(plainObj).slice(-L.pendingMax) : [],
    more: clampInt(d.more, 0, 1e9, 0),
    sentAt: Array.isArray(d.sentAt) ? d.sentAt.filter(Number.isFinite) : [],
    failing: plainObj(d.failing) ? d.failing : {},
    lastError: typeof d.lastError === 'string' ? d.lastError : null,
    lastOkAt: Number.isFinite(d.lastOkAt) ? d.lastOkAt : null,
    failingSince: Number.isFinite(d.failingSince) ? d.failingSince : null,
  };
}

function loadHelpers(s, raw) {
  const d = plainObj(raw) ? raw : {};
  for (const [uid, hours] of Object.entries(plainObj(d.hours) ? d.hours : {})) {
    if (!validId(uid) || !plainObj(hours)) continue;
    const m = new Map();
    for (const [h, v] of Object.entries(hours)) {
      const hour = Number(h);
      if (Number.isInteger(hour) && Array.isArray(v)) m.set(hour, [clampInt(v[0], 0, 1e9, 0), clampInt(v[1], 0, 3600, 0)]);
    }
    if (m.size) s.hours.set(uid, m);
  }
  for (const [uid, l] of Object.entries(plainObj(d.last) ? d.last : {})) {
    if (validId(uid) && plainObj(l)) s.last.set(uid, { m: Number.isFinite(l.m) ? l.m : null, v: Number.isFinite(l.v) ? l.v : null, name: nameOf(l.name, 64) });
  }
  for (const k of Array.isArray(d.dirty) ? d.dirty : []) if (typeof k === 'string') s.dirty.add(k);
  for (const k of Array.isArray(d.lastDirty) ? d.lastDirty : []) if (validId(k)) s.lastDirty.add(k);
  s.summary = {
    lastDay: typeof d.lastSummaryDay === 'string' ? d.lastSummaryDay : null,
    lastInactive: Array.isArray(d.lastInactive) ? d.lastInactive.filter(validId) : [],
    ok: d.summaryOk === false ? false : d.summaryOk === true ? true : null,
    error: typeof d.summaryError === 'string' ? d.summaryError : null,
    lastOkAt: Number.isFinite(d.summaryOkAt) ? d.summaryOkAt : null,
  };
}

function state(engine) {
  let s = states.get(engine);
  if (s) return s;
  const store = engine.store;
  const config = cleanConfig(store.get(NS, 'config', null));
  const out = store.get(NS, 'outbox', null);
  s = {
    engine,
    fetch: null,
    client: workerClient(engine),
    config,
    matcher: compileKeywords(config.keywords),
    ring: createMessageCache({ maxMessages: 6000, perChannel: 6, ttlMs: 15 * MIN, maxText: L.contextChars, maxChars: 1_500_000, now: () => clock(engine) }),
    outbox: Array.isArray(out?.items) ? out.items.filter(plainObj).slice(-L.outboxMax) : [],
    dropped: clampInt(out?.dropped, 0, 1e9, 0),
    overflow: clampInt(out?.overflow, 0, 1e9, 0),
    events: (store.get(NS, 'events', []) || []).filter(plainObj).slice(-L.eventsMax),
    flagged: new Map(Object.entries(store.get(NS, 'flagged', {}) || {}).filter(([k, v]) => typeof k === 'string' && plainObj(v))),
    digest: cleanDigest(store.get(NS, 'digest', null)),
    hours: new Map(),
    last: new Map(),
    open: new Map(),
    dirty: new Set(),
    lastDirty: new Set(),
    summary: null,
    helperSet: new Set(config.helpers.ids),
    seenIds: new Set(),
    authors: new Map(),
    sigs: new Map(),
    hourFlags: [],
    names: new Map(),
    sync: { busy: null, lastAt: -Infinity, nextTryAt: 0, failures: 0, lastError: null, lastOkAt: null },
    helpersDirty: false,
    helpersSavedAt: clock(engine),
    hqSeen: false,
    tickArmed: null,
  };
  for (const item of s.outbox) item.inflight = false;
  loadHelpers(s, store.get(NS, 'helpers', null));
  for (const [mid, f] of s.flagged) {
    if (f.rep || !f.sig) continue;
    s.sigs.set(`${f.sid}:${f.authorId || '?'}:${f.sig}`, { flagId: f.flagId, at: f.at, messageId: mid, count: clampInt(f.count, 0, 10000, 0) });
  }
  states.set(engine, s);
  return s;
}

function saveOutbox(s) {
  s.engine.store.set(NS, 'outbox', { items: s.outbox.map(({ inflight, ...rest }) => rest), dropped: s.dropped, overflow: s.overflow });
}
const saveEvents = (s) => s.engine.store.set(NS, 'events', s.events);
const saveFlagged = (s) => s.engine.store.set(NS, 'flagged', Object.fromEntries(s.flagged));
const saveDigest = (s) => s.engine.store.set(NS, 'digest', s.digest);
const saveConfig = (s) => s.engine.store.set(NS, 'config', s.config);

function saveHelpers(s) {
  const hours = {};
  for (const [uid, m] of s.hours) hours[uid] = Object.fromEntries(m);
  const last = Object.fromEntries(s.last);
  const open = Object.fromEntries(s.open);
  s.engine.store.set(NS, 'helpers', {
    hours, last, open, dirty: [...s.dirty], lastDirty: [...s.lastDirty],
    lastSummaryDay: s.summary.lastDay, lastInactive: s.summary.lastInactive,
    summaryOk: s.summary.ok, summaryError: s.summary.error, summaryOkAt: s.summary.lastOkAt,
  });
  s.helpersDirty = false;
  s.helpersSavedAt = clock(s.engine);
}

function maybeSaveHelpers(s) {
  if (s.helpersDirty && clock(s.engine) - s.helpersSavedAt >= L.saveEveryMs) saveHelpers(s);
}

function flushAll(s) {
  saveOutbox(s);
  saveEvents(s);
  saveFlagged(s);
  saveDigest(s);
  saveHelpers(s);
}

function msgTime(ev, t) {
  const at = Date.parse(ev?.created_at ?? '');
  return Number.isFinite(at) && at >= t - L.outboxMs && at <= t + 5 * MIN ? at : t;
}

function ctxLine(e) {
  const at = Date.parse(e.createdAt ?? '');
  return { author_id: e.authorId ?? null, author_name: nameOf(e.authorName, 64), content: clip(e.content || '', L.contextChars), at: Number.isFinite(at) ? at : e.cachedAt };
}

function highestLevel(hits) {
  let best = 'low';
  for (const h of hits) if (LEVEL_RANK[h.level] < LEVEL_RANK[best]) best = h.level;
  return best;
}

function snippetOf(text, hits) {
  const first = hits[0];
  const from = Math.max(0, (first?.start ?? 0) - 40);
  const body = text.slice(from, from + 116).replace(/[|`]/g, '').replace(/\s+/g, ' ').trim();
  return noPing(`${from > 0 ? '…' : ''}${body}${from + 116 < text.length ? '…' : ''}`);
}

function lineName(v, fallback) {
  const n = typeof v === 'string' ? v.replace(/[|`]/g, '').replace(/\s+/g, ' ').trim() : '';
  return noPing(clip(n || fallback, 40));
}

async function serverNameOf(s, sid) {
  const seen = s.engine.servers?.seen?.get(sid)?.name;
  if (seen) return nameOf(seen);
  const hit = s.names.get(sid);
  const t = clock(s.engine);
  if (hit && t - hit.at < HOUR) return hit.name;
  const srv = await within(Promise.resolve().then(() => s.engine.bot.server(sid)), L.lookupMs, null);
  const name = nameOf(srv?.name ?? null);
  s.names.set(sid, { name, at: t });
  if (s.names.size > 500) s.names.delete(s.names.keys().next().value);
  return name;
}

async function channelNameOf(s, sid, cid, given) {
  if (nameOf(given)) return nameOf(given);
  const list = await within(Promise.resolve().then(() => s.engine.cache.channels(sid)), L.lookupMs, []);
  const c = (Array.isArray(list) ? list : []).find((x) => x?.id === cid);
  return nameOf(c?.name ?? null);
}

function ensureTick(s) {
  const sch = s.engine.scheduler;
  if (!sch) return;
  const on = s.client.enabled;
  if (s.tickArmed === on) return;
  s.tickArmed = on;
  if (!on) {
    sch.cancelWhere({ kind: `${ID}.tick` });
    return;
  }
  if (!sch.list({ kind: `${ID}.tick` }).length) sch.schedule({ kind: `${ID}.tick`, key: 'tick', at: clock(s.engine) + L.tickMs, repeat: { everyMs: L.tickMs } });
}

function ensureDigest(s) {
  const sch = s.engine.scheduler;
  const d = s.digest;
  if (!sch || (!d.pending.length && !d.more) || !s.config.settings.notify.length) return;
  if (sch.list({ kind: `${ID}.digest` }).length) return;
  sch.schedule({ kind: `${ID}.digest`, key: 'digest', at: clock(s.engine) + s.config.settings.digest_minutes * MIN });
}

function ensureSummary(s) {
  const sch = s.engine.scheduler;
  if (!sch) return;
  const h = s.config.helpers;
  const jobs = sch.list({ kind: `${ID}.summary` });
  if (!h.hq || !h.ids.length) {
    if (jobs.length) sch.cancelWhere({ kind: `${ID}.summary` });
    return;
  }
  const cur = jobs.length === 1 ? jobs[0] : null;
  if (cur && cur.key === 'summary' && cur.repeat?.daily === h.time && cur.repeat?.tz === h.tz) return;
  sch.cancelWhere({ kind: `${ID}.summary` });
  sch.schedule({ kind: `${ID}.summary`, key: 'summary', repeat: { daily: h.time, tz: h.tz } });
}

function pushEvent(s, ev) {
  s.events.push(ev);
  if (s.events.length > L.eventsMax) {
    s.dropped += s.events.length - L.eventsMax;
    s.events.splice(0, s.events.length - L.eventsMax);
  }
  saveEvents(s);
  ensureTick(s);
}

function trimFlagged(s) {
  while (s.flagged.size > L.flaggedMax) s.flagged.delete(s.flagged.keys().next().value);
}

function addRepeat(s, ref, messageId, t) {
  ref.count = Math.min(10000, ref.count + 1);
  ref.at = t;
  if (!s.flagged.has(messageId)) s.flagged.set(messageId, { flagId: ref.flagId, at: t, rep: true });
  const orig = s.flagged.get(ref.messageId);
  if (orig) orig.count = ref.count;
  trimFlagged(s);
  const item = s.outbox.find((i) => i.id === ref.flagId);
  if (item && !item.inflight) {
    item.repeats = ref.count;
    saveOutbox(s);
  } else if (!orig?.pending) {
    const ev = s.events.find((e) => e.kind === 'repeat' && e.flag_id === ref.flagId && !e.inflight);
    if (ev) {
      ev.count = ref.count;
      ev.at = t;
      saveEvents(s);
    } else pushEvent(s, { kind: 'repeat', flag_id: ref.flagId, message_id: ref.messageId, at: t, count: ref.count });
  }
  saveFlagged(s);
}

function queueDigest(s, item) {
  const d = s.digest;
  const top = [...item.matches].sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || a.start - b.start)[0];
  d.pending.push({
    flag_id: item.id, message_id: item.message_id, cat: item.cat, level: item.level, at: item.at,
    server: item.server_name, channel: item.channel_name, author: item.author_name,
    snippet: snippetOf(item.content, item.matches), term: top?.term ?? '', deleted: !!item.deleted_at,
  });
  if (d.pending.length > L.pendingMax) {
    d.more += d.pending.length - L.pendingMax;
    d.pending.splice(0, d.pending.length - L.pendingMax);
  }
  saveDigest(s);
  ensureDigest(s);
}

const readyCount = (s, t) => s.outbox.reduce((n, i) => n + (!i.inflight && i.readyAt <= t ? 1 : 0), 0);

async function consider(s, ev, author, text, { edited = false } = {}) {
  const hits = s.matcher.match(text);
  if (!hits.length) return null;
  const engine = s.engine;
  const t = clock(engine);
  const sid = ev.server_id;
  const uid = validId(author.id) ? author.id : null;
  if (s.sigs.size > 2000 || s.authors.size > 2000 || s.hourFlags.length > L.globalPerHour) trimMemory(s, t);
  const sig = hashOf(signatureOf(text));
  const sk = `${sid}:${uid || '?'}:${sig}`;
  const prev = s.sigs.get(sk);
  if (prev && t - prev.at <= L.repeatMs) {
    addRepeat(s, prev, ev.id, t);
    return { repeat: prev.flagId };
  }
  const ak = `${sid}:${uid || '?'}`;
  const a = s.authors.get(ak) || { times: [], last: null };
  a.times = a.times.filter((x) => t - x < HOUR);
  if (a.times.length >= L.authorPerHour && a.last) {
    addRepeat(s, a.last, ev.id, t);
    return { repeat: a.last.flagId, capped: true };
  }
  s.hourFlags = s.hourFlags.filter((x) => t - x < HOUR);
  if (s.hourFlags.length >= L.globalPerHour) {
    s.overflow++;
    saveOutbox(s);
    return { overflow: true };
  }
  const flagId = crypto.randomUUID();
  const ref = { flagId, at: t, messageId: ev.id, count: 0 };
  a.times.push(t);
  a.last = ref;
  s.authors.delete(ak);
  s.authors.set(ak, a);
  if (s.authors.size > 5000) s.authors.delete(s.authors.keys().next().value);
  s.sigs.set(sk, ref);
  s.hourFlags.push(t);
  const entry = { flagId, at: t, authorId: uid, sig, sid, count: 0, pending: true };
  s.flagged.set(ev.id, entry);
  trimFlagged(s);
  const before = s.ring.recent(ev.channel_id, { limit: L.contextLines, before: ev.id }).map(ctxLine);
  const [serverName, channelName] = await Promise.all([serverNameOf(s, sid), channelNameOf(s, sid, ev.channel_id, ev.channel_name)]);
  delete entry.pending;
  const item = {
    id: flagId,
    server_id: sid,
    server_name: serverName,
    channel_id: ev.channel_id,
    channel_name: channelName,
    message_id: ev.id,
    author_id: uid,
    author_name: nameOf(author.name, 64),
    content: text,
    files: attachmentNames(ev).slice(0, 4),
    matches: hits,
    cat: primaryCat(hits),
    level: highestLevel(hits),
    at: msgTime(ev, t),
    edited: !!edited,
    deleted_at: entry.deletedAt ?? null,
    deleted_how: entry.deletedHow ?? null,
    repeats: ref.count,
    context_before: before,
    context_after: [],
    readyAt: t + L.readyMs,
    queuedAt: t,
    tries: 0,
    inflight: false,
  };
  delete entry.deletedAt;
  delete entry.deletedHow;
  s.outbox.push(item);
  if (s.outbox.length > L.outboxMax) {
    s.dropped += s.outbox.length - L.outboxMax;
    s.outbox.splice(0, s.outbox.length - L.outboxMax);
  }
  saveOutbox(s);
  saveFlagged(s);
  if (item.level !== 'low') queueDigest(s, item);
  ensureTick(s);
  if (readyCount(s, clock(engine)) >= L.flushAt) void syncNow(s).catch(() => {});
  return { flagId };
}

function feedAfter(s, ev, author, t) {
  if (!s.outbox.length) return;
  let changed = false;
  for (const item of s.outbox) {
    if (item.inflight || item.channel_id !== ev.channel_id || item.message_id === ev.id) continue;
    if (item.context_after.length >= L.contextLines || t - item.queuedAt > L.afterMs) continue;
    item.context_after.push({ author_id: validId(author.id) ? author.id : null, author_name: nameOf(author.name, 64), content: clip(String(ev.content ?? ''), L.contextChars), at: msgTime(ev, t) });
    changed = true;
  }
  if (changed) saveOutbox(s);
}

function markDeleted(s, mid, how, t) {
  const f = s.flagged.get(mid);
  if (!f || f.rep || f.deleted) return false;
  f.deleted = true;
  if (f.pending) {
    f.deletedAt = t;
    f.deletedHow = how;
  } else {
    const item = s.outbox.find((i) => i.id === f.flagId);
    if (item && !item.inflight) {
      item.deleted_at = t;
      item.deleted_how = how;
      saveOutbox(s);
    } else pushEvent(s, { kind: how === 'bulk' ? 'bulk_deleted' : 'deleted', flag_id: f.flagId, message_id: mid, at: t });
  }
  let changed = false;
  for (const p of s.digest.pending) if (p.flag_id === f.flagId && !p.deleted) changed = p.deleted = true;
  if (changed) saveDigest(s);
  saveFlagged(s);
  return true;
}

function queueEdit(s, f, mid, text, t) {
  const ev = s.events.find((e) => e.kind === 'edited' && e.flag_id === f.flagId && !e.inflight);
  if (ev) {
    ev.content = text;
    ev.at = t;
    saveEvents(s);
  } else pushEvent(s, { kind: 'edited', flag_id: f.flagId, message_id: mid, at: t, content: text });
}

const isHelper = (s, sid, uid) => !!sid && sid === s.config.helpers.hq && !!uid && s.helperSet.has(uid);
const hourOf = (t) => Math.floor(t / HOUR);

function bump(s, uid, hour, field, amount) {
  if (!(amount > 0)) return;
  let m = s.hours.get(uid);
  if (!m) s.hours.set(uid, (m = new Map()));
  let b = m.get(hour);
  if (!b) m.set(hour, (b = [0, 0]));
  b[field] = field === 1 ? Math.min(3600, b[field] + amount) : b[field] + amount;
  s.dirty.add(`${uid}|${hour}`);
  s.helpersDirty = true;
}

function touchLast(s, uid, key, t, name = null) {
  const l = s.last.get(uid) || { m: null, v: null, name: null };
  l[key] = Math.max(l[key] ?? 0, t);
  const n = nameOf(name, 64);
  if (n) l.name = n;
  s.last.set(uid, l);
  s.lastDirty.add(uid);
  s.helpersDirty = true;
}

function creditSession(s, uid, sess, t) {
  const end = Math.min(t, sess.startedAt + L.sessionMaxMs);
  let a = sess.creditedAt;
  while (a < end) {
    const h = hourOf(a);
    const b = Math.min(end, (h + 1) * HOUR);
    bump(s, uid, h, 1, Math.round((b - a) / 1000));
    a = b;
  }
  if (end > sess.creditedAt) {
    sess.creditedAt = end;
    touchLast(s, uid, 'v', end);
  }
}

function creditOpen(s, t) {
  for (const [uid, sess] of [...s.open]) {
    creditSession(s, uid, sess, t);
    if (t - sess.startedAt >= L.sessionMaxMs || !isHelper(s, s.config.helpers.hq, uid)) s.open.delete(uid);
  }
}

function resetHelpers(s) {
  s.hours.clear();
  s.last.clear();
  s.open.clear();
  s.dirty.clear();
  s.lastDirty.clear();
  s.summary.lastInactive = [];
  s.helpersDirty = true;
}

function dropHelper(s, uid) {
  s.hours.delete(uid);
  s.last.delete(uid);
  s.open.delete(uid);
  s.lastDirty.delete(uid);
  for (const k of [...s.dirty]) if (k.startsWith(`${uid}|`)) s.dirty.delete(k);
  s.helpersDirty = true;
}

function trimMemory(s, t) {
  for (const [k, r] of s.sigs) if (t - r.at > L.repeatMs) s.sigs.delete(k);
  for (const [k, a] of s.authors) if (!a.times.some((x) => t - x < HOUR)) s.authors.delete(k);
  s.hourFlags = s.hourFlags.filter((x) => t - x < HOUR);
}

function expire(s, t) {
  trimMemory(s, t);
  let f = false;
  for (const [mid, e] of s.flagged) if (!(t - e.at <= L.flaggedMs)) { s.flagged.delete(mid); f = true; }
  if (f) saveFlagged(s);
  const keep = s.outbox.filter((i) => i.inflight || t - i.queuedAt <= L.outboxMs);
  if (keep.length !== s.outbox.length) {
    s.dropped += s.outbox.length - keep.length;
    s.outbox = keep;
    saveOutbox(s);
  }
  const ev = s.events.filter((e) => e.inflight || t - e.at <= L.outboxMs);
  if (ev.length !== s.events.length) {
    s.events = ev;
    saveEvents(s);
  }
  const cut = hourOf(t - L.hoursKeepMs);
  for (const [uid, m] of s.hours) {
    for (const h of [...m.keys()]) {
      if (h >= cut) continue;
      m.delete(h);
      s.dirty.delete(`${uid}|${h}`);
      s.helpersDirty = true;
    }
    if (!m.size) s.hours.delete(uid);
  }
}

function wireFlag(i) {
  return {
    id: i.id, server_id: i.server_id, server_name: i.server_name, channel_id: i.channel_id, channel_name: i.channel_name,
    message_id: i.message_id, author_id: i.author_id, author_name: i.author_name, content: i.content, files: i.files,
    matches: i.matches.map((m) => ({ id: m.id ?? null, cat: m.cat, level: m.level, term: clip(m.term, 60), start: m.start, end: m.end })),
    cat: i.cat, level: i.level, at: i.at, edited: i.edited, deleted_at: i.deleted_at, deleted_how: i.deleted_how,
    repeats: Math.min(10000, i.repeats || 0), context_before: i.context_before, context_after: i.context_after,
  };
}

function wireEvent(e) {
  const out = { kind: e.kind, flag_id: e.flag_id, message_id: e.message_id, at: e.at };
  if (e.content !== undefined) out.content = e.content;
  if (e.count !== undefined) out.count = e.count;
  return out;
}

function statusOf(s) {
  const engine = s.engine;
  const d = s.digest;
  const hq = s.config.helpers.hq;
  return {
    version: clip(VERSION.full, 40),
    servers: engine.servers?.seen?.size ?? 0,
    outbox: s.outbox.length,
    dropped: s.dropped,
    overflow: s.overflow,
    dm: { ok: !d.failingSince, last_ok_at: d.lastOkAt, failing_since: d.failingSince, error: d.lastError ? clip(d.lastError, 200) : null },
    summary: { last_day: s.summary.lastDay, ok: s.summary.ok !== false, error: s.summary.error ? clip(s.summary.error, 200) : null },
    hq: { id: hq, name: hq ? nameOf(engine.servers?.seen?.get(hq)?.name ?? s.names.get(hq)?.name ?? null) : null, found: !!hq && (s.hqSeen || !!engine.servers?.seen?.has(hq)) },
  };
}

function applyConfig(s, raw) {
  if (!plainObj(raw)) return false;
  const prev = s.config;
  const next = cleanConfig(raw);
  next.fetchedAt = clock(s.engine);
  s.config = next;
  s.matcher = compileKeywords(next.keywords);
  s.helperSet = new Set(next.helpers.ids);
  if (prev.helpers.hq !== next.helpers.hq) resetHelpers(s);
  else for (const uid of new Set([...s.hours.keys(), ...s.last.keys(), ...s.open.keys()])) if (!s.helperSet.has(uid)) dropHelper(s, uid);
  saveConfig(s);
  saveHelpers(s);
  ensureSummary(s);
  ensureDigest(s);
  ensureTick(s);
  return true;
}

async function syncOnce(s, { all = false } = {}) {
  const engine = s.engine;
  const t = clock(engine);
  creditOpen(s, t);
  const hq = s.config.helpers.hq;
  const rows = [];
  if (hq) {
    for (const k of s.dirty) {
      if (rows.length >= L.rowsPerSync) break;
      const [uid, h] = k.split('|');
      const b = s.hours.get(uid)?.get(Number(h));
      if (!b) {
        s.dirty.delete(k);
        continue;
      }
      rows.push({ key: k, row: { user_id: uid, hour: Number(h), messages: b[0], voice_seconds: Math.min(3600, b[1]) } });
    }
  }
  const lasts = hq ? [...s.lastDirty].slice(0, L.lastPerSync).map((uid) => {
    const l = s.last.get(uid) || {};
    return { user_id: uid, message_at: l.m ?? null, voice_at: l.v ?? null, name: l.name ?? null };
  }) : [];
  const body = {
    v: s.config.v || '',
    flags: [],
    events: [],
    activity: { server_id: hq || null, rows: rows.map((r) => r.row), last: lasts },
    status: statusOf(s),
  };
  let room = L.syncBytes - byteSize(body);
  const flags = [];
  for (const i of s.outbox) {
    if (flags.length >= L.flagsPerSync) break;
    if (!all && i.readyAt > t) continue;
    const wire = wireFlag(i);
    const size = byteSize(wire) + 1;
    if (flags.length && size > room) break;
    room -= size;
    flags.push(i);
    body.flags.push(wire);
  }
  const sending = new Set(flags.map((i) => i.id));
  const waiting = new Set(s.outbox.filter((i) => !sending.has(i.id)).map((i) => i.id));
  const events = [];
  for (const e of s.events) {
    if (events.length >= L.eventsPerSync) break;
    if (waiting.has(e.flag_id)) continue;
    const wire = wireEvent(e);
    const size = byteSize(wire) + 1;
    if (size > room) break;
    room -= size;
    events.push(e);
    body.events.push(wire);
  }
  const sentEvents = events.map((e) => ({ e, snap: JSON.stringify(wireEvent(e)) }));
  for (const i of flags) i.inflight = true;
  for (const e of events) e.inflight = true;
  s.sync.lastAt = t;
  let r;
  try {
    r = await s.client.post(SYNC_PATH, body);
  } finally {
    for (const i of flags) i.inflight = false;
    for (const e of events) e.inflight = false;
  }
  if (r?.off) return { ok: false, off: true };
  const done = clock(engine);
  if (!r?.ok || !plainObj(r.data) || r.data.ok !== true) {
    s.sync.failures++;
    s.sync.nextTryAt = done + Math.min(L.backoffMaxMs, MIN * 2 ** (s.sync.failures - 1));
    s.sync.lastError = r?.status ? `The site answered ${r.status}` : "Couldn't reach the site";
    engine.log.debug(`[safety] sync failed (${r?.status || r?.error?.message || 'no answer'}); trying again later`);
    return { ok: false, status: r?.status ?? 0 };
  }
  s.sync.failures = 0;
  s.sync.nextTryAt = 0;
  s.sync.lastError = null;
  s.sync.lastOkAt = done;
  const acked = new Set(Array.isArray(r.data.acked?.flags) ? r.data.acked.flags.filter((x) => typeof x === 'string') : []);
  const next = [];
  for (const i of s.outbox) {
    if (!sending.has(i.id)) next.push(i);
    else if (acked.has(i.id)) continue;
    else if (++i.tries >= L.unackedTries) s.dropped++;
    else next.push(i);
  }
  s.outbox = next;
  const finished = new Set(sentEvents.filter(({ e, snap }) => JSON.stringify(wireEvent(e)) === snap).map(({ e }) => e));
  s.events = s.events.filter((e) => !finished.has(e));
  for (const { key, row } of rows) {
    const b = s.hours.get(row.user_id)?.get(row.hour);
    if (!b || (b[0] === row.messages && Math.min(3600, b[1]) === row.voice_seconds)) s.dirty.delete(key);
  }
  for (const l of lasts) {
    const cur = s.last.get(l.user_id);
    if (!cur || ((cur.m ?? null) === l.message_at && (cur.v ?? null) === l.voice_at)) s.lastDirty.delete(l.user_id);
  }
  saveOutbox(s);
  saveEvents(s);
  saveHelpers(s);
  if (plainObj(r.data.config)) applyConfig(s, r.data.config);
  const more = readyCount(s, clock(engine)) > 0 || s.events.some((e) => !s.outbox.some((i) => i.id === e.flag_id)) || (!!s.config.helpers.hq && s.dirty.size > 0 && rows.length >= L.rowsPerSync);
  return { ok: true, acked: acked.size, sent: { flags: flags.length, events: events.length, rows: rows.length, last: lasts.length }, ignored: clampInt(r.data.ignored, 0, 1e9, 0), more };
}

function syncNow(s, opts = {}) {
  if (s.sync.busy) return s.sync.busy;
  const run = (async () => {
    let last = null;
    for (let i = 0; i < L.syncRounds; i++) {
      last = await syncOnce(s, opts);
      if (!last.ok || !last.more) break;
    }
    return last;
  })();
  s.sync.busy = run.finally(() => {
    s.sync.busy = null;
  });
  return s.sync.busy;
}

function dueForSync(s, t) {
  if (s.sync.busy || t < s.sync.nextTryAt) return false;
  if (readyCount(s, t) || s.events.length) return true;
  if (s.config.helpers.hq && (s.dirty.size || s.lastDirty.size)) return true;
  return t - s.sync.lastAt >= L.heartbeatMs;
}

async function runTick(job, engine) {
  const s = state(engine);
  const t = clock(engine);
  creditOpen(s, t);
  expire(s, t);
  if (!s.client.enabled) {
    s.tickArmed = null;
    ensureTick(s);
    maybeSaveHelpers(s);
    return;
  }
  if (dueForSync(s, t)) await syncNow(s);
  if (s.helpersDirty) saveHelpers(s);
}

function dmFailure(e) {
  const status = Number(e?.status) || 0;
  const refused = [400, 401, 403, 404].includes(status);
  return { ok: false, refused, message: refused ? REFUSED_TEXT : `Couldn't reach Yapin' to send the DM${status ? ` (${status})` : ''}.` };
}

async function sendDm(engine, uid, content, key) {
  let channel = null;
  try {
    channel = await engine.bot.dm(uid);
  } catch (e) {
    return dmFailure(e);
  }
  if (!channel) return { ok: false, refused: true, message: REFUSED_TEXT };
  try {
    await engine.budget.send({ serverId: null, channelId: channel, content, priority: 'low', key });
    return { ok: true };
  } catch (e) {
    return dmFailure(e);
  }
}

function digestLine(p) {
  const head = `${CAT_LABEL[p.cat] || CAT_LABEL.custom} · ${lineName(p.server, 'a server')} · #${lineName(p.channel, 'a channel')} · ${lineName(p.author, 'someone')}`;
  const snippet = noPing(String(p.snippet ?? '').replace(/[|`]/g, '').replace(/\s+/g, ' ').trim());
  return `${head}: ||${snippet || '…'}|| (matched ${maskTerm(p.term) || 'a keyword'})${p.deleted ? ' (deleted)' : ''}`;
}

export function digestText(base, pending, more = 0, { missed = 0 } = {}) {
  const total = pending.length + more;
  const sorted = [...pending].sort((a, b) => (LEVEL_RANK[a.level] ?? 1) - (LEVEL_RANK[b.level] ?? 1) || (a.at ?? 0) - (b.at ?? 0));
  const link = base ? (total === 1 && sorted[0] ? `Review it: ${base}/safety?flag=${encodeURIComponent(sorted[0].flag_id)}` : `Review them: ${base}/safety`) : 'Review them on the YapOS safety page.';
  const build = (n) => {
    const lines = [];
    if (missed) lines.push(`${missed} flag${missed === 1 ? '' : 's'} came in while DMs weren't working.`);
    lines.push(`🛡️ ${total} new flagged message${total === 1 ? '' : 's'}`);
    for (const p of sorted.slice(0, n)) lines.push(digestLine(p));
    if (total > Math.min(n, sorted.length)) lines.push(`…and ${total - Math.min(n, sorted.length)} more.`);
    lines.push(link);
    return lines.join('\n');
  };
  let n = L.digestLines;
  let text = build(n);
  while (text.length > 1900 && n > 1) text = build(--n);
  return clip(text, 1990);
}

async function runDigest(engine) {
  const s = state(engine);
  const d = s.digest;
  const t = clock(engine);
  if (!d.pending.length && !d.more) return { sent: 0 };
  const notify = s.config.settings.notify;
  if (!notify.length) return { held: 'no_one' };
  const open = notify.filter((uid) => !(d.failing[uid]?.until > t));
  if (!open.length) return { held: 'blocked', reschedule: Math.min(...notify.map((uid) => d.failing[uid].until)) };
  d.sentAt = d.sentAt.filter((x) => t - x < HOUR);
  if (d.sentAt.length >= s.config.settings.dm_per_hour) {
    saveDigest(s);
    return { held: 'cap', reschedule: d.sentAt[0] + HOUR };
  }
  const missed = d.failingSince && !(d.lastOkAt > d.failingSince) ? d.pending.length + d.more : 0;
  const batch = new Set(d.pending);
  const batchMore = d.more;
  const content = digestText(dashboardBase(engine), d.pending, d.more, { missed });
  let ok = 0;
  for (const uid of open) {
    const r = await sendDm(engine, uid, content, `safety:digest:${uid}`);
    const now = clock(engine);
    if (r.ok) {
      ok++;
      delete d.failing[uid];
      continue;
    }
    d.failing[uid] = { until: now + (r.refused ? L.refusedMs : L.retryMs), error: r.message, since: d.failing[uid]?.since ?? now };
    d.lastError = r.message;
    engine.log.info(`[safety] couldn't DM the flag digest to ${uid}: ${r.message}`);
  }
  const done = clock(engine);
  if (ok) {
    d.pending = d.pending.filter((p) => !batch.has(p));
    d.more = Math.max(0, d.more - batchMore);
    d.sentAt.push(done);
    d.lastOkAt = done;
  }
  for (const [uid, f] of Object.entries(d.failing)) if (!notify.includes(uid) || !(f.until > done - L.refusedMs)) delete d.failing[uid];
  if (!Object.keys(d.failing).length) {
    d.failingSince = null;
    d.lastError = null;
  } else d.failingSince ??= done;
  saveDigest(s);
  if (!ok) return { held: 'failed', reschedule: Math.min(...Object.values(d.failing).map((f) => f.until)) };
  if (d.pending.length || d.more) return { sent: ok, reschedule: done + s.config.settings.digest_minutes * MIN };
  return { sent: ok };
}

const ymd = (p) => `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;

async function helperNames(s, ids) {
  const out = new Map();
  const missing = [];
  for (const uid of ids) {
    const n = s.last.get(uid)?.name;
    if (n) out.set(uid, n);
    else missing.push(uid);
  }
  if (missing.length && s.config.helpers.hq) {
    const list = await within(Promise.resolve().then(() => s.engine.cache.members(s.config.helpers.hq)), L.lookupMs, []);
    for (const m of Array.isArray(list) ? list : []) {
      if (!missing.includes(m?.id)) continue;
      const n = nameOf(m.nickname || m.display_name || m.username || null, 64);
      if (n) out.set(m.id, n);
    }
  }
  return out;
}

export function summaryData(s, t) {
  const h = s.config.helpers;
  const tz = h.tz || 'UTC';
  const p = partsAt(t, tz);
  const prev = new Date(Date.UTC(p.y, p.mo - 1, p.d - 1));
  const start = zonedTime(prev.getUTCFullYear(), prev.getUTCMonth() + 1, prev.getUTCDate(), 0, 0, tz);
  const end = zonedTime(p.y, p.mo, p.d, 0, 0, tz);
  const from = Math.ceil(start / HOUR);
  const to = Math.ceil(end / HOUR);
  const rows = h.ids.map((uid) => {
    let m = 0;
    let v = 0;
    for (const [hour, b] of s.hours.get(uid) || []) {
      if (hour < from || hour >= to) continue;
      m += b[0];
      v += b[1];
    }
    const l = s.last.get(uid);
    const lastAt = Math.max(l?.m ?? 0, l?.v ?? 0) || null;
    const days = lastAt ? Math.floor((t - lastAt) / DAY) : null;
    return { id: uid, messages: m, voiceMinutes: Math.round(v / 60), lastAt, days, inactive: lastAt === null || days >= h.inactive_days };
  });
  return { today: ymd(p), day: DAY_FMT.format(new Date(prev.getTime() + 12 * HOUR)), tz, start, end, rows };
}

export function summaryText(base, data, names, { inactiveDays = 3, before = [] } = {}) {
  const name = (uid) => lineName(names.get(uid), 'Unknown');
  const lines = [`📋 Community helper activity for ${data.day} (${data.tz})`];
  const ranked = [...data.rows].sort((a, b) => b.messages + b.voiceMinutes - (a.messages + a.voiceMinutes) || a.id.localeCompare(b.id));
  for (const r of ranked.slice(0, L.summaryLines)) lines.push(`<@${r.id}> ${name(r.id)}: ${r.messages} message${r.messages === 1 ? '' : 's'}, ${r.voiceMinutes} voice min`);
  if (ranked.length > L.summaryLines) lines.push(`${ranked.length - L.summaryLines} more on the site.`);
  const topM = ranked.filter((r) => r.messages > 0).sort((a, b) => b.messages - a.messages)[0];
  const topV = ranked.filter((r) => r.voiceMinutes > 0).sort((a, b) => b.voiceMinutes - a.voiceMinutes)[0];
  const best = [];
  if (topM) best.push(`Most messages: ${name(topM.id)} (${topM.messages})`);
  if (topV) best.push(`Most voice: ${name(topV.id)} (${topV.voiceMinutes} min)`);
  if (best.length) lines.push(`🏆 ${best.join(' · ')}`);
  const idle = data.rows.filter((r) => r.inactive);
  if (idle.length) {
    const was = new Set(before);
    const parts = idle.map((r) => `${name(r.id)} (${r.lastAt === null ? 'no activity seen since tracking began' : `${r.days} day${r.days === 1 ? '' : 's'}`})${was.has(r.id) ? '' : ' (new)'}`);
    lines.push(`💤 Inactive ${inactiveDays}+ days: ${parts.join(', ')}`);
  }
  if (base) lines.push(`Charts: ${base}/safety/helpers`);
  return clip(lines.join('\n'), 1990);
}

async function runSummary(engine, { force = false } = {}) {
  const s = state(engine);
  const h = s.config.helpers;
  if (!h.hq || !h.ids.length) return { skipped: 'off' };
  const t = clock(engine);
  creditOpen(s, t);
  expire(s, t);
  const data = summaryData(s, t);
  if (!force && s.summary.lastDay === data.today) return { skipped: 'done' };
  const names = await helperNames(s, h.ids);
  const content = summaryText(dashboardBase(engine), data, names, { inactiveDays: h.inactive_days, before: s.summary.lastInactive });
  let ok = 0;
  let error = null;
  for (const uid of h.notify) {
    const r = await sendDm(engine, uid, content, `safety:summary:${uid}`);
    if (r.ok) ok++;
    else {
      error = r.message;
      engine.log.info(`[safety] couldn't DM the helper summary to ${uid}: ${r.message}`);
    }
  }
  s.summary.lastDay = data.today;
  s.summary.lastInactive = data.rows.filter((r) => r.inactive).map((r) => r.id);
  s.summary.ok = !error;
  s.summary.error = error;
  if (ok) s.summary.lastOkAt = clock(engine);
  saveHelpers(s);
  return { sent: ok, failed: error ? 1 : 0, day: data.today, content };
}

async function onMessage(ctx, ev) {
  const engine = ctx.engine;
  const sid = ev?.server_id;
  if (!sid || !ev.id || !ev.channel_id || ev.author_bot || ev.webhook_id) return;
  const author = authorOf(ev);
  if (author.id && author.id === engine.bot.me?.id) return;
  const s = state(engine);
  const t = clock(engine);
  if (sid === s.config.helpers.hq) {
    s.hqSeen = true;
    if (isHelper(s, sid, author.id) && !s.seenIds.has(ev.id)) {
      s.seenIds.add(ev.id);
      if (s.seenIds.size > 2000) s.seenIds.delete(s.seenIds.values().next().value);
      bump(s, author.id, hourOf(msgTime(ev, t)), 0, 1);
      touchLast(s, author.id, 'm', msgTime(ev, t), author.name);
      ensureTick(s);
      maybeSaveHelpers(s);
    }
  }
  if (s.flagged.has(ev.id)) return;
  s.ring.remember(ev);
  feedAfter(s, ev, author, t);
  const text = String(ev.content ?? '').slice(0, MATCH_LIMITS.textMax);
  if (!text.trim()) return;
  await consider(s, ev, author, text);
}

async function onUpdate(ctx, ev) {
  const engine = ctx.engine;
  const sid = ev?.server_id;
  if (!sid || !ev.id || ev.author_bot || ev.webhook_id) return;
  const s = state(engine);
  const before = s.ring.update(ev.id, ev.content);
  const text = String(ev.content ?? '').slice(0, MATCH_LIMITS.textMax);
  const f = s.flagged.get(ev.id);
  if (f) {
    if (!f.rep) queueEdit(s, f, ev.id, text, clock(engine));
    return;
  }
  let author = authorOf(ev);
  if (!author.id && before) author = { id: before.authorId, name: before.authorName };
  if (author.id && author.id === engine.bot.me?.id) return;
  const channelId = ev.channel_id ?? before?.channelId;
  if (!channelId || !text.trim()) return;
  await consider(s, { ...ev, channel_id: channelId }, author, text, { edited: true });
}

function onDelete(ctx, ev) {
  if (!ev?.id) return;
  const s = state(ctx.engine);
  s.ring.take(ev.id);
  markDeleted(s, ev.id, 'single', clock(ctx.engine));
}

function onBulk(ctx, ev) {
  const ids = Array.isArray(ev?.ids) ? ev.ids.slice(0, 1000) : [];
  if (!ids.length) return;
  const s = state(ctx.engine);
  const t = clock(ctx.engine);
  s.ring.takeMany(ids);
  for (const id of ids) markDeleted(s, id, 'bulk', t);
}

function onServerGone(ctx, ev) {
  if (!ev?.server_id) return;
  state(ctx.engine).ring.clearServer(ev.server_id);
}

function onVoiceJoin(ctx, ev) {
  const s = state(ctx.engine);
  const uid = ev?.user_id;
  if (ev?.server_id && ev.server_id === s.config.helpers.hq) s.hqSeen = true;
  if (!isHelper(s, ev?.server_id, uid)) return;
  const t = clock(ctx.engine);
  const cur = s.open.get(uid);
  if (cur) cur.channelId = ev.channel_id ?? cur.channelId;
  else s.open.set(uid, { channelId: ev.channel_id ?? null, creditedAt: t, startedAt: t });
  touchLast(s, uid, 'v', t);
  saveHelpers(s);
  ensureTick(s);
}

function onVoiceLeave(ctx, ev) {
  const s = state(ctx.engine);
  const uid = ev?.user_id;
  if (!isHelper(s, ev?.server_id, uid)) return;
  const t = clock(ctx.engine);
  const cur = s.open.get(uid);
  if (cur && cur.channelId && ev.channel_id && cur.channelId !== ev.channel_id) return;
  if (cur) {
    creditSession(s, uid, cur, t);
    s.open.delete(uid);
  }
  touchLast(s, uid, 'v', t);
  saveHelpers(s);
  ensureTick(s);
}

function pendingView(s) {
  return structuredClone({
    outbox: s.outbox.map(({ inflight, ...rest }) => rest),
    events: s.events.map(wireEvent),
    digest: s.digest,
    flagged: s.flagged.size,
    dirty: s.dirty.size,
    lastDirty: s.lastDirty.size,
    open: Object.fromEntries(s.open),
  });
}

function hoursView(s, uid) {
  return Object.fromEntries([...(s.hours.get(uid) || [])].sort((a, b) => a[0] - b[0]));
}

export const { setup, teardown, check } = defineApp({
  id: ID,
  name: 'Safety',
  icon: '🛡️',
  description: 'Checks messages for slurs and sexual content and reports matches to the YapOS safety team.',
  category: 'Moderation',
  core: true,
  helpNote: HELP_NOTE,

  events: {
    message: onMessage,
    message_update: onUpdate,
    message_delete: onDelete,
    message_delete_bulk: onBulk,
    voice_join: onVoiceJoin,
    voice_leave: onVoiceLeave,
    server_remove: onServerGone,
  },

  jobs: {
    tick: runTick,
    digest: (job, engine) => runDigest(engine),
    summary: (job, engine) => runSummary(engine),
  },

  services: (engine) => ({
    match: (text) => state(engine).matcher.match(text),
    pending: () => pendingView(state(engine)),
    status: () => statusOf(state(engine)),
    config: () => structuredClone(state(engine).config),
    hours: (uid) => hoursView(state(engine), uid),
    useFetch(fn) {
      const s = state(engine);
      s.fetch = typeof fn === 'function' ? fn : null;
      s.client = workerClient(engine, { fetch: s.fetch });
      s.tickArmed = null;
      ensureTick(s);
    },
    syncNow: (opts) => syncNow(state(engine), opts),
    digestNow: () => runDigest(engine),
    summaryNow: (opts = {}) => runSummary(engine, { force: true, ...opts }),
    applyConfig: (cfg) => applyConfig(state(engine), cfg),
    flush: () => flushAll(state(engine)),
  }),

  init(engine) {
    const s = state(engine);
    s.tickArmed = null;
    ensureTick(s);
    ensureSummary(s);
    ensureDigest(s);
  },

  dispose(engine) {
    const s = states.get(engine);
    if (!s) return;
    flushAll(s);
    states.delete(engine);
  },

  help: [
    "YapOS checks messages in every server it's in for slurs and sexual content. Swearing is fine and is never reported.",
    'Matches, with a few nearby messages for context, go to the YapOS safety team for review. Nothing is deleted automatically and nobody is punished by the bot.',
    "Only matching messages and their few lines of context are kept, for 90 days by default and never more than a year. Other messages aren't stored.",
    "Images and files aren't checked, only text.",
    "This is a system app, so it's always on in every server.",
  ],
});

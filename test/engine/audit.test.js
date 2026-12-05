import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditKind, normalizeEntry, createAudit } from '../../engine/audit.js';
import { createCaps } from '../../engine/caps.js';
import { createHarness, IDS } from '../harness.js';

const S = IDS.server;
const U = IDS.member;
const iso = (ms) => new Date(ms).toISOString();

test('auditKind maps Yapin\'s actions to YapOS kinds', () => {
  const k = (action, target_kind = null) => auditKind({ action, target_kind });
  assert.equal(k('member_ban', 'member'), 'ban');
  assert.equal(k('ban_add'), 'ban');
  assert.equal(k('member_unban', 'member'), 'unban');
  assert.equal(k('ban_remove'), 'unban');
  assert.equal(k('ban_lift'), 'unban');
  assert.equal(k('member_kick', 'member'), 'kick');
  assert.equal(k('member_timeout', 'member'), 'timeout');
  assert.equal(k('member_mute'), 'timeout');
  assert.equal(k('member_role_add', 'member'), 'role_add');
  assert.equal(k('role_grant', 'user'), 'role_add');
  assert.equal(k('member_role_remove', 'member'), 'role_remove');
  assert.equal(k('role_revoke', 'member'), 'role_remove');
  assert.equal(k('member_roles_update', 'member'), 'member_roles');
  assert.equal(k('role_create', 'role'), 'role_create');
  assert.equal(k('role_restore', 'role'), 'role_create');
  assert.equal(k('role_update', 'role'), 'role_update');
  assert.equal(k('role_edit'), 'role_update');
  assert.equal(k('role_delete', 'role'), 'role_delete');
  assert.equal(k('role_trash'), 'role_delete');
  assert.equal(k('channel_create', 'channel'), 'channel_create');
  assert.equal(k('category_delete', 'category'), 'channel_delete');
  assert.equal(k('thread_update'), 'channel_update');
  assert.equal(k('member_nickname', 'member'), 'nick');
  assert.equal(k('nick_change'), 'nick');
  assert.equal(k('invite_create', 'invite'), 'invite_create');
  assert.equal(k('invite_delete', 'invite'), 'invite_delete');
  assert.equal(k('server_banner_update', 'server'), null);
  assert.equal(k('', null), null);
  assert.equal(auditKind(null), null);
});

test('normalizeEntry reads ISO and number times and keeps the rest', () => {
  const e = normalizeEntry({ id: 'a1', actor_id: 'u1', action: 'member_ban', target_kind: 'member', target_id: 'u2', target_name: 'sam', extra: { reason: 'x' }, created_at: '2026-11-30T10:00:00Z' });
  assert.deepEqual(e, { id: 'a1', actorId: 'u1', action: 'member_ban', kind: 'ban', targetId: 'u2', targetKind: 'member', targetName: 'sam', extra: { reason: 'x' }, at: Date.parse('2026-11-30T10:00:00Z') });
  assert.equal(normalizeEntry({ created_at: 1_764_000_000_000 }).at, 1_764_000_000_000);
  assert.equal(normalizeEntry({ created_at: 1_764_000_000 }).at, 1_764_000_000_000, 'seconds become ms');
  const empty = normalizeEntry({});
  assert.equal(empty.actorId, null);
  assert.equal(empty.at, null);
  assert.equal(empty.kind, null);
});

function rig({ pages = [], fail = null, ...opts } = {}) {
  let t = 10_000_000;
  const sleeps = [];
  const calls = [];
  const logs = [];
  const log = { debug: (...a) => logs.push(['debug', ...a]), info: () => {}, warn: (...a) => logs.push(['warn', ...a]), error: (...a) => logs.push(['error', ...a]) };
  const caps = createCaps({ settings: { core: () => ({}) }, log, now: () => t });
  const bot = {
    me: { id: 'bot1' },
    async auditLog(sid, q) {
      calls.push({ sid, q, at: t });
      const e = typeof fail === 'function' ? fail(calls.length) : fail;
      if (e) throw e;
      const page = typeof pages === 'function' ? pages(calls.length) : pages;
      return page.map((x) => (typeof x === 'function' ? x() : x));
    },
  };
  const audit = createAudit({ bot, caps, log, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; }, ...opts });
  return { audit, caps, calls, sleeps, logs, get now() { return t; }, set now(v) { t = v; } };
}

const err = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

test('recent caches one page per server and keeps a minimum gap between fetches', async () => {
  const r = rig({ pages: [{ id: '1', action: 'member_ban', target_id: 'u1', created_at: iso(10_000_000) }] });
  const a = await r.audit.recent('s1');
  assert.equal(a.ok, true);
  assert.equal(a.entries[0].kind, 'ban');
  assert.deepEqual(r.calls[0].q, { limit: 100 });
  await r.audit.recent('s1');
  assert.equal(r.calls.length, 1, 'served from the cache');
  r.now += 1000;
  await r.audit.recent('s1', { since: r.now });
  assert.equal(r.calls.length, 2, 'a newer page was needed');
  assert.deepEqual(r.sleeps, [4000], 'waited out the rest of the 5 second gap');
  await r.audit.recent('s2');
  assert.equal(r.calls.length, 3, 'other servers have their own page');
  assert.equal(r.audit.available('s1'), true);
  assert.equal(r.audit.available('s3'), null);
});

test('concurrent lookups share one fetch', async () => {
  const r = rig({ pages: [] });
  const [a, b] = await Promise.all([r.audit.recent('s1'), r.audit.recent('s1')]);
  assert.equal(a.ok && b.ok, true);
  assert.equal(r.calls.length, 1);
});

test('find matches kind, target, role and time, newest first', async () => {
  const at = 10_000_000;
  const r = rig({
    pages: [
      { id: '3', actor_id: 'm2', action: 'member_role_remove', target_kind: 'member', target_id: 'u1', extra: { role_id: 'r9' }, created_at: iso(at + 1000) },
      { id: '2', actor_id: 'm1', action: 'member_role_remove', target_kind: 'member', target_id: 'u1', extra: { role_id: 'r1' }, created_at: iso(at - 1000) },
      { id: '1', actor_id: 'm0', action: 'member_role_remove', target_kind: 'member', target_id: 'u1', extra: { role_id: 'r1' }, created_at: iso(at - 60_000) },
      { id: '0', actor_id: 'm3', action: 'member_roles_update', target_kind: 'member', target_id: 'u2', extra: { removed: ['r1'] }, created_at: iso(at) },
    ],
  });
  const hit = await r.audit.find('s1', { kind: 'role_remove', targetId: 'u1', roleId: 'r1', at });
  assert.equal(hit.ok, true);
  assert.equal(hit.entry.id, '2');
  const generic = await r.audit.find('s1', { kind: 'role_remove', targetId: 'u2', roleId: 'r1', at });
  assert.equal(generic.entry.id, '0', 'member_roles also counts for a role removal');
  const old = await r.audit.find('s1', { kind: 'role_remove', targetId: 'u1', roleId: 'r1', at: at + 120_000, windowMs: 30_000, retry: false });
  assert.equal(old.entry, null, 'outside the window');
  const none = await r.audit.find('s1', { kind: 'ban', targetId: 'u1', at, retry: false });
  assert.deepEqual(none, { ok: true, entry: null });
});

test('find looks once more a moment later when the page was fetched right after the event', async () => {
  const at = 10_000_000;
  const late = { id: '5', actor_id: 'm1', action: 'member_ban', target_kind: 'member', target_id: 'u1', created_at: iso(at + 500) };
  const r = rig({ pages: (n) => (n === 1 ? [] : [late]), minGapMs: 0, retryDelayMs: 2000 });
  const hit = await r.audit.find('s1', { kind: 'ban', targetId: 'u1', at });
  assert.equal(hit.entry?.id, '5');
  assert.equal(r.calls.length, 2);
  assert.deepEqual(r.sleeps, [2000]);

  const r2 = rig({ pages: [], minGapMs: 0 });
  const miss = await r2.audit.find('s1', { kind: 'ban', targetId: 'u1', at: r2.now });
  assert.deepEqual(miss, { ok: true, entry: null });
  assert.equal(r2.calls.length, 2, 'only one extra look');

  const r3 = rig({ pages: [] });
  await r3.audit.find('s1', { kind: 'ban', targetId: 'u1', at: r3.now - 10_000 });
  assert.equal(r3.calls.length, 1, 'no second look for an older event');
});

test('who says who did it and whether it was YapOS', async () => {
  const at = 10_000_000;
  const r = rig({
    pages: [
      { id: '2', actor_id: 'bot1', action: 'role_delete', target_kind: 'role', target_id: 'r2', created_at: iso(at) },
      { id: '1', actor_id: 'm1', action: 'channel_delete', target_kind: 'channel', target_id: 'c1', created_at: iso(at) },
      { id: '0', actor_id: null, action: 'role_delete', target_kind: 'role', target_id: 'r3', created_at: iso(at) },
    ],
  });
  assert.deepEqual(await r.audit.who('s1', 'channel_delete', { targetId: 'c1', at }), { known: true, actorId: 'm1', byYapos: false, entry: (await r.audit.find('s1', { kind: 'channel_delete', targetId: 'c1', at })).entry });
  const mine = await r.audit.who('s1', 'role_delete', { targetId: 'r2', at });
  assert.equal(mine.byYapos, true);
  const system = await r.audit.who('s1', 'role_delete', { targetId: 'r3', at });
  assert.equal(system.known, true);
  assert.equal(system.actorId, null);
  assert.equal(system.byYapos, false);
  const unknown = await r.audit.who('s1', 'ban', { targetId: 'u9', at, retry: false });
  assert.deepEqual(unknown, { known: false, actorId: null, byYapos: false, entry: null });
});

test('feature_off and 404 mark the audit log off for the server and stop asking', async () => {
  for (const e of [err(403, "This isn't on for this server yet", { code: 'feature_off' }), err(404, 'Not found')]) {
    const r = rig({ fail: e });
    assert.deepEqual(await r.audit.recent('s1'), { ok: false, reason: 'off' });
    assert.equal(r.caps.state('s1', 'audit_log'), false);
    assert.equal(r.audit.available('s1'), false);
    assert.deepEqual(await r.audit.find('s1', { kind: 'ban' }), { ok: false, reason: 'off' });
    assert.equal((await r.audit.who('s1', 'ban', {})).known, false);
    assert.equal(r.calls.length, 1);
    assert.equal(r.logs.filter((l) => l[0] !== 'debug').length, 0);
  }
});

test('a missing permission is remembered for a while, then asked again', async () => {
  const r = rig({ fail: (n) => (n === 1 ? err(403, 'Missing permission', { code: 'missing_permission' }) : null), pages: [] });
  assert.deepEqual(await r.audit.recent('s1'), { ok: false, reason: 'denied' });
  assert.equal(r.audit.available('s1'), false);
  assert.equal(r.caps.state('s1', 'audit_log'), null, 'not marked off: it is a permission problem');
  await r.audit.recent('s1');
  assert.equal(r.calls.length, 1);
  r.now += 1_800_001;
  assert.equal((await r.audit.recent('s1')).ok, true);
  assert.equal(r.audit.available('s1'), true);
});

test('fetches are capped per minute and a 429 pauses all of them', async () => {
  const r = rig({ pages: [], perMinute: 2, minGapMs: 0 });
  assert.equal((await r.audit.recent('a')).ok, true);
  assert.equal((await r.audit.recent('b')).ok, true);
  assert.deepEqual(await r.audit.recent('c'), { ok: false, reason: 'limited' });
  assert.equal(r.calls.length, 2);
  r.now += 60_001;
  assert.equal((await r.audit.recent('c')).ok, true);

  const r2 = rig({ fail: (n) => (n === 1 ? err(429, 'Slow down', { retryAfter: 20 }) : null), pages: [] });
  assert.deepEqual(await r2.audit.recent('a'), { ok: false, reason: 'limited' });
  assert.deepEqual(await r2.audit.recent('b'), { ok: false, reason: 'limited' });
  assert.equal(r2.calls.length, 1);
  r2.now += 20_001;
  assert.equal((await r2.audit.recent('b')).ok, true);

  const r3 = rig({ fail: err(500, 'boom') });
  assert.deepEqual(await r3.audit.recent('a'), { ok: false, reason: 'failed' });
  assert.deepEqual(r3.logs.map((l) => l[0]), ['debug']);
});

test('without bot.auditLog it reads the route itself', async () => {
  const paths = [];
  const caps = createCaps({ settings: { core: () => ({}) }, log: null });
  const audit = createAudit({ bot: { api: async (m, p) => { paths.push(`${m} ${p}`); return { entries: [{ id: 'x', action: 'member_kick', target_id: 'u1', created_at: new Date().toISOString() }] }; } }, caps, log: null });
  const out = await audit.recent('s1');
  assert.equal(out.entries[0].kind, 'kick');
  assert.deepEqual(paths, ['GET /servers/s1/audit-log?limit=100']);
});

test('in the harness: who reads the fake audit log, and the off and denied paths stay quiet', async () => {
  const h = await createHarness({ apps: [], features: { audit: true } });
  h.fake.addAudit(S, { actor_id: IDS.mod, action: 'member_ban', target_kind: 'member', target_id: U });
  const w = await h.engine.audit.who(S, 'ban', { targetId: U });
  assert.equal(w.known, true);
  assert.equal(w.actorId, IDS.mod);
  assert.equal(w.byYapos, false);
  assert.equal(h.engine.audit.available(S), true);
  assert.equal(h.engine.caps.state(S, 'audit_log'), true);
  const listed = await h.bot.auditLog(S, { action: 'ban', userId: IDS.mod });
  assert.equal(listed.length, 1);

  const off = await createHarness({ apps: [], probeNewFeatures: true });
  assert.equal((await off.engine.audit.who(S, 'ban', { targetId: U })).known, false);
  assert.equal(off.engine.caps.state(S, 'audit_log'), false);
  assert.equal(off.engine.audit.available(S), false);
  assert.equal(off.lines.length, 0);

  const denied = await createHarness({ apps: [], features: { audit: true } });
  denied.fake.state.auditDenied.add(S);
  assert.deepEqual(await denied.engine.audit.recent(S), { ok: false, reason: 'denied' });
  assert.equal(denied.engine.audit.available(S), false);

  const quiet = await createHarness({ apps: [] });
  await quiet.engine.audit.who(S, 'ban', { targetId: U });
  assert.equal(quiet.fake.callsTo('GET', /audit-log/).length, 0, 'the harness default keeps it off without a call');
});

test('the fake audit log filters by before, action and actor, newest first', async () => {
  const h = await createHarness({ apps: [], features: { audit: true } });
  const t0 = Date.now();
  const a = h.fake.addAudit(S, { actor_id: IDS.mod, action: 'member_kick', target_id: U, created_at: iso(t0 - 3000) });
  const b = h.fake.addAudit(S, { actor_id: IDS.admin, action: 'role_delete', target_id: 'r1', created_at: iso(t0 - 2000) });
  const c = h.fake.addAudit(S, { actor_id: IDS.mod, action: 'role_create', target_id: 'r2', created_at: iso(t0 - 1000) });
  assert.deepEqual((await h.bot.auditLog(S)).map((e) => e.id), [c.id, b.id, a.id]);
  assert.deepEqual((await h.bot.auditLog(S, { before: c.id })).map((e) => e.id), [b.id, a.id]);
  assert.deepEqual((await h.bot.auditLog(S, { action: 'role' })).map((e) => e.id), [c.id, b.id]);
  assert.deepEqual((await h.bot.auditLog(S, { userId: IDS.mod })).map((e) => e.id), [c.id, a.id]);
  assert.deepEqual((await h.bot.auditLog(S, { limit: 1 })).map((e) => e.id), [c.id]);
});

test('engine.audit accepts options through createEngine', async () => {
  const h = await createHarness({ apps: [], features: { audit: true }, audit: { perMinute: 1 } });
  assert.equal((await h.engine.audit.recent(S)).ok, true);
  assert.deepEqual(await h.engine.audit.recent('5e000000-0000-4000-8000-0000000000bb'), { ok: false, reason: 'limited' });
});

test('two different people in the window means nobody is named', async () => {
  const at = 10_000_000;
  const r = rig({
    pages: [
      { id: '3', actor_id: 'm2', action: 'role_update', target_kind: 'role', target_id: 'r1', created_at: iso(at - 2000) },
      { id: '2', actor_id: 'm1', action: 'role_update', target_kind: 'role', target_id: 'r1', created_at: iso(at - 5000) },
      { id: '1', actor_id: 'm1', action: 'channel_delete', target_kind: 'channel', target_id: 'c1', created_at: iso(at - 1000) },
      { id: '0', actor_id: 'm1', action: 'channel_delete', target_kind: 'channel', target_id: 'c1', created_at: iso(at - 3000) },
      { id: '9', actor_id: null, action: 'member_role_remove', target_kind: 'member', target_id: 'u1', extra: { role_id: 'r5' }, created_at: iso(at - 1000) },
      { id: '8', actor_id: 'm3', action: 'member_role_remove', target_kind: 'member', target_id: 'u1', extra: { role_id: 'r5' }, created_at: iso(at - 9000) },
    ],
  });
  const found = await r.audit.find('s1', { kind: 'role_update', targetId: 'r1', at });
  assert.equal(found.entry.id, '3');
  assert.equal(found.ambiguous, true);
  assert.deepEqual(await r.audit.who('s1', 'role_update', { targetId: 'r1', at }), { known: false, actorId: null, byYapos: false, entry: null });
  const same = await r.audit.who('s1', 'channel_delete', { targetId: 'c1', at });
  assert.equal(same.known, true);
  assert.equal(same.actorId, 'm1', 'the same person twice is still clear');
  const mixed = await r.audit.find('s1', { kind: 'role_remove', targetId: 'u1', roleId: 'r5', at });
  assert.equal(mixed.ambiguous, true, 'a person and the system in the same window');
  const other = await r.audit.who('s1', 'role_update', { targetId: 'r1', at: at + 60_000, windowMs: 30_000, retry: false });
  assert.equal(other.known, false);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createHarness, advance, USERS, SERVER, OTHER_SERVER } from './helpers.js';
import { SAFETY_LEAD_ID, safetyAccess, FLAGS_PAGE } from '../worker/safety.js';
import { SYNC_LIMIT, cleanFlag, clampAt } from '../worker/safety-bot.js';
import { cleanup } from '../worker/cron.js';
import { DAY, HOUR, MINUTE } from '../worker/util.js';
import { defaultKeywords } from '../../engine/safety-seeds.js';

const OWNER = USERS.alice;
const STRANGER = USERS.bob;
const LEAD = { id: SAFETY_LEAD_ID, username: 'shizu', display_name: 'Shizu', avatar_url: '' };
const MANAGER = { id: 'aaaaaaaa-0000-4000-8000-000000000001', username: 'mana', display_name: 'Mana', avatar_url: '' };
const REVIEWER = { id: 'aaaaaaaa-0000-4000-8000-000000000002', username: 'rev', display_name: 'Rev', avatar_url: '' };
const VIEWER = { id: 'aaaaaaaa-0000-4000-8000-000000000003', username: 'vee', display_name: 'Vee', avatar_url: '' };
const ADMIN = { id: 'aaaaaaaa-0000-4000-8000-000000000004', username: 'adm', display_name: 'Party Admin', avatar_url: '' };
const CHANNEL = '55555555-5555-4555-8555-555555555555';
const AUTHOR = '66666666-6666-4666-8666-666666666666';

async function setup() {
  const h = createHarness({ PARTY_OWNER_ID: OWNER.id });
  h.db.raw.prepare('INSERT INTO party_admins (id, added_by, added_at) VALUES (?, ?, ?)').run(ADMIN.id, OWNER.id, 1);
  for (const [u, role] of [[MANAGER, 'manager'], [REVIEWER, 'reviewer'], [VIEWER, 'viewer']]) {
    h.db.raw.prepare('INSERT INTO safety_people (user_id, role, added_by, added_name, created) VALUES (?, ?, ?, ?, ?)').run(u.id, role, OWNER.id, 'Alice', 1);
  }
  const c = {};
  for (const [k, u] of Object.entries({ owner: OWNER, lead: LEAD, manager: MANAGER, reviewer: REVIEWER, viewer: VIEWER, admin: ADMIN, stranger: STRANGER })) c[k] = (await h.login(u)).cookie;
  return { h, c };
}

async function call(h, method, path, cookie, body, extra) {
  const res = await h.api(method, path, cookie, body, extra);
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, body: data };
}

function makeFlag(h, over = {}) {
  return {
    id: randomUUID(),
    server_id: SERVER,
    server_name: 'Test Server',
    channel_id: CHANNEL,
    channel_name: 'general',
    message_id: randomUUID(),
    author_id: AUTHOR,
    author_name: 'Mallory',
    content: 'anyone want to erp',
    files: [],
    matches: [{ id: 'seed:sexual:6', cat: 'sexual', level: 'normal', term: 'erp', start: 15, end: 18 }],
    cat: 'sexual',
    level: 'normal',
    at: h.clock.t,
    edited: false,
    deleted_at: null,
    deleted_how: null,
    repeats: 0,
    context_before: [{ author_id: AUTHOR, author_name: 'Mallory', content: 'hey all', at: h.clock.t - 5000 }],
    context_after: [],
    ...over,
  };
}

async function sync(h, body, secret) {
  const res = await h.bot('POST', '/bot/safety/sync', body, secret);
  return { status: res.status, body: await res.json() };
}

test('the schema applies twice without errors and adds every safety table', () => {
  const h = createHarness();
  const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  h.db.raw.exec(schema);
  h.db.raw.exec(schema);
  const names = h.db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'safety_%' ORDER BY name").all().map((r) => r.name);
  assert.deepEqual(names, ['safety_access_log', 'safety_activity', 'safety_flags', 'safety_helpers', 'safety_keywords', 'safety_people', 'safety_state']);
  for (const stmt of schema.split(';').filter((s) => /safety_/.test(s))) assert.doesNotMatch(stmt, /DROP|ALTER/i);
});

test('the sync endpoint needs the bot secret, POST and a body under 1 MB', async () => {
  const h = createHarness();
  assert.equal((await sync(h, {}, null)).status, 401);
  assert.equal((await sync(h, {}, 'wrong-secret-0123456789-0123456789-0123')).status, 401);
  const get = await h.bot('GET', '/bot/safety/sync');
  assert.equal(get.status, 405);
  const big = await sync(h, { flags: [], pad: 'x'.repeat(SYNC_LIMIT + 10) });
  assert.equal(big.status, 413);
  const empty = await sync(h, {});
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.acked, { flags: [], events: 0, rows: 0 });
  assert.ok(empty.body.config);
});

test('the first sync seeds the default keywords once and sends config only when the version changes', async () => {
  const { h, c } = await setup();
  const first = await sync(h, { v: '' });
  const cfg = first.body.config;
  assert.match(cfg.v, /^[0-9a-f]{16}$/);
  const seeds = defaultKeywords();
  assert.equal(cfg.keywords.length, seeds.length);
  assert.ok(cfg.keywords.some((k) => k.text === 'cheese pizza' && k.kind === 'phrase' && k.level === 'low' && k.unless.includes('dinner')));
  for (const k of cfg.keywords) assert.deepEqual(Object.keys(k).sort(), ['cat', 'id', 'kind', 'level', 'mode', 'plural', 'text', 'unless']);
  assert.deepEqual(cfg.settings, { digest_minutes: 5, dm_per_hour: 6, notify: [SAFETY_LEAD_ID] });
  assert.deepEqual(cfg.helpers, { hq: null, ids: [], time: '09:00', tz: 'UTC', inactive_days: 3, notify: [SAFETY_LEAD_ID] });
  assert.equal(cfg.settings.notify.includes(OWNER.id), false);
  const again = await sync(h, { v: cfg.v });
  assert.equal(again.body.config, undefined);
  const seededRows = h.db.raw.prepare('SELECT COUNT(*) AS n FROM safety_keywords WHERE seed = 1').get().n;
  assert.equal(seededRows, seeds.length);
  const del = await call(h, 'DELETE', `/api/safety/keywords/${encodeURIComponent('seed:sexual:1')}`, c.owner);
  assert.equal(del.status, 200);
  assert.equal(del.body.removed, true);
  const after = await sync(h, { v: cfg.v });
  assert.ok(after.body.config);
  assert.notEqual(after.body.config.v, cfg.v);
  assert.equal(after.body.config.keywords.some((k) => k.id === 'seed:sexual:1'), false);
  advance(h, 60_000);
  await sync(h, { v: '' });
  await call(h, 'GET', '/api/safety/keywords', c.owner);
  assert.equal(h.db.raw.prepare("SELECT COUNT(*) AS n FROM safety_keywords WHERE id = 'seed:sexual:1'").get().n, 0);
});

test('flags store once, retries are idempotent and bad items are ignored but acked', async () => {
  const { h, c } = await setup();
  const f = makeFlag(h);
  const bad = { ...makeFlag(h), cat: 'nope' };
  const junk = { nope: true };
  const res = await sync(h, { v: '', flags: [f, bad, junk] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.acked.flags, [f.id, bad.id]);
  assert.equal(res.body.ignored, 2);
  const retry = await sync(h, { v: '', flags: [f, { ...f, id: randomUUID() }] });
  assert.equal(retry.body.acked.flags.length, 2);
  assert.equal(h.db.raw.prepare('SELECT COUNT(*) AS n FROM safety_flags').get().n, 1);
  const list = await call(h, 'GET', '/api/safety/flags', c.viewer);
  assert.equal(list.status, 200);
  assert.equal(list.body.flags.length, 1);
  const out = list.body.flags[0];
  assert.equal(out.content, 'anyone want to erp');
  assert.deepEqual(out.matches[0], { id: 'seed:sexual:6', cat: 'sexual', level: 'normal', term: 'erp', start: 15, end: 18 });
  assert.equal(out.link, `https://www.yapper.website/?server=${SERVER}&channel=${CHANNEL}&msg=${f.message_id}`);
  assert.equal(out.context.before[0].content, 'hey all');
  assert.equal(out.status, 'open');
  assert.equal(list.body.counts.open, 1);
});

test('flag fields are clipped and times are clamped', () => {
  const t = Date.UTC(2026, 10, 1);
  const f = cleanFlag({
    id: randomUUID(), server_id: SERVER, channel_id: CHANNEL, message_id: randomUUID(), cat: 'slur', level: 'high',
    content: 'z'.repeat(5000), server_name: 's'.repeat(300), author_name: 'a\u0000b'.repeat(50), author_id: 'not ok!',
    matches: [{ cat: 'slur', level: 'high', term: 'zz', start: 0, end: 2 }, { cat: 'slur', level: 'high', term: 'zz', start: 4990, end: 4999 }, { cat: 'x', level: 'high', start: 0, end: 1 }],
    files: ['a.png', 'b.png', 'c.png', 'd.png', 'e.png'], at: t + DAY, deleted_at: t - 30 * DAY, deleted_how: 'weird', repeats: 99999,
    context_before: [{ content: 'q'.repeat(400) }, { content: 'b' }, { content: 'c' }, { content: 'd' }],
  }, t);
  assert.equal(f.content.length, 4000);
  assert.equal(f.server_name.length, 100);
  assert.equal(f.author_id, null);
  assert.equal(f.matches.length, 1);
  assert.equal(f.files.length, 4);
  assert.equal(f.at, t + 5 * MINUTE);
  assert.equal(f.deleted_at, t - 7 * DAY);
  assert.equal(f.deleted_how, 'single');
  assert.equal(f.repeats, 10000);
  assert.equal(f.context.before.length, 3);
  assert.equal(f.context.before[0].content.length, 300);
  assert.equal(clampAt(NaN, t), t);
});

test('delete, bulk delete, edit and repeat events update the stored flag by id or message id', async () => {
  const { h, c } = await setup();
  const a = makeFlag(h);
  const b = makeFlag(h);
  const d = makeFlag(h, { deleted_at: h.clock.t, deleted_how: 'single' });
  await sync(h, { flags: [a, b, d] });
  const events = [
    { kind: 'deleted', flag_id: a.id, message_id: a.message_id, at: h.clock.t + 1000 },
    { kind: 'bulk_deleted', flag_id: randomUUID(), message_id: b.message_id, at: h.clock.t + 2000 },
    { kind: 'edited', flag_id: a.id, message_id: a.message_id, at: h.clock.t + 500, content: 'nvm' },
    { kind: 'repeat', flag_id: a.id, message_id: a.message_id, at: h.clock.t, count: 4 },
    { kind: 'repeat', flag_id: a.id, message_id: a.message_id, at: h.clock.t, count: 2 },
    { kind: 'unknown', flag_id: a.id },
  ];
  const res = await sync(h, { events });
  assert.equal(res.body.acked.events, 6);
  assert.equal(res.body.ignored, 1);
  const list = (await call(h, 'GET', '/api/safety/flags', c.owner)).body.flags;
  const byId = new Map(list.map((f) => [f.id, f]));
  assert.deepEqual(byId.get(a.id).deleted, { at: h.clock.t + 1000, how: 'single' });
  assert.deepEqual(byId.get(a.id).edited, { at: h.clock.t + 500, content: 'nvm' });
  assert.equal(byId.get(a.id).repeats, 4);
  assert.equal(byId.get(b.id).deleted.how, 'bulk');
  assert.equal(byId.get(d.id).deleted.how, 'single');
  const editedFlag = makeFlag(h, { edited: true });
  await sync(h, { flags: [editedFlag] });
  const one = await call(h, 'GET', `/api/safety/flags/${editedFlag.id}`, c.viewer);
  assert.equal(one.status, 200);
  assert.deepEqual(one.body.flag.edited, { at: editedFlag.at, content: null });
});

test('after-context lines sent on a retry fill in the stored flag', async () => {
  const { h, c } = await setup();
  const f = makeFlag(h);
  await sync(h, { flags: [f] });
  await sync(h, { flags: [{ ...f, context_after: [{ author_id: AUTHOR, author_name: 'Mallory', content: 'jk', at: h.clock.t + 1000 }] }] });
  const one = await call(h, 'GET', `/api/safety/flags/${f.id}`, c.viewer);
  assert.equal(one.body.flag.context.after[0].content, 'jk');
});

test('the bot status shows on the flags page and goes stale after ten minutes', async () => {
  const { h, c } = await setup();
  await sync(h, { status: { version: 'YapOS 1.0', servers: 3, outbox: 0, dropped: 0, overflow: 0, dm: { ok: false, last_ok_at: null, failing_since: h.clock.t - 1000, error: "Yapin' refused the DM (DMs may be off)" }, summary: { last_day: '2026-11-11', ok: true, error: null }, hq: { id: SERVER, name: 'HQ', found: true } } });
  let list = await call(h, 'GET', '/api/safety/flags', c.viewer);
  assert.equal(list.body.bot.servers, 3);
  assert.equal(list.body.bot.dm.ok, false);
  assert.equal(list.body.bot.stale, false);
  advance(h, 11 * MINUTE);
  list = await call(h, 'GET', '/api/safety/flags', c.viewer);
  assert.equal(list.body.bot.stale, true);
});

const ROUTES = [
  ['GET', '/api/safety/me', null, 'viewer'],
  ['GET', '/api/safety/flags', null, 'viewer'],
  ['GET', '/api/safety/keywords', null, 'viewer'],
  ['GET', '/api/safety/people', null, 'viewer'],
  ['POST', '/api/safety/keywords/test', { text: 'anyone want to erp' }, 'manager'],
  ['GET', '/api/safety/settings', null, 'manager'],
  ['GET', '/api/safety/log', null, 'lead'],
  ['GET', '/api/safety/helpers', null, 'helpers'],
];

const RANK = { viewer: 1, reviewer: 2, manager: 3, lead: 4, owner: 5 };

test('every safety route checks the role on the server', async () => {
  const { h, c } = await setup();
  const roles = { owner: 'owner', lead: 'lead', manager: 'manager', reviewer: 'reviewer', viewer: 'viewer', admin: 'reviewer', stranger: null };
  for (const [who, role] of Object.entries(roles)) {
    advance(h, 61_000);
    for (const [method, path, body, min] of ROUTES) {
      const res = await call(h, method, path, c[who], body || undefined);
      let allowed;
      if (min === 'helpers') allowed = role === 'owner' || role === 'lead';
      else allowed = Boolean(role) && RANK[role] >= RANK[min];
      if (allowed) assert.equal(res.status, 200, `${who} ${method} ${path}`);
      else {
        assert.equal(res.status, 403, `${who} ${method} ${path}`);
        if (!role || min === 'helpers') assert.equal(res.body.error, 'no_access', `${who} ${path}`);
      }
    }
  }
  assert.equal((await call(h, 'GET', '/api/safety/flags', null)).status, 401);
});

test('the access helper ranks people and treats Party admins as reviewers', async () => {
  const { h } = await setup();
  assert.deepEqual(await safetyAccess(h.env, OWNER.id), { role: 'owner', helpers: true });
  assert.deepEqual(await safetyAccess(h.env, LEAD.id.toUpperCase()), { role: 'lead', helpers: true });
  assert.deepEqual(await safetyAccess(h.env, MANAGER.id), { role: 'manager', helpers: false });
  assert.deepEqual(await safetyAccess(h.env, ADMIN.id), { role: 'reviewer', helpers: false });
  assert.deepEqual(await safetyAccess(h.env, STRANGER.id), { role: null, helpers: false });
  h.db.raw.prepare("INSERT INTO safety_people (user_id, role, added_by, created) VALUES (?, 'viewer', ?, 1)").run(ADMIN.id, OWNER.id);
  assert.equal((await safetyAccess(h.env, ADMIN.id)).role, 'reviewer');
  const other = createHarness({ PARTY_OWNER_ID: OWNER.id, SAFETY_LEAD_ID: MANAGER.id });
  assert.equal((await safetyAccess(other.env, MANAGER.id)).role, 'lead');
  assert.equal((await safetyAccess(other.env, SAFETY_LEAD_ID)).role, null);
});

test('/api/me says which safety pages someone can open', async () => {
  const { h, c } = await setup();
  await sync(h, { flags: [makeFlag(h), makeFlag(h)] });
  const me = async (cookie) => (await call(h, 'GET', '/api/me', cookie)).body;
  assert.deepEqual([(await me(c.owner)).safety, (await me(c.owner)).safetyHelpers, (await me(c.owner)).safetyOpen], ['owner', true, 2]);
  assert.equal((await me(c.lead)).safety, 'lead');
  assert.equal((await me(c.lead)).safetyHelpers, true);
  assert.equal((await me(c.admin)).safety, 'reviewer');
  assert.equal((await me(c.admin)).safetyHelpers, false);
  assert.equal((await me(c.viewer)).safety, 'viewer');
  const stranger = await me(c.stranger);
  assert.equal(stranger.safety, null);
  assert.equal(stranger.safetyHelpers, false);
  assert.equal('safetyOpen' in stranger, false);
});

test('changes need the CSRF headers', async () => {
  const { h, c } = await setup();
  const res = await call(h, 'POST', '/api/safety/keywords', c.owner, { cat: 'custom', text: 'zorbix' }, { Origin: 'https://evil.example', 'X-YapOS': '1' });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'forbidden');
  const noHeader = await call(h, 'PATCH', '/api/safety/settings', c.owner, { retention_days: 30 }, { 'X-YapOS': null });
  assert.equal(noHeader.status, 403);
});

test('keywords: add, duplicate, swear guard, force for the owner and lead only, edit, toggle and test', async () => {
  const { h, c } = await setup();
  const add = await call(h, 'POST', '/api/safety/keywords', c.manager, { cat: 'custom', text: 'Zorbix' });
  assert.equal(add.status, 201);
  const added = add.body.keywords.find((k) => k.id === add.body.added);
  assert.equal(added.text, 'Zorbix');
  assert.equal(added.kind, 'term');
  assert.equal(added.added_name, 'Mana');
  const dup = await call(h, 'POST', '/api/safety/keywords', c.manager, { cat: 'sexual', text: 'z0rbiiix' });
  assert.equal(dup.status, 409, 'leet and stretched letters give the same key');
  assert.equal(dup.body.error, 'duplicate');
  const dup2 = await call(h, 'POST', '/api/safety/keywords', c.manager, { cat: 'sexual', text: 'ZORBIX' });
  assert.equal(dup2.status, 409);
  assert.equal(dup2.body.error, 'duplicate');
  const swear = await call(h, 'POST', '/api/safety/keywords', c.manager, { cat: 'custom', text: 'bitch' });
  assert.equal(swear.status, 409);
  assert.equal(swear.body.error, 'is_swear');
  assert.equal(swear.body.message, 'Swearing is allowed on YapOS. That word is a swear, not a slur or sexual term.');
  assert.equal(swear.body.can_force, false);
  const forcedByManager = await call(h, 'POST', '/api/safety/keywords', c.manager, { cat: 'custom', text: 'bitch', force: true });
  assert.equal(forcedByManager.status, 409);
  const swearLead = await call(h, 'POST', '/api/safety/keywords', c.lead, { cat: 'custom', text: 'bitch' });
  assert.equal(swearLead.body.can_force, true);
  const forced = await call(h, 'POST', '/api/safety/keywords', c.lead, { cat: 'custom', text: 'bitch', force: true });
  assert.equal(forced.status, 201);
  const broad = await call(h, 'POST', '/api/safety/keywords', c.manager, { cat: 'custom', text: 'pizza' });
  assert.equal(broad.status, 400);
  assert.equal(broad.body.error, 'too_broad');
  const phrase = await call(h, 'POST', '/api/safety/keywords', c.manager, { cat: 'custom', text: 'plimtoo zorbak', unless: 'menu, Recipe' });
  assert.equal(phrase.status, 201);
  const ph = phrase.body.keywords.find((k) => k.id === phrase.body.added);
  assert.equal(ph.kind, 'phrase');
  assert.deepEqual(ph.unless, ['menu', 'recipe']);
  const viewerAdd = await call(h, 'POST', '/api/safety/keywords', c.viewer, { cat: 'custom', text: 'plimtoo' });
  assert.equal(viewerAdd.status, 403);
  const reviewerAdd = await call(h, 'POST', '/api/safety/keywords', c.reviewer, { cat: 'custom', text: 'plimtoo' });
  assert.equal(reviewerAdd.status, 403);
  const off = await call(h, 'PATCH', `/api/safety/keywords/${added.id}`, c.manager, { enabled: false });
  assert.equal(off.status, 200);
  assert.equal(off.body.keywords.find((k) => k.id === added.id).enabled, false);
  const swearEditOff = await call(h, 'PATCH', `/api/safety/keywords/${forced.body.added}`, c.manager, { enabled: false });
  assert.equal(swearEditOff.status, 200, 'toggling a forced swear does not re-check it');
  const edit = await call(h, 'PATCH', `/api/safety/keywords/${added.id}`, c.manager, { text: 'zorbixa', level: 'high', mode: 'prefix' });
  assert.equal(edit.status, 200);
  const edited = edit.body.keywords.find((k) => k.id === added.id);
  assert.deepEqual([edited.text, edited.level, edited.mode], ['zorbixa', 'high', 'prefix']);
  await call(h, 'PATCH', `/api/safety/keywords/${added.id}`, c.manager, { enabled: true });
  const tested = await call(h, 'POST', '/api/safety/keywords/test', c.manager, { text: 'look at zorbixathing and erp now' });
  assert.equal(tested.status, 200);
  const terms = tested.body.matches.map((m) => m.term).sort();
  assert.deepEqual(terms, ['erp', 'zorbixa']);
  assert.equal(tested.body.matches.find((m) => m.term === 'erp').text, 'erp');
  const clean = await call(h, 'POST', '/api/safety/keywords/test', c.manager, { text: 'what the fuck, this is shit' });
  assert.deepEqual(clean.body.matches, []);
  const tooLong = await call(h, 'POST', '/api/safety/keywords/test', c.manager, { text: 'x'.repeat(4001) });
  assert.equal(tooLong.status, 400);
  const bad = await call(h, 'POST', '/api/safety/keywords', c.manager, { cat: 'nope', text: 'zorbix' });
  assert.equal(bad.status, 400);
  const unknown = await call(h, 'POST', '/api/safety/keywords', c.manager, { cat: 'custom', text: 'zorbix', evil: 1 });
  assert.equal(unknown.status, 400);
  const del = await call(h, 'DELETE', `/api/safety/keywords/${added.id}`, c.manager);
  assert.equal(del.body.removed, true);
  const gone = await call(h, 'DELETE', `/api/safety/keywords/${added.id}`, c.manager);
  assert.equal(gone.body.removed, false);
  const cfg = (await sync(h, { v: '' })).body.config;
  assert.equal(cfg.keywords.some((k) => k.text === 'zorbixa'), false);
  assert.ok(cfg.keywords.some((k) => k.text === 'plimtoo zorbak'));
  assert.equal(cfg.keywords.some((k) => k.id === forced.body.added), false, 'turned off keywords are not sent');
});

test('regex keywords are owner only and go through the ReDoS and broadness checks', async () => {
  const { h, c } = await setup();
  const byLead = await call(h, 'POST', '/api/safety/keywords', c.lead, { cat: 'custom', kind: 'regex', text: 'zor+bix' });
  assert.equal(byLead.status, 403);
  const ok = await call(h, 'POST', '/api/safety/keywords', c.owner, { cat: 'custom', kind: 'regex', text: 'zor+bix' });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.can_regex, true);
  const id = ok.body.added;
  assert.equal(ok.body.keywords.find((k) => k.id === id).mode, 'word');
  const slow = await call(h, 'POST', '/api/safety/keywords', c.owner, { cat: 'custom', kind: 'regex', text: '(a+)+$' });
  assert.equal(slow.status, 400);
  assert.ok(['too_slow', 'nested', 'bad_pattern', 'too_broad'].includes(slow.body.error), slow.body.error);
  assert.match(slow.body.message, /\S/);
  const broad = await call(h, 'POST', '/api/safety/keywords', c.owner, { cat: 'custom', kind: 'regex', text: 'e' });
  assert.equal(broad.status, 400);
  const broken = await call(h, 'POST', '/api/safety/keywords', c.owner, { cat: 'custom', kind: 'regex', text: '(zorbix' });
  assert.equal(broken.status, 400);
  const managerEdit = await call(h, 'PATCH', `/api/safety/keywords/${id}`, c.manager, { enabled: false });
  assert.equal(managerEdit.status, 403);
  const managerDelete = await call(h, 'DELETE', `/api/safety/keywords/${id}`, c.manager);
  assert.equal(managerDelete.status, 403);
  const managerToRegex = await call(h, 'POST', '/api/safety/keywords', c.manager, { cat: 'custom', kind: 'regex', text: 'plim+too' });
  assert.equal(managerToRegex.status, 403);
  const seen = await call(h, 'GET', '/api/safety/keywords', c.viewer);
  assert.equal(seen.body.can_regex, false);
  assert.equal(seen.body.can_edit, false);
  assert.ok(seen.body.keywords.some((k) => k.kind === 'regex'));
});

test('keyword limits are enforced', async () => {
  const { h, c } = await setup();
  await call(h, 'GET', '/api/safety/keywords', c.owner);
  const have = h.db.raw.prepare("SELECT COUNT(*) AS n FROM safety_keywords WHERE kind != 'regex'").get().n;
  const insert = h.db.raw.prepare("INSERT INTO safety_keywords (id, cat, kind, text, key, added_by, created, updated) VALUES (?, 'custom', 'term', ?, ?, 'x', 1, 1)");
  for (let i = have; i < 500; i++) insert.run(`fill${i}`, `fill${i}`, `term:word:fill${i}`);
  const full = await call(h, 'POST', '/api/safety/keywords', c.owner, { cat: 'custom', text: 'zorbix' });
  assert.equal(full.status, 409);
  assert.equal(full.body.error, 'too_many');
  const insertRe = h.db.raw.prepare("INSERT INTO safety_keywords (id, cat, kind, text, key, added_by, created, updated) VALUES (?, 'custom', 'regex', ?, ?, 'x', 1, 1)");
  for (let i = 0; i < 50; i++) insertRe.run(`re${i}`, `zz${i}q`, `re:zz${i}q`);
  const fullRe = await call(h, 'POST', '/api/safety/keywords', c.owner, { cat: 'custom', kind: 'regex', text: 'zor+bix' });
  assert.equal(fullRe.status, 409);
  const long = await call(h, 'POST', '/api/safety/keywords', c.owner, { cat: 'custom', text: 'z'.repeat(61) });
  assert.equal(long.status, 400);
});

test('flags filter by status, category, server and search, and page with a cursor', async () => {
  const { h, c } = await setup();
  const flags = [];
  for (let i = 0; i < 60; i++) {
    flags.push(makeFlag(h, { at: h.clock.t + i, cat: i % 3 === 0 ? 'slur' : 'sexual', server_id: i % 2 ? SERVER : OTHER_SERVER, server_name: i % 2 ? 'Odd' : 'Even', author_name: i === 7 ? 'Special Person' : 'Mallory' }));
  }
  for (let i = 0; i < 60; i += 50) {
    await sync(h, { flags: flags.slice(i, i + 50) });
    advance(h, 1000);
  }
  const page1 = await call(h, 'GET', '/api/safety/flags', c.viewer);
  assert.equal(page1.body.flags.length, FLAGS_PAGE);
  assert.ok(page1.body.next);
  const page2 = await call(h, 'GET', `/api/safety/flags?before=${encodeURIComponent(page1.body.next)}`, c.viewer);
  assert.equal(page2.body.flags.length, 10);
  assert.equal(page2.body.next, null);
  const all = new Set([...page1.body.flags, ...page2.body.flags].map((f) => f.id));
  assert.equal(all.size, 60);
  const slurs = await call(h, 'GET', '/api/safety/flags?cat=slur', c.viewer);
  assert.equal(slurs.body.flags.length, 20);
  const odd = await call(h, 'GET', `/api/safety/flags?server=${SERVER}`, c.viewer);
  assert.equal(odd.body.flags.length, 30);
  assert.deepEqual(odd.body.servers.map((s) => s.count), [30, 30]);
  const found = await call(h, 'GET', '/api/safety/flags?q=special', c.viewer);
  assert.equal(found.body.flags.length, 1);
  const byAuthor = await call(h, 'GET', `/api/safety/flags?q=${AUTHOR}`, c.viewer);
  assert.equal(byAuthor.body.flags.length, 50);
  const likeSafe = await call(h, 'GET', '/api/safety/flags?q=%25', c.viewer);
  assert.equal(likeSafe.body.flags.length, 0);
  assert.equal((await call(h, 'GET', '/api/safety/flags?status=nope', c.viewer)).status, 400);
  assert.equal((await call(h, 'GET', '/api/safety/flags?cat=nope', c.viewer)).status, 400);
  assert.equal((await call(h, 'GET', '/api/safety/flags?before=garbage', c.viewer)).status, 400);
});

test('reviewers set status and notes, bulk changes work and viewers are read only', async () => {
  const { h, c } = await setup();
  const flags = [makeFlag(h), makeFlag(h), makeFlag(h)];
  await sync(h, { flags });
  const viewerTry = await call(h, 'PATCH', `/api/safety/flags/${flags[0].id}`, c.viewer, { status: 'reviewed' });
  assert.equal(viewerTry.status, 403);
  const reviewed = await call(h, 'PATCH', `/api/safety/flags/${flags[0].id}`, c.admin, { status: 'action_taken', note: 'Told the server owner.' });
  assert.equal(reviewed.status, 200);
  assert.equal(reviewed.body.flag.status, 'action_taken');
  assert.equal(reviewed.body.flag.note, 'Told the server owner.');
  assert.equal(reviewed.body.flag.review.name, 'Party Admin');
  const noteOnly = await call(h, 'PATCH', `/api/safety/flags/${flags[0].id}`, c.reviewer, { note: null });
  assert.equal(noteOnly.body.flag.status, 'action_taken');
  assert.equal(noteOnly.body.flag.note, null);
  assert.equal((await call(h, 'PATCH', `/api/safety/flags/${flags[0].id}`, c.reviewer, { status: 'done' })).status, 400);
  assert.equal((await call(h, 'PATCH', `/api/safety/flags/${flags[0].id}`, c.reviewer, { note: 'x'.repeat(501) })).status, 400);
  assert.equal((await call(h, 'PATCH', `/api/safety/flags/${randomUUID()}`, c.reviewer, { status: 'reviewed' })).status, 404);
  assert.equal((await call(h, 'GET', '/api/safety/flags/not-a-flag', c.reviewer)).status, 400);
  const bulk = await call(h, 'POST', '/api/safety/flags/bulk', c.reviewer, { ids: [flags[1].id, flags[2].id], status: 'false_positive' });
  assert.equal(bulk.status, 200);
  assert.equal(bulk.body.changed, 2);
  assert.equal((await call(h, 'POST', '/api/safety/flags/bulk', c.reviewer, { ids: Array.from({ length: 101 }, () => randomUUID()), status: 'reviewed' })).status, 400);
  assert.equal((await call(h, 'POST', '/api/safety/flags/bulk', c.viewer, { ids: [flags[1].id], status: 'reviewed' })).status, 403);
  const counts = (await call(h, 'GET', '/api/safety/flags?status=all', c.viewer)).body.counts;
  assert.deepEqual(counts, { open: 0, reviewed: 0, false_positive: 2, action_taken: 1 });
  const big = Array.from({ length: 100 }, () => randomUUID());
  big[0] = flags[1].id;
  const bigBulk = await call(h, 'POST', '/api/safety/flags/bulk', c.reviewer, { ids: big, status: 'reviewed' });
  assert.equal(bigBulk.body.changed, 1);
  const bulkLogs = h.db.raw.prepare("SELECT detail FROM safety_access_log WHERE action = 'flag_bulk' ORDER BY created, rowid").all().map((r) => JSON.parse(r.detail));
  assert.deepEqual(bulkLogs[0], { status: 'false_positive', count: 2, ids: [flags[1].id, flags[2].id] });
  assert.equal(bulkLogs[1].count, 100);
  assert.equal(bulkLogs[1].ids.length, 20);
  assert.equal(bulkLogs[1].ids[0], flags[1].id);
  assert.equal(bulkLogs[1].more, 80);
});

test('the access log records changes and views, coalesces repeat views and never copies flag text', async () => {
  const { h, c } = await setup();
  const f = makeFlag(h, { content: 'anyone want to erp tonight' });
  await sync(h, { flags: [f] });
  await call(h, 'GET', '/api/safety/flags', c.reviewer);
  await call(h, 'GET', '/api/safety/flags', c.reviewer);
  await call(h, 'GET', `/api/safety/flags/${f.id}`, c.reviewer);
  await call(h, 'PATCH', `/api/safety/flags/${f.id}`, c.reviewer, { status: 'reviewed', note: 'secret note' });
  advance(h, 11 * MINUTE);
  await call(h, 'GET', '/api/safety/flags', c.reviewer);
  const rows = h.db.raw.prepare('SELECT actor_id, area, action, target, detail FROM safety_access_log ORDER BY created, rowid').all();
  const views = rows.filter((r) => r.action === 'flags_list' && r.actor_id === REVIEWER.id);
  assert.equal(views.length, 2);
  assert.ok(rows.some((r) => r.action === 'flag_view' && r.target === f.id));
  const change = rows.find((r) => r.action === 'flag_status');
  assert.deepEqual(JSON.parse(change.detail), { status: 'reviewed', from: 'open', note: 'set' });
  for (const r of rows) {
    assert.doesNotMatch(String(r.detail), /erp|secret/);
    assert.doesNotMatch(String(r.target), /erp/);
  }
  const log = await call(h, 'GET', '/api/safety/log', c.lead);
  assert.equal(log.status, 200);
  assert.ok(log.body.entries.length >= 4);
  assert.equal(log.body.entries[0].created >= log.body.entries[log.body.entries.length - 1].created, true);
  const onlyFlags = await call(h, 'GET', '/api/safety/log?area=flags', c.owner);
  assert.ok(onlyFlags.body.entries.every((e) => e.area === 'flags'));
  assert.equal((await call(h, 'GET', '/api/safety/log?area=nope', c.owner)).status, 400);
  assert.equal((await call(h, 'GET', '/api/safety/log', c.manager)).status, 403);
  const ins = h.db.raw.prepare("INSERT INTO safety_access_log (id, actor_id, actor_name, area, action, target, detail, created) VALUES (?, 'x', 'X', 'flags', 'flag_view', NULL, NULL, ?)");
  for (let i = 0; i < 60; i++) ins.run(`fill${String(i).padStart(3, '0')}`, 1000 + i);
  const p1 = await call(h, 'GET', '/api/safety/log?area=flags', c.owner);
  assert.equal(p1.body.entries.length, 50);
  const p2 = await call(h, 'GET', `/api/safety/log?area=flags&before=${encodeURIComponent(p1.body.next)}`, c.owner);
  assert.ok(p2.body.entries.length > 0);
  assert.equal(new Set([...p1.body.entries, ...p2.body.entries].map((e) => e.id)).size, p1.body.entries.length + p2.body.entries.length);
});

test('people: managers add viewers and reviewers, only Shizu and the owner handle managers, and nobody adds the owner or Shizu', async () => {
  const { h, c } = await setup();
  const NEW = 'bbbbbbbb-0000-4000-8000-000000000001';
  const list = await call(h, 'GET', '/api/safety/people', c.viewer);
  assert.equal(list.status, 200);
  assert.equal(list.body.lead.id, SAFETY_LEAD_ID);
  assert.equal(list.body.owner.id, OWNER.id);
  assert.deepEqual(list.body.party_admins.map((p) => p.id), [ADMIN.id]);
  assert.equal(list.body.can_manage, false);
  assert.equal((await call(h, 'POST', '/api/safety/people', c.reviewer, { user_id: NEW, role: 'viewer' })).status, 403);
  const add = await call(h, 'POST', '/api/safety/people', c.manager, { user_id: NEW.toUpperCase(), role: 'reviewer' });
  assert.equal(add.status, 201);
  assert.equal(add.body.people.find((p) => p.id === NEW).role, 'reviewer');
  assert.equal((await call(h, 'POST', '/api/safety/people', c.manager, { user_id: NEW, role: 'manager' })).status, 403);
  const leadPromote = await call(h, 'POST', '/api/safety/people', c.lead, { user_id: NEW, role: 'manager' });
  assert.equal(leadPromote.status, 200);
  assert.equal(leadPromote.body.can_add_managers, true);
  assert.equal(add.body.can_add_managers, false);
  assert.equal((await call(h, 'POST', '/api/safety/people', c.manager, { user_id: MANAGER.id, role: 'viewer' })).status, 403);
  assert.equal((await call(h, 'DELETE', `/api/safety/people/${MANAGER.id}`, c.manager)).status, 403);
  assert.equal((await call(h, 'POST', '/api/safety/people', c.manager, { user_id: OWNER.id, role: 'viewer' })).body.error, 'is_owner');
  assert.equal((await call(h, 'POST', '/api/safety/people', c.manager, { user_id: SAFETY_LEAD_ID, role: 'viewer' })).body.error, 'is_lead');
  assert.equal((await call(h, 'POST', '/api/safety/people', c.manager, { user_id: 'nope', role: 'viewer' })).status, 400);
  assert.equal((await call(h, 'POST', '/api/safety/people', c.manager, { user_id: NEW, role: 'king' })).status, 400);
  const promote = await call(h, 'POST', '/api/safety/people', c.owner, { user_id: NEW, role: 'manager' });
  assert.equal(promote.status, 200);
  assert.equal(promote.body.people.find((p) => p.id === NEW).role, 'manager');
  const removed = await call(h, 'DELETE', `/api/safety/people/${NEW}`, c.owner);
  assert.equal(removed.body.removed, true);
  const removeViewer = await call(h, 'DELETE', `/api/safety/people/${VIEWER.id}`, c.manager);
  assert.equal(removeViewer.body.removed, true);
  assert.equal((await call(h, 'GET', '/api/safety/flags', c.viewer)).status, 403);
  const actions = h.db.raw.prepare("SELECT action FROM safety_access_log WHERE area = 'people' ORDER BY created, rowid").all().map((r) => r.action);
  assert.deepEqual(actions, ['person_add', 'person_role', 'person_remove', 'person_remove']);
});

test('settings: managers read, Shizu and the owner write, and only the owner changes who gets DMs', async () => {
  const { h, c } = await setup();
  const read = await call(h, 'GET', '/api/safety/settings', c.manager);
  assert.equal(read.status, 200);
  assert.deepEqual(read.body.settings, { retention_days: 90, digest_minutes: 5, dm_per_hour: 6, notify: [SAFETY_LEAD_ID] });
  assert.equal(read.body.can_edit, false);
  assert.equal(read.body.bot, null, 'no check in yet');
  await sync(h, { status: { version: 'YapOS 1.0', servers: 2, outbox: 0, dropped: 0, overflow: 0, dm: { ok: true, last_ok_at: null, failing_since: null, error: null }, summary: { last_day: null, ok: true, error: null }, hq: { id: SERVER, name: 'HQ', found: true } } });
  const seen = await call(h, 'GET', '/api/safety/settings', c.manager);
  assert.equal(seen.body.bot.servers, 2, 'the settings tab shows the connection even when opened first');
  assert.equal(seen.body.bot.hq, undefined, 'helper details stay with the owner and Shizu');
  assert.equal((await call(h, 'PATCH', '/api/safety/settings', c.manager, { retention_days: 30 })).status, 403);
  const lead = await call(h, 'PATCH', '/api/safety/settings', c.lead, { retention_days: 30, digest_minutes: 10, dm_per_hour: 2 });
  assert.equal(lead.status, 200);
  assert.deepEqual(lead.body.settings, { retention_days: 30, digest_minutes: 10, dm_per_hour: 2, notify: [SAFETY_LEAD_ID] });
  assert.equal((await call(h, 'PATCH', '/api/safety/settings', c.lead, { notify: [SAFETY_LEAD_ID, OWNER.id] })).status, 403);
  assert.equal((await call(h, 'PATCH', '/api/safety/settings', c.lead, { notify: [SAFETY_LEAD_ID] })).status, 200);
  assert.equal((await call(h, 'PATCH', '/api/safety/settings', c.lead, { retention_days: 6 })).status, 400);
  assert.equal((await call(h, 'PATCH', '/api/safety/settings', c.lead, { dm_per_hour: 31 })).status, 400);
  assert.equal((await call(h, 'PATCH', '/api/safety/settings', c.lead, { digest_minutes: 1.5 })).status, 400);
  assert.equal((await call(h, 'PATCH', '/api/safety/settings', c.lead, {})).status, 400);
  const owner = await call(h, 'PATCH', '/api/safety/settings', c.owner, { notify: [SAFETY_LEAD_ID, OWNER.id] });
  assert.equal(owner.status, 200);
  assert.equal((await call(h, 'PATCH', '/api/safety/settings', c.owner, { notify: Array.from({ length: 6 }, () => randomUUID()) })).status, 400);
  const cfg = (await sync(h, { v: '' })).body.config;
  assert.deepEqual(cfg.settings, { digest_minutes: 10, dm_per_hour: 2, notify: [SAFETY_LEAD_ID, OWNER.id] });
  const state = JSON.parse(h.db.raw.prepare("SELECT value FROM safety_state WHERE key = 'settings'").get().value);
  assert.equal(state.seeded, true);
});

test('cron deletes flags, activity and access log rows by their retention', async () => {
  const { h, c } = await setup();
  const old = makeFlag(h);
  await sync(h, { flags: [old] });
  await call(h, 'PATCH', '/api/safety/settings', c.lead, { retention_days: 7 });
  h.db.raw.prepare('INSERT INTO safety_activity (server_id, user_id, hour, messages, voice_seconds) VALUES (?, ?, ?, 1, 0)').run(SERVER, AUTHOR, Math.floor((h.clock.t - 91 * DAY) / HOUR));
  h.db.raw.prepare('INSERT INTO safety_activity (server_id, user_id, hour, messages, voice_seconds) VALUES (?, ?, ?, 1, 0)').run(SERVER, AUTHOR, Math.floor((h.clock.t - 2 * DAY) / HOUR));
  h.db.raw.prepare("INSERT INTO safety_access_log (id, actor_id, area, action, created) VALUES ('old', 'x', 'flags', 'flags_list', ?)").run(h.clock.t - 366 * DAY);
  advance(h, 6 * DAY);
  let removed = await cleanup(h.db, h.clock.t);
  assert.equal(removed.safetyFlags, 0);
  assert.equal(removed.safetyActivity, 1);
  assert.equal(removed.safetyAccessLog, 1);
  advance(h, 2 * DAY);
  removed = await cleanup(h.db, h.clock.t);
  assert.equal(removed.safetyFlags, 1);
  assert.equal(h.db.raw.prepare('SELECT COUNT(*) AS n FROM safety_activity').get().n, 1);
});

test('unknown safety routes and methods are refused', async () => {
  const { h, c } = await setup();
  assert.equal((await call(h, 'GET', '/api/safety/nope', c.owner)).status, 404);
  assert.equal((await call(h, 'DELETE', '/api/safety/flags', c.owner)).status, 405);
  assert.equal((await call(h, 'PUT', '/api/safety/settings', c.owner, {})).status, 405);
  assert.equal((await call(h, 'GET', '/api/safety/keywords/test', c.owner)).status, 405);
  assert.equal((await call(h, 'POST', '/api/safety/flags/bulk/x', c.owner, {})).status, 404);
});

test('every safety change checks the role on the server before touching anything', async () => {
  const { h, c } = await setup();
  const roles = { owner: 'owner', lead: 'lead', manager: 'manager', reviewer: 'reviewer', viewer: 'viewer', admin: 'reviewer', stranger: null };
  const missingFlag = randomUUID();
  let n = 0;
  for (const [who, role] of Object.entries(roles)) {
    advance(h, 61_000);
    n += 1;
    const tag = 'abcdefg'[n - 1];
    const person = `bbbbbbbb-0000-4000-8000-00000000000${n}`;
    const routes = [
      ['PATCH', `/api/safety/flags/${missingFlag}`, { status: 'reviewed' }, 'reviewer', 404],
      ['POST', '/api/safety/flags/bulk', { ids: [missingFlag], status: 'reviewed' }, 'reviewer', 200],
      ['POST', '/api/safety/keywords', { cat: 'custom', text: `zorbixq${tag}` }, 'manager', 201],
      ['PATCH', '/api/safety/keywords/kw_missing', { level: 'high' }, 'manager', 404],
      ['DELETE', '/api/safety/keywords/kw_missing', null, 'manager', 200],
      ['POST', '/api/safety/people', { user_id: person, role: 'viewer' }, 'manager', 201],
      ['DELETE', `/api/safety/people/${randomUUID()}`, null, 'manager', 200],
      ['PATCH', '/api/safety/settings', { retention_days: 30 + n }, 'lead', 200],
    ];
    for (const [method, path, body, min, okStatus] of routes) {
      const res = await call(h, method, path, c[who], body || undefined);
      const allowed = Boolean(role) && RANK[role] >= RANK[min];
      if (allowed) assert.equal(res.status, okStatus, `${who} ${method} ${path}`);
      else {
        assert.equal(res.status, 403, `${who} ${method} ${path}`);
        assert.equal(res.body.error, role ? 'not_allowed' : 'no_access', `${who} ${method} ${path}`);
      }
    }
  }
  const people = h.db.raw.prepare("SELECT user_id FROM safety_people WHERE user_id LIKE 'bbbbbbbb-%' ORDER BY user_id").all().map((r) => r.user_id);
  assert.deepEqual(people, ['bbbbbbbb-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002', 'bbbbbbbb-0000-4000-8000-000000000003']);
  const added = h.db.raw.prepare("SELECT text FROM safety_keywords WHERE text LIKE 'zorbixq%' ORDER BY text").all().map((r) => r.text);
  assert.deepEqual(added, ['zorbixqa', 'zorbixqb', 'zorbixqc']);
});

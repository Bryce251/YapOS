import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, advance, USERS, SERVER, OTHER_SERVER } from './helpers.js';
import { SAFETY_LEAD_ID, PRESENCE_NOTE, validTimeZone } from '../worker/safety.js';
import { localParts, dayKeys, foldActivity, helperSummary } from '../worker/safety-helpers.js';
import { DAY, HOUR } from '../worker/util.js';

const OWNER = USERS.alice;
const STRANGER = USERS.bob;
const LEAD = { id: SAFETY_LEAD_ID, username: 'shizu', display_name: 'Shizu', avatar_url: '' };
const MANAGER = { id: 'aaaaaaaa-0000-4000-8000-000000000001', username: 'mana', display_name: 'Mana', avatar_url: '' };
const ADMIN = { id: 'aaaaaaaa-0000-4000-8000-000000000004', username: 'adm', display_name: 'Party Admin', avatar_url: '' };
const CH1 = 'cccccccc-0000-4000-8000-000000000001';
const CH2 = 'cccccccc-0000-4000-8000-000000000002';
const NOT_CH = 'cccccccc-0000-4000-8000-000000000003';
const NY = 'America/New_York';
const hourOf = (ms) => Math.floor(ms / HOUR);

async function setup() {
  const h = createHarness({ PARTY_OWNER_ID: OWNER.id });
  h.db.raw.prepare('INSERT INTO party_admins (id, added_by, added_at) VALUES (?, ?, ?)').run(ADMIN.id, OWNER.id, 1);
  h.db.raw.prepare("INSERT INTO safety_people (user_id, role, added_by, created) VALUES (?, 'manager', ?, 1)").run(MANAGER.id, OWNER.id);
  const c = {};
  for (const [k, u] of Object.entries({ owner: OWNER, lead: LEAD, manager: MANAGER, admin: ADMIN, stranger: STRANGER })) c[k] = (await h.login(u)).cookie;
  return { h, c };
}

async function call(h, method, path, cookie, body) {
  const res = await h.api(method, path, cookie, body);
  return { status: res.status, body: await res.json() };
}

async function sync(h, body) {
  const res = await h.bot('POST', '/bot/safety/sync', body);
  return { status: res.status, body: await res.json() };
}

test('local days and hours follow the time zone across DST and midnight', () => {
  assert.deepEqual(localParts(Date.UTC(2026, 10, 1, 5), NY), { day: '2026-11-01', hour: 1 });
  assert.deepEqual(localParts(Date.UTC(2026, 10, 1, 6), NY), { day: '2026-11-01', hour: 1 });
  assert.deepEqual(localParts(Date.UTC(2026, 10, 3, 4, 30), NY), { day: '2026-11-02', hour: 23 });
  assert.deepEqual(localParts(Date.UTC(2026, 10, 3, 5), NY), { day: '2026-11-03', hour: 0 });
  assert.deepEqual(localParts(Date.UTC(2026, 2, 8, 7), NY), { day: '2026-03-08', hour: 3 });
  const keys = dayKeys(Date.UTC(2026, 10, 3, 15), NY, 7);
  assert.deepEqual(keys, ['2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03']);
  assert.equal(dayKeys(Date.UTC(2026, 10, 3, 3), NY, 1)[0], '2026-11-02');
  assert.equal(dayKeys(Date.UTC(2026, 10, 3, 3), 'UTC', 1)[0], '2026-11-03');
  assert.equal(dayKeys(Date.UTC(2026, 2, 1, 12), 'UTC', 30).length, 30);
  assert.equal(validTimeZone(NY), true);
  assert.equal(validTimeZone('Mars/Base'), false);
  assert.equal(validTimeZone('../etc'), false);
});

test('activity folds into local days, hours and totals', () => {
  const t = Date.UTC(2026, 10, 3, 15);
  const u = CH1;
  const rows = [
    { user_id: u, hour: hourOf(Date.UTC(2026, 10, 1, 5)), messages: 2, voice_seconds: 600 },
    { user_id: u, hour: hourOf(Date.UTC(2026, 10, 1, 6)), messages: 3, voice_seconds: 0 },
    { user_id: u, hour: hourOf(Date.UTC(2026, 10, 3, 4)), messages: 1, voice_seconds: 0 },
    { user_id: u, hour: hourOf(Date.UTC(2026, 10, 3, 5)), messages: 4, voice_seconds: 1800 },
    { user_id: u, hour: hourOf(Date.UTC(2026, 9, 1, 5)), messages: 50, voice_seconds: 0 },
  ];
  const fold = foldActivity(rows, { t, tz: NY, days: 7 });
  const p = fold.per.get(u);
  const byDay = Object.fromEntries(p.daily.map((d) => [d.day, d]));
  assert.equal(byDay['2026-11-01'].messages, 5);
  assert.equal(byDay['2026-11-01'].voice_seconds, 600);
  assert.equal(byDay['2026-11-02'].messages, 1);
  assert.equal(byDay['2026-11-03'].messages, 4);
  assert.equal(p.hours[1], 5);
  assert.equal(p.hours[23], 1);
  assert.equal(p.hours[0], 4);
  const s = helperSummary({ user_id: u, name: 'Cee', last_message_at: null, last_voice_at: null, created: t - 10 * DAY }, fold, { t, inactiveDays: 3, keys: fold.keys, profile: null });
  assert.equal(s.totals.messages, 10);
  assert.equal(s.totals.voice_minutes, 40);
  assert.equal(s.daily.length, 7);
  assert.equal(s.never_seen, false);
  assert.equal(s.days_since, 0);
  assert.equal(s.inactive, false);
  const fresh = helperSummary({ user_id: CH2, name: null, created: t - DAY }, fold, { t, inactiveDays: 3, keys: fold.keys, profile: { display_name: 'Dee' } });
  assert.deepEqual([fresh.name, fresh.never_seen, fresh.inactive, fresh.days_since], ['Dee', true, false, null]);
  const old = helperSummary({ user_id: CH2, created: t - 5 * DAY }, fold, { t, inactiveDays: 3, keys: fold.keys, profile: null });
  assert.equal(old.inactive, true);
});

test('only the owner and Shizu can open or change helper activity', async () => {
  const { h, c } = await setup();
  for (const who of ['manager', 'admin', 'stranger']) {
    for (const [method, path, body] of [['GET', '/api/safety/helpers'], ['POST', '/api/safety/helpers', { user_id: CH1 }], ['PATCH', '/api/safety/helpers/settings', { time: '10:00' }], ['DELETE', `/api/safety/helpers/${CH1}`]]) {
      const res = await call(h, method, path, c[who], body);
      assert.equal(res.status, 403, `${who} ${method} ${path}`);
      assert.equal(res.body.error, 'no_access');
    }
  }
  assert.equal((await call(h, 'GET', '/api/safety/helpers', c.owner)).status, 200);
  assert.equal((await call(h, 'GET', '/api/safety/helpers', c.lead)).status, 200);
  assert.equal((await call(h, 'GET', '/api/safety/helpers?days=10', c.lead)).status, 400);
  assert.equal((await call(h, 'PUT', '/api/safety/helpers', c.lead, {})).status, 405);
});

test('helper settings are checked and reach the bot config', async () => {
  const { h, c } = await setup();
  const v0 = (await sync(h, { v: '' })).body.config.v;
  assert.equal((await call(h, 'PATCH', '/api/safety/helpers/settings', c.lead, { tz: 'Mars/Base' })).status, 400);
  assert.equal((await call(h, 'PATCH', '/api/safety/helpers/settings', c.lead, { time: '25:00' })).status, 400);
  assert.equal((await call(h, 'PATCH', '/api/safety/helpers/settings', c.lead, { inactive_days: 0 })).status, 400);
  assert.equal((await call(h, 'PATCH', '/api/safety/helpers/settings', c.lead, { hq: 'nope' })).status, 400);
  assert.equal((await call(h, 'PATCH', '/api/safety/helpers/settings', c.lead, { surprise: 1 })).status, 400);
  assert.equal((await call(h, 'PATCH', '/api/safety/helpers/settings', c.lead, {})).status, 400);
  const ok = await call(h, 'PATCH', '/api/safety/helpers/settings', c.lead, { hq: SERVER.toUpperCase(), hq_name: 'HQ', tz: NY, time: '09:30', inactive_days: 4 });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.settings, { hq: SERVER, hq_name: 'HQ', time: '09:30', tz: NY, inactive_days: 4, notify: [SAFETY_LEAD_ID], activity_days: 90 });
  assert.equal((await call(h, 'PATCH', '/api/safety/helpers/settings', c.lead, { notify: [SAFETY_LEAD_ID, OWNER.id] })).status, 403);
  assert.equal((await call(h, 'PATCH', '/api/safety/helpers/settings', c.lead, { notify: [SAFETY_LEAD_ID, MANAGER.id] })).status, 200);
  assert.equal((await call(h, 'PATCH', '/api/safety/helpers/settings', c.owner, { notify: [SAFETY_LEAD_ID, OWNER.id] })).status, 200);
  const cfg = (await sync(h, { v: v0 })).body.config;
  assert.ok(cfg);
  assert.deepEqual(cfg.helpers, { hq: SERVER, ids: [], time: '09:30', tz: NY, inactive_days: 4, notify: [SAFETY_LEAD_ID, OWNER.id] });
  const cleared = await call(h, 'PATCH', '/api/safety/helpers/settings', c.owner, { hq: null, tz: null });
  assert.equal(cleared.body.settings.hq, null);
  assert.equal(cleared.body.settings.tz, null);
  const view = await call(h, 'GET', '/api/safety/helpers', c.owner);
  assert.equal(view.body.tz, 'UTC');
  assert.equal(view.body.tz_set, false);
  assert.equal(view.body.hq, null);
  assert.equal(view.body.presence_note, PRESENCE_NOTE);
  const log = h.db.raw.prepare("SELECT action FROM safety_access_log WHERE area = 'helpers'").all().map((r) => r.action);
  assert.ok(log.includes('helpers_settings'));
  assert.ok(log.includes('helpers_view'));
});

test('helpers are added and removed, and also_reviewer gives them reviewer access without demoting anyone', async () => {
  const { h, c } = await setup();
  const add = await call(h, 'POST', '/api/safety/helpers', c.lead, { user_id: CH1, also_reviewer: true });
  assert.equal(add.status, 201);
  assert.deepEqual([add.body.added, add.body.reviewer], [true, true]);
  assert.equal(h.db.raw.prepare('SELECT role FROM safety_people WHERE user_id = ?').get(CH1).role, 'reviewer');
  const again = await call(h, 'POST', '/api/safety/helpers', c.lead, { user_id: CH1 });
  assert.equal(again.body.added, false);
  const mgr = await call(h, 'POST', '/api/safety/helpers', c.owner, { user_id: MANAGER.id, also_reviewer: true });
  assert.equal(mgr.status, 201);
  assert.equal(h.db.raw.prepare('SELECT role FROM safety_people WHERE user_id = ?').get(MANAGER.id).role, 'manager');
  const lead = await call(h, 'POST', '/api/safety/helpers', c.owner, { user_id: SAFETY_LEAD_ID, also_reviewer: true });
  assert.equal(lead.body.reviewer, false);
  assert.equal(h.db.raw.prepare('SELECT COUNT(*) AS n FROM safety_people WHERE user_id = ?').get(SAFETY_LEAD_ID).n, 0);
  assert.equal((await call(h, 'POST', '/api/safety/helpers', c.lead, { user_id: 'nope' })).status, 400);
  assert.equal((await call(h, 'POST', '/api/safety/helpers', c.lead, { user_id: CH2, also_reviewer: 'yes' })).status, 400);
  const view = await call(h, 'GET', '/api/safety/helpers', c.lead);
  assert.deepEqual(view.body.helpers.map((x) => x.id).sort(), [CH1, MANAGER.id, SAFETY_LEAD_ID].sort());
  const del = await call(h, 'DELETE', `/api/safety/helpers/${CH1}`, c.lead);
  assert.equal(del.body.removed, true);
  assert.equal((await call(h, 'DELETE', `/api/safety/helpers/${CH1}`, c.lead)).body.removed, false);
  assert.equal((await call(h, 'DELETE', '/api/safety/helpers/nope', c.lead)).status, 400);
});

test('activity is accepted only for the HQ server and listed helpers, and the page shows 7 or 30 days', async () => {
  const { h, c } = await setup();
  await call(h, 'PATCH', '/api/safety/helpers/settings', c.lead, { hq: SERVER, tz: NY, inactive_days: 3 });
  await call(h, 'POST', '/api/safety/helpers', c.lead, { user_id: CH1 });
  await call(h, 'POST', '/api/safety/helpers', c.lead, { user_id: CH2 });
  const cfg = (await sync(h, { v: '' })).body.config;
  assert.deepEqual(cfg.helpers.ids, [CH1, CH2]);
  const t = h.clock.t;
  const now = hourOf(t);
  const res = await sync(h, {
    v: cfg.v,
    activity: {
      server_id: SERVER,
      rows: [
        { user_id: CH1, hour: now, messages: 5, voice_seconds: 1200 },
        { user_id: CH1, hour: now - 24, messages: 2, voice_seconds: 0 },
        { user_id: CH1, hour: now - 20 * 24, messages: 7, voice_seconds: 3600 },
        { user_id: NOT_CH, hour: now, messages: 9, voice_seconds: 0 },
        { user_id: CH1, hour: now, messages: -1, voice_seconds: 0 },
        { user_id: CH1, hour: now + 1000, messages: 1, voice_seconds: 0 },
        { user_id: CH1, hour: now - 1, messages: 1, voice_seconds: 99999 },
      ],
      last: [{ user_id: CH1, message_at: t - 1000, voice_at: t - 5000, name: 'Cee Helper' }, { user_id: NOT_CH, message_at: t }],
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.acked.rows, 7);
  assert.equal(res.body.ignored, 4);
  assert.equal(res.body.config, undefined);
  const stored = h.db.raw.prepare('SELECT user_id, hour, messages, voice_seconds FROM safety_activity ORDER BY hour').all();
  assert.equal(stored.length, 4);
  assert.equal(stored.find((r) => r.hour === now - 1).voice_seconds, 3600);
  await sync(h, { activity: { server_id: SERVER, rows: [{ user_id: CH1, hour: now, messages: 6, voice_seconds: 1500 }] } });
  assert.equal(h.db.raw.prepare('SELECT messages FROM safety_activity WHERE hour = ?').get(now).messages, 6);
  const other = await sync(h, { activity: { server_id: OTHER_SERVER, rows: [{ user_id: CH1, hour: now, messages: 99, voice_seconds: 0 }] } });
  assert.equal(other.body.ignored, 1);
  assert.equal(other.body.acked.rows, 1);
  const week = await call(h, 'GET', '/api/safety/helpers', c.lead);
  assert.equal(week.status, 200);
  assert.equal(week.body.days, 7);
  assert.equal(week.body.range.length, 7);
  const cee = week.body.helpers.find((x) => x.id === CH1);
  const dee = week.body.helpers.find((x) => x.id === CH2);
  assert.equal(cee.name, 'Cee Helper');
  assert.equal(cee.totals.messages, 6 + 2 + 1);
  assert.equal(cee.totals.voice_minutes, Math.round((1500 + 3600) / 60));
  assert.equal(cee.daily.length, 7);
  assert.equal(cee.hours.length, 24);
  assert.equal(cee.days_since, 0);
  assert.equal(cee.inactive, false);
  assert.equal(cee.never_seen, false);
  assert.equal(dee.never_seen, true);
  assert.equal(dee.inactive, false);
  const month = await call(h, 'GET', '/api/safety/helpers?days=30', c.lead);
  const ceeMonth = month.body.helpers.find((x) => x.id === CH1);
  assert.equal(ceeMonth.daily.length, 30);
  assert.equal(ceeMonth.totals.messages, 6 + 2 + 1 + 7);
  advance(h, 4 * DAY);
  const later = await call(h, 'GET', '/api/safety/helpers', c.lead);
  const ceeLater = later.body.helpers.find((x) => x.id === CH1);
  assert.equal(ceeLater.days_since, 4);
  assert.equal(ceeLater.inactive, true);
  assert.equal(later.body.helpers.find((x) => x.id === CH2).inactive, true);
  const json = JSON.stringify(later.body);
  assert.doesNotMatch(json, /"content"/);
  assert.equal((await call(h, 'DELETE', `/api/safety/helpers/${CH1}`, c.lead)).body.removed, true);
  assert.equal(h.db.raw.prepare('SELECT COUNT(*) AS n FROM safety_activity WHERE user_id = ?').get(CH1).n, 0, 'a removed helper keeps no activity');
});

test('the flags page hides HQ and helper summary status from everyone but the owner and Shizu', async () => {
  const { h, c } = await setup();
  h.db.raw.prepare("INSERT INTO safety_people (user_id, role, added_by, created) VALUES (?, 'viewer', ?, 1)").run(STRANGER.id, OWNER.id);
  await sync(h, { status: { version: 'x', dm: { ok: true }, hq: { id: SERVER, name: 'Real HQ', found: true }, summary: { last_day: '2026-11-11', ok: true, error: null } } });
  for (const who of ['manager', 'admin', 'stranger']) {
    const res = await call(h, 'GET', '/api/safety/flags', c[who]);
    assert.equal(res.status, 200, who);
    assert.equal(res.body.bot.version, 'x');
    assert.equal('hq' in res.body.bot, false, who);
    assert.equal('summary' in res.body.bot, false, who);
    assert.doesNotMatch(JSON.stringify(res.body), /Real HQ/);
  }
  for (const who of ['owner', 'lead']) {
    const res = await call(h, 'GET', '/api/safety/flags', c[who]);
    assert.equal(res.body.bot.hq.name, 'Real HQ', who);
  }
});

test('the bot status about the HQ server shows on the helpers page', async () => {
  const { h, c } = await setup();
  await call(h, 'PATCH', '/api/safety/helpers/settings', c.lead, { hq: SERVER, hq_name: 'Typed name' });
  await sync(h, { status: { version: 'x', hq: { id: SERVER, name: 'Real HQ', found: false }, summary: { last_day: '2026-11-11', ok: false, error: "Yapin' refused the DM" } } });
  const view = await call(h, 'GET', '/api/safety/helpers', c.lead);
  assert.deepEqual(view.body.hq, { id: SERVER, name: 'Real HQ', found: false });
  assert.equal(view.body.summary.ok, false);
});

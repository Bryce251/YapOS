import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS, uuid, settle } from '../harness.js';
import { SAFETY_LEAD_ID, SAFETY_LIMITS, SYNC_PATH, digestText, summaryText, cleanConfig } from '../../apps/safety.js';
import { defaultKeywords } from '../../engine/safety-seeds.js';

const S = IDS.server;
const S2 = '5e000000-0000-4000-8000-000000000002';
const G = IDS.channels.general;
const NEWS = IDS.channels.news;
const VOICE = IDS.channels.voice;
const SHIZU = SAFETY_LEAD_ID;
const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const START = Date.parse('2026-11-10T12:00:00Z');
const dmOf = (user) => `d${user.slice(1)}`;
const FLAG_KEYS = ['at', 'author_id', 'author_name', 'cat', 'channel_id', 'channel_name', 'content', 'context_after', 'context_before', 'deleted_at', 'deleted_how', 'edited', 'files', 'id', 'level', 'matches', 'message_id', 'repeats', 'server_id', 'server_name'];

async function make(opts = {}) {
  const h = await createHarness({ apps: ['safety'], fakeClock: true, ...opts });
  h.clock.t = START;
  return h;
}

const svc = (h) => h.engine.service('safety');
const outbox = (h) => svc(h).pending().outbox;
const events = (h) => svc(h).pending().events;
const dms = (h, user = SHIZU) => h.sent(dmOf(user));

function config(over = {}) {
  return {
    v: 'v1',
    keywords: defaultKeywords(),
    ...over,
    settings: { digest_minutes: 5, dm_per_hour: 6, notify: [SHIZU], ...(over.settings || {}) },
    helpers: { hq: null, ids: [], time: '09:00', tz: 'UTC', inactive_days: 3, notify: [SHIZU], ...(over.helpers || {}) },
  };
}

function fakeWorker(h) {
  const w = { bodies: [], at: [], status: [], config: null, ack: null };
  w.fetch = async (url, init) => {
    assert.equal(new URL(url).pathname, SYNC_PATH);
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.authorization, 'Bearer test-secret');
    const body = JSON.parse(init.body);
    w.bodies.push(body);
    w.at.push(h.clock.t);
    const status = w.status.length ? w.status.shift() : 200;
    if (status !== 200) return { ok: false, status, text: async () => '{"error":"down"}' };
    const out = { ok: true, acked: { flags: w.ack ? w.ack(body) : body.flags.map((f) => f.id), events: body.events.length, rows: body.activity.rows.length }, ignored: 0 };
    if (w.config && body.v !== w.config.v) out.config = w.config;
    return { ok: true, status: 200, text: async () => JSON.stringify(out) };
  };
  return w;
}

function connect(h, w = fakeWorker(h)) {
  h.engine.config.dashboardUrl = 'https://yapos.test';
  h.engine.config.dashboardSecret = 'test-secret';
  svc(h).useFetch(w.fetch);
  return w;
}

async function fire(h, type, data) {
  await h.event(type, { server_id: S, channel_id: G, ...data });
}

test('safety: it is a core app with no commands, so it runs everywhere and the command count is unchanged', async () => {
  const h = await createHarness({ fakeClock: true });
  const a = h.engine.apps.get('safety');
  assert.ok(a, 'loaded with every app');
  assert.equal(a.meta.core, true);
  assert.deepEqual(Object.keys(a.def.commands || {}), []);
  assert.equal(typeof a.def.panel, 'undefined', 'no home screen tile');
  assert.ok(h.bot.commands.size <= 60, `${h.bot.commands.size} commands`);
  for (const other of h.engine.apps.list()) if (!other.meta.core) h.engine.settings.setEnabled(S, other.meta.id, false);
  assert.equal(h.engine.settings.isEnabled(S, 'safety'), true, 'admins cannot turn it off');
  await h.message('anyone want to erp');
  const list = outbox(h);
  assert.equal(list.length, 1);
  const f = list[0];
  assert.equal(f.cat, 'sexual');
  assert.equal(f.level, 'normal');
  assert.equal(f.server_id, S);
  assert.equal(f.server_name, 'Test Town');
  assert.equal(f.channel_id, G);
  assert.equal(f.channel_name, 'general');
  assert.equal(f.author_id, IDS.member);
  assert.equal(f.author_name, 'sam');
  assert.equal(f.content, 'anyone want to erp');
  assert.deepEqual(f.matches.map((m) => [m.term, m.start, m.end]), [['erp', 15, 18]]);
  assert.equal(f.edited, false);
  assert.equal(f.deleted_at, null);
  assert.ok(!h.lines.some((l) => /error/i.test(l)), h.lines.join('\n'));
});

test('safety: bots, webhooks, the bot itself, DMs and plain swearing are never flagged', async () => {
  const h = await make();
  await h.message('erp', { user: IDS.member, authorBot: true });
  await fire(h, 'message', { id: uuid(1), author_id: IDS.member2, author: { id: IDS.member2, username: 'hook' }, content: 'erp', webhook_id: 'w1' });
  await fire(h, 'message', { id: uuid(1), author_id: IDS.bot, author: { id: IDS.bot, username: 'yapos' }, content: 'erp' });
  await h.dm('erp', { user: IDS.member });
  await h.message('fuck this shit, wtf. stfu you bastard, damn it');
  await h.message('my rapper friend has a lollipop and a derp face');
  assert.deepEqual(outbox(h), []);
});

test('safety: flags come from every server, with names looked up once', async () => {
  const h = await make();
  h.fake.state.servers[S2] = { id: S2, name: 'Second Place', member_count: 2 };
  const before = h.fake.calls.length;
  await fire(h, 'message', { id: uuid(1), server_id: S2, channel_id: 'c0000000-0000-4000-8000-0000000000aa', channel_name: 'lobby', author_id: IDS.member2, author: { id: IDS.member2, username: 'riley' }, content: 'l0li stuff' });
  await fire(h, 'message', { id: uuid(1), server_id: S2, channel_id: 'c0000000-0000-4000-8000-0000000000aa', channel_name: 'lobby', author_id: IDS.member, author: { id: IDS.member, username: 'sam' }, content: 'c o o m e r' });
  await h.message('ERP with me');
  const list = outbox(h);
  assert.deepEqual(list.map((f) => f.server_name), ['Second Place', 'Second Place', 'Test Town']);
  assert.deepEqual(list.map((f) => f.channel_name), ['lobby', 'lobby', 'general']);
  assert.equal(h.fake.calls.slice(before).filter((c) => c.path === `/servers/${S2}`).length, 1, 'the server name is cached');
});

test('safety: context keeps three lines before and fills lines after for a short while', async () => {
  const h = await make();
  for (const t of ['one', 'two', 'three', 'four']) await h.message(t, { user: IDS.member2 });
  await h.message('send nudes', { user: IDS.member });
  await h.message('after one', { user: IDS.member2 });
  await h.message('after two', { user: IDS.admin });
  await h.message('elsewhere', { user: IDS.admin, channel: NEWS });
  const f = outbox(h)[0];
  assert.deepEqual(f.context_before.map((c) => c.content), ['two', 'three', 'four']);
  assert.deepEqual(f.context_before.map((c) => c.author_name), ['riley', 'riley', 'riley']);
  assert.deepEqual(f.context_after.map((c) => c.content), ['after one', 'after two']);
  for (let i = 0; i < 5; i++) await h.message(`more ${i}`, { user: IDS.member2 });
  assert.equal(outbox(h)[0].context_after.length, SAFETY_LIMITS.contextLines);
  assert.ok(f.context_before.every((c) => Number.isFinite(c.at) && c.author_id === IDS.member2));
});

test('safety: a delete before the push marks the flag, and the text stays', async () => {
  const h = await make();
  const m = await h.message('l0li pics');
  await fire(h, 'message_delete', { id: m.id });
  const f = outbox(h)[0];
  assert.equal(f.content, 'l0li pics');
  assert.equal(f.deleted_at, h.clock.t);
  assert.equal(f.deleted_how, 'single');
  const m2 = await h.message('erp anyone', { user: IDS.member2 });
  await fire(h, 'message_delete_bulk', { ids: [m2.id, 'unknown-id'] });
  assert.equal(outbox(h)[1].deleted_how, 'bulk');
  assert.deepEqual(events(h), []);
});

test('safety: deletes and edits after the push become events, and an edit into bad text is a new flag', async () => {
  const h = await make();
  const w = connect(h);
  const a = await h.message('l0li pics');
  const b = await h.message('erp anyone', { user: IDS.member2 });
  const c = await h.message('c00mer', { user: IDS.admin });
  await h.advance(SAFETY_LIMITS.readyMs + MIN);
  assert.equal(w.bodies.length, 1);
  assert.equal(w.bodies[0].flags.length, 3);
  assert.deepEqual(outbox(h), []);
  await fire(h, 'message_delete', { id: a.id });
  await fire(h, 'message_delete_bulk', { ids: [b.id] });
  await fire(h, 'message_update', { id: c.id, author_id: IDS.admin, content: 'nothing to see' });
  const flagIds = new Map(w.bodies[0].flags.map((f) => [f.message_id, f.id]));
  assert.deepEqual(events(h).map((e) => [e.kind, e.flag_id, e.message_id]), [['deleted', flagIds.get(a.id), a.id], ['bulk_deleted', flagIds.get(b.id), b.id], ['edited', flagIds.get(c.id), c.id]]);
  assert.equal(events(h)[2].content, 'nothing to see');
  await fire(h, 'message_update', { id: c.id, author_id: IDS.admin, content: 'nothing at all' });
  assert.equal(events(h).length, 3, 'edits to one flag are merged');
  assert.equal(events(h)[2].content, 'nothing at all');
  const plain = await h.message('hello there', { user: IDS.member2 });
  await fire(h, 'message_update', { id: plain.id, content: 'hello e r p' });
  const edited = outbox(h);
  assert.equal(edited.length, 1);
  assert.equal(edited[0].edited, true);
  assert.equal(edited[0].author_id, IDS.member2, 'the author comes from what was seen before');
  await fire(h, 'message_delete', { id: 'never-seen' });
  await h.advance(SAFETY_LIMITS.readyMs + MIN);
  const sent = w.bodies.flatMap((x) => x.events);
  assert.deepEqual(sent.map((e) => e.kind).sort(), ['bulk_deleted', 'deleted', 'edited']);
  for (const e of sent) assert.deepEqual(Object.keys(e).sort(), e.kind === 'edited' ? ['at', 'content', 'flag_id', 'kind', 'message_id'] : ['at', 'flag_id', 'kind', 'message_id']);
  assert.deepEqual(events(h), []);
  assert.deepEqual(outbox(h), []);
});

test('safety: an edit to a flag that is still waiting is sent after the flag itself', async () => {
  const h = await make();
  const w = connect(h);
  const m = await h.message('erp later');
  await fire(h, 'message_update', { id: m.id, author_id: IDS.member, content: 'never mind' });
  await svc(h).syncNow();
  assert.equal(w.bodies.length, 1);
  assert.deepEqual(w.bodies[0].flags, [], 'the flag waits for after-context');
  assert.deepEqual(w.bodies[0].events, [], 'so its edit waits too');
  await h.advance(SAFETY_LIMITS.readyMs + MIN);
  const last = w.bodies[w.bodies.length - 1];
  assert.equal(last.flags.length, 1);
  assert.equal(last.flags[0].content, 'erp later', 'the flagged text is kept');
  assert.deepEqual(last.events.map((e) => [e.kind, e.content]), [['edited', 'never mind']]);
});

test('safety: the same text again is a repeat, and one person can only make 10 flags an hour', async () => {
  const h = await make();
  const w = connect(h);
  for (let i = 0; i < 3; i++) await h.message('ERP with me');
  assert.equal(outbox(h).length, 1);
  assert.equal(outbox(h)[0].repeats, 2);
  await h.advance(SAFETY_LIMITS.readyMs + MIN);
  assert.equal(w.bodies[0].flags[0].repeats, 2);
  await h.message('erp with me!!');
  assert.deepEqual(events(h).map((e) => [e.kind, e.count]), [['repeat', 3]]);
  await h.message('erp with me');
  assert.deepEqual(events(h).map((e) => [e.kind, e.count]), [['repeat', 4]], 'repeat events are merged');
  await h.advance(11 * MIN);
  await h.message('erp with me', { user: IDS.member });
  assert.equal(outbox(h).length, 1, 'after ten quiet minutes it is a new flag');
  const h2 = await make();
  const words = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima'];
  for (const word of words) await h2.message(`erp ${word}`, { user: IDS.member2 });
  const list = outbox(h2);
  assert.equal(list.length, SAFETY_LIMITS.authorPerHour);
  assert.equal(list[list.length - 1].repeats, 2, 'the extra ones count on the last flag');
  await h2.message('erp from someone else', { user: IDS.admin });
  assert.equal(outbox(h2).length, SAFETY_LIMITS.authorPerHour + 1, 'other people are not held back');
});

test('safety: past 200 flags an hour the rest are only counted', async () => {
  const h = await make();
  for (let i = 0; i < SAFETY_LIMITS.globalPerHour + 3; i++) {
    const user = `a1000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    await h.bot.handle({ id: 50_000 + i, type: 'message', data: { id: uuid(1), server_id: S, channel_id: G, channel_name: 'general', author_id: user, author: { id: user, username: `u${i}` }, content: 'erp?' }, created_at: new Date().toISOString() });
  }
  await settle();
  assert.equal(outbox(h).length, SAFETY_LIMITS.globalPerHour);
  assert.equal(svc(h).status().overflow, 3);
});

test('safety: the outbox and memory stay bounded', async () => {
  const h = await make();
  const s = svc(h);
  s.applyConfig(config({ settings: { notify: [] } }));
  const before = SAFETY_LIMITS.outboxMax;
  for (let i = 0; i < before + 5; i++) {
    if (i % SAFETY_LIMITS.globalPerHour === 0) await h.skip(HOUR + MIN);
    const user = `a2000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    await h.bot.handle({ id: 60_000 + i, type: 'message', data: { id: uuid(1), server_id: S, channel_id: G, channel_name: 'general', author_id: user, author: { id: user, username: `u${i}` }, content: `erp ${i}` }, created_at: new Date().toISOString() });
  }
  await settle();
  assert.equal(outbox(h).length, SAFETY_LIMITS.outboxMax);
  assert.equal(s.status().dropped, 5);
  assert.equal(s.pending().digest.pending.length, SAFETY_LIMITS.pendingMax, 'only the newest wait for a DM');
  assert.equal(s.pending().digest.more, before + 5 - SAFETY_LIMITS.pendingMax, 'the rest are counted');
  await h.skip(SAFETY_LIMITS.outboxMs + DAY);
  await h.engine.scheduler.runDue();
  assert.ok(s.pending().flagged <= 5000);
});

test('safety: sync sends the agreed payload, removes what was acked and backs off when the site is down', async () => {
  const h = await make();
  const w = connect(h);
  const m = await h.message('l0li pics', { attachment: 'abc/pic.png' });
  await h.message('hello', { user: IDS.member2 });
  await h.advance(SAFETY_LIMITS.readyMs + MIN);
  assert.equal(w.bodies.length, 1);
  const body = w.bodies[0];
  assert.deepEqual(Object.keys(body).sort(), ['activity', 'events', 'flags', 'status', 'v']);
  assert.equal(body.v, '');
  assert.deepEqual(Object.keys(body.flags[0]).sort(), FLAG_KEYS);
  assert.equal(body.flags[0].message_id, m.id);
  assert.deepEqual(body.flags[0].files, ['pic.png']);
  assert.deepEqual(body.flags[0].context_after.map((c) => c.content), ['hello']);
  assert.deepEqual(Object.keys(body.status).sort(), ['dm', 'dropped', 'hq', 'outbox', 'overflow', 'servers', 'summary', 'version']);
  assert.deepEqual(body.activity, { server_id: null, rows: [], last: [] });
  assert.ok(JSON.stringify(body).length < 1_000_000);
  assert.deepEqual(outbox(h), []);
  w.status.push(500, 503, 500);
  await h.message('c00mer');
  await h.advance(MIN);
  assert.equal(w.bodies.length, 2);
  assert.equal(outbox(h).length, 1, 'kept after a failure');
  assert.equal(svc(h).status().outbox, 1);
  for (let i = 0; i < 8; i++) await h.advance(MIN);
  assert.equal(w.bodies.length, 5);
  const tries = w.at.slice(1);
  assert.deepEqual(tries.slice(1).map((t, i) => (t - tries[i]) / MIN), [1, 2, 4], 'one, two then four minutes apart');
  assert.deepEqual(outbox(h), []);
  const quiet = w.bodies.length;
  const lastAt = w.at[w.at.length - 1];
  await h.advanceTo(lastAt + 4 * MIN);
  assert.equal(w.bodies.length, quiet, 'nothing to send');
  await h.advanceTo(lastAt + 5 * MIN);
  assert.equal(w.bodies.length, quiet + 1, 'a heartbeat every five minutes');
  assert.deepEqual(w.bodies[quiet].flags, []);
});

test('safety: flags the site does not ack are given up on after a few tries', async () => {
  const h = await make();
  const w = connect(h);
  w.ack = () => [];
  await h.message('erp');
  for (let i = 0; i < 8; i++) await h.advance(MIN);
  assert.equal(w.bodies.filter((b) => b.flags.length).length, SAFETY_LIMITS.unackedTries);
  assert.deepEqual(outbox(h), []);
  assert.equal(svc(h).status().dropped, 1);
});

test('safety: twenty ready flags are pushed right away, fifty at a time', async () => {
  const h = await make();
  const w = connect(h);
  for (let i = 0; i < 70; i++) {
    const user = `a3000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    await h.bot.handle({ id: 70_000 + i, type: 'message', data: { id: uuid(1), server_id: S, channel_id: G, author_id: user, author: { id: user, username: `u${i}` }, content: `l0li ${i}` }, created_at: new Date().toISOString() });
  }
  await settle();
  h.clock.t += SAFETY_LIMITS.readyMs + SEC;
  await svc(h).syncNow();
  assert.deepEqual(w.bodies.map((b) => b.flags.length), [50, 20]);
  assert.deepEqual(outbox(h), []);
});

test('safety: a sync never goes over the site size limit, even with long flagged messages and edits', async () => {
  const h = await make();
  const w = connect(h);
  const sizes = [];
  const inner = w.fetch;
  w.fetch = (url, init) => {
    sizes.push(Buffer.byteLength(init.body, 'utf8'));
    return inner(url, init);
  };
  svc(h).useFetch(w.fetch);
  const filler = '漢'.repeat(3990);
  const ids = [];
  for (let i = 0; i < 100; i++) {
    const user = `a4000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const id = uuid(1);
    ids.push(id);
    await h.bot.handle({ id: 80_000 + i, type: 'message', data: { id, server_id: S, channel_id: G, author_id: user, author: { id: user, username: `u${i}` }, content: `l0li ${i} ${filler}` }, created_at: new Date().toISOString() });
  }
  await settle();
  h.clock.t += SAFETY_LIMITS.readyMs + SEC;
  await svc(h).syncNow();
  for (const id of ids) await fire(h, 'message_update', { id, content: `l0li edited ${filler}` });
  await svc(h).syncNow();
  assert.ok(sizes.length >= 3, `${sizes.length} syncs`);
  assert.ok(sizes.every((n) => n <= SAFETY_LIMITS.syncBytes && n < 1024 * 1024), sizes.join(', '));
  assert.equal(w.bodies.reduce((n, b) => n + b.flags.length, 0), 100);
  assert.equal(w.bodies.reduce((n, b) => n + b.events.length, 0), 100);
  assert.deepEqual(outbox(h), []);
  assert.deepEqual(events(h), []);
});

test('safety: a new config from the site replaces the keywords and survives a restart', async () => {
  const h = await make();
  const w = connect(h);
  w.config = config({ v: 'v2', keywords: [{ id: 'k1', cat: 'custom', kind: 'term', text: 'zorbix' }] });
  assert.equal(svc(h).match('erp').length, 1, 'the built-in list works before the first config');
  await svc(h).syncNow();
  assert.equal(svc(h).config().v, 'v2');
  assert.equal(svc(h).match('erp').length, 0);
  assert.deepEqual(svc(h).match('so zorbix').map((m) => m.id), ['k1']);
  await svc(h).syncNow();
  assert.equal(w.bodies[1].v, 'v2', 'the bot reports the version it has');
  h.engine.scheduler.stop();
  const b = await createHarness({ apps: ['safety'], fakeClock: true, store: h.store });
  b.clock.t = h.clock.t;
  assert.equal(svc(b).config().v, 'v2');
  assert.deepEqual(svc(b).match('zorbix').map((m) => m.id), ['k1']);
  await b.message('zorbix!');
  assert.equal(outbox(b)[0].cat, 'custom');
});

test('safety: unsent flags and the flagged index survive a restart', async () => {
  const h = await make();
  const m = await h.message('l0li');
  h.engine.scheduler.stop();
  const b = await createHarness({ apps: ['safety'], fakeClock: true, store: h.store });
  b.clock.t = h.clock.t;
  assert.equal(outbox(b).length, 1);
  await b.event('message_delete', { id: m.id, server_id: S, channel_id: G });
  assert.equal(outbox(b)[0].deleted_how, 'single');
  await b.message('l0li', { user: IDS.member });
  assert.equal(outbox(b).length, 1, 'still a repeat after the restart');
  assert.equal(outbox(b)[0].repeats, 1);
});

test('safety: three flags in a minute give one DM to Shizu after five minutes, never to the owner', async () => {
  const h = await make();
  svc(h).applyConfig(config());
  h.engine.config.dashboardUrl = 'https://yapos.dev';
  const sends = [];
  const orig = h.engine.budget.send;
  h.engine.budget.send = (o) => { sends.push(o); return orig(o); };
  await h.message('anyone want to erp');
  await h.advance(20 * SEC);
  await h.message('l0li pics', { user: IDS.member2 });
  await h.advance(20 * SEC);
  await h.message('c00mer', { user: IDS.admin });
  await h.advance(3 * MIN);
  assert.equal(dms(h).length, 0, 'nothing before five minutes');
  await h.advance(2 * MIN);
  await settle();
  assert.equal(dms(h).length, 1);
  const text = dms(h)[0].content;
  assert.match(text, /^🛡️ 3 new flagged messages/);
  assert.match(text, /🟠 Sexual · Test Town · #general · sam: \|\|anyone want to erp\|\| \(matched e\*p\)/);
  assert.match(text, /\(matched l\*\*i\)/);
  assert.match(text, /Review them: https:\/\/yapos\.dev\/safety$/);
  assert.equal(sends.length, 1);
  assert.equal(sends[0].priority, 'low');
  assert.equal(sends[0].key, `safety:digest:${SHIZU}`);
  assert.equal(sends[0].serverId, null);
  assert.equal(dms(h, IDS.owner).length, 0);
  await h.advance(HOUR);
  assert.equal(dms(h).length, 1, 'no more flags, no more DMs');
  await h.message('erp please');
  await h.advance(5 * MIN);
  await settle();
  assert.match(dms(h)[1].content, /Review it: https:\/\/yapos\.dev\/safety\?flag=[0-9a-f-]{36}$/);
});

test('safety: a flag that comes in while the digest DM is being sent goes in the next digest', async () => {
  const h = await make();
  svc(h).applyConfig(config());
  const dm = h.engine.bot.dm.bind(h.engine.bot);
  let once = true;
  h.engine.bot.dm = async (uid) => {
    if (once) {
      once = false;
      await h.message('l0li two', { user: IDS.member2 });
    }
    return dm(uid);
  };
  await h.message('erp one');
  await h.advance(5 * MIN);
  await settle();
  assert.equal(dms(h).length, 1);
  assert.match(dms(h)[0].content, /^🛡️ 1 new flagged message\n/);
  assert.equal(svc(h).pending().digest.pending.length, 1, 'the late flag is still waiting');
  assert.equal(h.engine.scheduler.list({ kind: 'safety.digest' }).length, 1, 'and a digest is booked for it');
  await h.advance(5 * MIN);
  await settle();
  assert.equal(dms(h).length, 2);
  assert.match(dms(h)[1].content, /^🛡️ 1 new flagged message\n.*\(matched l\*\*i\)/);
  assert.equal(svc(h).pending().digest.pending.length, 0);
});

test('safety: low level flags are kept for the site but never DMed', async () => {
  const h = await make();
  svc(h).applyConfig(config());
  await h.message('cheese pizza links dm me');
  assert.equal(outbox(h)[0].level, 'low');
  assert.equal(svc(h).pending().digest.pending.length, 0);
  await h.advance(10 * MIN);
  assert.equal(dms(h).length, 0);
});

test('safety: the hourly DM cap holds flags back until the hour is up', async () => {
  const h = await make();
  svc(h).applyConfig(config({ settings: { dm_per_hour: 1 } }));
  await h.message('erp one');
  await h.advance(5 * MIN);
  await settle();
  assert.equal(dms(h).length, 1);
  await h.message('l0li two', { user: IDS.member2 });
  await h.advance(10 * MIN);
  await settle();
  assert.equal(dms(h).length, 1, 'capped');
  await h.advance(HOUR);
  await settle();
  assert.equal(dms(h).length, 2);
  assert.match(dms(h)[1].content, /1 new flagged message\n/);
});

test('safety: a refused DM waits six hours, keeps the flags, says so in the status and logs no errors', async () => {
  const h = await make();
  svc(h).applyConfig(config());
  h.fake.features.dms = false;
  await h.message('erp one');
  await h.advance(5 * MIN);
  await settle();
  assert.equal(dms(h).length, 0);
  const st = svc(h).status();
  assert.equal(st.dm.ok, false);
  assert.match(st.dm.error, /refused the DM/);
  assert.ok(st.dm.failing_since);
  assert.equal(svc(h).pending().digest.pending.length, 1);
  const job = h.engine.scheduler.list({ kind: 'safety.digest' })[0];
  assert.ok(job && job.at >= h.clock.t + 6 * HOUR - MIN, 'tried again in six hours');
  await h.message('l0li two', { user: IDS.member2 });
  assert.equal(h.engine.scheduler.list({ kind: 'safety.digest' }).length, 1);
  assert.ok(!h.lines.some((l) => /error/i.test(l)), h.lines.join('\n'));
  h.fake.features.dms = true;
  await h.advance(6 * HOUR);
  await settle();
  assert.equal(dms(h).length, 1);
  assert.match(dms(h)[0].content, /^2 flags came in while DMs weren't working\.\n🛡️ 2 new flagged messages/);
  assert.equal(svc(h).status().dm.ok, true);
  assert.equal(svc(h).status().dm.error, null);
});

test('safety: nobody is DMed before the first config or with an empty notify list', async () => {
  const h = await make();
  await h.message('erp one');
  await h.advance(10 * MIN);
  assert.equal(Object.keys(h.fake.state.dms).length, 0);
  assert.equal(svc(h).pending().digest.pending.length, 1, 'held for later');
  svc(h).applyConfig(config({ settings: { notify: [] } }));
  await h.advance(10 * MIN);
  assert.equal(Object.keys(h.fake.state.dms).length, 0);
  svc(h).applyConfig(config());
  await h.advance(5 * MIN);
  await settle();
  assert.equal(dms(h).length, 1, 'sent once someone is on the list');
  assert.equal(dms(h, IDS.owner).length, 0);
});

test('safety: the digest text is short, masked, spoilered and ping-free', () => {
  const p = (i, over = {}) => ({ flag_id: `f${i}`, cat: 'sexual', level: 'normal', at: i, server: 'Srv', channel: 'chat', author: '@everyone', snippet: 'hi @here |x|', term: 'loli', deleted: false, ...over });
  const text = digestText('https://yapos.dev', [p(1), p(2, { level: 'high', cat: 'slur', deleted: true }), ...Array.from({ length: 10 }, (_, i) => p(i + 3, { cat: 'custom' }))], 3);
  const lines = text.split('\n');
  assert.equal(lines[0], '🛡️ 15 new flagged messages');
  assert.equal(lines[1], '🔴 Slur · Srv · #chat · @​everyone: ||hi @​here x|| (matched l**i) (deleted)');
  assert.match(lines[2], /^🟠 Sexual/);
  assert.match(lines[3], /^🔵 Custom/);
  assert.equal(lines.filter((l) => l.includes('||')).length, SAFETY_LIMITS.digestLines);
  assert.equal(lines[lines.length - 2], '…and 7 more.');
  assert.ok(!/@everyone|@here/.test(text));
  assert.ok(text.length <= 2000);
  const long = digestText(null, Array.from({ length: 50 }, (_, i) => p(i, { snippet: 'x'.repeat(120), server: 's'.repeat(100) })));
  assert.ok(long.length <= 1900, `${long.length} characters`);
  assert.match(long, /Review them on the YapOS safety page\.$/);
});

test('safety: helper activity counts only HQ and listed helpers, and never stores their words', async () => {
  const h = await make();
  svc(h).applyConfig(config({ helpers: { hq: S, ids: [IDS.member] } }));
  await h.message('secret plans for friday', { user: IDS.member });
  await h.message('more plans', { user: IDS.member });
  await h.message('not a helper', { user: IDS.member2 });
  await fire(h, 'message', { id: uuid(1), server_id: S2, channel_id: 'c0000000-0000-4000-8000-0000000000bb', author_id: IDS.member, author: { id: IDS.member, username: 'sam' }, content: 'other server' });
  const hours = svc(h).hours(IDS.member);
  assert.deepEqual(Object.values(hours), [[2, 0]]);
  assert.deepEqual(svc(h).hours(IDS.member2), {});
  svc(h).flush();
  const dump = JSON.stringify(h.store.keys('safety').map((k) => h.store.get('safety', k)));
  assert.ok(!dump.includes('secret plans') && !dump.includes('more plans'), 'no helper text anywhere');
  const w = connect(h);
  await svc(h).syncNow();
  const act = w.bodies[0].activity;
  assert.equal(act.server_id, S);
  assert.deepEqual(act.rows, [{ user_id: IDS.member, hour: Math.floor(START / HOUR), messages: 2, voice_seconds: 0 }]);
  assert.deepEqual(act.last, [{ user_id: IDS.member, message_at: act.last[0].message_at, voice_at: null, name: 'sam' }]);
  assert.ok(!JSON.stringify(w.bodies).includes('secret plans'));
  await svc(h).syncNow();
  assert.deepEqual(w.bodies[1].activity.rows, [], 'acked rows are not sent again');
  await h.message('again', { user: IDS.member });
  await svc(h).syncNow();
  assert.deepEqual(w.bodies[2].activity.rows.map((r) => r.messages), [3], 'absolute counts');
});

test('safety: voice time is split across hours and capped per hour', async () => {
  const h = await make();
  svc(h).applyConfig(config({ helpers: { hq: S, ids: [IDS.member] } }));
  h.clock.t = Date.parse('2026-11-10T10:50:00Z');
  await h.voiceJoin(IDS.member);
  await h.voiceJoin(IDS.member2);
  await h.skip(30 * MIN);
  await h.voiceLeave(IDS.member);
  const hours = svc(h).hours(IDS.member);
  const ten = Math.floor(Date.parse('2026-11-10T10:00:00Z') / HOUR);
  assert.deepEqual(hours, { [ten]: [0, 600], [ten + 1]: [0, 1200] });
  assert.deepEqual(svc(h).hours(IDS.member2), {});
  await h.voiceJoin(IDS.member, { channel: VOICE });
  await h.voiceLeave(IDS.member, { channel: 'c0000000-0000-4000-8000-0000000000cc' });
  assert.ok(svc(h).pending().open[IDS.member], 'a leave from another channel is a move, not a leave');
  await h.skip(20 * MIN);
  await h.voiceLeave(IDS.member);
  assert.deepEqual(svc(h).hours(IDS.member)[ten + 1], [0, 2400]);
  await h.voiceJoin(IDS.member);
  await h.skip(20 * HOUR);
  await h.voiceLeave(IDS.member);
  const total = Object.values(svc(h).hours(IDS.member)).reduce((n, b) => n + b[1], 0);
  assert.equal(total, 2400 + 600 + SAFETY_LIMITS.sessionMaxMs / SEC, 'a session counts 12 hours at most');
  assert.ok(Object.values(svc(h).hours(IDS.member)).every((b) => b[1] <= 3600));
});

test('safety: the tick credits voice while someone stays in a call', async () => {
  const h = await make();
  h.clock.t = Date.parse('2026-11-10T10:00:00Z');
  connect(h);
  svc(h).applyConfig(config({ helpers: { hq: S, ids: [IDS.member] } }));
  await h.voiceJoin(IDS.member);
  await h.advance(10 * MIN);
  const now = Math.floor(h.clock.t / HOUR);
  assert.equal(svc(h).hours(IDS.member)[now][1], 600);
});

test('safety: a restart drops open voice sessions instead of counting the downtime', async () => {
  const h = await make();
  svc(h).applyConfig(config({ helpers: { hq: S, ids: [IDS.member] } }));
  await h.voiceJoin(IDS.member);
  await h.skip(5 * MIN);
  svc(h).flush();
  h.engine.scheduler.stop();
  const b = await createHarness({ apps: ['safety'], fakeClock: true, store: h.store });
  b.clock.t = h.clock.t + 3 * HOUR;
  assert.deepEqual(svc(b).pending().open, {});
  await b.voiceLeave(IDS.member);
  assert.deepEqual(Object.values(svc(b).hours(IDS.member)), [], 'nothing credited for the time the bot was off');
});

test('safety: the daily summary at 09:00 New York covers the day before, once', async () => {
  const h = await make();
  h.engine.config.dashboardUrl = 'https://yapos.dev';
  h.clock.t = Date.parse('2026-12-03T15:00:00Z');
  svc(h).applyConfig(config({ helpers: { hq: S, ids: [IDS.member, IDS.member2, IDS.admin], tz: 'America/New_York', time: '09:00', inactive_days: 3 } }));
  const job = h.engine.scheduler.list({ kind: 'safety.summary' });
  assert.equal(job.length, 1);
  assert.equal(job[0].at, Date.parse('2026-12-04T14:00:00Z'));
  await h.message('morning', { user: IDS.member });
  await h.message('hi', { user: IDS.member });
  await h.voiceJoin(IDS.member2);
  await h.skip(25 * MIN);
  await h.voiceLeave(IDS.member2);
  h.clock.t = Date.parse('2026-12-04T01:00:00Z');
  await h.message('late night', { user: IDS.member });
  h.clock.t = Date.parse('2026-12-04T06:00:00Z');
  await h.message('after midnight there', { user: IDS.member });
  await h.advanceTo(Date.parse('2026-12-04T13:59:00Z'));
  assert.equal(dms(h).length, 0);
  await h.advanceTo(Date.parse('2026-12-04T14:00:00Z'));
  await settle();
  assert.equal(dms(h).length, 1);
  const text = dms(h)[0].content;
  const lines = text.split('\n');
  assert.equal(lines[0], '📋 Community helper activity for Thursday, Dec 3 (America/New_York)');
  assert.equal(lines[1], `<@${IDS.member2}>: 0 messages, 25 voice min`, 'ranked by messages plus voice minutes');
  assert.equal(lines[2], `<@${IDS.member}>: 3 messages, 0 voice min`);
  assert.equal(lines[3], `<@${IDS.admin}>: 0 messages, 0 voice min`);
  assert.equal(lines[4], `🏆 Most messages: <@${IDS.member}> (3) · Most voice: <@${IDS.member2}> (25 min)`);
  assert.equal(lines[5], `💤 Inactive 3+ days: <@${IDS.admin}> (no activity seen since tracking began) (new)`);
  assert.equal(lines[6], 'Charts: https://yapos.dev/safety/helpers');
  assert.equal(dms(h, IDS.owner).length, 0);
  await h.advance(2 * HOUR);
  await svc(h).summaryNow({ force: false });
  assert.equal(dms(h).length, 1, 'once a day');
  await h.advanceTo(Date.parse('2026-12-05T14:00:00Z'));
  await settle();
  assert.equal(dms(h).length, 2);
  assert.match(dms(h)[1].content, /for Friday, Dec 4/);
  assert.match(dms(h)[1].content, new RegExp(`<@${IDS.member}>: 1 message, 0 voice min`));
  assert.match(dms(h)[1].content, new RegExp(`<@${IDS.admin}> \\(no activity seen since tracking began\\)(?! \\(new\\))`));
});

test('safety: a summary missed while the bot was off goes out late, once', async () => {
  const h = await make();
  h.clock.t = Date.parse('2026-12-03T15:00:00Z');
  svc(h).applyConfig(config({ helpers: { hq: S, ids: [IDS.member], tz: 'America/New_York' } }));
  await h.message('hello', { user: IDS.member });
  h.clock.t = Date.parse('2026-12-04T20:00:00Z');
  await h.runDue();
  await settle();
  assert.equal(dms(h).length, 1);
  assert.match(dms(h)[0].content, /Thursday, Dec 3/);
  await h.runDue();
  await svc(h).summaryNow({ force: false });
  await h.advanceTo(Date.parse('2026-12-04T23:00:00Z'));
  assert.equal(dms(h).length, 1);
  const job = h.engine.scheduler.list({ kind: 'safety.summary' })[0];
  assert.equal(job.at, Date.parse('2026-12-05T14:00:00Z'));
});

test('safety: inactive helpers are named with their days, and changing the time moves the job', async () => {
  const h = await make();
  h.clock.t = Date.parse('2026-12-01T12:00:00Z');
  svc(h).applyConfig(config({ helpers: { hq: S, ids: [IDS.member, IDS.member2], inactive_days: 2 } }));
  await h.message('hi', { user: IDS.member });
  h.clock.t = Date.parse('2026-12-04T10:00:00Z');
  await h.message('hi', { user: IDS.member2 });
  const r = await svc(h).summaryNow();
  assert.match(r.content, new RegExp(`💤 Inactive 2\\+ days: <@${IDS.member}> \\(2 days\\) \\(new\\)`));
  assert.ok(!r.content.split('\n').find((l) => l.startsWith('💤')).includes(`<@${IDS.member2}>`));
  svc(h).applyConfig(config({ helpers: { hq: S, ids: [IDS.member, IDS.member2], time: '18:30', tz: 'Europe/London' } }));
  const jobs = h.engine.scheduler.list({ kind: 'safety.summary' });
  assert.equal(jobs.length, 1);
  assert.deepEqual(jobs[0].repeat, { daily: '18:30', tz: 'Europe/London' });
  svc(h).applyConfig(config({ helpers: { hq: S, ids: [] } }));
  assert.equal(h.engine.scheduler.list({ kind: 'safety.summary' }).length, 0, 'no helpers, no summary');
  assert.deepEqual(await svc(h).summaryNow(), { skipped: 'off' });
});

test('safety: changing HQ starts the counts fresh and removed helpers are forgotten', async () => {
  const h = await make();
  svc(h).applyConfig(config({ helpers: { hq: S, ids: [IDS.member, IDS.member2] } }));
  await h.message('hi', { user: IDS.member });
  await h.message('hi', { user: IDS.member2 });
  svc(h).applyConfig(config({ helpers: { hq: S, ids: [IDS.member] } }));
  assert.deepEqual(svc(h).hours(IDS.member2), {});
  assert.equal(Object.keys(svc(h).hours(IDS.member)).length, 1);
  svc(h).applyConfig(config({ helpers: { hq: S2, ids: [IDS.member] } }));
  assert.deepEqual(svc(h).hours(IDS.member), {});
});

test('safety: summary text handles many helpers and a failed DM is reported', async () => {
  const names = new Map();
  const rows = Array.from({ length: 25 }, (_, i) => ({ id: `a9000000-0000-4000-8000-${String(i).padStart(12, '0')}`, messages: i, voiceMinutes: 0, lastAt: 1, days: 0, inactive: false }));
  const text = summaryText(null, { day: 'Friday, Dec 4', tz: 'UTC', rows }, names);
  assert.equal(text.split('\n').filter((l) => l.startsWith('<@')).length, SAFETY_LIMITS.summaryLines);
  assert.match(text, /5 more on the site\./);
  assert.ok(!/Charts:/.test(text));
  const h = await make();
  svc(h).applyConfig(config({ helpers: { hq: S, ids: [IDS.member] } }));
  h.fake.features.dms = false;
  const r = await svc(h).summaryNow();
  assert.equal(r.sent, 0);
  assert.equal(svc(h).status().summary.ok, false);
  assert.match(svc(h).status().summary.error, /refused/);
  assert.ok(!h.lines.some((l) => /error/i.test(l)), h.lines.join('\n'));
});

test('safety: the config from the site is checked before it is used', () => {
  const c = cleanConfig({ v: 'x'.repeat(100), keywords: [{ id: 'k', cat: 'custom', kind: 'term', text: 'zorbix' }, 'junk'], settings: { digest_minutes: 900, dm_per_hour: 0, notify: ['bad id', SHIZU, SHIZU] }, helpers: { hq: 'nope', ids: [IDS.member, 5], time: '25:00', tz: 'Mars/Base', inactive_days: -1 } });
  assert.equal(c.v.length, 64);
  assert.equal(c.keywords.length, 1);
  assert.deepEqual(c.settings, { digest_minutes: 60, dm_per_hour: 1, notify: [SHIZU] });
  assert.deepEqual(c.helpers, { hq: null, ids: [IDS.member], time: '09:00', tz: 'UTC', inactive_days: 1, notify: [SHIZU] });
  const none = cleanConfig(null);
  assert.deepEqual(none.settings.notify, [], 'no DMs before the first config');
  assert.ok(none.keywords.length > 10);
});

test('safety: /help tells people about the checks', async () => {
  const h = await make();
  const ans = await h.slash('help', '', { user: IDS.member });
  const text = h.textOf(ans[ans.length - 1]);
  assert.match(text, /checks messages in every server it's in for slurs and sexual content \(swearing is fine\)/);
  assert.match(text, /go to the YapOS safety team for review/);
  assert.match(text, /\*\*\/help safety\*\*/);
  const more = await h.slash('help', 'safety', { user: IDS.member });
  const detail = h.textOf(more[more.length - 1]);
  assert.match(detail, /Images and files aren't checked, only text\./);
  assert.match(detail, /Swearing is fine/);
  const plain = await createHarness({ apps: ['levels'], fakeClock: true });
  const other = await plain.slash('help', '', { user: IDS.member });
  assert.doesNotMatch(plain.textOf(other[other.length - 1]), /safety team/, 'only said when the check is really running');
});

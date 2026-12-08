import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS, uuid, settle } from '../harness.js';
import { totalXpForLevel } from '../../apps/levels.js';
import { GLOBAL_KEY, patchGlobalConfig } from '../../engine/global.js';

const S = IDS.server;
const G = IDS.channels.general;
const W = IDS.channels.welcome;
const LOG = IDS.channels.modlog;
const dmOf = (uid) => `d${uid.slice(1)}`;
const T = { timeout: 30_000 };

function holdSends(h, pick) {
  const budget = h.engine.budget;
  const real = budget.send;
  const held = [];
  budget.send = (o) => {
    if (!pick(o)) return real.call(budget, o);
    return new Promise((resolve, reject) => { held.push(() => real.call(budget, o).then(resolve, reject)); });
  };
  return {
    held,
    async release() {
      budget.send = real;
      for (const go of held.splice(0)) go();
      await settle();
    },
  };
}

async function finishes(p, ms = 2000) {
  let timer;
  const done = await Promise.race([p.then(() => true), new Promise((r) => { timer = setTimeout(() => r(false), ms); })]);
  clearTimeout(timer);
  return done;
}

test('automod returns before its log card is posted, and the card still goes out once', T, async () => {
  const h = await createHarness({ apps: ['automod'] });
  let openLog;
  const gate = new Promise((r) => { openLog = r; });
  const logs = [];
  h.engine.services.set('mod', {
    async warn() { return { count: 1, escalated: null }; },
    async timeout() { return {}; },
    async addCase() { return {}; },
    log(sid, embed) { logs.push(embed); return gate; },
  });
  const sent = h.message('@everyone free stuff', { user: IDS.member });
  assert.equal(await finishes(sent), true, 'the message event finished while the log post was still waiting');
  const m = await sent;
  assert.equal(h.fake.state.messages[G].find((x) => x.id === m.id)?.deleted, true, 'the message was deleted before the event returned');
  assert.equal(logs.length, 1);
  assert.match(logs[0].title, /Automod/);
  let idle = false;
  const waiting = h.engine.service('automod').idle().then(() => { idle = true; });
  await settle();
  assert.equal(idle, false, 'idle waits for the log post');
  openLog();
  await waiting;
  assert.equal(logs.length, 1);
});

test('automod only checks staff permissions after a rule matched', T, async () => {
  const h = await createHarness({ apps: ['automod'] });
  const memberLookups = () => h.fake.callsTo('GET', new RegExp(`/servers/${S}/members/`)).length;
  h.engine.perms.invalidate();
  const before = memberLookups();
  await h.message('just saying hello to everyone', { user: IDS.member });
  await h.message('another ordinary line', { user: IDS.member2 });
  assert.equal(memberLookups(), before, 'clean messages make no member lookups');
  const fromMod = await h.message('@everyone meeting now', { user: IDS.mod });
  assert.notEqual(h.fake.state.messages[G].find((x) => x.id === fromMod.id)?.deleted, true, 'staff are still exempt');
  assert.ok(memberLookups() > before, 'the staff check ran once a rule matched');
  const fromMember = await h.message('@everyone meeting now', { user: IDS.member });
  assert.equal(h.fake.state.messages[G].find((x) => x.id === fromMember.id)?.deleted, true, 'members are still filtered');
});

test('automod deletes a whole flood burst even with deletes running side by side', T, async () => {
  const h = await createHarness({ apps: ['automod'] });
  const sent = [];
  for (let i = 0; i < 9; i++) sent.push(await h.message(`flood line ${i}`, { user: IDS.member }));
  await h.engine.service('automod').idle();
  for (const m of sent) assert.equal(h.fake.state.messages[G].find((x) => x.id === m.id)?.deleted, true, `message ${m.content} deleted`);
  const deletes = h.fake.calls.filter((c) => c.method === 'DELETE' && /\/messages\//.test(c.path)).map((c) => c.path);
  assert.equal(new Set(deletes).size, deletes.length, 'no message is deleted twice');
});

test('welcome returns before the welcome post is sent, and joins still post in order', T, async () => {
  const h = await createHarness({ apps: ['welcome'] });
  const hold = holdSends(h, (o) => o.channelId === W);
  const a = uuid(1);
  const b = uuid(2);
  assert.equal(await finishes(h.join(a, { username: 'first' })), true, 'first join finished while its post was held');
  assert.equal(await finishes(h.join(b, { username: 'second' })), true, 'second join finished while its post was held');
  await settle();
  assert.equal(hold.held.length, 2);
  assert.equal(h.sent(W).length, 0);
  await hold.release();
  await h.engine.service('welcome').idle(S);
  const posts = h.sent(W);
  assert.equal(posts.length, 2);
  assert.equal(posts[0].content, `<@${a}>`);
  assert.equal(posts[1].content, `<@${b}>`);
});

test('welcome leave messages are posted after the event returns', T, async () => {
  const h = await createHarness({ apps: ['welcome'] });
  h.engine.settings.patchApp(S, 'welcome', { leave: true });
  const id = uuid(3);
  await h.join(id, { username: 'visitor' });
  await h.engine.service('welcome').idle(S);
  const before = h.sent(W).length;
  const hold = holdSends(h, (o) => o.channelId === W);
  assert.equal(await finishes(h.leave(id)), true, 'leave finished while its post was held');
  await settle();
  assert.equal(hold.held.length, 1);
  await hold.release();
  await h.engine.service('welcome').idle(S);
  assert.equal(h.sent(W).length, before + 1);
});

test('pocket AFK notes and welcome-back notes do not hold the message event', T, async () => {
  const h = await createHarness({ apps: ['pocket'], fakeClock: true });
  await h.slash('afk', 'lunch', { user: IDS.member });
  await h.advance(5 * 60_000);
  const hold = holdSends(h, (o) => o.channelId === G && o.opts?.replyTo);
  assert.equal(await finishes(h.message(`hey <@${IDS.member}>`, { user: IDS.member2 })), true, 'mention finished while the AFK note was held');
  assert.equal(h.engine.service('pocket').afkOf(IDS.member).count, 1, 'the mention was counted before the event returned');
  assert.equal(await finishes(h.message('back now', { user: IDS.member })), true, 'return finished while the welcome back was held');
  assert.equal(h.engine.service('pocket').afkOf(IDS.member), null, 'AFK was cleared before the event returned');
  assert.equal(hold.held.length, 2);
  await hold.release();
  const texts = h.sent(G).map((m) => m.content);
  assert.ok(texts.some((t) => /💤 \*\*Sam\*\* is AFK: lunch/.test(t)), 'AFK note posted');
  assert.ok(texts.some((t) => /Welcome back/.test(t) && /mentioned 1 time/.test(t)), 'welcome back posted');
});

test('pocket bookmarks are DMed after the reaction event returns', T, async () => {
  const h = await createHarness({ apps: ['pocket'], fakeClock: true });
  const msg = await h.message('save this for later', { user: IDS.member2 });
  const hold = holdSends(h, (o) => o.channelId === dmOf(IDS.member));
  assert.equal(await finishes(h.react(msg.id, '💬', { user: IDS.member })), true, 'reaction finished while the DM was held');
  assert.equal(hold.held.length, 1);
  assert.equal(h.sent(dmOf(IDS.member)).length, 0);
  await hold.release();
  const dms = h.sent(dmOf(IDS.member));
  assert.equal(dms.length, 1);
  assert.match(h.textOf(dms[0]), /save this for later/);
  await h.react(msg.id, '💬', { user: IDS.member, remove: true });
  await h.react(msg.id, '💬', { user: IDS.member });
  assert.equal(h.sent(dmOf(IDS.member)).length, 1, 'the same message is still only bookmarked once');
});

test('pocket gives the bookmark slot back when the DM fails', T, async () => {
  const h = await createHarness({ apps: ['pocket'], fakeClock: true });
  const msg = await h.message('try me twice', { user: IDS.member2 });
  const budget = h.engine.budget;
  const real = budget.send;
  budget.send = (o) => (o.channelId === dmOf(IDS.member) ? Promise.reject(new Error('DMs closed')) : real.call(budget, o));
  await h.react(msg.id, '💬', { user: IDS.member });
  await settle();
  budget.send = real;
  await h.react(msg.id, '💬', { user: IDS.member, remove: true });
  await h.react(msg.id, '💬', { user: IDS.member });
  assert.equal(h.sent(dmOf(IDS.member)).length, 1, 'a failed bookmark can be tried again');
});

test('level-up reward roles are given after the XP event returns', T, async () => {
  const h = await createHarness({ apps: ['levels'] });
  await h.slash('levels', 'reward 2 @Gamer', { user: IDS.admin });
  const svc = h.engine.service('levels');
  const api = h.bot.api;
  let openRoles;
  const gate = new Promise((r) => { openRoles = r; });
  h.bot.api = (method, p, body) => (method === 'PUT' && p.includes(`/roles/${IDS.roles.gamer}`) ? gate.then(() => api(method, p, body)) : api(method, p, body));
  assert.equal(await finishes(svc.addXp(S, IDS.member, totalXpForLevel(2), 'test', { channelId: G })), true, 'XP was added while the role was still being given');
  assert.equal(svc.getUser(S, IDS.member).level, 2, 'the level changed before the call returned');
  assert.ok(!h.fake.memberOf(S, IDS.member).roles.includes(IDS.roles.gamer), 'the role is still on its way');
  openRoles();
  await svc.settle();
  await settle();
  assert.ok(h.fake.memberOf(S, IDS.member).roles.includes(IDS.roles.gamer), 'the reward role was given');
  assert.ok(h.sent(G).some((m) => m.content.includes(`<@${IDS.member}>`) && /level 2/.test(m.content)), 'the level-up message was posted');
});

test('two level-ups for one member are handled in order', T, async () => {
  const h = await createHarness({ apps: ['levels'] });
  await h.slash('levels', 'reward 2 @Gamer', { user: IDS.admin });
  await h.slash('levels', 'reward 5 @VIP', { user: IDS.admin });
  await h.slash('levels', 'stack off', { user: IDS.admin });
  const svc = h.engine.service('levels');
  await svc.addXp(S, IDS.member, totalXpForLevel(2), 'test');
  await svc.addXp(S, IDS.member, totalXpForLevel(5) - totalXpForLevel(2), 'test');
  await svc.settle();
  const roles = h.fake.memberOf(S, IDS.member).roles;
  assert.ok(roles.includes(IDS.roles.vip), 'has the top reward');
  assert.ok(!roles.includes(IDS.roles.gamer), 'the lower reward was taken off after the second level-up');
});

test('an achievement DM does not hold the message that unlocked it', T, async () => {
  const h = await createHarness({ apps: ['economy', 'levels', 'achievements'], fakeClock: true });
  patchGlobalConfig(h.engine, 'economy', { activityPay: { chat: 0, voice: 0, levelup: 0, weekly: 500 } });
  h.engine.store.update('levels', GLOBAL_KEY, (d) => { d.users ||= {}; d.users[IDS.member] = { xp: 10, level: 0, voiceSeconds: 0, messages: 999, lastXpAt: 0 }; return d; }, { users: {} });
  const hold = holdSends(h, (o) => o.channelId === dmOf(IDS.member));
  assert.equal(await finishes(h.message('this one makes a thousand', { user: IDS.member })), true, 'message finished while the DM was held');
  assert.deepEqual(h.engine.service('achievements').list(IDS.member), ['msgs1k'], 'unlocked before the DM went out');
  assert.equal(hold.held.length, 1);
  await hold.release();
  const dms = h.sent(dmOf(IDS.member));
  assert.equal(dms.length, 1);
  assert.match(h.textOf(dms[0]), /Achievement unlocked!/);
});

test('edit logs look up only the author, and skip the lookup for messages already seen', T, async () => {
  const h = await createHarness({ apps: ['mod'] });
  h.engine.settings.patchCore(S, { logChannel: LOG });
  h.engine.settings.patchApp(S, 'mod', { logEdits: true, logDeletes: true });
  const svc = h.engine.service('mod').messageLogs;
  svc.setWindow(60_000);
  const listPages = () => h.fake.callsTo('GET', new RegExp(`/servers/${S}/members(\\?|$)`)).length;
  const oneMember = () => h.fake.callsTo('GET', new RegExp(`/servers/${S}/members/${IDS.member2}$`)).length;
  const fire = async (type, data) => { await h.bot.handle({ id: Date.now() + Math.random(), type, data: { server_id: S, ...data }, created_at: new Date().toISOString() }); await settle(); };
  const pagesBefore = listPages();
  const seen = await h.message('first draft', { user: IDS.member2 });
  h.engine.perms.invalidate();
  const lookupsBefore = oneMember();
  await fire('message_update', { id: seen.id, channel_id: G, author_id: IDS.member2, content: 'second draft' });
  assert.equal(oneMember(), lookupsBefore, 'a cached message needs no member lookup');
  await fire('message_delete', { id: 'never-seen', channel_id: G, author_id: IDS.member2 });
  assert.equal(oneMember(), lookupsBefore + 1, 'an unseen message looks up just its author');
  assert.equal(listPages(), pagesBefore, 'the member list is never paged');
  await svc.flush(S);
  await settle();
  const text = h.sent(LOG).map((m) => h.textOf(m)).join('\n');
  assert.match(text, /second draft/);
});

test('voice rooms are made before the event returns, and the panel follows', T, async () => {
  const h = await createHarness({ apps: ['voice'], fakeClock: true });
  h.engine.config.voiceMoveWaits = [0, 0];
  await h.slash('voice', 'setup', { user: IDS.admin });
  const createId = h.engine.settings.appConfig(S, 'voice').createChannelId;
  const hold = holdSends(h, (o) => /ready/.test(String(o.content || '')));
  assert.equal(await finishes(h.voiceJoin(IDS.member, { channel: createId })), true, 'voice join finished while the panel was held');
  const rooms = () => Object.values(h.engine.store.get('voice', S, { rooms: {} }).rooms || {});
  const room = rooms().find((r) => r.ownerId === IDS.member);
  assert.ok(room, 'the room was saved before the event returned');
  assert.equal(room.panel, null, 'no panel yet');
  assert.equal(hold.held.length, 1);
  await hold.release();
  await h.engine.service('voice').idle();
  const saved = rooms().find((r) => r.id === room.id);
  assert.ok(saved.panel?.messageId, 'the panel was saved on the room');
});

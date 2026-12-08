import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS, uuid, eventStamp, settle } from '../harness.js';
import { evaluate, rewardOf } from '../../apps/achievements.js';
import { GLOBAL_KEY, patchGlobalConfig } from '../../engine/global.js';

const S = IDS.server;
const OTHER = '5e000000-0000-4000-8000-0000000000ee';
const G = IDS.channels.general;
const START = Date.parse('2026-11-07T12:00:00Z');

const gate = () => {
  let open;
  const p = new Promise((r) => { open = r; });
  return { p, open };
};

let evId = 90_000;

function rawMessage(h, server, content, user = IDS.member) {
  const data = { id: uuid(7), channel_id: G, server_id: server, author_id: user, author: { id: user, username: 'sam', display_name: 'Sam' }, content, created_at: new Date().toISOString(), mentioned: false, author_bot: false };
  return h.engine.events.dispatch({ id: ++evId, type: 'message', data, created_at: eventStamp() });
}

function rawSlash(h, { command, args, server, channel, user }) {
  const data = { id: uuid(8), token: `race${evId}`, command, args, channel_id: channel, server_id: server, user_id: user, username: 'sam', expires_at: null };
  h.fake.pendingInteractions.set(data.id, data);
  h.engine.events.dispatch({ id: ++evId, type: 'command', data, created_at: eventStamp() });
  return data.id;
}

async function until(check, what) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await settle(1);
  }
  throw new Error(`timed out waiting for ${what}`);
}

test('levels: a no-XP rollback in one server keeps a message counted in another server meanwhile', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  t.mock.method(Math, 'random', () => 0);
  const h = await createHarness({ apps: ['levels'] });
  h.engine.settings.patchApp(OTHER, 'levels', { noXpRoles: [IDS.roles.vip] });
  const held = gate();
  let waiting = false;
  const member = h.engine.perms.member;
  h.engine.perms.member = async (sid, uid) => {
    if (sid !== OTHER) return member(sid, uid);
    waiting = true;
    await held.p;
    return { id: uid, roles: [IDS.roles.vip] };
  };
  const msgs = () => h.engine.service('levels').getUser(S, IDS.member).messages;

  await h.message('first one counts', { user: IDS.member });
  await h.message('this one waits for later', { user: IDS.member });
  assert.equal(msgs(), 1);
  t.mock.timers.tick(61_000);

  await rawMessage(h, OTHER, 'posted where I earn no XP');
  await until(() => waiting, 'the no-XP role check');
  await rawMessage(h, S, 'posted in the other server meanwhile');
  await settle(2);
  held.open();
  await h.engine.events.idle();

  t.mock.timers.tick(61_000);
  await h.message('and now it all adds up', { user: IDS.member });
  assert.equal(msgs(), 4, 'both waiting messages plus the new one are counted, and the no-XP one is not');
});

test('achievements: an unlock that lands while another check runs is not dropped', async () => {
  const h = await createHarness({ apps: ['economy', 'levels', 'achievements'], fakeClock: true });
  patchGlobalConfig(h.engine, 'economy', { activityPay: { chat: 0, voice: 0, levelup: 0, weekly: 0 } });
  const eco = h.engine.service('economy');
  const add = eco.add;
  const held = gate();
  let waiting = false;
  eco.add = async (...args) => {
    if (String(args[3] || '').startsWith('Achievement:') && !waiting) {
      waiting = true;
      await held.p;
    }
    return add.apply(eco, args);
  };
  const first = evaluate(h.engine, IDS.member, { messages: 1000 });
  await until(() => waiting, 'the first reward payment');
  const second = await evaluate(h.engine, IDS.member, { streak: 7 });
  assert.deepEqual(second, [], 'the second check hands its work to the one already running');
  const twice = await evaluate(h.engine, IDS.member, { messages: 1000 });
  assert.deepEqual(twice, []);
  held.open();
  const out = await first;
  await settle();
  const list = h.engine.service('achievements').list(IDS.member);
  assert.ok(list.includes('msgs1k'));
  assert.ok(list.includes('streak7'), 'the streak unlock from the other event is not lost');
  assert.deepEqual(out.sort(), ['msgs1k', 'streak7']);
  assert.equal(eco.balance(S, IDS.member), rewardOf(h.engine, 'msgs1k') + rewardOf(h.engine, 'streak7'), 'each reward is paid exactly once');
});

test('clans: an invite started before the leader hands over the clan is refused', async () => {
  const h = await createHarness({ apps: ['economy', 'levels', 'clans'], fakeClock: true });
  h.engine.service('economy').add(GLOBAL_KEY, IDS.member, 600, 'Test funds');
  await h.slash('clan', 'create Night Owls OWL', { user: IDS.member });
  await h.slash('clan', 'invite @riley', { user: IDS.member });
  await h.slash('clan', 'accept', { user: IDS.member2 });
  const OUT = 'a0000000-0000-4000-8000-0000000000f2';
  (h.fake.state.members.elsewhere ||= []).push({ id: OUT, username: 'jo', display_name: 'jo', nickname: null, roles: [], joined_at: '2026-01-01T00:00:00Z' });
  const held = gate();
  let waiting = false;
  const user = h.engine.bot.user.bind(h.engine.bot);
  h.engine.bot.user = async (id) => {
    if (id === OUT) {
      waiting = true;
      await held.p;
    }
    return user(id);
  };
  const outboxBefore = (h.engine.store.get('clans', GLOBAL_KEY, {}).outbox?.[IDS.member] || []).length;
  const dmChannel = `d${IDS.member.slice(1)}`;
  const inviteId = rawSlash(h, { command: 'clan', args: `invite ${OUT}`, server: null, channel: dmChannel, user: IDS.member });
  await until(() => waiting, 'the invitee lookup');
  const handId = rawSlash(h, { command: 'clan', args: 'leader @riley', server: S, channel: G, user: IDS.member });
  await until(() => h.answersFor(handId).length > 0, 'the hand over');
  assert.match(h.textOf(h.answersFor(handId).at(-1)), /leads \*\*Night Owls\*\*/);
  held.open();
  await h.engine.events.idle();
  await settle();
  assert.match(h.textOf(h.answersFor(inviteId).at(-1)), /That changed/);
  const doc = h.engine.store.get('clans', GLOBAL_KEY, {});
  assert.equal((doc.invites?.[OUT] || []).length, 0, 'no invite is saved for someone who no longer leads');
  assert.equal((doc.outbox?.[IDS.member] || []).length, outboxBefore);
  assert.equal(h.sent(`d${OUT.slice(1)}`).length, 0, 'no invite DM goes out');
});

test('economy: undoing a reset keeps Shards earned in other servers since the reset', async () => {
  const h = await createHarness({ apps: ['economy'], fakeClock: true });
  patchGlobalConfig(h.engine, 'economy', { startBalance: 100 });
  const eco = h.engine.service('economy');
  eco.add(S, IDS.member, 250, 'Work');
  const before = eco.balance(S, IDS.member);
  const ans = await h.slash('economy', 'reset @sam', { user: IDS.owner });
  assert.match(h.textOf(ans.at(-1)), /Wallet reset/);
  eco.add(OTHER, IDS.member, 40, 'Party win');
  assert.equal(eco.balance(S, IDS.member), 140, 'a fresh wallet with the starting balance plus the new win');
  await h.clickButton('Undo', { user: IDS.owner, in: ans });
  const w = h.engine.store.get('economy', GLOBAL_KEY, {}).users[IDS.member];
  assert.equal(w.bal, before + 40, 'the old wallet comes back with the new win added, and no second starting balance');
  assert.ok(w.hist.some((e) => e[1] === 40 && /Party win/.test(e[2])), 'the new win stays in the history');
  assert.equal(w.hist.filter((e) => e[2] === 'Starting balance').length, 1);
});

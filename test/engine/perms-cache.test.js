import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPerms } from '../../engine/perms.js';
import { createHarness, IDS, uuid } from '../harness.js';

const S = IDS.server;
const G = IDS.channels.general;

const gate = () => {
  let open;
  const p = new Promise((r) => { open = r; });
  return { p, open };
};

function fakeBot({ server = { id: 's1', owner_id: 'owner' }, member = { id: 'u1', roles: [] }, roles = [] } = {}) {
  const calls = { server: 0, member: 0, roles: 0 };
  const gates = {};
  const bot = {
    me: { id: 'bot' },
    calls,
    gates,
    async server() { calls.server++; if (gates.server) await gates.server.p; if (server instanceof Error) throw server; return server; },
    async member(sid, uid) { calls.member++; if (gates.member) await gates.member.p; if (member instanceof Error) throw member; return typeof member === 'function' ? member(uid) : member; },
    async roles() { calls.roles++; if (gates.roles) await gates.roles.p; if (roles instanceof Error) throw roles; return roles; },
  };
  return bot;
}

const settings = (core = {}) => ({ core: () => core });
const tick = () => new Promise((r) => setImmediate(r));

test('identical lookups that miss at the same time share one request', async () => {
  const bot = fakeBot();
  bot.gates.server = gate();
  const perms = createPerms({ bot, settings: settings() });
  const all = Promise.all([perms.server('s1'), perms.server('s1'), perms.server('s1')]);
  bot.gates.server.open();
  const [a, b, c] = await all;
  assert.equal(bot.calls.server, 1);
  assert.equal(a, b);
  assert.equal(b, c);
  await perms.server('s1');
  assert.equal(bot.calls.server, 1, 'the answer is cached afterwards');
});

test('a failed lookup is never cached', async () => {
  let fail = true;
  const bot = fakeBot();
  bot.server = async () => { bot.calls.server++; if (fail) throw Object.assign(new Error('busy'), { status: 503 }); return { id: 's1', owner_id: 'owner' }; };
  const perms = createPerms({ bot, settings: settings() });
  await assert.rejects(perms.server('s1'), /busy/);
  fail = false;
  assert.equal((await perms.server('s1')).owner_id, 'owner');
  assert.equal(bot.calls.server, 2);
});

test('a lookup that finishes after it was cleared does not put old data back', async () => {
  const bot = fakeBot();
  bot.gates.server = gate();
  const perms = createPerms({ bot, settings: settings() });
  const first = perms.server('s1');
  perms.invalidate('s:s1');
  bot.gates.server.open();
  await first;
  bot.gates.server = null;
  await perms.server('s1');
  assert.equal(bot.calls.server, 2, 'the cleared answer was asked for again');
});

test('level() asks for the server, the member and the roles at the same time', async () => {
  const bot = fakeBot({ member: { id: 'u1', roles: ['rmod'] }, roles: [{ id: 'rmod', name: 'Mods', perms: { kick_members: true } }] });
  bot.gates.server = gate();
  const perms = createPerms({ bot, settings: settings() });
  const pending = perms.level('s1', 'u1');
  await tick();
  assert.deepEqual(bot.calls, { server: 1, member: 1, roles: 1 }, 'nothing waits for the server first');
  bot.gates.server.open();
  assert.equal(await pending, 'mod');
  assert.equal(bot.calls.member, 1, 'the member is fetched once');
});

test('level() gives the same answers as before', async () => {
  const roles = [
    { id: 's1', name: '@everyone', perms: { send_messages: true } },
    { id: 'radmin', name: 'Admins', perms: { manage_server: true } },
    { id: 'rkick', name: 'Kickers', perms: { kick_members: true } },
    { id: 'rcustom', name: 'Helpers', perms: {} },
  ];
  const members = { admin: ['radmin'], kicker: ['rkick'], helper: ['rcustom'], plain: [] };
  const bot = fakeBot({ roles, member: (uid) => ({ id: uid, roles: members[uid] || [] }) });
  const perms = createPerms({ bot, settings: settings({ modRoles: ['rcustom'] }), isBotOwner: (u) => u === 'boss' });
  assert.equal(await perms.level('s1', 'owner'), 'owner');
  assert.equal(await perms.level('s1', 'boss'), 'owner');
  assert.equal(await perms.level('s1', 'admin'), 'admin');
  assert.equal(await perms.level('s1', 'kicker'), 'mod');
  assert.equal(await perms.level('s1', 'helper'), 'mod');
  assert.equal(await perms.level('s1', 'plain'), 'member');
  assert.equal(await perms.level(null, 'plain'), 'member');

  const noServer = createPerms({ bot: fakeBot({ server: new Error('down'), roles, member: { id: 'x', roles: ['radmin'] } }), settings: settings() });
  assert.equal(await noServer.level('s1', 'x'), 'admin', 'a failed server lookup still checks roles');
  const noRoles = createPerms({ bot: fakeBot({ roles: new Error('down'), member: { id: 'x', roles: ['rcustom'] } }), settings: settings({ modRoles: ['rcustom'] }) });
  assert.equal(await noRoles.level('s1', 'x'), 'mod', 'without roles, YapOS mod roles still count');
  const noMember = createPerms({ bot: fakeBot({ roles, member: new Error('down') }), settings: settings({ modRoles: ['rcustom'] }) });
  assert.equal(await noMember.level('s1', 'x'), 'member', 'without the member, @everyone perms do not count');
});

test('a join or leave in one server leaves every other server cached', async () => {
  const h = await createHarness({ apps: [] });
  const other = uuid(7);
  h.fake.state.servers[other] = { id: other, name: 'Other', owner_id: IDS.owner };
  h.fake.state.members[other] = [];
  h.fake.state.roles[other] = [];
  const gets = () => h.fake.callsTo('GET', /^\/servers\//).length;
  assert.equal(await h.engine.perms.level(S, IDS.mod), 'mod');
  assert.equal(await h.engine.perms.level(S, IDS.admin), 'admin');
  const warm = gets();
  await h.join(uuid(8), { server: other });
  await h.leave(uuid(8), { server: other });
  assert.equal(await h.engine.perms.level(S, IDS.mod), 'mod');
  assert.equal(await h.engine.perms.level(S, IDS.admin), 'admin');
  assert.equal(gets(), warm, 'no new lookups for the untouched server');
});

test('a join only forgets that member, the member list and the server count', async () => {
  const h = await createHarness({ apps: [] });
  const ctx = h.engine.contextFor({ server_id: S, channel_id: G, user_id: IDS.admin }, { app: 'sys' });
  await h.engine.perms.level(S, IDS.mod);
  await ctx.members();
  const newbie = uuid(9);
  await h.engine.perms.member(S, newbie);
  const before = {
    server: h.fake.callsTo('GET', /^\/servers\/[^/]+$/).length,
    roles: h.fake.callsTo('GET', /\/roles$/).length,
    mod: h.fake.callsTo('GET', new RegExp(`/members/${IDS.mod}$`)).length,
    newbie: h.fake.callsTo('GET', new RegExp(`/members/${newbie}$`)).length,
    list: h.fake.callsTo('GET', /\/members\?limit/).length,
  };
  await h.join(newbie);
  assert.equal((await h.engine.perms.member(S, newbie))?.id, newbie, 'the joiner is looked up fresh');
  await h.engine.perms.level(S, IDS.mod);
  await h.engine.perms.server(S);
  await ctx.members();
  assert.equal(h.fake.callsTo('GET', new RegExp(`/members/${newbie}$`)).length, before.newbie + 1);
  assert.equal(h.fake.callsTo('GET', new RegExp(`/members/${IDS.mod}$`)).length, before.mod, 'other members stay cached');
  assert.equal(h.fake.callsTo('GET', /\/roles$/).length, before.roles, 'roles stay cached');
  assert.equal(h.fake.callsTo('GET', /^\/servers\/[^/]+$/).length, before.server + 1, 'the server is asked again for a fresh member count');
  assert.equal(h.fake.callsTo('GET', /\/members\?limit/).length, before.list + 1, 'the member list is fetched again');
});

test('cache.invalidate only clears the one server', async () => {
  const h = await createHarness({ apps: [] });
  const calls = [];
  const original = h.engine.perms.invalidate;
  h.engine.perms.invalidate = (prefix) => { calls.push(prefix); return original(prefix); };
  h.engine.cache.invalidate(S);
  h.engine.cache.invalidate(null);
  assert.deepEqual(calls, [`m:${S}:`], 'only this server is cleared, and a missing id clears nothing');
});

test('findUser looks up a mention or id directly instead of downloading the member list', async () => {
  const h = await createHarness({ apps: [] });
  const ctx = h.engine.contextFor({ server_id: S, channel_id: G, user_id: IDS.admin }, { app: 'sys' });
  const lists = () => h.fake.callsTo('GET', /\/members\?limit/).length;
  const direct = (id) => h.fake.callsTo('GET', new RegExp(`/members/${id}$`)).length;
  const byMention = await ctx.findUser(`<@${IDS.member}>`);
  assert.equal(byMention.id, IDS.member);
  assert.equal(byMention.username, 'sam');
  assert.equal((await ctx.findUser(IDS.member2)).id, IDS.member2);
  assert.equal(lists(), 0, 'no member list download for a mention or id');
  assert.equal(direct(IDS.member), 1);
  const stranger = uuid(5);
  assert.deepEqual(await ctx.findUser(`<@${stranger}>`), { id: stranger }, 'someone not in the server still comes back as an id');
  await ctx.members();
  const listed = lists();
  assert.equal((await ctx.findUser(`<@${IDS.mod}>`)).id, IDS.mod);
  assert.equal(direct(IDS.mod), 0, 'a warm member list answers without a request');
  assert.equal((await ctx.findUser('morgan')).id, IDS.mod, 'names still use the list');
  assert.equal(lists(), listed);
  const dm = h.engine.contextFor({ channel_id: 'dm1', user_id: IDS.member, dm: true }, { app: 'sys' });
  assert.deepEqual(await dm.findUser(`<@${IDS.mod}>`), { id: IDS.mod });
});

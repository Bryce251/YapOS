import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createYapinApi } from '../../engine/yapin-api.js';
import { createCaps } from '../../engine/caps.js';
import { createHarness, IDS, uuid } from '../harness.js';

const S = IDS.server;
const G = IDS.channels.general;

const ctxOf = (h, extra = {}) => h.engine.contextFor({ server_id: S, channel_id: G, user_id: IDS.admin, ...extra }, { app: 'sys' });
const searches = (h) => h.fake.callsTo('GET', /\/members\?query=/);

function addMember(h, username, extra = {}) {
  const m = { id: uuid(4), username, display_name: extra.display_name ?? username, nickname: extra.nickname ?? null, roles: [], joined_at: '2026-02-01T00:00:00Z' };
  h.fake.state.members[S].push(m);
  return m;
}

function rig({ members = [], fail = null } = {}) {
  let t = 5_000_000;
  const calls = [];
  const caps = createCaps({ settings: { core: () => ({}) }, log: null, now: () => t });
  const bot = {
    async searchMembers(sid, q, { limit }) {
      calls.push({ sid, q, limit });
      const e = typeof fail === 'function' ? fail(calls.length) : fail;
      if (e) throw e;
      return typeof members === 'function' ? members(q) : members;
    },
  };
  const api = createYapinApi({ bot, caps, now: () => t });
  return { api, caps, calls, get now() { return t; }, set now(v) { t = v; } };
}

const err = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

test('findUser finds people the cached list does not have yet', async () => {
  const h = await createHarness({ apps: [], features: { memberSearch: true } });
  const ctx = ctxOf(h);
  await ctx.members();
  const zed = addMember(h, 'zedthegreat');
  const found = await ctx.findUser('zed');
  assert.equal(found?.id, zed.id);
  assert.equal(searches(h).length, 1);
  assert.match(searches(h)[0].path, /query=zed&limit=25/);
  assert.equal(h.engine.caps.state(S, 'member_search'), true);
});

test('findUser prefers an exact name and skips the search when the cache already has it', async () => {
  const h = await createHarness({ apps: [], features: { memberSearch: true } });
  const ctx = ctxOf(h);
  assert.equal((await ctx.findUser('sam')).id, IDS.member);
  assert.equal((await ctx.findUser('@Mo')).id, IDS.mod, 'a nickname counts as exact');
  assert.equal(searches(h).length, 0);
  await ctx.members();
  const maxine = addMember(h, 'maxine');
  const max = addMember(h, 'max');
  assert.equal((await ctx.findUser('max')).id, max.id);
  assert.equal((await ctx.findUser('maxi')).id, maxine.id);
});

test('findUser keeps the local guess when the search agrees, and mentions never search', async () => {
  const h = await createHarness({ apps: [], features: { memberSearch: true } });
  const ctx = ctxOf(h);
  assert.equal((await ctx.findUser('ril')).id, IDS.member2);
  assert.equal((await ctx.findUser(`<@${IDS.member}>`)).id, IDS.member);
  assert.equal((await ctx.findUser(IDS.member)).id, IDS.member);
  assert.equal(searches(h).length, 1);
  assert.equal(await ctx.findUser(''), null);
  assert.equal(await ctx.findUser('   '), null);
});

test('with member search off, findUser falls back to the cached list and remembers', async () => {
  const h = await createHarness({ apps: [], probeNewFeatures: true });
  const ctx = ctxOf(h);
  await ctx.members();
  addMember(h, 'zedthegreat');
  assert.equal(await ctx.findUser('zed'), null);
  assert.equal(h.engine.caps.state(S, 'member_search'), false);
  assert.equal(await ctx.findUser('zed'), null);
  assert.equal(searches(h).length, 1, 'asked once, then remembered as off');
  assert.equal(h.lines.length, 0);
  assert.equal((await ctx.findUser('sam')).id, IDS.member);
});

test('in DMs findUser never searches', async () => {
  const h = await createHarness({ apps: [], features: { memberSearch: true } });
  const ctx = h.engine.contextFor({ channel_id: 'd1', user_id: IDS.member, dm: true }, { app: 'sys' });
  ctx.members = async () => [];
  assert.equal(await ctx.findUser('zed'), null);
  assert.deepEqual(await ctx.userSuggestions('zed'), []);
  assert.equal(searches(h).length, 0);
});

test('userSuggestions uses the search when it can and the cached names when it cannot', async () => {
  const h = await createHarness({ apps: [], features: { memberSearch: true } });
  const ctx = ctxOf(h);
  addMember(h, 'samwise');
  addMember(h, 'samantha');
  assert.deepEqual(await ctx.userSuggestions('sam'), ['@sam', '@samwise', '@samantha']);
  assert.deepEqual(await ctx.userSuggestions('sam', { limit: 1 }), ['@sam']);
  assert.equal(searches(h).length, 1, 'the second call came from the cache');

  const off = await createHarness({ apps: [] });
  const ctx2 = ctxOf(off);
  assert.deepEqual(await ctx2.userSuggestions('rilye'), ['@riley']);
  assert.deepEqual(await ctx2.userSuggestions(''), []);
  assert.deepEqual(await ctx2.userSuggestions(`<@${IDS.member}>`), []);
  const broken = ctxOf(off);
  broken.members = async () => { throw new Error('nope'); };
  assert.deepEqual(await broken.userSuggestions('xyz'), []);
});

test('searchMembers trims the query, caches for a minute and shares a running search', async () => {
  const r = rig({ members: [{ id: 'u1', username: 'sam' }] });
  assert.deepEqual(await r.api.searchMembers('s1', '  @Sam  '), { ok: true, members: [{ id: 'u1', username: 'sam' }] });
  assert.deepEqual(r.calls[0], { sid: 's1', q: 'Sam', limit: 25 });
  await r.api.searchMembers('s1', 'sam');
  assert.equal(r.calls.length, 1, 'same query in any case is cached');
  await Promise.all([r.api.searchMembers('s1', 'sa'), r.api.searchMembers('s1', 'sa')]);
  assert.equal(r.calls.length, 2);
  r.now += 60_001;
  await r.api.searchMembers('s1', 'sam');
  assert.equal(r.calls.length, 3);
  assert.deepEqual(await r.api.searchMembers('s1', '@'), { ok: false, reason: 'empty', members: [] });
  assert.equal((await r.api.searchMembers('s1', 'x'.repeat(50))).ok, true);
  assert.equal(r.calls.at(-1).q.length, 32);
  assert.equal(r.caps.state('s1', 'member_search'), true);
});

test('searchMembers stays under 25 searches a minute without asking Yapin\'', async () => {
  const r = rig({ members: [] });
  for (let i = 0; i < 25; i++) assert.equal((await r.api.searchMembers('s1', `q${i}`)).ok, true);
  assert.deepEqual(await r.api.searchMembers('s1', 'q25'), { ok: false, reason: 'limited', members: [] });
  assert.equal(r.calls.length, 25);
  assert.equal((await r.api.searchMembers('s1', 'q3')).ok, true, 'cached answers still work');
  r.now += 60_001;
  assert.equal((await r.api.searchMembers('s1', 'q25')).ok, true);
});

test('searchMembers handles off, 429, denied and other failures without throwing', async () => {
  const off = rig({ fail: err(403, "This isn't on for this server yet", { code: 'feature_off' }) });
  assert.deepEqual(await off.api.searchMembers('s1', 'sam'), { ok: false, reason: 'off', members: [] });
  assert.equal(off.caps.state('s1', 'member_search'), false);
  assert.deepEqual(await off.api.searchMembers('s1', 'bob'), { ok: false, reason: 'off', members: [] });
  assert.equal(off.calls.length, 1);

  const slow = rig({ fail: (n) => (n === 1 ? err(429, 'Slow down', { retryAfter: 10 }) : null), members: [] });
  assert.equal((await slow.api.searchMembers('s1', 'sam')).reason, 'limited');
  assert.equal((await slow.api.searchMembers('s1', 'bob')).reason, 'limited');
  assert.equal(slow.calls.length, 1);
  slow.now += 10_001;
  assert.equal((await slow.api.searchMembers('s1', 'bob')).ok, true);

  const denied = rig({ fail: err(403, 'Missing permission', { code: 'missing_permission' }) });
  assert.equal((await denied.api.searchMembers('s1', 'sam')).reason, 'denied');
  const broken = rig({ fail: err(500, 'boom') });
  assert.equal((await broken.api.searchMembers('s1', 'sam')).reason, 'failed');
});

test('an older Yapin\' that ignores the query cannot hand back the wrong person', async () => {
  const r = rig({ members: [{ id: 'u1', username: 'alex' }, { id: 'u2', username: 'bo', nickname: 'Samurai' }, { id: 'u3', username: 'sam' }] });
  const out = await r.api.searchMembers('s1', 'sam');
  assert.deepEqual(out.members.map((m) => m.id), ['u2', 'u3']);
});

test('without bot.searchMembers it calls the members route with the query', async () => {
  const paths = [];
  const caps = createCaps({ settings: { core: () => ({}) }, log: null });
  const api = createYapinApi({ bot: { api: async (m, p) => { paths.push(p); return { members: [{ id: 'u1', username: 'sam lee' }] }; } }, caps });
  const out = await api.searchMembers('s1', 'sam lee', { limit: 5 });
  assert.equal(out.members.length, 1);
  assert.deepEqual(paths, ['/servers/s1/members?query=sam%20lee&limit=5']);
});

test('the fake member search puts exact matches first and needs the feature on', async () => {
  const h = await createHarness({ apps: [], features: { memberSearch: true } });
  addMember(h, 'samuel');
  addMember(h, 'xsam', { display_name: 'Sam' });
  const list = await h.bot.searchMembers(S, 'SAM', { limit: 2 });
  assert.deepEqual(list.map((m) => m.username), ['sam', 'xsam']);
  const off = await createHarness({ apps: [], probeNewFeatures: true });
  const e = await off.bot.searchMembers(S, 'sam').catch((x) => x);
  assert.equal(e.code, 'feature_off');
  const all = await off.bot.members(S);
  assert.equal(all.length, off.fake.state.members[S].length, 'the normal member list is unchanged');
});

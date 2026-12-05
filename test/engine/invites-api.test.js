import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createYapinApi } from '../../engine/yapin-api.js';
import { createCaps } from '../../engine/caps.js';
import { createHarness, IDS } from '../harness.js';

const S = IDS.server;

const noCodes = (p) => assert.doesNotMatch(`${p.title} ${p.body}`, /\b(403|404|429)\b|feature_off|missing_permission/);

test('createInvite makes a link and deleteInvite removes it', async () => {
  const h = await createHarness({ apps: [], features: { invites: true } });
  const made = await h.engine.yapin.createInvite(S);
  assert.equal(made.ok, true);
  assert.equal(made.invite.code, 'inv1');
  assert.equal(made.invite.url, 'https://www.yapin.gg/invite/inv1');
  assert.equal(made.invite.inviter_id, IDS.bot);
  assert.deepEqual(h.fake.state.invites[S].map((i) => i.code), ['inv1']);
  assert.equal(h.engine.caps.state(S, 'invite_create'), true);
  assert.equal(h.engine.selfActions.recent(S, 'invite_create', { targetId: 'inv1' }), true);
  assert.deepEqual((await h.bot.invites(S)).map((i) => i.code), ['inv1']);

  const gone = await h.engine.yapin.deleteInvite(S, 'inv1');
  assert.deepEqual(gone, { ok: true });
  assert.equal(h.fake.state.invites[S].length, 0);
  assert.equal(h.engine.selfActions.recent(S, 'invite_delete', { targetId: 'inv1' }), true);

  const missing = await h.engine.yapin.deleteInvite(S, 'inv1');
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'missing');
  noCodes(missing);
  const blank = await h.engine.yapin.deleteInvite(S, '  ');
  assert.equal(blank.reason, 'refused');
});

test('with invites off the first try marks it and later ones skip the call', async () => {
  const h = await createHarness({ apps: [], probeNewFeatures: true });
  const out = await h.engine.yapin.createInvite(S);
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'off');
  noCodes(out);
  assert.equal(h.engine.caps.state(S, 'invite_create'), false);
  const again = await h.engine.yapin.createInvite(S);
  assert.equal(again.reason, 'off');
  assert.equal((await h.engine.yapin.deleteInvite(S, 'x')).reason, 'off');
  assert.equal(h.fake.callsTo('POST', /\/invites$/).length, 1);
  assert.equal(h.lines.length, 0);
});

test('the harness default keeps invites off without asking', async () => {
  const h = await createHarness({ apps: [] });
  assert.equal((await h.engine.yapin.createInvite(S)).reason, 'off');
  assert.equal(h.fake.callsTo('POST', /\/invites$/).length, 0);
});

test('a bot without Create Invite gets a plain-language dialog', async () => {
  const h = await createHarness({ apps: [], features: { invites: true } });
  h.fake.state.inviteDenied.add(S);
  const out = await h.engine.yapin.createInvite(S);
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'denied');
  assert.match(out.body, /Create Invite/);
  noCodes(out);
  assert.notEqual(h.engine.caps.state(S, 'invite_create'), false);

  h.fake.fail('DELETE', /\/invites\//, { status: 403, error: 'Missing permission', code: 'missing_permission', times: 1 });
  const del = await h.engine.yapin.deleteInvite(S, 'abc');
  assert.equal(del.reason, 'denied');
  assert.match(del.body, /Manage Server/);
});

test('only 9 invite changes a minute go out, and a 429 is explained', async () => {
  let t = 0;
  const calls = [];
  const caps = createCaps({ settings: { core: () => ({}) }, log: null, now: () => t });
  const bot = {
    createInvite: async () => { calls.push('create'); return { code: `c${calls.length}`, url: 'u' }; },
    deleteInvite: async () => { calls.push('delete'); return { ok: true }; },
  };
  const api = createYapinApi({ bot, caps, now: () => t });
  for (let i = 0; i < 5; i++) assert.equal((await api.createInvite('s1')).ok, true);
  for (let i = 0; i < 4; i++) assert.equal((await api.deleteInvite('s1', `c${i + 1}`)).ok, true);
  const tenth = await api.createInvite('s2');
  assert.deepEqual(tenth, { ok: false, reason: 'limited', status: null, title: 'Too many invite changes', body: "Yapin' allows 10 invite changes a minute. Try again in a minute." });
  assert.equal((await api.deleteInvite('s1', 'c5')).reason, 'limited');
  assert.equal(calls.length, 9);
  t = 60_001;
  assert.equal((await api.createInvite('s1')).ok, true);

  const busy = createYapinApi({ bot: { createInvite: async () => { throw Object.assign(new Error('Too many'), { status: 429, retryAfter: 30 }); } }, caps, now: () => t });
  const limited = await busy.createInvite('s1');
  assert.equal(limited.reason, 'limited');
  assert.equal(limited.title, 'Too many invite changes');
});

test('without the SDK helpers it uses the invite routes directly', async () => {
  const paths = [];
  const caps = createCaps({ settings: { core: () => ({}) }, log: null });
  const bot = {
    api: async (m, p) => {
      paths.push(`${m} ${p}`);
      return m === 'POST' ? { invite: { code: 'z9', url: 'https://www.yapin.gg/invite/z9' } } : { ok: true };
    },
  };
  const api = createYapinApi({ bot, caps });
  assert.equal((await api.createInvite('s1')).invite.code, 'z9');
  assert.deepEqual(await api.deleteInvite('s1', 'a/b'), { ok: true });
  assert.deepEqual(paths, ['POST /servers/s1/invites', 'DELETE /servers/s1/invites/a%2Fb']);
});

test('an older Yapin\' without the invite route counts as off', async () => {
  const caps = createCaps({ settings: { core: () => ({}) }, log: null });
  const api = createYapinApi({ bot: { createInvite: async () => { throw Object.assign(new Error('Not found'), { status: 404 }); } }, caps });
  const out = await api.createInvite('s1');
  assert.equal(out.reason, 'off');
  assert.equal(caps.state('s1', 'invite_create'), false);
  const odd = createYapinApi({ bot: { createInvite: async () => ({}) }, caps: createCaps({ settings: { core: () => ({}) }, log: null }) });
  const empty = await odd.createInvite('s1');
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'failed');
});

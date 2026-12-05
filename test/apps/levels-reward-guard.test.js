import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS } from '../harness.js';
import { levelFor, totalXpForLevel, wantedRewards } from '../../apps/levels.js';

const S = IDS.server;
const R = IDS.roles;
const U = IDS.member;
const LOG = IDS.channels.modlog;

const nowIso = () => new Date().toISOString();

async function make({ level = 6, rewards = { 2: R.gamer, 5: R.vip }, stack = true, has = [R.gamer, R.vip], ...opts } = {}) {
  const h = await createHarness({ apps: ['levels'], features: { audit: true, ...(opts.features || {}) }, ...opts });
  const xp = totalXpForLevel(level);
  h.engine.store.set('levels', 'global', { users: { [U]: { xp, level: levelFor(xp), voiceSeconds: 0, messages: 0, lastXpAt: 0 } } });
  h.engine.settings.patchApp(S, 'levels', { rewards, stackRewards: stack });
  h.engine.settings.patchCore(S, { logChannel: LOG });
  const m = h.fake.memberOf(S, U);
  for (const r of has) if (!m.roles.includes(r)) m.roles.push(r);
  h.engine.perms.invalidate();
  return h;
}

const rolesOf = (h, uid = U) => h.fake.memberOf(S, uid).roles;
const without = (h, rid, uid = U) => rolesOf(h, uid).filter((r) => r !== rid);
const putsFor = (h, rid, uid = U) => h.fake.callsTo('PUT', new RegExp(`/members/${uid}/roles/${rid}$`)).length;
const auditCalls = (h) => h.fake.callsTo('GET', /\/audit-log/).length;

function removedBy(h, actor, rid, uid = U) {
  return h.fake.addAudit(S, { actor_id: actor, action: 'member_role_remove', target_kind: 'member', target_id: uid, extra: { role_id: rid }, created_at: nowIso() });
}

test('wantedRewards keeps the grantRewards math', () => {
  const cfg = { rewards: { 2: 'a', 5: 'b', 10: 'c' } };
  assert.deepEqual(wantedRewards(cfg, 1), { earned: [], wanted: [], top: null });
  assert.deepEqual(wantedRewards(cfg, 6).wanted, ['a', 'b']);
  assert.equal(wantedRewards(cfg, 6).top.roleId, 'b');
  assert.deepEqual(wantedRewards({ ...cfg, stackRewards: false }, 12).wanted, ['c']);
  assert.deepEqual(wantedRewards({ rewards: { 2: 'a', 4: 'a' } }, 9).wanted, ['a']);
  assert.deepEqual(wantedRewards({}, 50).wanted, []);
});

test('a reward that Yapin itself took away is given back quietly', async () => {
  const h = await make();
  removedBy(h, null, R.vip);
  const sentBefore = h.sent().length;
  await h.memberUpdate(U, { roles: without(h, R.vip) });
  assert.equal(putsFor(h, R.vip), 1);
  assert.ok(rolesOf(h).includes(R.vip));
  assert.equal(h.sent().length, sentBefore, 'nothing is posted to chat');
});

test('a reward a moderator removed stays removed', async () => {
  const h = await make();
  removedBy(h, IDS.mod, R.vip);
  await h.memberUpdate(U, { roles: without(h, R.vip) });
  assert.equal(putsFor(h, R.vip), 0);
  assert.ok(!rolesOf(h).includes(R.vip));
});

test('a reward another bot removed stays removed', async () => {
  const h = await make();
  removedBy(h, 'b0000000-0000-4000-8000-0000000000ff', R.gamer);
  await h.memberUpdate(U, { roles: without(h, R.gamer) });
  assert.equal(putsFor(h, R.gamer), 0);
});

test('a role YapOS took off on purpose is not given back', async () => {
  const h = await make({ stack: false, has: [R.gamer, R.vip] });
  await h.engine.service('levels').rewardsEverywhere(U, 6);
  await h.settle();
  assert.ok(!rolesOf(h).includes(R.gamer), 'keep-highest mode took the lower reward off');
  removedBy(h, IDS.bot, R.gamer);
  await h.memberUpdate(U, { roles: [...rolesOf(h)] });
  assert.equal(putsFor(h, R.gamer), 0);

  const h2 = await make();
  await h2.bot.removeRole(S, U, R.vip);
  removedBy(h2, IDS.bot, R.vip);
  await h2.memberUpdate(U, { roles: [...rolesOf(h2)] });
  assert.equal(putsFor(h2, R.vip), 0, 'my own removal was on purpose');
  assert.equal(auditCalls(h2), 0, 'no audit lookup needed for my own removal');
});

test('a YapOS removal without a record of meaning it is not given back, since a person may have asked for it', async () => {
  const h = await make();
  removedBy(h, IDS.bot, R.vip);
  await h.memberUpdate(U, { roles: without(h, R.vip) });
  assert.equal(putsFor(h, R.vip), 0);
  assert.ok(!rolesOf(h).includes(R.vip));
});

test('one system removal record never justifies a second give-back after a moderator removes it', async () => {
  const h = await make();
  removedBy(h, null, R.vip);
  await h.memberUpdate(U, { roles: without(h, R.vip) });
  assert.equal(putsFor(h, R.vip), 1);
  h.fake.memberOf(S, U).roles = without(h, R.vip);
  await h.memberUpdate(U, { roles: [...rolesOf(h)] });
  assert.equal(putsFor(h, R.vip), 1, 'the moderator removal is not in the log yet, and the old record was used already');
  assert.ok(!rolesOf(h).includes(R.vip));
});

test('a system record next to a moderator record for the same role is left alone', async () => {
  const h = await make();
  const t = Date.now();
  h.fake.addAudit(S, { actor_id: IDS.mod, action: 'member_role_remove', target_kind: 'member', target_id: U, extra: { role_id: R.vip }, created_at: new Date(t - 20_000).toISOString() });
  h.fake.addAudit(S, { actor_id: null, action: 'member_role_remove', target_kind: 'member', target_id: U, extra: { role_id: R.vip }, created_at: new Date(t).toISOString() });
  await h.memberUpdate(U, { roles: without(h, R.vip) });
  assert.equal(putsFor(h, R.vip), 0);
});

test('a system removal of another member or another role does not give this one back', async () => {
  const h = await make();
  removedBy(h, null, R.vip, IDS.member2);
  removedBy(h, null, R.member);
  await h.memberUpdate(U, { roles: without(h, R.vip) });
  assert.equal(putsFor(h, R.vip), 0);
});

test('without an audit record nothing is given back', async () => {
  const h = await make();
  await h.memberUpdate(U, { roles: without(h, R.vip) });
  assert.equal(putsFor(h, R.vip), 0);
  assert.ok(auditCalls(h) >= 1);
});

test('when the audit log is off nothing changes and nothing is shown', async () => {
  const h = await make({ probeNewFeatures: true, features: { audit: false } });
  const linesBefore = h.lines.length;
  const sentBefore = h.sent().length;
  await h.memberUpdate(U, { roles: without(h, R.vip) });
  assert.equal(putsFor(h, R.vip), 0);
  assert.equal(h.engine.caps.state(S, 'audit_log'), false);
  const calls = auditCalls(h);
  assert.equal(calls, 1);
  await h.memberUpdate(U, { roles: without(h, R.gamer) });
  assert.equal(auditCalls(h), calls, 'the off cap is remembered');
  assert.equal(h.lines.length, linesBefore, 'no warnings or errors logged');
  assert.equal(h.sent().length, sentBefore);
});

test('when my role cannot see the audit log nothing changes', async () => {
  const h = await make();
  h.fake.state.auditDenied.add(S);
  removedBy(h, null, R.vip);
  const linesBefore = h.lines.length;
  await h.memberUpdate(U, { roles: without(h, R.vip) });
  assert.equal(putsFor(h, R.vip), 0);
  assert.equal(h.lines.length, linesBefore);
});

test('the loop guard stops after three give-backs an hour and says so once', async () => {
  const h = await make();
  for (let i = 0; i < 5; i++) {
    h.fake.memberOf(S, U).roles = without(h, R.vip);
    removedBy(h, null, R.vip);
    await h.memberUpdate(U, { roles: [...rolesOf(h)] });
  }
  assert.equal(putsFor(h, R.vip), 3);
  await h.settle();
  const notes = h.sent(LOG).filter((m) => /keeps taking/.test(h.textOf(m)));
  assert.equal(notes.length, 1);
  assert.match(h.textOf(notes[0]), /Something keeps taking \*\*@VIP\*\* away from Sam, so I stopped giving it back\./);
});

test('late events, the bot, level 0 and members without rewards are ignored', async () => {
  const h = await make();
  removedBy(h, null, R.vip);
  await h.memberUpdate(U, { roles: without(h, R.vip), lateBy: 10 * 60_000 });
  assert.equal(putsFor(h, R.vip), 0);
  assert.equal(auditCalls(h), 0);

  await h.memberUpdate(IDS.bot, { roles: [] });
  await h.memberUpdate(IDS.member2, { roles: [R.member] });
  assert.equal(auditCalls(h), 0);

  const h2 = await make({ level: 1 });
  await h2.memberUpdate(U, { roles: [R.member] });
  assert.equal(auditCalls(h2), 0);

  const h3 = await make({ rewards: {} });
  await h3.memberUpdate(U, { roles: [R.member] });
  assert.equal(auditCalls(h3), 0);
});

test('at most three missing rewards are handled per event', async () => {
  const extra = 'r0000000-0000-4000-8000-0000000000aa';
  const h = await make({ level: 10, rewards: { 1: R.gamer, 2: R.vip, 3: R.member, 9: extra }, has: [] });
  h.fake.state.roles[S].push({ id: extra, name: 'Extra', color: null, position: 2, perms: {}, auto: null, mentionable: false });
  h.engine.perms.invalidate();
  for (const r of [R.gamer, R.vip, R.member, extra]) removedBy(h, null, r);
  await h.memberUpdate(U, { roles: [] });
  const puts = h.fake.callsTo('PUT', /\/members\/[^/]+\/roles\//).length;
  assert.equal(puts, 3);
});

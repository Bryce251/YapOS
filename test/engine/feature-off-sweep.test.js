import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS, settle } from '../harness.js';

const S = IDS.server;
const LOG = IDS.channels.modlog;
const NEW_PATHS = [
  ['POST', /\/channels\/[^/]+\/typing$/],
  ['GET', /\/servers\/[^/]+\/members\?query=/],
  ['GET', /\/servers\/[^/]+\/audit-log/],
  ['POST', /\/servers\/[^/]+\/invites$/],
  ['DELETE', /\/servers\/[^/]+\/invites\//],
];
let seq = 0;
const gone = () => `c0000000-0000-4000-8777-${String(++seq).padStart(12, '0')}`;

async function normalServer() {
  const h = await createHarness({ probeNewFeatures: true });
  const info = [];
  const base = h.engine.log.info.bind(h.engine.log);
  h.engine.log.info = (...a) => { info.push(a.join(' ')); return base(...a); };
  h.engine.settings.patchCore(S, { logChannel: LOG });
  h.engine.settings.patchApp(S, 'mod', { logMembers: true });
  h.engine.service('mod').serverLog.setWindow(60_000);
  return { h, info };
}

const calls = (h, [method, re]) => h.fake.callsTo(method, re).length;
const noisy = (h) => h.lines.filter((l) => /\b(WARN|ERROR)\b/i.test(l));
const everyText = (h, answers = []) => [...answers.map((a) => h.textOf(a)), ...h.sent().map((m) => h.textOf(m))].join('\n');

test('on a normal server every 1.6 feature answers feature_off once, falls back quietly and is not asked again', async () => {
  const { h, info } = await normalServer();
  const alerts = h.engine.service('mod').alerts;
  const serverLog = h.engine.service('mod').serverLog;

  for (let i = 0; i < 3; i++) {
    await h.engine.typing.during(IDS.channels.general, async () => settle(), { serverId: S });
    await h.engine.typing.during(IDS.channels.news, async () => settle(), { serverId: S });
  }
  assert.equal(h.engine.typing.active, 0);

  const who1 = await h.slash('mod', 'user ril', { user: IDS.mod });
  const who2 = await h.slash('mod', 'user rile', { user: IDS.mod });
  assert.doesNotMatch(everyText(h, [...who1, ...who2]), /\b403\b|feature_off|isn't on for this server/i);

  for (let i = 0; i < 6; i++) {
    await h.channelDeleted(gone());
    await alerts.idle(S);
  }
  await h.banEvent(IDS.member2);
  await h.roleEvent('create', { id: 'r0000000-0000-4000-8000-0000000000e1', name: 'Fresh' });
  await h.memberUpdate(IDS.member, { roles: [IDS.roles.member, IDS.roles.vip] });
  await h.memberUpdate(IDS.member, { roles: [IDS.roles.member] });
  await serverLog.flush(S);
  await settle();
  const logText = h.sent(LOG).map((m) => h.textOf(m)).join('\n');
  assert.match(logText, /Lots of deletions/);
  assert.match(logText, /Someone \(I can't see who/);
  assert.doesNotMatch(logText, / by <@/);
  assert.doesNotMatch(logText, /unknown/i);

  const inv1 = await h.slash('welcome', 'invite', { user: IDS.admin });
  const inv2 = await h.slash('welcome', 'invite', { user: IDS.admin });
  const invText = everyText(h, [...inv1, ...inv2]);
  assert.match(invText, /Invite links aren't on here yet/);
  assert.doesNotMatch(invText, /\b403\b|feature_off/);

  for (const route of NEW_PATHS) assert.ok(calls(h, route) <= 1, `${route[0]} ${route[1]} was asked ${calls(h, route)} times`);
  assert.equal(calls(h, NEW_PATHS[0]), 1, 'typing was probed once for the server');
  assert.equal(calls(h, NEW_PATHS[1]), 1, 'member search was probed once');
  assert.equal(calls(h, NEW_PATHS[2]), 1, 'the audit log was probed once');
  assert.equal(calls(h, NEW_PATHS[3]), 1, 'making an invite was tried once');

  for (const cap of ['typing', 'member_search', 'audit_log', 'invite_create']) {
    assert.equal(h.engine.caps.state(S, cap), false, `${cap} is remembered as off`);
    assert.equal(info.filter((l) => l.includes(`"${cap}" looks off`)).length, 1, `${cap} is logged once`);
  }
  assert.deepEqual(noisy(h), []);
});

test('a feature that answered feature_off is not asked again while it is remembered as off', async () => {
  const { h } = await normalServer();
  await h.engine.typing.ping(IDS.channels.general, { serverId: S });
  assert.equal(h.engine.caps.state(S, 'typing'), false);
  const seen = h.fake.callsTo('POST', /\/typing$/).length;
  await h.engine.typing.ping(IDS.channels.news, { serverId: S });
  assert.equal(h.fake.callsTo('POST', /\/typing$/).length, seen);
  const r1 = await h.engine.yapin.searchMembers(S, 'sa');
  const r2 = await h.engine.yapin.searchMembers(S, 'ri');
  assert.equal(r1.reason, 'off');
  assert.equal(r2.reason, 'off');
  assert.equal(h.fake.callsTo('GET', /members\?query=/).length, 1);
  const a1 = await h.engine.audit.recent(S);
  const a2 = await h.engine.audit.recent(S);
  assert.equal(a1.reason, 'off');
  assert.equal(a2.reason, 'off');
  assert.equal(h.fake.callsTo('GET', /audit-log/).length, 1);
  assert.equal(h.engine.audit.available(S), false);
});

test('hand deletions on a server without a log channel never ask the audit log', async () => {
  const h = await createHarness({ apps: ['mod'], features: { audit: true } });
  const alerts = h.engine.service('mod').alerts;
  for (let i = 0; i < 6; i++) {
    await h.channelDeleted(gone());
    await alerts.idle(S);
  }
  await h.banEvent(IDS.member2);
  await settle();
  assert.equal(h.fake.callsTo('GET', /audit-log/).length, 0);
  assert.equal(h.sent().filter((m) => /Lots of deletions/.test(h.textOf(m))).length, 0);
});

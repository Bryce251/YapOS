import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS, settle } from '../harness.js';
import { UNKNOWN_ACTOR } from '../../engine/server-watch.js';

const S = IDS.server;
const LOG = IDS.channels.modlog;
const R = IDS.roles;
const now = () => new Date().toISOString();
let seq = 0;
const gone = () => `c0000000-0000-4000-8999-${String(++seq).padStart(12, '0')}`;

const make = async ({ audit = false, probe = false, channel = true, fakeClock = false } = {}) => {
  const h = await createHarness({ apps: ['mod'], features: { audit }, probeNewFeatures: probe, fakeClock });
  if (channel) h.engine.settings.patchCore(S, { logChannel: LOG });
  h.engine.service('mod').serverLog.setWindow(60_000);
  const alerts = h.engine.service('mod').alerts;
  return { h, alerts };
};

const alertsIn = (h) => h.sent(LOG).filter((m) => (m.embeds || []).some((e) => /Lots of deletions/.test(e.title || '')));

async function deleteChannelBy(h, alerts, actor) {
  const id = gone();
  if (actor) h.fake.addAudit(S, { actor_id: actor, action: 'channel_delete', target_kind: 'channel', target_id: id, created_at: now() });
  await h.channelDeleted(id);
  await alerts.idle(S);
  await settle();
  return id;
}

const punishments = (h) => [
  ...h.fake.callsTo('POST', /\/(bans|kick|timeouts)$/),
  ...h.fake.callsTo('DELETE', /\/members\/[^/]+\/roles\//),
  ...h.fake.callsTo('PATCH', /\/roles\//),
];

test('five channel deletions by one person post one alert that names them', async () => {
  const { h, alerts } = await make({ audit: true });
  for (let i = 0; i < 4; i++) await deleteChannelBy(h, alerts, IDS.admin);
  assert.equal(alertsIn(h).length, 0, 'four is under the default of five');
  await deleteChannelBy(h, alerts, IDS.admin);
  const posted = alertsIn(h);
  assert.equal(posted.length, 1);
  const e = posted[0].embeds[0];
  assert.equal(e.title, '🚨 Lots of deletions');
  assert.match(e.description, new RegExp(`^<@${IDS.admin}> deleted 5 channels in the last 3 minutes\\.`));
  assert.match(e.description, /I don't punish anyone by myself/);
  assert.equal(e.footer.text, 'Mass deletion alert · change it in /mod settings');
  assert.equal(posted[0].content, '', 'no ping roles set');
  assert.deepEqual(punishments(h), [], 'an alert never punishes anyone');
});

test('more deletions in the same burst edit the alert instead of posting again', async () => {
  const { h, alerts } = await make({ audit: true });
  h.engine.settings.patchApp(S, 'mod', { nukePing: [R.admin] });
  for (let i = 0; i < 5; i++) await deleteChannelBy(h, alerts, IDS.admin);
  const first = alertsIn(h)[0];
  assert.equal(first.content, `<@&${R.admin}>`);
  h.fake.addAudit(S, { actor_id: IDS.admin, action: 'role_delete', target_kind: 'role', target_id: R.gamer, created_at: now() });
  await h.roleEvent('delete', { id: R.gamer, name: 'Gamer' });
  await alerts.idle(S);
  h.fake.addAudit(S, { actor_id: IDS.admin, action: 'member_ban', target_kind: 'member', target_id: IDS.member2, created_at: now() });
  await h.banEvent(IDS.member2);
  await alerts.idle(S);
  await new Promise((r) => setTimeout(r, 1700));
  await settle();
  assert.equal(alertsIn(h).length, 1, 'still one alert');
  const edits = h.fake.callsTo('PATCH', new RegExp(`/messages/${first.id}$`));
  assert.ok(edits.length >= 1, 'the alert was edited');
  const latest = alertsIn(h)[0];
  assert.match(latest.embeds[0].description, /deleted 5 channels, deleted 1 role and banned 1 member/);
  assert.equal(latest.content, `<@&${R.admin}>`, 'edits keep the same pings and add none');
  assert.ok(edits.every((c) => c.body.content === undefined));
});

test('without the audit log the alert says it cannot see who', async () => {
  const { h, alerts } = await make();
  for (let i = 0; i < 5; i++) {
    await h.roleEvent('delete', { id: `role-gone-${i}`, name: `Gone ${i}` });
    await alerts.idle(S);
  }
  const posted = alertsIn(h);
  assert.equal(posted.length, 1);
  assert.ok(posted[0].embeds[0].description.startsWith(`${UNKNOWN_ACTOR} deleted 5 roles in the last 3 minutes.`));
  assert.equal(h.fake.callsTo('GET', /\/audit-log/).length, 0);
});

test('where the audit log is off it is asked once and the alert still comes, quietly', async () => {
  const { h, alerts } = await make({ probe: true });
  for (let i = 0; i < 5; i++) await deleteChannelBy(h, alerts, null);
  assert.equal(alertsIn(h).length, 1);
  assert.equal(h.fake.callsTo('GET', /\/audit-log/).length, 1);
  assert.equal(h.engine.caps.state(S, 'audit_log'), false);
  assert.deepEqual(h.lines.filter((l) => /\b(WARN|ERROR)\b/i.test(l)), []);
});

test('mixed deletions and bans by one person add up', async () => {
  const { h, alerts } = await make();
  await deleteChannelBy(h, alerts, null);
  await deleteChannelBy(h, alerts, null);
  await h.roleEvent('delete', { id: 'role-mix-1', name: 'One' });
  await h.roleEvent('delete', { id: 'role-mix-2', name: 'Two' });
  await h.banEvent(IDS.member2);
  await alerts.idle(S);
  await settle();
  const posted = alertsIn(h);
  assert.equal(posted.length, 1);
  assert.match(posted[0].embeds[0].description, /deleted 2 channels, deleted 2 roles and banned 1 member in the last 3 minutes/);
});

test('different people are counted apart', async () => {
  const { h, alerts } = await make({ audit: true });
  for (let i = 0; i < 3; i++) await deleteChannelBy(h, alerts, IDS.admin);
  for (let i = 0; i < 3; i++) await deleteChannelBy(h, alerts, IDS.owner);
  assert.equal(alertsIn(h).length, 0);
});

test('YapOS\'s own deletions and bans never count', async () => {
  const { h, alerts } = await make({ audit: true });
  for (let i = 0; i < 6; i++) {
    const { channel } = await h.bot.api('POST', `/servers/${S}/channels`, { name: `room-${i}` });
    await h.bot.api('DELETE', `/channels/${channel.id}`);
    await h.channelDeleted(channel.id);
    await alerts.idle(S);
  }
  for (let i = 0; i < 5; i++) {
    const id = gone();
    h.fake.addAudit(S, { actor_id: IDS.bot, action: 'channel_delete', target_kind: 'channel', target_id: id, created_at: now() });
    await h.channelDeleted(id);
    await alerts.idle(S);
  }
  await settle();
  assert.equal(alertsIn(h).length, 0);
});

test('no alert when alerts are off, the count is not reached, the events are late or there is no log channel', async () => {
  const off = await make();
  off.h.engine.settings.patchApp(S, 'mod', { nukeAlert: false });
  for (let i = 0; i < 6; i++) await deleteChannelBy(off.h, off.alerts, null);
  assert.equal(alertsIn(off.h).length, 0);

  const late = await make();
  for (let i = 0; i < 6; i++) {
    await late.h.channelDeleted(gone(), { lateBy: 5 * 60_000 });
    await late.alerts.idle(S);
  }
  assert.equal(alertsIn(late.h).length, 0);

  const high = await make();
  high.h.engine.settings.patchApp(S, 'mod', { nukeCount: 10 });
  for (let i = 0; i < 9; i++) await deleteChannelBy(high.h, high.alerts, null);
  assert.equal(alertsIn(high.h).length, 0);
  await deleteChannelBy(high.h, high.alerts, null);
  assert.equal(alertsIn(high.h).length, 1);

  const none = await make({ channel: false });
  for (let i = 0; i < 6; i++) await deleteChannelBy(none.h, none.alerts, null);
  assert.equal(none.h.sent().filter((m) => /Lots of deletions/.test(none.h.textOf(m))).length, 0);
});

test('the burst resets after a quiet window', async () => {
  const { h, alerts } = await make({ fakeClock: true });
  for (let i = 0; i < 4; i++) await deleteChannelBy(h, alerts, null);
  await h.skip(4 * 60_000);
  await deleteChannelBy(h, alerts, null);
  assert.equal(alertsIn(h).length, 0, 'the first four were more than 3 minutes ago');
  for (let i = 0; i < 4; i++) {
    await h.skip(30_000);
    await deleteChannelBy(h, alerts, null);
  }
  assert.equal(alertsIn(h).length, 1);
  assert.match(alertsIn(h)[0].embeds[0].description, /deleted 5 channels/);
  alerts.reset();
  assert.equal(alerts.tracker().size, 0);
});

test('typed /mod alerts shows and changes the settings, admins only', async () => {
  const { h } = await make();
  const last = (ans) => h.textOf(ans[ans.length - 1]);
  let ans = await h.slash('mod', 'alerts', { user: IDS.admin });
  assert.match(last(ans), /🟢 On: one alert when one person makes \*\*5\*\* channel or role deletions or bans within \*\*3 minutes\*\*/);
  ans = await h.slash('mod', 'alerts 8 10m', { user: IDS.admin });
  assert.match(last(ans), /Deletion alerts saved/);
  let cfg = h.engine.settings.appConfig(S, 'mod');
  assert.equal(cfg.nukeCount, 8);
  assert.equal(cfg.nukeMinutes, 10);
  await h.slash('mod', 'alerts 6', { user: IDS.admin });
  cfg = h.engine.settings.appConfig(S, 'mod');
  assert.equal(cfg.nukeCount, 6);
  assert.equal(cfg.nukeMinutes, 10);
  ans = await h.slash('mod', 'nuke ping @Admin @Moderator', { user: IDS.admin });
  assert.match(last(ans), /Alert pings saved/);
  assert.deepEqual(h.engine.settings.appConfig(S, 'mod').nukePing, [R.admin, R.mod]);
  ans = await h.slash('mod', 'alerts ping @everyone', { user: IDS.admin });
  assert.match(last(ans), /I won't ping everyone/);
  ans = await h.slash('mod', 'alerts ping off', { user: IDS.admin });
  assert.deepEqual(h.engine.settings.appConfig(S, 'mod').nukePing, []);
  ans = await h.slash('mod', 'alerts 2 3m', { user: IDS.admin });
  assert.match(last(ans), /whole number from 3 to 50/);
  ans = await h.slash('mod', 'alerts 5 2h', { user: IDS.admin });
  assert.match(last(ans), /1 to 60 minutes/);
  ans = await h.slash('mod', 'alerts banana', { user: IDS.admin });
  assert.match(last(ans), /I didn't get that/);
  ans = await h.slash('mod', 'antinuke off', { user: IDS.admin });
  assert.match(last(ans), /Deletion alerts off/);
  assert.equal(h.engine.settings.appConfig(S, 'mod').nukeAlert, false);
  await h.slash('mod', 'alerts on', { user: IDS.mod });
  assert.equal(h.engine.settings.appConfig(S, 'mod').nukeAlert, false, 'mods cannot change it');
});

test('settings buttons toggle alerts and the form saves count, window and pings', async () => {
  const { h } = await make();
  const ans = await h.slash('mod', 'settings', { user: IDS.admin });
  assert.match(h.textOf(ans[ans.length - 1]), /Deletion alerts/);
  const toggle = h.findButton('Deletion alerts: On', ans);
  assert.ok(toggle);
  await h.click(toggle.custom_id, { user: IDS.admin, messageId: toggle.messageId });
  assert.equal(h.engine.settings.appConfig(S, 'mod').nukeAlert, false);
  const set = h.findButton('Alert settings', ans);
  const form = await h.click(set.custom_id, { user: IDS.admin, messageId: set.messageId });
  assert.ok(form.some((a) => a.type === 'modal'), 'opens a pop-up form');
  let saved = await h.submit('yo:mod:nukesave', { count: '7', minutes: '5', ping: '@Admin, Moderator' }, { user: IDS.admin });
  assert.match(h.textOf(saved[saved.length - 1]), /Deletion alerts saved/);
  let cfg = h.engine.settings.appConfig(S, 'mod');
  assert.equal(cfg.nukeCount, 7);
  assert.equal(cfg.nukeMinutes, 5);
  assert.deepEqual(cfg.nukePing, [R.admin, R.mod]);
  saved = await h.submit('yo:mod:nukesave', { count: '99', minutes: '5', ping: '' }, { user: IDS.admin });
  assert.match(h.textOf(saved[saved.length - 1]), /whole number from 3 to 50/);
  saved = await h.submit('yo:mod:nukesave', { count: '5', minutes: '5', ping: 'none' }, { user: IDS.mod });
  cfg = h.engine.settings.appConfig(S, 'mod');
  assert.equal(cfg.nukeCount, 7, 'a mod cannot save the form');
  const modView = await h.slash('mod', 'settings', { user: IDS.mod });
  const modToggle = h.findButton('Deletion alerts', modView);
  const refused = await h.click(modToggle.custom_id, { user: IDS.mod, messageId: modToggle.messageId });
  assert.match(h.textOf(refused[refused.length - 1]), /Needs Admin|Only admins/);
  assert.equal(h.engine.settings.appConfig(S, 'mod').nukeAlert, false);
});

test('dashboard fields for the new settings validate their values', async () => {
  const { h } = await make();
  const fields = h.engine.apps.get('mod').def.dashboard;
  const field = (key) => fields.find((f) => f.key === key);
  const ctx = h.engine.contextFor({ server_id: S, channel_id: IDS.channels.general, user_id: IDS.admin }, { app: 'mod' });
  for (const key of ['logBans', 'logServer', 'logMembers', 'nukeAlert']) {
    assert.equal(field(key).type, 'boolean');
    assert.equal(field(key).web, true);
    assert.deepEqual(await field(key).validate(ctx, true), { value: true });
    assert.ok((await field(key).validate(ctx, 'maybe')).error);
  }
  assert.deepEqual(await field('nukeCount').validate(ctx, 5), { value: 5 });
  assert.ok((await field('nukeCount').validate(ctx, 2)).error);
  assert.ok((await field('nukeCount').validate(ctx, 51)).error);
  assert.deepEqual(await field('nukeMinutes').validate(ctx, 60), { value: 60 });
  assert.ok((await field('nukeMinutes').validate(ctx, 0)).error);
  assert.ok((await field('nukeMinutes').validate(ctx, 61)).error);
  assert.equal(field('nukePing').type, 'roles');
  assert.deepEqual(await field('nukePing').validate(ctx, [R.admin, `<@&${R.mod}>`]), { value: [R.admin, R.mod] });
  assert.deepEqual(await field('nukePing').validate(ctx, []), { value: [] });
  assert.ok((await field('nukePing').validate(ctx, ['r0000000-0000-4000-8000-00000000dead'])).error);
  assert.ok((await field('nukePing').validate(ctx, [R.admin, R.mod, R.vip, R.gamer, R.member, R.top])).error, 'up to 5 roles');
  assert.ok((await field('nukePing').validate(ctx, 'nope')).error);
});

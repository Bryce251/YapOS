import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS, settle } from '../harness.js';

const S = IDS.server;
const LOG = IDS.channels.modlog;
const R = IDS.roles;
const now = () => new Date().toISOString();

const make = async ({ audit = false, probe = false, members = false, channel = true } = {}) => {
  const h = await createHarness({ apps: ['mod'], features: { audit }, probeNewFeatures: probe });
  if (channel) h.engine.settings.patchCore(S, { logChannel: LOG });
  if (members) h.engine.settings.patchApp(S, 'mod', { logMembers: true });
  const svc = h.engine.service('mod').serverLog;
  svc.setWindow(60_000);
  return { h, svc };
};

const flush = async (h, svc) => { await svc.flush(S); await settle(); };
const logText = (h) => h.sent(LOG).map((m) => h.textOf(m)).join('\n---\n');
const auditCalls = (h) => h.fake.callsTo('GET', /\/audit-log/).length;
const noisy = (h) => h.lines.filter((l) => /\b(WARN|ERROR)\b/i.test(l));

test('a ban done by hand is logged, without "by" when the audit log is off', async () => {
  const { h, svc } = await make();
  await h.banEvent(IDS.member2);
  assert.equal(svc.pending(S), 1);
  await flush(h, svc);
  const text = logText(h);
  assert.match(text, /🔨 Member banned/);
  assert.match(text, new RegExp(`<@${IDS.member2}> \\(riley\\)`));
  assert.doesNotMatch(text, / by </);
  assert.doesNotMatch(text, /unknown/i);
  assert.equal(auditCalls(h), 0, 'the audit log is known to be off, so it is never asked');
  assert.equal(h.engine.store.get('mod', S, { cases: [] }).cases.length, 0, 'no case is made for a hand ban');
});

test('with the audit log on, the log says who did it', async () => {
  const { h, svc } = await make({ audit: true });
  h.fake.addAudit(S, { actor_id: IDS.admin, action: 'member_ban', target_kind: 'member', target_id: IDS.member2, created_at: now() });
  await h.banEvent(IDS.member2);
  h.fake.addAudit(S, { actor_id: IDS.mod, action: 'member_unban', target_kind: 'member', target_id: IDS.member, created_at: now() });
  await h.banEvent(IDS.member, { removed: true, username: 'sam' });
  await flush(h, svc);
  const text = logText(h);
  assert.match(text, new RegExp(`🔨 Member banned[\\s\\S]*<@${IDS.member2}> \\(riley\\) by <@${IDS.admin}>`));
  assert.match(text, new RegExp(`🔓 Ban lifted[\\s\\S]*<@${IDS.member}> \\(sam\\) by <@${IDS.mod}>`));
  assert.ok(auditCalls(h) >= 1);
  assert.equal(h.engine.audit.available(S), true);
});

test('bans and unbans YapOS made itself are not logged twice', async () => {
  const { h, svc } = await make();
  await h.slash('ban', `<@${IDS.member2}> spam`, { user: IDS.admin });
  assert.equal(h.fake.callsTo('POST', /\/bans$/).length, 1);
  await h.banEvent(IDS.member2);
  await flush(h, svc);
  assert.doesNotMatch(logText(h), /Member banned/);
  assert.match(logText(h), /Case #1: Ban/, 'the case itself is still logged');
});

test('an audit entry naming YapOS hides the log line even without a local record', async () => {
  const { h, svc } = await make({ audit: true });
  h.fake.addAudit(S, { actor_id: IDS.bot, action: 'member_ban', target_kind: 'member', target_id: IDS.member2, created_at: now() });
  await h.banEvent(IDS.member2);
  await flush(h, svc);
  assert.equal(h.sent(LOG).length, 0);
});

test('lifting a temporary ban by hand cancels the scheduled unban', async () => {
  const { h } = await make();
  await h.slash('ban', `<@${IDS.member2}> 7d spam`, { user: IDS.admin });
  assert.equal(h.engine.scheduler.list({ kind: 'mod.unban', serverId: S }).length, 1);
  await h.banEvent(IDS.member2, { removed: true, username: 'riley' });
  assert.equal(h.engine.scheduler.list({ kind: 'mod.unban', serverId: S }).length, 0, 'a mod lifted it, so YapOS will not unban later');
});

test('roles made, changed and deleted by people are logged and repeated edits merge', async () => {
  const { h, svc } = await make();
  await h.roleEvent('create', { id: 'role-new-1', name: 'Helpers' });
  await h.roleEvent('update', { id: R.vip, name: 'VIP+' });
  await h.roleEvent('update', { id: R.vip, name: 'VIP++' });
  await h.roleEvent('delete', { id: R.gamer, name: 'Gamer' });
  assert.equal(svc.pending(S), 3);
  await flush(h, svc);
  const text = logText(h);
  assert.match(text, /🆕 Role created[\s\S]*\*\*@Helpers\*\*/);
  assert.match(text, /✏️ Role changed[\s\S]*\*\*@VIP\+\+\*\* \(2 changes\)/);
  assert.match(text, /🗑️ Role deleted[\s\S]*\*\*@Gamer\*\*/);
  assert.equal(h.sent(LOG).length, 1);
  assert.equal(h.sent(LOG)[0].embeds.length, 3, 'three changes get three embeds in one post');
});

test('roles and channels YapOS made or removed itself are left out', async () => {
  const { h, svc } = await make();
  const { role } = await h.bot.api('POST', `/servers/${S}/roles`, { name: 'Ticket staff' });
  await h.roleEvent('create', { id: role.id, name: role.name });
  await h.bot.api('PATCH', `/servers/${S}/roles/everyone`, { permissions: { send_messages: false } });
  await h.event('role_update', { role: { id: S, name: '@everyone' } });
  const { channel } = await h.bot.api('POST', `/servers/${S}/channels`, { name: 'ticket-0001' });
  await h.event('channel_create', { ...channel, object: 'channel' });
  await h.bot.api('DELETE', `/channels/${channel.id}`);
  await h.channelDeleted(channel.id);
  await h.bot.api('DELETE', `/servers/${S}/roles/${role.id}`);
  await h.roleEvent('delete', { id: role.id, name: role.name });
  await flush(h, svc);
  assert.equal(h.sent(LOG).length, 0, `nothing logged, got: ${logText(h)}`);
});

test('channels made or deleted by people are logged, the log channel itself is not', async () => {
  const { h, svc } = await make({ audit: true });
  await h.event('channel_create', { id: 'chan-new-1', name: 'memes', type: 'text', object: 'channel' });
  h.fake.addAudit(S, { actor_id: IDS.admin, action: 'channel_delete', target_kind: 'channel', target_id: IDS.channels.news, created_at: now() });
  await h.channelDeleted(IDS.channels.news);
  await flush(h, svc);
  const text = logText(h);
  assert.match(text, /#️⃣ Channel created[\s\S]*\*\*#memes\*\*/);
  assert.match(text, new RegExp(`🗑️ Channel deleted[\\s\\S]*\\*\\*#announcements\\*\\* by <@${IDS.admin}>`));
  await h.channelDeleted(LOG);
  assert.equal(svc.pending(S), 0);
});

test('member role and nickname changes are off at first, then logged as a diff', async () => {
  const { h, svc } = await make();
  await h.memberUpdate(IDS.member, { roles: [R.member, R.vip] });
  assert.equal(svc.pending(S), 0, 'off by default');
  h.engine.settings.patchApp(S, 'mod', { logMembers: true });
  await h.memberUpdate(IDS.member, { roles: [R.member, R.gamer] });
  await flush(h, svc);
  assert.match(logText(h), new RegExp(`<@${IDS.member}> now has: \\*\\*@Member\\*\\*, \\*\\*@Gamer\\*\\*`), 'first sight shows the roles they have now');
  await h.memberUpdate(IDS.member, { roles: [R.member, R.vip] });
  await h.memberUpdate(IDS.member, { nickname: 'Sammy' });
  await flush(h, svc);
  const text = h.textOf(h.lastSent(LOG));
  assert.match(text, new RegExp(`<@${IDS.member}>: added \\*\\*@VIP\\*\\*, removed \\*\\*@Gamer\\*\\*`));
  assert.match(text, new RegExp(`<@${IDS.member}>: \\*\\*no nickname\\*\\* → \\*\\*Sammy\\*\\*`));
  await h.memberUpdate(IDS.member, { nickname: null });
  await flush(h, svc);
  assert.match(h.textOf(h.lastSent(LOG)), /nickname cleared \(was \*\*Sammy\*\*\)/);
  assert.equal(h.fake.callsTo('GET', new RegExp(`/members/${IDS.member}$`)).length, 0, 'never fetches a member just to diff');
});

test('role changes YapOS made are not logged, people\'s changes next to them still are', async () => {
  const { h, svc } = await make({ members: true });
  await h.memberUpdate(IDS.member2, { roles: [R.member] });
  await flush(h, svc);
  const before = h.sent(LOG).length;
  await h.bot.api('PUT', `/servers/${S}/members/${IDS.member2}/roles/${R.gamer}`);
  await h.memberUpdate(IDS.member2, { roles: [R.member, R.gamer] });
  await flush(h, svc);
  assert.equal(h.sent(LOG).length, before, 'YapOS gave that role');
  await h.bot.api('PUT', `/servers/${S}/members/${IDS.member2}/roles/${R.vip}`);
  await h.memberUpdate(IDS.member2, { roles: [R.member, R.gamer, R.vip], nickname: null });
  await h.memberUpdate(IDS.member2, { roles: [R.member, R.vip] });
  await flush(h, svc);
  const text = h.textOf(h.lastSent(LOG));
  assert.match(text, /removed \*\*@Gamer\*\*/);
  assert.doesNotMatch(text, /added/);
});

test('the toggles turn each kind of log off', async () => {
  const { h, svc } = await make();
  h.engine.settings.patchApp(S, 'mod', { logBans: false, logServer: false });
  await h.banEvent(IDS.member2);
  await h.roleEvent('create', { id: 'role-new-2', name: 'Quiet' });
  await h.event('channel_create', { id: 'chan-new-2', name: 'quiet', type: 'text', object: 'channel' });
  assert.equal(svc.pending(S), 0);
  h.engine.settings.patchApp(S, 'mod', { logServer: true });
  await h.roleEvent('create', { id: 'role-new-3', name: 'Loud' });
  h.engine.settings.patchApp(S, 'mod', { logServer: false });
  await flush(h, svc);
  assert.equal(h.sent(LOG).length, 0, 'a toggle turned off before the flush wins');
});

test('without a log channel nothing is queued', async () => {
  const { h, svc } = await make({ channel: false });
  await h.banEvent(IDS.member2);
  await h.roleEvent('create', { id: 'role-new-4', name: 'Nope' });
  assert.equal(svc.pending(S), 0);
});

test('a burst of changes becomes one summary card at low priority', async () => {
  const { h, svc } = await make();
  for (let i = 0; i < 6; i++) await h.roleEvent('create', { id: `role-burst-${i}`, name: `Burst ${i}` });
  await flush(h, svc);
  const posts = h.sent(LOG);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].embeds.length, 1);
  assert.equal(posts[0].embeds[0].title, '📝 Server log: 6 changes');
  assert.match(posts[0].embeds[0].description, /Role created: \*\*@Burst 0\*\*/);
});

test('queued changes post by themselves after the window', async () => {
  const { h, svc } = await make();
  svc.setWindow(20);
  await h.banEvent(IDS.member2);
  await new Promise((r) => setTimeout(r, 80));
  await settle();
  assert.equal(svc.pending(S), 0);
  assert.equal(h.sent(LOG).length, 1);
});

test('where the audit log is off, it is asked once, marked off and the log still works quietly', async () => {
  const { h, svc } = await make({ probe: true });
  assert.equal(h.engine.caps.state(S, 'audit_log'), null);
  await h.banEvent(IDS.member2);
  await flush(h, svc);
  assert.equal(auditCalls(h), 1);
  assert.equal(h.engine.caps.state(S, 'audit_log'), false);
  assert.match(logText(h), /Member banned/);
  assert.doesNotMatch(logText(h), / by </);
  await h.roleEvent('create', { id: 'role-new-5', name: 'Later' });
  await flush(h, svc);
  assert.equal(auditCalls(h), 1, 'not asked again while it is known to be off');
  assert.deepEqual(noisy(h), []);
  const ans = await h.slash('mod', 'settings', { user: IDS.admin });
  assert.match(h.textOf(ans[ans.length - 1]), /Yapin' isn't sharing its audit log here yet/);
});

test('if my role cannot read the audit log, the log still posts without "by"', async () => {
  const { h, svc } = await make({ audit: true });
  h.fake.state.auditDenied.add(S);
  await h.banEvent(IDS.member2);
  await flush(h, svc);
  assert.match(logText(h), /Member banned/);
  assert.doesNotMatch(logText(h), / by </);
  assert.deepEqual(noisy(h), []);
});

test('events that arrive long after they happened are skipped', async () => {
  const { h, svc } = await make({ members: true });
  await h.banEvent(IDS.member2, { lateBy: 15 * 60_000 });
  await h.roleEvent('delete', { id: R.gamer, name: 'Gamer' }, { lateBy: 15 * 60_000 });
  await h.channelDeleted(IDS.channels.news, { lateBy: 15 * 60_000 });
  await h.memberUpdate(IDS.member, { roles: [R.vip], lateBy: 15 * 60_000 });
  assert.equal(svc.pending(S), 0);
});

test('typed /mod log bans, server and members switch the logs, and mods cannot', async () => {
  const { h } = await make();
  let ans = await h.slash('mod', 'log bans off', { user: IDS.admin });
  assert.match(h.textOf(ans[ans.length - 1]), /Hand ban logs off/);
  ans = await h.slash('mod', 'log members on', { user: IDS.admin });
  assert.match(h.textOf(ans[ans.length - 1]), /Member role logs on/);
  assert.match(h.textOf(ans[ans.length - 1]), new RegExp(`<#${LOG}>`));
  ans = await h.slash('mod', 'log server', { user: IDS.admin });
  assert.match(h.textOf(ans[ans.length - 1]), /Hand bans: ⚪ Off · Roles & channels: 🟢 On · Member roles: 🟢 On/);
  let cfg = h.engine.settings.appConfig(S, 'mod');
  assert.equal(cfg.logBans, false);
  assert.equal(cfg.logMembers, true);
  await h.slash('mod', 'log server off', { user: IDS.mod });
  cfg = h.engine.settings.appConfig(S, 'mod');
  assert.equal(cfg.logServer, true, 'mods cannot change the log settings');
  ans = await h.slash('mod', 'log', { user: IDS.admin });
  assert.match(h.textOf(ans[ans.length - 1]), /Server log/);
});

test('the settings buttons toggle the server logs', async () => {
  const { h } = await make();
  const ans = await h.slash('mod', 'settings', { user: IDS.admin });
  const text = h.textOf(ans[ans.length - 1]);
  assert.match(text, /Server log/);
  assert.match(text, /Who did it/);
  for (const [label, key, want] of [['Log hand bans: On', 'logBans', false], ['Log role & channel changes: On', 'logServer', false], ['Log member roles: Off', 'logMembers', true]]) {
    const btn = h.findButton(label, ans);
    assert.ok(btn, `settings has "${label}"`);
    await h.click(btn.custom_id, { user: IDS.admin, messageId: btn.messageId });
    assert.equal(h.engine.settings.appConfig(S, 'mod')[key], want);
  }
  const btn = h.findButton('Log hand bans', ans);
  const denied = await h.click(btn.custom_id, { user: IDS.mod, messageId: btn.messageId });
  assert.match(h.textOf(denied[denied.length - 1]), /Not your panel|Needs Admin|Only admins/);
  assert.equal(h.engine.settings.appConfig(S, 'mod').logBans, false);
});

test('"who did it" in settings follows the audit log and my role', async () => {
  const { h, svc } = await make({ audit: true });
  let ans = await h.slash('mod', 'settings', { user: IDS.admin });
  assert.match(h.textOf(ans[ans.length - 1]), /Not checked yet/);
  await h.banEvent(IDS.member2);
  await flush(h, svc);
  ans = await h.slash('mod', 'settings', { user: IDS.admin });
  assert.match(h.textOf(ans[ans.length - 1]), /Shown from Yapin's audit log/);
  const { h: h2 } = await make({ audit: true });
  const botRole = h2.fake.state.roles[S].find((r) => r.id === R.bot);
  botRole.perms = { ...botRole.perms, manage_server: false, view_audit_log: false };
  h2.engine.perms.invalidate();
  ans = await h2.slash('mod', 'settings', { user: IDS.admin });
  assert.match(h2.textOf(ans[ans.length - 1]), /My role needs \*\*View Audit Log\*\*/);
});

test('whois shows who made the YapOS invite someone joined with', async () => {
  const { h } = await make();
  const m = h.fake.memberOf(S, IDS.member);
  m.invite_code = 'inv7';
  m.inviter_id = IDS.bot;
  h.engine.services.set('welcome', { inviteMaker: (sid, code) => (sid === S && code === 'inv7' ? IDS.admin : null) });
  let ans = await h.slash('mod', `user <@${IDS.member}>`, { user: IDS.mod });
  assert.match(h.textOf(ans[ans.length - 1]), new RegExp(`\`inv7\` from <@${IDS.admin}> \\(a link made with YapOS\\)`));
  m.invite_code = 'other';
  ans = await h.slash('mod', `user <@${IDS.member}>`, { user: IDS.mod });
  assert.match(h.textOf(ans[ans.length - 1]), /`other` from @YapOS/);
  h.engine.services.delete('welcome');
  m.invite_code = 'inv7';
  ans = await h.slash('mod', `user <@${IDS.member}>`, { user: IDS.mod });
  assert.match(h.textOf(ans[ans.length - 1]), /`inv7` from @YapOS/);
});

test('leaving the server or uninstalling Mod drops queued server logs', async () => {
  const { h, svc } = await make({ members: true });
  await h.banEvent(IDS.member2);
  await h.memberUpdate(IDS.member, { roles: [R.member] });
  assert.ok(svc.known(S, IDS.member));
  h.engine.settings.setEnabled(S, 'mod', false);
  await settle();
  assert.equal(svc.pending(S), 0);
  assert.equal(svc.known(S, IDS.member), null);
});

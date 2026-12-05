import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS } from '../harness.js';
import { customId } from '../../engine/router.js';

const S = IDS.server;
const INVITER_ROLE = 'r0000000-0000-4000-8000-0000000000b1';

async function make(opts = {}) {
  const h = await createHarness({ apps: ['welcome'], ...opts, features: { invites: true, ...(opts.features || {}) } });
  return h;
}

function giveCreateInvite(h, uid = IDS.member) {
  if (!h.fake.state.roles[S].some((r) => r.id === INVITER_ROLE)) h.fake.state.roles[S].push({ id: INVITER_ROLE, name: 'Inviter', color: null, position: 2, perms: { create_invite: true }, auto: null, mentionable: false });
  const m = h.fake.memberOf(S, uid);
  if (!m.roles.includes(INVITER_ROLE)) m.roles.push(INVITER_ROLE);
  h.engine.perms.invalidate();
}

const textOf = (h, ans) => h.textOf(ans[ans.length - 1]);
const allText = (h, ans) => ans.map((a) => h.textOf(a)).join('\n');
const invites = (h) => h.fake.state.invites[S] || [];
const stored = (h) => h.engine.store.get('welcome', S, {}).invites || {};
const creates = (h) => h.fake.callsTo('POST', /\/servers\/[^/]+\/invites$/).length;

test('an admin makes a permanent invite link and can delete it again', async () => {
  const h = await make();
  const ans = await h.slash('welcome', 'invite', { user: IDS.admin });
  const text = allText(h, ans) + h.textOf(h.lastSent());
  assert.match(text, /Invite link ready/);
  assert.match(text, /https:\/\/www\.yapin\.gg\/invite\/inv1/);
  assert.match(text, /It doesn't run out\./);
  assert.equal(invites(h).length, 1);
  const code = invites(h)[0].code;
  assert.equal(stored(h)[code].by, IDS.admin);
  assert.equal(h.engine.service('welcome').inviteMaker(S, code), IDS.admin);
  assert.equal(h.engine.service('welcome').inviteMaker(S, 'nope'), null);
  assert.equal(h.engine.service('welcome').inviteMaker(null, code), null);

  const del = h.findButton('Delete this link');
  assert.equal(del.custom_id, customId('welcome', 'invdel', code));
  const out = await h.clickButton('Delete this link', { user: IDS.admin });
  assert.match(allText(h, out), /Link deleted/);
  assert.match(allText(h, out), new RegExp(`The invite \`${code}\` doesn't work anymore\\.`));
  assert.equal(invites(h).length, 0);
  assert.equal(stored(h)[code], undefined);
  assert.equal(h.engine.service('welcome').inviteMaker(S, code), null);
});

test('a member with Create Invite can make one, and only they or an admin can delete it', async () => {
  const h = await make();
  giveCreateInvite(h);
  const ans = await h.slash('welcome', 'invite', { user: IDS.member });
  assert.match(allText(h, ans) + h.textOf(h.lastSent()), /Invite link ready/);
  const code = invites(h)[0].code;
  assert.equal(h.engine.service('welcome').inviteMaker(S, code), IDS.member);

  const refused = await h.click(customId('welcome', 'invdel', code), { user: IDS.member2 });
  assert.match(textOf(h, refused), /Not your link/);
  assert.match(textOf(h, refused), /Only the person who made it or an admin can delete it\./);
  assert.equal(invites(h).length, 1);

  const byAdmin = await h.click(customId('welcome', 'invdel', code), { user: IDS.admin });
  assert.match(textOf(h, byAdmin), /Link deleted/);
  assert.equal(invites(h).length, 0);
});

test('the maker can delete their own link', async () => {
  const h = await make();
  giveCreateInvite(h);
  await h.slash('welcome', 'invite', { user: IDS.member });
  const code = invites(h)[0].code;
  const out = await h.click(customId('welcome', 'invdel', code), { user: IDS.member });
  assert.match(textOf(h, out), /Link deleted/);
  assert.equal(invites(h).length, 0);
});

test('a member without Create Invite is refused and nothing is made', async () => {
  const h = await make();
  const ans = await h.slash('welcome', 'invite', { user: IDS.member });
  assert.match(textOf(h, ans), /Needs Create Invite/);
  assert.match(textOf(h, ans), /Only people who can create invites can use this\./);
  assert.equal(creates(h), 0);
  await h.message('/welcome link', { user: IDS.member2 });
  assert.equal(creates(h), 0);
  assert.match(h.textOf(h.lastSent()) + allText(h, h.fake.answers), /Needs Create Invite/);
});

test('when invite links are off here the user gets a friendly dialog and the cap is marked', async () => {
  const h = await make({ probeNewFeatures: true, features: { invites: false } });
  const ans = await h.slash('welcome', 'invite', { user: IDS.admin });
  assert.match(textOf(h, ans), /Invite links aren't on here yet/);
  assert.match(textOf(h, ans), /You can still make one yourself from the server menu\./);
  assert.doesNotMatch(textOf(h, ans), /403|feature_off/);
  assert.equal(h.engine.caps.state(S, 'invite_create'), false);
  assert.equal(creates(h), 1);
  const again = await h.slash('welcome', 'invite', { user: IDS.admin });
  assert.match(textOf(h, again), /Invite links aren't on here yet/);
  assert.equal(creates(h), 1, 'no second call once the cap is known to be off');
  assert.deepEqual(stored(h), {});
});

test('when my role lacks Create Invite the dialog says so', async () => {
  const h = await make();
  h.fake.state.inviteDenied.add(S);
  const ans = await h.slash('welcome', 'invite', { user: IDS.admin });
  assert.match(textOf(h, ans), /Create Invite/);
  assert.doesNotMatch(textOf(h, ans), /403|missing_permission/);
  assert.deepEqual(stored(h), {});
});

test('after 9 invite changes in a minute the next one waits', async () => {
  const h = await make();
  for (let i = 0; i < 9; i++) {
    const ans = await h.slash('welcome', 'invite', { user: IDS.admin });
    assert.match(allText(h, ans) + h.textOf(h.lastSent()), /Invite link ready/);
  }
  const ans = await h.slash('welcome', 'invite', { user: IDS.admin });
  assert.match(textOf(h, ans), /Too many invite changes/);
  assert.match(textOf(h, ans), /Yapin' allows 10 invite changes a minute\. Try again in a minute\./);
  assert.equal(creates(h), 9);
  assert.equal(Object.keys(stored(h)).length, 9);
});

test('the panel has an Invite link button, and /yap invite works too', async () => {
  const h = await make();
  const panel = await h.slash('welcome', '', { user: IDS.admin });
  const btn = h.findButton('Invite link', panel);
  assert.ok(btn, 'panel shows the Invite link button');
  assert.equal(btn.custom_id, customId('welcome', 'invite'));
  const out = await h.click(btn.custom_id, { user: IDS.admin });
  assert.match(allText(h, out) + h.textOf(h.lastSent()), /Invite link ready/);
  assert.equal(invites(h).length, 1);

  await h.slash('yap', 'invite', { user: IDS.admin });
  assert.equal(invites(h).length, 2);

  const denied = await h.click(customId('welcome', 'invite'), { user: IDS.member2 });
  assert.match(textOf(h, denied), /Needs Create Invite/);
  assert.equal(invites(h).length, 2);
});

test('the store keeps at most 200 made links, dropping the oldest', async () => {
  const h = await make();
  const many = {};
  for (let i = 0; i < 200; i++) many[`old${i}`] = { by: IDS.admin, at: 1000 + i };
  h.engine.store.set('welcome', S, { invites: many });
  await h.slash('welcome', 'invite', { user: IDS.admin });
  const kept = stored(h);
  assert.equal(Object.keys(kept).length, 200);
  assert.equal(kept.old0, undefined);
  assert.ok(kept.old1);
  assert.equal(kept.inv1.by, IDS.admin);
});

test('help mentions invite links', async () => {
  const h = await make();
  const help = h.engine.apps.get('welcome').def.help.join('\n');
  assert.match(help, /`\/welcome invite`/);
  assert.match(help, /Create Invite/);
});

test('a member can make 3 links every 10 minutes, so one person cannot use up everyone else\'s invite changes', async () => {
  const h = await make();
  giveCreateInvite(h);
  for (let i = 0; i < 3; i++) await h.slash('welcome', 'invite', { user: IDS.member });
  assert.equal(creates(h), 3);
  const ans = await h.slash('welcome', 'invite', { user: IDS.member });
  assert.match(allText(h, ans) + h.textOf(h.lastSent()), /Slow down/);
  assert.match(allText(h, ans) + h.textOf(h.lastSent()), /3 invite links every 10 minutes/);
  assert.equal(creates(h), 3, 'no fourth call');
  await h.slash('welcome', 'invite', { user: IDS.admin });
  assert.equal(creates(h), 4, 'admins are not held to it');
});

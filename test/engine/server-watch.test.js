import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NUKE, memberUpdateShape, roleShape, banShape, channelShape, diffRoles, isEveryoneRole, itemText, itemEmbed, serverLogEmbeds,
  nukeParts, alertEmbed, alertContent, UNKNOWN_ACTOR, ALERT_TITLE, ALERT_FOOTER, createAlertTracker, createLogQueue, parseAlertArgs,
  checkCount, checkMinutes, roleIdsOf,
} from '../../engine/server-watch.js';

test('event shapes tolerate both the flat and the nested forms', () => {
  assert.deepEqual(memberUpdateShape({ server_id: 's', user_id: 'u', nickname: 'Mo', roles: ['a', 'b', 'a'] }), { serverId: 's', userId: 'u', nickname: 'Mo', hasNick: true, roles: ['a', 'b'], username: null });
  const nested = memberUpdateShape({ server_id: 's', member: { id: 'u', nickname: '', roles: [{ id: 'a' }] } });
  assert.equal(nested.userId, 'u');
  assert.equal(nested.nickname, null);
  assert.equal(nested.hasNick, true);
  assert.deepEqual(nested.roles, ['a']);
  assert.equal(memberUpdateShape({ server_id: 's', user_id: 'u' }).hasNick, false);
  assert.equal(memberUpdateShape({ server_id: 's', user_id: 'u' }).roles, null);
  assert.equal(roleIdsOf('x'), null);

  assert.deepEqual(roleShape({ server_id: 's', role: { id: 'r1', name: 'Mods' } }), { serverId: 's', roleId: 'r1', name: 'Mods' });
  assert.deepEqual(roleShape({ server_id: 's', id: 'r2', name: 'VIP' }), { serverId: 's', roleId: 'r2', name: 'VIP' });
  assert.deepEqual(roleShape({ server_id: 's', role_id: 'r3' }), { serverId: 's', roleId: 'r3', name: null });

  assert.deepEqual(banShape({ server_id: 's', user_id: 'u', username: 'sam' }), { serverId: 's', userId: 'u', name: 'sam' });
  assert.deepEqual(banShape({ server_id: 's', user: { id: 'u2', username: 'riley' } }), { serverId: 's', userId: 'u2', name: 'riley' });

  const ch = channelShape({ id: 'c1', name: 'general', server_id: 's', object: 'channel', type: 'text', event: 'channel_delete' });
  assert.deepEqual(ch, { serverId: 's', channelId: 'c1', name: 'general', event: 'channel_delete' });

  assert.deepEqual(diffRoles(['a', 'b'], ['b', 'c']), { added: ['c'], removed: ['a'] });
  assert.equal(isEveryoneRole({ roleId: 's', name: 'x' }, 's'), true);
  assert.equal(isEveryoneRole({ roleId: 'r', name: '@everyone' }, 's'), true);
  assert.equal(isEveryoneRole({ roleId: 'r', name: 'Mods' }, 's'), false);
});

test('log text reads plainly, names never ping, and "by" only shows when known', () => {
  assert.equal(itemText({ kind: 'ban', userId: 'u', name: 'sam' }), '<@u> (sam)');
  assert.equal(itemText({ kind: 'ban', userId: 'u', name: 'sam', actorId: 'm' }), '<@u> (sam) by <@m>');
  assert.equal(itemText({ kind: 'role_create', roleId: 'r', name: 'Helpers' }), '**@Helpers**');
  assert.equal(itemText({ kind: 'role_update', roleId: 'r', name: 'Helpers', times: 3 }), '**@Helpers** (3 changes)');
  assert.equal(itemText({ kind: 'channel_delete', channelId: 'c', name: 'memes', actorId: 'm' }), '**#memes** by <@m>');
  assert.equal(itemText({ kind: 'member_roles', userId: 'u', added: ['a'], removed: ['b'] }, { roleName: (id) => ({ a: 'A', b: 'B' })[id] }), '<@u>: added **@A**, removed **@B**');
  assert.equal(itemText({ kind: 'member_roles', userId: 'u', added: ['x'], removed: [] }), '<@u>: added <@&x>');
  assert.equal(itemText({ kind: 'member', userId: 'u', roles: ['a', 'b'] }, { roleName: (id) => id.toUpperCase() }), '<@u> now has: **@A**, **@B**');
  assert.equal(itemText({ kind: 'nick', userId: 'u', before: 'Old', beforeKnown: true, after: 'New' }), '<@u>: **Old** → **New**');
  assert.equal(itemText({ kind: 'nick', userId: 'u', before: null, beforeKnown: false, after: 'New' }), '<@u> is now called **New**');
  assert.equal(itemText({ kind: 'nick', userId: 'u', before: 'Old', beforeKnown: true, after: null }), '<@u>: nickname cleared (was **Old**)');
  assert.ok(!itemText({ kind: 'ban', userId: 'u', name: '@everyone' }).includes('@everyone'), 'names are defused');
  assert.ok(!itemText({ kind: 'role_create', roleId: 'r', name: 'x' }).toLowerCase().includes('unknown'));
  assert.equal(itemEmbed({ kind: 'role_delete', roleId: 'r', name: 'Old' }).title, '🗑️ Role deleted');
});

test('three or fewer changes get their own embeds, more become one summary card', () => {
  const items = (n) => Array.from({ length: n }, (_, i) => ({ kind: 'channel_create', channelId: `c${i}`, name: `room-${i}` }));
  assert.equal(serverLogEmbeds([]).length, 0);
  assert.equal(serverLogEmbeds(items(3)).length, 3);
  const one = serverLogEmbeds(items(20), 2);
  assert.equal(one.length, 1);
  assert.equal(one[0].title, '📝 Server log: 22 changes');
  assert.match(one[0].description, /…and 7 more\./);
  assert.equal(serverLogEmbeds(items(1), 1)[0].title, '📝 Server log: 2 changes');
});

test('alert text counts each kind and names nobody when the actor is unknown', () => {
  assert.equal(nukeParts({ channel_delete: 5, role_delete: 2, ban_add: 3 }), 'deleted 5 channels, deleted 2 roles and banned 3 members');
  assert.equal(nukeParts({ channel_delete: 1 }), 'deleted 1 channel');
  assert.equal(nukeParts({ role_delete: 1, ban_add: 1 }), 'deleted 1 role and banned 1 member');
  const known = alertEmbed({ actorId: 'u1', counts: { channel_delete: 5 }, minutes: 3 });
  assert.equal(known.title, ALERT_TITLE);
  assert.equal(known.footer.text, ALERT_FOOTER);
  assert.match(known.description, /^<@u1> deleted 5 channels in the last 3 minutes\./);
  assert.match(known.description, /I don't punish anyone by myself/);
  const unknown = alertEmbed({ counts: { ban_add: 6 }, minutes: 1 });
  assert.ok(unknown.description.startsWith(`${UNKNOWN_ACTOR} banned 6 members in the last 1 minute.`));
  assert.equal(alertContent(['a', 'b']), '<@&a> <@&b>');
  assert.equal(alertContent([]), '');
});

test('the alert tracker slides its window, resets after a quiet spell and stays capped', () => {
  let t = 0;
  const tr = createAlertTracker({ now: () => t, max: 3 });
  assert.equal(tr.hit('s:a', 'nope'), null);
  let r;
  for (let i = 0; i < 4; i++) { r = tr.hit('s:a', 'channel_delete', { minutes: 3 }); t += 30_000; }
  assert.equal(r.total, 4);
  t += 60_000;
  r = tr.hit('s:a', 'role_delete', { minutes: 3 });
  assert.equal(r.total, 4, 'the first deletion slid out of the 3 minute window');
  assert.deepEqual(r.counts, { channel_delete: 4, role_delete: 1, ban_add: 0 }, 'totals cover the whole burst');
  r.tracker.alert = { messageId: 'm' };
  t += 3 * 60_000;
  r = tr.hit('s:a', 'ban_add', { minutes: 3 });
  assert.equal(r.total, 1, 'quiet for the whole window starts a new burst');
  assert.equal(r.tracker.alert, null);
  tr.hit('s:b', 'ban_add');
  tr.hit('s:c', 'ban_add');
  tr.hit('s:d', 'ban_add');
  assert.equal(tr.size, 3);
  assert.equal(tr.get('s:a'), null, 'oldest tracker dropped at the cap');
  tr.clearServer('s');
  assert.equal(tr.size, 0);
});

test('the log queue batches per server, coalesces role edits and keeps a gap between posts', () => {
  let t = 1000;
  const timers = [];
  const due = [];
  const q = createLogQueue({ windowMs: 5000, minGapMs: 20_000, maxPending: 3, now: () => t, setTimer: (fn, ms) => { const x = { fn, ms }; timers.push(x); return x; }, clearTimer: (x) => { x.cleared = true; }, onDue: (sid) => due.push(sid) });
  q.push('s', { kind: 'role_update', roleId: 'r', name: 'A' });
  q.push('s', { kind: 'role_update', roleId: 'r', name: 'B' });
  q.push('s', { kind: 'role_create', roleId: 'q', name: 'Q' });
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 5000);
  assert.equal(q.pending('s'), 2);
  q.push('s', { kind: 'channel_create', channelId: 'c' });
  q.push('s', { kind: 'channel_create', channelId: 'd' });
  const batch = q.take('s');
  assert.equal(batch.items.length, 3);
  assert.equal(batch.dropped, 1);
  assert.equal(batch.items[0].name, 'B');
  assert.equal(batch.items[0].times, 2);
  assert.ok(timers[0].cleared);
  q.flushed('s');
  t += 1000;
  q.push('s', { kind: 'ban', userId: 'u' });
  assert.equal(timers[1].ms, 19_000, 'waits out the 20 s gap since the last post');
  timers[1].fn();
  assert.deepEqual(due, ['s']);
  q.setWindow(0);
  q.clear('s');
  q.push('s', { kind: 'ban', userId: 'u' });
  assert.equal(timers[2].ms, 0);
  q.clearAll();
  assert.equal(q.pending('s'), 0);
});

test('typed alert settings: on/off, count then window, pings and mistakes', () => {
  assert.deepEqual(parseAlertArgs([]), { show: true });
  assert.deepEqual(parseAlertArgs(['off']), { on: false });
  assert.deepEqual(parseAlertArgs(['ON']), { on: true });
  assert.deepEqual(parseAlertArgs(['5', '3m']), { count: 5, minutes: 3 });
  assert.deepEqual(parseAlertArgs(['8', '10']), { count: 8, minutes: 10 }, 'a bare number means minutes');
  assert.deepEqual(parseAlertArgs(['8', '1h']), { count: 8, minutes: 60 });
  assert.deepEqual(parseAlertArgs(['7']), { count: 7 });
  assert.deepEqual(parseAlertArgs(['2']), { error: 'count' });
  assert.deepEqual(parseAlertArgs(['51', '3m']), { error: 'count' });
  assert.deepEqual(parseAlertArgs(['5', '2h']), { error: 'minutes' });
  assert.deepEqual(parseAlertArgs(['5', '30s']), { error: 'minutes' });
  assert.deepEqual(parseAlertArgs(['ping', '@Admins', '@Mods']), { ping: ['@Admins', '@Mods'] });
  assert.deepEqual(parseAlertArgs(['ping', 'off']), { ping: [] });
  assert.deepEqual(parseAlertArgs(['ping']), { error: 'ping' });
  assert.deepEqual(parseAlertArgs(['banana']), { error: 'usage' });
  assert.equal(checkCount('5'), 5);
  assert.equal(checkCount(NUKE.countMax + 1), null);
  assert.equal(checkCount('x'), null);
  assert.equal(checkMinutes('3'), 3);
  assert.equal(checkMinutes('1h'), 60);
  assert.equal(checkMinutes('0'), null);
  assert.equal(checkMinutes(''), null);
});

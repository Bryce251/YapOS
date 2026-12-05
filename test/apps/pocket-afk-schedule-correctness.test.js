import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS } from '../harness.js';
import { parseAfkSchedule, afkWindow } from '../../apps/pocket.js';

const G = IDS.channels.general;
const MIN = 60_000;
const make = (opts = {}) => createHarness({ apps: ['pocket'], fakeClock: true, ...opts });
const at = (h, iso) => { h.clock.t = Date.parse(iso); };
const lastText = (h, ans) => h.textOf(ans[ans.length - 1]);
const svc = (h) => h.engine.service('pocket');
const afkNotes = (h, cid = G) => h.sent(cid).filter((m) => /is AFK/.test(m.content || ''));
const welcomes = (h, cid = G) => h.sent(cid).filter((m) => /Welcome back/.test(m.content || ''));
const iso = (ms) => new Date(ms).toISOString();

test('24-hour times from 10:00 to 12:59 are taken as written, and one bare hour picks the shorter window', () => {
  const p = (t) => { const r = parseAfkSchedule(t); return [r.from, r.to]; };
  assert.deepEqual(p('10:00-11:00 Standup'), ['10:00', '11:00']);
  assert.deepEqual(p('11:30-12:30 Lunch'), ['11:30', '12:30']);
  assert.deepEqual(p('10:00-12:00 Class'), ['10:00', '12:00']);
  assert.deepEqual(p('12:00-1:00 Lunch'), ['12:00', '13:00']);
  assert.deepEqual(p('9:00-10:00 Gym'), ['09:00', '10:00']);
  assert.deepEqual(p('15:00-4 Nap'), ['15:00', '16:00']);
  assert.deepEqual(p('22:00-7 Sleep'), ['22:00', '07:00']);
  assert.deepEqual(p('9-17 Work'), ['09:00', '17:00']);
  assert.deepEqual(p('21:00-10:00 Night'), ['21:00', '10:00']);
});

test('the morning-or-afternoon question suggests a sensible window', () => {
  const asks = (t, re) => assert.throws(() => parseAfkSchedule(t), (e) => e.pocketTime === true && /morning or afternoon/.test(e.message) && re.test(e.message), t);
  asks('12-1 Lunch', /`12pm-1pm`/);
  asks('11-12 Brunch', /`11am-12pm`/);
  asks('9-5 Work', /`9am-5pm`/);
  asks('3-4 Piano', /`3pm-4pm`/);
  asks('3:30-4:30 Class', /`3:30pm-4:30pm`/);
});

test('afkWindow: a window wholly inside the skipped spring hour does not run that day', () => {
  const ny = 'America/New_York';
  const inGap = afkWindow({ from: '02:00', to: '02:30', days: [0] }, ny, Date.parse('2026-03-08T05:00:00Z'));
  assert.equal(inGap.active, null);
  assert.equal(iso(inGap.next.start), '2026-03-15T06:00:00.000Z', 'next Sunday at 2:00 EDT');
  const across = afkWindow({ from: '01:30', to: '02:30', days: [0] }, ny, Date.parse('2026-03-08T06:45:00Z'));
  assert.equal(iso(across.active.start), '2026-03-08T06:30:00.000Z', 'a window that starts before the jump still runs');
  const normal = afkWindow({ from: '02:00', to: '02:30', days: [0] }, ny, Date.parse('2026-03-01T07:10:00Z'));
  assert.equal(iso(normal.active.start), '2026-03-01T07:00:00.000Z', 'other Sundays are untouched');
});

test('afkWindow: zones far from UTC keep the right day of the week', () => {
  const kiri = afkWindow({ from: '22:00', to: '07:00', days: [0] }, 'Pacific/Kiritimati', Date.parse('2026-11-08T10:00:00Z'));
  assert.equal(iso(kiri.active.start), '2026-11-08T08:00:00.000Z', 'Sunday 22:00 at UTC+14');
  assert.equal(iso(kiri.active.end), '2026-11-08T17:00:00.000Z');
  const pago = afkWindow({ from: '22:00', to: '07:00', days: [1] }, 'Pacific/Pago_Pago', Date.parse('2026-11-10T12:00:00Z'));
  assert.equal(iso(pago.active.start), '2026-11-10T09:00:00.000Z', 'Monday 22:00 at UTC-11 is Tuesday in UTC');
  assert.equal(afkWindow({ from: '22:00', to: '07:00', days: [2] }, 'Pacific/Pago_Pago', Date.parse('2026-11-10T12:00:00Z')).active, null, 'a Tuesday schedule has not started there yet');
});

test('overlapping schedules: coming back after a mention keeps the longer window off too', async () => {
  const h = await make();
  at(h, '2026-11-09T12:00:00Z');
  assert.match(lastText(h, await h.slash('afk', 'schedule add 15:00-17:00 Long', { user: IDS.member })), /saved/);
  assert.match(lastText(h, await h.slash('afk', 'schedule add 15:30-16:00 Short', { user: IDS.member })), /saved/);
  at(h, '2026-11-09T15:10:00Z');
  assert.equal(svc(h).afkOf(IDS.member).reason, 'Long');
  await h.message('here for a bit', { user: IDS.member });
  assert.equal(svc(h).afkOf(IDS.member), null, 'chatting ends the long window');
  at(h, '2026-11-09T15:40:00Z');
  assert.equal(svc(h).afkOf(IDS.member).reason, 'Short', 'the short window starts after that');
  await h.message(`<@${IDS.member}> ping`, { user: IDS.member2 });
  assert.equal(afkNotes(h).length, 1);
  at(h, '2026-11-09T16:10:00Z');
  assert.equal(svc(h).afkOf(IDS.member), null);
  await h.message('back again', { user: IDS.member });
  assert.match(welcomes(h)[0].content, /mentioned 1 time/);
  await h.skip(MIN);
  assert.equal(svc(h).afkOf(IDS.member), null, 'the long window stays off after the list is shown');
  await h.message(`<@${IDS.member}> hello`, { user: IDS.member2 });
  assert.equal(afkNotes(h).length, 1, 'no AFK note while they are around');
  at(h, '2026-11-10T15:10:00Z');
  assert.equal(svc(h).afkOf(IDS.member).reason, 'Long', 'it comes back the next day');
});

test('a 24-hour user can set a mid-morning window by typing it', async () => {
  const h = await make();
  at(h, '2026-11-09T09:00:00Z');
  const ans = await h.slash('afk', 'schedule add 10:00-11:00 weekdays Standup', { user: IDS.member });
  assert.match(lastText(h, ans), /AFK schedule 1 saved/);
  assert.match(lastText(h, ans), /10:00 to 11:00, weekdays/);
  at(h, '2026-11-09T10:30:00Z');
  assert.equal(svc(h).afkOf(IDS.member).reason, 'Standup');
});

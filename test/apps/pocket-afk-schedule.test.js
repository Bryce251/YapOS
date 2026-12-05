import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS } from '../harness.js';
import { createMemoryStore } from '../../engine/storage.js';
import { parseAfkSchedule, afkWindow } from '../../apps/pocket.js';

const G = IDS.channels.general;
const NEWS = IDS.channels.news;
const MIN = 60_000;
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const make = (opts = {}) => createHarness({ apps: ['pocket'], fakeClock: true, ...opts });
const dmOf = (uid) => `d${uid.slice(1)}`;
const lastText = (h, ans) => h.textOf(ans[ans.length - 1]);
const at = (h, iso) => { h.clock.t = Date.parse(iso); };
const svc = (h) => h.engine.service('pocket');
const afkNotes = (h, cid = G) => h.sent(cid).filter((m) => /is AFK/.test(m.content || ''));
const welcomes = (h, cid = G) => h.sent(cid).filter((m) => /Welcome back/.test(m.content || ''));
const iso = (ms) => new Date(ms).toISOString();
const WD = [1, 2, 3, 4, 5];

function checkLimits(payload) {
  const rows = payload.components || [];
  assert.ok(rows.length <= 5, 'at most 5 rows');
  for (const r of rows) assert.ok((r.components || []).length <= 5, 'at most 5 per row');
  const walk = (c) => {
    if (!c) return;
    if (c.custom_id) assert.ok(Buffer.byteLength(c.custom_id, 'utf8') <= 100, `custom_id short enough: ${c.custom_id}`);
    (c.components || []).forEach(walk);
  };
  rows.forEach(walk);
}

async function schoolDay(h, line = '3:30pm-4:30pm weekdays At school') {
  at(h, '2026-11-09T12:00:00Z');
  const ans = await h.slash('afk', `schedule add ${line}`, { user: IDS.member });
  assert.match(lastText(h, ans), /AFK schedule 1 saved/);
  return ans;
}

test('parseAfkSchedule reads the forgiving ways people write a window', () => {
  const p = (t) => { const r = parseAfkSchedule(t); return [r.from, r.to, r.days.join(','), r.reason]; };
  assert.deepEqual(p('3:30pm-4:30pm weekdays At school'), ['15:30', '16:30', '1,2,3,4,5', 'At school']);
  assert.deepEqual(p('15:30-16:30'), ['15:30', '16:30', '0,1,2,3,4,5,6', 'AFK']);
  assert.equal(parseAfkSchedule('15:30-16:30').daysGiven, false);
  assert.deepEqual(p('3pm to 4pm Nap'), ['15:00', '16:00', '0,1,2,3,4,5,6', 'Nap']);
  assert.deepEqual(p('noon-1pm Lunch'), ['12:00', '13:00', '0,1,2,3,4,5,6', 'Lunch']);
  assert.deepEqual(p('midnight-6am Asleep'), ['00:00', '06:00', '0,1,2,3,4,5,6', 'Asleep']);
  assert.deepEqual(p('10pm-7am every day Sleeping'), ['22:00', '07:00', '0,1,2,3,4,5,6', 'Sleeping']);
  assert.deepEqual(p('from 10pm until 7am daily zzz'), ['22:00', '07:00', '0,1,2,3,4,5,6', 'zzz']);
  assert.deepEqual(p('9am-5pm mon wed fri At work'), ['09:00', '17:00', '1,3,5', 'At work']);
  assert.deepEqual(p('9am-5pm mon, wed and fri At work'), ['09:00', '17:00', '1,3,5', 'At work']);
  assert.deepEqual(p('weekdays 3pm-4pm Class'), ['15:00', '16:00', '1,2,3,4,5', 'Class']);
  assert.deepEqual(p('mon-fri 9:00-17:00 Work'), ['09:00', '17:00', '1,2,3,4,5', 'Work']);
  assert.deepEqual(p('fri-sun 20:00-23:00 Out'), ['20:00', '23:00', '0,5,6', 'Out']);
  assert.deepEqual(p('sat,sun 10am-noon Brunch'), ['10:00', '12:00', '0,6', 'Brunch']);
  assert.deepEqual(p('6pm-7pm on weekends Gym'), ['18:00', '19:00', '0,6', 'Gym']);
  assert.deepEqual(p('every tuesday 6pm-7pm Band'), ['18:00', '19:00', '2', 'Band']);
  assert.deepEqual(p('3-4pm Piano'), ['15:00', '16:00', '0,1,2,3,4,5,6', 'Piano']);
  assert.deepEqual(p('11-1pm Brunch'), ['11:00', '13:00', '0,1,2,3,4,5,6', 'Brunch']);
  assert.deepEqual(p('10-7am Bed'), ['22:00', '07:00', '0,1,2,3,4,5,6', 'Bed']);
  assert.deepEqual(p('9am-5 Work'), ['09:00', '17:00', '0,1,2,3,4,5,6', 'Work']);
  assert.deepEqual(p('11pm-7 Bed'), ['23:00', '07:00', '0,1,2,3,4,5,6', 'Bed']);
  assert.deepEqual(p('3:30pm–4:30pm weekdays At school'), ['15:30', '16:30', '1,2,3,4,5', 'At school']);
  assert.deepEqual(p('3.30 pm - 4.30 p.m. Tea'), ['15:30', '16:30', '0,1,2,3,4,5,6', 'Tea']);
  assert.deepEqual(p('9:00-17:00 Work'), ['09:00', '17:00', '0,1,2,3,4,5,6', 'Work']);
  assert.deepEqual(p('22:00-07:00 Sleep'), ['22:00', '07:00', '0,1,2,3,4,5,6', 'Sleep']);
  assert.deepEqual(p('09:00-10:00 Standup'), ['09:00', '10:00', '0,1,2,3,4,5,6', 'Standup']);
  assert.deepEqual(p('3pm-4pm sunbathing'), ['15:00', '16:00', '0,1,2,3,4,5,6', 'sunbathing']);
});

test('parseAfkSchedule turns away bad input with plain advice', () => {
  const fails = (t, re) => assert.throws(() => parseAfkSchedule(t), (e) => e.pocketTime === true && re.test(e.message), t);
  fails('', /start and end times/);
  fails('lunch', /didn't catch the start and end/);
  fails('3pm', /didn't catch the start and end/);
  fails('9-5 Work', /morning or afternoon.*9am-5pm/);
  fails('3:30-4:30 Class', /morning or afternoon.*3:30pm-4:30pm/);
  fails('3pm-3pm x', /same time/);
  fails('noon-12pm x', /same time/);
  fails('25:00-26:00 x', /isn't a time I know/);
  fails('13pm-2pm x', /isn't a time I know/);
  fails('3:75pm-4pm x', /isn't a time I know/);
  fails(`3pm-4pm ${'x'.repeat(101)}`, /under 100 characters/);
  assert.equal(parseAfkSchedule(`3pm-4pm ${'x'.repeat(100)}`).reason.length, 100);
});

test('afkWindow: overnight windows and the day they start on', () => {
  const s = { from: '22:00', to: '07:00', days: [5] };
  const sat3am = Date.parse('2026-11-07T03:00:00Z');
  const w = afkWindow(s, 'UTC', sat3am);
  assert.equal(iso(w.active.start), '2026-11-06T22:00:00.000Z', 'Friday night counts into Saturday morning');
  assert.equal(iso(w.active.end), '2026-11-07T07:00:00.000Z');
  assert.equal(iso(w.next.start), '2026-11-13T22:00:00.000Z');
  assert.equal(afkWindow(s, 'UTC', Date.parse('2026-11-07T07:00:00Z')).active, null, 'ends exactly at 7');
  assert.equal(afkWindow(s, 'UTC', Date.parse('2026-11-06T21:59:00Z')).active, null);
  assert.equal(afkWindow(s, 'UTC', Date.parse('2026-11-07T22:30:00Z')).active, null, 'Saturday night is not on the list');
});

test('afkWindow: DST change days keep the wall clock times', () => {
  const night = { from: '22:00', to: '07:00', days: [0, 1, 2, 3, 4, 5, 6] };
  const ny = 'America/New_York';
  const spring = afkWindow(night, ny, Date.parse('2026-03-08T10:30:00Z'));
  assert.equal(iso(spring.active.start), '2026-03-08T03:00:00.000Z', '22:00 EST');
  assert.equal(iso(spring.active.end), '2026-03-08T11:00:00.000Z', '07:00 EDT, so the night is an hour shorter');
  assert.equal(afkWindow(night, ny, Date.parse('2026-03-08T11:30:00Z')).active, null, '07:30 EDT is after the window');
  const fall = afkWindow(night, ny, Date.parse('2026-11-01T11:30:00Z'));
  assert.equal(iso(fall.active.start), '2026-11-01T02:00:00.000Z', '22:00 EDT');
  assert.equal(iso(fall.active.end), '2026-11-01T12:00:00.000Z', '07:00 EST, an hour longer');
  const gap = afkWindow({ from: '01:30', to: '03:30', days: [0] }, ny, Date.parse('2026-03-08T07:00:00Z'));
  assert.equal(gap.active.end - gap.active.start, HOUR, 'the skipped hour is not counted');
  const work = { from: '09:00', to: '17:00', days: WD };
  const london = 'Europe/London';
  const before = afkWindow(work, london, Date.parse('2026-10-23T12:00:00Z'));
  assert.equal(iso(before.active.start), '2026-10-23T08:00:00.000Z', 'summer time: 9:00 BST');
  const after = afkWindow(work, london, Date.parse('2026-10-26T12:00:00Z'));
  assert.equal(iso(after.active.start), '2026-10-26T09:00:00.000Z', 'winter time: 9:00 GMT');
  assert.equal(iso(before.next.start), '2026-10-26T09:00:00.000Z', 'next window skips the weekend and the clock change');
});

test('during a window, mentions get the AFK note like /afk, once per 10 minutes', async () => {
  const h = await make();
  await schoolDay(h);
  await h.message(`<@${IDS.member}> hi`, { user: IDS.member2 });
  assert.equal(afkNotes(h).length, 0, 'not AFK before 3:30pm');
  at(h, '2026-11-09T15:45:00Z');
  await h.message(`<@${IDS.member}> you there?`, { user: IDS.member2 });
  const notes = afkNotes(h);
  assert.equal(notes.length, 1);
  assert.match(notes[0].content, /💤 \*\*Sam\*\* is AFK: At school \(scheduled, back in about 45m\)/);
  await h.message(`<@${IDS.member}> again`, { user: IDS.mod });
  await h.message(`<@${IDS.member}> news`, { user: IDS.member2, channel: NEWS });
  assert.equal(afkNotes(h).length, 1, 'no second note within 10 minutes');
  assert.equal(afkNotes(h, NEWS).length, 0);
  const state = svc(h).afkOf(IDS.member);
  assert.equal(state.kind, 'scheduled');
  assert.equal(state.count, 3, 'every mention is counted');
  assert.equal(state.reason, 'At school');
});

test('a window ends on its own; the next message lists who mentioned you, then nothing more', async () => {
  const h = await make();
  await schoolDay(h);
  at(h, '2026-11-09T15:40:00Z');
  await h.message(`<@${IDS.member}> one`, { user: IDS.member2 });
  await h.message(`<@${IDS.member}> two`, { user: IDS.member2, channel: NEWS });
  await h.skip(50 * MIN);
  assert.equal(svc(h).afkOf(IDS.member), null, 'off at 4:30pm without doing anything');
  await h.message(`<@${IDS.member}> three`, { user: IDS.member2 });
  assert.equal(afkNotes(h).length, 1, 'no note after the window');
  assert.equal(h.sent(dmOf(IDS.member)).length, 0, 'no DM when it ends');
  await h.message('home now', { user: IDS.member });
  const wb = welcomes(h);
  assert.equal(wb.length, 1);
  assert.match(wb[0].content, /mentioned 2 times during your scheduled AFK/);
  assert.match(wb[0].content, new RegExp(`<#${G}> by \\*\\*riley`));
  assert.match(wb[0].content, new RegExp(`<#${NEWS}>`));
  await h.message('still here', { user: IDS.member });
  assert.equal(welcomes(h).length, 1, 'shown once');
});

test('a quiet window ends with no message at all', async () => {
  const h = await make();
  await schoolDay(h);
  at(h, '2026-11-09T17:00:00Z');
  await h.message('back from school', { user: IDS.member });
  at(h, '2026-11-09T15:45:00Z');
  await h.message('sneaky phone time', { user: IDS.member });
  assert.equal(welcomes(h).length, 0, 'no welcome back spam when nobody mentioned you');
});

test('chatting during a window ends just that window; the schedule comes back next time', async () => {
  const h = await make();
  await schoolDay(h);
  at(h, '2026-11-09T15:35:00Z');
  await h.message(`<@${IDS.member}> hey`, { user: IDS.member2 });
  assert.equal(afkNotes(h).length, 1);
  await h.skip(MIN);
  await h.message('on my break', { user: IDS.member });
  const wb = welcomes(h);
  assert.equal(wb.length, 1);
  assert.match(wb[0].content, /mentioned 1 time while you were away/);
  assert.match(wb[0].content, /scheduled AFK \(At school\) is off until next time/);
  assert.equal(svc(h).afkOf(IDS.member), null);
  await h.skip(15 * MIN);
  await h.message(`<@${IDS.member}> still?`, { user: IDS.member2 });
  assert.equal(afkNotes(h).length, 1, 'no note for the rest of this window');
  assert.equal(svc(h).afkSchedules(IDS.member).length, 1, 'the schedule is kept');
  at(h, '2026-11-10T15:45:00Z');
  await h.message(`<@${IDS.member}> tuesday`, { user: IDS.member2 });
  assert.equal(afkNotes(h).length, 2, "Tuesday's window works again");
  at(h, '2026-11-14T15:45:00Z');
  assert.equal(svc(h).afkOf(IDS.member), null, 'weekdays only');
});

test('chatting during a window with nobody mentioning you turns it off quietly', async () => {
  const h = await make();
  await schoolDay(h);
  at(h, '2026-11-09T15:35:00Z');
  await h.message('quick hello', { user: IDS.member });
  assert.equal(welcomes(h).length, 0);
  assert.equal(svc(h).afkOf(IDS.member), null);
});

test('a typed !afk schedule command does not end the window', async () => {
  const h = await make();
  await schoolDay(h);
  at(h, '2026-11-09T15:35:00Z');
  await h.message('!afk schedule', { user: IDS.member });
  await h.slash('yap', 'afk schedule list', { user: IDS.member });
  assert.equal(svc(h).afkOf(IDS.member)?.kind, 'scheduled');
});

test('manual /afk during a window takes priority, and coming back ends both', async () => {
  const h = await make();
  await schoolDay(h);
  at(h, '2026-11-09T15:35:00Z');
  const set = await h.slash('afk', 'dentist', { user: IDS.member });
  assert.match(lastText(h, set), /takes over from your scheduled AFK \(At school\)/);
  await h.skip(5 * MIN);
  await h.message(`<@${IDS.member}> hi`, { user: IDS.member2 });
  assert.match(afkNotes(h)[0].content, /is AFK: dentist \(since 5m ago\)/);
  assert.equal(svc(h).afkOf(IDS.member).kind, 'manual');
  await h.message('done at the dentist', { user: IDS.member });
  const wb = welcomes(h);
  assert.equal(wb.length, 1);
  assert.match(wb[0].content, /mentioned 1 time while you were away \(5m\)/);
  assert.match(wb[0].content, /is off until next time/);
  assert.equal(svc(h).afkOf(IDS.member), null);
  await h.skip(11 * MIN);
  await h.message(`<@${IDS.member}> again`, { user: IDS.member2 });
  assert.equal(afkNotes(h).length, 1, 'neither AFK is on');
});

test('/afk off ends the current window only, and the I am back button does too', async () => {
  const h = await make();
  await schoolDay(h);
  at(h, '2026-11-09T15:35:00Z');
  const off = await h.slash('afk', 'off', { user: IDS.member });
  const text = lastText(h, off);
  assert.match(text, /At school.*off until next time/);
  assert.match(text, /comes back Tue 10 Nov, 15:30/);
  assert.match(text, /\/afk schedule pause/);
  assert.equal(svc(h).afkOf(IDS.member), null);
  const again = await h.slash('afk', 'off', { user: IDS.member });
  assert.match(lastText(h, again), /weren't AFK/);
  at(h, '2026-11-10T15:35:00Z');
  assert.equal(svc(h).afkOf(IDS.member)?.kind, 'scheduled');
  await h.slash('pocket', '', { user: IDS.member });
  const home = h.lastSent(G);
  assert.match(h.textOf(home), /On \(scheduled\): At school/);
  assert.match(h.textOf(home), /until 16:30/);
  checkLimits(home);
  await h.clickButton("I'm back", { user: IDS.member, in: home });
  assert.match(h.textOf(h.lastSent(G)), /Your AFK schedule comes back next time/);
  assert.equal(svc(h).afkOf(IDS.member), null);
  assert.equal(svc(h).afkSchedules(IDS.member).length, 1);
});

test('time zones: schedules use the Pocket time zone, UTC with a note when unset', async () => {
  const h = await make();
  const utc = await h.slash('afk', 'schedule add 9am-5pm Working', { user: IDS.member });
  const t = lastText(h, utc);
  assert.match(t, /Times are in UTC because you haven't set a time zone/);
  assert.match(t, /\/pocket tz Europe\/London/);
  assert.match(t, /No days given, so it runs every day/);
  assert.match(t, /right now, until 17:00/);
  assert.equal(svc(h).afkOf(IDS.member)?.kind, 'scheduled', 'noon UTC is inside 9 to 5 UTC');
  const tz = await h.slash('pocket', 'tz America/New_York', { user: IDS.member });
  assert.match(lastText(h, tz), /AFK schedules use it too/);
  assert.equal(svc(h).afkOf(IDS.member), null, '7am in New York is before the window');
  at(h, '2026-11-07T14:30:00Z');
  assert.equal(svc(h).afkOf(IDS.member)?.kind, 'scheduled', '9:30am in New York');
  await h.slash('pocket', 'tz tokyo', { user: IDS.member });
  at(h, '2026-11-08T01:00:00Z');
  const state = svc(h).afkOf(IDS.member);
  assert.equal(state?.kind, 'scheduled', '10am in Tokyo');
  assert.equal(iso(state.until), '2026-11-08T08:00:00.000Z');
  const set = await h.slash('afk', 'schedule add 10pm-7am Sleeping', { user: IDS.member });
  assert.match(lastText(h, set), /Times are in Asia\/Tokyo/);
  assert.match(lastText(h, set), /22:00 to 07:00 \(overnight\), every day/);
});

test('overnight windows work across midnight in the harness', async () => {
  const h = await make();
  at(h, '2026-11-09T20:00:00Z');
  await h.slash('afk', 'schedule add 10pm-7am weekdays Sleeping', { user: IDS.member });
  await h.skip(4 * HOUR);
  await h.message(`<@${IDS.member}> up?`, { user: IDS.member2 });
  assert.match(afkNotes(h)[0].content, /Sleeping \(scheduled, back in about 7h\)/);
  at(h, '2026-11-10T06:59:00Z');
  assert.equal(svc(h).afkOf(IDS.member)?.kind, 'scheduled', 'Monday night runs into Tuesday morning');
  at(h, '2026-11-10T07:00:00Z');
  assert.equal(svc(h).afkOf(IDS.member), null);
  at(h, '2026-11-14T02:00:00Z');
  assert.equal(svc(h).afkOf(IDS.member)?.kind, 'scheduled', 'Friday night counts, it started on a weekday');
  at(h, '2026-11-15T02:00:00Z');
  assert.equal(svc(h).afkOf(IDS.member), null, 'Saturday night does not');
});

test('the 5-schedule limit, duplicates and bad typed input', async () => {
  const h = await make();
  for (let i = 1; i <= 5; i++) {
    const ans = await h.slash('afk', `schedule add ${i}am-${i + 1}am Slot ${i}`, { user: IDS.member });
    assert.match(lastText(h, ans), new RegExp(`AFK schedule ${i} saved`));
  }
  const full = await h.slash('afk', 'schedule add 8pm-9pm One more', { user: IDS.member });
  assert.match(lastText(h, full), /You have 5 AFK schedules/);
  assert.equal(svc(h).afkSchedules(IDS.member).length, 5);
  await h.slash('afk', 'schedule remove 5', { user: IDS.member });
  const dupe = await h.slash('afk', 'schedule add 1am-2am Again', { user: IDS.member });
  assert.match(lastText(h, dupe), /Schedule 1 already covers/);
  const cases = [
    ['schedule add', /start and end times/],
    ['schedule add 9-5 work', /morning or afternoon/],
    ['schedule add 3pm-3pm x', /same time/],
    ['schedule add lunch', /didn't catch the start and end/],
    ['schedule remove 9', /No schedule 9/],
    ['schedule remove', /Which one/],
    ['schedule remove two', /Which one/],
    ['schedule pause x', /Which one/],
    ['schedule pause 7', /No schedule 7/],
    ['schedule remoev', /Did you mean \*\*remove\*\*/],
  ];
  for (const [args, re] of cases) {
    const ans = await h.slash('afk', args, { user: IDS.member });
    assert.match(lastText(h, ans), re, args);
  }
  assert.equal(svc(h).afkSchedules(IDS.member).length, 4);
});

test('typed forms: list, remove with undo, remove all, pause and resume', async () => {
  const h = await make();
  await schoolDay(h);
  await h.slash('afk', 'schedule 10pm-7am every day Sleeping', { user: IDS.member });
  assert.equal(svc(h).afkSchedules(IDS.member).length, 2, '"add" is optional');
  await h.slash('afk', 'schedule', { user: IDS.member });
  const panel = h.lastSent(G);
  const text = h.textOf(panel);
  assert.match(text, /AFK schedules \(2\/5\)/);
  assert.match(text, /\*\*1\.\*\* 15:30 to 16:30, weekdays · At school/);
  assert.match(text, /\*\*2\.\*\* 22:00 to 07:00 \(overnight\), every day · Sleeping/);
  assert.match(text, /not by whether you're online/);
  assert.match(text, /Next: Mon 9 Nov, 15:30/);
  checkLimits(panel);
  await h.slash('afk', 'schedule remove 1', { user: IDS.member });
  assert.match(h.textOf(h.lastSent(G)), /AFK schedule removed/);
  assert.deepEqual(svc(h).afkSchedules(IDS.member).map((s) => s.reason), ['Sleeping']);
  await h.clickButton('Undo', { user: IDS.member, in: h.lastSent(G) });
  assert.deepEqual(svc(h).afkSchedules(IDS.member).map((s) => s.reason), ['At school', 'Sleeping']);
  const pause = await h.slash('afk', 'schedule pause 2', { user: IDS.member });
  assert.match(lastText(h, pause), /Schedule 2 \(Sleeping\) is paused/);
  at(h, '2026-11-09T23:00:00Z');
  assert.equal(svc(h).afkOf(IDS.member), null, 'a paused schedule does nothing');
  await h.slash('afk', 'schedule resume 2', { user: IDS.member });
  assert.equal(svc(h).afkOf(IDS.member)?.reason, 'Sleeping');
  const all = await h.slash('afk', 'schedule pause', { user: IDS.member });
  assert.match(lastText(h, all), /All your AFK schedules are paused/);
  assert.match(lastText(h, all), /\/afk lunch.*still works/);
  assert.equal(svc(h).afkOf(IDS.member), null);
  const back = await h.slash('afk', 'schedule resume', { user: IDS.member });
  assert.match(lastText(h, back), /on again[\s\S]*right now, until 07:00/);
  await h.slash('afk', 'schedule remove all', { user: IDS.member });
  assert.equal(svc(h).afkSchedules(IDS.member).length, 0);
  assert.equal(h.engine.store.has('pocket', `afk-plan-${IDS.member}`), false, 'nothing left stored');
  const none = await h.slash('afk', 'schedule pause', { user: IDS.member });
  assert.match(lastText(h, none), /No AFK schedules yet/);
});

test('the schedule panel: open from Pocket, add with the form, remove with a button, pause all', async () => {
  const h = await make();
  at(h, '2026-11-09T12:00:00Z');
  await h.slash('pocket', '', { user: IDS.member });
  const home = h.lastSent(G);
  assert.match(h.textOf(home), /💤 AFK\nOff/);
  checkLimits(home);
  await h.clickButton('AFK schedule', { user: IDS.member, in: home });
  const empty = h.lastSent(G);
  assert.match(h.textOf(empty), /No schedules yet/);
  assert.match(h.textOf(empty), /Times are in UTC until you set a time zone/);
  const form = await h.clickButton('Add', { user: IDS.member, in: empty });
  const modal = form.find((a) => a.type === 'modal');
  assert.ok(modal, 'a form opens');
  const bad = await h.submit(modal.modal.custom_id, { when: '3:30pm', days: '', text: '' }, { user: IDS.member });
  assert.match(lastText(h, bad), /didn't catch the start and end/);
  const badDays = await h.submit(modal.modal.custom_id, { when: '3:30pm-4:30pm', days: 'weekdays and lunch', text: 'x' }, { user: IDS.member });
  assert.match(lastText(h, badDays), /didn't get the days/);
  const ok = await h.submit(modal.modal.custom_id, { when: '3:30pm - 4:30pm', days: 'mon wed fri', text: 'At school' }, { user: IDS.member });
  assert.match(lastText(h, ok), /AFK schedule 1 saved/);
  assert.match(lastText(h, ok), /15:30 to 16:30, Mon, Wed, Fri/);
  await h.submit(modal.modal.custom_id, { when: '22:00-07:00', days: '', text: '' }, { user: IDS.member });
  assert.deepEqual(svc(h).afkSchedules(IDS.member).map((s) => [s.reason, s.days.length]), [['At school', 3], ['AFK', 7]]);
  await h.slash('pocket', '', { user: IDS.member });
  assert.match(h.textOf(h.lastSent(G)), /2 schedules · next Mon 9 Nov, 15:30/);
  await h.slash('afk', 'schedule', { user: IDS.member });
  const panel = h.lastSent(G);
  checkLimits(panel);
  const del = h.allButtons(panel).find((b) => b.label === '1');
  await h.click(del.custom_id, { user: IDS.member, messageId: panel.id });
  const after = h.lastSent(G);
  assert.match(h.textOf(after), /Removed: 15:30 to 16:30/);
  assert.equal(svc(h).afkSchedules(IDS.member).length, 1);
  await h.clickButton('Undo', { user: IDS.member, in: after });
  assert.equal(svc(h).afkSchedules(IDS.member).length, 2);
  await h.slash('afk', 'schedule', { user: IDS.member });
  await h.clickButton('Pause all', { user: IDS.member, in: h.lastSent(G) });
  assert.match(h.textOf(h.lastSent(G)), /All your schedules are paused/);
  assert.ok(svc(h).afkSchedules(IDS.member).every((s) => s.off));
  await h.clickButton('Resume all', { user: IDS.member, in: h.lastSent(G) });
  assert.ok(svc(h).afkSchedules(IDS.member).every((s) => !s.off));
  const other = await h.clickButton('Pause all', { user: IDS.member2, in: h.lastSent(G) });
  assert.ok(svc(h).afkSchedules(IDS.member).every((s) => !s.off), 'only the owner can press it');
  assert.ok(other.length > 0);
});

test('DMs: afk schedule works in YapOS Pocket DMs', async () => {
  const h = await make();
  at(h, '2026-11-09T12:00:00Z');
  const dm = dmOf(IDS.member);
  await h.dm('afk schedule add 3:30pm-4:30pm weekdays At school');
  assert.match(h.textOf(h.lastSent(dm)), /AFK schedule 1 saved/);
  await h.dm('afk schedule');
  const panel = h.lastSent(dm);
  assert.match(h.textOf(panel), /At school/);
  checkLimits(panel);
  await h.dm('afk schedule help');
  assert.match(h.textOf(h.lastSent(dm)), /Yapin' doesn't tell bots when people are online or offline/);
  await h.dm('help');
  assert.match(h.textOf(h.lastSent(dm)), /afk schedule add 3:30pm-4:30pm weekdays At school/);
  at(h, '2026-11-09T15:40:00Z');
  await h.dm('afk off');
  assert.match(h.textOf(h.lastSent(dm)), /off until next time/);
});

test('restart: schedules and an ended window survive on the same store', async () => {
  const store = createMemoryStore();
  const a = await make({ store });
  await schoolDay(a);
  at(a, '2026-11-09T15:35:00Z');
  await a.message('hi all', { user: IDS.member });
  a.engine.scheduler.stop();
  const b = await make({ store });
  at(b, '2026-11-09T15:50:00Z');
  await b.message(`<@${IDS.member}> hey`, { user: IDS.member2 });
  assert.equal(afkNotes(b).length, 0, 'still ended for this window after a restart');
  at(b, '2026-11-10T15:50:00Z');
  await b.message(`<@${IDS.member}> hey`, { user: IDS.member2 });
  assert.match(afkNotes(b)[0].content, /At school/);
});

test('storage stays small and mentions are capped at the last 10', async () => {
  const h = await make();
  await schoolDay(h, '3:30pm-4:30pm weekdays ' + 'y'.repeat(100));
  at(h, '2026-11-09T15:31:00Z');
  for (let i = 0; i < 14; i++) await h.message(`<@${IDS.member}> ${i}`, { user: IDS.member2 });
  const log = h.engine.store.get('pocket', `afk-log-${IDS.member}`);
  assert.equal(log.count, 14);
  assert.equal(log.mentions.length, 10);
  const plan = JSON.stringify(h.engine.store.get('pocket', `afk-plan-${IDS.member}`));
  assert.ok(plan.length < 400, `plan is small: ${plan.length}`);
  await h.message('ok ok', { user: IDS.member });
  assert.match(welcomes(h)[0].content, /I keep the last 10/);
  assert.equal(h.engine.store.get('pocket', `afk-log-${IDS.member}`).count, 0);
  await h.slash('afk', 'schedule remove all', { user: IDS.member });
  await h.message('bye schedules', { user: IDS.member });
  assert.equal(h.engine.store.has('pocket', `afk-log-${IDS.member}`), false, 'the leftover log is tidied away');
  assert.equal(h.engine.store.has('pocket', `afk-plan-${IDS.member}`), false);
});

test('help, the command description and the app help explain schedules and online status', async () => {
  const h = await make();
  const cmd = h.bot.commands.get('afk');
  assert.ok(cmd.description.length <= 100);
  assert.match(cmd.description, /\/afk schedule/);
  const help = await h.slash('afk', 'schedule help', { user: IDS.member });
  const text = lastText(h, help);
  assert.match(text, /Overnight windows/);
  assert.match(text, /not by whether you're online/);
  assert.match(text, /Sending a message during a window turns it off/);
  assert.ok(h.engine.apps.get('pocket').def.help.some((l) => /not by whether you're online/.test(l)));
});

test('AFK schedules are skipped where Pocket is uninstalled', async () => {
  const h = await make();
  await schoolDay(h);
  at(h, '2026-11-09T15:45:00Z');
  h.engine.settings.setEnabled(IDS.server, 'pocket', false);
  await h.message(`<@${IDS.member}> hey`, { user: IDS.member2 });
  assert.equal(afkNotes(h).length, 0);
});

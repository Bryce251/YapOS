import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS } from '../harness.js';
import { parseAfkSchedule } from '../../apps/pocket.js';

const G = IDS.channels.general;
const make = () => createHarness({ apps: ['pocket'], fakeClock: true });
const lastText = (h, ans) => h.textOf(ans[ans.length - 1]);
const at = (h, iso) => { h.clock.t = Date.parse(iso); };
const svc = (h) => h.engine.service('pocket');
const fails = (t, re) => assert.throws(() => parseAfkSchedule(t), (e) => e.pocketTime === true && re.test(e.message), t);

test('a message written before the times gets told where the times go', () => {
  fails('At school 3:30pm-4:30pm weekdays', /Put the times first.*`3:30pm-4:30pm weekdays At school`/);
  fails('Gym 6pm to 7pm', /Put the times first.*`6pm-7pm weekdays/);
  fails('lunch', /didn't catch the start and end/);
});

test('a misspelled day gets a did you mean instead of quietly joining the message', () => {
  fails('3pm-4pm wekdays Class', /Did you mean \*\*weekdays\*\*\?.*`15:00-16:00 every day wekdays Class`/);
  fails('3pm-4pm mnday Piano', /Did you mean \*\*monday\*\*/);
  fails('10pm-7am weeknds Bed', /Did you mean \*\*weekends\*\*/);
  const kept = parseAfkSchedule('3pm-4pm every day wekdays Class');
  assert.equal(kept.reason, 'wekdays Class', 'days written first let the word stay in the message');
  for (const reason of ['At school', 'Class', 'Work', 'Band', 'Sleep', 'Brunch', 'sunbathing', 'Again', 'Piano', 'Standup']) {
    assert.equal(parseAfkSchedule(`3pm-4pm ${reason}`).reason, reason, reason);
  }
});

test('typed typos in a longer command keep the advice and suggest the command', async () => {
  const h = await make();
  at(h, '2026-11-09T12:00:00Z');
  const ans = await h.slash('afk', 'schedule remvoe 2', { user: IDS.member });
  const text = lastText(h, ans);
  assert.match(text, /didn't catch the start and end/);
  assert.match(text, /Or did you mean `\/afk schedule remove 2`\?/);
  const lift = await h.slash('afk', 'schedule Lift 6pm-7pm', { user: IDS.member });
  assert.match(lastText(h, lift), /Put the times first/);
  assert.doesNotMatch(lastText(h, lift), /did you mean/i);
  const ad = await h.slash('afk', 'schedule ad 6pm-7pm Gym', { user: IDS.member });
  assert.match(lastText(h, ad), /Or did you mean `\/afk schedule add 6pm-7pm Gym`\?/);
  const one = await h.slash('afk', 'schedule pasue', { user: IDS.member });
  assert.match(lastText(h, one), /Did you mean \*\*pause\*\*/);
});

test('removing by number with no schedules says there is nothing to remove', async () => {
  const h = await make();
  at(h, '2026-11-09T12:00:00Z');
  const ans = await h.slash('afk', 'schedule remove 2', { user: IDS.member });
  assert.match(lastText(h, ans), /Nothing to remove/);
  assert.doesNotMatch(lastText(h, ans), /0 AFK schedules/);
});

test('the form points out a misspelled day', async () => {
  const h = await make();
  at(h, '2026-11-09T12:00:00Z');
  await h.slash('afk', 'schedule', { user: IDS.member });
  const form = await h.clickButton('Add', { user: IDS.member, in: h.lastSent(G) });
  const modal = form.find((a) => a.type === 'modal');
  const bad = await h.submit(modal.modal.custom_id, { when: '3pm-4pm', days: 'mon wednsday', text: '' }, { user: IDS.member });
  assert.match(lastText(h, bad), /didn't get the days\. Did you mean \*\*wednesday\*\*\?/);
  assert.equal(svc(h).afkSchedules(IDS.member).length, 0);
});

test('plain wording: /afk off, pause, the full list and the help', async () => {
  const h = await make();
  at(h, '2026-11-09T15:45:00Z');
  await h.slash('afk', 'schedule add 3:30pm-4:30pm weekdays At school', { user: IDS.member });
  const off = await h.slash('afk', 'off', { user: IDS.member });
  assert.doesNotMatch(lastText(h, off), /time\. {2}|\. \n/);
  assert.match(lastText(h, off), /off until next time\. It comes back/);
  const pause = await h.slash('afk', 'schedule pause 1', { user: IDS.member });
  assert.match(lastText(h, pause), /I won't use it to mark you AFK until you type `\/afk schedule resume 1`/);
  for (let i = 2; i <= 5; i++) await h.slash('afk', `schedule add ${i}am-${i + 1}am Slot ${i}`, { user: IDS.member });
  const full = await h.slash('afk', 'schedule add 8pm-9pm More', { user: IDS.member });
  assert.match(lastText(h, full), /You have 5 AFK schedules/);
  assert.match(lastText(h, full), /Remove one first/);
  const help = await h.slash('afk', 'schedule help', { user: IDS.member });
  assert.match(lastText(h, help), /runs Monday night through Friday night/);
  await h.slash('afk', 'brb', { user: IDS.member });
  await h.slash('afk', 'schedule', { user: IDS.member });
  assert.match(h.textOf(h.lastSent(G)), /You're AFK now with `\/afk`: brb/);
  assert.match(h.textOf(h.lastSent(G)), /because Yapin' doesn't tell bots who's online/);
});

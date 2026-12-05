import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS } from '../harness.js';
import { SAFETY_LEAD_ID, SAFETY_LIMITS, summaryData } from '../../apps/safety.js';
import { defaultKeywords } from '../../engine/safety-seeds.js';

const S = IDS.server;
const G = IDS.channels.general;
const SHIZU = SAFETY_LEAD_ID;
const MIN = 60_000;
const HOUR = 60 * MIN;
const dmOf = (user) => `d${user.slice(1)}`;

async function make(t = Date.parse('2026-11-10T12:00:00Z')) {
  const h = await createHarness({ apps: ['safety'], fakeClock: true });
  h.clock.t = t;
  return h;
}

const svc = (h) => h.engine.service('safety');
const outbox = (h) => svc(h).pending().outbox;

function config(helpers = {}) {
  return {
    v: 'v1',
    keywords: defaultKeywords(),
    settings: { digest_minutes: 5, dm_per_hour: 6, notify: [SHIZU] },
    helpers: { hq: S, ids: [IDS.member], time: '09:00', tz: 'America/New_York', inactive_days: 3, notify: [SHIZU], ...helpers },
  };
}

const line = (text, uid) => text.split('\n').find((l) => l.startsWith(`<@${uid}>`))?.split(': ')[1];

test('safety review: a voice call across local midnight is split between the two days', async () => {
  const h = await make(Date.parse('2026-12-03T04:00:00Z'));
  svc(h).applyConfig(config());
  h.clock.t = Date.parse('2026-12-03T04:30:00Z');
  await h.voiceJoin(IDS.member);
  h.clock.t = Date.parse('2026-12-03T05:30:00Z');
  await h.voiceLeave(IDS.member);
  h.clock.t = Date.parse('2026-12-03T14:00:00Z');
  const first = await svc(h).summaryNow();
  assert.match(first.content, /for Wednesday, Dec 2 \(America\/New_York\)/);
  assert.equal(line(first.content, IDS.member), `0 messages, 30 voice min`);
  h.clock.t = Date.parse('2026-12-04T14:00:00Z');
  const second = await svc(h).summaryNow();
  assert.match(second.content, /for Thursday, Dec 3/);
  assert.equal(line(second.content, IDS.member), `0 messages, 30 voice min`);
});

test('safety review: the 25 hour day when clocks go back counts every hour once', async () => {
  const h = await make(Date.parse('2026-10-31T12:00:00Z'));
  svc(h).applyConfig(config());
  for (const at of ['2026-11-01T04:30:00Z', '2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z', '2026-11-02T04:30:00Z', '2026-11-02T05:30:00Z']) {
    h.clock.t = Date.parse(at);
    await h.message(`note ${at}`, { user: IDS.member });
  }
  h.clock.t = Date.parse('2026-11-02T14:00:00Z');
  const data = summaryData({ config: svc(h).config(), hours: new Map([[IDS.member, new Map(Object.entries(svc(h).hours(IDS.member)).map(([k, v]) => [Number(k), v]))]]), last: new Map() }, h.clock.t);
  assert.equal(data.end - data.start, 25 * HOUR);
  const r = await svc(h).summaryNow();
  assert.match(r.content, /for Sunday, Nov 1/);
  assert.equal(line(r.content, IDS.member), `4 messages, 0 voice min`, 'the 00:30 EST message on Nov 2 is the next day');
});

test('safety review: a voice call that is still open at summary time is counted up to that moment', async () => {
  const h = await make(Date.parse('2026-12-03T04:00:00Z'));
  svc(h).applyConfig(config({ tz: 'UTC' }));
  h.clock.t = Date.parse('2026-12-03T23:00:00Z');
  await h.voiceJoin(IDS.member);
  h.clock.t = Date.parse('2026-12-04T09:00:00Z');
  const r = await svc(h).summaryNow();
  assert.equal(line(r.content, IDS.member), `0 messages, 60 voice min`);
  h.clock.t = Date.parse('2026-12-05T09:00:00Z');
  const next = await svc(h).summaryNow();
  assert.equal(line(next.content, IDS.member), `0 messages, ${(SAFETY_LIMITS.sessionMaxMs - HOUR) / MIN} voice min`, 'a forgotten call stops counting at the 12 hour cap');
});

test('safety review: posting and deleting at once keeps the text, marks it deleted and says so in the DM', async () => {
  const h = await make();
  svc(h).applyConfig(config({ hq: null, ids: [] }));
  const m = await h.message('anyone wanna e.r.p', { user: IDS.member2 });
  await h.event('message_delete', { id: m.id, channel_id: G });
  const f = outbox(h)[0];
  assert.equal(f.content, 'anyone wanna e.r.p');
  assert.equal(f.deleted_how, 'single');
  assert.ok(f.deleted_at);
  await h.advance(6 * MIN);
  const dm = h.sent(dmOf(SHIZU));
  assert.equal(dm.length, 1);
  assert.match(dm[0].content, /\(matched e\*p\) \(deleted\)/);
});

test('safety review: a delete without a server id still marks the flag', async () => {
  const h = await make();
  const m = await h.message('l0li pics', { user: IDS.member2 });
  await h.event('message_delete', { id: m.id, server_id: null, channel_id: G });
  assert.equal(outbox(h)[0].deleted_how, 'single');
  const b = await h.message('c00mer', { user: IDS.member });
  await h.event('message_delete_bulk', { ids: [b.id], server_id: null, channel_id: G });
  assert.equal(outbox(h)[1].deleted_how, 'bulk');
});

test('safety review: everyday chat with swearing in a busy channel makes no flags', async () => {
  const h = await make();
  const chat = [
    'that was fucking insane lmao', 'gg ez noobs', 'holy shit he clutched', 'bro stfu', 'derp moment', 'lol i think so',
    'pizza night!! cheese pizza or pepperoni?', 'my therapist says hi', 'the erp system at work is down again', 'lollipop emoji',
    'newcomers read the rules pls', 'rapping battle tonight', 'damn this lag', 'what the hell is this build',
  ];
  for (const [i, text] of chat.entries()) await h.message(text, { user: i % 2 ? IDS.member : IDS.member2 });
  assert.deepEqual(outbox(h), []);
});

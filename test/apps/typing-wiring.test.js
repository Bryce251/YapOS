import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import { createHarness, IDS } from '../harness.js';

const S = IDS.server;
const G = IDS.channels.general;
const LOG = IDS.channels.modlog;

const loud = (h) => h.lines.filter((l) => /\] (WARN|ERROR)/.test(l));
const typedIn = (h, channelId) => (h.fake.state.typing || []).filter((x) => x.channel_id === channelId);
const tickets = (h) => Object.values(h.store.get('tickets', S, { tickets: {} }).tickets);
const ticketOf = (h, user) => tickets(h).filter((t) => t.openerId === user).pop() || null;

async function drive(promise) {
  let done = false;
  let error;
  promise.then(() => { done = true; }, (e) => { done = true; error = e; });
  for (let i = 0; !done && i < 20000; i++) {
    mock.timers.tick(1);
    await new Promise((r) => setImmediate(r));
  }
  if (error) throw error;
}

async function flushMocked(rounds = 40) {
  for (let i = 0; i < rounds; i++) {
    mock.timers.tick(1);
    await new Promise((r) => setImmediate(r));
  }
}

async function ticketHarness(opts = {}) {
  const h = await createHarness({ apps: ['tickets'], ...opts });
  h.engine.settings.patchApp(S, 'tickets', { logChannelId: LOG });
  await h.slash('ticket', 'printer on fire', { user: IDS.member });
  const t = ticketOf(h, IDS.member);
  await h.message('hello, my printer is on fire', { user: IDS.member, channel: t.channelId });
  await h.message('try turning it off and on', { user: IDS.mod, channel: t.channelId });
  return { h, t };
}

async function closeTicket(h, t) {
  const ask = await h.slash('ticket', 'close all good', { user: IDS.member, channel: t.channelId });
  const btn = h.findButton('Close ticket', ask);
  assert.ok(btn, 'confirm button shown');
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await drive(h.click(btn.custom_id, { user: IDS.member, channel: t.channelId, messageId: btn.messageId }));
    mock.timers.tick(10_000);
    await flushMocked();
  } finally {
    mock.timers.reset();
  }
  await h.settle();
}

const titles = (h, channelId) => h.sent(channelId).map((m) => (m.embeds || []).map((e) => e.title).join('|') + (m.files?.length ? ' +file' : ''));

function png(width, height) {
  const b = Buffer.alloc(40);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

function gifHead(width, height) {
  const b = Buffer.alloc(16);
  b.write('GIF89a', 0, 'latin1');
  b.writeUInt16LE(width, 6);
  b.writeUInt16LE(height, 8);
  return b;
}

async function studioHarness(opts = {}) {
  const h = await createHarness({ apps: ['studio'], ...opts });
  const svc = h.engine.service('studio');
  const seen = { typingDuringRender: null };
  svc.setFetch(async () => new Response(png(800, 600), { status: 200 }));
  svc.setRenderer(async (job) => {
    seen.typingDuringRender = h.engine.typing ? h.engine.typing.active : null;
    await fsp.writeFile(job.output, gifHead(480, 400));
  });
  const say = async (text, o = {}) => { await h.message(text, o); await svc.idle(); await h.settle(); };
  return { h, svc, seen, say };
}

async function profileHarness(opts = {}) {
  const h = await createHarness({ apps: ['levels', 'economy', 'quests', 'profile'], fakeClock: true, ...opts });
  h.clock.t = Date.parse('2026-11-15T12:00:00Z');
  return h;
}

test('typing: closing a ticket shows typing in the ticket channel while the transcript is built, then stops', async () => {
  const { h, t } = await ticketHarness({ features: { typing: true } });
  await closeTicket(h, t);
  assert.ok(typedIn(h, t.channelId).length >= 1, 'typing sent in the ticket channel');
  assert.equal(typedIn(h, G).length, 0);
  assert.equal(h.engine.typing.active, 0);
  assert.equal(h.engine.caps.state(S, 'typing'), true);
  assert.ok(h.sent(LOG).some((m) => m.files?.length), 'transcript still posted');
  assert.equal(ticketOf(h, IDS.member).status, 'closed');
  assert.deepEqual(loud(h), []);
});

test('typing: the order of what a ticket close posts is the same with typing on and off', async () => {
  const on = await ticketHarness({ features: { typing: true } });
  await closeTicket(on.h, on.t);
  const off = await ticketHarness({ probeNewFeatures: true });
  await closeTicket(off.h, off.t);
  assert.deepEqual(titles(on.h, LOG), titles(off.h, LOG));
  assert.deepEqual(titles(on.h, on.t.channelId).slice(-1), titles(off.h, off.t.channelId).slice(-1));
  assert.equal(on.h.sent(on.t.channelId).length, off.h.sent(off.t.channelId).length);
});

test('typing: posting a transcript inside a ticket shows typing there', async () => {
  const { h, t } = await ticketHarness({ features: { typing: true } });
  const before = typedIn(h, t.channelId).length;
  await h.slash('ticket', 'transcript', { user: IDS.member, channel: t.channelId });
  await h.settle();
  assert.ok(typedIn(h, t.channelId).length > before, 'typing sent for the transcript');
  assert.ok(h.sent(t.channelId).some((m) => m.files?.length || /Ticket #0001/.test(h.textOf(m))), 'transcript posted');
  assert.equal(h.engine.typing.active, 0);
});

test('typing: a card /profile shows typing in the channel and stops after the card is sent', async () => {
  const h = await profileHarness({ features: { typing: true, files: true } });
  await h.slash('profile', '', { user: IDS.member });
  await h.settle();
  assert.equal(h.sent(G).filter((m) => m.files?.length).length, 1, 'card sent');
  assert.ok(typedIn(h, G).length >= 1, 'typing sent');
  assert.equal(h.engine.typing.active, 0);
  assert.deepEqual(loud(h), []);
});

test('typing: once files are known to be off, the quick embed profile never shows typing', async () => {
  const h = await profileHarness({ features: { typing: true, files: false } });
  await h.slash('profile', '', { user: IDS.member });
  await h.settle();
  assert.equal(h.engine.caps.state(S, 'files'), false);
  const real = h.engine.typing.during;
  let starts = 0;
  h.engine.typing.during = (...args) => { starts++; return real(...args); };
  const ans = await h.slash('profile', '', { user: IDS.member });
  await h.settle();
  assert.match([...ans, ...h.sent(G)].map((a) => h.textOf(a)).join('\n'), /Level 0/);
  assert.equal(h.sent(G).filter((m) => m.files?.length).length, 0);
  assert.equal(starts, 0);
  assert.equal(h.engine.typing.active, 0);
});

test('typing: Studio shows typing while it renders and sends, then stops', async () => {
  const { h, seen, say } = await studioHarness({ features: { typing: true } });
  await say('!caption hello there', { attachment: 'abc/pic.png' });
  const sent = h.sent(G).filter((m) => m.files?.length);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].files[0].name, 'caption.gif');
  assert.ok(typedIn(h, G).length >= 1, 'typing sent');
  assert.equal(seen.typingDuringRender, 1, 'a typing session runs during the render');
  assert.equal(h.engine.typing.active, 0);
  assert.deepEqual(loud(h), []);
});

test('typing: Studio does not show typing for refusals', async () => {
  const { h, say } = await studioHarness({ features: { typing: true } });
  await say('!caption hello there');
  assert.equal(h.sent(G).filter((m) => m.files?.length).length, 0);
  assert.equal(typedIn(h, G).length, 0);
});

test('typing off: every flow still completes quietly and the cap is marked off', async () => {
  const tk = await ticketHarness({ probeNewFeatures: true });
  await closeTicket(tk.h, tk.t);
  assert.equal(ticketOf(tk.h, IDS.member).status, 'closed');
  assert.ok(tk.h.sent(LOG).some((m) => m.files?.length), 'transcript still posted');
  assert.equal(tk.h.engine.caps.state(S, 'typing'), false);
  assert.equal(typedIn(tk.h, tk.t.channelId).length, 0);
  assert.equal(tk.h.engine.typing.active, 0);
  assert.deepEqual(loud(tk.h), []);

  const pf = await profileHarness({ probeNewFeatures: true, features: { files: true } });
  await pf.slash('profile', '', { user: IDS.member });
  await pf.settle();
  assert.equal(pf.sent(G).filter((m) => m.files?.length).length, 1, 'card still sent');
  assert.equal(pf.engine.caps.state(S, 'typing'), false);
  assert.equal(pf.engine.typing.active, 0);
  assert.deepEqual(loud(pf), []);

  const st = await studioHarness({ probeNewFeatures: true });
  await st.say('!caption hello there', { attachment: 'abc/pic.png' });
  assert.equal(st.h.sent(G).filter((m) => m.files?.length).length, 1, 'GIF still sent');
  assert.equal(st.h.engine.caps.state(S, 'typing'), false);
  assert.equal(st.h.engine.typing.active, 0);
  assert.deepEqual(loud(st.h), []);
});

test('typing off: once marked off, later slow work makes no typing calls at all', async () => {
  const { h, say } = await studioHarness({ probeNewFeatures: true });
  await say('!caption first', { attachment: 'abc/pic.png' });
  assert.equal(h.engine.caps.state(S, 'typing'), false);
  const calls = () => h.fake.callsTo('POST', /\/typing$/).length;
  const before = calls();
  assert.ok(before >= 1, 'the first job probed once');
  await say('!caption second', { attachment: 'abc/pic.png', user: IDS.member2 });
  assert.equal(calls(), before);
  assert.equal(h.sent(G).filter((m) => m.files?.length).length, 2);
});

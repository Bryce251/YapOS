import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS, settle } from '../harness.js';
import { profileSync, dropProfileSync } from '../../engine/profiles-sync.js';
import { setPrivacy } from '../../engine/profile-data.js';

const START = Date.parse('2026-11-15T12:00:00Z');

function heldWorker() {
  const w = { profiles: [], status: [], hold: null, waiting: false };
  w.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : null;
    if (path === '/bot/profiles' && w.hold) {
      w.waiting = true;
      const h = w.hold;
      w.hold = null;
      await h;
    }
    const status = w.status.length ? w.status.shift() : 200;
    if (path === '/bot/profiles') w.profiles.push(body);
    return { ok: status === 200, status, text: async () => '{"ok":true}' };
  };
  return w;
}

async function make() {
  const h = await createHarness({ apps: ['levels', 'economy', 'profile'], fakeClock: true });
  h.clock.t = START;
  h.engine.config.dashboardUrl = 'https://yapos.test';
  h.engine.config.dashboardSecret = 'test-secret';
  const w = heldWorker();
  dropProfileSync(h.engine);
  const sync = profileSync(h.engine, { fetch: w.fetch, now: h.now });
  return { h, w, sync };
}

test('profiles-sync: hiding a profile while an upload is on its way is sent in the next push', async () => {
  const { h, w, sync } = await make();
  sync.note(IDS.member, { username: 'sam', display_name: 'Sam' });
  sync.markDirty(IDS.member);
  let open;
  w.hold = new Promise((r) => { open = r; });
  const first = sync.push();
  for (let i = 0; i < 100 && !w.waiting; i++) await settle(1);
  assert.ok(w.waiting, 'the first upload is in flight');
  setPrivacy(h.engine, IDS.member, { hidden: true });
  sync.markDirty(IDS.member);
  open();
  await first;
  assert.equal(w.profiles[0].profiles.find((p) => p.id === IDS.member).hidden, false, 'the first upload carried the old setting');
  const next = await sync.push();
  assert.equal(next.sent, 1, 'the change made during the upload is not forgotten');
  assert.equal(w.profiles[1].profiles.find((p) => p.id === IDS.member).hidden, true);
});

test('profiles-sync: a failed upload keeps the dirty marks for the next try', async () => {
  const { w, sync } = await make();
  sync.markDirty(IDS.member);
  w.status.push(500);
  const r = await sync.push();
  assert.equal(r.sent, 0);
  const again = await sync.push();
  assert.equal(again.sent, 1);
  assert.equal(w.profiles.at(-1).profiles[0].id, IDS.member);
});

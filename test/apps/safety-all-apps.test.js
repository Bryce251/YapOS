import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS } from '../harness.js';

test('with every app loaded, a flagged message still reaches Safety', async () => {
  const h = await createHarness({ fakeClock: true });
  h.clock.t = Date.UTC(2026, 11, 6, 15, 0, 0);
  const svc = h.engine.service('safety');
  await h.message('anyone want to erp');
  await h.settle();
  assert.equal(svc.pending().outbox.length, 1);
});

test('with every app loaded, a helper message in HQ is counted', async () => {
  const h = await createHarness({ fakeClock: true });
  h.clock.t = Date.UTC(2026, 11, 6, 15, 0, 0);
  const svc = h.engine.service('safety');
  svc.applyConfig({ v: 'v1', keywords: [], settings: { notify: [] }, helpers: { hq: IDS.server, ids: [IDS.member], time: '09:00', tz: 'UTC', inactive_days: 3, notify: [] } });
  await h.message('hello team');
  await h.settle();
  const hours = svc.hours(IDS.member);
  const total = Object.values(hours).reduce((n, b) => n + b[0], 0);
  assert.equal(total, 1);
});

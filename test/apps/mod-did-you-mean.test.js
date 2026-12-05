import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS } from '../harness.js';

const make = (opts = {}) => createHarness({ apps: ['mod'], ...opts });
const lastText = (h, ans) => h.textOf(ans[ans.length - 1]);

test('a misspelled name suggests the closest member', async () => {
  const h = await make();
  const ans = await h.slash('kick', 'rilye', { user: IDS.mod });
  const text = lastText(h, ans);
  assert.match(text, /Who do you mean\?/);
  assert.match(text, /Did you mean \*\*@​riley\*\*/);
  assert.equal(h.fake.callsTo('POST', /\/kick$/).length, 0);
});

test('a name nothing is close to gets no suggestion', async () => {
  const h = await make();
  const ans = await h.slash('kick', 'qqqqqqqq', { user: IDS.mod });
  const text = lastText(h, ans);
  assert.match(text, /Who do you mean\?/);
  assert.doesNotMatch(text, /Did you mean/);
});

test('suggestions still work when member search is off on the server', async () => {
  const h = await make({ probeNewFeatures: true });
  const before = h.lines.length;
  const ans = await h.slash('kick', 'rilye', { user: IDS.mod });
  assert.match(lastText(h, ans), /Did you mean \*\*@​riley\*\*/);
  assert.equal(h.engine.caps.state(IDS.server, 'member_search'), false);
  assert.equal(h.lines.length, before);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installDom, flush, type, fire } from './dom-shim.js';

const { document, window } = installDom({ url: 'https://dash.example.test/safety' });
document.documentElement = document.createElement('html');
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(performance.now()), 0);
const store = new Map();
window.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };

const { ApiError } = await import('../web/js/api.js');
const { state } = await import('../web/js/state.js');
const { accountGroups, createShell } = await import('../web/js/shell.js');
const { matchRoute } = await import('../web/js/router.js');
const safety = await import('../web/js/pages/safety.js');
const helpersPage = await import('../web/js/pages/safety-helpers.js');
const { createHarness } = await import('./helpers.js');

const ME = { id: 'u-1', username: 'bea', display_name: 'Bea' };
const FLAG_ID = '0d4c7c55-1f1b-4c8e-9a0e-5a1b2c3d4e5f';
const HOSTILE = '<img src=x onerror=alert(1)> want to erp';

function walk(node, out = []) {
  for (const c of node.childNodes || []) {
    out.push(c);
    walk(c, out);
  }
  return out;
}

const els = (root, tag) => walk(root).filter((n) => n.localName === tag);
const buttons = (root) => els(root, 'button');
const byLabel = (root, text) => buttons(root).find((b) => b.textContent.trim() === text || b.getAttribute('aria-label') === text);

function rawFlag(over = {}) {
  return {
    id: FLAG_ID,
    server: { id: '33333333-3333-4333-8333-333333333333', name: '<b>Server</b>' },
    channel: { id: '55555555-5555-4555-8555-555555555555', name: 'general' },
    message_id: '77777777-7777-4777-8777-777777777777',
    author: { id: '66666666-6666-4666-8666-666666666666', name: '<script>x</script>' },
    content: HOSTILE,
    edited: { at: Date.now() - 1000, content: '<svg onload=alert(1)>' },
    files: ['a.png'],
    matches: [{ id: 'seed:sexual:6', cat: 'sexual', level: 'normal', term: 'erp', start: 37, end: 40 }],
    cat: 'sexual',
    level: 'normal',
    context: { before: [{ author_name: '<i>Bob</i>', content: '<iframe src=x>', at: Date.now() - 5000 }], after: [{ author_name: 'Cal', content: 'lol', at: Date.now() }] },
    repeats: 3,
    deleted: { at: Date.now() - 500, how: 'single' },
    status: 'open',
    review: null,
    note: null,
    sent_at: Date.now() - 60000,
    created: Date.now() - 50000,
    link: 'https://www.yapper.website/?server=33333333-3333-4333-8333-333333333333&channel=55555555-5555-4555-8555-555555555555&msg=77777777-7777-4777-8777-777777777777',
    ...over,
  };
}

function makeCtx(api) {
  const main = document.createElement('main');
  document.body.replaceChildren(main);
  const ctrl = new AbortController();
  const chrome = [];
  return { api, main, params: {}, signal: ctrl.signal, setChrome: (c) => chrome.push(c), chrome, abort: () => ctrl.abort() };
}

function fakeApi(routes, calls = []) {
  const answer = async (method, path, body) => {
    calls.push([method, path, body]);
    for (const [m, re, fn] of routes) {
      if (m === method && re.test(path)) return fn(path, body);
    }
    throw new ApiError('Not here', { status: 404 });
  };
  return {
    calls,
    get: (path) => answer('GET', path),
    post: (path, body) => answer('POST', path, body),
    patch: (path, body) => answer('PATCH', path, body),
    request: (method, path, opts = {}) => answer(method, path, opts.body),
    job: async () => ({ servers: [] }),
  };
}

const ids = (o) => accountGroups(o).flatMap((g) => g.items.map((i) => i.id));
const staffIds = (o) => (accountGroups(o).find((g) => g.id === 'staff')?.items || []).map((i) => i.id);

test('the header shows safety pages only to the right people', () => {
  assert.deepEqual(staffIds({ user: ME }), []);
  assert.equal(accountGroups({ user: ME }).some((g) => g.id === 'staff'), false);
  assert.deepEqual(staffIds({ user: ME, safetyRole: 'viewer' }), ['safety']);
  assert.deepEqual(staffIds({ user: ME, safetyRole: 'lead', safetyHelpers: true }), ['safety', 'safety-helpers']);
  assert.deepEqual(staffIds({ user: ME, partyAdmin: true, safetyRole: 'reviewer' }), ['safety', 'party-reports', 'party-modlog']);
  assert.deepEqual(staffIds({ user: ME, partyAdmin: true }), ['party-reports', 'party-modlog']);
  assert.deepEqual(staffIds({ user: ME, partyOwner: true, partyAdmin: true, safetyRole: 'owner', safetyHelpers: true }), ['safety', 'safety-helpers', 'party-reports', 'party-modlog']);
  assert.deepEqual(ids({ user: ME, partyOwner: true, partyAdmin: true, safetyRole: 'owner', safetyHelpers: true }).filter((i) => ['owner', 'party'].includes(i)), ['owner', 'party']);
  assert.deepEqual(staffIds({ user: ME, safetyRole: 'superuser', safetyHelpers: 'yes' }), []);
  assert.deepEqual(accountGroups({ user: null, safetyRole: 'owner', safetyHelpers: true }), []);
  const items = accountGroups({ user: ME, safetyRole: 'lead', safetyHelpers: true }).find((g) => g.id === 'staff').items;
  assert.deepEqual(items.map((i) => [i.label, i.href]), [['Safety reports', '/safety'], ['Helper activity', '/safety/helpers']]);
});

test('the shell menu draws the safety links from the chrome update', () => {
  const shell = createShell({ onLogout() {} });
  document.body.replaceChildren(shell.root);
  shell.update({ variant: 'plain', crumbs: [], user: ME, safetyRole: 'reviewer', safetyHelpers: false, section: 'safety' });
  const links = walk(shell.bar.panel).filter((n) => n.localName === 'a').map((a) => a.href);
  assert.ok(links.includes('/safety'));
  assert.equal(links.includes('/safety/helpers'), false);
  const active = walk(shell.bar.panel).find((n) => n.localName === 'a' && n.href === '/safety');
  assert.equal(active.getAttribute('aria-current'), 'page');
  shell.update({ variant: 'plain', crumbs: [], user: ME });
  assert.equal(walk(shell.bar.panel).some((n) => n.localName === 'a' && n.href === '/safety'), false);
});

test('the router and the Worker know the safety pages', async () => {
  assert.deepEqual([matchRoute('/safety').name, matchRoute('/safety').private], ['safety', true]);
  assert.equal(matchRoute('/safety/helpers').name, 'safety-helpers');
  assert.equal(matchRoute('/safety/').name, 'safety');
  assert.equal(matchRoute('/safety/other').name, 'not-found');
  const h = createHarness();
  assert.equal((await h.request('GET', '/safety')).status, 200);
  assert.equal((await h.request('GET', '/safety/helpers')).status, 200);
  assert.equal((await h.request('GET', '/safety/other')).status, 404);
});

test('highlights merge, clamp and never break the text', () => {
  const parts = safety.highlightSegments('hello erp world', [{ start: 6, end: 9, term: 'erp' }, { start: 7, end: 12, term: 'rpw' }, { start: 50, end: 60 }, { start: -1, end: 2 }, null]);
  assert.deepEqual(parts.map((p) => [p.text, p.hit]), [['hello ', false], ['erp wo', true], ['rld', false]]);
  assert.deepEqual(parts[1].terms, ['erp', 'rpw']);
  assert.equal(parts.map((p) => p.text).join(''), 'hello erp world');
  assert.deepEqual(safety.highlightSegments('abc', []), [{ text: 'abc', hit: false }]);
  assert.deepEqual(safety.highlightSegments('', [{ start: 0, end: 1 }]), []);
});

test('flag cards show hostile text as plain text with marks, context and badges', () => {
  const flag = safety.readFlag(rawFlag());
  const card = safety.flagCard(flag, { canReview: true });
  document.body.replaceChildren(card);
  for (const tag of ['img', 'script', 'iframe', 'b', 'i']) assert.equal(els(card, tag).length, 0, tag);
  assert.equal(els(card, 'svg').every((s) => !s.getAttribute('onload')), true);
  assert.match(card.textContent, /<img src=x onerror=alert\(1\)> want to erp/);
  assert.match(card.textContent, /<script>x<\/script>/);
  assert.match(card.textContent, /<iframe src=x>/);
  const marks = els(card, 'mark');
  assert.equal(marks.length, 1);
  assert.equal(marks[0].textContent, 'erp');
  assert.equal(marks[0].title, 'Matched: erp');
  assert.match(card.textContent, /Matched: erp/);
  assert.match(card.textContent, /Deleted \(by the author or a moderator\)/);
  assert.match(card.textContent, /Repeated 3 times/);
  assert.match(card.textContent, /1 file attached \(not checked\)/);
  assert.match(card.textContent, /#general/);
  const body = card.querySelector('.safety-body');
  assert.ok(body.classList.contains('is-veiled'));
  byLabel(card, 'Show').click();
  assert.equal(body.classList.contains('is-veiled'), false);
  const editedBox = card.querySelector('.safety-edited');
  assert.equal(editedBox.hidden, true);
  byLabel(card, 'Show edited text').click();
  assert.equal(editedBox.hidden, false);
  const link = els(card, 'a')[0];
  assert.equal(link.target, '_blank');
  assert.equal(link.rel, 'noopener noreferrer');
  assert.match(link.textContent, /Open in Yapin'/);
  for (const label of ['Reviewed', 'False positive', 'Action taken', 'Add note']) assert.ok(byLabel(card, label), label);
  assert.equal(byLabel(card, 'Reopen'), undefined);
  const viewer = safety.flagCard(flag, { canReview: false });
  assert.equal(byLabel(viewer, 'Reviewed'), undefined);
  assert.equal(els(viewer, 'input').length, 0);
});

test('flag links only point at Yapin and bulk deletes get their own label', () => {
  assert.equal(safety.safeLink('javascript:alert(1)'), null);
  assert.equal(safety.safeLink('https://evil.example/?msg=1'), null);
  assert.equal(safety.safeLink('http://www.yapper.website/'), null);
  assert.ok(safety.safeLink(rawFlag().link));
  const flag = safety.readFlag(rawFlag({ link: 'javascript:alert(1)', deleted: { at: 1, how: 'bulk' }, edited: { at: 1, content: null } }));
  const card = safety.flagCard(flag);
  assert.equal(els(card, 'a').length, 0);
  assert.match(card.textContent, /Removed in a bulk delete/);
  assert.match(card.textContent, /Flagged after an edit/);
  assert.equal(safety.deletedLabel(null), '');
  assert.equal(safety.readFlag({ nope: 1 }), null);
  const odd = safety.readFlag({ id: 'x', content: 'hi', matches: [{ start: 0, end: 99 }], cat: 'weird', status: 'gone' });
  assert.deepEqual([odd.cat, odd.status, odd.matches.length], ['custom', 'open', 0]);
});

test('the banner warns when YapOS is quiet or DMs to Shizu fail', () => {
  const now = Date.now();
  assert.equal(safety.botBanner(null, now).tone, 'info');
  assert.equal(safety.botBanner({ at: now - 60000, dm: { ok: true } }, now), null);
  assert.match(safety.botBanner({ at: now - 20 * 60000 }, now).text, /hasn't checked in for 20 minutes/);
  const dm = safety.botBanner({ at: now, dm: { ok: false, failing_since: now - 3600000, error: "Yapin' refused the DM (DMs may be off)" } }, now);
  assert.equal(dm.tone, 'warning');
  assert.match(dm.text, /couldn't DM Shizu since .+: Yapin' refused the DM \(DMs may be off\)\. Flags are still saved here\./);
  const dotted = safety.botBanner({ at: now, dm: { ok: false, failing_since: now - 3600000, error: "Yapin' refused the DM (DMs may be off)." } }, now);
  assert.doesNotMatch(dotted.text, /\.\./, 'an error that already ends in a period is not doubled');
  const both = safety.botBanner({ at: now - 30 * 60000, dm: { ok: false, error: 'Nope.' } }, now);
  assert.match(both.text, /hasn't checked in for 30 minutes.+couldn't DM Shizu: Nope\. Flags/, 'being offline is not hidden by a DM problem');
  assert.equal(safety.dmError(''), "Yapin' refused the DM");
});

test('the access log reads as sentences', () => {
  const s = (action, detail = {}, target = null) => safety.logSentence({ action, detail, target });
  assert.equal(s('flag_status', { status: 'false_positive' }), 'marked a flag as a false positive');
  assert.equal(s('flag_bulk', { status: 'reviewed', count: 3 }), 'marked 3 flags as reviewed');
  assert.equal(s('keyword_add', { cat: 'slur', kind: 'term' }), 'added a slur word');
  assert.equal(s('keyword_add', { cat: 'custom', kind: 'term', forced: true }), 'added a custom word (allowed a swear anyway)');
  assert.equal(s('person_add', { role: 'reviewer' }, 'abc'), 'gave abc reviewer access');
  assert.equal(s('helper_add', { reviewer: true }, 'abc'), 'started watching helper abc and let them review flags');
  assert.equal(s('mystery_thing'), 'mystery thing');
  assert.deepEqual(safety.safetyTabs('viewer').map((t) => t.id), ['flags', 'keywords', 'people']);
  assert.deepEqual(safety.safetyTabs('manager').map((t) => t.id), ['flags', 'keywords', 'people', 'settings']);
  assert.deepEqual(safety.safetyTabs('lead').map((t) => t.id), ['flags', 'keywords', 'people', 'settings', 'log']);
});

test('the safety page refuses people without a role', () => {
  state.safetyRole = null;
  const ctx = makeCtx(fakeApi([]));
  safety.renderSafety(ctx);
  assert.match(ctx.main.textContent, /You don't have access to this page\./);
  assert.equal(ctx.api.calls.length, 0);
  assert.equal(ctx.chrome[0].section, 'safety');
});

test('reviewers see flags, change a status and the card leaves the open list', async () => {
  state.safetyRole = 'reviewer';
  state.safetyHelpers = false;
  state.safetyOpen = 1;
  window.history.replaceState(null, '', '/safety');
  let flags = [rawFlag()];
  const api = fakeApi([
    ['GET', /^\/api\/safety\/flags\?/, () => ({ flags, next: null, counts: { open: flags.length, reviewed: 0, false_positive: 0, action_taken: 0 }, servers: [{ id: 's', name: 'Server', count: 1 }], bot: { at: Date.now(), dm: { ok: true } }, can_review: true })],
    ['PATCH', /^\/api\/safety\/flags\//, (path, body) => ({ flag: { ...rawFlag(), status: body.status, review: { name: 'Me', at: Date.now() } } })],
  ]);
  const ctx = makeCtx(api);
  safety.renderSafety(ctx);
  await flush();
  const tabs = els(ctx.main, 'button').filter((b) => b.getAttribute('role') === 'tab').map((b) => b.textContent.replace(/\d+$/, ''));
  assert.deepEqual(tabs, ['Flags', 'Keywords', 'People']);
  assert.equal(ctx.main.querySelectorAll('.safety-flag').length, 1);
  assert.match(ctx.main.textContent, /Swearing is never flagged/);
  assert.equal(ctx.main.querySelector('.safety-banner .notice'), null);
  byLabel(ctx.main, 'Reviewed').click();
  await flush();
  const patch = api.calls.find((c) => c[0] === 'PATCH');
  assert.deepEqual(patch[2], { status: 'reviewed' });
  assert.equal(ctx.main.querySelectorAll('.safety-flag').length, 0);
  assert.match(ctx.main.textContent, /No open flags/);
  assert.equal(state.safetyOpen, 0);
  ctx.abort();
});

test('?flag= opens that flag on top and the page lists the owner-only tabs', async () => {
  state.safetyRole = 'owner';
  state.safetyHelpers = true;
  window.history.replaceState(null, '', `/safety?flag=${FLAG_ID}`);
  const api = fakeApi([
    ['GET', /^\/api\/safety\/flags\?/, () => ({ flags: [], next: null, counts: {}, servers: [], bot: null, can_review: true })],
    ['GET', new RegExp(`^/api/safety/flags/${FLAG_ID}$`), () => ({ flag: rawFlag(), can_review: true })],
  ]);
  const ctx = makeCtx(api);
  safety.renderSafety(ctx);
  await flush();
  assert.match(ctx.main.textContent, /The flag you opened/);
  assert.equal(ctx.main.querySelectorAll('.safety-flag').length, 1);
  assert.match(ctx.main.textContent, /hasn't checked in with this page yet/);
  assert.match(ctx.main.textContent, /Helper activity/);
  const tabs = els(ctx.main, 'button').filter((b) => b.getAttribute('role') === 'tab').map((b) => b.textContent.replace(/\d+$/, ''));
  assert.deepEqual(tabs, ['Flags', 'Keywords', 'People', 'Settings', 'Access log']);
  byLabel(ctx.main, 'Show all flags').click();
  assert.equal(window.location.search, '');
  ctx.abort();
});

test('the keywords tab adds keywords and offers the swear override only when allowed', async () => {
  state.safetyRole = 'lead';
  window.history.replaceState(null, '', '/safety?tab=keywords');
  const base = {
    keywords: [
      { id: 'seed:sexual:1', cat: 'sexual', kind: 'term', text: 'coomer', mode: 'word', level: 'normal', unless: [], plural: true, enabled: true, seed: true, added_name: 'YapOS', created: 1 },
      { id: 'kw1', cat: 'custom', kind: 'phrase', text: '<b>plim too</b>', mode: 'word', level: 'low', unless: ['menu'], plural: true, enabled: false, seed: false, added_name: 'Shizu', created: 2 },
    ],
    max: 500, regex_max: 50, chars: 60, regex_chars: 120, can_edit: true, can_regex: false, can_force: true,
  };
  let swearTries = 0;
  const api = fakeApi([
    ['GET', /^\/api\/safety\/keywords$/, () => base],
    ['POST', /^\/api\/safety\/keywords$/, (path, body) => {
      if (body.text === 'bitch' && !body.force) {
        swearTries += 1;
        throw new ApiError('Swearing is allowed on YapOS. That word is a swear, not a slur or sexual term.', { status: 409, code: 'http_409', data: { error: 'is_swear', can_force: true } });
      }
      return { ...base, keywords: [...base.keywords, { id: 'kw2', cat: body.cat, kind: body.kind, text: body.text, mode: body.mode, level: body.level, unless: body.unless, plural: body.plural, enabled: true, added_name: 'Shizu', created: 3 }], added: 'kw2' };
    }],
    ['POST', /^\/api\/safety\/keywords\/test$/, () => ({ matches: [{ cat: 'sexual', level: 'normal', term: 'coomer', start: 4, end: 10 }] })],
  ]);
  const ctx = makeCtx(api);
  safety.renderSafety(ctx);
  await flush();
  const text = ctx.main.textContent;
  assert.match(text, /Slurs/);
  assert.match(text, /Sexual/);
  assert.match(text, /Custom/);
  assert.match(text, /<b>plim too<\/b>/);
  assert.equal(els(ctx.main, 'b').length, 0);
  const unless = els(ctx.main, 'span').find((s) => /Unless: menu/.test(s.textContent) && String(s.className).includes('safety-unless'));
  assert.ok(unless && String(unless.className).includes('is-veiled'), 'unless words are blurred with the keyword, since they can spell out the term');
  assert.match(text, /Unless: menu/);
  assert.match(text, /Phrase · plurals too · Low level · off/);
  assert.equal(text.includes('Patterns'), false);
  const form = ctx.main.querySelector('.safety-kw-form');
  const input = form.querySelector('.safety-kw-input').querySelector('input');
  type(input, 'bitch');
  fire(form, 'submit');
  await flush();
  assert.equal(swearTries, 1);
  assert.match(form.textContent, /Swearing is allowed on YapOS/);
  const force = byLabel(form, 'Allow this swear anyway');
  assert.equal(force.hidden, false);
  force.click();
  await flush();
  const forced = api.calls.filter((c) => c[0] === 'POST' && c[1] === '/api/safety/keywords').pop();
  assert.equal(forced[2].force, true);
  assert.equal(forced[2].text, 'bitch');
  assert.match(ctx.main.textContent, /bitch/);
  const area = ctx.main.querySelector('.safety-tester').querySelector('textarea');
  type(area, 'the coomer thing');
  byLabel(ctx.main, 'Test').click();
  await flush();
  const out = ctx.main.querySelector('.safety-test-out');
  assert.equal(els(out, 'mark')[0].textContent, 'coomer');
  assert.match(out.textContent, /Would be flagged: coomer \(Sexual\)/);
  ctx.abort();
});

test('the keyword form hides the swear override for managers', async () => {
  const sent = [];
  const form = safety.keywordForm({ onSubmit: async (v) => {
    sent.push(v);
    throw new ApiError('Swearing is allowed on YapOS.', { status: 409, data: { error: 'is_swear', can_force: false } });
  } });
  document.body.replaceChildren(form.el);
  type(form.el.querySelector('.safety-kw-input').querySelector('input'), 'bitch');
  fire(form.el, 'submit');
  await flush();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { cat: 'custom', kind: 'term', text: 'bitch', mode: 'word', level: 'normal', unless: [], plural: true });
  assert.equal(byLabel(form.el, 'Allow this swear anyway').hidden, true);
  assert.deepEqual(safety.splitUnless(' Dinner, ,LUNCH '), ['dinner', 'lunch']);
});

test('a 403 from the API shows the no access message instead of a server error', async () => {
  state.safetyRole = 'viewer';
  window.history.replaceState(null, '', '/safety');
  const api = fakeApi([['GET', /^\/api\/safety\/flags\?/, () => { throw new ApiError("You don't have access to this page.", { status: 403, data: { error: 'no_access' } }); }]]);
  const ctx = makeCtx(api);
  safety.renderSafety(ctx);
  await flush();
  assert.match(ctx.main.textContent, /You don't have access to this page\./);
  assert.equal(/No access to this server/.test(ctx.main.textContent), false);
  ctx.abort();
});

const HELPERS = {
  hq: { id: '33333333-3333-4333-8333-333333333333', name: 'HQ', found: true },
  tz: 'America/New_York',
  tz_set: true,
  time: '09:00',
  inactive_days: 3,
  notify: [{ id: 'f1e42d68-12a0-43b0-956d-ed5b9f8fb9f2', name: 'Shizu' }],
  days: 7,
  range: ['2026-11-06', '2026-11-07', '2026-11-08', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12'],
  bot: null,
  presence_note: "Yapin' doesn't share online or offline status with bots, so this page uses messages and voice time instead.",
  helpers: [
    { id: 'cccccccc-0000-4000-8000-000000000001', name: '<b>Cee</b>', avatar: null, last_message_at: Date.now() - 3600000, last_voice_at: null, last_active_at: Date.now() - 3600000, days_since: 0, never_seen: false, inactive: false, totals: { messages: 12, voice_minutes: 30 }, daily: ['2026-11-06', '2026-11-07', '2026-11-08', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12'].map((day, i) => ({ day, messages: i, voice_minutes: i * 2 })), hours: Array.from({ length: 24 }, (_, i) => (i === 20 ? 9 : 0)) },
    { id: 'cccccccc-0000-4000-8000-000000000002', name: 'Dee', avatar: null, last_message_at: null, last_voice_at: null, last_active_at: null, days_since: null, never_seen: true, inactive: true, totals: { messages: 0, voice_minutes: 0 }, daily: [], hours: [] },
    { id: 'cccccccc-0000-4000-8000-000000000003', name: 'Eff', avatar: null, last_message_at: Date.now() - 5 * 86400000, last_voice_at: null, last_active_at: Date.now() - 5 * 86400000, days_since: 5, never_seen: false, inactive: true, totals: { messages: 1, voice_minutes: 0 }, daily: [], hours: [] },
  ],
};

test('the helpers page is only for the owner and Shizu', () => {
  state.safetyHelpers = false;
  const ctx = makeCtx(fakeApi([]));
  helpersPage.renderSafetyHelpers(ctx);
  assert.match(ctx.main.textContent, /You don't have access to this page\./);
  assert.equal(ctx.api.calls.length, 0);
});

test('the helpers page shows the presence note, a table with status pills and charts per helper', async () => {
  state.safetyHelpers = true;
  window.history.replaceState(null, '', '/safety/helpers');
  const api = fakeApi([
    ['GET', /^\/api\/safety\/helpers\?days=(7|30)$/, (path) => ({ ...HELPERS, days: path.endsWith('30') ? 30 : 7 })],
    ['GET', /^\/api\/servers$/, () => ({ servers: [{ id: '33333333-3333-4333-8333-333333333333', name: 'HQ' }] })],
    ['PATCH', /^\/api\/safety\/helpers\/settings$/, () => ({ ok: true })],
    ['POST', /^\/api\/safety\/helpers$/, () => ({ ok: true, added: true })],
  ]);
  const ctx = makeCtx(api);
  helpersPage.renderSafetyHelpers(ctx);
  await flush();
  const text = ctx.main.textContent;
  assert.match(text, /doesn't share online or offline status with bots/);
  assert.match(text, /<b>Cee<\/b>/);
  assert.equal(els(ctx.main, 'b').length, 0);
  assert.match(text, /Never seen/);
  assert.match(text, /Inactive 5 days/);
  assert.match(text, /Active/);
  assert.match(text, /Most active over the last 7 days: <b>Cee<\/b> with 12 messages and 30 voice minutes\./);
  const rows = ctx.main.querySelectorAll('.safety-helper-row');
  assert.equal(rows.length, 3);
  assert.equal(rows[0].dataset.id, 'cccccccc-0000-4000-8000-000000000001');
  const toggle = rows[0].querySelector('.safety-helper-name');
  toggle.click();
  const detail = ctx.main.querySelector('.safety-helper-detail');
  assert.ok(detail);
  const bars = detail.querySelectorAll('.pulse-bar-col');
  assert.equal(bars.length, 14);
  assert.equal(bars[6].style.props['--h'], '100%');
  const hours = detail.querySelectorAll('.safety-hour');
  assert.equal(hours.length, 24);
  assert.equal(hours[20].style.props['--h'], '100%');
  assert.match(detail.querySelector('.safety-hours').getAttribute('aria-label'), /Busiest around 8 PM/);
  const addForm = ctx.main.querySelector('.party-add');
  type(addForm.querySelector('input'), 'cccccccc-0000-4000-8000-000000000009');
  addForm.querySelectorAll('input')[1].checked = true;
  fire(addForm, 'submit');
  await flush();
  const post = api.calls.find((c) => c[0] === 'POST');
  assert.deepEqual(post[2], { user_id: 'cccccccc-0000-4000-8000-000000000009', also_reviewer: true });
  const settings = ctx.main.querySelector('.safety-settings');
  fire(settings, 'submit');
  await flush();
  const patch = api.calls.find((c) => c[0] === 'PATCH');
  assert.equal(patch[2].hq, '33333333-3333-4333-8333-333333333333');
  assert.equal(patch[2].tz, 'America/New_York');
  assert.equal(patch[2].time, '09:00');
  assert.equal(patch[2].inactive_days, 3);
  assert.equal(patch[2].hq_name, 'HQ');
  byLabel(ctx.main, '30 days').click();
  await flush();
  assert.ok(api.calls.some((c) => c[1] === '/api/safety/helpers?days=30'));
  assert.equal(window.location.search, '?days=30');
  ctx.abort();
});

test('helper page helpers handle days, hours, zones and sorting', () => {
  assert.equal(helpersPage.dayLabel('2026-11-03', true), 'Tue, Nov 3');
  assert.equal(helpersPage.dayLabel('nope'), 'nope');
  assert.equal(helpersPage.hourLabel(0), '12 AM');
  assert.equal(helpersPage.hourLabel(13), '1 PM');
  const zones = helpersPage.zoneList('Mars/Base');
  assert.equal(zones[0], 'Mars/Base');
  assert.ok(zones.includes('UTC'));
  const view = helpersPage.readHelpers(HELPERS);
  assert.deepEqual(helpersPage.sortHelpers(view.helpers).map((x) => x.name), ['<b>Cee</b>', 'Eff', 'Dee']);
  const totals = helpersPage.teamTotals(view);
  assert.deepEqual([totals.count, totals.inactive, totals.messages, totals.voice, totals.top.name], [3, 2, 13, 30, '<b>Cee</b>']);
  assert.equal(helpersPage.statusOf(view.helpers[1], 3).text, 'Never seen');
  assert.equal(helpersPage.readHelper(null), null);
  assert.equal(helpersPage.readHelpers(null).helpers.length, 0);
});

test('safety.css is plain ASCII with no comments or urls, and index.html loads it', () => {
  const css = readFileSync(new URL('../web/css/safety.css', import.meta.url), 'utf8');
  assert.deepEqual(Array.from(css).filter((ch) => ch.codePointAt(0) > 127), []);
  assert.equal(css.includes('/*'), false);
  assert.equal(/url\(/.test(css), false);
  assert.match(css, /@media \(max-width: 719\.98px\)/);
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  assert.match(html, /<link rel="stylesheet" href="\/css\/safety\.css">/);
  const banned = new RegExp('\\b(' + ['Y2xhdWRl', 'YW50aHJvcGlj'].map((s) => Buffer.from(s, 'base64').toString()).join('|') + ')\\b', 'i');
  for (const f of ['../web/js/pages/safety.js', '../web/js/pages/safety-helpers.js', '../worker/safety.js', '../worker/safety-helpers.js', '../worker/safety-bot.js']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.equal(banned.test(src), false, f);
    assert.equal(/\bAI\b/.test(src), false, f);
    assert.equal(src.includes('innerHTML'), false, f);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installDom, FakeEvent } from './dom-shim.js';
import { room } from './activity-kit.test.js';
import { GAMES, CATEGORIES, gameById } from '../web/activity/js/games/index.js';
import { VIEWS } from '../web/activity/js/views/index.js';
import { RESULT_GAMES, REPORT_GAMES, TEXT_REPORT_GAMES, DAILY_KINDS, dailyBody, sendDaily, configureAdmins, resetAdmins, DAILY_ENDPOINT } from '../web/activity/js/admin.js';
import { PARTY_GAMES as WORKER_GAMES } from '../worker/party-results.js';
import { LEADERBOARD_GAMES } from '../worker/party-leaderboard.js';
import { REPORT_GAMES as WORKER_REPORTS, TEXT_GAMES as WORKER_TEXTS } from '../worker/reports.js';
import { DEV_LEADERBOARD_GAMES } from '../dev.mjs';
import { PARTY_GAMES as SITE_GAMES } from '../web/js/community-data.js';
import { HOLD_GAMES, visibleDrawings, hiddenIds } from '../web/activity/js/ui/modhold.js';
import { DAILY_NAMES, noteDaily, dailyPlay, finishDaily, myLine, configureDaily, resetDaily } from '../web/activity/js/ui/daily.js';
import { resultsModel } from '../web/activity/js/ui/results.js';
import { howToOf, howToBlock, DAILY_INTROS, HOWTO_TITLE } from '../web/activity/js/ui/lobby.js';
import { LIMITS } from '../worker/rate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dash = path.join(here, '..');
const activity = path.join(dash, 'web', 'activity');
const NEW = [
  ['haystack', 'Haystack', '🌾', 'quiz', '#e0b44c'],
  ['flags', 'Flag Spotter', '🗺️', 'quiz', '#38bdf8'],
  ['alibi', 'Midnight Alibi', '🕯️', 'party', '#b91c1c'],
  ['pitch', 'Frankenpitch', '📣', 'drawing', '#f472b6'],
];
const IDS = NEW.map((x) => x[0]);
const USER = { id: '00000001-aaaa-4bbb-8ccc-000000000001', name: 'Player 1', username: 'p1' };

function all(node, out = []) {
  for (const c of node.childNodes || []) {
    if (c.localName) out.push(c);
    all(c, out);
  }
  return out;
}

function text(node) {
  if (node.data !== undefined && !node.localName) return node.data;
  return (node.childNodes || []).map(text).join(' ');
}

function byKey(root, key) {
  return all(root).find((el) => el.dataset && el.dataset.key === key) || null;
}

function read(...parts) {
  return readFileSync(path.join(dash, ...parts), 'utf8');
}

test('the four new games close the game list with the right categories and views', () => {
  const ids = GAMES.map((g) => g.id);
  assert.deepEqual(ids.slice(0, 4), ['trivia', 'draw', 'chain', 'wyr']);
  assert.deepEqual(ids.slice(-4), IDS);
  assert.equal(new Set(ids).size, ids.length);
  const cats = new Set(CATEGORIES.map((c) => c.id));
  for (const [id, name, emoji, category] of NEW) {
    const g = gameById(id);
    assert.ok(g, id);
    assert.equal(g.name, name);
    assert.equal(g.emoji, emoji);
    assert.equal(g.category, category);
    assert.ok(cats.has(g.category));
    assert.equal(typeof VIEWS[id], 'function', id);
    assert.ok(typeof g.blurb === 'string' && g.blurb.length > 0 && g.blurb.length <= 120, id);
    assert.ok(Array.isArray(g.howTo) && g.howTo.length >= 3 && g.howTo.length <= 6, id);
    for (const step of g.howTo) assert.ok(typeof step === 'string' && step.length > 0 && step.length <= 110, `${id}: ${step}`);
  }
  assert.equal(gameById('alibi').minPlayers, 4);
  assert.equal(gameById('alibi').maxPlayers, 12);
  assert.equal(gameById('pitch').minPlayers, 3);
  assert.equal(gameById('pitch').maxPlayers, 12);
});

test('every list of Party games knows the new games', () => {
  for (const id of IDS) {
    assert.ok(RESULT_GAMES.includes(id), `RESULT_GAMES ${id}`);
    assert.ok(WORKER_GAMES.includes(id), `worker PARTY_GAMES ${id}`);
    assert.ok(LEADERBOARD_GAMES.includes(id), `LEADERBOARD_GAMES ${id}`);
    assert.ok(DEV_LEADERBOARD_GAMES.includes(id), `DEV_LEADERBOARD_GAMES ${id}`);
  }
  for (const [id, name, emoji] of NEW) assert.deepEqual({ ...SITE_GAMES[id] }, { name, emoji });
  const reports = read('web', 'js', 'pages', 'party-reports.js');
  for (const [id, name] of NEW) assert.ok(reports.includes(`  ${id}: '${name}',`), `party-reports names ${id}`);
  assert.ok(REPORT_GAMES.includes('pitch'));
  assert.ok(TEXT_REPORT_GAMES.includes('pitch'));
  assert.ok(WORKER_REPORTS.has('pitch'));
  assert.ok(WORKER_TEXTS.has('pitch'));
  assert.ok(HOLD_GAMES.includes('pitch'));
  for (const id of ['haystack', 'flags', 'alibi']) {
    assert.equal(REPORT_GAMES.includes(id), false, id);
    assert.equal(HOLD_GAMES.includes(id), false, id);
  }
});

test('each new game gets its own glow color and a lazily loaded stylesheet', () => {
  const fx = read('web', 'activity', 'css', 'fx.css');
  for (const [id, , , , color] of NEW) assert.ok(fx.includes(`[data-game="${id}"] { --fx-b: ${color}; }`), id);
  const html = read('web', 'activity', 'index.html');
  const perf = read('test', 'activity-perf-budget.test.js');
  for (const id of IDS) {
    const sheet = `${id}.css`;
    assert.equal(html.includes(sheet), false, `${sheet} stays out of the first load`);
    assert.ok(perf.includes(`'${sheet}': { cap:`), `${sheet} has a lazy cap`);
    assert.ok(existsSync(path.join(activity, 'css', sheet)), `${sheet} exists`);
    assert.ok(read('web', 'activity', 'js', 'views', `${id}.js`).includes(`/activity/css/${sheet}`), `views/${id}.js loads ${sheet}`);
  }
});

test('the activity starts Haystack rarity lookups next to the song list', () => {
  const main = read('web', 'activity', 'js', 'main.js');
  assert.ok(main.includes("import { configureRare } from './games/haystack-rare.js';"));
  assert.ok(main.includes('configureRare({ win });'));
});

test('the flag credits name flag-icons and carry its MIT license', () => {
  const credits = read('web', 'activity', 'data', 'flags-credits.txt');
  assert.match(credits, /flag-icons/);
  assert.match(credits, /MIT License/);
  assert.match(credits, /Copyright \(c\) 2013 Panayiotis Lipiridis/);
  assert.match(credits, /Permission is hereby granted, free of charge/);
  assert.equal(/https?:\/\//.test(credits), false);
});

test('the schema adds the Haystack tables without touching anything else', () => {
  const schema = read('schema.sql');
  assert.match(schema, /CREATE TABLE IF NOT EXISTS party_haystack_counts \(/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS party_haystack_plays \(/);
  assert.equal(/DROP\s+TABLE|ALTER\s+TABLE\s+\w+\s+DROP/i.test(schema), false);
  assert.equal(LIMITS.haystack, 120);
  assert.equal(LIMITS.haystackPost, 20);
  assert.equal(LIMITS.haystackPrompt, 3);
  assert.equal(LIMITS.haystackAll, 600);
  const api = read('worker', 'api.js');
  assert.ok(api.includes("if (segs[2] === 'haystack') return haystackRoute(request, env, segs, url, t);"));
});

test('How to play steps are cleaned and rendered as a collapsible list', () => {
  installDom({ url: 'https://yapos.dev/activity/' });
  assert.equal(howToOf({}), null);
  assert.equal(howToOf({ howTo: 'nope' }), null);
  assert.deepEqual(howToOf({ howTo: ['One', 3, '', 'Two', 'c', 'd', 'e', 'f', 'g'] }), ['One', 'Two', 'c', 'd', 'e', 'f']);
  assert.equal(howToBlock(null), null);
  let seen = null;
  const el = howToBlock(['First step', 'Second step'], { open: true, onToggle: (on) => { seen = on; } });
  assert.equal(el.localName, 'details');
  assert.equal(el.dataset.key, 'howto');
  assert.ok(el.hasAttribute('open'));
  assert.ok(el.classList.contains('lobby-howto'));
  const summary = all(el).find((n) => n.localName === 'summary');
  assert.equal(summary.textContent, HOWTO_TITLE);
  assert.deepEqual(all(el).filter((n) => n.localName === 'li').map((n) => n.textContent), ['First step', 'Second step']);
  el.open = false;
  el.dispatchEvent(new FakeEvent('toggle'));
  assert.equal(seen, false);
  assert.equal(howToBlock(['x']).hasAttribute('open'), false);
});

test('the lobby shows How to play for games that have steps and nothing for games without', async () => {
  installDom({ url: 'https://yapos.dev/activity/' });
  const r = room(1, { join: false });
  await r.clock.advance(500);
  const host = r.engines[0];
  const { createLobby } = await import('../web/activity/js/ui/lobby.js');
  const store = { data: new Map([['yapos.party.tab', 'all']]), getItem(k) { return this.data.has(k) ? this.data.get(k) : null; }, setItem(k, v) { this.data.set(k, String(v)); } };
  const lobby = createLobby({ engine: host, toast() {}, sfx: { play() {} }, store });
  document.body.append(lobby.el);
  lobby.update(host.snapshot());
  for (const id of ['trivia', ...IDS]) {
    byKey(lobby.el, `pick-${id}`).click();
    await r.clock.advance(200);
    lobby.update(host.snapshot());
    const box = byKey(lobby.el, 'howto');
    const g = gameById(id);
    if (!Array.isArray(g.howTo)) {
      assert.equal(box, null, `${id} has no How to play`);
      continue;
    }
    assert.ok(box, `${id} shows How to play`);
    assert.match(text(box), /How to play/);
    assert.deepEqual(all(box).filter((n) => n.localName === 'li').map((n) => n.textContent), g.howTo.slice(0, 6));
  }
  lobby.destroy();
});

test('the Haystack daily uses one try with its own intro, name and answer list', async () => {
  assert.ok(DAILY_KINDS.includes('haystack'));
  assert.equal(DAILY_NAMES.haystack, 'Haystack');
  assert.match(DAILY_INTROS.haystack, /one try/);
  const daily = gameById('haystack').settings.find((s) => s.id === 'daily');
  assert.equal(daily.type, 'toggle');
  assert.equal(daily.daily, 'haystack');
  const body = dailyBody({ date: '2026-11-12', kind: 'haystack', user: USER, answers: ['  Apple ', 3, 'x'.repeat(40), ...Array(20).fill('kiwi')], ms: 1234.4 });
  assert.equal(body.kind, 'haystack');
  assert.equal(body.answers.length, 15);
  assert.equal(body.answers[0], 'Apple');
  assert.equal(body.answers[1], '');
  assert.equal(body.answers[2], 'x'.repeat(32));
  assert.equal(body.ms, 1234);
  assert.equal(dailyBody({ date: '2026-11-12', kind: 'haystack', user: USER, answers: ['', '  '] }), null);
  const replies = [
    { ok: true, status: 200, json: async () => ({ score: 640, best: 640, rank: 2, streak: 3, shards: 5 }) },
    { ok: false, status: 409, json: async () => ({ error: 'already_played', message: 'x', best: 640 }) },
    { ok: false, status: 409, json: async () => ({ error: 'old_puzzle', date: '2026-11-13' }) },
  ];
  configureAdmins({ fetch: async () => replies.shift(), refreshMs: 0, win: null });
  try {
    assert.deepEqual(await sendDaily({ date: '2026-11-12', kind: 'haystack', user: USER, answers: ['apple'], ms: 10 }), { score: 640, best: 640, rank: 2, streak: 3, shards: 5 });
    assert.deepEqual(await sendDaily({ date: '2026-11-12', kind: 'haystack', user: USER, answers: ['apple'], ms: 10 }), { score: 640, best: 640, rank: null, streak: null, already: true });
    assert.equal(await sendDaily({ date: '2026-11-12', kind: 'haystack', user: USER, answers: ['apple'], ms: 10 }), null);
  } finally {
    resetAdmins();
  }
  resetDaily();
  configureDaily({ post: async () => ({ score: 300, best: 300, rank: null, streak: null, already: true }) });
  try {
    const answers = Array.from({ length: 20 }, (_, i) => `a${i}`);
    const p = noteDaily('haystack', '2026-11-12', { user: USER, answers, ms: 5 });
    assert.equal(p.answers.length, 15);
    await finishDaily('haystack', '2026-11-12');
    const line = myLine(dailyPlay('haystack', '2026-11-12'));
    assert.equal(line.text, "You already played today's Haystack. Your score: 300. New prompts tomorrow!");
    assert.equal(noteDaily('scramble', '2026-11-12', { user: USER, answers }).answers.length, 5);
  } finally {
    resetDaily();
  }
});

test('the results screen shows the daily box after a daily Haystack game', () => {
  const snap = (game, daily) => ({
    room: { phase: 'results', game, round: 1, last: { game, daily, winners: [], at: 1 } },
    players: [],
    isHost: true,
    hostName: 'Host',
    meJoined: true,
  });
  assert.deepEqual(resultsModel(snap('haystack', '2026-11-12'), GAMES).daily, { kind: 'haystack', date: '2026-11-12' });
  assert.deepEqual(resultsModel(snap('hive', '2026-11-12'), GAMES).daily, { kind: 'hive', date: '2026-11-12' });
  assert.equal(resultsModel(snap('flags', '2026-11-12'), GAMES).daily, null);
  assert.equal(resultsModel(snap('haystack', undefined), GAMES).daily, null);
});

test('the mod tray reads Frankenpitch drawings through the game itself', () => {
  const pitch = gameById('pitch');
  assert.equal(typeof pitch.drawingsOf, 'function');
  assert.equal(typeof pitch.hiddenDrawings, 'function');
  const empty = { room: { game: 'pitch', phase: 'game', round: 1 }, state: {} };
  assert.deepEqual(visibleDrawings(empty), []);
  assert.equal(hiddenIds(empty).size, 0);
  const d = Object.getOwnPropertyDescriptor(pitch, 'drawingsOf');
  const hd = Object.getOwnPropertyDescriptor(pitch, 'hiddenDrawings');
  if (Object.isFrozen(pitch) || !d || !d.writable || !hd || !hd.writable) return;
  const keep = { drawingsOf: pitch.drawingsOf, hiddenDrawings: pitch.hiddenDrawings };
  try {
    pitch.drawingsOf = () => [{ d: 'fp.1.1.0', drawer: 2, ink: ['abcdefg', 7, ''], word: 'Toaster' }, { d: 'fp.1.1.1', drawer: 0, ink: [] }, null, { d: 5, ink: ['abcdefg'] }];
    pitch.hiddenDrawings = () => ['fp.1.1.3', 9, ''];
    assert.deepEqual(visibleDrawings(empty), [{ d: 'fp.1.1.0', drawer: 2, ink: ['abcdefg'] }]);
    assert.deepEqual([...hiddenIds(empty)], ['fp.1.1.3']);
    pitch.drawingsOf = () => {
      throw new Error('boom');
    };
    assert.deepEqual(visibleDrawings(empty), []);
  } finally {
    pitch.drawingsOf = keep.drawingsOf;
    pitch.hiddenDrawings = keep.hiddenDrawings;
  }
});

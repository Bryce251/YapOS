import test from 'node:test';
import assert from 'node:assert/strict';
import { room, seeded } from './activity-kit.test.js';
import { installDom } from './dom-shim.js';
import pitch, {
  KEY,
  INK_PREFIX,
  TXT_PREFIX,
  MAX_SEATS,
  LATE_SEATS,
  NAME_MAX,
  SLOGAN_MAX,
  GRACE_MS,
  SETTLE_MS,
  PREP_MS,
  VOTE_MS,
  REVEAL_MS,
  LOST_MS,
  VOTE_POINTS,
  ROYALTY_POINTS,
  BEST_BONUS,
  FULL_BONUS,
  HOUSE_SKETCH,
  inkKey,
  textKeyOf,
  txtKey,
  seatInk,
  drawingId,
  textRef,
  derange,
  dealPieces,
  deal,
  dealSparks,
  readTexts,
  entryText,
  tally,
  houseName,
  houseSlogan,
} from '../web/activity/js/games/pitch.js';
import { createPitchView, headline, footText, creditLine, pitchMoments } from '../web/activity/js/views/pitch.js';
import { NAME_SPARKS, SKETCH_SPARKS, SLOGAN_SPARKS, HOUSE_NAMES, HOUSE_SLOGANS, HOUSE_SKETCH_LABEL, CROWD_LINES, WIN_LINES } from '../web/activity/data/pitch.js';
import { encodeParts, fitSeat, seatBudget, SEAT_POOL } from '../web/activity/js/games/ink.js';
import { unseal } from '../web/activity/js/games/hottakes.js';
import { DRAWING_RE, TEXT_REF_RE } from '../web/activity/js/engine.js';
import { jsonBytes, MAX_VALUE_BYTES, stateBytes, MAX_STATE_BYTES } from '../web/activity/js/limits.js';
import { readFileSync } from 'node:fs';

const BANNED = [new RegExp('\\b(' + ['dmbvef', 'bouispqjd'].map((w) => [...w].map((c) => String.fromCharCode(c.charCodeAt(0) - 1)).join('')).join('|') + ')\\b', 'i'), /\bAI\b/, /\bgenerated\b/i, /\b(colour|favourite|centre|theatre|grey|organise|realise)\b/i, /\b(jackbox|quiplash|drawful)\b/i];
const CALL_MAX = 64 * 1024;

function st(r) {
  return r.hub.state[KEY];
}

function bySlot(r, slot) {
  return r.engines.find((e) => e.snapshot().meSlot === slot);
}

function ink(k, seed = 1) {
  return { k, s: encodeParts({ c: 1 + (seed % 5), z: 1, pts: [[10 + seed, 10], [40 + seed, 30], [80, 60 + seed]] }) };
}

function hugeStrokes(seed, count = 400) {
  const out = [];
  for (let i = 0; i < count; i += 1) out.push({ c: 1 + ((i + seed) % 11), z: i % 4, pts: Array.from({ length: 40 }, (_, j) => [(i * 7 + j * 13 + seed * 31) % 470, (i * 11 + j * 29 + seed * 17) % 350]) });
  return out;
}

function hugeInk(k, seed, budget, count = 400) {
  return fitSeat(hugeStrokes(seed, count), k, 0, budget).pieces.map((x) => ({ k, g: 2, s: x }));
}

async function startGame(n = 4, settings = {}, opts = {}) {
  const r = room(n, { games: [pitch], ...opts });
  await r.clock.advance(500);
  const host = r.engines[0];
  assert.equal(host.lobby.pick('pitch'), true);
  for (const [k, v] of Object.entries(settings)) assert.equal(host.lobby.setting(k, v), true, k);
  assert.equal(host.lobby.start().ok, true);
  await r.clock.advance(300);
  return r;
}

async function makeAll(r, { skip = [], long = false } = {}) {
  const s = st(r);
  for (const [seat, slot] of s.seats.entries()) {
    if (skip.includes(seat)) continue;
    const e = bySlot(r, slot);
    assert.equal(e.direct(inkKey(seat), ink(s.k, seat + 1)), true, `seat ${seat} can draw`);
    e.act({ type: 'name', r: s.r, t: long ? `Mega Thing ${seat} ${'X'.repeat(40)}` : `Gizmo ${seat}` });
    e.act({ type: 'slogan', r: s.r, t: long ? `Slogan ${seat} ${'Y'.repeat(80)}` : `Buy it ${seat}` });
  }
  await r.clock.advance(400);
}

async function finishMake(r) {
  const s = st(r);
  for (const slot of s.seats) {
    const e = bySlot(r, slot);
    if (e) e.act({ type: 'done', r: s.r });
  }
  await r.clock.advance(SETTLE_MS + 600);
}

async function toVote(r) {
  for (let guard = 0; guard < 40 && st(r).phase !== 'vote'; guard += 1) {
    const s = st(r);
    if (s.phase === 'pitch') {
      const slot = s.seats[s.deck[s.at][0]];
      bySlot(r, slot).act({ type: 'end', r: s.r, at: s.at });
      await r.clock.advance(300);
    } else {
      await r.clock.advance(PREP_MS + 100);
    }
  }
  assert.equal(st(r).phase, 'vote');
}

function fits(r, label) {
  assert.deepEqual(r.hub.violations, [], label);
  let total = 0;
  for (const [k, v] of Object.entries(r.hub.state)) {
    const n = jsonBytes(v);
    total += n + k.length;
    assert.ok(n <= MAX_VALUE_BYTES, `${label}: ${k} is ${n} bytes`);
  }
  assert.ok(Object.keys(r.hub.state).length <= 256, label);
  assert.ok(total <= CALL_MAX, `${label}: ${total} bytes in the call`);
  assert.ok(stateBytes(r.hub.state) <= MAX_STATE_BYTES, label);
}

test('Frankenpitch is a drawing game for 3 to 12 players with rounds, making time and pitch time', () => {
  assert.equal(pitch.id, 'pitch');
  assert.match(pitch.id, /^[a-z]+$/);
  assert.equal(pitch.name, 'Frankenpitch');
  assert.equal(pitch.emoji, '📣');
  assert.equal(pitch.category, 'drawing');
  assert.equal(pitch.minPlayers, 3);
  assert.equal(pitch.maxPlayers, 12);
  assert.deepEqual(pitch.cards, ['swap', 'double']);
  assert.deepEqual(pitch.keys, [KEY]);
  assert.ok(pitch.prefixes.includes(INK_PREFIX) && pitch.prefixes.includes(TXT_PREFIX));
  assert.deepEqual(pitch.open, [INK_PREFIX]);
  const byId = Object.fromEntries(pitch.settings.map((s) => [s.id, s]));
  assert.deepEqual(byId.rounds.options.map((o) => o.value), [1, 2, 3]);
  assert.equal(byId.rounds.default, 1);
  assert.deepEqual(byId.make.options.map((o) => o.value), [60, 90, 120, 150, 180]);
  assert.equal(byId.make.default, 120);
  assert.equal(byId.make.label, 'Making time');
  assert.deepEqual(byId.pitch.options.map((o) => o.value), [30, 45, 60, 90]);
  assert.equal(byId.pitch.default, 45);
  for (const s of pitch.settings) assert.ok(s.options.some((o) => o.value === s.default), s.id);
  assert.ok(pitch.blurb.length <= 120);
  assert.ok(pitch.howTo.length >= 3 && pitch.howTo.length <= 6);
  for (const step of pitch.howTo) assert.ok(step.length <= 110, step);
  for (const re of BANNED) assert.doesNotMatch([pitch.name, pitch.blurb, ...pitch.howTo].join(' '), re);
  for (const fn of ['start', 'intent', 'deadline', 'resume', 'model', 'join', 'roster', 'admin', 'results', 'awards', 'highlights', 'drawings', 'drawingsOf', 'drawingOf', 'hiddenDrawings', 'texts', 'writer']) assert.equal(typeof pitch[fn], 'function', fn);
  assert.equal(pitch.model({ state: {}, players: [], meSlot: null }), null);
});

test('the sparks and house pieces are original, unique, short and clean', () => {
  assert.ok(NAME_SPARKS.length >= 50);
  assert.ok(SKETCH_SPARKS.length >= 50);
  assert.ok(SLOGAN_SPARKS.length >= 50);
  assert.ok(HOUSE_NAMES.length >= 12);
  assert.ok(HOUSE_SLOGANS.length >= 12);
  assert.ok(CROWD_LINES.length >= 8 && CROWD_LINES.every((l) => l.includes('{name}')));
  assert.ok(WIN_LINES.length >= 4 && WIN_LINES.every((l) => l.includes('{name}') && l.includes('{product}')));
  const all = [...NAME_SPARKS, ...SKETCH_SPARKS, ...SLOGAN_SPARKS, ...HOUSE_NAMES, ...HOUSE_SLOGANS, HOUSE_SKETCH_LABEL, ...CROWD_LINES, ...WIN_LINES];
  assert.equal(new Set(all.map((x) => x.toLowerCase())).size, all.length, 'every entry is unique');
  for (const x of all) {
    assert.equal(typeof x, 'string');
    assert.ok(x.length > 0 && x.length <= 80, x);
    for (const re of BANNED) assert.doesNotMatch(x, re, x);
    assert.doesNotMatch(x, /\b(blood|gore|kill|gun|knife)\b/i, x);
  }
  for (const x of HOUSE_NAMES) assert.ok(x.length <= NAME_MAX, x);
  for (const x of HOUSE_SLOGANS) assert.ok(x.length <= SLOGAN_MAX, x);
  const src = readFileSync(new URL('../web/activity/data/pitch.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\/\/|\/\*/);
});

test('every piece type is a derangement: nobody gets their own piece and every piece is used once', () => {
  for (let n = 2; n <= 12; n += 1) {
    for (let seed = 1; seed <= 60; seed += 1) {
      const random = seeded(seed * 31 + n);
      const p = derange(n, random);
      assert.deepEqual([...p].sort((a, b) => a - b), Array.from({ length: n }, (_, i) => i));
      assert.ok(p.every((x, i) => x !== i));
      const [pn, pd, ps] = dealPieces(n, random);
      for (const q of [pn, pd, ps]) {
        assert.deepEqual([...q].sort((a, b) => a - b), Array.from({ length: n }, (_, i) => i), `n=${n}`);
        assert.ok(q.every((x, i) => x !== i), `n=${n}`);
      }
      if (n >= 4) for (let i = 0; i < n; i += 1) assert.equal(new Set([pn[i], pd[i], ps[i]]).size, 3, `three makers for n=${n}`);
    }
  }
  assert.deepEqual(derange(1), [-1]);
});

test('the deal swaps blanks for house pieces and skips presenters who left', () => {
  const n = 5;
  const yes = Array(n).fill(true);
  const full = deal(n, { n: yes, d: yes, s: yes }, new Set([0, 1, 2, 3, 4]), seeded(3));
  assert.equal(full.length, n);
  assert.deepEqual(full.map((e) => e[0]).sort(), [0, 1, 2, 3, 4]);
  for (const j of [1, 2, 3]) assert.deepEqual(full.map((e) => e[j]).sort(), [0, 1, 2, 3, 4]);
  for (const e of full) assert.ok(e[1] !== e[0] && e[2] !== e[0] && e[3] !== e[0]);
  const none = Array(n).fill(false);
  const blank = deal(n, { n: none, d: none, s: none }, new Set([0, 2, 4]), seeded(4));
  assert.deepEqual(blank.map((e) => e[0]).sort(), [0, 2, 4]);
  for (const e of blank) {
    assert.ok(e[1] < 0 && e[3] < 0);
    assert.equal(e[2], HOUSE_SKETCH);
    assert.ok(HOUSE_NAMES.includes(houseName(e[1])));
    assert.ok(HOUSE_SLOGANS.includes(houseSlogan(e[3])));
  }
  assert.equal(new Set(blank.map((e) => e[1])).size, blank.length, 'house names do not repeat');
  const sp = dealSparks(12, seeded(5));
  for (let k = 0; k < 3; k += 1) assert.equal(new Set(sp.map((x) => x[k])).size, 12);
  assert.deepEqual(tally([[0], [1], [2]], { 1: 0, 2: 0, 3: 2, 4: 9 }), { v: [2, 0, 1], win: [0] });
  assert.deepEqual(tally([[0], [1]], { 1: 0, 2: 1 }).win, [0, 1]);
  assert.deepEqual(tally([[0], [1]], {}).win, []);
});

test('ids for reports match the engine formats', () => {
  assert.match(drawingId(999999999, 2, 11), DRAWING_RE);
  assert.equal(drawingId(5, 0, 3), 'fp.5.0.3');
  assert.match(textRef(999999999, 2, 11, 'n'), TEXT_REF_RE);
  assert.equal(textRef(5, 1, 2, 's'), 'fp.5.1.2.s');
  assert.ok(txtKey(65534, 11) >= 0 && txtKey(65534, 11) <= 0xffff);
  assert.notEqual(txtKey(100, 0), txtKey(100, 1));
});

test('a 3-player game: secret pieces, a mash-up for each presenter, votes and royalties', async () => {
  const r = await startGame(3, { pitch: 30 });
  let s = st(r);
  assert.equal(s.phase, 'make');
  assert.equal(s.seats.length, 3);
  assert.equal(s.b, seatBudget(5));
  assert.equal(s.sp.length, 3);
  await makeAll(r);
  s = st(r);
  for (const [seat] of s.seats.entries()) {
    const raw = JSON.stringify(r.hub.state[textKeyOf(seat)]);
    assert.doesNotMatch(raw, /Gizmo|Buy it/, 'texts are sealed in shared state');
    assert.equal(readTexts((k) => r.hub.state[k] ?? null, s, seat).n, `Gizmo ${seat}`);
  }
  const m0 = pitch.model(bySlot(r, s.seats[0]).snapshot());
  assert.equal(m0.myName, 'Gizmo 0');
  assert.equal(m0.mySlogan, 'Buy it 0');
  assert.equal(m0.making, true);
  assert.equal(pitch.drawingsOf(bySlot(r, s.seats[1]).snapshot()).length, 0, 'drawings stay hidden while making');
  assert.equal(pitch.texts({ get: (k) => r.hub.state[k] ?? null }).length, 0);
  await finishMake(r);
  s = st(r);
  assert.equal(s.phase, 'prep');
  assert.equal(s.deck.length, 3);
  for (const e of s.deck) for (const j of [1, 2, 3]) assert.ok(e[j] >= 0 && e[j] !== e[0]);
  const scores0 = r.engines[0].snapshot().scores.g;
  for (const slot of s.seats) assert.equal(scores0[slot], FULL_BONUS, 'all three pieces earn a bonus');
  const presenter = s.seats[s.deck[0][0]];
  const pm = pitch.model(bySlot(r, presenter).snapshot());
  assert.equal(pm.cur.mine, true);
  assert.equal(pm.cur.name, `Gizmo ${s.deck[0][1]}`);
  const other = s.seats.find((x) => x !== presenter);
  assert.equal(pitch.model(bySlot(r, other).snapshot()).cur.veiled, true, 'others wait for the pitch');
  bySlot(r, other).act({ type: 'end', r: s.r, at: 0 });
  await r.clock.advance(PREP_MS + 100);
  s = st(r);
  assert.equal(s.phase, 'pitch');
  assert.equal(s.at, 0);
  const om = pitch.model(bySlot(r, other).snapshot());
  assert.equal(om.cur.veiled, false);
  assert.equal(om.cur.slogan, `Buy it ${s.deck[0][3]}`);
  assert.equal(pitch.drawingsOf(bySlot(r, other).snapshot()).length, 1);
  assert.equal(pitch.drawingsOf(bySlot(r, other).snapshot())[0].d, drawingId(s.run, s.r, s.deck[0][2]));
  assert.equal(pitch.texts({ get: (k) => r.hub.state[k] ?? null }).length, 2);
  bySlot(r, other).act({ type: 'end', r: s.r, at: 0 });
  await r.clock.advance(300);
  assert.equal(st(r).phase, 'pitch', 'only the presenter can end the pitch');
  bySlot(r, presenter).act({ type: 'end', r: s.r, at: 0 });
  await r.clock.advance(300);
  assert.equal(st(r).phase, 'prep');
  assert.equal(st(r).at, 1);
  await r.clock.advance(PREP_MS + 100);
  await r.clock.advance(30000 + 100);
  assert.equal(st(r).at, 2);
  await toVote(r);
  s = st(r);
  const deck = s.deck;
  const ownIx = deck.findIndex((e) => s.seats[e[0]] === presenter);
  bySlot(r, presenter).act({ type: 'vote', r: s.r, d: ownIx });
  await r.clock.advance(300);
  assert.equal(st(r).voted.length, 0, 'no voting for your own pitch');
  const target = (ownIx + 1) % 3;
  const tp = s.seats[deck[target][0]];
  for (const slot of s.seats) {
    const d = s.seats[deck[target][0]] === slot ? (target + 1) % 3 : target;
    bySlot(r, slot).act({ type: 'vote', r: s.r, d });
  }
  await r.clock.advance(400);
  s = st(r);
  assert.equal(s.phase, 'reveal');
  assert.equal(s.res.v[target], 2);
  assert.deepEqual(s.res.win, [target]);
  const scores = r.engines[0].snapshot().scores.g;
  const expect = Object.fromEntries(s.seats.map((x) => [x, FULL_BONUS]));
  deck.forEach((e, i) => {
    const n = s.res.v[i];
    expect[s.seats[e[0]]] += n * VOTE_POINTS + (s.res.win.includes(i) ? BEST_BONUS : 0);
    for (const j of [1, 2, 3]) expect[s.seats[e[j]]] += n * ROYALTY_POINTS;
  });
  for (const x of s.seats) assert.equal(scores[x], expect[x], `slot ${x}`);
  assert.ok(scores[tp] >= FULL_BONUS + 2 * VOTE_POINTS + BEST_BONUS);
  const rm = pitch.model(bySlot(r, tp).snapshot());
  assert.equal(rm.decks[0].i, target, 'the gallery is sorted by votes');
  assert.equal(rm.decks[0].win, true);
  assert.match(creditLine(rm.decks[0]), /^Name by .+, sketch by .+, slogan by .+$/);
  assert.equal(pitch.texts({ get: (k) => r.hub.state[k] ?? null }).length, 6);
  assert.deepEqual(pitch.awards({ memory: {} }), []);
  await r.clock.advance(REVEAL_MS + 200);
  assert.equal(r.hub.state.room.phase, 'results');
  assert.equal(Object.keys(r.hub.state).filter((k) => k.startsWith(INK_PREFIX) || k.startsWith(TXT_PREFIX)).length, 0, 'pieces are cleared at the end');
  assert.deepEqual(r.hub.violations, []);
});

test('blank pieces become house pieces and the full-set bonus only goes to complete makers', async () => {
  const r = await startGame(4);
  const s = st(r);
  const e0 = bySlot(r, s.seats[0]);
  e0.act({ type: 'name', r: s.r, t: 'Only A Name' });
  await r.clock.advance(400);
  await finishMake(r);
  const after = st(r);
  assert.equal(after.phase, 'prep');
  const names = after.deck.filter((e) => e[1] >= 0);
  assert.equal(names.length, 1);
  assert.equal(names[0][1], 0);
  assert.ok(after.deck.every((e) => e[2] === HOUSE_SKETCH && e[3] < 0));
  const scores = r.engines[0].snapshot().scores.g;
  for (const slot of s.seats) assert.ok(!scores[slot], 'no full-set bonus');
  const t = entryText((k) => r.hub.state[k] ?? null, after, after.deck[0]);
  assert.ok(t.n && t.s);
});

test('names and slogans are cleaned, capped and only change while making', async () => {
  const r = await startGame(3);
  const s = st(r);
  const e = bySlot(r, s.seats[1]);
  e.act({ type: 'name', r: s.r, t: `  ${'N'.repeat(80)}  ` });
  e.act({ type: 'slogan', r: s.r, t: 'S'.repeat(200) });
  e.act({ type: 'name', r: s.r + 1, t: 'wrong round' });
  await r.clock.advance(400);
  const t = readTexts((k) => r.hub.state[k] ?? null, st(r), 1);
  assert.equal(t.n.length, NAME_MAX);
  assert.equal(t.s.length, SLOGAN_MAX);
  assert.ok(jsonBytes(r.hub.state[textKeyOf(1)]) <= 700);
  e.act({ type: 'reroll', r: s.r, kind: 'n' });
  await r.clock.advance(300);
  const sp1 = st(r).sp[1][0];
  assert.notEqual(sp1, s.sp[1][0]);
  e.act({ type: 'reroll', r: s.r, kind: 'n' });
  await r.clock.advance(300);
  assert.equal(st(r).sp[1][0], sp1, 'one reroll per kind');
  e.act({ type: 'reroll', r: s.r, kind: 's' });
  await r.clock.advance(300);
  assert.notEqual(st(r).sp[1][2], s.sp[1][2]);
  const m = pitch.model(e.snapshot());
  assert.deepEqual(m.rerolls, { n: false, d: true, s: false });
});

test('writer rules: only your own seat, only while making, only within the budget', async () => {
  const r = await startGame(4, {}, { join: true });
  const s = st(r);
  const a = bySlot(r, s.seats[0]);
  const b = bySlot(r, s.seats[1]);
  assert.equal(a.direct(inkKey(0), ink(s.k)), true);
  assert.equal(b.direct(inkKey(0), ink(s.k, 3)), false, 'nobody draws on another seat');
  assert.equal(a.direct(inkKey(0), ink(s.k + 1)), false, 'stale nonce refused');
  const get = (k) => r.hub.state[k] ?? null;
  assert.equal(pitch.writer(get, inkKey(0), s.seats[0], ink(s.k)), true);
  assert.equal(pitch.writer(get, textKeyOf(0), s.seats[0], { r: 0, n: 'x', s: 'y' }), false, 'texts are host only');
  assert.equal(pitch.writer(get, inkKey(0), 99, ink(s.k)), false, 'a watcher cannot draw');
  const big = hugeInk(s.k, 1, s.b * 2, 1500);
  assert.ok(big.reduce((n, v) => n + jsonBytes(v), 0) > s.b);
  let room0 = true;
  for (let i = 0; i < big.length; i += 1) room0 = room0 && pitch.writer((k) => (k.startsWith(INK_PREFIX) ? big[Number(k.split('.')[3] || 0)] ?? null : get(k)), inkKey(0, i), s.seats[0], big[i]);
  assert.equal(room0, false, 'pages over the seat budget are refused');
  await makeAll(r);
  await finishMake(r);
  assert.equal(st(r).phase, 'prep');
  assert.equal(a.direct(inkKey(0), ink(s.k, 5)), false, 'no drawing after making time');
});

test('12 players with full-budget sketches and long texts stay inside every limit through the whole round', async () => {
  const r = await startGame(12, { make: 180, pitch: 30 });
  const s = st(r);
  assert.equal(s.seats.length, 12);
  assert.equal(s.b, seatBudget(12));
  assert.ok(s.b * s.seats.length <= SEAT_POOL);
  for (const [seat, slot] of s.seats.entries()) {
    const e = bySlot(r, slot);
    const values = hugeInk(s.k, seat + 1, s.b);
    values.forEach((v, i) => {
      assert.ok(jsonBytes(v) <= MAX_VALUE_BYTES);
      assert.equal(e.direct(inkKey(seat, i), v), true, `seat ${seat} part ${i}`);
    });
    e.act({ type: 'name', r: s.r, t: '🚀'.repeat(40) });
    e.act({ type: 'slogan', r: s.r, t: '🎉'.repeat(90) });
    await r.clock.advance(250);
  }
  await r.clock.advance(1500);
  fits(r, 'make');
  for (const [seat] of s.seats.entries()) {
    const page = seatInk(r.hub.state, seat, s.k);
    assert.ok(page.s.length > 0 && page.bytes <= s.b, `seat ${seat}`);
  }
  for (let i = 0; i < 12; i += 1) assert.ok(jsonBytes(r.hub.state[textKeyOf(i)]) <= 700, `text ${i}`);
  await finishMake(r);
  fits(r, 'prep');
  assert.equal(st(r).deck.length, 12);
  await toVote(r);
  fits(r, 'vote');
  const v = st(r);
  const m = pitch.model(r.engines[3].snapshot());
  assert.equal(m.decks.length, 12);
  assert.ok(m.decks.every((d) => d.ink.length > 0 && d.name.length > 0));
  for (const slot of v.seats) {
    const own = v.deck.findIndex((e) => v.seats[e[0]] === slot);
    bySlot(r, slot).act({ type: 'vote', r: v.r, d: (own + 1) % 12 });
  }
  await r.clock.advance(500);
  assert.equal(st(r).phase, 'reveal');
  fits(r, 'reveal');
  assert.ok(jsonBytes(st(r)) <= MAX_VALUE_BYTES);
  assert.equal(pitch.drawingsOf(r.engines[0].snapshot()).length, 12);
});

test('late joiners get a seat while there is room and time, otherwise they wait and can still vote', async () => {
  const r = await startGame(3, { make: 120 });
  const s = st(r);
  assert.equal(s.n0, 3);
  const e4 = r.add(4);
  await r.clock.advance(800);
  let now = st(r);
  assert.equal(now.seats.length, 4);
  assert.equal(now.sp.length, 4);
  const slot4 = e4.snapshot().meSlot;
  assert.equal(now.seats[3], slot4);
  assert.equal(pitch.model(e4.snapshot()).making, true);
  assert.equal(e4.direct(inkKey(3), ink(now.k, 4)), true);
  r.add(5);
  await r.clock.advance(800);
  assert.equal(st(r).seats.length, 3 + LATE_SEATS);
  const e6 = r.add(6);
  await r.clock.advance(800);
  now = st(r);
  assert.equal(now.seats.length, 3 + LATE_SEATS, 'the seat cap holds');
  assert.ok(now.wait.includes(e6.snapshot().meSlot));
  assert.equal(pitch.model(e6.snapshot()).waiting, true);
  assert.ok(now.b * now.seats.length <= SEAT_POOL);
  await makeAll(r);
  await finishMake(r);
  await toVote(r);
  const v = st(r);
  assert.ok(!v.deck.some((e) => v.seats[e[0]] === e6.snapshot().meSlot));
  e6.act({ type: 'vote', r: v.r, d: 0 });
  await r.clock.advance(300);
  assert.ok(st(r).voted.includes(e6.snapshot().meSlot), 'waiting players can vote');
});

test('joining late in the last 30 seconds waits for the next round', async () => {
  const r = await startGame(3, { make: 60, rounds: 2 });
  await r.clock.advance(35000);
  const e4 = r.add(4);
  await r.clock.advance(800);
  const s = st(r);
  assert.equal(s.seats.length, 3);
  assert.ok(s.wait.includes(e4.snapshot().meSlot));
});

test('a presenter who leaves is skipped and their pieces still count', async () => {
  const r = await startGame(5, { pitch: 30 });
  await makeAll(r);
  await finishMake(r);
  let s = st(r);
  const first = s.seats[s.deck[0][0]];
  const second = s.seats[s.deck[1][0]];
  const gone = bySlot(r, second);
  r.hub.leave(gone.snapshot().me);
  await r.clock.advance(800);
  await r.clock.advance(PREP_MS + 100);
  s = st(r);
  assert.equal(s.phase, 'pitch');
  assert.equal(s.seats[s.deck[s.at][0]], first);
  bySlot(r, first).act({ type: 'end', r: s.r, at: s.at });
  await r.clock.advance(300);
  s = st(r);
  assert.equal(s.at, 2, 'the missing presenter is skipped');
  const third = s.seats[s.deck[2][0]];
  r.hub.leave(bySlot(r, third).snapshot().me);
  await r.clock.advance(800);
  assert.equal(st(r).at, 3, 'leaving during prep skips too');
});

test('a mash-up whose presenter left before pitching cannot win votes', async () => {
  const r = await startGame(5, { pitch: 30 });
  await makeAll(r);
  await finishMake(r);
  let s = st(r);
  const second = s.seats[s.deck[1][0]];
  r.hub.leave(bySlot(r, second).snapshot().me);
  await r.clock.advance(800);
  await toVote(r);
  s = st(r);
  assert.deepEqual(s.skip, [1]);
  const voter = s.seats.find((x) => x !== second && x !== s.seats[s.deck[0][0]]);
  bySlot(r, voter).act({ type: 'vote', r: s.r, d: 1 });
  await r.clock.advance(300);
  assert.equal(st(r).voted.includes(voter), false, 'no votes for a pitch that never happened');
  const m = pitch.model(bySlot(r, voter).snapshot());
  assert.equal(m.decks.length, 4);
  assert.ok(m.decks.every((d) => d.i !== 1));
  assert.equal(m.voters, 4);
  assert.ok(pitch.drawingsOf(bySlot(r, voter).snapshot()).every((d) => d.d !== drawingId(s.run, s.r, s.deck[1][2])));
  for (const slot of s.seats) {
    if (slot === second) continue;
    const own = s.deck.findIndex((e) => s.seats[e[0]] === slot);
    bySlot(r, slot).act({ type: 'vote', r: s.r, d: own === 0 ? 2 : 0 });
  }
  await r.clock.advance(400);
  s = st(r);
  assert.equal(s.phase, 'reveal', 'everyone still here voted');
  assert.equal(s.res.v[1], 0);
  assert.ok(!s.res.win.includes(1));
  let royalty = 0;
  s.deck.forEach((e, i) => {
    for (const j of [1, 2, 3]) if (s.seats[e[j]] === second) royalty += s.res.v[i] * ROYALTY_POINTS;
  });
  assert.equal(s.gained[second] || 0, FULL_BONUS + royalty, 'the missing presenter earns only their piece points');
  assert.ok(pitch.model(bySlot(r, voter).snapshot()).decks.every((d) => d.i !== 1));
  assert.deepEqual(r.hub.violations, []);
});

test('dropping below 3 players ends the game gracefully', async () => {
  const r = await startGame(3);
  r.hub.leave(r.engines[2].snapshot().me);
  await r.clock.advance(1000);
  assert.equal(st(r).phase, 'lost');
  assert.equal(st(r).note, 'few');
  await r.clock.advance(LOST_MS + 500);
  assert.equal(r.hub.state.room.phase, 'results');
});

test('the host leaving mid-vote keeps every piece and restarts the vote', async () => {
  const r = await startGame(5, { pitch: 30 });
  await makeAll(r);
  await finishMake(r);
  await toVote(r);
  const s = st(r);
  const names = s.deck.map((e) => entryText((k) => r.hub.state[k] ?? null, s, e).n);
  r.engines[1].act({ type: 'vote', r: s.r, d: s.deck.findIndex((e) => s.seats[e[0]] !== r.engines[1].snapshot().meSlot) });
  await r.clock.advance(300);
  r.hub.leave(r.engines[0].snapshot().me);
  r.engines[0].destroy();
  await r.clock.advance(2000);
  const after = st(r);
  assert.equal(after.phase, 'vote');
  assert.equal(after.note, 'host');
  assert.deepEqual(after.voted, []);
  const m = pitch.model(r.engines[2].snapshot());
  assert.deepEqual(
    m.decks.map((d) => d.name),
    names,
  );
  assert.ok(m.decks.every((d) => d.ink.length > 0));
  for (const e of r.engines.slice(1)) {
    const slot = e.snapshot().meSlot;
    const d = after.deck.findIndex((x) => after.seats[x[0]] !== slot);
    e.act({ type: 'vote', r: after.r, d });
  }
  await r.clock.advance(600);
  assert.equal(st(r).phase, 'reveal');
});

test('the host leaving while making keeps the round going', async () => {
  const r = await startGame(4);
  await makeAll(r);
  r.hub.leave(r.engines[0].snapshot().me);
  r.engines[0].destroy();
  await r.clock.advance(2000);
  assert.equal(st(r).phase, 'make');
  for (const e of r.engines.slice(1)) e.act({ type: 'done', r: st(r).r });
  await r.clock.advance(SETTLE_MS + 800);
  assert.equal(st(r).phase, 'prep');
  assert.equal(st(r).deck.length, 3);
  assert.ok(st(r).deck.every((e) => e[1] >= 0 && e[2] >= 0 && e[3] >= 0), 'the old host pieces are still dealt');
});

test('reports: drawings, texts, and hiding a flagged sketch', async () => {
  const r = await startGame(5, { pitch: 30 });
  await makeAll(r);
  await finishMake(r);
  await r.clock.advance(PREP_MS + 100);
  let s = st(r);
  assert.equal(s.phase, 'pitch');
  const api = { get: (k) => r.hub.state[k] ?? null };
  const list = pitch.drawings(api);
  assert.equal(list.length, 1);
  const d = drawingId(s.run, s.r, s.deck[0][2]);
  assert.deepEqual(list[0], { d, drawer: s.seats[s.deck[0][2]] });
  const snap = r.engines[1].snapshot();
  const item = pitch.drawingOf(snap);
  assert.equal(item.d, d);
  assert.ok(item.ink.length > 0);
  assert.equal(item.word, `Gizmo ${s.deck[0][1]}`);
  const texts = pitch.texts(api);
  assert.deepEqual(
    texts.map((t) => t.context),
    ['Product name', 'Slogan'],
  );
  assert.equal(texts[0].r, textRef(s.run, s.r, s.deck[0][1], 'n'));
  assert.equal(texts[0].author, s.seats[s.deck[0][1]]);
  assert.equal(texts[1].text, `Buy it ${s.deck[0][3]}`);
  const viewers = r.engines.filter((e) => e.snapshot().meSlot !== item.drawer);
  for (const e of viewers) e.flag(d);
  await r.clock.advance(800);
  s = st(r);
  assert.ok(s.hid.includes(d));
  assert.equal(seatInk(r.hub.state, s.deck[0][2], s.k).s.length, 0, 'the ink is wiped');
  assert.deepEqual(pitch.hiddenDrawings(r.engines[1].snapshot()), [d]);
  assert.equal(pitch.drawingsOf(r.engines[1].snapshot()).length, 0);
  assert.equal(pitch.model(r.engines[1].snapshot()).cur.hidden, true);
});

test('host tools skip and add time', async () => {
  const r = await startGame(3);
  const s = st(r);
  const fake = {
    get: () => st(r),
    put() {},
    shift: (ends, ms) => ends + ms,
    setDeadline() {},
  };
  assert.equal(pitch.admin(fake, { type: 'time', ms: 15000 }), true);
  assert.equal(pitch.admin(fake, { type: 'bogus' }), false);
  assert.equal(s.phase, 'make');
});

test('text helpers and sound moments', () => {
  const p = { name: 'Ana', isMe: false };
  assert.match(headline({ phase: 'make', making: true, mineDone: false }), /three secret pieces/);
  assert.match(headline({ phase: 'make', making: false, waiting: true }), /vote on every pitch/);
  assert.equal(headline({ phase: 'prep', cur: { mine: false, presenter: p } }), 'Next up: Ana');
  assert.match(headline({ phase: 'prep', cur: { mine: true, presenter: p } }), /You're up next/);
  assert.match(footText({ phase: 'vote', voted: 1, voters: 3, decks: [] }), /1 of 3 investors voted/);
  assert.match(footText({ phase: 'reveal', gain: 125 }), /\+125/);
  assert.equal(creditLine({ makers: { n: { name: 'Ana', isMe: false }, d: { name: 'Leo', isMe: false }, s: { name: 'Kai', isMe: true } } }), 'Name by Ana, sketch by Leo, slogan by you');
  assert.equal(creditLine({ makers: { n: null, d: null, s: null } }), 'Name from the house, sketch missing, slogan from the house');
  const was = pitchMoments(null, { run: 1, r: 0, phase: 'make', at: 0, doneCount: 0, voted: 0, making: true }).now;
  assert.deepEqual(pitchMoments(was, { run: 1, r: 0, phase: 'make', at: 0, doneCount: 1, voted: 0, making: true }).cues, ['tap']);
  assert.deepEqual(pitchMoments(was, { run: 1, r: 0, phase: 'pitch', at: 0, doneCount: 0, voted: 0, cur: { mine: false } }).cues, ['start']);
  assert.deepEqual(pitchMoments(was, { run: 1, r: 0, phase: 'reveal', at: 3, voted: 0, decks: [{ mine: true, win: true }] }).cues, ['win']);
});

function all(root) {
  const out = [];
  const walk = (n) => {
    for (const c of n.children || []) {
      out.push(c);
      walk(c);
    }
  };
  walk(root);
  return out;
}

function byKey(root, key) {
  return all(root).find((el) => el.dataset && el.dataset.key === key) || null;
}

function textOf(root) {
  return all(root)
    .map((x) => x.textContent || '')
    .join(' ');
}

test('the view loads its own sheet, shows the make cards, the stage, the vote grid and the gallery', async () => {
  const { document } = installDom({ url: 'https://yapos.dev/activity/' });
  const r = await startGame(3, { pitch: 30 });
  const win = { document, setTimeout: r.clock.setTimeout, clearTimeout: r.clock.clearTimeout };
  const views = r.engines.map((engine) => {
    const v = createPitchView({ engine, fx: { confetti() {} }, toast() {}, win, cues: { play() {}, burst() {}, float() {} } });
    engine.on('change', (snap) => v.update(snap));
    v.update(engine.snapshot());
    return { v, engine };
  });
  const links = all(document.body).filter((x) => x.localName === 'link');
  assert.equal(links.length, 1, 'the sheet is added once');
  assert.equal(links[0].getAttribute('href'), '/activity/css/pitch.css');
  const src = readFileSync(new URL('../web/activity/js/views/pitch.js', import.meta.url), 'utf8');
  assert.ok(src.includes("'/activity/css/pitch.css'"));
  assert.doesNotMatch(src, /requestAnimationFrame|innerHTML/);
  const s = st(r);
  const first = views[0];
  const nameInput = byKey(first.v.el, 'fp-name');
  const sloganInput = byKey(first.v.el, 'fp-slogan');
  assert.ok(nameInput && sloganInput);
  assert.ok(byKey(first.v.el, 'fp-reroll-d'));
  assert.match(textOf(first.v.el), /💡/);
  nameInput.value = 'Sock Radar';
  sloganInput.value = 'Never lose a sock again';
  byKey(first.v.el, 'fp-done').click();
  await r.clock.advance(600);
  const mySeat = s.seats.indexOf(first.engine.snapshot().meSlot);
  assert.equal(readTexts((k) => r.hub.state[k] ?? null, st(r), mySeat).n, 'Sock Radar');
  assert.ok(st(r).done.includes(mySeat));
  first.v.update(first.engine.snapshot());
  assert.ok(byKey(first.v.el, 'fp-edit'));
  for (const x of views.slice(1)) {
    const slot = x.engine.snapshot().meSlot;
    const seat = s.seats.indexOf(slot);
    x.engine.direct(inkKey(seat), ink(s.k, seat + 2));
    x.engine.act({ type: 'done', r: s.r, n: `Thing ${seat}`, s: `Wow ${seat}` });
  }
  await r.clock.advance(SETTLE_MS + 800);
  assert.equal(st(r).phase, 'prep');
  for (const x of views) x.v.update(x.engine.snapshot());
  const pres = st(r).seats[st(r).deck[0][0]];
  const pv = views.find((x) => x.engine.snapshot().meSlot === pres);
  const ov = views.find((x) => x.engine.snapshot().meSlot !== pres);
  assert.ok(pv.v.el.querySelector('.fp-product'), 'the presenter sees the mash-up first');
  assert.equal(ov.v.el.querySelector('.fp-product'), null);
  assert.ok(ov.v.el.querySelector('.fp-veil'));
  await r.clock.advance(PREP_MS + 100);
  for (const x of views) x.v.update(x.engine.snapshot());
  assert.ok(ov.v.el.querySelector('.fp-product'));
  assert.ok(byKey(pv.v.el, 'fp-end'));
  assert.equal(byKey(ov.v.el, 'fp-end'), null);
  byKey(pv.v.el, 'fp-end').click();
  await r.clock.advance(300);
  assert.equal(st(r).at, 1);
  await toVote(r);
  for (const x of views) x.v.update(x.engine.snapshot());
  const voter = views[1];
  const vs = st(r);
  const target = vs.deck.findIndex((e) => vs.seats[e[0]] !== voter.engine.snapshot().meSlot);
  const own = vs.deck.findIndex((e) => vs.seats[e[0]] === voter.engine.snapshot().meSlot);
  assert.equal(byKey(voter.v.el, `fp-vote-${own}`).disabled, true);
  const btn = byKey(voter.v.el, `fp-vote-${target}`);
  assert.equal(btn.disabled, false);
  btn.click();
  await r.clock.advance(300);
  assert.ok(st(r).voted.includes(voter.engine.snapshot().meSlot));
  await r.clock.advance(VOTE_MS + 200);
  assert.equal(st(r).phase, 'reveal');
  for (const x of views) x.v.update(x.engine.snapshot());
  assert.ok(voter.v.el.querySelector('.fp-credit'));
  assert.match(textOf(voter.v.el), /Name by /);
  for (const x of views) for (const n of all(x.v.el)) assert.equal(n.hasAttribute && n.hasAttribute('style'), false);
  for (const x of views) x.v.destroy();
});

test('the lazy stylesheet is plain ASCII, small, comment free and has a phone layout', () => {
  const css = readFileSync(new URL('../web/activity/css/pitch.css', import.meta.url), 'utf8');
  assert.ok(Buffer.byteLength(css) <= 11000, `${Buffer.byteLength(css)} bytes`);
  assert.equal([...css].some((c) => c.codePointAt(0) > 127), false);
  assert.doesNotMatch(css, /\/\*|url\(|infinite|will-change|backdrop-filter/);
  assert.match(css, /@media \(max-width: 560px\)/);
  assert.match(css, /prefers-reduced-motion/);
  for (const f of ['../web/activity/js/games/pitch.js', '../web/activity/js/views/pitch.js', '../web/activity/data/pitch.js']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    for (const re of BANNED) assert.doesNotMatch(src, re, f);
  }
});

test('waiting players see no secret pieces while making', async () => {
  const r = await startGame(3);
  await makeAll(r);
  const e4 = r.add(4);
  await r.clock.advance(800);
  const m = pitch.model(e4.snapshot());
  assert.equal(m.myName, '');
  assert.equal(m.cur, null);
  assert.deepEqual(m.decks, []);
  const unsealed = Object.keys(r.hub.state)
    .filter((k) => k.startsWith(TXT_PREFIX))
    .map((k) => unseal(r.hub.state[k].n, 0));
  assert.ok(unsealed.every((x) => !/Gizmo/.test(x)));
});

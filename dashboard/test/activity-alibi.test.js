import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { room, seeded, person } from './activity-kit.test.js';
import { installDom } from './dom-shim.js';
import alibi, {
  KEY,
  DOSSIER,
  BRIEF_MS,
  CLUE_MS,
  VOTE_MS,
  REVEAL_MS,
  CATCH_POINTS,
  TEAM_POINTS,
  ESCAPE_POINTS,
  DODGE_POINTS,
  OBJECT_POINTS,
  CARD_MAX,
  CARD_PAD,
  padCard,
  cardKey,
  xKey,
  secretCulprit,
  secretCrime,
  secretQueue,
  openCard,
  tally,
  scoreCase,
  pickCulprit,
  chooseSetting,
  seatOrder,
} from '../web/activity/js/games/alibi.js';
import { makeCase, solve, checkCase, innocentsOf, describe, roomCount, layouts, SEEN, NOOBJ, NOROOM, HAS, LACKS, TIME, ROOM, NOTE, OBJ_COUNT } from '../web/activity/js/games/alibi-case.js';
import { createAlibiView, headline, bannerText, footText, alibiMoments } from '../web/activity/js/views/alibi.js';
import { SETTINGS, TRAITS, CLUE_TEXT, EVIDENCE_TEXT, CULPRIT_TEXT, settingById } from '../web/activity/data/alibi.js';
import { CODE_MAX, seal, unseal } from '../web/activity/js/games/hottakes.js';
import { configureAdmins, resetAdmins, refreshAdmins } from '../web/activity/js/admin.js';
import { jsonBytes, MAX_VALUE_BYTES, MAX_STATE_BYTES, MAX_KEYS, stateBytes } from '../web/activity/js/limits.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const activity = path.join(here, '..', 'web', 'activity');
const BANNED = [new RegExp('\\b(' + ['dmbvef', 'bouispqjd'].map((w) => [...w].map((c) => String.fromCharCode(c.charCodeAt(0) - 1)).join('')).join('|') + ')\\b', 'i'), /\bAI\b/, /\bgenerated\b/i];
const ORIGINAL = [/\bClue\b/, /\bCluedo\b/i, /\bMafia\b/i, /\bWerewolf\b/i, /\bcandlestick/i, /\blead pipe\b/i, /\bropes?\b/i, /\bwrench/i, /\brevolver/i, /\bdagger/i];
const CLASSIC_ROOMS = /\b(kitchen|ballroom|conservatory|billiard|library|study|lounge|dining room|hall|cellar)\b/i;
const TONE = [/\bblood/i, /\bgore\b/i, /\bstab/i, /\bshoot/i, /\bguns?\b/i, /\bknife\b/i, /\bknives\b/i, /\bkill/i, /\bsuicide/i, /\brape\b/i, /\bdrugs?\b/i];
const BRITISH = /\b(colour|favourite|centre|theatre|grey|organis|realis)/i;

function contentText() {
  const parts = [];
  for (const s of SETTINGS) {
    parts.push(s.name, s.intro, ...s.rooms, ...s.objects, ...s.times, ...s.scream);
    for (const v of s.victims) parts.push(v.n, v.title);
    for (const c of s.chars) parts.push(c.n, c.t);
  }
  for (const t of TRAITS) parts.push(t.tag, t.has, t.lacks);
  for (const list of Object.values(CLUE_TEXT)) parts.push(...list);
  for (const v of Object.values(EVIDENCE_TEXT)) parts.push(...(Array.isArray(v) ? v : [v]));
  parts.push(...Object.values(CULPRIT_TEXT), alibi.name, alibi.blurb, ...alibi.howTo);
  return parts;
}

function hostOf(r) {
  return r.engines.find((e) => e.isHost());
}

function st(r) {
  return r.hub.state[KEY];
}

function bySlot(r, slot) {
  return r.engines.find((e) => e.snapshot().meSlot === slot);
}

async function startAlibi(n = 4, settings = {}, seed = 11) {
  const r = room(n, { games: [alibi], seed });
  await r.clock.advance(500);
  const host = r.engines[0];
  assert.equal(host.lobby.pick('alibi'), true);
  for (const [k, v] of Object.entries(settings)) assert.equal(host.lobby.setting(k, v), true, k);
  assert.equal(host.lobby.start().ok, true);
  await r.clock.advance(300);
  return r;
}

async function startInnocentHost(n, settings, from = 1, lead = 1) {
  for (let seed = from; seed < from + 60; seed += 1) {
    const r = await startAlibi(n, settings, seed);
    if (!r.engines.slice(0, lead).some((e) => e.snapshot().meSlot === secretCulprit(st(r)))) return r;
    for (const e of r.engines) e.destroy();
  }
  throw new Error('no seed found');
}

async function allReady(r) {
  const s = st(r);
  for (const slot of s.in) {
    const e = bySlot(r, slot);
    if (e) e.act({ type: 'ready', r: s.r });
  }
  await r.clock.advance(400);
}

async function toVote(r) {
  let guard = 0;
  while (st(r).phase !== 'vote' && guard < 20) {
    const s = st(r);
    if (s.phase === 'brief') await r.clock.advance(BRIEF_MS + 100);
    else if (s.phase === 'talk') await allReady(r);
    else if (s.phase === 'clue') await r.clock.advance(CLUE_MS + 100);
    else break;
    guard += 1;
  }
  assert.equal(st(r).phase, 'vote');
  return st(r);
}

async function voteAll(r, choose) {
  const s = st(r);
  for (const slot of s.in) {
    const e = bySlot(r, slot);
    if (!e) continue;
    const v = choose(slot);
    if (v) e.act({ type: 'vote', r: s.r, ...v });
  }
  await r.clock.advance(500);
  return st(r);
}

function checkLimits(r) {
  for (const [k, v] of Object.entries(r.hub.state)) assert.ok(jsonBytes(v) <= MAX_VALUE_BYTES, `${k} is ${jsonBytes(v)} bytes`);
  assert.ok(stateBytes(r.hub.state) < MAX_STATE_BYTES, `state is ${stateBytes(r.hub.state)} bytes`);
  assert.ok(Object.keys(r.hub.state).length < MAX_KEYS);
  assert.deepEqual(r.hub.violations, []);
}

function points(r) {
  return hostOf(r).snapshot().scores.g;
}

test('the case content is original, cozy, varied and in American English', () => {
  assert.ok(SETTINGS.length >= 6);
  const ids = new Set();
  for (const s of SETTINGS) {
    assert.match(s.id, /^[a-z]+$/);
    assert.equal(ids.has(s.id), false, s.id);
    ids.add(s.id);
    assert.ok(s.name && s.emoji, s.id);
    assert.ok(s.intro.length <= 160, `${s.id} intro is ${s.intro.length}`);
    assert.ok(s.victims.length >= 3, s.id);
    assert.ok(s.rooms.length >= 8, s.id);
    assert.ok(s.chars.length >= 12, s.id);
    assert.ok(s.objects.length >= 8, s.id);
    assert.equal(s.times.length, 4, s.id);
    assert.ok(s.scream.length >= 2, s.id);
    for (const line of s.scream) assert.ok(line.includes('{victim}') && line.includes('{title}'), line);
    for (const list of [s.rooms, s.objects, s.chars.map((c) => c.n), s.victims.map((v) => v.n)]) assert.equal(new Set(list).size, list.length, s.id);
    for (const r of s.rooms) assert.equal(CLASSIC_ROOMS.test(r), false, r);
  }
  assert.ok(TRAITS.length >= 16);
  assert.equal(new Set(TRAITS.map((t) => t.id)).size, TRAITS.length);
  for (const text of contentText()) {
    for (const re of BANNED.concat(ORIGINAL, TONE)) assert.equal(re.test(text), false, `${re} in ${text}`);
    assert.equal(BRITISH.test(text), false, text);
  }
});

test('Midnight Alibi is a party game for 4 to 12 with a how to play, cards and valid settings', () => {
  assert.equal(alibi.id, 'alibi');
  assert.equal(alibi.name, 'Midnight Alibi');
  assert.equal(alibi.emoji, '🕯️');
  assert.equal(alibi.category, 'party');
  assert.equal(alibi.minPlayers, 4);
  assert.equal(alibi.maxPlayers, 12);
  assert.deepEqual(alibi.cards, ['double', 'peek']);
  assert.deepEqual(alibi.keys, [KEY]);
  assert.deepEqual(alibi.prefixes, [DOSSIER]);
  assert.equal(alibi.open, undefined, 'only the host writes');
  assert.ok(alibi.blurb.length <= 120, String(alibi.blurb.length));
  assert.ok(alibi.howTo.length >= 3 && alibi.howTo.length <= 6);
  for (const s of alibi.howTo) assert.ok(s.length <= 110, s);
  for (const s of alibi.settings) {
    assert.ok(s.options.some((o) => o.value === s.default), s.id);
    for (const o of s.options) assert.ok(typeof o.label === 'string' && o.label, s.id);
  }
  assert.deepEqual(alibi.settings.map((s) => s.id), ['rounds', 'talk', 'stages', 'setting']);
  assert.equal(alibi.settings.find((s) => s.id === 'setting').options.length, SETTINGS.length + 1);
  for (const hook of ['start', 'intent', 'deadline', 'admin', 'resume', 'join', 'roster', 'model', 'hint', 'awards', 'results']) assert.equal(typeof alibi[hook], 'function', hook);
  assert.equal(alibi.model({ state: {}, players: [], meSlot: null }), null);
  assert.deepEqual(alibi.results({ memory: {} }), { extra: {} });
});

test('room counts, layouts and the case generator are deterministic and well formed', () => {
  assert.equal(roomCount(4), 5);
  assert.equal(roomCount(8), 6);
  assert.equal(roomCount(12), 7);
  assert.ok(layouts(3, 3).includes(1));
  const a = makeCase({ setting: 'gala', slots: [0, 1, 2, 3, 4], random: seeded(9) });
  const b = makeCase({ setting: 'gala', slots: [0, 1, 2, 3, 4], random: seeded(9) });
  assert.deepEqual(a, b);
  assert.equal(a.rooms.length, 5);
  assert.equal(a.objs.length, OBJ_COUNT);
  assert.equal(new Set(Object.values(a.chars)).size, 5);
  assert.deepEqual(a.evidence.map((e) => e[0]), [TIME, ROOM, HAS]);
  assert.ok(a.crime.time >= 1 && a.crime.time <= 3);
  const forced = makeCase({ setting: settingById('space'), slots: [3, 5, 7, 9], random: seeded(2), culprit: 7 });
  assert.equal(forced.culprit, 7);
  assert.equal(forced.set, 'space');
  assert.equal(forced.cards[7].c, 'x');
});

test('every case is solvable but never by one player alone, over 300 seeds for 4 to 12 players', () => {
  for (let n = 4; n <= 12; n += 1) {
    let small = 0;
    let solo = 0;
    let soloTotal = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const slots = Array.from({ length: n }, (_, i) => i * 2 + 1);
      const c = makeCase({ setting: SETTINGS[seed % SETTINGS.length].id, slots, random: seeded(seed * 131 + n) });
      const inno = innocentsOf(c);
      assert.equal(inno.length, n - 1);
      const T = c.crime.time;
      assert.equal(c.tl[c.culprit][T], c.crime.room);
      for (const s of inno) {
        assert.notEqual(c.tl[s][T], c.crime.room, 'nobody else is at the scene');
        assert.notEqual(c.tl[s][T], c.cover, 'nobody can contradict the cover story');
      }
      assert.notEqual(c.cover, c.crime.room);
      const all = inno.flatMap((s) => c.cards[s].cl);
      const full = solve(c, all.concat(c.evidence));
      assert.ok(full.includes(c.culprit), `culprit is a candidate n=${n} seed=${seed}`);
      if (solve(c, all.concat(c.evidence.slice(0, 2))).length <= 3) small += 1;
      for (const s of inno) {
        const card = c.cards[s];
        assert.ok(card.cl.length >= 2 && card.cl.length <= 3, `n=${n} seed=${seed}`);
        for (const cl of card.cl) {
          assert.equal(cl[0] === SEEN && cl[1] === c.culprit && (cl[2] === c.crime.room || cl[3] === T), false, 'no innocent sees the culprit at the scene');
          assert.ok([SEEN, NOOBJ, NOROOM, HAS, LACKS].includes(cl[0]));
          if (cl[0] === NOOBJ) assert.notEqual(cl[1], c.crime.obj);
          if (cl[0] === NOROOM) assert.notEqual(cl[1], c.crime.room);
          if (cl[0] === HAS) assert.ok(c.traits[c.culprit].includes(cl[1]));
          if (cl[0] === LACKS) assert.equal(c.traits[c.culprit].includes(cl[1]), false);
          if (cl[0] === SEEN) assert.equal(c.tl[cl[1]][cl[3]], cl[2], 'sightings are true');
        }
        soloTotal += 1;
        const own = solve(c, card.cl.concat(c.evidence)).filter((x) => x !== s);
        assert.ok(own.includes(c.culprit));
        if (own.length >= 2) solo += 1;
        assert.ok(JSON.stringify(card).length <= CARD_MAX);
        assert.ok(seal(JSON.stringify(card), cardKey(40000, s)).length <= CODE_MAX);
      }
      const ccard = c.cards[c.culprit];
      assert.ok(JSON.stringify(ccard).length <= CARD_MAX);
      assert.deepEqual(ccard.cr, [c.crime.room, T, c.crime.obj]);
      if (ccard.fr !== null) assert.ok(c.lone.includes(ccard.fr));
      const noobj = new Set(all.filter((x) => x[0] === NOOBJ).map((x) => x[1]));
      assert.equal(noobj.size, OBJ_COUNT - 2, 'all objects but the real one and a decoy are ruled out');
      assert.ok(all.some((x) => x[0] === NOROOM));
      assert.equal(checkCase(c), 0);
    }
    assert.ok(small >= 285, `n=${n}: ${small} of 300 cases narrow to three or fewer`);
    assert.ok(solo / soloTotal >= 0.9, `n=${n}: ${solo} of ${soloTotal}`);
  }
});

test('clues and evidence read as plain sentences with every blank filled', () => {
  const c = makeCase({ setting: 'theater', slots: [0, 1, 2, 3, 4, 5], random: seeded(4) });
  const set = settingById('theater');
  const ctx = { set, rooms: c.rooms, objs: c.objs, vic: c.vic, who: (s) => `Guest ${s}` };
  const samples = [[SEEN, 2, 1, 2], [NOOBJ, 3], [NOROOM, 4], [HAS, 0], [LACKS, 5], [TIME, 2], [ROOM, 1], [NOTE, 3, NOOBJ, 1]];
  for (const cl of samples) {
    for (const pub of [false, true]) {
      const text = describe(cl, ctx, { pub });
      assert.ok(text.length > 10, JSON.stringify(cl));
      assert.equal(/[{}]/.test(text), false, text);
    }
  }
  assert.match(describe([SEEN, 2, 1, 2], ctx), /Guest 2/);
  assert.match(describe([NOTE, 3, NOOBJ, 1], ctx), /Guest 3/);
  assert.match(describe([ROOM, 1], ctx), new RegExp(set.rooms[c.rooms[1]]));
  assert.match(describe([HAS, 0], ctx), new RegExp(TRAITS[0].has));
});

test('scoring pays sharp voters, the team, object experts and a culprit who escapes', () => {
  assert.equal(tally({ 1: 2, 2: 2, 3: 1, 4: 1 }).top, null);
  assert.equal(tally({ 1: 2, 2: 2, 3: 1 }).top, 2);
  const players = [1, 2, 3, 4];
  assert.deepEqual(scoreCase({ players, culprit: 3, votes: { 1: 3, 2: 3, 4: 1, 3: 1 }, ow: { 1: 2, 2: 0, 3: 2 }, caught: true, obj: 2 }), {
    1: CATCH_POINTS + TEAM_POINTS + OBJECT_POINTS,
    2: CATCH_POINTS + TEAM_POINTS,
    4: TEAM_POINTS,
  });
  assert.deepEqual(scoreCase({ players, culprit: 3, votes: { 1: 3, 2: 4, 4: 1, 3: 1 }, ow: {}, caught: false, obj: 2 }), { 1: CATCH_POINTS, 3: ESCAPE_POINTS + DODGE_POINTS * 2 });
  assert.ok(ESCAPE_POINTS > CATCH_POINTS);
  assert.equal(pickCulprit([1, 2, 3], [1, 2], seeded(1)), 3);
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const past = [];
  for (let i = 0; i < 8; i += 1) {
    const c = pickCulprit([1, 2, 3, 4], past, seeded(i + 3));
    counts[c] += 1;
    past.push(c);
  }
  assert.deepEqual(counts, { 1: 2, 2: 2, 3: 2, 4: 2 });
  assert.equal(chooseSetting('pie', 'gala', seeded(1)), 'pie');
  for (let i = 0; i < 20; i += 1) assert.notEqual(chooseSetting('mix', 'gala', seeded(i)), 'gala');
});

test('a 4 player case: everyone reads a file, talks, votes and catches the culprit with the object bonus', async () => {
  const r = await startAlibi(4, { rounds: 1, talk: 60 });
  let s = st(r);
  assert.equal(s.phase, 'brief');
  assert.equal(s.in.length, 4);
  assert.equal(s.ev.length, 1);
  assert.equal(s.ev[0][0], TIME);
  const culprit = secretCulprit(s);
  const crime = secretCrime(s);
  assert.ok(s.in.includes(culprit));
  for (const e of r.engines) {
    const m = alibi.model(e.snapshot());
    const me = e.snapshot().meSlot;
    assert.equal(m.role, me === culprit ? 'culprit' : 'innocent');
    assert.ok(m.file);
    assert.equal(m.file.culprit, me === culprit);
    if (me === culprit) {
      assert.match(m.file.crime, /You did it/);
      assert.match(m.file.cover, /cover story/);
      assert.equal(m.file.clues.length, 0);
    } else {
      assert.ok(m.file.clues.length >= 2);
      assert.equal(m.file.crime, null);
    }
    assert.equal(m.file.timeline.length, 4);
    assert.equal(m.seats.length, 4);
  }
  await r.clock.advance(BRIEF_MS + 100);
  s = st(r);
  assert.equal(s.phase, 'talk');
  assert.equal(s.stage, 1);
  await allReady(r);
  s = st(r);
  assert.equal(s.phase, 'clue', 'everyone ready ends the talk early');
  assert.equal(s.ev.length, 2);
  assert.equal(s.ev[1][0], ROOM);
  assert.equal(s.ev[1][1], crime.room);
  await r.clock.advance(CLUE_MS + 100);
  s = st(r);
  assert.equal(s.phase, 'talk');
  assert.equal(s.stage, 2);
  await r.clock.advance(60000 + 100);
  s = st(r);
  assert.equal(s.phase, 'vote');
  const inno = s.in.filter((x) => x !== culprit);
  bySlot(r, inno[0]).act({ type: 'vote', r: s.r, target: inno[0] });
  bySlot(r, inno[0]).act({ type: 'vote', r: s.r, target: 99 });
  await r.clock.advance(300);
  assert.deepEqual(st(r).voted, []);
  s = await voteAll(r, (slot) => (slot === culprit ? { target: inno[0] } : { target: culprit, o: crime.obj }));
  assert.equal(s.phase, 'reveal');
  assert.equal(s.caught, true);
  assert.equal(s.culprit, culprit);
  assert.deepEqual(s.crime, [crime.room, crime.time, crime.obj]);
  for (const x of inno) assert.equal(s.gained[x], CATCH_POINTS + TEAM_POINTS + OBJECT_POINTS);
  assert.equal(s.gained[culprit], undefined);
  assert.equal(Object.keys(s.tls).length, 4);
  const pts = points(r);
  for (const x of inno) assert.equal(pts[x], CATCH_POINTS + TEAM_POINTS + OBJECT_POINTS);
  const m = alibi.model(bySlot(r, inno[1]).snapshot());
  assert.match(headline(m), /^Caught!/);
  assert.equal(m.reveal.caught, true);
  assert.equal(m.reveal.timelines.length, 4);
  assert.equal(m.reveal.objRight.length, 3);
  assert.match(headline(alibi.model(bySlot(r, culprit).snapshot())), /Busted/);
  await r.clock.advance(REVEAL_MS + 200);
  assert.equal(hostOf(r).snapshot().room.phase, 'results');
  const awards = alibi.awards({ memory: {} });
  assert.deepEqual(awards, []);
  checkLimits(r);
});

test('a tie lets the culprit escape, and an 8 player escape pays per wrong vote', async () => {
  let r = await startAlibi(4, { rounds: 1, talk: 60 }, 5);
  let s = await toVote(r);
  let culprit = secretCulprit(s);
  const [a, b, x] = s.in.filter((v) => v !== culprit);
  s = await voteAll(r, (slot) => ({ target: slot === a ? culprit : slot === b ? x : slot === culprit ? x : culprit }));
  assert.equal(s.phase, 'reveal');
  assert.equal(s.caught, false, 'a tie is an escape');
  assert.equal(s.gained[culprit], ESCAPE_POINTS + DODGE_POINTS);
  assert.equal(s.gained[a], CATCH_POINTS);
  assert.equal(s.gained[x], CATCH_POINTS);
  assert.match(headline(alibi.model(bySlot(r, a).snapshot())), /got away/);
  assert.match(headline(alibi.model(bySlot(r, culprit).snapshot())), /You got away/);
  r = await startAlibi(8, { rounds: 1, talk: 60, stages: 3 }, 7);
  s = st(r);
  assert.equal(s.stages, 3);
  s = await toVote(r);
  assert.equal(s.ev.length, 3, 'three evidence drops');
  assert.equal(s.ev[2][0], HAS);
  culprit = secretCulprit(s);
  const inno = s.in.filter((v) => v !== culprit);
  const fall = inno[0];
  s = await voteAll(r, (slot) => ({ target: slot === fall ? inno[1] : fall }));
  assert.equal(s.caught, false);
  assert.equal(s.gained[culprit], ESCAPE_POINTS + DODGE_POINTS * 7);
  assert.equal(Object.keys(s.gained).length, 1);
  checkLimits(r);
});

test('nothing secret shows up in plain text before the reveal, and each player only opens their own file', async () => {
  let differ = 0;
  for (const seed of [3, 8, 15, 21, 33]) {
    const r = await startAlibi(6, { rounds: 1, talk: 60 }, seed);
    const s0 = st(r);
    const set = settingById(s0.set);
    const culprit = secretCulprit(s0);
    if (s0.x !== culprit) differ += 1;
    const crime = secretCrime(s0);
    const names = r.engines.map((e) => e.snapshot().players.find((p) => p.isMe).name);
    const words = set.rooms.concat(set.objects, set.chars.map((c) => c.n), set.victims.map((v) => v.n), names);
    const check = () => {
      const s = st(r);
      assert.equal(s.culprit, null);
      assert.equal(s.crime, null);
      assert.equal(s.votes, null);
      assert.equal(s.tls, null);
      assert.equal((s.past || []).includes(culprit), false);
      const text = JSON.stringify(Object.fromEntries(Object.entries(r.hub.state).filter(([k]) => k === KEY || k.startsWith(DOSSIER))));
      for (const w of words) assert.equal(text.includes(w), false, `${w} leaked`);
      assert.equal(s.ev.some((e) => e[0] === HAS), false);
      for (const e of r.engines) {
        const me = e.snapshot().meSlot;
        const m = alibi.model(e.snapshot());
        assert.equal(m.role === 'culprit', me === culprit);
        assert.equal(Boolean(m.file && m.file.culprit), me === culprit);
        if (me !== culprit) assert.equal(m.file.clues.join(' ').includes(objectName(set, s, crime.obj)), false, 'no clue names the real object');
        for (const other of s.in) if (other !== me) assert.equal(openCard(r.hub.state[`${DOSSIER}${other}`], s, me), null, 'wrong key opens nothing');
        assert.ok(openCard(r.hub.state[`${DOSSIER}${me}`], s, me));
      }
    };
    check();
    await r.clock.advance(BRIEF_MS + 100);
    check();
    await toVote(r);
    check();
    const s = st(r);
    bySlot(r, s.in[0]).act({ type: 'vote', r: s.r, target: s.in[1] });
    await r.clock.advance(300);
    check();
    for (const e of r.engines) e.destroy();
  }
  assert.ok(differ >= 4);
  for (let k = 1; k < 200; k += 7) assert.notEqual(xKey(k), 0);
});

test('every sealed case file is the same size, so its length never points at the culprit', async () => {
  for (const seed of [2, 5, 9, 14, 27, 41]) {
    for (const n of [4, 8, 12]) {
      const r = await startAlibi(n, { rounds: 1, talk: 60 }, seed);
      const s = st(r);
      const plain = s.in.map((slot) => unseal(r.hub.state[`${DOSSIER}${slot}`].s, cardKey(s.k, slot)).length);
      assert.equal(new Set(plain).size, 1, `seed ${seed}, ${n} players: ${plain.join(',')}`);
      assert.equal(plain[0], CARD_PAD);
      for (const e of r.engines) e.destroy();
    }
  }
  assert.equal(padCard({ c: 'x', tl: [0, 1, 2, 3], cr: [1, 2, 3], cv: 4, fr: null }).length, CARD_PAD);
  assert.equal(padCard({ c: 'i', tl: [0, 1, 2, 3], cl: [[1, 2]], x: 'y'.repeat(CARD_PAD) }).length % CARD_PAD, 0);
});

function objectName(set, s, p) {
  return set.objects[s.objs[p]];
}

test('a late joiner watches without a file and plays from the next case', async () => {
  const r = await startAlibi(4, { rounds: 2, talk: 60 });
  const late = r.add(5);
  await r.clock.advance(800);
  let s = st(r);
  const slot = late.snapshot().meSlot;
  assert.ok(Number.isInteger(slot));
  assert.ok(s.wait.includes(slot));
  assert.equal(s.in.includes(slot), false);
  assert.equal(r.hub.state[`${DOSSIER}${slot}`], undefined);
  let m = alibi.model(late.snapshot());
  assert.equal(m.role, 'watch');
  assert.equal(m.file, null);
  assert.equal(m.waiting, true);
  assert.match(bannerText(m), /next case/);
  assert.match(footText(m), /next case starts/);
  s = await toVote(r);
  late.act({ type: 'vote', r: s.r, target: s.in[0] });
  await r.clock.advance(300);
  assert.deepEqual(st(r).voted, []);
  const culprit = secretCulprit(s);
  await voteAll(r, (x) => ({ target: x === culprit ? s.in.find((y) => y !== x) : culprit }));
  assert.equal(st(r).phase, 'reveal');
  await r.clock.advance(REVEAL_MS + 200);
  s = st(r);
  assert.equal(s.r, 2);
  assert.ok(s.in.includes(slot));
  m = alibi.model(late.snapshot());
  assert.notEqual(m.role, 'watch');
  assert.ok(m.file);
  checkLimits(r);
});

test('if the culprit leaves, the case closes with the answer and no points', async () => {
  const r = await startInnocentHost(5, { rounds: 1, talk: 60 });
  await r.clock.advance(BRIEF_MS + 100);
  let s = st(r);
  assert.equal(s.phase, 'talk');
  const culprit = secretCulprit(s);
  const gone = bySlot(r, culprit);
  r.hub.leave(gone.snapshot().me);
  gone.destroy();
  await r.clock.advance(800);
  s = st(r);
  assert.equal(s.phase, 'reveal');
  assert.equal(s.note, 'left');
  assert.equal(s.culprit, culprit);
  assert.ok(Array.isArray(s.crime));
  assert.deepEqual(s.gained, {});
  assert.deepEqual(points(r), {});
  assert.match(headline(alibi.model(r.engines[0].snapshot())), /left the party/);
});

test('an innocent who leaves leaves a notebook clue for everyone, and dropping below four ends the case', async () => {
  let r = await startInnocentHost(5, { rounds: 1, talk: 60 });
  let s = st(r);
  const culprit = secretCulprit(s);
  const leaver = s.in.find((x) => x !== culprit && x !== r.engines[0].snapshot().meSlot);
  const card = openCard(r.hub.state[`${DOSSIER}${leaver}`], s, leaver);
  const gone = bySlot(r, leaver);
  r.hub.leave(gone.snapshot().me);
  gone.destroy();
  await r.clock.advance(800);
  s = st(r);
  assert.equal(s.phase, 'brief');
  assert.deepEqual(s.gone, [leaver]);
  const q = secretQueue(s);
  assert.equal(q[0][0], NOTE);
  assert.equal(q[0][1], leaver);
  assert.ok(card.cl.some((c) => JSON.stringify(c) === JSON.stringify(q[0].slice(2))));
  await r.clock.advance(BRIEF_MS + 100);
  await allReady(r);
  s = st(r);
  assert.equal(s.phase, 'clue');
  assert.equal(s.ev[1][0], NOTE);
  assert.equal(s.ev[2][0], ROOM, 'the notebook never pushes out the planned evidence');
  const m = alibi.model(r.engines[0].snapshot());
  assert.ok(m.evidence.some((e) => e.kind === 'note' && /notebook/.test(e.text)));
  s = await toVote(r);
  s = await voteAll(r, (x) => ({ target: x === culprit ? s.in.find((y) => y !== x && y !== leaver) : culprit }));
  assert.equal(s.phase, 'reveal');
  assert.equal(s.caught, true);
  assert.equal(s.gained[leaver], undefined, 'leavers are not paid');
  r = await startInnocentHost(4, { rounds: 2, talk: 60 }, 30);
  s = st(r);
  const c2 = secretCulprit(s);
  const out = bySlot(r, s.in.find((x) => x !== c2 && x !== r.engines[0].snapshot().meSlot));
  r.hub.leave(out.snapshot().me);
  out.destroy();
  await r.clock.advance(800);
  s = st(r);
  assert.equal(s.phase, 'reveal');
  assert.equal(s.note, 'few');
  assert.deepEqual(s.gained, {});
  assert.match(headline(alibi.model(r.engines[0].snapshot())), /Too many people left/);
  await r.clock.advance(REVEAL_MS + 200);
  assert.equal(hostOf(r).snapshot().room.phase, 'results');
});

test('a notebook from someone who leaves during the last talk goes straight onto the board', async () => {
  const r = await startInnocentHost(5, { rounds: 1, talk: 60 }, 40);
  let s = st(r);
  const culprit = secretCulprit(s);
  await r.clock.advance(BRIEF_MS + 100);
  await allReady(r);
  await r.clock.advance(CLUE_MS + 100);
  s = st(r);
  assert.equal(s.phase, 'talk');
  assert.equal(s.stage, 2);
  const before = s.ev.length;
  const leaver = s.in.find((x) => x !== culprit && x !== r.engines[0].snapshot().meSlot);
  const gone = bySlot(r, leaver);
  r.hub.leave(gone.snapshot().me);
  gone.destroy();
  await r.clock.advance(800);
  s = st(r);
  assert.equal(s.ev.length, before + 1);
  assert.equal(s.ev[before][0], NOTE);
  await allReady(r);
  assert.equal(st(r).phase, 'vote', 'the others being ready is enough');
});

test('the case survives the host leaving, and a vote in progress starts over kindly', async () => {
  const r = await startInnocentHost(6, { rounds: 1, talk: 60 }, 1, 2);
  await r.clock.advance(BRIEF_MS + 100);
  let s = st(r);
  assert.equal(s.phase, 'talk');
  const culprit = secretCulprit(s);
  const crime = secretCrime(s);
  const first = r.engines[0];
  r.hub.leave(first.snapshot().me);
  first.destroy();
  r.engines.shift();
  await r.clock.advance(800);
  s = st(r);
  assert.ok(hostOf(r));
  assert.equal(s.phase, 'talk', 'the talk carries on');
  assert.equal(secretCulprit(s), culprit);
  assert.deepEqual(secretCrime(s), crime);
  assert.equal(openCard(r.hub.state[`${DOSSIER}${culprit}`], s, culprit).c, 'x');
  s = await toVote(r);
  const voter = s.in.find((x) => x !== culprit && bySlot(r, x) && !bySlot(r, x).isHost());
  bySlot(r, voter).act({ type: 'vote', r: s.r, target: culprit });
  await r.clock.advance(400);
  assert.equal(st(r).voted.length, 1);
  const host2 = hostOf(r);
  assert.notEqual(host2.snapshot().meSlot, culprit);
  r.hub.leave(host2.snapshot().me);
  host2.destroy();
  r.engines.splice(r.engines.indexOf(host2), 1);
  await r.clock.advance(800);
  s = st(r);
  assert.equal(s.phase, 'vote');
  assert.equal(s.note, 'host');
  assert.deepEqual(s.voted, []);
  const mv = alibi.model(bySlot(r, voter).snapshot());
  assert.match(bannerText(mv), /host changed/);
  s = await voteAll(r, (x) => ({ target: x === culprit ? s.in.find((y) => y !== x && bySlot(r, y)) : culprit }));
  assert.equal(s.phase, 'reveal');
  assert.equal(s.caught, true);
  checkLimits(r);
});

test('a full 12 player game plays every case to the results within every limit', async () => {
  const r = await startAlibi(12, { rounds: 3, talk: 60, stages: 3 }, 17);
  const culprits = [];
  for (let c = 1; c <= 3; c += 1) {
    let s = st(r);
    assert.equal(s.phase, 'brief');
    assert.equal(s.r, c);
    assert.equal(s.in.length, 12);
    assert.equal(Object.keys(r.hub.state).filter((k) => k.startsWith(DOSSIER)).length, 12);
    const culprit = secretCulprit(s);
    assert.equal(culprits.includes(culprit), false, 'the culprit rotates');
    culprits.push(culprit);
    checkLimits(r);
    s = await toVote(r);
    checkLimits(r);
    s = await voteAll(r, (x) => ({ target: x === culprit ? s.in.find((y) => y !== x) : culprit, o: 0 }));
    assert.equal(s.phase, 'reveal');
    assert.equal(s.caught, true);
    checkLimits(r);
    assert.ok(jsonBytes(s) < 2600, `${jsonBytes(s)} bytes`);
    await r.clock.advance(REVEAL_MS + 200);
  }
  assert.equal(hostOf(r).snapshot().room.phase, 'results');
  checkLimits(r);
});

test('more than twelve people means the extras watch this case', async () => {
  const r = await startAlibi(14, { rounds: 1, talk: 60 }, 3);
  const s = st(r);
  assert.equal(s.in.length, 12);
  assert.equal(s.wait.length, 2);
  checkLimits(r);
});

test('admins can skip each phase and add or take away time', async () => {
  resetAdmins();
  const OWNER = person(2).id;
  configureAdmins({
    fetch: async (url) => {
      const ids = new URL(url, 'https://yapos.dev').searchParams.get('ids').split(',');
      return { ok: true, status: 200, json: async () => ({ admins: ids.filter((id) => id === OWNER), owner: ids.includes(OWNER) ? OWNER : null }) };
    },
    refreshMs: 0,
    win: null,
  });
  const r = room(4, { games: [alibi], seed: 9 });
  await r.clock.advance(500);
  await refreshAdmins(r.engines.map((e) => e.snapshot().me));
  await r.clock.advance(300);
  const [host, owner] = r.engines;
  host.lobby.pick('alibi');
  host.lobby.setting('rounds', 1);
  assert.equal(host.lobby.start().ok, true);
  await r.clock.advance(300);
  let s = st(r);
  owner.admin.run({ type: 'time', ms: 10000 });
  await r.clock.advance(300);
  assert.equal(st(r).ends, s.ends + 10000);
  for (const phase of ['talk', 'clue', 'talk', 'vote', 'reveal']) {
    owner.admin.run({ type: 'skip' });
    await r.clock.advance(300);
    s = st(r);
    assert.equal(s.phase, phase);
  }
  assert.equal(s.caught, false);
  owner.admin.run({ type: 'skip' });
  await r.clock.advance(300);
  assert.equal(host.snapshot().room.phase, 'results');
  resetAdmins();
});

test('a peek tells innocents who is safe and points the culprit at someone alone', async () => {
  let r = null;
  for (let seed = 12; seed < 60 && !r; seed += 1) {
    const x = await startAlibi(8, { rounds: 1, talk: 60 }, seed);
    const sx = st(x);
    const cs = secretCulprit(sx);
    if (openCard(x.hub.state[`${DOSSIER}${cs}`], sx, cs).fr !== null) r = x;
    else for (const e of x.engines) e.destroy();
  }
  const s = st(r);
  const culprit = secretCulprit(s);
  const players = hostOf(r).snapshot().players.filter((p) => p.joined).map((p) => ({ slot: p.slot, id: p.id, name: p.name }));
  const names = new Map(players.map((p) => [p.slot, p.name]));
  const api = { get: (k) => JSON.parse(JSON.stringify(r.hub.state[k] ?? null)), players: () => players, random: seeded(1), nameOf: (x) => names.get(x) || 'Player' };
  const inno = s.in.find((x) => x !== culprit);
  const line = alibi.hint(api, inno);
  assert.match(line, /^👀 .+ is innocent$/);
  assert.equal(line.includes(names.get(culprit)), false);
  const c = openCard(r.hub.state[`${DOSSIER}${culprit}`], s, culprit);
  const set = settingById(s.set);
  const tip = alibi.hint(api, culprit);
  assert.equal(tip, `👀 ${names.get(c.fr)} was alone at ${set.times[c.cr[1]]} too. Nobody can back them up.`);
  assert.ok(alibi.hint(api, culprit).length > 0);
  assert.equal(alibi.hint(api, 99), null);
});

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

function noInlineStyles(root) {
  for (const el of all(root)) assert.equal(el.getAttribute('style'), null, el.className);
}

test('the view shows a private case file, boards, ready, voting and the reveal', async () => {
  installDom({ url: 'https://yapos.dev/activity/' });
  const r = room(4, { games: [alibi], seed: 11 });
  await r.clock.advance(500);
  const win = { setTimeout: r.clock.setTimeout, clearTimeout: r.clock.clearTimeout };
  const played = r.engines.map(() => []);
  const views = r.engines.map((engine, i) => {
    const v = createAlibiView({ engine, fx: { confetti() {} }, toast() {}, win, cues: { play: (n) => played[i].push(n), burst() {}, float() {} } });
    engine.on('change', (s) => v.update(s));
    return { v, engine };
  });
  const link = document.querySelector('link[data-alibi-sheet]');
  assert.ok(link, 'the stylesheet loads with the view');
  assert.equal(link.getAttribute('href'), '/activity/css/alibi.css');
  assert.equal(document.querySelectorAll('link[data-alibi-sheet]').length, 1);
  const host = r.engines[0];
  host.lobby.pick('alibi');
  host.lobby.setting('rounds', 1);
  host.lobby.setting('talk', 60);
  host.lobby.start();
  await r.clock.advance(400);
  let s = st(r);
  const culprit = secretCulprit(s);
  const crime = secretCrime(s);
  const set = settingById(s.set);
  const viewOf = (slot) => views.find((x) => x.engine.snapshot().meSlot === slot);
  const bad = viewOf(culprit);
  const good = views.filter((x) => x !== bad);
  const cover = openCard(r.hub.state[`${DOSSIER}${culprit}`], s, culprit);
  assert.match(text(bad.v.el), /CULPRIT/);
  assert.match(text(bad.v.el), /Your cover story/);
  assert.match(text(bad.v.el), /You did it/);
  for (const g of good) {
    const t = text(g.v.el);
    assert.match(t, /CONFIDENTIAL/);
    assert.equal(/Your cover story|You did it|CULPRIT/.test(t), false, 'nobody else sees the culprit file');
    const card = openCard(r.hub.state[`${DOSSIER}${g.engine.snapshot().meSlot}`], s, g.engine.snapshot().meSlot);
    assert.ok(card.cl.length >= 2);
    assert.match(t, /Suspects/);
    assert.match(t, /Evidence board/);
  }
  assert.equal(cover.c, 'x');
  noInlineStyles(bad.v.el);
  byKey(good[0].v.el, 'ab-hide').click();
  assert.equal(/CONFIDENTIAL/.test(text(good[0].v.el)), false, 'a closed file hides its contents');
  byKey(good[0].v.el, 'ab-hide').click();
  assert.match(text(good[0].v.el), /CONFIDENTIAL/);
  await r.clock.advance(BRIEF_MS + 100);
  assert.equal(st(r).phase, 'talk');
  for (const x of views) byKey(x.v.el, 'ab-ready').click();
  await r.clock.advance(400);
  assert.equal(st(r).phase, 'clue');
  assert.ok(played[0].includes('reveal'));
  assert.match(text(good[1].v.el), new RegExp(set.rooms[s.rooms[crime.room]]));
  await r.clock.advance(CLUE_MS + 100);
  for (const x of views) byKey(x.v.el, 'ab-ready').click();
  await r.clock.advance(400);
  s = st(r);
  assert.equal(s.phase, 'vote');
  for (const x of views) {
    const me = x.engine.snapshot().meSlot;
    assert.equal(byKey(x.v.el, `ab-vote-${me}`), null, 'no voting for yourself');
    assert.match(text(x.v.el), /0 of 4 players voted/);
  }
  const target = good[0].engine.snapshot().meSlot;
  byKey(bad.v.el, `ab-vote-${target}`).click();
  byKey(bad.v.el, 'ab-cast').click();
  for (const g of good) {
    assert.equal(byKey(g.v.el, 'ab-cast').disabled, true, 'pick a suspect first');
    byKey(g.v.el, `ab-vote-${culprit}`).click();
    byKey(g.v.el, `ab-obj-${crime.obj}`).click();
    byKey(g.v.el, 'ab-cast').click();
  }
  await r.clock.advance(500);
  s = st(r);
  assert.equal(s.phase, 'reveal');
  assert.equal(s.caught, true);
  for (const x of views) {
    const t = text(x.v.el);
    assert.match(t, /CAUGHT/);
    assert.match(t, new RegExp(set.objects[s.objs[crime.obj]]));
    noInlineStyles(x.v.el);
  }
  assert.match(text(good[0].v.el), /Caught!/);
  assert.ok(played[r.engines.indexOf(good[0].engine)].includes('correct'));
  assert.ok(played[r.engines.indexOf(bad.engine)].includes('wrong'));
  for (const x of views) x.v.destroy();
  assert.deepEqual(r.hub.violations, []);
});

test('sounds fire once per moment and never on the first render', () => {
  const base = { r: 1, phase: 'talk', role: 'innocent', playing: true, gained: 0, note: null, evidence: [{}] };
  assert.deepEqual(alibiMoments(null, base).cues, []);
  const { now } = alibiMoments(null, base);
  const drop = alibiMoments(now, { ...base, phase: 'clue', evidence: [{}, {}] });
  assert.deepEqual(drop.cues.map((c) => c.name), ['reveal']);
  assert.deepEqual(alibiMoments(drop.now, { ...base, phase: 'clue', evidence: [{}, {}] }).cues, []);
  const vote = alibiMoments(drop.now, { ...base, phase: 'vote', evidence: [{}, {}] });
  assert.deepEqual(vote.cues.map((c) => c.name), ['whoosh']);
  const rev = alibiMoments(vote.now, { ...base, phase: 'reveal', gained: 200, evidence: [{}, {}] });
  assert.deepEqual(rev.cues.map((c) => c.name), ['reveal', 'correct']);
});

test('Midnight Alibi files have no comments, inline styles or outside resources, and a lazy plain stylesheet', () => {
  const files = ['js/games/alibi.js', 'js/games/alibi-case.js', 'js/views/alibi.js', 'data/alibi.js', 'css/alibi.css'].map((f) => path.join(activity, f));
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    assert.equal(/\/\*[\s\S]*?\*\//.test(src), false, `${f} has a block comment`);
    assert.equal(/(^|[^:'"`])\/\/(?![^\n]*['"`])/m.test(src), false, `${f} has a line comment`);
    assert.equal(/\.style\.(?!setProperty)[a-zA-Z]+\s*=/.test(src), false, f);
    assert.equal(/https?:\/\//.test(src), false, f);
    assert.equal(/\beval\(|new Function|innerHTML|requestAnimationFrame/.test(src), false, f);
    for (const re of BANNED) assert.equal(re.test(src.replace(/aria-|tail/g, '')), false, `${f} ${re}`);
  }
  const css = readFileSync(path.join(activity, 'css', 'alibi.css'), 'utf8');
  assert.ok(css.length <= 11000, `${css.length} bytes`);
  assert.deepEqual(Array.from(css).filter((c) => c.codePointAt(0) > 127), []);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /@media \(max-width: 560px\)/);
  assert.equal(/url\(|@import|@font-face|infinite/.test(css), false);
  const classes = [...css.matchAll(/\.([a-z][a-z0-9-]*)/g)].map((m) => m[1]);
  const reused = new Set(classes.filter((c) => !c.startsWith('ab-')));
  for (const c of reused) assert.ok(['game-alibi', 'is-culprit', 'is-closed', 'is-key', 'is-gone', 'is-on', 'is-note', 'is-cover', 'is-escaped', 'is-caught', 'btn'].includes(c), c);
  const view = readFileSync(path.join(activity, 'js', 'views', 'alibi.js'), 'utf8');
  assert.ok(view.includes('/activity/css/alibi.css'));
  const html = readFileSync(path.join(activity, 'index.html'), 'utf8');
  assert.equal(html.includes('alibi.css'), false);
});

test('with more than twelve players, whoever sat out the last case gets a seat in the next', async () => {
  const live = Array.from({ length: 14 }, (_, i) => i);
  const first = seatOrder(live, null, seeded(3));
  assert.equal(first.seats.length, 12);
  assert.equal(first.wait.length, 2);
  const second = seatOrder(live, { in: first.seats }, seeded(4));
  for (const s of first.wait) assert.ok(second.seats.includes(s), `slot ${s} plays the next case`);
  assert.deepEqual(seatOrder([1, 2, 3, 4], { in: [1, 2, 3, 4] }), { seats: [1, 2, 3, 4], wait: [] });
  const r = await startAlibi(13, { rounds: 2 });
  const one = st(r);
  assert.equal(one.in.length, 12);
  assert.equal(one.wait.length, 1);
  const out = one.wait[0];
  await r.clock.advance(BRIEF_MS + 500);
  for (let guard = 0; guard < 12 && st(r).r === 1; guard += 1) await r.clock.advance(Math.max(1000, st(r).ends - r.clock.now() + 500));
  const two = st(r);
  assert.equal(two.r, 2);
  assert.ok(two.in.includes(out), 'the player who waited gets a case file');
  assert.equal(two.in.length, 12);
  assert.deepEqual(r.hub.violations, []);
});

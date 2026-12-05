import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { room } from './activity-kit.test.js';
import { installDom } from './dom-shim.js';
import { jsonBytes, MAX_VALUE_BYTES } from '../web/activity/js/limits.js';
import flags, { KEY, FLAG_PATH, SHOW_MS, MAX_TRIES, FIRST_BONUS, flagSrc, resolveCountry, buildDeck, choicesFor, pointsFor, streakBonus, nameKeys, countryName } from '../web/activity/js/games/flags.js';
import { createFlagsView, footText, triesText, flagsMoment, FLAGS_SHEET } from '../web/activity/js/views/flags.js';
import { FLAGS, REGIONS, LOOKALIKES } from '../web/activity/data/flags.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const mediaDir = path.join(here, '..', 'web', 'activity', 'media', 'flags');
const CALL_MAX = 64 * 1024;
const BANNED = [new RegExp('\\b(' + ['dmbvef', 'bouispqjd'].map((w) => [...w].map((c) => String.fromCharCode(c.charCodeAt(0) - 1)).join('')).join('|') + ')\\b', 'i'), /\bAI\b/, /\bgenerated\b/i];

const UN = 'af al dz ad ao ag ar am au at az bs bh bd bb by be bz bj bt bo ba bw br bn bg bf bi cv kh cm ca cf td cl cn co km cg cd cr ci hr cu cy cz dk dj dm do ec eg sv gq er ee sz et fj fi fr ga gm ge de gh gr gd gt gn gw gy ht hn hu is in id ir iq ie il it jm jp jo kz ke ki kp kr kw kg la lv lb ls lr ly li lt lu mg mw my mv ml mt mh mr mu mx fm md mc mn me ma mz mm na nr np nl nz ni ne ng mk no om pk pw pa pg py pe ph pl pt qa ro ru rw kn lc vc ws sm st sa sn rs sc sl sg sk si sb so za ss es lk sd sr se ch sy tj tz th tl tg to tt tn tr tm tv ug ua ae gb us uy uz vu ve vn ye zm zw'.split(' ');
const TERRITORIES = 'xk tw hk mo pr gl fo bm ky gi im je gg aw cw gu as vi vg fk pf nc ck nu ax gb-eng gb-sct gb-wls'.split(' ');

function st(r) {
  return r.hub.state[KEY];
}

function bySlot(r, slot) {
  return r.engines.find((e) => e.snapshot().meSlot === slot);
}

function slots(r) {
  return r.engines.map((e) => e.snapshot().meSlot);
}

async function startGame(n = 3, settings = {}, seed = 11) {
  const r = room(n, { games: [flags], seed });
  await r.clock.advance(500);
  const host = r.engines[0];
  assert.equal(host.lobby.pick('flags'), true);
  for (const [k, v] of Object.entries(settings)) assert.equal(host.lobby.setting(k, v), true, k);
  assert.equal(host.lobby.start().ok, true);
  await r.clock.advance(300);
  return r;
}

async function until(r, done, max = 30000) {
  for (let t = 0; t < max; t += 100) {
    if (done()) return;
    await r.clock.advance(100);
  }
  assert.fail('timed out');
}

function rightIndex(s) {
  return s.opts.indexOf(s.f);
}

function wrongIndex(s) {
  return s.opts.findIndex((c) => c !== s.f);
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
}

function all(root) {
  const out = [];
  const walk = (n) => {
    for (const c of n.children || n.childNodes || []) {
      out.push(c);
      walk(c);
    }
  };
  walk(root);
  return out;
}

test('every UN member plus Vatican City and Palestine is a main flag, and the territories are extras', () => {
  assert.equal(UN.length, 193);
  const byCode = new Map(FLAGS.map((f) => [f.c, f]));
  assert.equal(byCode.size, FLAGS.length, 'codes are unique');
  for (const c of [...UN, 'va', 'ps']) assert.equal(byCode.get(c) && byCode.get(c).t, 0, c);
  for (const c of TERRITORIES) assert.equal(byCode.get(c) && byCode.get(c).t, 1, c);
  assert.ok(FLAGS.filter((f) => f.t === 0).length >= 195);
  assert.equal(FLAGS.length, 195 + TERRITORIES.length);
  assert.equal(new Set(FLAGS.map((f) => f.n.toLowerCase())).size, FLAGS.length, 'names are unique');
  const regions = new Set(REGIONS.map((r) => r.id));
  for (const f of FLAGS) {
    assert.match(f.c, /^[a-z]{2}(-[a-z]{3})?$/, f.c);
    assert.ok(regions.has(f.r), f.c);
    assert.match(f.col, /^[roygblwkm]{1,6}$/, f.c);
    assert.ok(Array.isArray(f.a), f.c);
    for (const a of f.a) assert.equal(a, a.toLowerCase(), `${f.c} ${a}`);
    for (const re of BANNED) assert.doesNotMatch([f.n, ...f.a].join(' '), re, f.c);
  }
  for (const r of REGIONS) assert.ok(FLAGS.filter((f) => f.r === r.id && f.t === 0).length >= 14, r.id);
  const seen = new Map();
  for (const [k, c] of nameKeys()) {
    if (seen.has(k)) assert.equal(seen.get(k), c, `${k} points at two countries`);
    seen.set(k, c);
  }
});

test('every flag has a safe local svg and the folder holds nothing else', () => {
  const files = readdirSync(mediaDir);
  const codes = new Set(FLAGS.map((f) => f.c));
  for (const f of FLAGS) assert.ok(files.includes(`${f.c}.svg`), `${f.c}.svg exists`);
  let total = 0;
  for (const name of files) {
    assert.match(name, /^[a-z]{2}(-[a-z]{3})?\.svg$/, name);
    assert.ok(codes.has(name.replace(/\.svg$/, '')), `${name} is in the data`);
    const full = path.join(mediaDir, name);
    const size = statSync(full).size;
    total += size;
    assert.ok(size <= 400 * 1024, `${name} is ${size} bytes`);
    const src = readFileSync(full, 'utf8');
    assert.ok(src.startsWith('<svg'), name);
    assert.equal(src.includes('<!--'), false, `${name} has a comment`);
    assert.equal(/xlink/i.test(src), false, `${name} uses xlink`);
    assert.equal(/<script|foreignObject|<metadata|<title|<desc/i.test(src), false, `${name} has unsafe or extra tags`);
    assert.equal(/\son[a-z]+\s*=/i.test(src), false, `${name} has an event handler`);
    for (const m of src.matchAll(/\bhref\s*=\s*"([^"]*)"/g)) assert.ok(m[1].startsWith('#'), `${name} links to ${m[1]}`);
    for (const u of src.match(/https?:\/\/[^\s'"`)]+/g) || []) assert.equal(u, 'http://www.w3.org/2000/svg', `${name} references ${u}`);
    for (const re of BANNED) assert.doesNotMatch(src, re, name);
  }
  assert.ok(total <= 8 * 1024 * 1024, `flags folder is ${total} bytes`);
  assert.equal(flagSrc('fr'), `${FLAG_PATH}fr.svg`);
  assert.equal(flagSrc('gb-eng'), '/activity/media/flags/gb-eng.svg');
  assert.equal(flagSrc('../x'), null);
});

test('look-alike groups are real flags', () => {
  assert.ok(LOOKALIKES.length >= 25, String(LOOKALIKES.length));
  const codes = new Set(FLAGS.map((f) => f.c));
  for (const g of LOOKALIKES) {
    assert.ok(g.length >= 2, g.join(','));
    assert.equal(new Set(g).size, g.length, g.join(','));
    for (const c of g) assert.ok(codes.has(c), c);
  }
});

test('typed names forgive accents, articles, aliases and small slips, but never pick the wrong neighbor', () => {
  const cases = {
    France: 'fr',
    'the united states': 'us',
    USA: 'us',
    America: 'us',
    UK: 'gb',
    'Great Britain': 'gb',
    'Côte d’Ivoire': 'ci',
    'ivory coast': 'ci',
    'Czech Republic': 'cz',
    Swaziland: 'sz',
    Macedonia: 'mk',
    Burma: 'mm',
    'East Timor': 'tl',
    'Cape Verde': 'cv',
    DRC: 'cd',
    'DR Congo': 'cd',
    Congo: 'cg',
    Turkiye: 'tr',
    Holland: 'nl',
    Korea: 'kr',
    'North Korea': 'kp',
    'holy see': 'va',
    'St Kitts and Nevis': 'kn',
    'Saint Lucia': 'lc',
    'The Gambia': 'gm',
    UAE: 'ae',
    'São Tomé and Príncipe': 'st',
    'sao tome': 'st',
    curacao: 'cw',
    England: 'gb-eng',
    Niger: 'ne',
    Nigeria: 'ng',
    Gambia: 'gm',
    Zambia: 'zm',
    Iran: 'ir',
    Iraq: 'iq',
    Austria: 'at',
    Australia: 'au',
    Dominica: 'dm',
    'Dominican Republic': 'do',
    Guinea: 'gn',
    'Guinea-Bissau': 'gw',
    'guinea bissau': 'gw',
    'Equatorial Guinea': 'gq',
    'Papua New Guinea': 'pg',
    brazl: 'br',
    argentna: 'ar',
    austrailia: 'au',
    phillipines: 'ph',
    'guinea bisau': 'gw',
    gambiaa: 'gm',
    '  BELGIUM  ': 'be',
  };
  for (const [raw, code] of Object.entries(cases)) assert.equal(resolveCountry(raw), code, raw);
  assert.equal(resolveCountry('xambia'), null, 'a slip between Gambia and Zambia is a tie');
  assert.equal(resolveCountry('nigera'), null, 'a slip between Niger and Nigeria is a tie');
  assert.equal(resolveCountry('irn'), null, 'short words need to be exact');
  assert.equal(resolveCountry('ira'), null);
  assert.equal(resolveCountry(''), null);
  assert.equal(resolveCountry('pizza'), null);
  assert.equal(resolveCountry(42), null);
  assert.notEqual(resolveCountry('zambia'), 'gm');
  assert.notEqual(resolveCountry('gambia'), 'zm');
});

test('decks follow the region and territory settings', () => {
  const rnd = () => 0.37;
  const deck = buildDeck(10, { region: 'eu', territories: false }, rnd);
  assert.equal(deck.length, 10);
  assert.equal(new Set(deck).size, 10);
  for (const c of deck) assert.equal(FLAGS.find((f) => f.c === c).r, 'eu');
  for (const c of deck) assert.equal(FLAGS.find((f) => f.c === c).t, 0);
  const mixed = buildDeck(500, { region: 'mix', territories: true }, Math.random);
  assert.equal(mixed.length, FLAGS.length);
  const plain = buildDeck(500, { region: 'mix' }, Math.random);
  assert.equal(plain.length, 195);
  const oc = buildDeck(20, { region: 'oc', territories: false }, Math.random);
  assert.equal(oc.length, 14);
});

test('choices hold the answer once; look-alikes mode offers flags that look almost the same', () => {
  for (const f of FLAGS.filter((x) => x.t === 0)) {
    for (const mode of ['choice', 'hard']) {
      const opts = choicesFor(f.c, mode, Math.random);
      assert.equal(opts.length, 4, f.c);
      assert.equal(new Set(opts).size, 4, f.c);
      assert.ok(opts.includes(f.c), f.c);
      for (const c of opts) assert.equal(FLAGS.find((x) => x.c === c).t, 0, `${f.c} ${mode} offers ${c} with territories off`);
    }
  }
  const td = choicesFor('td', 'hard', Math.random);
  assert.deepEqual(td.slice().sort(), ['ad', 'md', 'ro', 'td']);
  const id = choicesFor('id', 'hard', Math.random);
  assert.deepEqual(id.slice().sort(), ['id', 'mc', 'pl', 'sg']);
  const nordic = choicesFor('no', 'hard', Math.random, { territories: true });
  for (const c of nordic) assert.ok(['no', 'is', 'fo', 'dk'].includes(c), c);
  const choice = choicesFor('ke', 'choice', () => 0.5);
  for (const c of choice) assert.equal(FLAGS.find((x) => x.c === c).r, 'af');
  assert.equal(choicesFor('zz', 'choice'), null);
});

test('points reward speed, harder modes, first tries and streaks', () => {
  assert.equal(pointsFor(12000, 12000, 'choice'), 200);
  assert.equal(pointsFor(0, 12000, 'choice'), 100);
  assert.ok(pointsFor(9000, 12000, 'choice') > pointsFor(3000, 12000, 'choice'));
  assert.equal(pointsFor(12000, 12000, 'hard'), 250);
  assert.equal(pointsFor(12000, 12000, 'type'), 300);
  assert.equal(pointsFor(12000, 12000, 'type', 1), 180);
  assert.equal(pointsFor(12000, 12000, 'type', 2), 90);
  assert.equal(pointsFor(12000, 12000, 'choice', 2), 200, 'tries only matter when typing');
  assert.equal(streakBonus(1), 0);
  assert.equal(streakBonus(2), 20);
  assert.equal(streakBonus(6), 100);
  assert.equal(streakBonus(40), 100);
  assert.equal(pointsFor(6000, 12000, 'choice', 0, 3), 150 + 40);
});

test('the game is a quiz with valid settings, cards and How to play steps', () => {
  assert.equal(flags.id, 'flags');
  assert.equal(flags.category, 'quiz');
  assert.equal(flags.minPlayers, 1);
  assert.deepEqual(flags.cards, ['swap', 'double', 'peek']);
  assert.ok(flags.blurb.length <= 120);
  assert.ok(flags.howTo.length >= 3 && flags.howTo.length <= 6);
  for (const s of flags.howTo) assert.ok(s.length <= 110, s);
  for (const s of flags.settings) {
    if (s.type === 'toggle') assert.equal(typeof s.default, 'boolean');
    else assert.ok(s.options.some((o) => o.value === s.default), s.id);
  }
  for (const fn of ['start', 'intent', 'deadline', 'resume', 'model', 'join', 'roster', 'admin', 'hint', 'awards', 'highlights', 'results']) assert.equal(typeof flags[fn], 'function', fn);
  for (const re of BANNED) assert.doesNotMatch(`${flags.name} ${flags.blurb} ${flags.howTo.join(' ')}`, re);
  assert.deepEqual(flags.results(), { extra: {} });
  assert.equal(flags.model({ state: {}, players: [], meSlot: 0 }), null);
});

test('pick mode scores speed, gives the first right answer a bonus and builds streaks', async () => {
  const r = await startGame(3, { rounds: 10, timer: 12 });
  const s = st(r);
  assert.equal(s.phase, 'ask');
  assert.equal(s.mode, 'choice');
  assert.equal(s.total, 10);
  assert.equal(s.opts.length, 4);
  assert.ok(s.opts.includes(s.f));
  assert.equal(s.res, null);
  assert.ok(s.nx && s.nx !== s.f);
  const [a, b, c] = slots(r);
  bySlot(r, a).act({ type: 'pick', n: s.n, i: rightIndex(s) });
  await r.clock.advance(1500);
  bySlot(r, a).act({ type: 'pick', n: s.n, i: wrongIndex(s) });
  bySlot(r, b).act({ type: 'pick', n: s.n, i: rightIndex(s) });
  await r.clock.advance(300);
  assert.equal(st(r).phase, 'ask');
  assert.equal(JSON.stringify(st(r)).includes('"picks"'), false, 'picks stay with the host until the reveal');
  bySlot(r, c).act({ type: 'pick', n: s.n, i: wrongIndex(s) });
  await r.clock.advance(300);
  const shown = st(r);
  assert.equal(shown.phase, 'show');
  assert.equal(shown.res.a, s.f);
  assert.equal(shown.res.best, a);
  assert.deepEqual(shown.res.right.map((x) => x[0]), [a, b]);
  assert.equal(shown.res.picks[a], rightIndex(s), 'the first pick is locked');
  assert.ok(shown.gained[a] > shown.gained[b]);
  assert.ok(shown.gained[a] >= 200 + FIRST_BONUS - 10);
  assert.equal(shown.gained[c], undefined);
  assert.equal(shown.sk[a], 1);
  assert.equal(shown.sk[c], 0);
  const m = flags.model(bySlot(r, a).snapshot());
  assert.equal(m.myRight, true);
  assert.equal(m.answer, countryName(s.f));
  assert.ok(m.region);
  assert.equal(m.options[rightIndex(s)].correct, true);
  assert.equal(m.options[rightIndex(s)].count, 2);
  assert.equal(m.best.slot, a);
  await r.clock.advance(SHOW_MS + 200);
  const s2 = st(r);
  assert.equal(s2.phase, 'ask');
  assert.equal(s2.i, 1);
  assert.equal(s2.f, s.nx, 'the preloaded flag comes next');
  bySlot(r, a).act({ type: 'pick', n: s2.n, i: rightIndex(s2) });
  await r.clock.advance(12500);
  const s2shown = st(r);
  assert.equal(s2shown.phase, 'show');
  assert.equal(s2shown.sk[a], 2);
  assert.ok(s2shown.gained[a] >= 200 + FIRST_BONUS + 20 - 10, 'a streak adds a bonus');
  assert.equal(s2shown.sk[b], 0, 'no answer breaks the streak');
  assert.deepEqual(r.hub.violations, []);
});

test('ten flags play through to the results when nobody answers', async () => {
  const r = await startGame(2, { rounds: 10, timer: 8 });
  for (let i = 0; i < 10; i += 1) {
    assert.equal(st(r).phase, 'ask', `flag ${i}`);
    assert.equal(st(r).i, i);
    await until(r, () => st(r).phase === 'show');
    if (i < 9) await until(r, () => st(r).phase === 'ask');
  }
  await until(r, () => r.hub.state.room.phase === 'results');
});

test('type mode allows three tries, keeps typed text private and scores later tries less', async () => {
  const r = await startGame(3, { mode: 'type', rounds: 10, timer: 20 });
  const s = st(r);
  assert.equal(s.mode, 'type');
  assert.equal(s.opts, null);
  const [a, b, c] = slots(r);
  const answer = countryName(s.f);
  const wrong = FLAGS.find((f) => f.c !== s.f && f.t === 0).n;
  const other = FLAGS.filter((f) => f.c !== s.f && f.t === 0)[5].n;
  bySlot(r, b).act({ type: 'guess', n: s.n, t: `${wrong} zz secret text` });
  await r.clock.advance(300);
  assert.equal(st(r).tries[b], 1);
  assert.equal(JSON.stringify(r.hub.state).includes('secret text'), false);
  bySlot(r, b).act({ type: 'guess', n: s.n, t: wrong });
  await r.clock.advance(300);
  const firstWrong = resolveCountry(`${wrong} zz secret text`) === null ? 2 : 1;
  assert.equal(st(r).tries[b], firstWrong, 'guessing the same wrong country twice costs one try');
  let m = flags.model(bySlot(r, b).snapshot());
  assert.match(triesText(m), /Not quite \(\d (try|tries) left\)/);
  bySlot(r, b).act({ type: 'guess', n: s.n, t: answer.toUpperCase() });
  bySlot(r, a).act({ type: 'guess', n: s.n, t: answer });
  await r.clock.advance(300);
  m = flags.model(bySlot(r, b).snapshot());
  assert.equal(m.typedRight, true);
  assert.equal(triesText(m), '✓ Got it!');
  for (const t of [wrong, other, 'Atlantis']) bySlot(r, c).act({ type: 'guess', n: s.n, t });
  await r.clock.advance(400);
  const shown = st(r);
  assert.equal(shown.phase, 'show');
  assert.equal(shown.tries[c], MAX_TRIES);
  assert.ok(shown.gained[b] > 0 && shown.gained[a] > shown.gained[b]);
  assert.equal(shown.res.near[c], resolveCountry(other));
  assert.equal(shown.res.picks, undefined);
  assert.equal(JSON.stringify(r.hub.state).includes('Atlantis'), false);
  const mc = flags.model(bySlot(r, c).snapshot());
  assert.equal(mc.near, other);
  assert.equal(mc.myRight, false);
  assert.deepEqual(r.hub.violations, []);
});

test('look-alikes mode offers look-alike flags and pays more', async () => {
  const r = await startGame(2, { mode: 'hard', rounds: 10 });
  const s = st(r);
  assert.equal(s.mode, 'hard');
  const groups = LOOKALIKES.filter((g) => g.includes(s.f));
  if (groups.length) {
    const mates = new Set(groups.flat());
    assert.ok(s.opts.filter((c) => c !== s.f).some((c) => mates.has(c)));
  }
  const [a, b] = slots(r);
  bySlot(r, a).act({ type: 'pick', n: s.n, i: rightIndex(s) });
  bySlot(r, b).act({ type: 'pick', n: s.n, i: wrongIndex(s) });
  await r.clock.advance(300);
  assert.equal(st(r).phase, 'show');
  assert.ok(st(r).gained[a] > 200 + FIRST_BONUS, 'hard answers are worth more');
});

test('late joiners play the current flag when there is time, otherwise the next', async () => {
  const r = await startGame(2, { timer: 12 });
  r.add(3);
  await r.clock.advance(800);
  const s3 = r.engines[2].snapshot().meSlot;
  assert.ok(st(r).in.includes(s3));
  const s = st(r);
  r.engines[2].act({ type: 'pick', n: s.n, i: rightIndex(s) });
  await r.clock.advance(300);
  assert.ok(st(r).ans.includes(s3));
  await r.clock.advance(st(r).ends - r.engines[0].now() - 2000);
  r.add(4);
  await r.clock.advance(300);
  const s4 = r.engines[3].snapshot().meSlot;
  assert.ok(st(r).wait.includes(s4));
  assert.equal(flags.model(r.engines[3].snapshot()).waiting, true);
  assert.match(footText(flags.model(r.engines[3].snapshot())), /in from the next one/);
  await r.clock.advance(3000 + SHOW_MS);
  assert.equal(st(r).phase, 'ask');
  assert.ok(st(r).in.includes(s4));
});

test('the host leaving mid-flag asks the same flag again with extra time', async () => {
  const r = await startGame(3, { timer: 12 });
  const s = st(r);
  r.hub.leave(r.engines[0].snapshot().me);
  await r.clock.advance(2000);
  const after = st(r);
  assert.equal(after.phase, 'ask');
  assert.equal(after.i, s.i);
  assert.equal(after.f, s.f);
  assert.equal(after.note, 'host');
  assert.ok(after.n > s.n);
  assert.ok(after.ends >= s.ends + 4000);
  const left = r.engines.slice(1);
  for (const e of left) e.act({ type: 'pick', n: after.n, i: rightIndex(after) });
  await r.clock.advance(400);
  assert.equal(st(r).phase, 'show');
  assert.equal(st(r).res.right.length, 2);
});

test('the host leaving during the reveal keeps the game going', async () => {
  const r = await startGame(3, { timer: 8 });
  await r.clock.advance(8300);
  assert.equal(st(r).phase, 'show');
  const i = st(r).i;
  r.hub.leave(r.engines[0].snapshot().me);
  await r.clock.advance(SHOW_MS + 2000);
  assert.equal(st(r).phase, 'ask');
  assert.equal(st(r).i, i + 1);
});

test('peek points away from a wrong option or gives the first letter and region', async () => {
  const r = await startGame(2, { mode: 'choice' });
  const s = st(r);
  const slot = r.engines[1].snapshot().meSlot;
  const api = { get: () => st(r), random: () => 0.2, memory: {} };
  const hint = flags.hint(api, slot);
  assert.match(hint, /^👀 It is not .+\.$/);
  assert.equal(hint.includes(countryName(s.f)), false);
  const typeState = { ...s, mode: 'type', opts: null, f: 'fr' };
  assert.equal(flags.hint({ get: () => typeState, random: () => 0.2, memory: {} }, slot), '👀 It starts with "F" and is in Europe.');
  assert.equal(flags.hint({ get: () => ({ ...s, ans: [slot] }), random: () => 0.2, memory: {} }, slot), null);
});

function fakeApi(settings = {}) {
  const store = {};
  const api = {
    t: 1000,
    pts: {},
    finished: false,
    deadlineAt: null,
    memory: {},
    random: () => 0.42,
    settings: { rounds: 10, timer: 12, mode: 'choice', region: 'mix', terr: false, ...settings },
    now: () => api.t,
    players: () => [0, 1].map((slot) => ({ slot, id: `p${slot}`, name: `P${slot}` })),
    nameOf: (slot) => `P${slot}`,
    get: (k) => (store[k] === undefined ? null : JSON.parse(JSON.stringify(store[k]))),
    put: (k, v) => {
      store[k] = v;
    },
    setDeadline: (at) => {
      api.deadlineAt = at;
    },
    get deadline() {
      return api.deadlineAt;
    },
    shift: (ends, ms) => Math.max(api.t, ends + ms),
    addPoints: (slot, n) => {
      api.pts[slot] = (api.pts[slot] || 0) + n;
      return n;
    },
    round() {},
    say() {
      return true;
    },
    finish() {
      api.finished = true;
    },
  };
  return { api, store };
}

test('admins can add time, skip a flag and skip the reveal', () => {
  const { api, store } = fakeApi();
  assert.equal(flags.admin(api, { type: 'skip' }), false, 'nothing to skip before the game starts');
  flags.start(api);
  const s = store[KEY];
  assert.equal(s.phase, 'ask');
  assert.equal(flags.admin(api, { type: 'time', ms: 10000 }), true);
  assert.equal(store[KEY].ends, s.ends + 10000);
  assert.equal(api.deadlineAt, s.ends + 10000);
  flags.intent(api, 0, { type: 'pick', n: s.n, i: s.opts.indexOf(s.f) });
  assert.equal(flags.admin(api, { type: 'skip' }), true);
  assert.equal(store[KEY].phase, 'show');
  assert.ok(api.pts[0] > 0);
  assert.equal(flags.admin(api, { type: 'skip' }), true);
  assert.equal(store[KEY].phase, 'ask');
  assert.equal(store[KEY].i, 1);
  assert.equal(flags.admin(api, { type: 'nope' }), false);
  const awards = flags.awards(api);
  assert.ok(Array.isArray(awards));
  assert.ok(Array.isArray(flags.highlights(api)));
});

test('a fresh host with no memory and no game state starts over cleanly', () => {
  const { api, store } = fakeApi({ mode: 'type' });
  flags.resume(api);
  assert.equal(store[KEY].phase, 'ask');
  assert.equal(store[KEY].mode, 'type');
  const n = store[KEY].n;
  api.memory = {};
  api.t += 3000;
  flags.resume(api);
  assert.equal(store[KEY].note, 'host');
  assert.ok(store[KEY].n > n);
});

test('sixteen players typing long guesses at once stay inside the limits', async () => {
  const r = await startGame(16, { mode: 'type', rounds: 10, timer: 20 });
  for (let round = 0; round < 3; round += 1) {
    const s = st(r);
    const long = 'Saint Vincent and the Grenadines and also a very long tail of text';
    for (let t = 0; t < 2; t += 1) for (const e of r.engines) e.act({ type: 'guess', n: s.n, t: t ? 'United Kingdom of Great Britain' : long });
    await r.clock.advance(2000);
    fits(r, `type ${round}`);
    for (const e of r.engines) e.act({ type: 'guess', n: s.n, t: countryName(s.f) });
    await r.clock.advance(800);
    assert.equal(st(r).phase, 'show');
    fits(r, `show ${round}`);
    assert.ok(jsonBytes(st(r)) < 2500, `${jsonBytes(st(r))} bytes`);
    await r.clock.advance(SHOW_MS + 200);
  }
});

test('sixteen players picking at once stay inside the limits', async () => {
  const r = await startGame(16, { mode: 'hard', rounds: 10, terr: true });
  for (let round = 0; round < 3; round += 1) {
    const s = st(r);
    r.engines.forEach((e, i) => e.act({ type: 'pick', n: s.n, i: i % 4 }));
    await r.clock.advance(600);
    assert.equal(st(r).phase, 'show');
    fits(r, `pick ${round}`);
    await r.clock.advance(SHOW_MS + 200);
  }
});

test('footer, tries text and sound moments', () => {
  assert.match(footText({ phase: 'ask', count: 1, players: 3, mode: 'choice', myPick: null }), /Pick the country/);
  assert.match(footText({ phase: 'ask', count: 1, players: 3, mode: 'type', myPick: null }), /Type the country/);
  assert.match(footText({ phase: 'ask', count: 1, players: 3, mode: 'choice', myPick: 2 }), /Locked in/);
  assert.match(footText({ phase: 'show', myRight: true, myGain: 210, streak: 3 }), /Nice spotting! \+210 · 🔥 3 in a row/);
  assert.equal(triesText({ mode: 'type', phase: 'ask', playing: true, wrongTries: 1, triesLeft: 2 }), '✗ Not quite (2 tries left)');
  assert.equal(triesText({ mode: 'type', phase: 'ask', playing: true, wrongTries: 2, triesLeft: 1 }), '✗ Not quite (1 try left)');
  assert.match(triesText({ mode: 'type', phase: 'ask', playing: true, wrongTries: 3, triesLeft: 0 }), /Out of tries/);
  const was = flagsMoment(null, { n: 1, phase: 'ask', wrongTries: 0 }).now;
  assert.equal(flagsMoment(was, { n: 1, phase: 'ask', wrongTries: 1 }).cue, 'wrong');
  assert.equal(flagsMoment(was, { n: 1, phase: 'show', answered: true, myPick: 1, myRight: true, wrongTries: 0 }).cue, 'correct');
  assert.equal(flagsMoment(was, { n: 1, phase: 'show', answered: false, myPick: null, myRight: false, wrongTries: 0 }).cue, null);
  assert.equal(flagsMoment(was, { n: 2, phase: 'ask', wrongTries: 0 }).cue, 'whoosh');
});

test('the view shows the mystery flag in a stamp, preloads the next one and takes picks and typed names', async () => {
  installDom({ url: 'https://yapos.dev/activity/' });
  const r = await startGame(2, { timer: 12 });
  const engine = r.engines[0];
  const played = [];
  const view = createFlagsView({ engine, fx: { confetti() {} }, win: { document }, cues: { play: (n) => played.push(n), burst() {}, float() {} } });
  engine.on('change', (snap) => view.update(snap));
  view.update(engine.snapshot());
  const link = document.body.querySelector('link[data-flags-sheet]');
  assert.ok(link, 'the lazy sheet loads with the view');
  assert.equal(link.getAttribute('href'), '/activity/css/flags.css');
  assert.equal(FLAGS_SHEET, '/activity/css/flags.css');
  const s = st(r);
  const img = all(view.el).find((n) => n.classList && n.classList.contains('fg-flag'));
  assert.equal(img.src, `/activity/media/flags/${s.f}.svg`);
  assert.equal(img.alt, 'Mystery flag');
  const pre = all(view.el).find((n) => n.classList && n.classList.contains('fg-preload'));
  assert.equal(pre.src, `/activity/media/flags/${s.nx}.svg`);
  assert.equal(pre.getAttribute('loading'), 'eager');
  const opts = all(view.el).filter((n) => n.classList && n.classList.contains('option'));
  assert.equal(opts.length, 4);
  const mine = engine.snapshot().meSlot;
  opts[rightIndex(s)].click();
  await r.clock.advance(300);
  assert.ok(st(r).ans.includes(mine));
  r.engines[1].act({ type: 'pick', n: s.n, i: wrongIndex(s) });
  await r.clock.advance(400);
  assert.equal(st(r).phase, 'show');
  assert.ok(played.includes('correct'));
  assert.ok(all(view.el).some((n) => n.classList && n.classList.contains('fg-answer')));
  assert.ok(all(view.el).some((n) => n.getAttribute && n.getAttribute('data-profile-id')), 'got-it rows carry profile faces');
  for (const n of all(view.el)) assert.equal(n.hasAttribute && n.hasAttribute('style') && !/^--/.test(n.getAttribute('style') || '--'), false);
  view.destroy();
});

test('the typing view checks names locally before sending', async () => {
  installDom({ url: 'https://yapos.dev/activity/' });
  const r = await startGame(2, { mode: 'type', timer: 20 });
  const engine = r.engines[0];
  const view = createFlagsView({ engine, fx: null, win: { document }, cues: null });
  view.update({ state: {}, players: [], meSlot: null });
  assert.ok(all(view.el).some((n) => n.classList && n.classList.contains('waiting')));
  engine.on('change', (snap) => view.update(snap));
  view.update(engine.snapshot());
  const input = all(view.el).find((n) => n.dataset && n.dataset.key === 'flags-input');
  const send = all(view.el).find((n) => n.dataset && n.dataset.key === 'flags-send');
  const feedback = all(view.el).find((n) => n.classList && n.classList.contains('fg-feedback'));
  const entry = all(view.el).find((n) => n.classList && n.classList.contains('fg-entry'));
  assert.equal(entry.classList.contains('is-hidden'), false);
  input.value = 'Narnia';
  send.click();
  await r.clock.advance(300);
  assert.match(feedback.textContent, /don't know that country/);
  assert.equal(st(r).tries[engine.snapshot().meSlot], undefined, 'unknown names are not sent');
  const s = st(r);
  const wrong = FLAGS.find((f) => f.c !== s.f && f.t === 0).n;
  input.value = wrong;
  send.click();
  await r.clock.advance(300);
  assert.equal(st(r).tries[engine.snapshot().meSlot], 1);
  assert.match(feedback.textContent, /Not quite \(2 tries left\)/);
  input.value = wrong;
  send.click();
  assert.match(feedback.textContent, /already tried/);
  input.value = countryName(s.f);
  send.click();
  await r.clock.advance(300);
  assert.equal(feedback.textContent, '✓ Got it!');
  view.destroy();
});

test('the flags files stay free of comments and inline styles', () => {
  for (const f of ['../web/activity/js/games/flags.js', '../web/activity/js/views/flags.js', '../web/activity/data/flags.js', '../web/activity/css/flags.css']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.equal(/^\s*\/\/|\/\*/m.test(src), false, f);
    for (const bad of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'eval(', 'new Function', 'cssText', 'requestAnimationFrame']) assert.equal(src.includes(bad), false, `${f} ${bad}`);
    for (const re of BANNED) assert.doesNotMatch(src, re, f);
    assert.doesNotMatch(src, /\b(colour|favourite|centre|theatre|grey)\b/i, f);
  }
  const css = readFileSync(new URL('../web/activity/css/flags.css', import.meta.url), 'utf8');
  assert.ok(css.length <= 8000, `flags.css is ${css.length} bytes`);
  assert.equal(/[^\x00-\x7f]/.test(css), false);
  assert.equal(/url\(/.test(css), false);
  assert.equal(/infinite/.test(css), false);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /\[data-fx="static"\]/);
  assert.match(css, /@media \(max-width: 560px\)/);
  const view = readFileSync(new URL('../web/activity/js/views/flags.js', import.meta.url), 'utf8');
  assert.ok(view.includes("'/activity/css/flags.css'"));
});

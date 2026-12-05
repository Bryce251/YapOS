import { FLAGS, REGIONS, LOOKALIKES } from '../../data/flags.js';
import { shuffle } from '../engine.js';
import { plainKey, editDistance, cleanText } from '../text.js';
import { mask, unmask } from './draw.js';
import { face } from './trivia.js';
import { award, roundAt, say, streak, bump, prize, bestStreak, keep, reel, list, nameOf, funMem } from './funkit.js';

export const KEY = 'flags';
export const FLAG_PATH = '/activity/media/flags/';
export const SHOW_MS = 3500;
export const LATE_MIN_MS = 4000;
export const RESUME_MS = 5000;
export const MAX_TRIES = 3;
export const TRY_FACTOR = Object.freeze([1, 0.6, 0.3]);
export const MODE_MULT = Object.freeze({ choice: 1, hard: 1.25, type: 1.5 });
export const FIRST_BONUS = 25;
export const STREAK_STEP = 20;
export const STREAK_CAP = 5;
export const GUESS_MAX = 48;
export const MIX = 'mix';
export const MODES = Object.freeze(['choice', 'type', 'hard']);

const BY_CODE = new Map(FLAGS.map((f, i) => [f.c, { ...f, i }]));
const REGION_BY_ID = new Map(REGIONS.map((r) => [r.id, r]));
const CODE_RE = /^[a-z]{2}(-[a-z]{3})?$/;

const NOBODY = [
  '🗺️ Nobody spotted {c}. Time to dust off the atlas!',
  '🧭 {c} slipped past everyone. Sneaky flag!',
  '📮 Return to sender: nobody knew {c}.',
];
const EVERYONE = [
  '🌍 Everyone knew {c}. Too easy!',
  '✈️ The whole room has clearly been to {c}.',
  '🎒 {c}? Everybody packed for that one.',
];
const SPEEDY = [
  '⚡ {a} spotted {c} in {s}. Lightning fingers!',
  '🏁 {a} named {c} in just {s}.',
  '📸 {a} recognized {c} in a snap: {s}.',
];

export function flagSrc(code) {
  return typeof code === 'string' && CODE_RE.test(code) ? `${FLAG_PATH}${code}.svg` : null;
}

export function flagInfo(code) {
  return BY_CODE.get(code) || null;
}

export function countryName(code) {
  const f = BY_CODE.get(code);
  return f ? f.n : '?';
}

export function regionOf(code) {
  const f = BY_CODE.get(code);
  return f ? REGION_BY_ID.get(f.r) || null : null;
}

export function guessKey(raw) {
  return plainKey(cleanText(raw, GUESS_MAX)).replace(/ /g, '');
}

export function allowanceFor(len) {
  if (len < 5) return 0;
  if (len <= 8) return 1;
  return 2;
}

let INDEX = null;

function index() {
  if (INDEX) return INDEX;
  const exact = new Map();
  const all = [];
  for (const f of FLAGS) {
    const seen = new Set();
    for (const name of [f.n, ...f.a]) {
      const k = guessKey(name);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      if (!exact.has(k)) exact.set(k, f.c);
      else if (exact.get(k) !== f.c) exact.set(k, null);
      all.push([k, f.c]);
    }
  }
  INDEX = { exact, all };
  return INDEX;
}

export function nameKeys() {
  return index().all.slice();
}

export function resolveCountry(raw) {
  if (typeof raw !== 'string') return null;
  const k = guessKey(raw);
  if (!k) return null;
  const { exact, all } = index();
  if (exact.has(k)) return exact.get(k);
  const allow = allowanceFor(k.length);
  if (!allow) return null;
  const best = new Map();
  for (const [key, code] of all) {
    const d = editDistance(k, key, allow);
    if (d > allow) continue;
    if (!best.has(code) || d < best.get(code)) best.set(code, d);
  }
  if (!best.size) return null;
  const low = Math.min(...best.values());
  const hits = [...best].filter(([, d]) => d === low).map(([c]) => c);
  return hits.length === 1 ? hits[0] : null;
}

export function poolFor({ region = MIX, territories = false } = {}) {
  const pool = FLAGS.filter((f) => (territories || f.t === 0) && (!region || region === MIX || f.r === region));
  return pool.length ? pool : FLAGS.filter((f) => f.t === 0);
}

export function buildDeck(n, opts = {}, random = Math.random) {
  const count = Math.max(1, Math.floor(Number(n) || 1));
  return shuffle(poolFor(opts), random)
    .slice(0, count)
    .map((f) => f.c);
}

function colKey(f) {
  return f.col.split('').sort().join('');
}

function overlap(a, b) {
  let n = 0;
  for (const c of new Set(a.col)) if (b.col.includes(c)) n += 1;
  return n;
}

export function choicesFor(code, mode = 'choice', random = Math.random, { territories = false } = {}) {
  const me = BY_CODE.get(code);
  if (!me) return null;
  const pool = FLAGS.filter((f) => f.c !== code && (territories || f.t === 0));
  const inPool = new Set(pool.map((f) => f.c));
  const tiers = [];
  if (mode === 'hard') {
    const group = [];
    for (const g of LOOKALIKES) if (g.includes(code)) for (const c of g) if (c !== code && inPool.has(c) && !group.includes(c)) group.push(c);
    tiers.push(shuffle(group, random));
    const ck = colKey(me);
    tiers.push(shuffle(pool.filter((f) => f.r === me.r && colKey(f) === ck), random).map((f) => f.c));
    tiers.push(shuffle(pool.filter((f) => colKey(f) === ck), random).map((f) => f.c));
    tiers.push(
      shuffle(pool.filter((f) => f.r === me.r), random)
        .sort((a, b) => overlap(me, b) - overlap(me, a))
        .map((f) => f.c),
    );
  } else {
    tiers.push(shuffle(pool.filter((f) => f.r === me.r), random).map((f) => f.c));
  }
  tiers.push(shuffle(pool, random).map((f) => f.c));
  const picked = [];
  for (const tier of tiers) {
    for (const c of tier) {
      if (picked.length >= 3) break;
      if (!picked.includes(c)) picked.push(c);
    }
  }
  return shuffle([code, ...picked], random);
}

export function streakBonus(n) {
  return n >= 2 ? Math.min(STREAK_CAP, n - 1) * STREAK_STEP : 0;
}

export function pointsFor(msLeft, msTotal, mode = 'choice', tries = 0, streakNow = 0) {
  const total = Math.max(1, Number(msTotal) || 1);
  const frac = Math.min(1, Math.max(0, (Number(msLeft) || 0) / total));
  const mult = MODE_MULT[mode] || 1;
  const factor = TRY_FACTOR[mode === 'type' ? Math.max(0, Math.floor(Number(tries) || 0)) : 0] ?? 0;
  if (!factor) return 0;
  return Math.round((100 + 100 * frac) * mult * factor) + streakBonus(streakNow);
}

function modeOf(api) {
  const m = api.settings && api.settings.mode;
  return MODES.includes(m) ? m : 'choice';
}

function codeAt(st, i) {
  const f = FLAGS[unmask(st.deck[i], st.k)];
  return f ? f.c : null;
}

function inPlay(st) {
  return Array.isArray(st.in) ? st.in : [];
}

function fresh(api, st) {
  const cur = api.memory.cur;
  return cur && cur.n === st.n ? cur : null;
}

function pick(api, lines) {
  return lines[Math.floor(api.random() * lines.length) % lines.length];
}

function ask(api, st0, i, note = null, endsAt = null) {
  const code = codeAt(st0, i);
  if (!code) return next(api, { ...st0, i });
  const prev = api.get(KEY);
  const n = (prev && prev.n ? prev.n : 0) + 1;
  const mode = st0.mode || modeOf(api);
  const starts = api.now();
  const ends = endsAt || starts + (Number(api.settings.timer) || 12) * 1000;
  const opts = mode === 'type' ? null : choicesFor(code, mode, api.random, { territories: Boolean(api.settings.terr) });
  api.memory.cur = { n, right: {}, picks: {}, near: {}, tried: {} };
  roundAt(api, i + 1, st0.deck.length);
  api.put(KEY, {
    v: 1,
    n,
    k: st0.k,
    deck: st0.deck,
    i,
    total: st0.deck.length,
    mode,
    phase: 'ask',
    f: code,
    opts,
    nx: i + 1 < st0.deck.length ? codeAt(st0, i + 1) : null,
    in: api.players().map((p) => p.slot),
    wait: [],
    ans: [],
    tries: {},
    sk: (prev && prev.sk) || st0.sk || {},
    res: null,
    gained: {},
    note,
    starts,
    ends,
  });
  api.setDeadline(ends);
  return undefined;
}

function next(api, st) {
  if (st.i + 1 < st.deck.length && api.players().length) return ask(api, st, st.i + 1);
  return api.finish();
}

function show(api) {
  const st = api.get(KEY);
  if (!st || st.phase !== 'ask') return;
  const cur = fresh(api, st) || { right: {}, picks: {}, near: {} };
  const total = Math.max(1, st.ends - st.starts);
  const right = Object.entries(cur.right)
    .map(([slot, r]) => [Number(slot), Math.max(0, r.at - st.starts), r.tries || 0, r.at])
    .filter(([slot]) => Number.isInteger(slot))
    .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const best = right.length ? right[0][0] : null;
  const sk = { ...(st.sk || {}) };
  const gained = {};
  const hits = new Set(right.map((r) => r[0]));
  for (const [slot, ms, tries, at] of right) {
    const run = (Number(sk[slot]) || 0) + 1;
    sk[slot] = run;
    streak(api, slot, true);
    let pts = pointsFor(st.ends - at, total, st.mode, tries, run);
    if (slot === best) pts += FIRST_BONUS;
    gained[slot] = award(api, slot, pts);
    bump(api, 'right', slot);
    if (ms < total / 4) bump(api, 'quick', slot);
  }
  if (best !== null) bump(api, 'first', best);
  for (const slot of inPlay(st)) {
    if (hits.has(slot)) continue;
    if (sk[slot] >= 3) say(api, 'custom', { text: `💨 ${nameOf(api, slot)}'s streak of ${sk[slot]} blew away.` });
    sk[slot] = 0;
    streak(api, slot, false);
  }
  const country = countryName(st.f);
  const live = inPlay(st).filter((s) => api.players().some((p) => p.slot === s));
  if (!right.length && live.length) say(api, 'custom', { text: pick(api, NOBODY).replace('{c}', country) });
  else if (right.length >= 3 && live.every((s) => hits.has(s))) say(api, 'custom', { text: pick(api, EVERYONE).replace('{c}', country) });
  else if (best !== null && right[0][1] < 2000) {
    const secs = `${(right[0][1] / 1000).toFixed(1)} s`;
    say(api, 'custom', { text: pick(api, SPEEDY).replace('{a}', nameOf(api, best)).replace('{c}', country).replace('{s}', secs) });
    keep(api, `${nameOf(api, best)} named ${country} in ${secs}.`, best, Math.max(0, 5 - right[0][1] / 1000));
  }
  const res = { a: st.f, right: right.map(([slot, ms]) => [slot, ms]), best };
  if (st.mode === 'type') {
    const near = {};
    for (const [slot, code] of Object.entries(cur.near || {})) if (!hits.has(Number(slot)) && BY_CODE.has(code)) near[slot] = code;
    res.near = near;
  } else {
    const picks = {};
    for (const [slot, i] of Object.entries(cur.picks || {})) if (Number.isInteger(i)) picks[slot] = i;
    res.picks = picks;
  }
  api.memory.cur = null;
  const starts = api.now();
  const ends = starts + SHOW_MS;
  api.put(KEY, { ...st, phase: 'show', sk, res, gained, starts, ends });
  api.setDeadline(ends);
}

function everyoneAnswered(api, st) {
  const live = api.players().map((p) => p.slot).filter((s) => inPlay(st).includes(s));
  return live.length > 0 && live.every((s) => st.ans.includes(s));
}

function admit(api, st, slot) {
  if (!Number.isInteger(slot) || st.phase !== 'ask') return false;
  if (!Array.isArray(st.in)) st.in = [];
  if (!Array.isArray(st.wait)) st.wait = [];
  if (st.in.includes(slot) || st.wait.includes(slot)) return false;
  if (st.ends - api.now() >= LATE_MIN_MS) st.in.push(slot);
  else st.wait.push(slot);
  return true;
}

function ready(api, st, slot, action) {
  if (!st || st.phase !== 'ask' || !action || action.n !== st.n) return null;
  if (api.now() > st.ends) return null;
  const cur = fresh(api, st);
  if (!cur) return null;
  if (!inPlay(st).includes(slot)) {
    const admitted = api.players().some((p) => p.slot === slot) && admit(api, st, slot);
    if (!inPlay(st).includes(slot)) {
      if (admitted) api.put(KEY, st);
      return null;
    }
  }
  if (st.ans.includes(slot)) return null;
  return cur;
}

function onPick(api, slot, action) {
  const st = api.get(KEY);
  if (!st || st.mode === 'type') return;
  const i = action.i;
  if (!Number.isInteger(i) || !Array.isArray(st.opts) || i < 0 || i >= st.opts.length) return;
  const cur = ready(api, st, slot, action);
  if (!cur) return;
  cur.picks[slot] = i;
  if (st.opts[i] === st.f) cur.right[slot] = { at: api.now(), tries: 0 };
  st.ans.push(slot);
  api.put(KEY, st);
  if (everyoneAnswered(api, st)) show(api);
}

function onGuess(api, slot, action) {
  const st = api.get(KEY);
  if (!st || st.mode !== 'type' || typeof action.t !== 'string') return;
  const cur = ready(api, st, slot, action);
  if (!cur) return;
  const code = resolveCountry(action.t);
  const tried = cur.tried[slot] || (cur.tried[slot] = []);
  if (code && code !== st.f && tried.includes(code)) return;
  if (code === st.f) {
    cur.right[slot] = { at: api.now(), tries: Number(st.tries[slot]) || 0 };
    st.ans.push(slot);
  } else {
    if (code) {
      tried.push(code);
      cur.near[slot] = code;
    }
    const used = (Number(st.tries[slot]) || 0) + 1;
    st.tries[slot] = used;
    if (used >= MAX_TRIES) st.ans.push(slot);
  }
  api.put(KEY, st);
  if (everyoneAnswered(api, st)) show(api);
}

function settingOptions(values, label) {
  return values.map((v) => ({ value: v, label: label(v) }));
}

const flags = {
  id: 'flags',
  name: 'Flag Spotter',
  emoji: '🗺️',
  category: 'quiz',
  blurb: 'A flag flashes up. Name the country before everyone else. Keep your streak alive!',
  howTo: [
    'A flag appears for everyone at once.',
    'Pick the country, or type it in Type mode. Spelling slips are okay.',
    'Faster right answers score more. Streaks add a bonus.',
    'Look-alikes mode only offers flags that look almost the same. Good luck!',
  ],
  minPlayers: 1,
  keys: [KEY],
  cards: ['swap', 'double', 'peek'],
  settings: [
    { id: 'rounds', label: 'Flags', type: 'choice', options: settingOptions([10, 15, 20], String), default: 10 },
    { id: 'timer', label: 'Time per flag', type: 'choice', options: settingOptions([8, 12, 15, 20], (v) => `${v} s`), default: 12 },
    {
      id: 'mode',
      label: 'How to answer',
      type: 'choice',
      options: [
        { value: 'choice', label: 'Pick from 4' },
        { value: 'type', label: 'Type the name' },
        { value: 'hard', label: 'Look-alikes' },
      ],
      default: 'choice',
    },
    {
      id: 'region',
      label: 'Flags from',
      type: 'choice',
      options: [{ value: MIX, label: '🌐 Everywhere' }].concat(REGIONS.map((r) => ({ value: r.id, label: `${r.emoji} ${r.name}` }))),
      default: MIX,
    },
    { id: 'terr', label: 'Include territories', type: 'toggle', default: false },
  ],

  start(api) {
    const k = 1 + Math.floor(api.random() * 65534);
    const deck = buildDeck(api.settings.rounds, { region: api.settings.region, territories: Boolean(api.settings.terr) }, api.random).map((c) => mask(BY_CODE.get(c).i, k));
    ask(api, { deck, k, mode: modeOf(api), sk: {} }, 0);
  },

  intent(api, slot, action) {
    if (!action) return;
    if (action.type === 'pick') onPick(api, slot, action);
    else if (action.type === 'guess') onGuess(api, slot, action);
  },

  hint(api, slot) {
    const st = api.get(KEY);
    if (!st || st.phase !== 'ask' || st.ans.includes(slot)) return null;
    if (st.mode === 'type') {
      const f = BY_CODE.get(st.f);
      const region = regionOf(st.f);
      if (!f || !region) return null;
      const letter = plainKey(f.n).charAt(0).toUpperCase();
      return `👀 It starts with "${letter}" and is in ${region.name}.`;
    }
    const wrong = (st.opts || []).filter((c) => c !== st.f);
    if (!wrong.length) return null;
    const c = wrong[Math.floor(api.random() * wrong.length) % wrong.length];
    return `👀 It is not ${countryName(c)}.`;
  },

  awards(api) {
    const hard = modeOf(api) === 'hard';
    const hot = bestStreak(api, 3);
    return list(
      hard
        ? prize(api, 'right', 'Look-alike expert', '🔍', (n) => `Told ${n} look-alike flags apart`, 2)
        : prize(api, 'right', 'Globetrotter', '🧳', (n) => `Spotted ${n} flags`, 2),
      hot ? { title: 'Hot streak', emoji: '🔥', who: hot.slots, why: `${hot.n} right in a row` } : null,
      prize(api, 'first', 'Quick draw', '⚡', (n) => (n > 1 ? `First to answer ${n} times` : 'First to answer once')),
    );
  },

  highlights(api) {
    return reel(api);
  },

  results() {
    return { extra: {} };
  },

  deadline(api) {
    const st = api.get(KEY);
    if (!st) return api.finish();
    if (st.phase === 'ask') return show(api);
    return next(api, st);
  },

  admin(api, action) {
    const st = api.get(KEY);
    if (!st || (st.phase !== 'ask' && st.phase !== 'show')) return false;
    if (action.type === 'skip') {
      flags.deadline(api);
      return true;
    }
    if (action.type === 'time') {
      const ends = api.shift(st.ends, action.ms);
      api.put(KEY, { ...st, ends });
      api.setDeadline(ends);
      return true;
    }
    return false;
  },

  resume(api) {
    const st = api.get(KEY);
    if (!st || !Array.isArray(st.deck)) return flags.start(api);
    const fx = funMem(api);
    for (const [slot, n] of Object.entries(st.sk || {})) if (!fx.run[slot]) fx.run[slot] = Number(n) || 0;
    if (st.phase === 'ask' && !fresh(api, st)) {
      const now = api.now();
      return ask(api, st, st.i, 'host', Math.max(st.ends, now) + RESUME_MS);
    }
    if (api.deadline === null) api.setDeadline(Math.max(api.now(), st.ends || api.now()));
    return undefined;
  },

  join(api, slot) {
    const st = api.get(KEY);
    if (st && admit(api, st, slot)) api.put(KEY, st);
  },

  roster(api) {
    const st = api.get(KEY);
    if (!st || st.phase !== 'ask') return;
    let added = false;
    for (const p of api.players()) if (admit(api, st, p.slot)) added = true;
    if (added) api.put(KEY, st);
    if (everyoneAnswered(api, st)) show(api);
  },

  model(snap, local = {}) {
    const st = snap.state[KEY];
    if (!st || typeof st.f !== 'string') return null;
    const mine = snap.meSlot;
    const bySlot = new Map(snap.players.filter((p) => p.slot !== null).map((p) => [p.slot, p]));
    const shown = st.phase === 'show';
    const res = shown && st.res ? st.res : null;
    const playing = mine !== null && inPlay(st).includes(mine);
    const waiting = mine !== null && Array.isArray(st.wait) && st.wait.includes(mine);
    const ans = Array.isArray(st.ans) ? st.ans : [];
    const answered = mine !== null && ans.includes(mine);
    const tries = Number((st.tries || {})[mine]) || 0;
    const localPick = local.n === st.n && Number.isInteger(local.pick) ? local.pick : null;
    const myPick = res && res.picks && Number.isInteger(res.picks[mine]) ? res.picks[mine] : localPick;
    const rightRow = res ? (res.right || []).find((r) => r[0] === mine) : null;
    const counts = {};
    if (res && res.picks) for (const i of Object.values(res.picks)) counts[i] = (counts[i] || 0) + 1;
    const options = Array.isArray(st.opts)
      ? st.opts.map((c, i) => ({
          i,
          name: countryName(c),
          mine: myPick === i,
          correct: res ? c === res.a : null,
          count: res && res.picks ? counts[i] || 0 : null,
        }))
      : null;
    const region = res ? regionOf(res.a) : null;
    const right = res
      ? (res.right || [])
          .map(([slot, ms]) => {
            const p = bySlot.get(slot);
            return p ? { ...face(p, mine), slot, ms, pts: Number((st.gained || {})[slot]) || 0, best: slot === res.best } : null;
          })
          .filter(Boolean)
      : [];
    const nearCode = res && res.near ? res.near[mine] : null;
    const typedRight = st.mode === 'type' && answered && tries < MAX_TRIES;
    return {
      phase: st.phase,
      n: st.n,
      number: st.i + 1,
      total: st.total,
      mode: st.mode,
      src: flagSrc(st.f),
      next: flagSrc(st.nx),
      starts: st.starts,
      ends: st.ends,
      note: st.note || null,
      playing,
      waiting,
      watching: !playing && !waiting,
      canAnswer: st.phase === 'ask' && playing && !answered && (st.mode === 'type' || localPick === null),
      answered,
      triesLeft: st.mode === 'type' ? Math.max(0, MAX_TRIES - tries) : null,
      wrongTries: tries,
      typedRight,
      options,
      myPick,
      streak: Number((st.sk || {})[mine]) || 0,
      count: ans.length,
      players: inPlay(st).filter((s) => bySlot.has(s) && bySlot.get(s).present).length,
      answeredBy: ans.map((s) => bySlot.get(s)).filter(Boolean).map((p) => face(p, mine)),
      answer: res ? countryName(res.a) : null,
      region: region ? `${region.emoji} ${region.name}` : null,
      right,
      best: right.find((r) => r.best) || null,
      myRight: Boolean(rightRow),
      myGain: Number((st.gained || {})[mine]) || 0,
      myMs: rightRow ? rightRow[1] : null,
      near: nearCode ? countryName(nearCode) : null,
    };
  },
};

export default flags;

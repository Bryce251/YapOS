import { NAME_SPARKS, SKETCH_SPARKS, SLOGAN_SPARKS, HOUSE_NAMES, HOUSE_SLOGANS, HOUSE_SKETCH_LABEL, CROWD_LINES, WIN_LINES } from '../../data/pitch.js';
import { shuffle } from '../engine.js';
import { cleanShared } from '../text.js';
import { seatBudget, seatKey, seatOf, validChunk, readSeat, seatRoom, SEAT_CHUNKS } from './ink.js';
import { seal, unseal } from './hottakes.js';
import { face } from './trivia.js';
import { timeSetting } from './drawfun.js';
import { award, roundAt, say, bump, prize, keep, reel, list, nameOf } from './funkit.js';

export const KEY = 'pitch';
export const INK_PREFIX = 'pitch.d.';
export const TXT_PREFIX = 'pitch.t.';
export const MIN_PLAYERS = 3;
export const MAX_SEATS = 12;
export const LATE_SEATS = 2;
export const NAME_MAX = 28;
export const SLOGAN_MAX = 60;
export const GRACE_MS = 1500;
export const SETTLE_MS = 1200;
export const PREP_MS = 6000;
export const VOTE_MS = 25000;
export const REVEAL_MS = 15000;
export const LOST_MS = 6000;
export const LATE_MIN_MS = 30000;
export const VOTE_POINTS = 100;
export const ROYALTY_POINTS = 25;
export const BEST_BONUS = 100;
export const FULL_BONUS = 30;
export const HID_MAX = 24;
export const KINDS = Object.freeze(['n', 'd', 's']);
export const MAKE_TIMES = Object.freeze([60, 90, 120, 150, 180]);
export const PITCH_TIMES = Object.freeze([30, 45, 60, 90]);
export const HOUSE_SKETCH = -1;

const SPARKS = [NAME_SPARKS, SKETCH_SPARKS, SLOGAN_SPARKS];

export function inkKey(seat, i = 0) {
  return seatKey(INK_PREFIX, seat, i);
}

export function textKeyOf(seat) {
  return `${TXT_PREFIX}${seat}`;
}

export function txtKey(k, seat) {
  return ((k * 40503 + (seat + 1) * 2654435761) >>> 0) & 0xffff;
}

export function seatInk(src, seat, k) {
  return readSeat(src, INK_PREFIX, seat, k);
}

export function budgetOf(st) {
  return st && Number.isInteger(st.b) && st.b > 0 ? st.b : seatBudget(st && Array.isArray(st.seats) ? st.seats.length : 1);
}

export function drawingId(run, r, seat) {
  return `fp.${run}.${r}.${seat}`;
}

export function textRef(run, r, seat, kind) {
  return `fp.${run}.${r}.${seat}.${kind}`;
}

export function houseName(code) {
  return HOUSE_NAMES[(-code - 1) % HOUSE_NAMES.length] || HOUSE_NAMES[0];
}

export function houseSlogan(code) {
  return HOUSE_SLOGANS[(-code - 1) % HOUSE_SLOGANS.length] || HOUSE_SLOGANS[0];
}

export function derange(n, random = Math.random) {
  if (n < 2) return Array.from({ length: Math.max(0, n) }, () => -1);
  for (let tries = 0; tries < 60; tries += 1) {
    const p = shuffle(Array.from({ length: n }, (_, i) => i), random);
    if (p.every((x, i) => x !== i)) return p;
  }
  const off = 1 + Math.floor(random() * (n - 1));
  return Array.from({ length: n }, (_, i) => (i + off) % n);
}

function distinct(pn, pd, ps) {
  return pn.every((x, i) => x !== pd[i] && x !== ps[i] && pd[i] !== ps[i]);
}

export function dealPieces(n, random = Math.random) {
  if (n < 4) return [derange(n, random), derange(n, random), derange(n, random)];
  for (let tries = 0; tries < 80; tries += 1) {
    const out = [derange(n, random), derange(n, random), derange(n, random)];
    if (distinct(...out)) return out;
  }
  const offs = shuffle(Array.from({ length: n - 1 }, (_, i) => i + 1), random).slice(0, 3);
  const order = shuffle(Array.from({ length: n }, (_, i) => i), random);
  const at = new Map(order.map((s, i) => [s, i]));
  return offs.map((off) => Array.from({ length: n }, (_, s) => order[(at.get(s) + off) % n]));
}

export function deal(n, has, live, random = Math.random) {
  const [pn, pd, ps] = dealPieces(n, random);
  const names = shuffle(HOUSE_NAMES.map((_, i) => i), random);
  const slogans = shuffle(HOUSE_SLOGANS.map((_, i) => i), random);
  let ni = 0;
  let si = 0;
  const ok = (kind, seat) => seat >= 0 && Boolean(has && has[kind] && has[kind][seat]);
  const order = shuffle(
    Array.from({ length: n }, (_, i) => i).filter((s) => live.has(s)),
    random,
  );
  return order.map((p) => [
    p,
    ok('n', pn[p]) ? pn[p] : -(1 + names[ni++ % names.length]),
    ok('d', pd[p]) ? pd[p] : HOUSE_SKETCH,
    ok('s', ps[p]) ? ps[p] : -(1 + slogans[si++ % slogans.length]),
  ]);
}

export function dealSparks(n, random = Math.random) {
  const lists = SPARKS.map((src) => shuffle(src.map((_, i) => i), random));
  return Array.from({ length: n }, (_, i) => lists.map((l) => l[i % l.length]));
}

export function freshSpark(sp, kindIx, current, random = Math.random) {
  const used = new Set((sp || []).map((x) => (Array.isArray(x) ? x[kindIx] : -1)));
  const all = SPARKS[kindIx].map((_, i) => i).filter((i) => i !== current);
  const free = all.filter((i) => !used.has(i));
  const pool = free.length ? free : all;
  return pool[Math.floor(random() * pool.length) % pool.length];
}

export function sparkText(kind, i) {
  const src = SPARKS[KINDS.indexOf(kind)];
  return src && Number.isInteger(i) && src[i] ? src[i] : '';
}

export function readTexts(get, st, seat) {
  const v = get(textKeyOf(seat));
  if (!v || typeof v !== 'object' || v.r !== st.r || !Number.isInteger(st.k)) return { n: '', s: '' };
  const key = txtKey(st.k, seat);
  return { n: unseal(v.n, key), s: unseal(v.s, key) };
}

function getter(src) {
  if (typeof src === 'function') return src;
  return (key) => (src && Object.prototype.hasOwnProperty.call(src, key) ? src[key] : null);
}

export function entryText(src, st, entry) {
  const get = getter(src);
  const n = entry[1] >= 0 ? readTexts(get, st, entry[1]).n : '';
  const s = entry[3] >= 0 ? readTexts(get, st, entry[3]).s : '';
  return { n: n || (entry[1] < 0 ? houseName(entry[1]) : HOUSE_NAMES[0]), s: s || (entry[3] < 0 ? houseSlogan(entry[3]) : HOUSE_SLOGANS[0]) };
}

export function tally(deck, votes) {
  const v = deck.map(() => 0);
  for (const d of Object.values(votes || {})) if (Number.isInteger(d) && d >= 0 && d < v.length) v[d] += 1;
  const top = Math.max(0, ...v);
  const win = top > 0 ? v.map((x, i) => (x === top ? i : -1)).filter((i) => i >= 0) : [];
  return { v, win };
}

function here(api) {
  return new Set(api.players().map((p) => p.slot));
}

function nonce(api) {
  return 1 + Math.floor(api.random() * 65534);
}

function clearKeys(api) {
  for (const k of api.keys()) if (k.startsWith(INK_PREFIX) || k.startsWith(TXT_PREFIX)) api.put(k, null);
}

function clearSeat(api, seat) {
  for (let i = 0; i < SEAT_CHUNKS; i += 1) if (api.get(inkKey(seat, i)) !== null) api.put(inkKey(seat, i), null);
}

function hiddenSet(st) {
  return new Set(Array.isArray(st && st.hid) ? st.hid : []);
}

function lineFor(api, lines, data) {
  const t = lines[Math.floor(api.random() * lines.length) % lines.length];
  return Object.entries(data).reduce((s, [k, v]) => s.split(`{${k}}`).join(v), t);
}

function addGain(gained, slot, n) {
  if (!n) return gained;
  return { ...gained, [slot]: (gained[slot] || 0) + n };
}

function openRound(api, st, r) {
  const live = [...here(api)];
  if (live.length < MIN_PLAYERS) return lose(api, st, 'few');
  const plays = { ...(st.plays || {}) };
  const order = shuffle(live, api.random).sort((a, b) => (plays[a] || 0) - (plays[b] || 0));
  const seats = order.slice(0, MAX_SEATS).sort((a, b) => a - b);
  for (const s of seats) plays[s] = (plays[s] || 0) + 1;
  clearKeys(api);
  roundAt(api, r + 1, st.rounds || 1);
  api.memory.cur = null;
  const starts = api.now();
  const ends = starts + api.settings.make * 1000;
  api.put(KEY, {
    v: 1,
    run: st.run,
    r,
    rounds: st.rounds,
    k: nonce(api),
    phase: 'make',
    seats,
    n0: seats.length,
    b: seatBudget(Math.min(MAX_SEATS, seats.length + LATE_SEATS)),
    sp: dealSparks(seats.length, api.random),
    rr: seats.map(() => 0),
    done: [],
    pass: 0,
    deck: [],
    at: 0,
    cur: null,
    hid: [],
    skip: [],
    voted: [],
    res: null,
    gained: {},
    wait: order.slice(MAX_SEATS).sort((a, b) => a - b),
    plays,
    note: null,
    starts,
    ends,
  });
  api.setDeadline(ends + GRACE_MS);
  return undefined;
}

function lose(api, st, note) {
  clearKeys(api);
  api.memory.cur = null;
  const starts = api.now();
  const ends = starts + LOST_MS;
  api.put(KEY, { ...st, v: 1, phase: 'lost', note, seats: Array.isArray(st.seats) ? st.seats : [], deck: [], cur: null, done: [], voted: [], res: null, pass: 0, starts, ends });
  api.setDeadline(ends);
  return undefined;
}

function liveSeats(api, st) {
  const live = here(api);
  return st.seats.map((s, i) => (live.has(s) ? i : -1)).filter((i) => i >= 0);
}

function settle(api, st) {
  const live = liveSeats(api, st);
  if (!live.length || !live.every((i) => st.done.includes(i))) return false;
  if (st.pass) return true;
  api.put(KEY, { ...st, pass: 1 });
  api.setDeadline(api.now() + SETTLE_MS);
  return true;
}

function writeText(api, st, seat, kind, text) {
  const cur = readTexts((k) => api.get(k), st, seat);
  const next = { ...cur, [kind]: text };
  if (next.n === cur.n && next.s === cur.s && api.get(textKeyOf(seat)) !== null) return;
  const key = txtKey(st.k, seat);
  api.put(textKeyOf(seat), next.n || next.s ? { r: st.r, n: seal(next.n, key), s: seal(next.s, key) } : null);
}

function closeMake(api) {
  const st = api.get(KEY);
  if (!st || st.phase !== 'make') return undefined;
  for (let i = 0; i < st.seats.length; i += 1) {
    for (let j = 0; j < SEAT_CHUNKS; j += 1) {
      const v = api.get(inkKey(i, j));
      if (v !== null && !validChunk(v, st.k)) api.put(inkKey(i, j), null);
    }
  }
  const live = here(api);
  if (live.size < MIN_PLAYERS) return lose(api, st, 'few');
  const get = (k) => api.get(k);
  const has = { n: [], d: [], s: [] };
  let gained = { ...(st.gained || {}) };
  st.seats.forEach((slot, seat) => {
    const t = readTexts(get, st, seat);
    has.n[seat] = Boolean(t.n);
    has.s[seat] = Boolean(t.s);
    has.d[seat] = seatInk(get, seat, st.k).s.length > 0;
    if (has.n[seat] && has.s[seat] && has.d[seat]) {
      gained = addGain(gained, slot, award(api, slot, FULL_BONUS));
      bump(api, 'full', slot);
    }
  });
  const liveSet = new Set(st.seats.map((s, i) => (live.has(s) ? i : -1)).filter((i) => i >= 0));
  const deck = deal(st.seats.length, has, liveSet, api.random);
  if (!deck.length) return lose(api, st, 'few');
  return openPrep(api, { ...st, deck, gained, pass: 0 }, 0);
}

function openPrep(api, st, at, note = null) {
  const live = here(api);
  let i = at;
  const gone = [];
  while (i < st.deck.length && !live.has(st.seats[st.deck[i][0]])) {
    gone.push(i);
    i += 1;
  }
  const skip = skipped(st).concat(gone.filter((x) => !skipped(st).includes(x)));
  if (i >= st.deck.length) return openVote(api, { ...st, skip, at: st.deck.length, cur: null });
  const starts = api.now();
  const ends = starts + PREP_MS;
  const t = entryText((k) => api.get(k), st, st.deck[i]);
  api.put(KEY, { ...st, skip, phase: 'prep', at: i, cur: { n: t.n, s: t.s }, note, pass: 0, starts, ends });
  api.setDeadline(ends);
  return undefined;
}

function openPitch(api, st) {
  const starts = api.now();
  const ends = starts + api.settings.pitch * 1000;
  const slot = st.seats[st.deck[st.at][0]];
  say(api, 'custom', { text: lineFor(api, CROWD_LINES, { name: nameOf(api, slot) }) });
  api.put(KEY, { ...st, phase: 'pitch', note: null, starts, ends });
  api.setDeadline(ends);
  return undefined;
}

export function skipped(st) {
  return st && Array.isArray(st.skip) ? st.skip.filter(Number.isInteger) : [];
}

function pitched(st, i) {
  return !skipped(st).includes(i);
}

function voters(api, st) {
  return [...here(api)].filter((s) => st.deck.some((e, i) => pitched(st, i) && st.seats[e[0]] !== s));
}

function curVotes(api, st) {
  const cur = api.memory.cur;
  return cur && cur.key === `${st.run}.${st.r}` ? cur : null;
}

function openVote(api, st, note = null) {
  if (!st.deck.length) return lose(api, st, 'few');
  api.memory.cur = { key: `${st.run}.${st.r}`, votes: {} };
  const starts = api.now();
  const ends = starts + VOTE_MS;
  const next = { ...st, phase: 'vote', cur: null, voted: [], res: null, note, pass: 0, starts, ends };
  api.put(KEY, next);
  api.setDeadline(ends);
  if (!voters(api, next).length) return reveal(api);
  return undefined;
}

function reveal(api) {
  const st = api.get(KEY);
  if (!st || st.phase !== 'vote') return undefined;
  const cur = curVotes(api, st);
  const res = tally(st.deck, cur ? cur.votes : {});
  let gained = { ...(st.gained || {}) };
  const get = (k) => api.get(k);
  st.deck.forEach((e, i) => {
    const n = res.v[i];
    const best = res.win.includes(i);
    const p = st.seats[e[0]];
    const pts = n * VOTE_POINTS + (best ? BEST_BONUS : 0);
    if (pts) gained = addGain(gained, p, award(api, p, pts));
    if (n) bump(api, 'votes', p, n);
    for (let j = 1; j <= 3; j += 1) {
      const seat = e[j];
      if (seat < 0 || !n) continue;
      const maker = st.seats[seat];
      if (!Number.isInteger(maker)) continue;
      gained = addGain(gained, maker, award(api, maker, n * ROYALTY_POINTS));
      bump(api, 'royal', maker, n * ROYALTY_POINTS);
      if (best && j === 2) bump(api, 'star', maker);
      if (best && j !== 2) bump(api, 'words', maker);
    }
    if (best) {
      const t = entryText(get, st, e);
      keep(api, `${t.n}: ${t.s}`, p, n);
      say(api, 'custom', { text: lineFor(api, WIN_LINES, { name: nameOf(api, p), product: t.n }) });
    }
  });
  api.memory.cur = null;
  const starts = api.now();
  const ends = starts + REVEAL_MS;
  api.put(KEY, { ...st, phase: 'reveal', res, gained, note: null, starts, ends });
  api.setDeadline(ends);
  return undefined;
}

function endRound(api, st) {
  if (st.r + 1 < st.rounds) return openRound(api, st, st.r + 1);
  clearKeys(api);
  api.memory.cur = null;
  return api.finish();
}

function shownUpTo(st) {
  if (!st || !Array.isArray(st.deck)) return -1;
  if (st.phase === 'vote' || st.phase === 'reveal') return st.deck.length - 1;
  if (st.phase === 'pitch') return st.at;
  if (st.phase === 'prep') return st.at - 1;
  return -1;
}

function drawingList(api, st) {
  const upto = shownUpTo(st);
  const hid = hiddenSet(st);
  const get = (k) => api.get(k);
  const out = [];
  for (let i = 0; i <= upto; i += 1) {
    const seat = st.deck[i][2];
    if (seat < 0 || !pitched(st, i)) continue;
    const d = drawingId(st.run, st.r, seat);
    if (hid.has(d) || !seatInk(get, seat, st.k).s.length) continue;
    out.push({ d, drawer: st.seats[seat], seat, i });
  }
  return out;
}

function hide(api, d) {
  const st = api.get(KEY);
  if (!st) return false;
  const item = drawingList(api, st).find((x) => x.d === d);
  if (!item) return false;
  clearSeat(api, item.seat);
  api.put(KEY, { ...st, hid: [...hiddenSet(st)].concat([d]).slice(-HID_MAX) });
  return true;
}

function seen(snap, st) {
  if (!st || !Array.isArray(st.deck) || !Array.isArray(st.seats)) return [];
  if (!['pitch', 'vote', 'reveal'].includes(st.phase)) return [];
  const hid = hiddenSet(st);
  const from = st.phase === 'pitch' ? st.at : 0;
  const to = st.phase === 'pitch' ? st.at : st.deck.length - 1;
  const out = [];
  for (let i = from; i <= to; i += 1) {
    const e = st.deck[i];
    if (!e || e[2] < 0 || !pitched(st, i)) continue;
    const d = drawingId(st.run, st.r, e[2]);
    const ink = hid.has(d) ? [] : seatInk(snap.state, e[2], st.k).s;
    if (!ink.length) continue;
    out.push({ d, drawer: st.seats[e[2]], ink, word: entryText(snap.state, st, e).n || null, seat: e[2], i });
  }
  return out;
}

function admitLate(api, st, slot) {
  if (st.seats.includes(slot)) return false;
  const room = st.phase === 'make' && !st.pass && st.ends - api.now() >= LATE_MIN_MS && st.seats.length < Math.min(MAX_SEATS, (st.n0 || st.seats.length) + LATE_SEATS);
  if (room) {
    const sp = st.sp.concat([KINDS.map((_, ix) => freshSpark(st.sp, ix, -1, api.random))]);
    api.put(KEY, { ...st, seats: st.seats.concat([slot]), sp, rr: (st.rr || []).concat([0]), wait: (st.wait || []).filter((s) => s !== slot), plays: { ...(st.plays || {}), [slot]: ((st.plays || {})[slot] || 0) + 1 } });
    return true;
  }
  if ((st.wait || []).includes(slot)) return false;
  api.put(KEY, { ...st, wait: (st.wait || []).concat([slot]) });
  return true;
}

function presenterSlot(st) {
  const e = Array.isArray(st.deck) ? st.deck[st.at] : null;
  return e ? st.seats[e[0]] : null;
}

const pitch = {
  id: 'pitch',
  name: 'Frankenpitch',
  emoji: '📣',
  category: 'drawing',
  blurb: 'Everyone secretly makes a product name, a sketch and a slogan. Get a random mash-up and sell it live!',
  howTo: [
    'Make three secret pieces: a product name, a quick sketch and a slogan.',
    'The pieces get shuffled, so you never pitch your own pieces.',
    "When it's your turn, sell your mash-up in voice before the timer runs out.",
    'Everyone votes for the best pitch. Pitchers and the makers of their pieces score.',
  ],
  minPlayers: MIN_PLAYERS,
  maxPlayers: MAX_SEATS,
  keys: [KEY],
  prefixes: [INK_PREFIX, TXT_PREFIX],
  open: [INK_PREFIX],
  cards: ['swap', 'double'],
  settings: [
    { id: 'rounds', label: 'Rounds', type: 'choice', options: [1, 2, 3].map((v) => ({ value: v, label: String(v) })), default: 1 },
    timeSetting('make', MAKE_TIMES, 120, 'Making time'),
    timeSetting('pitch', PITCH_TIMES, 45, 'Pitch time'),
  ],

  writer(get, key, slot, value) {
    if (!key.startsWith(INK_PREFIX)) return false;
    const st = get(KEY);
    if (!st || st.phase !== 'make' || !Array.isArray(st.seats)) return false;
    const at = seatOf(INK_PREFIX, key);
    if (!at || st.seats[at.seat] !== slot) return false;
    return seatRoom(get, INK_PREFIX, at.seat, at.i, value, st.k, budgetOf(st));
  },

  start(api) {
    const run = 1 + Math.floor(api.random() * 1e9);
    api.memory.cur = null;
    openRound(api, { run, rounds: api.settings.rounds, plays: {} }, 0);
  },

  intent(api, slot, action) {
    const st = api.get(KEY);
    if (!st || !action || typeof action.type !== 'string' || action.r !== st.r) return undefined;
    if (action.type === 'vote') {
      if (st.phase !== 'vote' || !Number.isInteger(action.d) || action.d < 0 || action.d >= st.deck.length || !pitched(st, action.d)) return undefined;
      if (st.seats[st.deck[action.d][0]] === slot || !here(api).has(slot)) return undefined;
      const cur = curVotes(api, st);
      if (!cur || cur.votes[slot] !== undefined) return undefined;
      cur.votes[slot] = action.d;
      const next = { ...st, voted: st.voted.includes(slot) ? st.voted : st.voted.concat([slot]) };
      api.put(KEY, next);
      if (voters(api, next).every((s) => next.voted.includes(s))) reveal(api);
      return undefined;
    }
    if (action.type === 'end') {
      if (st.phase !== 'pitch' || action.at !== st.at || presenterSlot(st) !== slot) return undefined;
      return openPrep(api, st, st.at + 1);
    }
    if (st.phase !== 'make') return undefined;
    const seat = st.seats.indexOf(slot);
    if (seat < 0) return undefined;
    if (action.type === 'name' || action.type === 'slogan') {
      if (st.pass || typeof action.t !== 'string') return undefined;
      writeText(api, st, seat, action.type === 'name' ? 'n' : 's', cleanShared(action.t, action.type === 'name' ? NAME_MAX : SLOGAN_MAX));
      return undefined;
    }
    if (action.type === 'reroll') {
      const ix = KINDS.indexOf(action.kind);
      const rr = Array.isArray(st.rr) ? st.rr.slice() : st.seats.map(() => 0);
      if (ix < 0 || st.pass || (rr[seat] || 0) & (1 << ix)) return undefined;
      const sp = st.sp.map((x) => x.slice());
      sp[seat][ix] = freshSpark(st.sp, ix, sp[seat][ix], api.random);
      rr[seat] = (rr[seat] || 0) | (1 << ix);
      api.put(KEY, { ...st, sp, rr });
      return undefined;
    }
    if (action.type === 'done') {
      if (st.pass) return undefined;
      if (typeof action.n === 'string') writeText(api, st, seat, 'n', cleanShared(action.n, NAME_MAX));
      if (typeof action.s === 'string') writeText(api, st, seat, 's', cleanShared(action.s, SLOGAN_MAX));
      if (st.done.includes(seat)) return undefined;
      const next = { ...st, done: st.done.concat([seat]) };
      api.put(KEY, next);
      settle(api, next);
      return undefined;
    }
    if (action.type === 'edit') {
      if (st.pass || !st.done.includes(seat)) return undefined;
      api.put(KEY, { ...st, done: st.done.filter((x) => x !== seat) });
    }
    return undefined;
  },

  deadline(api) {
    const st = api.get(KEY);
    if (!st) return api.finish();
    if (st.phase === 'make') return closeMake(api);
    if (st.phase === 'prep') return openPitch(api, st);
    if (st.phase === 'pitch') return openPrep(api, st, st.at + 1);
    if (st.phase === 'vote') return reveal(api);
    if (st.phase === 'reveal') return endRound(api, st);
    return api.finish();
  },

  admin(api, action) {
    if (action.type === 'hideDrawing') return hide(api, action.d);
    const st = api.get(KEY);
    if (!st) return false;
    if (action.type === 'skip') {
      pitch.deadline(api);
      return true;
    }
    if (action.type === 'time') {
      const ends = api.shift(st.ends, action.ms);
      api.put(KEY, { ...st, ends, pass: 0 });
      api.setDeadline(st.phase === 'make' ? ends + GRACE_MS : ends);
      return true;
    }
    return false;
  },

  resume(api) {
    const st = api.get(KEY);
    if (!st) return pitch.start(api);
    if (st.phase === 'vote' && !curVotes(api, st)) return openVote(api, st, 'host');
    if (api.deadline === null) api.setDeadline(Math.max(api.now(), (st.ends || api.now()) + (st.phase === 'make' ? GRACE_MS : 0)));
    return undefined;
  },

  join(api, slot) {
    const st = api.get(KEY);
    if (!st || !Array.isArray(st.seats) || st.phase === 'lost') return;
    admitLate(api, st, slot);
  },

  roster(api) {
    const st = api.get(KEY);
    if (!st || st.phase === 'lost') return undefined;
    const live = here(api);
    if (st.phase !== 'reveal' && live.size < MIN_PLAYERS) return lose(api, st, 'few');
    if (st.phase === 'make') {
      settle(api, st);
      return undefined;
    }
    if ((st.phase === 'prep' || st.phase === 'pitch') && !live.has(presenterSlot(st))) return openPrep(api, st, st.at + 1);
    if (st.phase === 'vote' && voters(api, st).every((s) => st.voted.includes(s))) return reveal(api);
    return undefined;
  },

  results() {
    return { extra: {} };
  },

  awards(api) {
    return list(
      prize(api, 'votes', 'Closer', '🎤', (n) => `Won over ${n} ${n === 1 ? 'investor' : 'investors'} on stage`, 1),
      prize(api, 'royal', 'Supplier of the year', '📦', (n) => `Earned ${n} points from pieces in other pitches`, 25),
      prize(api, 'star', 'Sketch star', '🖍️', 'Drew the sketch in a winning pitch', 1),
      prize(api, 'words', 'Wordsmith', '✒️', (n) => (n > 1 ? `Wrote ${n} pieces of winning pitches` : 'Wrote a piece of a winning pitch'), 1),
      prize(api, 'full', 'Busy maker', '🛠️', (n) => (n > 1 ? `Made all three pieces ${n} times` : 'Made all three pieces'), 2),
    );
  },

  highlights(api) {
    return reel(api);
  },

  drawings(api) {
    return drawingList(api, api.get(KEY)).map((x) => ({ d: x.d, drawer: x.drawer }));
  },

  drawingsOf(snap) {
    const st = snap && snap.state ? snap.state[KEY] : null;
    return seen(snap, st).map(({ d, drawer, ink, word }) => ({ d, drawer, ink, word }));
  },

  drawingOf(snap) {
    const items = pitch.drawingsOf(snap);
    return items.length ? items[items.length - 1] : null;
  },

  hiddenDrawings(snap) {
    const st = snap && snap.state ? snap.state[KEY] : null;
    return [...hiddenSet(st)];
  },

  texts(api) {
    const st = api.get(KEY);
    const upto = shownUpTo(st);
    if (upto < 0) return [];
    const get = (k) => api.get(k);
    const out = [];
    for (let i = 0; i <= upto; i += 1) {
      const e = st.deck[i];
      if (!pitched(st, i)) continue;
      if (e[1] >= 0) {
        const t = readTexts(get, st, e[1]).n;
        if (t) out.push({ r: textRef(st.run, st.r, e[1], 'n'), author: st.seats[e[1]], text: t, context: 'Product name' });
      }
      if (e[3] >= 0) {
        const t = readTexts(get, st, e[3]).s;
        if (t) out.push({ r: textRef(st.run, st.r, e[3], 's'), author: st.seats[e[3]], text: t, context: 'Slogan' });
      }
    }
    return out;
  },

  model(snap, local = {}) {
    const st = snap.state[KEY];
    if (!st || !Array.isArray(st.seats) || !Array.isArray(st.deck)) return null;
    const mine = snap.meSlot === undefined ? null : snap.meSlot;
    const bySlot = new Map(snap.players.filter((p) => p.slot !== null).map((p) => [p.slot, p]));
    const present = new Set(snap.players.filter((p) => p.present && p.joined).map((p) => p.slot));
    const faceOf = (slot) => {
      const p = bySlot.get(slot);
      return p ? face(p, mine) : { id: null, name: 'Player', initials: 'P', hue: 20, avatar: null, isMe: false };
    };
    const get = getter(snap.state);
    const seat = mine === null ? -1 : st.seats.indexOf(mine);
    const done = Array.isArray(st.done) ? st.done : [];
    const hid = hiddenSet(st);
    const sp = seat >= 0 && Array.isArray(st.sp) ? st.sp[seat] || [] : [];
    const rr = seat >= 0 && Array.isArray(st.rr) ? st.rr[seat] || 0 : 0;
    const own = seat >= 0 && st.phase === 'make' ? readTexts(get, st, seat) : { n: '', s: '' };
    const res = st.phase === 'reveal' && st.res && Array.isArray(st.res.v) ? st.res : null;
    const entry = (i, full) => {
      const e = st.deck[i];
      const presenter = faceOf(st.seats[e[0]]);
      const t = entryText(get, st, e);
      const d = e[2] >= 0 ? drawingId(st.run, st.r, e[2]) : null;
      const hidden = Boolean(d && hid.has(d));
      const ink = d && !hidden ? seatInk(get, e[2], st.k).s : [];
      const out = {
        i,
        presenter,
        presenterSlot: st.seats[e[0]],
        mine: presenter.isMe,
        name: t.n,
        slogan: t.s,
        houseName: e[1] < 0,
        houseSlogan: e[3] < 0,
        houseSketch: e[2] < 0,
        d,
        drawer: e[2] >= 0 ? st.seats[e[2]] : null,
        nameRef: e[1] >= 0 ? textRef(st.run, st.r, e[1], 'n') : null,
        sloganRef: e[3] >= 0 ? textRef(st.run, st.r, e[3], 's') : null,
        nameBy: e[1] >= 0 ? st.seats[e[1]] : null,
        sloganBy: e[3] >= 0 ? st.seats[e[3]] : null,
        ink,
        hidden,
        blank: !hidden && !ink.length,
      };
      if (full) {
        out.makers = { n: e[1] >= 0 ? faceOf(st.seats[e[1]]) : null, d: e[2] >= 0 ? faceOf(st.seats[e[2]]) : null, s: e[3] >= 0 ? faceOf(st.seats[e[3]]) : null };
        out.votes = res.v[i] || 0;
        out.win = res.win.includes(i);
      }
      return out;
    };
    const voteKey = `${st.run}.${st.r}`;
    const voted = mine !== null && Array.isArray(st.voted) && st.voted.includes(mine);
    const myVote = st.phase === 'vote' && local && local.key === voteKey && Number.isInteger(local.d) ? local.d : null;
    let cur = null;
    if ((st.phase === 'prep' || st.phase === 'pitch') && st.deck[st.at]) {
      const e = entry(st.at, false);
      cur = st.phase === 'prep' && !e.mine ? { i: e.i, presenter: e.presenter, mine: false, veiled: true } : { ...e, veiled: false };
    }
    let decks = [];
    const shown = st.deck.map((_, i) => i).filter((i) => pitched(st, i));
    if (st.phase === 'vote') decks = shown.map((i) => entry(i, false));
    if (res) decks = shown.map((i) => entry(i, true)).sort((a, b) => b.votes - a.votes || a.i - b.i);
    const gained = st.gained && typeof st.gained === 'object' ? st.gained : {};
    const canVoteAny = st.phase === 'vote' && mine !== null && present.has(mine) && !voted && myVote === null;
    return {
      phase: st.phase,
      run: st.run,
      r: st.r,
      rounds: st.rounds,
      k: st.k,
      starts: st.starts,
      ends: st.ends,
      note: st.note || null,
      pass: Boolean(st.pass),
      seat,
      making: st.phase === 'make' && seat >= 0,
      inkKey: seat >= 0 ? inkKey(seat) : null,
      budget: budgetOf(st),
      sparks: seat >= 0 ? { n: sparkText('n', sp[0]), d: sparkText('d', sp[1]), s: sparkText('s', sp[2]) } : null,
      rerolls: { n: seat >= 0 && !(rr & 1), d: seat >= 0 && !(rr & 2), s: seat >= 0 && !(rr & 4) },
      myName: own.n,
      mySlogan: own.s,
      mineDone: seat >= 0 && done.includes(seat),
      doneCount: done.filter((i) => present.has(st.seats[i])).length,
      needCount: st.seats.filter((s) => present.has(s)).length,
      waiting: mine !== null && seat < 0 && Array.isArray(st.wait) && st.wait.includes(mine),
      makers: st.phase === 'make' ? st.seats.map((s, i) => ({ p: faceOf(s), done: done.includes(i) })).filter((_, i) => present.has(st.seats[i])) : [],
      at: st.at,
      total: st.deck.length,
      cur,
      decks: decks.map((x) => ({ ...x, canVote: canVoteAny && !x.mine })),
      voteKey,
      voted: Array.isArray(st.voted) ? st.voted.length : 0,
      voters: [...present].filter((s) => st.deck.some((e, i) => pitched(st, i) && st.seats[e[0]] !== s)).length,
      iVoted: voted || myVote !== null,
      myVote,
      canVote: canVoteAny,
      win: res ? res.win.slice() : [],
      gain: mine !== null && Number.isFinite(gained[mine]) ? gained[mine] : 0,
      gained,
      houseSketch: HOUSE_SKETCH_LABEL,
    };
  },
};

export default pitch;

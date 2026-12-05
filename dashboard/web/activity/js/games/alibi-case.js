import { SETTINGS, TRAITS, CLUE_TEXT, EVIDENCE_TEXT, settingById } from '../../data/alibi.js';

export const TIMES = 4;
export const OBJ_COUNT = 5;
export const MIN_SEATS = 4;
export const MAX_SEATS = 12;
export const CLUE_CAP = 3;
export const TRIES = 160;

export const SEEN = 0;
export const NOOBJ = 1;
export const NOROOM = 2;
export const HAS = 3;
export const LACKS = 4;
export const TIME = 5;
export const ROOM = 6;
export const NOTE = 7;

export function roomCount(n) {
  return Math.min(7, Math.max(5, Math.ceil(n / 2) + 2));
}

function rand(random, n) {
  if (n <= 1) return 0;
  return Math.floor(random() * n) % n;
}

export function shuffled(list, random) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = rand(random, i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function range(n) {
  return Array.from({ length: n }, (_, i) => i);
}

export function layouts(innocents, avail) {
  const out = [];
  for (let lone = 0; lone <= innocents; lone += 1) {
    const rest = innocents - lone;
    if (rest === 1) continue;
    const need = rest === 0 ? 0 : Math.ceil(rest / 4);
    if (lone + need <= avail) out.push(lone);
  }
  return out;
}

function chooseLone(innocents, avail, random) {
  const opts = layouts(innocents, avail);
  if (!opts.length) return innocents;
  const target = Math.max(1, Math.round(innocents * 0.45));
  const dist = (x) => Math.abs(x - target);
  const best = Math.min(...opts.map(dist));
  const near = opts.filter((x) => dist(x) <= best + (innocents >= 5 ? 1 : 0) && (x > 0 || opts.every((y) => y === 0)));
  const pool = near.length ? near : opts;
  return pool[rand(random, pool.length)];
}

function splitGroups(members, groups) {
  const out = Array.from({ length: groups }, () => []);
  members.forEach((m, i) => out[i % groups].push(m));
  return out.filter((g) => g.length >= 2);
}

export function traitsOf(c, slot) {
  const t = c && c.traits ? c.traits[slot] : null;
  return Array.isArray(t) ? t : [];
}

export function unwrap(clue) {
  if (Array.isArray(clue) && clue[0] === NOTE) return clue.slice(2);
  return clue;
}

export function solve(c, known) {
  const slots = Object.keys(c.chars || {}).map(Number).filter(Number.isInteger);
  const list = (Array.isArray(known) ? known : []).map(unwrap).filter(Array.isArray);
  let time = null;
  for (const cl of list) if (cl[0] === TIME && Number.isInteger(cl[1])) time = cl[1];
  const out = new Set(slots);
  for (const cl of list) {
    if (cl[0] === SEEN && time !== null && cl[3] === time) out.delete(cl[1]);
    else if (cl[0] === HAS) for (const s of slots) if (!traitsOf(c, s).includes(cl[1])) out.delete(s);
    else if (cl[0] === LACKS) for (const s of slots) if (traitsOf(c, s).includes(cl[1])) out.delete(s);
  }
  return [...out].sort((a, b) => a - b);
}

export function innocentsOf(c) {
  return Object.keys(c.cards || {})
    .map(Number)
    .filter((s) => c.cards[s] && c.cards[s].c === 'i');
}

export function checkCase(c) {
  const inno = innocentsOf(c);
  const all = inno.flatMap((s) => c.cards[s].cl);
  const full = solve(c, all.concat(c.evidence.slice(0, 2)));
  let bad = 0;
  if (!full.includes(c.culprit)) bad += 100;
  if (full.length > 3) bad += 5;
  for (const s of inno) {
    const card = c.cards[s];
    if (card.cl.length < 2) bad += 100;
    for (const cl of card.cl) if (cl[0] === SEEN && cl[1] === c.culprit && (cl[2] === c.crime.room || cl[3] === c.crime.time)) bad += 100;
    const own = solve(c, card.cl.concat(c.evidence)).filter((x) => x !== s);
    if (!own.includes(c.culprit)) bad += 100;
    if (own.length < 2) bad += 1;
  }
  return bad;
}

function pairFor(hasA, hasB, a, b, others, random) {
  const pickOther = (not) => {
    const pool = others.filter((x) => x !== not);
    return pool[rand(random, pool.length)];
  };
  let pair;
  if (hasA && hasB) pair = [a, b];
  else if (hasA) pair = [a, pickOther(null)];
  else if (hasB) pair = [b, pickOther(null)];
  else {
    const first = pickOther(null);
    pair = [first, pickOther(first)];
  }
  return random() < 0.5 ? pair : [pair[1], pair[0]];
}

function attempt(base, random) {
  const { seats, culprit, R } = base;
  const innocents = shuffled(seats.filter((s) => s !== culprit), random);
  const I = innocents.length;
  const T = 1 + rand(random, TIMES - 1);
  const cr = rand(random, R);
  const obj = rand(random, OBJ_COUNT);
  const lone = chooseLone(I, R - 2, random);
  const loners = innocents.slice(0, lone);
  const grouped = innocents.slice(lone);
  const groupCount = grouped.length ? Math.max(Math.ceil(grouped.length / 4), Math.min(Math.floor(grouped.length / 2), R - 2 - lone)) : 0;
  const groups = groupCount ? splitGroups(grouped, groupCount) : [];
  const free = shuffled(range(R).filter((x) => x !== cr), random);
  const cv = free[0];
  const tl = {};
  for (const s of seats) tl[s] = [0, 0, 0, 0];
  for (let t = 0; t < TIMES; t += 1) {
    if (t === T) continue;
    const hot = shuffled(range(R), random).slice(0, Math.min(R, 3 + rand(random, 2)));
    for (const s of seats) tl[s][t] = hot[rand(random, hot.length)];
  }
  tl[culprit][T] = cr;
  loners.forEach((s, i) => {
    tl[s][T] = free[1 + i];
  });
  const groupRooms = groups.map((_, i) => free[1 + lone + i]);
  groups.forEach((g, i) => {
    for (const s of g) tl[s][T] = groupRooms[i];
  });
  const poolSize = Math.min(TRAITS.length, Math.max(5, Math.round(seats.length / 2) + 3));
  const pool = shuffled(range(TRAITS.length), random).slice(0, poolSize);
  const [a, b] = pool;
  const others = pool.slice(2);
  const traits = {};
  traits[culprit] = random() < 0.5 ? [a, b] : [b, a];
  for (const s of innocents) traits[s] = pairFor(random() < 0.4, random() < 0.6, a, b, others, random);
  const lackPool = others.filter((x) => seats.some((s) => traits[s].includes(x)));
  const l = lackPool.length ? lackPool[rand(random, lackPool.length)] : others[0];
  const cl = {};
  for (const s of innocents) cl[s] = [];
  const room = (s) => cl[s].length < CLUE_CAP;
  const add = (s, clue) => {
    if (!room(s) || cl[s].some((x) => JSON.stringify(x) === JSON.stringify(clue))) return false;
    cl[s].push(clue);
    return true;
  };
  const fewest = () => {
    const open = shuffled(innocents.filter(room), random);
    if (!open.length) return null;
    const min = Math.min(...open.map((s) => cl[s].length));
    return open.find((s) => cl[s].length === min);
  };
  groups.forEach((g, gi) => {
    g.forEach((s, i) => add(s, [SEEN, g[(i + 1) % g.length], groupRooms[gi], T]));
  });
  const hasCount = I >= 6 ? 2 : 1;
  for (const s of shuffled(innocents.filter(room), random).slice(0, hasCount)) add(s, [HAS, a]);
  const lacker = shuffled(innocents.filter(room), random)[0];
  if (lacker !== undefined) add(lacker, [LACKS, l]);
  const decoy = shuffled(range(OBJ_COUNT).filter((x) => x !== obj), random)[0];
  const given = [];
  for (const o of range(OBJ_COUNT)) {
    if (o === obj || o === decoy) continue;
    const s = fewest();
    if (s === null) break;
    add(s, [NOOBJ, o]);
    given.push([NOOBJ, o]);
  }
  const roomsOff = shuffled(range(R).filter((x) => x !== cr), random).slice(0, Math.max(1, R - 3));
  for (const p of roomsOff) {
    const s = fewest();
    if (s === null) break;
    if (add(s, [NOROOM, p])) given.push([NOROOM, p]);
  }
  const sightings = (s) => {
    const out = [];
    for (let t = 0; t < TIMES; t += 1) {
      if (t === T) continue;
      for (const o of seats) {
        if (o === s || tl[o][t] !== tl[s][t]) continue;
        if (o === culprit && tl[o][t] === cr) continue;
        out.push([SEEN, o, tl[s][t], t]);
      }
    }
    return shuffled(out, random);
  };
  for (const s of innocents) {
    const extra = sightings(s);
    while (cl[s].length < 2 && extra.length) add(s, extra.shift());
    const spare = shuffled(given, random);
    while (cl[s].length < 2 && spare.length) add(s, spare.shift());
    if (cl[s].length < CLUE_CAP && extra.length && random() < 0.35) add(s, extra.shift());
  }
  const fr = loners.length ? loners[rand(random, loners.length)] : null;
  const cards = {};
  for (const s of innocents) cards[s] = { c: 'i', tl: tl[s], cl: cl[s] };
  cards[culprit] = { c: 'x', tl: tl[culprit], cr: [cr, T, obj], cv, fr };
  return {
    tl,
    traits,
    crime: { room: cr, time: T, obj },
    cards,
    evidence: [
      [TIME, T],
      [ROOM, cr],
      [HAS, b],
    ],
    lone: loners.slice().sort((x, y) => x - y),
    cover: cv,
  };
}

export function makeCase({ setting, slots, random = Math.random, culprit = null, victim = null } = {}) {
  const set = (typeof setting === 'string' ? settingById(setting) : setting) || SETTINGS[0];
  const seats = [...new Set((Array.isArray(slots) ? slots : []).filter(Number.isInteger))].slice(0, MAX_SEATS);
  const R = roomCount(seats.length);
  const rooms = shuffled(range(set.rooms.length), random).slice(0, R);
  const objs = shuffled(range(set.objects.length), random).slice(0, OBJ_COUNT);
  const charIdx = shuffled(range(set.chars.length), random);
  const chars = {};
  seats.forEach((s, i) => {
    chars[s] = charIdx[i % charIdx.length];
  });
  const who = Number.isInteger(culprit) && seats.includes(culprit) ? culprit : seats[rand(random, seats.length)];
  const vic = Number.isInteger(victim) && victim >= 0 && victim < set.victims.length ? victim : rand(random, set.victims.length);
  const base = { set: set.id, vic, rooms, objs, chars, culprit: who };
  let best = null;
  let bestBad = Infinity;
  for (let i = 0; i < TRIES; i += 1) {
    const c = { ...base, ...attempt({ seats, culprit: who, R }, random) };
    const bad = checkCase(c);
    if (bad < bestBad) {
      best = c;
      bestBad = bad;
    }
    if (bad === 0) break;
  }
  return best;
}

function fill(text, map) {
  return text.replace(/\{([A-Za-z]+)\}/g, (all, key) => {
    if (Object.prototype.hasOwnProperty.call(map, key)) return map[key];
    const low = key.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(map, low)) {
      const v = String(map[low]);
      return v.charAt(0).toUpperCase() + v.slice(1);
    }
    return all;
  });
}

function variant(clue) {
  return clue.reduce((a, x) => a + Math.abs(Number(x) || 0) * 7, 0);
}

export function roomName(ctx, p) {
  const set = ctx.set || SETTINGS[0];
  return set.rooms[ctx.rooms[p]] || 'mystery room';
}

export function objectName(ctx, p) {
  const set = ctx.set || SETTINGS[0];
  return set.objects[ctx.objs[p]] || 'a mystery object';
}

export function timeName(ctx, t) {
  const set = ctx.set || SETTINGS[0];
  return set.times[t] || '??';
}

export function describe(clue, ctx, { pub = false } = {}) {
  if (!Array.isArray(clue) || !ctx) return '';
  const set = ctx.set || SETTINGS[0];
  const who = typeof ctx.who === 'function' ? ctx.who : () => 'someone';
  const victim = set.victims[ctx.vic] ? set.victims[ctx.vic].n : 'the victim';
  const pick = (list) => list[variant(clue) % list.length];
  const trait = (t, side) => (TRAITS[t] ? TRAITS[t][side] : 'looks suspicious');
  const kind = clue[0];
  if (kind === NOTE) {
    const inner = clue.slice(2);
    return `${fill(EVIDENCE_TEXT.note, { who: who(clue[1]) })} "${describe(inner, ctx)}"`;
  }
  if (kind === SEEN) return fill(pick(CLUE_TEXT.seen), { time: timeName(ctx, clue[3]), room: roomName(ctx, clue[2]), who: who(clue[1]) });
  if (kind === NOOBJ) return fill(pick(CLUE_TEXT.noobj), { object: objectName(ctx, clue[1]) });
  if (kind === NOROOM) return fill(pick(CLUE_TEXT.noroom), { room: roomName(ctx, clue[1]) });
  if (kind === HAS) return fill(pick(pub ? EVIDENCE_TEXT.has : CLUE_TEXT.has), { trait: trait(clue[1], 'has') });
  if (kind === LACKS) return fill(pick(CLUE_TEXT.lacks), { trait: trait(clue[1], 'lacks') });
  if (kind === TIME) return fill(pick(EVIDENCE_TEXT.time), { victim, time: timeName(ctx, clue[1]) });
  if (kind === ROOM) return fill(pick(EVIDENCE_TEXT.room), { victim, room: roomName(ctx, clue[1]) });
  return '';
}

export function validClue(c) {
  if (!Array.isArray(c) || !c.every(Number.isInteger)) return false;
  const k = c[0];
  if (k === SEEN) return c.length === 4;
  if (k === NOTE) return c.length >= 3 && validClue(c.slice(2));
  if ([NOOBJ, NOROOM, HAS, LACKS, TIME, ROOM].includes(k)) return c.length === 2;
  return false;
}

export function validCard(card) {
  if (!card || typeof card !== 'object' || !Array.isArray(card.tl) || card.tl.length !== TIMES || !card.tl.every(Number.isInteger)) return false;
  if (card.c === 'i') return Array.isArray(card.cl) && card.cl.length <= 6 && card.cl.every(validClue);
  if (card.c === 'x') return Array.isArray(card.cr) && card.cr.length === 3 && card.cr.every(Number.isInteger) && Number.isInteger(card.cv) && (card.fr === null || Number.isInteger(card.fr));
  return false;
}

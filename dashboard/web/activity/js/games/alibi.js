import { SETTINGS, TRAITS, CULPRIT_TEXT, settingById } from '../../data/alibi.js';
import { makeCase, describe, validCard, roomName, objectName, timeName, TIMES, OBJ_COUNT, MIN_SEATS, MAX_SEATS, NOTE, TIME, ROOM, HAS } from './alibi-case.js';
import { mask, unmask } from './draw.js';
import { seal, unseal } from './hottakes.js';
import { timeSetting } from './drawfun.js';
import { face } from './trivia.js';
import { award, roundAt, say, bump, prize, list, nameOf } from './funkit.js';

export const KEY = 'alibi';
export const DOSSIER = 'alibi.d.';
export const BRIEF_MS = 20000;
export const CLUE_MS = 8000;
export const VOTE_MS = 30000;
export const REVEAL_MS = 14000;
export const TALK_TIMES = Object.freeze([60, 90, 120, 180]);
export const CATCH_POINTS = 150;
export const TEAM_POINTS = 50;
export const ESCAPE_POINTS = 300;
export const DODGE_POINTS = 25;
export const OBJECT_POINTS = 50;
export const PAST_MAX = 32;
export const CARD_MAX = 350;
export const CARD_PAD = 96;
export const LIVE_PHASES = Object.freeze(['brief', 'talk', 'clue', 'vote']);

export function cardKey(k, slot) {
  return ((k * 40503 + (slot + 1) * 2654435761) >>> 0) & 0xffff;
}

export function xKey(k) {
  return (k * 37 + 4099) & 0xffff;
}

export function cKey(k) {
  return (k * 53 + 811) & 0xffff;
}

export function qKey(k) {
  return (k * 71 + 2027) & 0xffff;
}

export function dossierKey(slot) {
  return `${DOSSIER}${slot}`;
}

export function secretCulprit(st) {
  if (!st || st.x === null || st.x === undefined) return null;
  return unmask(st.x, xKey(st.k));
}

export function secretCrime(st) {
  if (!st || typeof st.c !== 'string') return null;
  const parts = unseal(st.c, cKey(st.k)).split('.').map(Number);
  if (parts.length !== 3 || !parts.every(Number.isInteger)) return null;
  return { room: parts[0], time: parts[1], obj: parts[2] };
}

export function secretQueue(st) {
  if (!st || typeof st.q !== 'string') return [];
  try {
    const q = JSON.parse(unseal(st.q, qKey(st.k)) || '[]');
    return Array.isArray(q) ? q.filter(Array.isArray) : [];
  } catch {
    return [];
  }
}

export function sealQueue(q, k) {
  return seal(JSON.stringify(q), qKey(k));
}

export function padCard(card) {
  const text = JSON.stringify(card);
  return text.padEnd(Math.max(CARD_PAD, Math.ceil(text.length / CARD_PAD) * CARD_PAD), ' ');
}

export function sealCard(card, k, slot) {
  return seal(padCard(card), cardKey(k, slot));
}

export function openCard(entry, st, slot) {
  if (!entry || !st || entry.r !== st.r || typeof entry.s !== 'string') return null;
  try {
    const card = JSON.parse(unseal(entry.s, cardKey(st.k, slot)) || 'null');
    return validCard(card) ? card : null;
  } catch {
    return null;
  }
}

export function tally(votes) {
  const counts = {};
  for (const t of Object.values(votes || {})) if (Number.isInteger(t)) counts[t] = (counts[t] || 0) + 1;
  let top = null;
  let best = 0;
  let tied = false;
  for (const [slot, n] of Object.entries(counts)) {
    if (n > best) {
      best = n;
      top = Number(slot);
      tied = false;
    } else if (n === best) tied = true;
  }
  return { counts, top: tied ? null : top, best, tied };
}

export function scoreCase({ players, culprit, votes, ow, caught, obj }) {
  const out = {};
  const add = (s, n) => {
    out[s] = (out[s] || 0) + n;
  };
  let wrong = 0;
  for (const [v, t] of Object.entries(votes || {})) {
    const s = Number(v);
    if (s === culprit) continue;
    if (t === culprit) add(s, CATCH_POINTS);
    else wrong += 1;
  }
  if (caught) {
    for (const s of players || []) if (s !== culprit) add(s, TEAM_POINTS);
  } else if (Number.isInteger(culprit)) add(culprit, ESCAPE_POINTS + DODGE_POINTS * wrong);
  for (const [v, o] of Object.entries(ow || {})) {
    const s = Number(v);
    if (s !== culprit && o === obj && Number.isInteger(o)) add(s, OBJECT_POINTS);
  }
  return out;
}

export function pickCulprit(slots, past, random = Math.random) {
  if (!slots.length) return null;
  const times = (s) => (past || []).filter((x) => x === s).length;
  const least = Math.min(...slots.map(times));
  const pool = slots.filter((s) => times(s) === least);
  return pool[Math.floor(random() * pool.length) % pool.length];
}

export function chooseSetting(choice, last, random = Math.random) {
  if (choice && choice !== 'mix' && settingById(choice)) return choice;
  const pool = SETTINGS.filter((s) => s.id !== last);
  return pool[Math.floor(random() * pool.length) % pool.length].id;
}

function present(api) {
  return api.players().map((p) => p.slot);
}

function liveIn(api, st) {
  const live = new Set(present(api));
  return st.in.filter((s) => live.has(s));
}

function talkMs(api) {
  const secs = Number(api.settings.talk);
  return Number.isFinite(secs) && secs > 0 ? Math.round(secs * 1000) : 120000;
}

function clearDossiers(api, keep) {
  const want = new Set(keep.map(dossierKey));
  for (const k of api.keys()) if (k.startsWith(DOSSIER) && !want.has(k)) api.put(k, null);
}

function cardOf(api, st, slot) {
  return openCard(api.get(dossierKey(slot)), st, slot);
}

function mem(api, st) {
  const m = api.memory.cur;
  if (m && m.r === st.r) return m;
  api.memory.cur = { r: st.r, votes: {}, ow: {} };
  return api.memory.cur;
}

export function seatOrder(live, prev, random = Math.random) {
  if (live.length <= MAX_SEATS) return { seats: live.slice(), wait: [] };
  const sat = new Set(prev && Array.isArray(prev.in) ? prev.in : []);
  const order = live
    .map((s) => [s, random()])
    .sort((a, b) => (sat.has(a[0]) ? 1 : 0) - (sat.has(b[0]) ? 1 : 0) || a[1] - b[1])
    .map(([s]) => s);
  const byNum = (a, b) => a - b;
  return { seats: order.slice(0, MAX_SEATS).sort(byNum), wait: order.slice(MAX_SEATS).sort(byNum) };
}

function newCase(api, prev) {
  const r = (prev ? prev.r : 0) + 1;
  const rounds = prev ? prev.rounds : Number(api.settings.rounds) || 2;
  const live = present(api);
  if (r > rounds || live.length < MIN_SEATS) return api.finish();
  const { seats, wait } = seatOrder(live, prev, api.random);
  const past = prev && Array.isArray(prev.past) ? prev.past : [];
  const setId = chooseSetting(api.settings.setting, prev ? prev.set : null, api.random);
  const culprit = pickCulprit(seats, past, api.random);
  const c = makeCase({ setting: setId, slots: seats, random: api.random, culprit });
  const k = 1 + Math.floor(api.random() * 65534);
  clearDossiers(api, seats);
  for (const s of seats) api.put(dossierKey(s), { r, s: sealCard(c.cards[s], k, s) });
  api.memory.cur = { r, votes: {}, ow: {} };
  roundAt(api, r, rounds);
  const stages = prev && Number.isInteger(prev.stages) ? prev.stages : Number(api.settings.stages) === 3 ? 3 : 2;
  const starts = api.now();
  const ends = starts + BRIEF_MS;
  api.put(KEY, {
    v: 1,
    r,
    rounds,
    k,
    set: c.set,
    vic: c.vic,
    rooms: c.rooms,
    objs: c.objs,
    times: TIMES,
    seats: seats.map((s) => [s, c.chars[s], c.traits[s][0], c.traits[s][1]]),
    in: seats,
    wait,
    gone: [],
    phase: 'brief',
    stage: 0,
    stages,
    tms: prev && Number.isInteger(prev.tms) ? prev.tms : talkMs(api),
    ev: [c.evidence[0]],
    q: sealQueue(c.evidence.slice(1), k),
    x: mask(c.culprit, xKey(k)),
    c: seal(`${c.crime.room}.${c.crime.time}.${c.crime.obj}`, cKey(k)),
    rdy: [],
    voted: [],
    past: past.slice(-PAST_MAX),
    note: null,
    culprit: null,
    crime: null,
    votes: null,
    ow: null,
    counts: null,
    caught: null,
    tls: null,
    cv: null,
    gained: {},
    starts,
    ends,
  });
  api.setDeadline(ends);
  return undefined;
}

function startTalk(api, st, stage) {
  const starts = api.now();
  const ends = starts + (Number.isInteger(st.tms) && st.tms > 0 ? st.tms : 120000);
  api.put(KEY, { ...st, phase: 'talk', stage, rdy: [], starts, ends });
  api.setDeadline(ends);
}

function startClue(api, st) {
  const q = secretQueue(st);
  const drop = [];
  while (q.length && q[0][0] === NOTE) drop.push(q.shift());
  if (q.length) drop.push(q.shift());
  const starts = api.now();
  const ends = starts + CLUE_MS;
  api.put(KEY, { ...st, phase: 'clue', stage: st.stage + 1, ev: st.ev.concat(drop), q: sealQueue(q, st.k), rdy: [], starts, ends });
  api.setDeadline(ends);
}

function endTalk(api, st) {
  if (st.stage < st.stages) return startClue(api, st);
  return startVote(api, st);
}

function startVote(api, st, note = null) {
  api.memory.cur = { r: st.r, votes: {}, ow: {} };
  const starts = api.now();
  const ends = starts + VOTE_MS;
  api.put(KEY, { ...st, phase: 'vote', rdy: [], voted: [], note, starts, ends });
  api.setDeadline(ends);
}

function everyone(api, st, listed) {
  const live = liveIn(api, st);
  return live.length > 0 && live.every((s) => listed.includes(s));
}

function settle(api, st, note = null) {
  const culprit = secretCulprit(st);
  const crime = secretCrime(st) || { room: 0, time: 1, obj: 0 };
  const live = new Set(present(api));
  const m = api.memory.cur && api.memory.cur.r === st.r ? api.memory.cur : { votes: {}, ow: {} };
  const votes = {};
  const ow = {};
  if (!note) {
    for (const [v, t] of Object.entries(m.votes || {})) {
      const s = Number(v);
      if (!st.in.includes(s) || !live.has(s) || !st.in.includes(t)) continue;
      votes[s] = t;
      if (Number.isInteger(m.ow[v])) ow[s] = m.ow[v];
    }
  }
  const t = tally(votes);
  const caught = !note && t.top !== null && t.top === culprit;
  const gained = {};
  if (!note) {
    const players = st.in.filter((s) => live.has(s));
    const pts = scoreCase({ players, culprit, votes, ow, caught, obj: crime.obj });
    for (const [slot, n] of Object.entries(pts)) {
      const got = award(api, Number(slot), n);
      if (got) gained[slot] = got;
    }
    for (const [v, target] of Object.entries(votes)) if (Number(v) !== culprit && target === culprit) bump(api, 'sharp', Number(v));
    for (const [v, o] of Object.entries(ow)) if (Number(v) !== culprit && o === crime.obj) bump(api, 'objects', Number(v));
    const set = settingById(st.set) || SETTINGS[0];
    const obj = set.objects[st.objs[crime.obj]] || 'something';
    if (caught) say(api, 'custom', { text: `🎯 Case closed! ${nameOf(api, culprit)} did it with ${obj}.` });
    else {
      bump(api, 'escaped', culprit);
      say(api, 'custom', { text: `🕯️ ${nameOf(api, culprit)} slipped away into the night!` });
    }
  }
  const tls = {};
  for (const s of st.in) {
    const card = cardOf(api, st, s);
    if (card) tls[s] = card.tl;
  }
  const cc = cardOf(api, st, culprit);
  api.memory.cur = null;
  const starts = api.now();
  const ends = starts + REVEAL_MS;
  api.put(KEY, {
    ...st,
    phase: 'reveal',
    rdy: [],
    note,
    culprit,
    crime: [crime.room, crime.time, crime.obj],
    votes,
    ow,
    counts: t.counts,
    caught,
    tls,
    cv: cc ? cc.cv : null,
    gained,
    past: (st.past || []).concat(Number.isInteger(culprit) ? [culprit] : []).slice(-PAST_MAX),
    starts,
    ends,
  });
  api.setDeadline(ends);
}

function closeVote(api) {
  const st = api.get(KEY);
  if (!st || st.phase !== 'vote') return;
  settle(api, st, null);
}

function dropsLeft(st) {
  if (!['brief', 'talk', 'clue'].includes(st.phase)) return 0;
  return Math.max(0, st.stages - Math.max(1, st.stage));
}

function notebook(api, st, slot) {
  const card = cardOf(api, st, slot);
  if (!card || card.c !== 'i' || !card.cl.length) return st;
  const pick = card.cl[Math.floor(api.random() * card.cl.length) % card.cl.length];
  const note = [NOTE, slot].concat(pick);
  if (dropsLeft(st) > 0) {
    const q = secretQueue(st);
    q.unshift(note);
    return { ...st, q: sealQueue(q, st.k) };
  }
  return { ...st, ev: st.ev.concat([note]) };
}

function endEarly(api, st, note) {
  return settle(api, st, note);
}

function ready(api, slot, action) {
  const st = api.get(KEY);
  if (!st || st.phase !== 'talk' || action.r !== st.r) return;
  if (!st.in.includes(slot) || st.rdy.includes(slot)) return;
  const next = { ...st, rdy: st.rdy.concat([slot]) };
  api.put(KEY, next);
  if (everyone(api, next, next.rdy)) endTalk(api, next);
}

function vote(api, slot, action) {
  const st = api.get(KEY);
  if (!st || st.phase !== 'vote' || action.r !== st.r) return;
  const target = action.target;
  if (!Number.isInteger(target) || target === slot || !st.in.includes(slot) || !st.in.includes(target)) return;
  if (st.voted.includes(slot)) return;
  const m = mem(api, st);
  m.votes[slot] = target;
  if (Number.isInteger(action.o) && action.o >= 0 && action.o < OBJ_COUNT) m.ow[slot] = action.o;
  const next = { ...st, voted: st.voted.concat([slot]) };
  api.put(KEY, next);
  if (everyone(api, next, next.voted)) closeVote(api);
}

function admit(st, slot) {
  if (!Number.isInteger(slot) || st.in.includes(slot) || st.wait.includes(slot)) return false;
  st.wait.push(slot);
  return true;
}

function loneAt(api, st, time) {
  const where = {};
  for (const s of st.in) {
    const card = cardOf(api, st, s);
    if (card) where[s] = card.tl[time];
  }
  const out = [];
  for (const [s, room] of Object.entries(where)) {
    if (Object.entries(where).filter(([, x]) => x === room).length === 1) out.push(Number(s));
  }
  return out;
}

const alibi = {
  id: 'alibi',
  name: 'Midnight Alibi',
  emoji: '🕯️',
  category: 'party',
  blurb: 'Someone at the party did it. Read your secret case file, talk it out in voice, then vote. Can the culprit slip away?',
  howTo: [
    'Everyone gets a secret case file: a character, an alibi and private clues.',
    'One player is secretly the culprit and gets a cover story instead.',
    'Talk in voice. Share clues, question alibis, and watch for new evidence.',
    'Vote for who did it. Guess the object used for a bonus.',
    'Catch the culprit to score. If they escape, they score big.',
  ],
  minPlayers: MIN_SEATS,
  maxPlayers: MAX_SEATS,
  keys: [KEY],
  prefixes: [DOSSIER],
  cards: ['double', 'peek'],
  settings: [
    { id: 'rounds', label: 'Cases', type: 'choice', options: [1, 2, 3].map((v) => ({ value: v, label: String(v) })), default: 2 },
    timeSetting('talk', TALK_TIMES, 120, 'Talk time'),
    { id: 'stages', label: 'Evidence drops', type: 'choice', options: [2, 3].map((v) => ({ value: v, label: String(v) })), default: 2 },
    {
      id: 'setting',
      label: 'Scene',
      type: 'choice',
      options: [{ value: 'mix', label: '🎲 Mixed' }].concat(SETTINGS.map((s) => ({ value: s.id, label: `${s.emoji} ${s.name}` }))),
      default: 'mix',
    },
  ],

  start(api) {
    clearDossiers(api, []);
    newCase(api, null);
  },

  intent(api, slot, action) {
    if (!action || typeof action.type !== 'string') return;
    if (action.type === 'ready') ready(api, slot, action);
    else if (action.type === 'vote') vote(api, slot, action);
  },

  deadline(api) {
    const st = api.get(KEY);
    if (!st) return api.finish();
    if (st.phase === 'brief') return startTalk(api, st, 1);
    if (st.phase === 'talk') return endTalk(api, st);
    if (st.phase === 'clue') return startTalk(api, st, st.stage);
    if (st.phase === 'vote') return closeVote(api);
    return newCase(api, st);
  },

  admin(api, action) {
    const st = api.get(KEY);
    if (!st || !LIVE_PHASES.concat(['reveal']).includes(st.phase)) return false;
    if (action.type === 'skip') {
      alibi.deadline(api);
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
    if (!st) return alibi.start(api);
    const fresh = api.memory.cur && api.memory.cur.r === st.r;
    if (st.phase === 'vote' && !fresh) startVote(api, st, 'host');
    else {
      if (!fresh && st.phase !== 'reveal') api.memory.cur = { r: st.r, votes: {}, ow: {} };
      if (api.deadline === null) api.setDeadline(Math.max(api.now(), st.ends || api.now()));
    }
    return alibi.roster(api);
  },

  join(api, slot) {
    const st = api.get(KEY);
    if (st && admit(st, slot)) api.put(KEY, st);
  },

  roster(api) {
    let st = api.get(KEY);
    if (!st) return undefined;
    const live = new Set(present(api));
    let changed = false;
    for (const s of live) if (admit(st, s)) changed = true;
    if (!LIVE_PHASES.includes(st.phase)) {
      if (changed) api.put(KEY, st);
      return undefined;
    }
    const culprit = secretCulprit(st);
    if (!live.has(culprit)) return endEarly(api, st, 'left');
    if (liveIn(api, st).length < MIN_SEATS) return endEarly(api, st, 'few');
    for (const s of st.in) {
      if (live.has(s) || st.gone.includes(s)) continue;
      st = notebook(api, { ...st, gone: st.gone.concat([s]) }, s);
      changed = true;
    }
    if (changed) api.put(KEY, st);
    if (st.phase === 'talk' && everyone(api, st, st.rdy)) return endTalk(api, st);
    if (st.phase === 'vote' && everyone(api, st, st.voted)) return closeVote(api);
    return undefined;
  },

  hint(api, slot) {
    const st = api.get(KEY);
    if (!st || !LIVE_PHASES.includes(st.phase) || !st.in.includes(slot)) return null;
    const culprit = secretCulprit(st);
    const live = new Set(present(api));
    if (slot !== culprit) {
      const safe = st.in.filter((s) => s !== slot && s !== culprit && live.has(s));
      if (!safe.length) return null;
      return `👀 ${nameOf(api, safe[Math.floor(api.random() * safe.length) % safe.length])} is innocent`;
    }
    const card = cardOf(api, st, slot);
    if (!card || card.c !== 'x') return null;
    const time = card.cr[1];
    const lone = loneAt(api, st, time).filter((s) => s !== culprit && live.has(s));
    const who = Number.isInteger(card.fr) && lone.includes(card.fr) ? card.fr : lone[0];
    if (!Number.isInteger(who)) return null;
    const set = settingById(st.set) || SETTINGS[0];
    return `👀 ${nameOf(api, who)} was alone at ${set.times[time]} too. Nobody can back them up.`;
  },

  awards(api) {
    return list(
      prize(api, 'escaped', 'Master of disguise', '🎭', (n) => (n > 1 ? `Got away with it ${n} times` : 'Did it and got away with it')),
      prize(api, 'sharp', 'Sharp detective', '🔍', (n) => (n > 1 ? `Fingered the culprit ${n} times` : 'Voted for the real culprit')),
      prize(api, 'objects', 'Object expert', '🧐', (n) => (n > 1 ? `Named the object ${n} times` : 'Named the object that did it')),
    );
  },

  results() {
    return { extra: {} };
  },

  model(snap, local = {}) {
    const st = snap.state[KEY];
    if (!st || !Array.isArray(st.seats) || !Array.isArray(st.in)) return null;
    return buildModel(snap, st, local);
  },
};

function seatName(seat) {
  if (!seat) return 'Someone';
  return `${seat.char} (${seat.isMe ? 'you' : seat.name})`;
}

export function buildModel(snap, st, local) {
  const set = settingById(st.set) || SETTINGS[0];
  const mine = snap.meSlot;
  const bySlot = new Map(snap.players.filter((p) => p.slot !== null).map((p) => [p.slot, p]));
  const reveal = st.phase === 'reveal';
  const seats = st.seats.map(([slot, ci, ta, tb]) => {
    const p = bySlot.get(slot);
    const f = p ? face(p, mine) : { id: null, name: 'Player', username: null, initials: 'P', hue: 20, avatar: null, isMe: false };
    const ch = set.chars[ci] || { n: 'A Guest', t: 'a guest' };
    return {
      slot,
      ...f,
      present: Boolean(p && p.present),
      char: ch.n,
      role: ch.t,
      traits: [ta, tb].map((t) => (TRAITS[t] ? TRAITS[t].tag : '')),
      ready: Array.isArray(st.rdy) && st.rdy.includes(slot),
      voted: st.phase === 'vote' && st.voted.includes(slot),
      gone: Array.isArray(st.gone) && st.gone.includes(slot),
      isCulprit: reveal && st.culprit === slot,
    };
  });
  const seatOf = new Map(seats.map((s) => [s.slot, s]));
  const ctx = { set, rooms: st.rooms, objs: st.objs, vic: st.vic, who: (s) => seatName(seatOf.get(s)) };
  const playing = mine !== null && st.in.includes(mine) && snap.meJoined !== false;
  const waiting = mine !== null && !playing && Array.isArray(st.wait) && st.wait.includes(mine);
  const card = playing ? openCard(snap.state[dossierKey(mine)], st, mine) : null;
  const role = !playing ? 'watch' : card && card.c === 'x' ? 'culprit' : 'innocent';
  const known = (st.ev || []).find((c) => c[0] === TIME);
  const crimeTime = role === 'culprit' && card ? card.cr[1] : known ? known[1] : null;
  let file = null;
  if (card && !reveal) {
    const me = seatOf.get(mine);
    file = {
      culprit: card.c === 'x',
      char: me ? me.char : 'A Guest',
      role: me ? me.role : '',
      traits: me ? me.traits : [],
      timeline: card.tl.map((p, t) => ({ time: timeName(ctx, t), room: roomName(ctx, p), key: t === crimeTime, cover: card.c === 'x' && t === card.cr[1] ? roomName(ctx, card.cv) : null })),
      clues: card.c === 'i' ? card.cl.map((c) => describe(c, ctx)) : [],
      crime: card.c === 'x' ? CULPRIT_TEXT.crime.replace('{room}', roomName(ctx, card.cr[0])).replace('{time}', timeName(ctx, card.cr[1])).replace('{object}', objectName(ctx, card.cr[2])) : null,
      cover: card.c === 'x' ? CULPRIT_TEXT.cover.replace('{room}', roomName(ctx, card.cv)).replace('{time}', timeName(ctx, card.cr[1])) : null,
      point:
        card.c === 'x'
          ? Number.isInteger(card.fr) && seatOf.get(card.fr)
            ? CULPRIT_TEXT.point.replace('{who}', seatName(seatOf.get(card.fr))).replace('{time}', timeName(ctx, card.cr[1]))
            : CULPRIT_TEXT.nobody.replace('{time}', timeName(ctx, card.cr[1]))
          : null,
    };
  }
  const evidence = (st.ev || []).map((c, i) => ({ i, kind: c[0] === NOTE ? 'note' : c[0] === TIME ? 'time' : c[0] === ROOM ? 'room' : c[0] === HAS ? 'has' : 'other', text: describe(c, ctx, { pub: true }) }));
  const victim = set.victims[st.vic] || set.victims[0];
  const scream = set.scream[st.k % set.scream.length].replace('{victim}', victim.n).replace('{title}', victim.t || victim.title);
  const live = st.in.filter((s) => seatOf.get(s) && seatOf.get(s).present);
  const span = { brief: BRIEF_MS, talk: st.tms || 120000, clue: CLUE_MS, vote: VOTE_MS, reveal: REVEAL_MS }[st.phase] || REVEAL_MS;
  const voteAt = st.phase === 'vote' ? st.starts : null;
  const localVote = local && local.at === voteAt && voteAt !== null ? local : null;
  const iVoted = mine !== null && st.phase === 'vote' && (st.voted.includes(mine) || Boolean(localVote && Number.isInteger(localVote.vote)));
  const iReady = mine !== null && st.phase === 'talk' && (st.rdy.includes(mine) || (local && local.readyAt === st.starts));
  let rev = null;
  if (reveal) {
    const counts = st.counts || {};
    const tallyRows = seats
      .map((s) => ({ ...s, count: counts[s.slot] || 0, by: Object.entries(st.votes || {}).filter(([, t]) => t === s.slot).map(([v]) => seatOf.get(Number(v))).filter(Boolean) }))
      .filter((s) => s.count > 0)
      .sort((a, b) => b.count - a.count || a.slot - b.slot);
    const crime = Array.isArray(st.crime) ? st.crime : [0, 1, 0];
    rev = {
      culprit: seatOf.get(st.culprit) || null,
      room: roomName(ctx, crime[0]),
      time: timeName(ctx, crime[1]),
      object: objectName(ctx, crime[2]),
      crimeTime: crime[1],
      cover: Number.isInteger(st.cv) ? roomName(ctx, st.cv) : null,
      caught: Boolean(st.caught),
      tally: tallyRows,
      max: Math.max(1, ...tallyRows.map((t) => t.count)),
      objRight: Object.entries(st.ow || {}).filter(([v, o]) => Number(v) !== st.culprit && o === crime[2]).map(([v]) => seatOf.get(Number(v))).filter(Boolean),
      timelines: seats.filter((s) => st.tls && Array.isArray(st.tls[s.slot])).map((s) => ({ ...s, rooms: st.tls[s.slot].map((p) => roomName(ctx, p)) })),
      gains: Object.entries(st.gained || {})
        .map(([slot, pts]) => ({ seat: seatOf.get(Number(slot)), pts }))
        .filter((g) => g.seat && g.pts > 0)
        .sort((a, b) => b.pts - a.pts || a.seat.slot - b.seat.slot),
    };
  }
  return {
    phase: st.phase,
    r: st.r,
    rounds: st.rounds,
    stage: st.stage,
    stages: st.stages,
    starts: st.starts,
    ends: st.ends,
    span,
    note: st.note || null,
    setting: { id: set.id, name: set.name, emoji: set.emoji, intro: set.intro },
    victim: { name: victim.n, title: victim.t || victim.title },
    scream,
    times: set.times.slice(0, TIMES),
    role,
    playing,
    waiting,
    watching: !playing,
    file,
    seats,
    evidence,
    objects: st.objs.map((o, i) => ({ i, name: set.objects[o] || '?' })),
    readyCount: st.phase === 'talk' ? st.rdy.filter((s) => live.includes(s)).length : 0,
    players: live.length,
    canReady: st.phase === 'talk' && playing && !iReady,
    iReady,
    lastTalk: st.phase === 'talk' && st.stage >= st.stages,
    voteAt,
    canVote: st.phase === 'vote' && playing && !iVoted,
    iVoted,
    myVote: localVote && Number.isInteger(localVote.vote) ? localVote.vote : null,
    myObj: localVote && Number.isInteger(localVote.o) ? localVote.o : null,
    votedCount: st.phase === 'vote' ? st.voted.length : 0,
    reveal: rev,
    gained: mine !== null && st.gained ? st.gained[mine] || 0 : 0,
    culpritMe: role === 'culprit',
  };
}

export default alibi;

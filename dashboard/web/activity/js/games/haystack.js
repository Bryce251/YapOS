import {
  PROMPTS,
  HAY_CATS,
  promptById,
  judgeAnswer,
  answerAt,
  answerIndex,
  answerKeys,
  statsShare,
  pointsFor,
  labelFor,
  pipsFor,
  dailyPrompts,
  DAILY_PROMPTS,
  DAILY_PICKS,
  DAILY_TIMER,
  ROOM_BONUS,
  HAY_PICKS_MAX,
  ANSWER_MAX,
} from './haystack-core.js';
import { loadStats, cachedStats, postTally } from './haystack-rare.js';
import { dayKey } from '../daily.js';
import { face } from './trivia.js';
import { award, roundAt, say, streak, bump, prize, bestStreak, keep, reel, list, nameOf, funMem } from './funkit.js';

export const KEY = 'haystack';
export const REV = 'haystack.r';
export const GRACE_MS = 1200;
export const REVEAL_MS = 9000;
export const LATE_MIN_MS = 10000;
export const HOST_MIN_MS = 8000;
export const USED_MAX = 40;
export const TOP_SHOW = 5;
export const MISS_SHOW = 3;
export const NEEDLE_POINTS = 250;

export { ROOM_BONUS, ANSWER_MAX, DAILY_PICKS, DAILY_PROMPTS, DAILY_TIMER };

function present(api) {
  return api.players().map((p) => p.slot);
}

function inPlay(st) {
  return Array.isArray(st.in) ? st.in : [];
}

function fresh(api, st) {
  const cur = api.memory.cur;
  return cur && cur.n === st.n ? cur : null;
}

function catIds(api) {
  const all = HAY_CATS.map((c) => c.id);
  const picked = Array.isArray(api.settings.cats) ? api.settings.cats.filter((c) => all.includes(c)) : [];
  return picked.length ? picked : all;
}

export function promptPool(cats) {
  const ids = Array.isArray(cats) && cats.length ? cats : HAY_CATS.map((c) => c.id);
  const out = PROMPTS.filter((p) => ids.includes(p.cat));
  return out.length ? out : PROMPTS.slice();
}

export function pickPrompt(cats, used, random = Math.random) {
  const all = promptPool(cats);
  const seen = new Set(Array.isArray(used) ? used : []);
  let options = all.filter((p) => !seen.has(p.id));
  if (!options.length) options = all;
  return options[Math.floor(random() * options.length) % options.length].id;
}

function picksOf(api) {
  const n = Number(api.settings.picks);
  return Number.isInteger(n) && n >= 1 ? Math.min(HAY_PICKS_MAX, n) : 5;
}

function round(api, i, total, daily, usedBefore, note = null) {
  const prev = api.get(KEY);
  const n = (prev && prev.n ? prev.n : 0) + 1;
  const used = Array.isArray(usedBefore) ? usedBefore.slice(-USED_MAX) : [];
  const cats = catIds(api);
  let p;
  if (daily) p = dailyPrompts(daily)[i] || dailyPrompts(daily)[0];
  else {
    const nx = api.memory.nx;
    const ok = typeof nx === 'string' && promptById(nx) && !used.includes(nx) && cats.includes(promptById(nx).cat);
    p = ok ? nx : pickPrompt(cats, used, api.random);
  }
  const pk = daily ? DAILY_PICKS : picksOf(api);
  const tm = daily ? DAILY_TIMER : Number(api.settings.timer) || 45;
  const starts = api.now();
  const ends = starts + tm * 1000;
  api.memory.cur = { n, picks: {} };
  loadStats(p);
  if (!daily && i + 1 < total) {
    api.memory.nx = pickPrompt(cats, used.concat([p]), api.random);
    loadStats(api.memory.nx);
  } else api.memory.nx = null;
  roundAt(api, i + 1, total);
  api.put(REV, null);
  api.put(KEY, {
    v: 1,
    n,
    i,
    total,
    phase: 'play',
    p,
    pk,
    daily: daily || null,
    in: present(api),
    wait: [],
    done: [],
    cnt: {},
    rq: prev && prev.rq ? prev.rq : 0,
    note,
    gained: {},
    starts,
    ends,
    used: used.concat([p]).slice(-USED_MAX),
  });
  api.setDeadline(ends + GRACE_MS);
}

function next(api, st) {
  if (st.i + 1 < st.total && api.players().length) return round(api, st.i + 1, st.total, st.daily, st.used);
  return api.finish();
}

function admit(api, st, slot) {
  if (!Number.isInteger(slot) || st.phase !== 'play') return false;
  if (!Array.isArray(st.in)) st.in = [];
  if (!Array.isArray(st.wait)) st.wait = [];
  if (st.in.includes(slot) || st.wait.includes(slot)) return false;
  if (st.ends - api.now() >= LATE_MIN_MS) st.in.push(slot);
  else st.wait.push(slot);
  return true;
}

function everyone(api, st) {
  const live = present(api).filter((s) => inPlay(st).includes(s));
  return live.length > 0 && live.every((s) => st.done.includes(s));
}

function sheetOf(cur, slot) {
  if (!cur.picks[slot]) cur.picks[slot] = { list: [], synced: false };
  return cur.picks[slot];
}

function playOpen(api, st, action) {
  return Boolean(st) && st.phase === 'play' && action.n === st.n && api.now() <= st.ends + GRACE_MS;
}

function seat(api, st, slot) {
  if (inPlay(st).includes(slot)) return true;
  const admitted = api.players().some((p) => p.slot === slot) && admit(api, st, slot);
  if (!inPlay(st).includes(slot)) {
    if (admitted) api.put(KEY, st);
    return false;
  }
  return true;
}

function judgeInto(st, sheet, text) {
  if (sheet.list.length >= st.pk) return false;
  const r = judgeAnswer(st.p, typeof text === 'string' ? text : '');
  if (r.code === 'blank') return false;
  if (r.code === 'ok' && sheet.list.includes(r.k)) return false;
  sheet.list.push(r.code === 'ok' ? r.k : null);
  return true;
}

function settle(api, st, slot, sheet, done) {
  st.cnt = { ...(st.cnt || {}), [slot]: sheet.list.length };
  if ((done || sheet.list.length >= st.pk) && !st.done.includes(slot)) st.done.push(slot);
  api.put(KEY, st);
  if (everyone(api, st)) reveal(api);
}

function pick(api, slot, action) {
  const st = api.get(KEY);
  if (!playOpen(api, st, action)) return;
  const cur = fresh(api, st);
  if (!cur || !seat(api, st, slot) || st.done.includes(slot)) return;
  const sheet = sheetOf(cur, slot);
  if (!judgeInto(st, sheet, action.t)) return;
  settle(api, st, slot, sheet, false);
}

function sync(api, slot, action) {
  const st = api.get(KEY);
  if (!playOpen(api, st, action) || !Array.isArray(action.t)) return;
  const cur = fresh(api, st);
  if (!cur || !seat(api, st, slot)) return;
  const sheet = sheetOf(cur, slot);
  if (sheet.synced || sheet.list.length) return;
  sheet.synced = true;
  for (const t of action.t.slice(0, st.pk)) judgeInto(st, sheet, t);
  settle(api, st, slot, sheet, action.d === true);
}

function lockIn(api, slot, action) {
  const st = api.get(KEY);
  if (!playOpen(api, st, action)) return;
  if (!inPlay(st).includes(slot) || st.done.includes(slot)) return;
  st.done.push(slot);
  api.put(KEY, st);
  if (everyone(api, st)) reveal(api);
}

export function scoreSheets(promptId, sheets, stats, bonusOn) {
  const prompt = promptById(promptId);
  const found = {};
  const slots = Object.keys(sheets || {})
    .map(Number)
    .filter((s) => Number.isInteger(s))
    .sort((a, b) => a - b);
  for (const s of slots) for (const k of new Set(sheets[s].filter(Boolean))) found[k] = (found[k] || 0) + 1;
  const rows = [];
  const totals = {};
  const detail = {};
  for (const s of slots) {
    let total = 0;
    const cells = [];
    const info = { wrong: 0, needles: 0, lone: 0, best: null };
    for (const k of sheets[s]) {
      if (!k) {
        cells.push([-1, 0, 0]);
        info.wrong += 1;
        continue;
      }
      const base = prompt ? pointsFor(statsShare(prompt, k, stats)) : 0;
      const lone = Boolean(bonusOn) && found[k] === 1;
      const pts = base + (lone ? ROOM_BONUS : 0);
      total += pts;
      cells.push([answerIndex(promptId, k), pts, lone ? 1 : 0]);
      if (base >= NEEDLE_POINTS) info.needles += 1;
      if (lone) info.lone += 1;
      if (!info.best || base > info.best.base) info.best = { k, base };
    }
    rows.push([s, cells]);
    totals[s] = total;
    detail[s] = info;
  }
  return { rows, totals, found, detail };
}

export function topShares(promptId, stats, max = TOP_SHOW) {
  const prompt = promptById(promptId);
  if (!prompt) return [];
  return answerKeys(promptId)
    .map((k, i) => [i, Math.round(statsShare(prompt, k, stats) * 1000)])
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, max);
}

export function missedGems(promptId, found, random = Math.random, max = MISS_SHOW) {
  const prompt = promptById(promptId);
  if (!prompt) return [];
  const got = new Set(Object.keys(found || {}));
  const left = [];
  prompt.a.forEach((row, i) => {
    const a = answerAt(promptId, i);
    if (row[1] === 3 && a && !got.has(a.k)) left.push(i);
  });
  for (let i = left.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1)) % (i + 1);
    [left[i], left[j]] = [left[j], left[i]];
  }
  return left.slice(0, max);
}

function cheer(api, st, scored, slots) {
  const prompt = promptById(st.p);
  let best = null;
  for (const s of slots) {
    const b = scored.detail[s].best;
    if (b && (!best || b.base > best.base)) best = { slot: s, ...b };
  }
  if (best && best.base >= NEEDLE_POINTS) {
    const name = answerAt(st.p, answerIndex(st.p, best.k)).name;
    say(api, 'custom', { text: `🪡 ${nameOf(api, best.slot)} found a needle in the haystack: ${name}!` });
    keep(api, `${nameOf(api, best.slot)} found ${name} for "${prompt.p}". ${labelFor(best.base)}!`, best.slot, best.base / 50);
    return;
  }
  if (slots.length >= 3) {
    const all = Object.entries(scored.found).find(([, c]) => c === slots.length);
    if (all) {
      say(api, 'custom', { text: `🌾 Everyone said ${answerAt(st.p, answerIndex(st.p, all[0])).name}. Great minds, small points.` });
      return;
    }
  }
  if (slots.length && slots.every((s) => scored.totals[s] === 0)) say(api, 'custom', { text: '🙈 Not one right answer. The haystack wins this round.' });
}

function reveal(api) {
  const st = api.get(KEY);
  if (!st || st.phase !== 'play') return;
  const cur = fresh(api, st);
  const stats = cachedStats(st.p) || { plays: 0, counts: {} };
  const sheets = {};
  for (const slot of inPlay(st)) {
    const s = cur && cur.picks[slot];
    if (s && s.list.length) sheets[slot] = s.list.slice(0, st.pk);
  }
  const slots = Object.keys(sheets).map(Number);
  const scored = scoreSheets(st.p, sheets, stats, !st.daily && slots.length >= 2);
  const fx = funMem(api);
  fx.rounds = (fx.rounds || 0) + 1;
  if (!fx.sure) fx.sure = {};
  const gained = {};
  let top = 0;
  for (const s of slots) {
    const info = scored.detail[s];
    const total = scored.totals[s];
    if (total > 0) gained[s] = award(api, s, total);
    top = Math.max(top, total);
    if (info.needles) bump(api, 'needle', s, info.needles);
    if (info.lone) bump(api, 'orig', s, info.lone);
    const sure = fx.sure[s] || { r: 0, w: 0 };
    fx.sure[s] = { r: sure.r + 1, w: sure.w + info.wrong };
  }
  for (const s of inPlay(st)) streak(api, s, top > 0 && scored.totals[s] === top);
  cheer(api, st, scored, slots);
  let tl = 0;
  if (!st.daily && slots.length) {
    postTally(st.p, slots.length, scored.found);
    tl = 1;
  }
  api.put(REV, { n: st.n, p: st.p, rows: scored.rows, top: topShares(st.p, stats), miss: missedGems(st.p, scored.found, api.random), tl });
  api.memory.cur = null;
  const starts = api.now();
  const ends = starts + REVEAL_MS;
  api.put(KEY, { ...st, phase: 'reveal', note: st.note === 'host' ? null : st.note, gained, starts, ends });
  api.setDeadline(ends);
}

function sureThing(api) {
  const fx = funMem(api);
  const rounds = fx.rounds || 0;
  if (rounds < 2 || !fx.sure) return null;
  let low = Infinity;
  let who = [];
  for (const [k, v] of Object.entries(fx.sure)) {
    const s = Number(k);
    if (!Number.isInteger(s) || v.r < rounds) continue;
    if (v.w < low) {
      low = v.w;
      who = [s];
    } else if (v.w === low) who.push(s);
  }
  return who.length ? { slots: who.sort((a, b) => a - b), w: low } : null;
}

const SETTINGS = Object.freeze([
  Object.freeze({ id: 'rounds', label: 'Rounds', type: 'choice', options: [3, 5, 8].map((v) => ({ value: v, label: String(v) })), default: 5 }),
  Object.freeze({ id: 'timer', label: 'Time to answer', type: 'choice', options: [30, 45, 60, 90].map((v) => ({ value: v, label: `${v} s` })), default: 45 }),
  Object.freeze({ id: 'picks', label: 'Picks per prompt', type: 'choice', options: [3, 5, 8].map((v) => ({ value: v, label: String(v) })), default: 5 }),
  Object.freeze({ id: 'cats', label: 'Categories', type: 'multi', options: HAY_CATS.map((c) => ({ value: c.id, label: `${c.emoji} ${c.name}` })), default: HAY_CATS.map((c) => c.id) }),
  Object.freeze({ id: 'daily', label: 'Daily challenge', type: 'toggle', default: false, daily: 'haystack' }),
]);

const HOW_TO = Object.freeze([
  'A prompt appears, like "Name a fruit".',
  'Type answers one at a time. You get a few picks each round.',
  'Right answers score more the rarer they are across everyone who has played Haystack.',
  'Wrong answers score nothing and use up a pick.',
  'Answers nobody else in the room gave earn a bonus.',
]);

function groupsOf(st, rev, faceOf, mine) {
  const groups = new Map();
  for (const [slot, cells] of rev.rows) {
    if (!Array.isArray(cells)) continue;
    for (const cell of cells) {
      const [ai, pts, flag] = cell;
      if (!Number.isInteger(ai) || ai < 0) continue;
      const a = answerAt(st.p, ai);
      if (!a) continue;
      const base = pts - (flag ? ROOM_BONUS : 0);
      if (!groups.has(ai)) groups.set(ai, { i: ai, name: a.name, pts: base, label: labelFor(base), pips: pipsFor(base), who: [], mine: false, lone: Boolean(flag) });
      const g = groups.get(ai);
      const f = faceOf(slot);
      if (f) g.who.push(f);
      if (slot === mine) g.mine = true;
    }
  }
  return [...groups.values()].sort((a, b) => b.pts - a.pts || b.who.length - a.who.length || a.name.localeCompare(b.name));
}

const haystack = {
  id: 'haystack',
  name: 'Haystack',
  emoji: '🌾',
  category: 'quiz',
  blurb: 'Name a fruit, a planet, a dog breed... Right answers score more the rarer they are. Find the needle!',
  howTo: HOW_TO,
  minPlayers: 1,
  keys: [KEY, REV],
  cards: ['swap', 'double', 'peek'],
  settings: SETTINGS,

  start(api) {
    api.put(REV, null);
    const daily = api.settings.daily ? dayKey(api.now()) : null;
    const total = daily ? DAILY_PROMPTS : Math.max(1, Math.min(Number(api.settings.rounds) || 5, promptPool(catIds(api)).length));
    api.memory.nx = null;
    round(api, 0, total, daily, []);
  },

  intent(api, slot, action) {
    if (!action || typeof action.type !== 'string') return;
    if (action.type === 'pick') pick(api, slot, action);
    else if (action.type === 'sync') sync(api, slot, action);
    else if (action.type === 'done') lockIn(api, slot, action);
  },

  hint(api, slot) {
    const st = api.get(KEY);
    if (!st || st.phase !== 'play') return null;
    const prompt = promptById(st.p);
    if (!prompt) return null;
    const cur = fresh(api, st);
    const got = new Set();
    if (cur) for (const s of Object.values(cur.picks)) for (const k of s.list) if (k) got.add(k);
    const options = [];
    prompt.a.forEach((row, i) => {
      const a = answerAt(st.p, i);
      if (a && row[1] >= 2 && !got.has(a.k)) options.push(a);
    });
    if (!options.length) return null;
    const a = options[Math.floor(api.random() * options.length) % options.length];
    const letter = Array.from(a.name.trim())[0].toUpperCase();
    return `👀 One answer nobody here has found yet starts with "${letter}".`;
  },

  results(api) {
    const st = api.get(KEY);
    return { extra: {}, ...(st && typeof st.daily === 'string' ? { daily: st.daily } : {}) };
  },

  awards(api) {
    const hot = bestStreak(api, 2);
    const sure = sureThing(api);
    return list(
      prize(api, 'needle', 'Needle finder', '🪡', (n) => (n > 1 ? `Found ${n} needle-rare answers` : 'Found a needle-rare answer')),
      prize(api, 'orig', 'Original thinker', '💡', (n) => `${n} answers nobody else in the room gave`, 2),
      sure ? { title: 'Sure thing', emoji: '🎯', who: sure.slots, why: sure.w ? `Only ${sure.w} wrong ${sure.w === 1 ? 'pick' : 'picks'} all game` : 'Not a single wrong pick all game' } : null,
      hot ? { title: 'On a roll', emoji: '🔥', who: hot.slots, why: `Top score ${hot.n} rounds in a row` } : null,
    );
  },

  highlights(api) {
    return reel(api);
  },

  deadline(api) {
    const st = api.get(KEY);
    if (!st) return api.finish();
    if (st.phase === 'play') return reveal(api);
    return next(api, st);
  },

  admin(api, action) {
    const st = api.get(KEY);
    if (!st || !action) return false;
    if (action.type === 'skip') {
      haystack.deadline(api);
      return true;
    }
    if (action.type === 'time') {
      const ends = api.shift(st.ends, action.ms);
      api.put(KEY, { ...st, ends });
      api.setDeadline(st.phase === 'play' ? ends + GRACE_MS : ends);
      return true;
    }
    return false;
  },

  resume(api) {
    const st = api.get(KEY);
    if (!st || !promptById(st.p)) return haystack.start(api);
    if (st.phase === 'play' && !fresh(api, st)) {
      api.memory.cur = { n: st.n, picks: {} };
      loadStats(st.p);
      const ends = Math.max(st.ends, api.now() + HOST_MIN_MS);
      api.put(KEY, { ...st, rq: (st.rq || 0) + 1, note: 'host', ends, done: [], cnt: {} });
      api.setDeadline(ends + GRACE_MS);
      return undefined;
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
    if (!st || st.phase !== 'play') return;
    let added = false;
    for (const p of api.players()) if (admit(api, st, p.slot)) added = true;
    if (added) api.put(KEY, st);
    if (everyone(api, st)) reveal(api);
  },

  model(snap, local = {}) {
    const st = snap.state[KEY];
    if (!st || typeof st.p !== 'string') return null;
    const prompt = promptById(st.p);
    if (!prompt) return null;
    const mine = snap.meSlot;
    const bySlot = new Map(snap.players.filter((p) => p.slot !== null).map((p) => [p.slot, p]));
    const faceOf = (s) => (bySlot.has(s) ? face(bySlot.get(s), mine) : null);
    const playing = mine !== null && inPlay(st).includes(mine);
    const waiting = mine !== null && Array.isArray(st.wait) && st.wait.includes(mine);
    const done = Array.isArray(st.done) ? st.done : [];
    const cnt = st.cnt && typeof st.cnt === 'object' ? st.cnt : {};
    const lp = local && local.n === st.n && Array.isArray(local.picks) ? local.picks : [];
    const used = Math.min(st.pk, Math.max(lp.length, mine !== null ? Number(cnt[mine]) || 0 : 0));
    const iDone = mine !== null && (done.includes(mine) || (local && local.n === st.n && local.done === true));
    const live = inPlay(st).filter((s) => bySlot.has(s) && bySlot.get(s).present);
    const rv = st.phase === 'reveal' ? snap.state[REV] : null;
    const rev = rv && rv.n === st.n && rv.p === st.p && Array.isArray(rv.rows) ? rv : null;
    const cat = HAY_CATS.find((c) => c.id === prompt.cat);
    let myPicks = lp.map((x) => ({ text: x.name || x.t, ok: x.code === 'ok', pts: null, pips: 0, label: '', lone: false }));
    let groups = [];
    let board = [];
    let rarest = null;
    if (rev) {
      groups = groupsOf(st, rev, faceOf, mine);
      const row = rev.rows.find((r) => r[0] === mine);
      if (row && Array.isArray(row[1])) {
        myPicks = row[1].map(([ai, pts, flag], j) => {
          const a = ai >= 0 ? answerAt(st.p, ai) : null;
          const base = pts - (flag ? ROOM_BONUS : 0);
          return { text: a ? a.name : (lp[j] && lp[j].t) || 'Miss', ok: Boolean(a), pts, pips: a ? pipsFor(base) : 0, label: a ? labelFor(base) : '', lone: Boolean(flag) };
        });
      }
      board = rev.rows
        .map(([slot, cells]) => ({
          who: faceOf(slot),
          slot,
          total: (cells || []).reduce((t, c) => t + (Number(c[1]) || 0), 0),
          hits: (cells || []).filter((c) => c[0] >= 0).length,
          misses: (cells || []).filter((c) => c[0] < 0).length,
        }))
        .filter((r) => r.who)
        .sort((a, b) => b.total - a.total || a.slot - b.slot);
      rarest = groups.length && groups[0].pts >= 150 ? groups[0] : null;
    }
    const top = rev && Array.isArray(rev.top) ? rev.top.map(([ai, pm]) => ({ name: (answerAt(st.p, ai) || {}).name || '', pct: Math.round(pm) / 10 })).filter((x) => x.name) : [];
    const gems = rev && Array.isArray(rev.miss) ? rev.miss.map((ai) => (answerAt(st.p, ai) || {}).name).filter(Boolean) : [];
    return {
      phase: st.phase,
      n: st.n,
      i: st.i,
      number: st.i + 1,
      total: st.total,
      prompt: { id: prompt.id, text: prompt.p, emoji: prompt.e, cat: cat ? cat.name : '' },
      pk: st.pk,
      daily: typeof st.daily === 'string' ? st.daily : null,
      starts: st.starts,
      ends: st.ends,
      note: st.note || null,
      rq: st.rq || 0,
      playing,
      waiting,
      watching: !playing && !waiting,
      canPick: st.phase === 'play' && playing && !iDone && used < st.pk,
      iDone,
      used,
      left: Math.max(0, st.pk - used),
      myPicks,
      progress: live.map((s) => ({ who: faceOf(s), n: Math.min(st.pk, Number(cnt[s]) || 0), done: done.includes(s) })).filter((x) => x.who),
      done: done.filter((s) => live.includes(s)).length,
      players: live.length || inPlay(st).length,
      doneBy: done.map(faceOf).filter(Boolean),
      groups,
      board,
      rarest,
      top,
      gems,
      myGain: st.phase === 'reveal' && st.gained && mine !== null ? st.gained[mine] || 0 : 0,
      empty: st.phase === 'reveal' && Boolean(rev) && !groups.length,
    };
  },
};

export default haystack;

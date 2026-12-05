export const SAFETY_CATS = Object.freeze(['slur', 'sexual', 'custom']);
export const SAFETY_LEVELS = Object.freeze(['high', 'normal', 'low']);
export const SAFETY_KINDS = Object.freeze(['term', 'phrase', 'regex']);
export const SAFETY_MODES = Object.freeze(['word', 'prefix', 'inside']);

export const LIMITS = Object.freeze({
  textMax: 4000,
  keywordChars: 60,
  keywordLetters: 3,
  insideLetters: 6,
  unlessMax: 20,
  unlessChars: 30,
  keywordsMax: 500,
  regexMax: 50,
  regexChars: 120,
  matchesMax: 10,
  spanShort: 4,
  spanSingle: 12,
});

export const REGEX_SLOW_MS = 40;
export const REGEX_STRIKES = 3;
const PREFIX_LETTERS = 4;
const PHRASE_MIN = 2;
const PHRASE_MAX = 4;

export const SWEARS = Object.freeze([
  'fuck', 'fucks', 'fucked', 'fucker', 'fucking', 'motherfucker', 'fck', 'fk', 'fuck this', 'shit', 'shits', 'shitty', 'bullshit',
  'wtf', 'stfu', 'omfg', 'damn', 'dammit', 'goddamn', 'hell', 'ass', 'asshole', 'arse', 'arsehole', 'jackass', 'dumbass',
  'bitch', 'bitches', 'bitchy', 'bastard', 'crap', 'crappy', 'piss', 'pissed', 'dick', 'dickhead', 'prick', 'bloody',
  'bollocks', 'wanker', 'twat', 'cunt', 'douche', 'douchebag', 'screw you', 'frick', 'freaking', 'heck',
]);

export const HARMLESS = Object.freeze([
  'lollipop', 'i love lolipops', 'lol i think so', 'derp', 'terp', 'interpret this', 'therapist', 'therapeutic', 'grape juice',
  'scrape the drape', 'rapeseed oil', 'a raptor', 'skyscraper', 'parapet', 'newcomer', 'late comer', 'rapping is fun',
  'my rapper friend', 'shotgun', 'a shot of espresso', 'come here', 'class assignment', 'cheese', 'pizza',
  'i had cheese pizza for dinner', 'spice rack', 'spicy food', 'spick and span', 'flame retardant', 'chink in the armor',
  'the erp software', 'erp system rollout', 'the niger river', 'nigeria', 'he sniggered', 'a cocktail party', 'bass guitar',
  'assassin', 'scunthorpe', 'analysis', 'button', 'shitake mushrooms', 'cumulative', 'document', 'circumstance',
]);

const MENTION_RE = /<(?:@[&!]?|#)[^<>\s]{1,100}>|<a?:[\w~-]{1,64}:[^<>\s]{1,100}>/g;
const INVISIBLE_RE = /[­᠎​-‏⁠-⁤﻿︀-️]/;
const MARKS_RE = /\p{M}/gu;
const LETTER_RE = /^[a-z]$/;
const DIGIT_RE = /^[0-9]$/;
const SPACE_RE = /\s/;

const DIGITS = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 9: 'g' };
const SYMBOLS = { '@': 'a', $: 's', '!': 'i', '€': 'e' };

const LOOKS = {
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', 'у': 'y', 'і': 'i',
  'ӏ': 'l', 'к': 'k', 'т': 't', 'н': 'h', 'в': 'b', 'м': 'm', 'ѕ': 's', 'ј': 'j',
  'ԁ': 'd', 'α': 'a', 'ε': 'e', 'ι': 'i', 'κ': 'k', 'ν': 'v', 'ο': 'o', 'ρ': 'p',
  'τ': 't', 'υ': 'u', 'ı': 'i', 'ł': 'l', 'ø': 'o', 'đ': 'd', 'ħ': 'h', 'ß': 'ss',
  'æ': 'ae', 'œ': 'oe', 'ɡ': 'g', 'ᴀ': 'a', 'ʙ': 'b', 'ᴄ': 'c', 'ᴅ': 'd', 'ᴇ': 'e',
  'ɢ': 'g', 'ʜ': 'h', 'ɪ': 'i', 'ᴊ': 'j', 'ᴋ': 'k', 'ʟ': 'l', 'ᴍ': 'm', 'ɴ': 'n',
  'ᴏ': 'o', 'ᴘ': 'p', 'ʀ': 'r', 'ꜱ': 's', 'ᴛ': 't', 'ᴜ': 'u', 'ᴠ': 'v', 'ᴡ': 'w',
  'ʏ': 'y', 'ᴢ': 'z',
};

const LEVEL_RANK = { high: 0, normal: 1, low: 2 };
const CAT_RANK = { slur: 0, sexual: 1, custom: 2 };

const defaultNow = () => (globalThis.performance && typeof globalThis.performance.now === 'function' ? globalThis.performance.now() : Date.now());

function classify(c) {
  if (LETTER_RE.test(c)) return 'L';
  if (DIGIT_RE.test(c)) return 'D';
  if (c === '|' || Object.prototype.hasOwnProperty.call(SYMBOLS, c)) return 'S';
  return 'X';
}

function scan(src) {
  const cuts = [];
  for (const m of src.matchAll(MENTION_RE)) cuts.push([m.index, m.index + m[0].length]);
  const items = [];
  let alt = false;
  let ci = 0;
  for (let i = 0; i < src.length;) {
    const code = src.codePointAt(i);
    const s = i;
    const e = i + (code > 0xffff ? 2 : 1);
    i = e;
    while (ci < cuts.length && cuts[ci][1] <= s) ci++;
    if (ci < cuts.length && cuts[ci][0] <= s) {
      items.push({ c: ' ', k: 'X', s, e });
      continue;
    }
    const raw = String.fromCodePoint(code);
    const d = code < 128 ? raw.toLowerCase() : raw.normalize('NFKD').toLowerCase().replace(MARKS_RE, '');
    for (const ch of d) {
      if (INVISIBLE_RE.test(ch)) continue;
      const mapped = LOOKS[ch] ?? ch;
      for (const c of mapped) {
        const k = classify(c);
        if ((k === 'D' && c === '1') || c === '|') alt = true;
        items.push({ c, k, s, e });
      }
    }
  }
  return { items, alt };
}

function tokensOf(items, alt) {
  const tokens = [];
  let cur = null;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    let ch = null;
    if (it.k === 'L') ch = it.c;
    else if (it.k === 'D') ch = alt && it.c === '1' ? 'l' : DIGITS[it.c] ?? it.c;
    else if (it.k === 'S') {
      const next = items[i + 1];
      const before = !!next && (next.k === 'L' || next.k === 'D');
      if (it.c === '|') ch = before && alt ? 'l' : null;
      else if (before || (cur && it.c !== '!')) ch = SYMBOLS[it.c];
    }
    if (ch === null) {
      if (cur) tokens.push(cur);
      cur = null;
      continue;
    }
    if (!cur) cur = { t: ch, s: it.s, e: it.e };
    else {
      cur.t += ch;
      cur.e = it.e;
    }
  }
  if (cur) tokens.push(cur);
  return tokens;
}

export function normalizeText(text) {
  const src = String(text ?? '');
  const { items, alt } = scan(src);
  return { tokens: tokensOf(items, false), alt: alt ? tokensOf(items, true) : [] };
}

export function signatureOf(text) {
  return normalizeText(String(text ?? '').slice(0, LIMITS.textMax)).tokens.map((t) => rle(t.t).sq).join(' ');
}

function rle(str) {
  let sq = '';
  const runs = [];
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (sq.length && sq[sq.length - 1] === c) runs[runs.length - 1]++;
    else {
      sq += c;
      runs.push(1);
    }
  }
  return { sq, runs };
}

const runOk = (tc, kc) => tc === kc || (tc >= 3 && tc > kc);

function runsEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!runOk(a[i], b[i])) return false;
  return true;
}

function runsAt(c, f, at) {
  const n = f.runs.length;
  for (let k = 0; k < n; k++) {
    const tc = c.runs[at + k];
    const kc = f.runs[k];
    const edge = (k === 0 && at > 0) || k === n - 1;
    if (edge ? tc < kc : !runOk(tc, kc)) return false;
  }
  return true;
}

function pluralForms(word, plural) {
  const list = plural ? [word, `${word}s`, `${word}es`, `${word}z`] : [word];
  return list.map(rle);
}

function cleanList(v) {
  return Array.isArray(v) ? v : v === undefined || v === null ? [] : null;
}

function keywordWords(text) {
  return normalizeText(text).tokens.map((t) => t.t);
}

function prepare(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = raw.kind ?? 'term';
  const cat = raw.cat;
  const level = raw.level ?? 'normal';
  const mode = kind === 'phrase' ? 'word' : raw.mode ?? 'word';
  if (!SAFETY_KINDS.includes(kind) || !SAFETY_CATS.includes(cat) || !SAFETY_LEVELS.includes(level) || !SAFETY_MODES.includes(mode)) return null;
  const text = typeof raw.text === 'string' ? raw.text.trim() : '';
  if (!text) return null;
  const base = { id: raw.id === undefined || raw.id === null ? null : String(raw.id), cat, level, kind, mode, term: text.slice(0, LIMITS.keywordChars) };
  if (kind === 'regex') {
    if (text.length > LIMITS.regexChars) return null;
    let re;
    try {
      re = new RegExp(text, 'iu');
    } catch {
      return null;
    }
    return { ...base, re, strikes: 0, off: false, unless: unlessForms(raw.unless) };
  }
  if (text.length > LIMITS.keywordChars) return null;
  const words = keywordWords(text);
  const plural = raw.plural !== false;
  if (kind === 'term') {
    if (words.length !== 1) return null;
    const one = rle(words[0]);
    if (one.sq.length < LIMITS.keywordLetters) return null;
    if (mode === 'prefix' && one.sq.length < PREFIX_LETTERS) return null;
    if (mode === 'inside' && one.sq.length < LIMITS.insideLetters) return null;
    return { ...base, word: words[0], forms: mode === 'word' ? pluralForms(words[0], plural) : [one], unless: unlessForms(raw.unless) };
  }
  if (words.length < PHRASE_MIN || words.length > PHRASE_MAX) return null;
  const compact = words.join('');
  if (rle(compact).sq.length < LIMITS.keywordLetters) return null;
  return {
    ...base,
    words: words.slice(0, -1).map(rle),
    lastForms: pluralForms(words[words.length - 1], plural),
    forms: pluralForms(compact, plural),
    unless: unlessForms(raw.unless),
  };
}

function unlessForms(v) {
  const list = cleanList(v) || [];
  const out = [];
  for (const u of list.slice(0, LIMITS.unlessMax)) {
    if (typeof u !== 'string') continue;
    const joined = keywordWords(u.slice(0, LIMITS.unlessChars)).join('');
    if (joined) out.push(...pluralForms(joined, true));
  }
  return out;
}

function addTo(map, key, value) {
  let list = map.get(key);
  if (!list) map.set(key, (list = []));
  list.push(value);
}

function eachCandidate(toks, rl, visit) {
  const c = { sq: '', runs: null, s: 0, e: 0 };
  for (let i = 0; i < toks.length; i++) {
    c.sq = rl[i].sq;
    c.runs = rl[i].runs;
    c.s = toks[i].s;
    c.e = toks[i].e;
    visit(c);
    if (toks[i].t.length > 2) continue;
    let sq = rl[i].sq;
    const runs = rl[i].runs.slice();
    let size = toks[i].t.length;
    let single = size === 1;
    for (let j = i + 1; j < toks.length; j++) {
      const t = toks[j].t;
      if (t.length > 2) break;
      if (t.length !== 1) single = false;
      if (j - i + 1 > (single ? LIMITS.spanSingle : LIMITS.spanShort)) break;
      for (let k = 0; k < t.length; k++) {
        if (sq[sq.length - 1] === t[k]) runs[runs.length - 1]++;
        else {
          sq += t[k];
          runs.push(1);
        }
      }
      size += t.length;
      if (size < 3) continue;
      c.sq = sq;
      c.runs = runs;
      c.s = toks[i].s;
      c.e = toks[j].e;
      visit(c);
    }
  }
}

function joinedOf(toks) {
  const text = toks.map((t) => t.t).join(' ');
  const owner = new Int32Array(text.length);
  let at = 0;
  toks.forEach((t, i) => {
    for (let k = 0; k < t.t.length; k++) owner[at + k] = i;
    if (at + t.t.length < text.length) owner[at + t.t.length] = i + 1;
    at += t.t.length + 1;
  });
  return { text, owner };
}

export function compileKeywords(list, { now = defaultNow } = {}) {
  const word = new Map();
  const first = new Map();
  const pre = new Map();
  const ins = new Map();
  const regexes = [];
  let plain = 0;
  let ref = 0;
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object' || raw.enabled === false) continue;
    const p = prepare(raw);
    if (!p) continue;
    if (p.kind === 'regex') {
      if (regexes.length >= LIMITS.regexMax) continue;
      p.ref = ref++;
      regexes.push(p);
      continue;
    }
    if (plain >= LIMITS.keywordsMax) continue;
    plain++;
    p.ref = ref++;
    if (p.kind === 'phrase') {
      addTo(first, p.words[0].sq, p);
      for (const f of p.forms) addTo(word, f.sq, { p, runs: f.runs });
    } else if (p.mode === 'word') {
      for (const f of p.forms) addTo(word, f.sq, { p, runs: f.runs });
    } else {
      const f = p.forms[0];
      addTo(p.mode === 'prefix' ? pre : ins, f.sq.slice(0, 3), { p, f });
    }
  }

  function match(text) {
    const src = String(text ?? '').slice(0, LIMITS.textMax);
    if (!src || !ref) return [];
    const norm = normalizeText(src);
    const best = new Map();
    const hit = (p, s, e) => {
      const cur = best.get(p.ref);
      if (!cur || s < cur.start) best.set(p.ref, { p, start: s, end: e });
    };
    const variants = norm.alt.length ? [norm.tokens, norm.alt] : [norm.tokens];
    const rls = variants.map((toks) => toks.map((t) => rle(t.t)));
    variants.forEach((toks, vi) => {
      const rl = rls[vi];
      if (first.size) {
        for (let i = 0; i < toks.length; i++) {
          const list = first.get(rl[i].sq);
          if (!list) continue;
          for (const ph of list) {
            const n = ph.words.length + 1;
            if (i + n > toks.length) continue;
            let ok = true;
            for (let k = 0; k < n && ok; k++) {
              const r = rl[i + k];
              const forms = k === n - 1 ? ph.lastForms : [ph.words[k]];
              ok = forms.some((f) => f.sq === r.sq && runsEqual(r.runs, f.runs));
            }
            if (ok) hit(ph, toks[i].s, toks[i + n - 1].e);
          }
        }
      }
      if (!word.size && !pre.size && !ins.size) return;
      eachCandidate(toks, rl, (c) => {
        const wl = word.get(c.sq);
        if (wl) for (const f of wl) if (runsEqual(c.runs, f.runs)) hit(f.p, c.s, c.e);
        if (c.sq.length < 3) return;
        if (pre.size) {
          const pl = pre.get(c.sq.slice(0, 3));
          if (pl) for (const { p, f } of pl) if (c.sq.startsWith(f.sq) && runsAt(c, f, 0)) hit(p, c.s, c.e);
        }
        if (ins.size) {
          for (let k = 0; k + 3 <= c.sq.length; k++) {
            const il = ins.get(c.sq.slice(k, k + 3));
            if (il) for (const { p, f } of il) if (c.sq.startsWith(f.sq, k) && runsAt(c, f, k)) hit(p, c.s, c.e);
          }
        }
      });
    });
    if (regexes.length) {
      const lower = src.toLowerCase();
      const same = lower.length === src.length;
      let joined = null;
      for (const rx of regexes) {
        if (rx.off) continue;
        const t0 = now();
        let found = null;
        try {
          const m = rx.re.exec(lower);
          if (m && m[0]) found = same ? [m.index, m.index + m[0].length] : [0, src.length];
          else if (norm.tokens.length) {
            joined ||= joinedOf(norm.tokens);
            const m2 = rx.re.exec(joined.text);
            if (m2 && m2[0]) {
              const a = joined.owner[m2.index];
              const b = joined.owner[Math.min(joined.text.length - 1, m2.index + m2[0].length - 1)];
              const ta = norm.tokens[Math.min(a, norm.tokens.length - 1)];
              const tb = norm.tokens[Math.min(Math.max(a, b), norm.tokens.length - 1)];
              found = ta && tb ? [ta.s, tb.e] : [0, src.length];
            }
          }
        } catch {
          found = null;
        }
        if (now() - t0 > REGEX_SLOW_MS && ++rx.strikes >= REGEX_STRIKES) rx.off = true;
        if (found) hit(rx, found[0], found[1]);
      }
    }
    if (!best.size) return [];
    let present = null;
    const has = (f) => {
      if (!present) {
        present = new Map();
        for (const rl of rls) for (const r of rl) addTo(present, r.sq, r.runs);
      }
      const list = present.get(f.sq);
      return !!list && list.some((runs) => runsEqual(runs, f.runs));
    };
    const out = [];
    for (const { p, start, end } of best.values()) {
      if (p.unless.length && p.unless.some(has)) continue;
      out.push({ id: p.id, cat: p.cat, level: p.level, term: p.term, start, end });
    }
    out.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || CAT_RANK[a.cat] - CAT_RANK[b.cat] || a.start - b.start);
    return out.slice(0, LIMITS.matchesMax).sort((a, b) => a.start - b.start || a.end - b.end);
  }

  return { size: ref, match, get disabled() { return regexes.filter((r) => r.off).map((r) => r.id); } };
}

export function primaryCat(matches) {
  const list = Array.isArray(matches) ? matches : [];
  for (const cat of SAFETY_CATS) if (list.some((m) => m && m.cat === cat)) return cat;
  return null;
}

export function maskTerm(term) {
  const chars = [...String(term ?? '').trim()];
  const shown = [];
  chars.forEach((c, i) => {
    if (!SPACE_RE.test(c)) shown.push(i);
  });
  if (!shown.length) return '';
  const firstAt = shown[0];
  const lastAt = shown.length > 2 ? shown[shown.length - 1] : -1;
  return chars.map((c, i) => (SPACE_RE.test(c) || i === firstAt || i === lastAt ? c : '*')).join('');
}

export function keywordKey(entry) {
  const kind = SAFETY_KINDS.includes(entry?.kind) ? entry.kind : 'term';
  const text = typeof entry?.text === 'string' ? entry.text.trim() : '';
  if (kind === 'regex') return `re:${text}`;
  const words = keywordWords(text);
  const mode = kind === 'phrase' ? 'word' : SAFETY_MODES.includes(entry?.mode) ? entry.mode : 'word';
  const body = kind === 'phrase' ? words.map((w) => rle(w).sq).join(' ') : rle(words.join('')).sq;
  return `${kind}:${mode}:${body}`;
}

const problem = (code, message) => ({ code, message });
const SWEAR_KEYS = new Set(SWEARS.map((s) => rle(keywordWords(s).join('')).sq));

function sampleHit(compiled, samples) {
  for (const s of samples) if (compiled.match(s).length) return s;
  return null;
}

export function validateKeyword(entry) {
  if (!entry || typeof entry !== 'object') return problem('bad_kind', 'Pick a word, a phrase or a pattern.');
  const kind = entry.kind ?? 'term';
  if (!SAFETY_KINDS.includes(kind)) return problem('bad_kind', 'Pick a word, a phrase or a pattern.');
  if (!SAFETY_CATS.includes(entry.cat)) return problem('bad_cat', 'Pick Slurs, Sexual or Custom.');
  if (!SAFETY_LEVELS.includes(entry.level ?? 'normal')) return problem('bad_level', 'Pick high, normal or low.');
  const mode = entry.mode ?? 'word';
  if (!SAFETY_MODES.includes(mode) || (kind !== 'term' && mode !== 'word')) return problem('bad_mode', 'Pick whole word, starts with, or anywhere inside. Phrases and patterns always use whole words.');
  const text = typeof entry.text === 'string' ? entry.text.trim() : '';
  const unless = cleanList(entry.unless);
  if (!unless || unless.length > LIMITS.unlessMax || unless.some((u) => typeof u !== 'string' || !u.trim() || u.trim().length > LIMITS.unlessChars || keywordWords(u).length !== 1)) {
    return problem('bad_unless', `"Unless" takes up to ${LIMITS.unlessMax} single words of up to ${LIMITS.unlessChars} characters each.`);
  }
  if (kind === 'regex') {
    if (!text) return problem('too_short', 'Type a pattern first.');
    if (text.length > LIMITS.regexChars) return problem('too_long', `Patterns can be up to ${LIMITS.regexChars} characters.`);
    let re;
    try {
      re = new RegExp(text, 'iu');
    } catch (e) {
      return problem('bad_regex', `That pattern doesn't work: ${String(e?.message || 'it has a mistake').slice(0, 120)}`);
    }
    if (re.test('') || re.test(' ')) return problem('too_broad', 'That pattern matches empty text, so it would catch every message.');
  } else {
    if (!text) return problem('too_short', `Keywords need at least ${LIMITS.keywordLetters} letters.`);
    if (text.length > LIMITS.keywordChars) return problem('too_long', `Keywords can be up to ${LIMITS.keywordChars} characters.`);
    const words = keywordWords(text);
    if (kind === 'term' && words.length > 1) return problem('bad_kind', "That's more than one word. Add it as a phrase instead.");
    if (kind === 'phrase' && (words.length < PHRASE_MIN || words.length > PHRASE_MAX)) return problem('bad_kind', `A phrase needs ${PHRASE_MIN} to ${PHRASE_MAX} words.`);
    const letters = rle(words.join('')).sq.length;
    if (letters < LIMITS.keywordLetters) return problem('too_short', `Keywords need at least ${LIMITS.keywordLetters} different letters.`);
    if (mode === 'prefix' && letters < PREFIX_LETTERS) return problem('too_short', `"Starts with" keywords need at least ${PREFIX_LETTERS} letters.`);
    if (mode === 'inside' && letters < LIMITS.insideLetters) return problem('too_short', `"Anywhere inside" keywords need at least ${LIMITS.insideLetters} letters, or they catch normal words.`);
    if (kind === 'term' && SWEAR_KEYS.has(rle(words.join('')).sq)) return problem('is_swear', "Swearing is allowed on YapOS. That word is a swear, not a slur or sexual term.");
  }
  const compiled = compileKeywords([{ ...entry, kind, mode, enabled: true }]);
  if (!compiled.size) return problem(kind === 'regex' ? 'bad_regex' : 'too_short', kind === 'regex' ? "That pattern doesn't work." : 'That keyword is too short to use.');
  const swear = sampleHit(compiled, SWEARS);
  if (swear) return problem('is_swear', `Swearing is allowed on YapOS, and that would also catch the swear "${swear}".`);
  const harmless = sampleHit(compiled, HARMLESS);
  if (harmless) return problem('too_broad', `That would also catch everyday text like "${harmless}". Make it more specific or add an "unless" word.`);
  return null;
}

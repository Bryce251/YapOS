import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SAFETY_CATS, SAFETY_LEVELS, SAFETY_KINDS, SAFETY_MODES, LIMITS, SWEARS, HARMLESS, REGEX_SLOW_MS,
  normalizeText, keywordKey, validateKeyword, compileKeywords, primaryCat, maskTerm, signatureOf,
} from '../../engine/safety-match.js';
import { SAFETY_SEEDS, encodeSeed, decodeSeed, defaultKeywords } from '../../engine/safety-seeds.js';
import { encodeTerm, decodeTerm } from '../../dashboard/web/activity/js/filter.js';
import { createMessageCache } from '../../engine/message-cache.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORDS = path.resolve(HERE, '..', '..', 'dashboard', 'web', 'activity', 'data', 'words.txt');

const seeds = compileKeywords(defaultKeywords());
const ids = (list) => list.map((m) => m.id);
const kw = (text, extra = {}) => ({ id: `k:${text}`, cat: 'custom', kind: 'term', text, ...extra });
const one = (entry, text) => compileKeywords([entry]).match(text);

test('safety-match: the shared lists and limits are the agreed ones', () => {
  assert.deepEqual([...SAFETY_CATS], ['slur', 'sexual', 'custom']);
  assert.deepEqual([...SAFETY_LEVELS], ['high', 'normal', 'low']);
  assert.deepEqual([...SAFETY_KINDS], ['term', 'phrase', 'regex']);
  assert.deepEqual([...SAFETY_MODES], ['word', 'prefix', 'inside']);
  assert.deepEqual({ ...LIMITS }, { textMax: 4000, keywordChars: 60, keywordLetters: 3, insideLetters: 6, unlessMax: 20, unlessChars: 30, keywordsMax: 500, regexMax: 50, regexChars: 120, matchesMax: 10, spanShort: 4, spanSingle: 12 });
  for (const s of ['lollipop', 'i love lolipops', 'derp', 'terp', 'interpret this', 'therapist', 'grape juice', 'newcomer', 'late comer', 'rapping is fun', 'my rapper friend', 'shotgun', 'a shot of espresso', 'come here', 'class assignment', 'cheese', 'pizza', 'spice rack', 'spick and span', 'flame retardant', 'chink in the armor', 'the erp software', 'erp system rollout']) {
    assert.ok(HARMLESS.includes(s), `HARMLESS has "${s}"`);
  }
  for (const s of ['fuck this', 'shit', 'wtf', 'stfu', 'damn', 'bitch', 'ass', 'bastard', 'crap', 'piss', 'motherfucker']) assert.ok(SWEARS.includes(s), `SWEARS has "${s}"`);
  assert.ok(Object.isFrozen(SWEARS) && Object.isFrozen(HARMLESS) && Object.isFrozen(LIMITS));
});

test('safety-match: normalizing keeps offsets into the original text', () => {
  assert.deepEqual(normalizeText('ab​cd ef').tokens, [{ t: 'abcd', s: 0, e: 5 }, { t: 'ef', s: 6, e: 8 }]);
  assert.deepEqual(normalizeText('ｚｏｒｂ').tokens, [{ t: 'zorb', s: 0, e: 4 }], 'fullwidth letters fold');
  assert.deepEqual(normalizeText('zórb!').tokens, [{ t: 'zorb', s: 0, e: 5 }], 'accents are stripped, a trailing ! splits');
  assert.deepEqual(normalizeText('\u{1D433}\u{1D428}\u{1D42B}\u{1D41B}').tokens, [{ t: 'zorb', s: 0, e: 8 }], 'math letters keep their two-unit offsets');
  assert.deepEqual(normalizeText('сор ᴄᴏᴘ').tokens.map((t) => t.t), ['cop', 'cop'], 'Cyrillic look-alikes and small caps fold');
  assert.deepEqual(normalizeText('Z0RB $um @ll').tokens.map((t) => t.t), ['zorb', 'sum', 'all']);
  assert.deepEqual(normalizeText('zorb! ! @ $').tokens.map((t) => t.t), ['zorb'], 'a lone symbol or a trailing ! is never a letter');
  assert.deepEqual(normalizeText('zorb$ plim@, $um').tokens.map((t) => t.t), ['zorbs', 'plima', 'sum'], 'a trailing @ or $ still stands for a letter');
  assert.deepEqual(normalizeText('hi <@a0000000-0000-4000-8000-000000000004> <#c0000000-0000-4000-8000-000000000001> <:wave:123> <a:x:9> yo').tokens.map((t) => t.t), ['hi', 'yo'], 'mentions and custom emoji never become words');
  assert.deepEqual(normalizeText('l1|y').tokens.map((t) => t.t), ['li', 'y']);
  assert.deepEqual(normalizeText('l1|y').alt.map((t) => t.t), ['llly']);
  assert.deepEqual(normalizeText('hello there').alt, [], 'no alternate spelling when there is no 1 or |');
  assert.deepEqual(normalizeText('').tokens, []);
  assert.deepEqual(normalizeText(null).tokens, []);
});

test('safety-match: the owner examples are caught, however they are spelled', () => {
  const hits = {
    'seed:sexual:1': ['c o o m e r', 'c.o.o.m.e.r', 'C00MER', 'cooomer', 'coomers', 'ᴄoomer', 'co​omer'],
    'seed:sexual:2': ['l0li', '1o1i', 'l-o-l-i', 'lo li', 'l o l i', 'lolis', 'lolí'],
    'seed:sexual:6': ['anyone want to erp', 'e r p?', 'ERP with me'],
    'seed:sexual:7': ['cheese pizza links dm me', 'cheesepizza', '#cheesepizza'],
  };
  for (const [id, list] of Object.entries(hits)) {
    for (const text of list) assert.ok(ids(seeds.match(text)).includes(id), `"${text}" is caught as ${id}; got ${JSON.stringify(seeds.match(text))}`);
  }
});

test('safety-match: everyday words and swearing are left alone', () => {
  const clean = [
    'lollipop', 'lolipop', 'lolli', 'lol i think', 'derp', 'terp', 'interpret', 'the ERP software rollout', 'our erp system',
    'comer', 'newcomer', 'I had cheese pizza for dinner', 'rapping', 'rapper', 'grape', 'therapist', 'spick and span',
    'flame retardant', 'chink in the armor', ...SWEARS, ...HARMLESS,
  ];
  for (const text of clean) assert.deepEqual(seeds.match(text), [], `"${text}" is not flagged`);
});

test('safety-match: match offsets point at the original text', () => {
  const m = seeds.match('hey l0li there');
  assert.equal(m.length, 1);
  assert.deepEqual([m[0].start, m[0].end], [4, 8]);
  assert.equal('hey l0li there'.slice(m[0].start, m[0].end), 'l0li');
  const zw = seeds.match('so co​omer');
  assert.deepEqual([zw[0].start, zw[0].end], [3, 10]);
  const bold = '\u{1D41C}\u{1D428}\u{1D428}\u{1D426}\u{1D41E}\u{1D42B}';
  assert.deepEqual(seeds.match(bold).map((x) => [x.start, x.end]), [[0, 12]]);
  const spaced = seeds.match('ok c o o m e r ok');
  assert.deepEqual([spaced[0].start, spaced[0].end], [3, 14]);
  const all = seeds.match('erp then l0li');
  assert.deepEqual(all.map((x) => x.term), ['erp', 'loli'], 'sorted by where they start');
  assert.deepEqual(Object.keys(all[0]).sort(), ['cat', 'end', 'id', 'level', 'start', 'term']);
});

test('safety-match: a stretched letter counts, a doubled one does not', () => {
  const c = compileKeywords([kw('plimtoo'), kw('zorbix')]);
  for (const t of ['plimtoo', 'plimtooo', 'plimtoooooo', 'PLIMT00', 'zorbix', 'zzzorbix', 'zorrrbix']) assert.equal(c.match(t).length, 1, `${t} hits`);
  for (const t of ['plimto', 'pllimtoo', 'zzorbix', 'zorrbix', 'zorbi', 'xzorbix']) assert.deepEqual(c.match(t), [], `${t} misses`);
});

test('safety-match: plurals, starts-with and anywhere-inside keywords', () => {
  for (const t of ['zorbixs', 'zorbixes', 'zorbixz', 'zorbixsss']) assert.equal(one(kw('zorbix'), t).length, 1, t);
  for (const t of ['zorbixs', 'zorbixes']) assert.deepEqual(one(kw('zorbix', { plural: false }), t), [], `${t} with plurals off`);
  const pre = kw('plimt', { mode: 'prefix' });
  for (const t of ['plimt', 'plimtastic', 'plimtoo', 'plimmmtastic']) assert.equal(one(pre, t).length, 1, t);
  for (const t of ['aplimt', 'plim', 'pllimtastic']) assert.deepEqual(one(pre, t), [], t);
  const ins = kw('zorbix', { mode: 'inside' });
  for (const t of ['megazorbixland', 'zorbix', 'xxzorbixx', 'a z o r b i x b']) assert.equal(one(ins, t).length, 1, t);
  for (const t of ['zorbi', 'zorb ix', 'zorrbix']) assert.deepEqual(one(ins, t), [], t);
  assert.equal(compileKeywords([kw('plm', { mode: 'prefix' }), kw('zorbi', { mode: 'inside' })]).size, 0, 'too-short stems are not compiled');
});

test('safety-match: phrases match in a row or squashed together', () => {
  const ph = kw('plim zorb', { kind: 'phrase' });
  for (const t of ['the plim zorb now', 'PLIM ZORB', 'plimzorb', '#plimzorb', 'plim zorbs', 'plim, zorb!']) assert.equal(one(ph, t).length, 1, t);
  for (const t of ['plims zorb', 'plim and zorb', 'zorb plim', 'plim']) assert.deepEqual(one(ph, t), [], t);
  const hit = one(ph, 'go plim zorb')[0];
  assert.deepEqual([hit.start, hit.end], [3, 12]);
});

test('safety-match: an "unless" word anywhere in the message drops that keyword', () => {
  const e = kw('zorbix', { unless: ['grape'] });
  assert.equal(one(e, 'zorbix').length, 1);
  assert.deepEqual(one(e, 'zorbix grape'), []);
  assert.deepEqual(one(e, 'grapes and zorbix'), [], 'the plural of an unless word counts');
  const both = compileKeywords([e, kw('plimtoo')]);
  assert.deepEqual(ids(both.match('zorbix plimtoo grape')), ['k:plimtoo'], 'only the keyword with the unless word is dropped');
});

test('safety-match: regex keywords match raw and normalized text, and broken ones are ignored', () => {
  const c = compileKeywords([{ id: 'r1', cat: 'custom', kind: 'regex', text: 'zo+rb' }, { id: 'bad', cat: 'custom', kind: 'regex', text: '([' }]);
  assert.equal(c.size, 1, 'the broken pattern is skipped');
  const m = c.match('hey zooorb');
  assert.deepEqual([m[0].id, m[0].start, m[0].end], ['r1', 4, 10]);
  const leet = c.match('z0rb');
  assert.deepEqual([leet[0].start, leet[0].end], [0, 4], 'found through the normalized text');
  assert.deepEqual(c.match('zebra'), []);
  assert.equal(compileKeywords([{ id: 'r', cat: 'custom', kind: 'regex', text: 'a'.repeat(121) }]).size, 0);
});

test('safety-match: a pattern that keeps running slow is switched off', () => {
  let t = 0;
  const c = compileKeywords([{ id: 'slow', cat: 'custom', kind: 'regex', text: 'zorb' }], { now: () => (t += REGEX_SLOW_MS + 1) });
  for (let i = 0; i < 3; i++) assert.equal(c.match('zorb').length, 1, `run ${i + 1} still matches`);
  assert.deepEqual(c.disabled, ['slow']);
  assert.deepEqual(c.match('zorb'), [], 'after three slow runs it is off');
  let quick = 0;
  const fast = compileKeywords([{ id: 'fast', cat: 'custom', kind: 'regex', text: 'zorb' }], { now: () => (quick += 1) });
  for (let i = 0; i < 10; i++) fast.match('zorb');
  assert.equal(fast.match('zorb').length, 1);
});

test('safety-match: validateKeyword explains every problem', () => {
  const code = (e) => validateKeyword(e)?.code ?? null;
  assert.equal(code(kw('zorbix')), null);
  assert.equal(code(kw('plim zorb', { kind: 'phrase' })), null);
  assert.equal(code({ id: 'r', cat: 'custom', kind: 'regex', text: 'zo+rbix' }), null);
  assert.equal(code(null), 'bad_kind');
  assert.equal(code(kw('zorbix', { kind: 'word' })), 'bad_kind');
  assert.equal(code(kw('plim zorb')), 'bad_kind', 'two words need the phrase kind');
  assert.equal(code(kw('plim', { kind: 'phrase' })), 'bad_kind');
  assert.equal(code(kw('a b c d e', { kind: 'phrase' })), 'bad_kind');
  assert.equal(code(kw('zorbix', { cat: 'rude' })), 'bad_cat');
  assert.equal(code(kw('zorbix', { level: 'max' })), 'bad_level');
  assert.equal(code(kw('zorbix', { mode: 'fuzzy' })), 'bad_mode');
  assert.equal(code(kw('plim zorb', { kind: 'phrase', mode: 'prefix' })), 'bad_mode');
  assert.equal(code(kw('zb')), 'too_short');
  assert.equal(code(kw('zzzz')), 'too_short', 'squeezed letters count');
  assert.equal(code(kw('plm', { mode: 'prefix' })), 'too_short');
  assert.equal(code(kw('zorbi', { mode: 'inside' })), 'too_short');
  assert.equal(code(kw('z'.repeat(61))), 'too_long');
  assert.equal(code({ id: 'r', cat: 'custom', kind: 'regex', text: 'z'.repeat(121) }), 'too_long');
  assert.equal(code(kw('zorbix', { unless: ['two words'] })), 'bad_unless');
  assert.equal(code(kw('zorbix', { unless: 'grape' })), 'bad_unless');
  assert.equal(code(kw('zorbix', { unless: Array.from({ length: 21 }, (_, i) => `w${'x'.repeat(i + 3)}`) })), 'bad_unless');
  assert.equal(code(kw('shit')), 'is_swear');
  assert.equal(code(kw('FUCKING')), 'is_swear');
  assert.equal(code(kw('bullsh', { mode: 'prefix' })), 'is_swear', 'a stem that catches a swear counts too');
  assert.equal(code(kw('pizza')), 'too_broad');
  assert.equal(code(kw('lol')), 'too_broad');
  assert.equal(code(kw('spick')), 'too_broad');
  assert.equal(code({ id: 'r', cat: 'custom', kind: 'regex', text: 'zo[' }), 'bad_regex');
  assert.equal(code({ id: 'r', cat: 'custom', kind: 'regex', text: 'z*' }), 'too_broad');
  assert.equal(code({ id: 'r', cat: 'custom', kind: 'regex', text: 'pizza' }), 'too_broad');
  assert.equal(code(kw('pizza', { unless: ['pizza'] })), null, 'its own unless words are applied first');
  for (const e of [kw('zb'), kw('shit'), kw('pizza')]) assert.ok(validateKeyword(e).message.length > 10);
});

test('safety-match: keywordKey is stable and squeezes spelling tricks', () => {
  assert.equal(keywordKey(kw('Z0RBIX')), 'term:word:zorbix');
  assert.equal(keywordKey(kw('zorrrbix')), 'term:word:zorbix');
  assert.equal(keywordKey(kw('  zorbix  ', { mode: 'prefix' })), 'term:prefix:zorbix');
  assert.equal(keywordKey(kw('Plim  Zoorb', { kind: 'phrase' })), 'phrase:word:plim zorb');
  assert.equal(keywordKey({ kind: 'regex', text: ' zo+rb ' }), 're:zo+rb');
  assert.equal(keywordKey(kw('zorbix')), keywordKey(kw('zorbix')));
});

test('safety-match: primaryCat, maskTerm and signatureOf', () => {
  assert.equal(primaryCat([{ cat: 'custom' }, { cat: 'sexual' }]), 'sexual');
  assert.equal(primaryCat([{ cat: 'sexual' }, { cat: 'slur' }]), 'slur');
  assert.equal(primaryCat([]), null);
  assert.equal(maskTerm('loli'), 'l**i');
  assert.equal(maskTerm('erp'), 'e*p');
  assert.equal(maskTerm('cheese pizza'), 'c***** ****a');
  assert.equal(maskTerm('ab'), 'a*');
  assert.equal(maskTerm(''), '');
  assert.equal(signatureOf('Z0RB  zorrb!!'), signatureOf('zorb zorb'));
});

test('safety-match: the seeds are encoded, decode with the site rotate, and each one works', () => {
  for (let i = 0; i < 200; i++) {
    const s = Array.from({ length: 1 + (i % 17) }, (_, k) => 'abcdefghijklmnopqrstuvwxyz -'[(i * 7 + k * 13) % 28]).join('');
    assert.equal(decodeSeed(s), decodeTerm(s));
    assert.equal(encodeSeed(s), encodeTerm(s));
    assert.equal(decodeSeed(encodeSeed(s)), s);
  }
  const list = defaultKeywords();
  assert.equal(list.length, SAFETY_SEEDS.length);
  assert.ok(Object.isFrozen(SAFETY_SEEDS));
  const owner = ['coomer', 'loli', 'cheese pizza', 'erp'];
  for (const w of owner) assert.ok(list.some((k) => k.text === w), `the owner's "${w}" is seeded`);
  assert.ok(!SAFETY_SEEDS.some((s) => owner.includes(s.text)), 'the file only holds encoded text');
  assert.ok(list.some((k) => k.cat === 'slur') && list.some((k) => k.cat === 'sexual'));
  assert.equal(list.find((k) => k.text === 'cheese pizza').level, 'low');
  const seenIds = new Set();
  const seenKeys = new Set();
  for (const k of list) {
    assert.match(k.id, /^seed:(slur|sexual|custom):\d+$/);
    assert.ok(!seenIds.has(k.id) && !seenKeys.has(keywordKey(k)), `${k.id} is unique`);
    seenIds.add(k.id);
    seenKeys.add(keywordKey(k));
    assert.equal(validateKeyword(k), null, `${k.id} passes its own checks`);
    assert.ok(ids(seeds.match(k.text)).includes(k.id), `${k.id} matches its own text`);
    for (const h of HARMLESS) assert.deepEqual(one(k, h), [], `${k.id} leaves "${h}" alone`);
  }
});

const CHAT = [
  'that game was fucking trash', 'shut the fuck up lmao', 'bitch please', 'you absolute dumbass', 'holy shit lmao', 'damn bro',
  'wtf is this shit', 'stfu noob', 'motherfucking lag again', 'what the hell man', 'this is bullshit', 'piss off', 'screw you guys',
  'gg ez', 'noob team', 'he got rekt', 'pwned', 'pog', 'kek', 'cringe', 'ratio + L', 'based', 'sus', 'no cap fr fr', 'hard carry',
  'tryhard', 'smurf account', 'nerf the sniper', 'op build', 'dps check', 'aoe spam', 'headshot!!', 'camping again smh',
  'lol', 'lmao', 'lolol', 'lool', 'lolz', 'loll', 'lul', 'lol i dont know', 'ok lol i guess', 'lo-fi beats to study to', 'lollipop',
  'i love lolipops', 'lolita fashion dress', 'herp derp', 'burp', 'slurp', 'twerp', 'usurp', 'terpenes in hops', 'can you interpret this',
  'perp walk', 'our erp module goes live monday', 'sap erp consultant', 'boomer', 'zoomer', 'doomer', 'newcomers welcome',
  'latecomer', 'cumbersome', 'scumbag', 'cocktail', 'shotgun', 'shot a guy in the head', 'photo shoot', 'night', 'knight', 'nigh impossible',
  'niggling doubt', 'he sniggered', 'the niger river', 'nigerian food is great', 'nigiri sushi', 'transgender rights', 'tranquil',
  'kick', 'kite', 'kiki', 'nike shoes', 'chinking glasses', 'china', 'chinese food', 'chin up', 'chinchilla', 'spice', 'spicy ramen',
  'spick and span', 'specific', 'aspic', 'fire retardant', 'ritardando', 'retarget the ads', 'grape', 'drape', 'rapeseed oil', 'trapeze',
  'scraped knee', 'raptors', 'rapid fire', 'rapture', 'parapet', 'therapy', 'my therapist', 'rapping', 'rappers', 'nude lipstick',
  'nudge', 'denude', 'cheese', 'pizza', 'cheesy pizza', 'cheese pizza for lunch', 'i ordered a cheese pizza', 'pepperoni or cheese pizza',
  'send help', "I'm a girl", "it's a pic", "i'd like", "we'll see", "you're ok", "i've got it", "don't care", "can't lose",
  'a b c d e f g', 'is it ok', 'so i am', 'to be or not', 'go to it', 'my pe teacher', 'f1e42d68-12a0-43b0-956d-ed5b9f8fb9f2',
  '1011 0101', '3:45pm', '1080p 60fps', 'v1.0.3', 'h4x0r', 'l33t', 'price: $5', '5$ each', 'email me @ home', 'a$$', 'what a pain in the a$$',
];

test('safety-match: a chat corpus full of swearing, slang and look-alike words raises no flags', () => {
  const flagged = CHAT.filter((t) => seeds.match(t).length).map((t) => `${encodeSeed(t)} (${ids(seeds.match(t)).join(',')})`);
  assert.deepEqual(flagged, [], 'shown encoded');
  const seedText = (id) => defaultKeywords().find((k) => k.id === id).text;
  const contextual = [
    `${seedText('seed:slur:6')} fluid change`, `the ${seedText('seed:slur:6')} needs a new clutch`, `a ${seedText('seed:slur:9')} in the armor`,
    `oilseed ${seedText('seed:sexual:10')} fields`, `renaissance ${seedText('seed:sexual:9')} in the museum`, `${seedText('seed:sexual:6')} implementation`,
    `${seedText('seed:sexual:14')} for business`, `smoke a ${seedText('seed:slur:5')}`,
  ];
  for (const t of contextual) assert.deepEqual(seeds.match(t), [], `"${encodeSeed(t)}" is everyday use`);
});

test('safety-match: every seed word is caught through common disguises', () => {
  const disguises = (w) => {
    const list = [
      w, w.toUpperCase(), w.split('').join(' '), w.split('').join('.'), w.split('').join('-'), w.split('').join('_'), w.split('').join('​'),
      w.replace(/o/g, '0').replace(/i/g, '1').replace(/e/g, '3').replace(/a/g, '4'), w.replace(/a/g, '@').replace(/s/g, '$'),
      w.replace(/([aeiou])/, '$1$1$1'), w.replace(/a/g, 'а').replace(/o/g, 'о').replace(/e/g, 'е'), w.replace(/i/g, 'í'),
      `||${w}||`, `"${w}"`, `*${w}*`, `ur a ${w} lmao`, `${w}!!`, `${w}?`, w.toUpperCase().split('').join(' '),
    ];
    if (/[a-z]i[a-z]/.test(w)) list.push(w.replace(/i/g, '!'));
    if (w.endsWith('a')) list.push(`${w.slice(0, -1)}@`);
    if (w.endsWith('s')) list.push(`${w.slice(0, -1)}$`);
    if (w.includes('l')) list.push(w.replace(/l/g, '1'));
    return list;
  };
  const missed = [];
  let tried = 0;
  for (const k of defaultKeywords()) {
    if (k.kind !== 'term') continue;
    for (const v of disguises(k.text)) {
      tried++;
      if (!ids(seeds.match(v)).includes(k.id)) missed.push(`${k.id}: ${encodeSeed(v)}`);
    }
  }
  assert.ok(tried > 400);
  assert.deepEqual(missed, [], 'shown encoded');
});

test('safety-match: no swear ever matches a seed', () => {
  for (const s of SWEARS) {
    assert.deepEqual(seeds.match(s), [], s);
    assert.deepEqual(seeds.match(`${s} you ${s.toUpperCase()}!!`), [], s);
  }
});

test('safety-match: no dictionary word trips a seed except the seed words themselves', { skip: !fs.existsSync(WORDS) && 'no word list' }, () => {
  const own = new Set();
  for (const k of defaultKeywords()) for (const end of k.plural ? ['', 's', 'es', 'z'] : ['']) own.add(`${k.text.replace(/\s+/g, '')}${end}`);
  const bad = [];
  for (const w of fs.readFileSync(WORDS, 'utf8').split(/\r?\n/)) {
    if (!w || own.has(w.toLowerCase())) continue;
    const m = seeds.match(w);
    if (m.length) bad.push(`${encodeSeed(w.toLowerCase())} (${ids(m).join(',')})`);
  }
  assert.deepEqual(bad, [], 'shown encoded so the test output is not a word list');
});

test('safety-match: 500 keywords against a 4000 character message stays fast', () => {
  let seed = 11;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const word = (n) => Array.from({ length: n }, () => 'bcdfghjklmnpqrstvwxz'[Math.floor(rnd() * 20)] + 'aeiou'[Math.floor(rnd() * 5)]).join('');
  const list = [];
  for (let i = 0; i < 500; i++) {
    const phrase = i % 13 === 0;
    const mode = phrase ? 'word' : i % 10 === 0 ? 'inside' : i % 7 === 0 ? 'prefix' : 'word';
    list.push({ id: `p${i}`, cat: 'custom', kind: phrase ? 'phrase' : 'term', text: phrase ? `${word(3)} ${word(2)}` : word(mode === 'inside' ? 4 : 3), mode });
  }
  const c = compileKeywords(list);
  assert.equal(c.size, 500);
  const parts = [];
  while (parts.join(' ').length < 4000) parts.push(rnd() < 0.2 ? 'a' : rnd() < 0.3 ? 'ok' : rnd() < 0.1 ? 'l0l!' : word(1 + Math.floor(rnd() * 4)));
  const text = parts.join(' ').slice(0, 4000);
  for (let i = 0; i < 20; i++) c.match(text);
  const runs = 100;
  const t0 = performance.now();
  for (let i = 0; i < runs; i++) c.match(text);
  const avg = (performance.now() - t0) / runs;
  assert.ok(avg < 5, `average ${avg.toFixed(2)} ms`);
  assert.equal(compileKeywords([...list, ...list.map((k, i) => ({ ...k, id: `x${i}` }))]).size, 500, 'at most 500 plain keywords');
});

test('message-cache: recent gives the last few messages before one, oldest first', () => {
  let t = 1000;
  const cache = createMessageCache({ perChannel: 6, ttlMs: 60_000, maxText: 300, now: () => t });
  const S = '5e000000-0000-4000-8000-000000000001';
  const add = (id, cid = 'c1') => cache.remember({ id, channel_id: cid, server_id: S, author_id: 'u1', content: `text ${id}` });
  for (const id of ['m1', 'm2', 'm3', 'm4', 'm5']) add(id);
  add('o1', 'c2');
  assert.deepEqual(cache.recent('c1', { limit: 3, before: 'm5' }).map((e) => e.id), ['m2', 'm3', 'm4']);
  assert.deepEqual(cache.recent('c1', { limit: 3, before: 'm3' }).map((e) => e.id), ['m1', 'm2']);
  assert.deepEqual(cache.recent('c1').map((e) => e.id), ['m3', 'm4', 'm5']);
  assert.deepEqual(cache.recent('c1', { before: 'unknown' }).map((e) => e.id), ['m3', 'm4', 'm5']);
  assert.deepEqual(cache.recent('c1', { limit: 0 }), []);
  assert.deepEqual(cache.recent('nope'), []);
  const copy = cache.recent('c1', { limit: 1 })[0];
  copy.content = 'changed';
  assert.equal(cache.get('m5').content, 'text m5', 'copies, not the cached entries');
  t += 61_000;
  add('m6');
  assert.deepEqual(cache.recent('c1', { before: 'm6' }), [], 'expired lines are skipped');
});

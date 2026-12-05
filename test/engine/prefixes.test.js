import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PREFIX_MAX, PREFIX_MAX_CHARS, BUILT_IN, checkPrefix, checkPrefixList, cleanPrefixes, serverPrefixes, setPrefixes, prefixText, matchPrefix, rewriteMessage, installPrefixes } from '../../engine/prefixes.js';

const BOT = 'b0000000-0000-4000-8000-000000000001';
const OTHER_BOT = 'b0000000-0000-4000-8000-000000000099';
const S = '5e000000-0000-4000-8000-000000000001';
const COMMANDS = new Set(['balance', 'help', 'daily', 'yap', 'mod']);
const ALIASES = new Set(['bal', 'wallet', 'prefix']);
const isCommand = (n) => COMMANDS.has(n);
const isAlias = (w) => ALIASES.has(w);

function fakeEngine(prefixes = []) {
  const core = { prefixes };
  const debug = [];
  return {
    debug,
    bot: { me: { id: BOT }, prefixes: ['/', '!'], commands: new Map([...COMMANDS].map((n) => [n, {}])), handle: async () => 'inner' },
    yap: { find: (w) => (ALIASES.has(String(w).toLowerCase()) ? { app: 'economy' } : null) },
    settings: {
      core: (sid) => (sid === S ? { ...core } : {}),
      patchCore: (sid, patch) => { Object.assign(core, patch); return { ...core }; },
    },
    log: { debug: (...a) => debug.push(a) },
    core,
  };
}

const message = (data = {}) => ({ id: 1, type: 'message', data: { id: 'm1', channel_id: 'c1', server_id: S, author_id: 'u1', author: { id: 'u1', username: 'sam' }, content: 'y!balance', ...data } });

test('the limits and the built in prefixes are fixed', () => {
  assert.equal(PREFIX_MAX, 3);
  assert.equal(PREFIX_MAX_CHARS, 5);
  assert.deepEqual([...BUILT_IN], ['/', '!']);
  assert.ok(Object.isFrozen(BUILT_IN));
});

test('checkPrefix accepts sensible prefixes and lowercases them', () => {
  for (const [raw, want] of [['y!', 'y!'], ['?', '?'], ['  Y!  ', 'y!'], ['YAP', 'yap'], ['$', '$'], ['yo!', 'yo!'], ['.', '.'], ['12345', '12345'], ['%%', '%%'], ['ñam', 'ñam'], ['-', '-']]) {
    assert.deepEqual(checkPrefix(raw), { prefix: want }, raw);
  }
});

test('checkPrefix refuses bad prefixes with the exact friendly reason', () => {
  const cases = [
    ['', "A prefix can't be blank."],
    ['   ', "A prefix can't be blank."],
    [null, "A prefix can't be blank."],
    [undefined, "A prefix can't be blank."],
    ['a b', "Prefixes can't have spaces in them. One that ends in a letter or number, like `yap`, already needs a space after it."],
    ['y\t!', "Prefixes can't have spaces in them. One that ends in a letter or number, like `yap`, already needs a space after it."],
    ['toolong1', 'Prefixes are 1 to 5 characters long, and **toolong1** is 8.'],
    ['`*abcdefghijkl', 'Prefixes are 1 to 5 characters long, and **abcdefghij** is 14.'],
    ['/x', "`/` and `!` always work, so a prefix can't start with them."],
    ['!!', "`/` and `!` always work, so a prefix can't start with them."],
    ['!', "`/` and `!` always work, so a prefix can't start with them."],
    ['<@x', "Prefixes can't use @, #, <, >, \\ or backticks, so they never look like a mention, a channel or code."],
    ['@y', "Prefixes can't use @, #, <, >, \\ or backticks, so they never look like a mention, a channel or code."],
    ['#z', "Prefixes can't use @, #, <, >, \\ or backticks, so they never look like a mention, a channel or code."],
    ['a\\', "Prefixes can't use @, #, <, >, \\ or backticks, so they never look like a mention, a channel or code."],
    ['`', "Prefixes can't use @, #, <, >, \\ or backticks, so they never look like a mention, a channel or code."],
    ['>', "Prefixes can't use @, #, <, >, \\ or backticks, so they never look like a mention, a channel or code."],
    ['y\u0000', "Prefixes can't use @, #, <, >, \\ or backticks, so they never look like a mention, a channel or code."],
    ['a', "A prefix made only of letters or numbers needs at least 3 of them, like `yap`, so everyday chat doesn't set it off."],
    ['yo', "A prefix made only of letters or numbers needs at least 3 of them, like `yap`, so everyday chat doesn't set it off."],
    ['7', "A prefix made only of letters or numbers needs at least 3 of them, like `yap`, so everyday chat doesn't set it off."],
  ];
  for (const [raw, error] of cases) assert.deepEqual(checkPrefix(raw), { error }, JSON.stringify(raw));
});

test('checkPrefix refuses a prefix that is already there, in any case', () => {
  assert.deepEqual(checkPrefix('Y!', ['y!']), { error: '`y!` is already a prefix here.' });
  assert.deepEqual(checkPrefix('y!', ['Y!']), { error: '`y!` is already a prefix here.' });
  assert.deepEqual(checkPrefix('?', ['y!']), { prefix: '?' });
  assert.deepEqual(checkPrefix('?', 'not a list'), { prefix: '?' });
});

test('checkPrefixList reads arrays and typed text, at most three', () => {
  assert.deepEqual(checkPrefixList(['y!', '?']), { list: ['y!', '?'] });
  assert.deepEqual(checkPrefixList('y!, ? yap'), { list: ['y!', '?', 'yap'] });
  assert.deepEqual(checkPrefixList(['', ' ', 'y!', null]), { list: ['y!'] });
  assert.deepEqual(checkPrefixList([]), { list: [] });
  assert.deepEqual(checkPrefixList(''), { list: [] });
  assert.deepEqual(checkPrefixList(['y!', '?', 'yap', '$']), { error: 'A server can have up to 3 extra prefixes. Remove one first, like `/apps prefix remove y!`.' });
  assert.deepEqual(checkPrefixList(['y!', 'Y!']), { error: '`y!` is already a prefix here.' });
  assert.deepEqual(checkPrefixList(['y!', 'a']), { error: "A prefix made only of letters or numbers needs at least 3 of them, like `yap`, so everyday chat doesn't set it off." });
  for (const bad of [null, undefined, 5, {}, true]) assert.deepEqual(checkPrefixList(bad), { error: 'Add up to 3 prefixes, like y! or ?.' });
  assert.deepEqual(checkPrefixList([{ a: 1 }]), { error: 'Add up to 3 prefixes, like y! or ?.' });
  assert.deepEqual(checkPrefixList([['y!']]), { error: 'Add up to 3 prefixes, like y! or ?.' });
});

test('cleanPrefixes quietly keeps only good, unique prefixes', () => {
  assert.deepEqual(cleanPrefixes(['Y!', 'y!', '?', 'a', '/x', 5, null, 'yap', '$']), ['y!', '?', 'yap']);
  assert.deepEqual(cleanPrefixes('y!'), []);
  assert.deepEqual(cleanPrefixes(undefined), []);
  assert.deepEqual(cleanPrefixes({ 0: 'y!' }), []);
});

test('prefixText lists the built in prefixes first, then the server ones', () => {
  assert.equal(prefixText([]), '`/`, `!` or @YapOS');
  assert.equal(prefixText(['y!', '?']), '`/`, `!`, `y!`, `?` or @YapOS');
  assert.equal(prefixText(['<@x', 'y!']), '`/`, `!`, `y!` or @YapOS');
  assert.equal(prefixText(null), '`/`, `!` or @YapOS');
});

test('serverPrefixes and setPrefixes read and write core settings', () => {
  const engine = fakeEngine(['y!', 'bad prefix']);
  assert.deepEqual(serverPrefixes(engine, S), ['y!']);
  assert.deepEqual(serverPrefixes(engine, null), []);
  assert.deepEqual(setPrefixes(engine, S, ['?', 'Y!', '?', 'a']), ['?', 'y!']);
  assert.deepEqual(engine.core.prefixes, ['?', 'y!']);
  assert.deepEqual(setPrefixes(engine, S, 'junk'), []);
  assert.deepEqual(engine.core.prefixes, []);
});

test('matchPrefix: symbol prefixes take no space, word prefixes need one', () => {
  const m = (content, prefixes) => matchPrefix(content, { prefixes, botId: BOT, isCommand, isAlias });
  assert.deepEqual(m('y!balance', ['y!']), { command: 'balance', args: '', via: 'y!' });
  assert.deepEqual(m('Y!BALANCE', ['y!']), { command: 'balance', args: '', via: 'y!' });
  assert.deepEqual(m('y!balance pay <@x> 5', ['y!']), { command: 'balance', args: 'pay <@x> 5', via: 'y!' });
  assert.deepEqual(m('y!balance   two\nlines  ', ['y!']), { command: 'balance', args: 'two\nlines', via: 'y!' });
  assert.equal(m('y! balance', ['y!']), null);
  assert.deepEqual(m('?help', ['?']), { command: 'help', args: '', via: '?' });
  assert.equal(m('? help', ['?']), null);
  assert.deepEqual(m('yap balance', ['yap']), { command: 'balance', args: '', via: 'yap' });
  assert.deepEqual(m('YAP   balance', ['yap']), { command: 'balance', args: '', via: 'yap' });
  assert.equal(m('yapbalance', ['yap']), null);
  assert.equal(m('yap', ['yap']), null);
  assert.equal(m('y!', ['y!']), null);
  assert.equal(m('hello there', ['y!']), null);
});

test('matchPrefix: the longest prefix wins', () => {
  const m = (content, prefixes) => matchPrefix(content, { prefixes, botId: null, isCommand, isAlias });
  assert.deepEqual(m('??help', ['?', '??']), { command: 'help', args: '', via: '??' });
  assert.deepEqual(m('?help', ['??', '?']), { command: 'help', args: '', via: '?' });
  assert.deepEqual(m('$$daily', ['$', '$$']), { command: 'daily', args: '', via: '$$' });
});

test('matchPrefix: mentions of the bot work with or without a space and with or without !', () => {
  const m = (content, prefixes = []) => matchPrefix(content, { prefixes, botId: BOT, isCommand, isAlias });
  assert.deepEqual(m(`<@${BOT}> balance`), { command: 'balance', args: '', via: 'mention' });
  assert.deepEqual(m(`<@${BOT}>balance`), { command: 'balance', args: '', via: 'mention' });
  assert.deepEqual(m(`<@!${BOT}> help mod`), { command: 'help', args: 'mod', via: 'mention' });
  assert.equal(m(`<@${OTHER_BOT}> balance`), null);
  assert.equal(m(`<@${BOT}> hi there`), null);
  assert.equal(matchPrefix(`<@${BOT}> balance`, { prefixes: [], botId: null, isCommand, isAlias }), null);
});

test('matchPrefix: /yap words run as /yap, unknown words are ignored', () => {
  const m = (content) => matchPrefix(content, { prefixes: ['y!'], botId: BOT, isCommand, isAlias });
  assert.deepEqual(m('y!bal'), { command: 'yap', args: 'bal', via: 'y!' });
  assert.deepEqual(m('y!wallet <@x>'), { command: 'yap', args: 'wallet <@x>', via: 'y!' });
  assert.equal(m('y!nothing'), null);
  assert.equal(m('y!what is this'), null);
  assert.equal(m('y!!!'), null);
  assert.equal(matchPrefix('y!bal', { prefixes: ['y!'], isCommand: (n) => n === 'balance', isAlias }), null);
  assert.equal(matchPrefix(null, { prefixes: ['y!'], isCommand, isAlias }), null);
  assert.equal(matchPrefix('y!balance', { prefixes: 'y!', isCommand, isAlias }), null);
});

test('rewriteMessage turns a custom prefix into the same command a ! would give, without touching the original', () => {
  const engine = fakeEngine(['y!']);
  const ev = message();
  const before = structuredClone(ev);
  const out = rewriteMessage(engine, ev);
  assert.notEqual(out, ev);
  assert.deepEqual(ev, before);
  assert.equal(out.data.command, 'balance');
  assert.equal(out.data.args, '');
  assert.equal(out.data.yaposPrefix, 'y!');
  assert.equal(out.data.content, 'y!balance');
  assert.equal(out.id, ev.id);
  const alias = rewriteMessage(engine, message({ content: 'y!bal pay me' }));
  assert.equal(alias.data.command, 'yap');
  assert.equal(alias.data.args, 'bal pay me');
  const mention = rewriteMessage(fakeEngine([]), message({ content: `<@${BOT}> help` }));
  assert.equal(mention.data.command, 'help');
  assert.equal(mention.data.yaposPrefix, 'mention');
  const mine = rewriteMessage(engine, message({ command_for: [BOT, OTHER_BOT] }));
  assert.equal(mine.data.command, 'balance');
});

test('rewriteMessage leaves every other event exactly as it was', () => {
  const engine = fakeEngine(['y!', '?']);
  const skips = [
    null,
    undefined,
    'text',
    { type: 'dm_message', data: { content: 'y!balance', author_id: 'u1' } },
    { type: 'interaction', data: { custom_id: 'y!balance', server_id: S } },
    { type: 'message' },
    message({ server_id: null }),
    message({ command: 'balance', args: '' }),
    message({ command: 'daily' }),
    message({ command_denied: true }),
    message({ command_denied: 'balance' }),
    message({ command_for: [OTHER_BOT] }),
    message({ command_for: [] }),
    message({ author_bot: true }),
    message({ webhook_id: 'w1' }),
    message({ author: { id: 'u1', username: 'hook', bot: true } }),
    message({ author_id: BOT }),
    message({ content: '' }),
    message({ content: null }),
    message({ content: 42 }),
    message({ content: '!balance' }),
    message({ content: '/balance' }),
    message({ content: 'y!nothing' }),
    message({ content: 'y! balance' }),
    message({ content: 'hello y!balance' }),
    message({ content: '? help' }),
  ];
  for (const ev of skips) assert.equal(rewriteMessage(engine, ev), ev, JSON.stringify(ev?.data ?? ev));
  const none = fakeEngine([]);
  const plain = message({ content: 'y!balance' });
  assert.equal(rewriteMessage(none, plain), plain);
  const notUs = message({ content: `<@${OTHER_BOT}> balance` });
  assert.equal(rewriteMessage(none, notUs), notUs);
});

test('rewriteMessage never throws, even when settings blow up', () => {
  const engine = fakeEngine(['y!']);
  engine.settings.core = () => { throw new Error('disk on fire'); };
  const ev = message();
  assert.equal(rewriteMessage(engine, ev), ev);
  assert.equal(engine.debug.length, 1);
  const weird = message();
  Object.defineProperty(weird.data, 'content', { get() { throw new Error('nope'); } });
  assert.equal(rewriteMessage(fakeEngine(['y!']), weird), weird);
});

test('installPrefixes wraps the handler once and passes rewritten events to it', async () => {
  const engine = fakeEngine(['y!']);
  const seen = [];
  const inner = async function inner(ev) { seen.push({ ev, self: this }); return 'done'; };
  engine.bot.handle = inner;
  installPrefixes(engine);
  const first = engine.bot.handle;
  assert.notEqual(first, inner);
  assert.equal(first.yaposPrefixes, true);
  installPrefixes(engine);
  assert.equal(engine.bot.handle, first);
  assert.equal(await engine.bot.handle(message()), 'done');
  assert.equal(seen[0].ev.data.command, 'balance');
  assert.equal(seen[0].self, engine.bot);
  const join = { type: 'member_join', data: { server_id: S } };
  await engine.bot.handle(join);
  assert.equal(seen[1].ev, join);
});

test('invisible characters can never be a prefix or hide inside one', () => {
  const error = "Prefixes can't use @, #, <, >, \\ or backticks, so they never look like a mention, a channel or code.";
  for (const raw of ['​', 'y!​', '⁠', '‍?', '­!', 'y‎!']) assert.deepEqual(checkPrefix(raw), { error }, JSON.stringify(raw));
  assert.deepEqual(cleanPrefixes(['​', 'y!', '⁠?']), ['y!']);
  assert.deepEqual(checkPrefixList(['​']), { error });
  assert.deepEqual(checkPrefix('👍'), { prefix: '👍' });
});

test('rewriteMessage leaves a message alone while its author is answering a question in that channel', () => {
  const engine = fakeEngine(['y!']);
  const asked = [];
  engine.prompts = { isWaiting: (channelId, userId) => { asked.push([channelId, userId]); return channelId === 'c1' && userId === 'u1'; } };
  const waiting = message({ content: 'y!balance' });
  assert.equal(rewriteMessage(engine, waiting), waiting);
  assert.deepEqual(asked, [['c1', 'u1']]);
  const otherChannel = message({ channel_id: 'c2', content: 'y!balance' });
  assert.equal(rewriteMessage(engine, otherChannel).data.command, 'balance');
  const otherUser = message({ author_id: 'u2', content: 'y!balance' });
  assert.equal(rewriteMessage(engine, otherUser).data.command, 'balance');
  const chat = fakeEngine([]);
  let calls = 0;
  chat.prompts = { isWaiting: () => { calls++; return false; } };
  rewriteMessage(chat, message({ content: 'just chatting' }));
  assert.equal(calls, 0);
});

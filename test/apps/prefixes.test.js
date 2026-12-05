import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, IDS } from '../harness.js';
import { setPrefixes, serverPrefixes } from '../../engine/prefixes.js';
import { GLOBAL_KEY } from '../../engine/global.js';
import { createJsonStore } from '../../engine/storage.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const S = IDS.server;
const G = IDS.channels.general;
const LOG = IDS.channels.modlog;
const OTHER_BOT = 'b0000000-0000-4000-8000-0000000000ee';

async function make(opts = {}, prefixes = ['y!']) {
  const h = await createHarness({ apps: ['economy'], ...opts });
  if (prefixes) setPrefixes(h.engine, S, prefixes);
  return h;
}

const sentCount = (h) => h.sent(G).length;
const lastText = (h) => h.textOf(h.lastSent(G));
const wallet = (h, uid) => h.engine.store.get('economy', GLOBAL_KEY, {}).users?.[uid]?.bal ?? 0;

function countCommands(h) {
  const seen = [];
  h.bot.on('command', (msg) => seen.push(msg));
  return seen;
}

function raw(h, content, extra = {}) {
  const stored = h.fake.addUserMessage(G, IDS.member, content);
  return { id: stored.id, channel_id: G, server_id: S, author_id: IDS.member, author: { id: IDS.member, username: 'sam', display_name: 'sam' }, content, created_at: stored.created_at, ...extra };
}

async function waitFor(check, tries = 80) {
  for (let i = 0; i < tries; i++) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 5));
  }
  return false;
}

test('an admin adds y! and y!balance answers exactly like !balance', async () => {
  const h = await make({}, null);
  const added = await h.slash('apps', 'prefix add y!', { user: IDS.admin });
  assert.match(h.textOf(added[added.length - 1]), /Prefix added/);
  assert.match(h.textOf(added[added.length - 1]), /`\/`, `!`, `y!` or @YapOS\. Try `y!help`/);
  assert.deepEqual(serverPrefixes(h.engine, S), ['y!']);
  await h.message('!balance');
  const bang = lastText(h);
  const before = sentCount(h);
  await h.message('y!balance');
  assert.equal(sentCount(h), before + 1);
  assert.equal(lastText(h), bang);
  await h.message('Y!BALANCE');
  assert.equal(sentCount(h), before + 2);
  assert.equal(lastText(h), bang);
});

test('unknown words and a space after a symbol prefix stay silent', async () => {
  const h = await make();
  const commands = countCommands(h);
  for (const text of ['y!nothing', 'y! balance', 'y!', 'y!!!', 'hey y!balance', 'y!what is up']) await h.message(text);
  assert.equal(sentCount(h), 0);
  assert.equal(commands.length, 0);
  assert.ok(!h.lines.some((l) => /error/i.test(l)), h.lines.join('\n'));
});

test('a ? prefix needs no space, a word prefix needs one', async () => {
  const h = await make({}, ['?', 'yap']);
  await h.message('?help');
  assert.match(lastText(h), /YapOS help/);
  const n = sentCount(h);
  await h.message('? help');
  await h.message('?? what');
  assert.equal(sentCount(h), n);
  await h.message('yap balance');
  assert.match(lastText(h), /Sam's wallet/);
  const m = sentCount(h);
  await h.message('yapbalance');
  await h.message('yap is a fun word');
  assert.equal(sentCount(h), m);
});

test('bad prefixes are refused with a friendly reason and change nothing', async () => {
  const h = await make({}, null);
  const cases = [
    ['yo', /at least 3 of them/],
    ['a', /at least 3 of them/],
    ['/x', /`\/` and `!` always work/],
    ['!!', /`\/` and `!` always work/],
    ['<@x', /never look like a mention/],
    ['@y', /never look like a mention/],
    ['#z', /never look like a mention/],
    ['toolong1', /1 to 5 characters long, and \*\*toolong1\*\* is 8/],
  ];
  for (const [p, re] of cases) {
    const ans = await h.slash('apps', `prefix add ${p}`, { user: IDS.admin });
    const text = h.textOf(ans[ans.length - 1]);
    assert.match(text, /That prefix didn't work/, p);
    assert.match(text, re, p);
  }
  const spaced = await h.slash('apps', 'prefix set "a b"', { user: IDS.admin });
  assert.match(h.textOf(spaced[spaced.length - 1]), /can't have spaces|at least 3/);
  assert.deepEqual(serverPrefixes(h.engine, S), []);
  const none = await h.slash('apps', 'prefix add', { user: IDS.admin });
  assert.match(h.textOf(none[none.length - 1]), /Add which prefix\?/);
});

test('a fourth prefix and duplicates are refused', async () => {
  const h = await make({}, null);
  for (const p of ['y!', '?', 'yap']) await h.slash('apps', `prefix add ${p}`, { user: IDS.admin });
  assert.deepEqual(serverPrefixes(h.engine, S), ['y!', '?', 'yap']);
  const full = await h.slash('apps', 'prefix add $', { user: IDS.admin });
  assert.match(h.textOf(full[full.length - 1]), /up to 3 extra prefixes/);
  await h.slash('apps', 'prefix remove yap', { user: IDS.admin });
  const dup = await h.slash('apps', 'prefix add Y!', { user: IDS.admin });
  assert.match(h.textOf(dup[dup.length - 1]), /`y!` is already a prefix here/);
  const tooMany = await h.slash('apps', 'prefix set a! b! c! d!', { user: IDS.admin });
  assert.match(h.textOf(tooMany[tooMany.length - 1]), /up to 3 extra prefixes/);
  assert.deepEqual(serverPrefixes(h.engine, S), ['y!', '?']);
});

test('remove, set, clear and unknown words for /apps prefix', async () => {
  const h = await make({}, ['y!', '?']);
  const missing = await h.slash('apps', 'prefix remove zz!', { user: IDS.admin });
  assert.match(h.textOf(missing[missing.length - 1]), /That isn't a prefix here/);
  assert.match(h.textOf(missing[missing.length - 1]), /`zz!` isn't one of this server's prefixes\. Right now: `\/`, `!`, `y!`, `\?` or @YapOS/);
  const removed = await h.slash('apps', 'prefix rm Y!', { user: IDS.admin });
  assert.match(h.textOf(removed[removed.length - 1]), /Prefix removed/);
  assert.deepEqual(serverPrefixes(h.engine, S), ['?']);
  const set = await h.slash('apps', 'prefix set y! $', { user: IDS.admin });
  assert.match(h.textOf(set[set.length - 1]), /Prefixes saved/);
  assert.deepEqual(serverPrefixes(h.engine, S), ['y!', '$']);
  const odd = await h.slash('apps', 'prefix frobnicate', { user: IDS.admin });
  assert.match(h.textOf(odd[odd.length - 1]), /I didn't get that/);
  assert.match(h.textOf(odd[odd.length - 1]), /\/apps prefix set y! \?/);
  const cleared = await h.slash('apps', 'prefix clear', { user: IDS.admin });
  assert.match(h.textOf(cleared[cleared.length - 1]), /Extra prefixes cleared/);
  assert.deepEqual(serverPrefixes(h.engine, S), []);
  const again = await h.slash('apps', 'prefix off', { user: IDS.admin });
  assert.match(h.textOf(again[again.length - 1]), /Nothing to clear/);
});

test('typed arguments reach the command exactly as they do with !', async () => {
  const h = await make();
  await h.slash('economy', 'give @sam 100', { user: IDS.owner });
  assert.equal(wallet(h, IDS.member), 100);
  await h.message(`!balance pay <@${IDS.member2}> 5`);
  const afterBang = [wallet(h, IDS.member), wallet(h, IDS.member2)];
  assert.deepEqual(afterBang, [95, 5]);
  await h.message(`y!balance pay <@${IDS.member2}> 5`);
  assert.deepEqual([wallet(h, IDS.member), wallet(h, IDS.member2)], [90, 10]);
});

test('/yap words work after a prefix, and a mention of YapOS works with no prefixes set', async () => {
  const h = await make();
  await h.message('y!bal');
  assert.match(lastText(h), /Sam's wallet/);
  const plain = await make({}, null);
  await plain.message(`<@${IDS.bot}> balance`);
  assert.match(lastText(plain), /Sam's wallet/);
  await plain.message(`<@!${IDS.bot}>balance`);
  assert.match(lastText(plain), /Sam's wallet/);
  const n = sentCount(plain);
  await plain.message(`<@${IDS.bot}> thanks for the help`);
  await plain.message(`<@${OTHER_BOT}> balance`);
  await plain.message('y!balance');
  assert.equal(sentCount(plain), n);
});

test('bots, webhooks, denied commands, other bots\' commands and DMs are ignored', async () => {
  const h = await make();
  const commands = countCommands(h);
  await h.message('y!balance', { authorBot: true });
  await h.event('message', raw(h, 'y!balance', { webhook_id: 'w-1' }));
  await h.event('message', raw(h, 'y!balance', { command_denied: true }));
  await h.event('message', raw(h, 'y!balance', { command_denied: 'balance' }));
  await h.event('message', raw(h, 'y!balance', { command_for: [OTHER_BOT] }));
  await h.event('message', raw(h, 'y!balance', { author_id: IDS.bot, author: { id: IDS.bot, username: 'yapos' } }));
  await h.event('message', raw(h, 'y!balance', { author: { id: IDS.member, username: 'sam', bot: true } }));
  assert.equal(commands.length, 0);
  assert.equal(sentCount(h), 0);
  await h.dm('y!balance');
  assert.equal(commands.length, 0);
  assert.ok(!h.sent().some((m) => /wallet/i.test(h.textOf(m))));
});

test('a message Yapin already marked as a command runs once, never twice', async () => {
  const h = await make();
  const commands = countCommands(h);
  await h.event('message', raw(h, 'y!daily', { command: 'daily', args: '' }));
  assert.equal(commands.length, 1);
  const paid = wallet(h, IDS.member);
  assert.ok(paid > 0);
  assert.equal(sentCount(h), 1);
  await h.event('message', raw(h, 'y!daily', { command: 'daily', args: '' }));
  assert.equal(commands.length, 2);
  assert.match(lastText(h), /Already claimed today/);
  assert.equal(wallet(h, IDS.member), paid);
  const other = await make();
  const seen = countCommands(other);
  await other.message('!daily', { user: IDS.member2 });
  assert.equal(seen.length, 1);
  assert.equal(other.sent(G).length, 1);
});

test('a prefixed command gets the same installed, permission and cooldown checks as !', async () => {
  const h = await make();
  h.engine.settings.setEnabled(S, 'economy', false);
  await h.message('!balance');
  const bang = lastText(h);
  assert.match(bang, /Economy isn't installed here/);
  await h.message('y!balance');
  assert.equal(lastText(h), bang);
  h.engine.settings.setEnabled(S, 'economy', true);
  await h.message('y!economy');
  assert.match(lastText(h), /Only admins/);

  const c = await make({ cooldowns: true });
  await c.message('!balance');
  assert.match(lastText(c), /Sam's wallet/);
  await c.message('y!balance');
  assert.match(lastText(c), /Slow down/);
});

test('a late prefixed command is skipped like a late ! command', async () => {
  const h = await make();
  const commands = countCommands(h);
  const before = h.engine.freshness.skipped.commands;
  await h.message('y!balance', { lateBy: 5 * 60_000 });
  assert.equal(h.engine.freshness.skipped.commands, before + 1);
  assert.equal(commands.length, 0);
  assert.equal(sentCount(h), 0);
  await h.message('y!nothing', { lateBy: 5 * 60_000 });
  assert.equal(h.engine.freshness.skipped.commands, before + 1);
});

test('other apps see a prefixed command as a command, not as chat', async () => {
  const h = await make();
  const seen = [];
  h.bot.on('message', (msg) => seen.push(msg));
  await h.message('y!balance');
  await h.message('just chatting');
  assert.equal(seen[0].command, 'balance');
  assert.equal(seen[0].yaposPrefix, 'y!');
  assert.equal(seen[1].command, undefined);
});

test('the prefix panel: modal saves, Clear extras clears and Undo brings them back', async () => {
  const h = await make({}, null);
  const panel = await h.slash('apps', 'prefix', { user: IDS.admin });
  const text = h.textOf(panel[panel.length - 1]);
  assert.match(text, /Command prefixes/);
  assert.match(text, /Change prefixes/);
  assert.ok(h.findButton('Clear extras', panel).disabled);
  const opened = await h.clickButton('Change prefixes', { user: IDS.admin, in: panel });
  assert.ok(opened.some((a) => a.modal && /Command prefixes/.test(a.modal.title)), JSON.stringify(opened));
  const saved = await h.submit('yo:system:prefixsave', { p1: 'y!', p2: '?', p3: '' }, { user: IDS.admin });
  assert.match(h.textOf(saved[saved.length - 1]), /Prefixes saved/);
  assert.deepEqual(serverPrefixes(h.engine, S), ['y!', '?']);
  const bad = await h.submit('yo:system:prefixsave', { p1: 'y!', p2: 'a', p3: '' }, { user: IDS.admin });
  assert.match(h.textOf(bad[bad.length - 1]), /at least 3 of them/);
  assert.deepEqual(serverPrefixes(h.engine, S), ['y!', '?']);

  const again = await h.slash('apps', 'prefixes', { user: IDS.admin });
  const cleared = await h.clickButton('Clear extras', { user: IDS.admin, in: again });
  assert.match(h.textOf(cleared[cleared.length - 1]), /Extra prefixes cleared/);
  assert.deepEqual(serverPrefixes(h.engine, S), []);
  await h.clickButton('Undo', { user: IDS.admin, in: cleared });
  assert.deepEqual(serverPrefixes(h.engine, S), ['y!', '?']);

  const blank = await h.submit('yo:system:prefixsave', { p1: '', p2: '', p3: '' }, { user: IDS.admin });
  assert.match(h.textOf(blank[blank.length - 1]), /Extra prefixes cleared/);
  assert.deepEqual(serverPrefixes(h.engine, S), []);
});

test('with modals off, Change prefixes asks in chat instead', async () => {
  const h = await make({ features: { modals: false } }, null);
  h.engine.caps.mark(S, 'modals', false);
  const panel = await h.slash('apps', 'prefix', { user: IDS.admin });
  const btn = h.findButton('Change prefixes', panel);
  const asked = () => h.sent(G).filter((m) => m.content.startsWith(`<@${IDS.admin}>`)).length;
  const done = h.click(btn.custom_id, { user: IDS.admin, replyId: btn.replyId ?? null, messageId: btn.replyId ? null : btn.messageId });
  assert.ok(await waitFor(() => asked() === 1));
  await h.message('y!', { user: IDS.admin });
  assert.ok(await waitFor(() => asked() === 2));
  await h.message('$', { user: IDS.admin });
  assert.ok(await waitFor(() => asked() === 3));
  await h.message('skip', { user: IDS.admin });
  await done;
  assert.ok(await waitFor(() => serverPrefixes(h.engine, S).length === 2));
  assert.deepEqual(serverPrefixes(h.engine, S), ['y!', '$']);
});

test('members and mods cannot change prefixes, typed, from buttons or forged forms', async () => {
  const h = await make({}, ['y!']);
  for (const user of [IDS.member, IDS.mod]) {
    const typed = await h.slash('apps', 'prefix add ?', { user });
    assert.match(h.textOf(typed[typed.length - 1]), /Only admins/);
    const yap = await h.slash('yap', 'prefix add ?', { user });
    assert.match(h.textOf(yap[yap.length - 1]), /Only admins/);
    for (const id of ['yo:system:prefixes', 'yo:system:prefixform', 'yo:system:prefixclear']) {
      const ans = await h.click(id, { user });
      assert.match(h.textOf(ans[ans.length - 1]), /Only admins/, id);
    }
    const forged = await h.submit('yo:system:prefixsave', { p1: '?', p2: '', p3: '' }, { user });
    assert.match(h.textOf(forged[forged.length - 1]), /Only admins/);
    await h.message('y!apps prefix clear', { user });
  }
  assert.deepEqual(serverPrefixes(h.engine, S), ['y!']);
  const info = await h.slash('yap', 'prefix', { user: IDS.member });
  const text = h.textOf(info[info.length - 1]);
  assert.match(text, /Command prefixes/);
  assert.match(text, /Commands here start with `\/`, `!`, `y!` or @YapOS/);
  assert.ok(!h.findButton('Change prefixes', info));
});

test('an admin can manage prefixes with a prefix, and /yap prefix opens the panel for admins', async () => {
  const h = await make();
  await h.message('y!apps prefix add ?', { user: IDS.admin });
  assert.deepEqual(serverPrefixes(h.engine, S), ['y!', '?']);
  const panel = await h.slash('yap', 'prefix', { user: IDS.admin });
  assert.match(h.textOf(panel[panel.length - 1]), /Change prefixes/);
});

test('prefix changes go to the mod log', async () => {
  const h = await make({}, null);
  h.engine.settings.patchCore(S, { logChannel: LOG });
  await h.slash('apps', 'prefix add y!', { user: IDS.admin });
  const logged = h.sent(LOG).map((m) => h.textOf(m)).join('\n');
  assert.match(logged, /Command prefixes changed/);
  assert.match(logged, /set this server's command prefixes to `\/`, `!`, `y!` or @YapOS/);
});

test('/help, the home screen and /status show the prefixes, and only admins get the Prefixes button', async () => {
  const h = await make({}, ['y!', '?']);
  const help = await h.slash('help', '', { user: IDS.member });
  assert.match(h.textOf(help[help.length - 1]), /⌨️ Commands here start with `\/`, `!`, `y!`, `\?` or @YapOS/);
  const home = await h.slash('menu', '', { user: IDS.member });
  assert.match(h.textOf(home[home.length - 1]), /Commands here start with `\/`, `!`, `y!`, `\?` or @YapOS/);
  assert.ok(!h.allButtons(home).some((b) => b.custom_id === 'yo:system:prefixes'));
  const adminHome = await h.slash('menu', '', { user: IDS.admin });
  assert.ok(h.allButtons(adminHome).some((b) => b.custom_id === 'yo:system:prefixes'));
  const opened = await h.clickButton('Prefixes', { user: IDS.admin, in: adminHome });
  assert.match(h.textOf(opened[opened.length - 1]), /Change prefixes/);
  const ownerHome = await h.slash('menu', '', { user: IDS.owner });
  const quick = ownerHome[ownerHome.length - 1].components.at(-1).components.map((b) => b.custom_id);
  assert.deepEqual(quick, ['yo:system:help', 'yo:system:apps', 'yo:system:prefixes', 'yo:system:status']);
  const status = await h.slash('status', '', { user: IDS.owner });
  const embed = status[status.length - 1].embeds[0];
  assert.ok(embed.fields.length <= 10);
  const field = embed.fields.find((f) => f.name === 'Command prefixes (this server)');
  assert.equal(field.value, '`/`, `!`, `y!`, `?` or @YapOS');
  const dmHelp = await h.slash('help', '', { user: IDS.member, server: null });
  assert.ok(!/Commands here start/.test(h.textOf(dmHelp[dmHelp.length - 1])));
});

test('the dashboard shows the prefixes and checks them like the bot does', async () => {
  const h = await make({}, ['y!', '?']);
  const snap = await h.engine.dashboard.snapshot(S);
  assert.deepEqual(snap.settings.system.values.prefixes, ['y!', '?']);
  const schema = snap.settings.system.schema.find((f) => f.key === 'prefixes');
  assert.equal(schema.type, 'words');
  assert.equal(schema.web, true);
  assert.equal(schema.max, 3);
  assert.deepEqual(schema.default, []);
  const field = h.engine.apps.get('system').def.dashboard.find((f) => f.key === 'prefixes');
  const ctx = h.engine.contextFor({ server_id: S, user_id: IDS.admin, channel_id: null }, { app: 'system' });
  assert.deepEqual(field.validate(ctx, ['Y!', '$']), { value: ['y!', '$'] });
  assert.deepEqual(field.validate(ctx, []), { value: [] });
  assert.deepEqual(field.validate(ctx, ['a']), { error: "A prefix made only of letters or numbers needs at least 3 of them, like `yap`, so everyday chat doesn't set it off." });
  assert.deepEqual(field.validate(ctx, ['y!', '?', 'yap', '$']), { error: 'A server can have up to 3 extra prefixes. Remove one first, like `/apps prefix remove y!`.' });
  assert.deepEqual(field.validate(ctx, ['/x']), { error: "`/` and `!` always work, so a prefix can't start with them." });
  assert.deepEqual(field.validate(ctx, 'y!'), { error: 'Add up to 3 prefixes, like y! or ?.' });
  assert.deepEqual(field.validate(ctx, { a: 1 }), { error: 'Add up to 3 prefixes, like y! or ?.' });
  assert.deepEqual(field.save(ctx, ['y!', '$']), { applied: { prefixes: ['y!', '$'] } });
  assert.deepEqual(serverPrefixes(h.engine, S), ['y!', '$']);
  await h.message('$balance');
  assert.match(lastText(h), /Sam's wallet/);
  h.engine.settings.patchCore(S, { prefixes: ['<@bad', 'y!', 7, 'y!'] });
  const again = await h.engine.dashboard.snapshot(S);
  assert.deepEqual(again.settings.system.values.prefixes, ['y!']);
});

test('prefixes add no slash command and no clashing /yap word', async () => {
  const h = await createHarness();
  assert.ok(h.bot.commands.size <= 60);
  assert.ok(!h.bot.commands.has('prefix'));
  assert.ok(!h.bot.commands.has('prefixes'));
  const words = h.engine.yap.words();
  assert.equal(new Set(words).size, words.length);
  assert.equal(h.engine.yap.find('prefix').app, 'system');
  assert.equal(h.engine.yap.find('prefixes').app, 'system');
  assert.ok(h.bot.commands.get('apps').description.length <= 100);
  setPrefixes(h.engine, S, ['y!']);
  await h.message('y!help');
  await h.message('y!menu');
  assert.ok(!h.lines.some((l) => /error/i.test(l)), h.lines.join('\n'));
});

test('prefixes are per server', async () => {
  const h = await make();
  const other = '5e000000-0000-4000-8000-0000000000bb';
  assert.deepEqual(serverPrefixes(h.engine, other), []);
  assert.deepEqual(serverPrefixes(h.engine, S), ['y!']);
});

test('adding several prefixes at once saves them all or none', async () => {
  const h = await make({}, null);
  const both = await h.slash('apps', 'prefix add y! ?', { user: IDS.admin });
  assert.match(h.textOf(both[both.length - 1]), /Prefixes added/);
  assert.deepEqual(serverPrefixes(h.engine, S), ['y!', '?']);
  const dup = await h.slash('apps', 'prefix add yap ?', { user: IDS.admin });
  assert.match(h.textOf(dup[dup.length - 1]), /`\?` is already a prefix here/);
  const over = await h.slash('apps', 'prefix add yap $$', { user: IDS.admin });
  assert.match(h.textOf(over[over.length - 1]), /up to 3 extra prefixes/);
  const bad = await h.slash('apps', 'prefix add yap yo', { user: IDS.admin });
  assert.match(h.textOf(bad[bad.length - 1]), /needs at least 3 of them/);
  assert.deepEqual(serverPrefixes(h.engine, S), ['y!', '?']);
});

test('/status in a DM says prefixes are set per server', async () => {
  const h = await make({}, null);
  const ans = await h.slash('status', '', { user: IDS.owner, server: null, channel: `d${IDS.owner.slice(1)}` });
  const embed = ans.map((m) => m.embeds?.[0]).filter(Boolean).pop();
  const field = embed?.fields?.find((f) => f.name === 'Command prefixes (this server)');
  assert.ok(field, JSON.stringify(ans).slice(0, 300));
  assert.match(field.value, /in a server to see its extra prefixes/);
});

test('an answer to a chat question is taken as the answer, never also run as a prefixed command', async () => {
  const h = await make({}, ['y!']);
  const commands = countCommands(h);
  const pending = h.engine.prompts.ask(G, IDS.member);
  await h.message('y!balance');
  const answer = await pending;
  assert.equal(answer.text, 'y!balance');
  assert.equal(commands.length, 0);
  assert.equal(sentCount(h), 0);
  const mention = h.engine.prompts.ask(G, IDS.member);
  await h.message(`<@${IDS.bot}> balance`);
  assert.equal((await mention).text, `<@${IDS.bot}> balance`);
  assert.equal(commands.length, 0);
  const otherUser = h.engine.prompts.ask(G, IDS.member2);
  await h.message('y!balance');
  assert.equal(commands.length, 1);
  assert.match(lastText(h), /Sam's wallet/);
  await h.message('cancel', { user: IDS.member2 });
  assert.equal((await otherUser).cancelled, true);
});

test('prefixes are saved to disk and still work after a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapos-prefixes-'));
  try {
    const first = createJsonStore({ dir, delay: 5 });
    const a = await createHarness({ apps: ['economy'], store: first });
    await a.slash('apps', 'prefix set y! ?', { user: IDS.admin });
    assert.deepEqual(serverPrefixes(a.engine, S), ['y!', '?']);
    await first.flush();
    const second = createJsonStore({ dir, delay: 5 });
    const b = await createHarness({ apps: ['economy'], store: second });
    assert.deepEqual(serverPrefixes(b.engine, S), ['y!', '?']);
    await b.message('?balance');
    assert.match(b.textOf(b.lastSent(G)), /Sam's wallet/);
    await second.flush();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

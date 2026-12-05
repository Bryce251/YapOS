import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Bot, VERSION } from '../../engine/sdk.js';
import { defineApp } from '../../engine/apps.js';
import { looksLikeFeatureOff, isMissingPermission } from '../../engine/errors.js';
import { DEFAULT_COMMAND_OPTIONS, putRefused } from '../../engine/commands.js';
import { CAPS } from '../../engine/caps.js';
import { createHarness, IDS, APPS_DIR, uuid, settle } from '../harness.js';

const S = IDS.server;
const U = IDS.member;
const G = IDS.channels.general;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function probeApp(seen, { options, run } = {}) {
  return defineApp({
    id: 'probe',
    commands: {
      probe: {
        description: 'Probe',
        options,
        run: run || (async (ctx) => { seen.push({ argv: ctx.argv, args: ctx.args, named: ctx.source.namedArgs, kind: ctx.kind }); }),
      },
    },
  });
}

async function slashWith(h, command, extra = {}) {
  const data = { id: uuid(2), token: `tok-${Math.random().toString(36).slice(2)}`, command, args: '', channel_id: G, server_id: S, user_id: U, username: 'sam', expires_at: null, ...extra };
  h.fake.pendingInteractions.set(data.id, data);
  await h.bot.handle({ id: Date.now(), type: 'command', data, created_at: new Date().toISOString() });
  await settle();
  return h.answersFor(data.id);
}

test('the SDK is 1.9.0 and has the new methods', () => {
  assert.equal(VERSION, '1.9.0');
  for (const m of ['typing', 'searchMembers', 'createInvite', 'deleteInvite', 'auditLog', 'threads', 'createThread', 'editThread', 'deleteThread', 'removeReactions']) {
    assert.equal(typeof Bot.prototype[m], 'function', m);
  }
});

test('the new testing features show up in the capability list', () => {
  assert.equal(CAPS.typing, 'Typing indicator');
  assert.equal(CAPS.member_search, 'Member search');
  assert.equal(CAPS.audit_log, 'Audit log');
  assert.equal(CAPS.invite_create, 'Making invite links');
});

test('no command carries a platform permission, an SDK cooldown or SDK options', async () => {
  const h = await createHarness();
  assert.ok(h.bot.commands.size > 40);
  for (const [name, c] of h.bot.commands) {
    assert.equal(c.options.length, 0, `/${name} options`);
    assert.equal(c.permission, null, `/${name} permission`);
    assert.equal(c.cooldown, 0, `/${name} cooldown`);
  }
});

test('no app module exports its own commands list for the SDK to read', async () => {
  for (const file of fs.readdirSync(APPS_DIR).filter((f) => f.endsWith('.js'))) {
    const mod = await import(pathToFileURL(path.join(APPS_DIR, file)).href);
    assert.equal(Object.hasOwn(mod, 'commands'), false, file);
  }
});

test('the command list the SDK sends has no permission key', async () => {
  const h = await createHarness({ apps: ['mod', 'economy'] });
  h.bot.running = true;
  h.bot._registered = true;
  try {
    h.bot.command('zprobe', 'Probe sync', () => {});
    await wait(1300);
  } finally {
    h.bot.running = false;
    h.bot.commands.delete('zprobe');
  }
  const puts = h.fake.callsTo('PUT', /^\/commands$/);
  assert.ok(puts.length >= 1, 'the SDK synced the list');
  const body = puts.at(-1).body;
  assert.ok(body.commands.length > 10);
  for (const c of body.commands) assert.equal(Object.hasOwn(c, 'permission'), false, c.name);
});

test('/mod has an alerts action and stays under 25 choices', () => {
  const choices = DEFAULT_COMMAND_OPTIONS.mod[0].choices;
  assert.ok(choices.includes('alerts'));
  assert.equal(choices.indexOf('alerts'), choices.indexOf('log') + 1);
  assert.ok(choices.length <= 25);
});

test('a typed message denied by the platform is not run as a command', async () => {
  const h = await createHarness({ apps: [] });
  const seen = [];
  await probeApp(seen).setup(h.bot);
  const msg = h.fake.addUserMessage(G, U, '/probe hello');
  await h.bot.handle({ id: 5001, type: 'message', data: { id: msg.id, channel_id: G, server_id: S, author_id: U, author: { id: U, username: 'sam' }, content: '/probe hello', command_denied: 'probe', created_at: msg.created_at }, created_at: new Date().toISOString() });
  await settle();
  assert.equal(seen.length, 0);
  await h.message('/probe hello');
  assert.equal(seen.length, 1, 'the same text without command_denied still runs');
});

test('a late denied message is not counted as a skipped command', async () => {
  const h = await createHarness({ apps: [] });
  const seen = [];
  await probeApp(seen).setup(h.bot);
  const old = new Date(Date.now() - 10 * 60_000).toISOString();
  await h.bot.handle({ id: 5002, type: 'message', data: { id: uuid(1), channel_id: G, server_id: S, author_id: U, author: { id: U, username: 'sam' }, content: '/probe hi', command_denied: 'probe', created_at: old }, created_at: old });
  await settle();
  h.engine.freshness.flush();
  assert.equal(h.engine.freshness.skipped.commands, 0);
  assert.equal(seen.length, 0);
});

test('options the platform sends with a slash command still reach the app', async () => {
  const h = await createHarness({ apps: [] });
  const seen = [];
  await probeApp(seen, { options: [{ name: 'user', type: 'user' }, { name: 'note', type: 'string' }] }).setup(h.bot);
  await slashWith(h, 'probe', { options: [{ name: 'user', value: `<@${U}>` }, { name: 'note', value: 'hi there' }] });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].args, `<@${U}> hi there`);
  assert.equal(seen[0].named.user, `<@${U}>`);
  await slashWith(h, 'probe', { options: { user: `<@${IDS.member2}>`, note: 'object form' } });
  assert.equal(seen[1].args, `<@${IDS.member2}> object form`);
});

test('typed args keep working when no options are sent', async () => {
  const h = await createHarness({ apps: [] });
  const seen = [];
  await probeApp(seen, { options: [{ name: 'user', type: 'user' }, { name: 'note', type: 'string' }] }).setup(h.bot);
  await slashWith(h, 'probe', { args: `<@${U}> plain` });
  assert.deepEqual(seen[0].argv, [`<@${U}>`, 'plain']);
});

test('with autoAckMs 0 a slash command nothing answered is acked at once', async () => {
  const h = await createHarness({ apps: [], autoAckMs: 0 });
  const seen = [];
  await probeApp(seen).setup(h.bot);
  const out = await slashWith(h, 'probe');
  assert.equal(seen.length, 1);
  assert.deepEqual(out.map((a) => a.type), ['ack']);

  const quiet = await createHarness({ apps: [] });
  await probeApp([]).setup(quiet.bot);
  assert.equal((await slashWith(quiet, 'probe')).length, 0, 'the harness default never acks by itself');
});

test('a command that throws is answered by YapOS, never by the SDK error note', async () => {
  const h = await createHarness({ apps: [], autoAckMs: 0 });
  await probeApp([], { run: async () => { throw new Error('boom'); } }).setup(h.bot);
  const out = await slashWith(h, 'probe');
  assert.equal(out.length, 1);
  assert.doesNotMatch(h.textOf(out[0]), /Something went wrong running/);
  assert.match(h.textOf(out[0]), /Something went wrong/);
});

test('err.code feature_off counts as off whatever the status, and missing permission is told apart', () => {
  assert.equal(looksLikeFeatureOff(Object.assign(new Error('Nope'), { status: 403, code: 'feature_off' })), true);
  assert.equal(looksLikeFeatureOff(Object.assign(new Error('Nope'), { status: 409, code: 'feature_off' })), true);
  assert.equal(looksLikeFeatureOff(Object.assign(new Error('Missing permission'), { status: 403, code: 'missing_permission' })), false);
  assert.equal(isMissingPermission(Object.assign(new Error('Missing permission'), { status: 403, code: 'missing_permission' })), true);
  assert.equal(isMissingPermission(Object.assign(new Error('Missing permission'), { status: 403 })), true);
  assert.equal(isMissingPermission(Object.assign(new Error('x'), { status: 400, code: 'missing_permission' })), true);
  assert.equal(isMissingPermission(Object.assign(new Error("This isn't on for this server yet"), { status: 403, code: 'feature_off' })), false);
  assert.equal(isMissingPermission(Object.assign(new Error('gone'), { status: 404 })), false);
});

test('the fake API sets err.code the way Yapin\' 1.6 does', async () => {
  const h = await createHarness({ apps: [], probeNewFeatures: true });
  const err = await h.bot.typing(G).catch((e) => e);
  assert.equal(err.status, 403);
  assert.equal(err.code, 'feature_off');
  h.fake.fail('GET', /^\/me$/, { status: 403, error: 'Missing permission', code: 'missing_permission', times: 1 });
  const denied = await h.bot.api('GET', '/me').catch((e) => e);
  assert.equal(denied.code, 'missing_permission');
});

test('PUT /commands falls back to the SDK list, then to names only, on 4xx refusals', async () => {
  const h = await createHarness({ apps: ['mod'] });
  const body = () => ({ commands: [...h.bot.commands].map(([name, c]) => ({ name, description: c.description, extra: 'x' })), interactions: true });
  h.fake.fail('PUT', /^\/commands$/, { status: 400, error: 'Bad command list', times: 2 });
  const out = await h.bot.api('PUT', '/commands', body());
  assert.ok(out);
  const puts = h.fake.callsTo('PUT', /^\/commands$/).slice(-3);
  assert.ok(puts[0].body.commands.some((c) => c.options), 'first try had options');
  assert.ok(puts[1].body.commands.every((c) => !c.options && c.extra === 'x'), 'then the SDK list as given');
  assert.ok(puts[2].body.commands.every((c) => Object.keys(c).sort().join() === 'description,name'), 'then names and descriptions only');
  assert.equal(puts[2].body.interactions, true);
  assert.equal(h.engine.caps.state(null, 'command_options'), false);
});

test('a missing-permission answer to PUT /commands also falls back', async () => {
  const h = await createHarness({ apps: ['mod'] });
  h.fake.fail('PUT', /^\/commands$/, { status: 403, error: 'Missing permission', code: 'missing_permission', times: 1 });
  await h.bot.api('PUT', '/commands', { commands: [...h.bot.commands].map(([name, c]) => ({ name, description: c.description })), interactions: true });
  const puts = h.fake.callsTo('PUT', /^\/commands$/);
  assert.equal(puts.length, 2);
  assert.ok(puts[1].body.commands.every((c) => !c.options));
});

test('PUT /commands gives up after the names-only try and passes 401 and 429 straight through', async () => {
  const h = await createHarness({ apps: ['mod'] });
  const body = { commands: [{ name: 'ban', description: 'Ban' }], interactions: true };
  h.fake.fail('PUT', /^\/commands$/, { status: 400, error: 'Refused', times: 3 });
  await assert.rejects(h.bot.api('PUT', '/commands', body), /Refused/);
  assert.equal(h.fake.callsTo('PUT', /^\/commands$/).length, 3);

  const h2 = await createHarness({ apps: ['mod'] });
  h2.fake.fail('PUT', /^\/commands$/, { status: 429, error: 'Slow down', times: 1, retryAfter: 0 });
  await assert.rejects(h2.bot.api('PUT', '/commands', body), /Slow down/);
  assert.equal(h2.fake.callsTo('PUT', /^\/commands$/).length, 1);

  const h3 = await createHarness({ apps: [] });
  h3.engine.caps.mark(null, 'command_options', false);
  h3.fake.fail('PUT', /^\/commands$/, { status: 422, error: 'Unprocessable', times: 1 });
  await h3.bot.api('PUT', '/commands', { commands: [{ name: 'menu', description: 'Menu', permission: 'ban_members' }], interactions: true });
  const last = h3.fake.callsTo('PUT', /^\/commands$/).at(-1).body;
  assert.deepEqual(last.commands, [{ name: 'menu', description: 'Menu' }]);

  assert.equal(putRefused({ status: 400 }), true);
  assert.equal(putRefused({ status: 404 }), true);
  assert.equal(putRefused({ status: 401 }), false);
  assert.equal(putRefused({ status: 429 }), false);
  assert.equal(putRefused({ status: 500 }), false);
});

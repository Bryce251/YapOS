import path from 'node:path';
import { ROOT, VERSION } from './config.js';
import { createLogger } from './log.js';
import { createMemoryStore } from './storage.js';
import { createSettings } from './settings.js';
import { createPerms } from './perms.js';
import { createCaps } from './caps.js';
import { createBudget } from './budget.js';
import { createRouter } from './router.js';
import { createPrompts } from './prompts.js';
import { createContext, createEphemeralTracker } from './context.js';
import { createYapinApi } from './yapin-api.js';
import { createFreshness } from './freshness.js';
import { installPrefixes } from './prefixes.js';
import { createSelfActions } from './self-actions.js';
import { createAudit } from './audit.js';
import { createTyping } from './typing.js';
import { createCooldowns } from './cooldowns.js';
import { createScheduler } from './scheduler.js';
import { createAppRegistry, createYap } from './apps.js';
import { createDashboard } from './dashboard.js';
import { ensureStats } from './stats.js';
import { dialog } from './ui.js';
import { normalizeName } from './parse.js';

const CHANNEL_HINTS = {
  welcome: ['welcome', 'welcomes', 'arrivals', 'joins', 'greetings', 'say-hi', 'introductions', 'new-members'],
  goodbye: ['goodbye', 'goodbyes', 'leaves', 'departures', 'farewell'],
  rules: ['rules', 'server-rules', 'rule', 'guidelines', 'info', 'read-me', 'readme', 'start-here'],
  logs: ['mod-log', 'modlog', 'mod-logs', 'modlogs', 'logs', 'log', 'audit-log', 'bot-logs', 'staff-logs', 'action-log'],
  general: ['general', 'chat', 'main', 'lounge', 'general-chat', 'main-chat', 'talk'],
  announcements: ['announcements', 'announcement', 'news', 'updates'],
  roles: ['roles', 'get-roles', 'self-roles', 'role-select', 'pick-roles', 'reaction-roles'],
  verify: ['verify', 'verification', 'verify-here', 'gate'],
  bots: ['bot-commands', 'bots', 'commands', 'bot-spam', 'bot'],
};

export function detectChannels(channels) {
  const text = (channels || []).filter((c) => c.type === 'text' || c.kind === 'text');
  const found = {};
  for (const [slot, names] of Object.entries(CHANNEL_HINTS)) {
    let best = null;
    for (const c of text) {
      const n = normalizeName(c.name);
      const idx = names.findIndex((h) => n === h);
      const partial = idx < 0 ? names.findIndex((h) => n.split('-').includes(h) || n.endsWith(h)) : -1;
      const score = idx >= 0 ? idx : partial >= 0 ? 100 + partial : null;
      if (score !== null && (!best || score < best.score)) best = { score, channel: c };
    }
    if (best) found[slot] = best.channel;
  }
  return found;
}

export const LANE_CAP = 16;

export function laneKey(ev) {
  const d = ev?.data || {};
  if (d.server_id) return String(d.server_id);
  const who = d.author_id ?? (d.author && typeof d.author === 'object' ? d.author.id : null) ?? d.user_id ?? null;
  return who ? `dm:${who}` : 'global';
}

export function createLanes({ run, fail = () => {}, cap = LANE_CAP, log = null, keyOf = laneKey } = {}) {
  const lanes = new Map();
  const slotWaiters = [];
  const idleWaiters = [];
  let running = 0;
  let queued = 0;
  let waiting = 0;
  let warnedAt = 0;

  const wakeIdle = () => {
    if (lanes.size || waiting) return;
    for (const r of idleWaiters.splice(0)) r();
  };

  async function drain(key, lane) {
    while (lane.queue.length) {
      const ev = lane.queue.shift();
      try {
        await run(ev);
      } catch (e) {
        try { await fail(e); } catch (e2) { log?.error?.('[events]', e2); }
      }
      queued--;
    }
    lanes.delete(key);
    running--;
    for (const r of slotWaiters.splice(0)) r();
    wakeIdle();
  }

  async function dispatch(ev) {
    let key = 'global';
    try { key = keyOf(ev); } catch { key = 'global'; }
    for (;;) {
      const lane = lanes.get(key);
      if (lane) { lane.queue.push(ev); queued++; return; }
      if (running < cap) break;
      if (Date.now() - warnedAt > 60_000) {
        warnedAt = Date.now();
        log?.warn?.(`Busy: ${running} servers are being handled at once, so new events wait for a free slot.`);
      }
      waiting++;
      await new Promise((r) => slotWaiters.push(r));
      waiting--;
    }
    const lane = { queue: [ev] };
    lanes.set(key, lane);
    running++;
    queued++;
    void drain(key, lane);
  }
  dispatch.yaposFresh = true;
  dispatch.yaposPrefixes = true;

  return {
    dispatch,
    idle: () => (lanes.size || waiting ? new Promise((r) => idleWaiters.push(r)) : Promise.resolve()),
    get size() { return queued; },
    get lanes() { return lanes.size; },
    get running() { return running; },
    get waiting() { return waiting; },
    cap,
  };
}

export function createEngine({ bot, config = {}, store = createMemoryStore(), log = createLogger(), appsDir = path.join(ROOT, 'apps'), freshness: freshnessOptions = {}, scheduler: schedulerOptions = {}, audit: auditOptions = {}, typing: typingOptions = {} } = {}) {
  const selfActions = createSelfActions();
  selfActions.install(bot);
  const apps = createAppRegistry();
  const settings = createSettings({ store, apps });
  const isBotOwner = (uid) => {
    const owner = config.ownerId || bot.me?.bot?.owner_id;
    return !!uid && !!owner && String(uid).toLowerCase() === String(owner).toLowerCase();
  };
  const perms = createPerms({ bot, settings, isBotOwner });
  const caps = createCaps({ settings, log });
  const budget = createBudget({ bot, verified: !!config.verified, log, caps });
  const prompts = createPrompts();
  const yap = createYap();
  const services = new Map();
  const startedAt = Date.now();
  const hooks = new Map();
  const stats = { events: 0, commands: 0, interactions: 0, errors: 0, lastLatencyMs: null };

  const listCache = new Map();
  const cachedList = (key, ttl, fn) => {
    const hit = listCache.get(key);
    if (hit?.p) return hit.p;
    if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.value);
    const p = (async () => fn())().then(
      (value) => { if (listCache.get(key)?.p === p) listCache.set(key, { at: Date.now(), value }); return value; },
      (e) => { if (listCache.get(key)?.p === p) listCache.delete(key); throw e; },
    );
    listCache.set(key, { p });
    return p;
  };
  const forgetServer = (sid) => {
    if (!sid) return;
    for (const k of [...listCache.keys()]) if (k.endsWith(`:${sid}`)) listCache.delete(k);
    perms.invalidateKey(`s:${sid}`);
    perms.invalidateKey(`r:${sid}`);
    perms.invalidate(`m:${sid}:`);
  };
  const forgetMember = (ev) => {
    const sid = ev?.server_id;
    if (!sid) return;
    const uid = ev.user_id ?? ev.member?.id ?? ev.id ?? null;
    listCache.delete(`m:${sid}`);
    perms.invalidateKey(`s:${sid}`);
    if (uid) perms.invalidateKey(`m:${sid}:${uid}`);
  };
  const cache = {
    async members(sid) {
      return cachedList(`m:${sid}`, 120_000, async () => {
        const all = [];
        let after;
        for (let page = 0; page < 10; page++) {
          const batch = await bot.members(sid, after);
          all.push(...(batch || []));
          if (!batch || batch.length < 200) break;
          after = batch[batch.length - 1].id;
        }
        return all;
      });
    },
    peekMembers(sid) {
      const hit = listCache.get(`m:${sid}`);
      return hit && !hit.p && Date.now() - hit.at < 120_000 ? hit.value : null;
    },
    channels: (sid) => cachedList(`c:${sid}`, 60_000, async () => (await bot.channels(sid)) || []),
    invalidate: forgetServer,
  };

  const engine = {
    bot, config, store, log, apps, settings, perms, caps, budget, prompts, yap, services, cache, stats, startedAt, VERSION,
    yapin: createYapinApi({ bot, caps, cache, log }),
    selfActions,
    audit: createAudit({ bot, caps, log, ...auditOptions }),
    typing: createTyping({ bot, caps, log, ...typingOptions }),
    cooldowns: null,
    ephemeralReplies: createEphemeralTracker(),
    servers: { seen: new Map(), gone: new Map() },
    router: null,
    on(name, fn) {
      if (!hooks.has(name)) hooks.set(name, []);
      hooks.get(name).push(fn);
      return () => { const list = hooks.get(name) || []; const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); };
    },
    async emit(name, payload) {
      for (const fn of [...(hooks.get(name) || [])]) {
        try { await fn(payload); } catch (e) { log.error(`[engine ${name}]`, e); }
      }
    },
    freshness: null,
    scheduler: null,
    dmRoutes: [],
    contextFor: (source, opts) => createContext(engine, source, opts),
    service: (id) => services.get(id) || null,
    isBotOwner,
    detectChannels: async (sid) => detectChannels(await cache.channels(sid)),

    async chatForm(ctx, { title, fields, action, args = [] }) {
      if (ctx.source.ack && !ctx.answered) {
        await ctx.ephemeral({ embeds: [dialog.info(title, `Let's do this in chat. I'll ask ${fields.length} question${fields.length === 1 ? '' : 's'}; type **cancel** to stop.`)] }).catch(() => {});
      }
      let formCtx = null;
      const runForm = async () => {
        const values = {};
        for (const f of fields) {
          const q = `**${f.label}**${f.required === false ? ' (or type **skip**)' : ''}${f.placeholder ? `\n-# e.g. ${f.placeholder}` : ''}`;
          const wait = prompts.ask(ctx.channelId, ctx.userId);
          try {
            await budget.send({ serverId: ctx.serverId, channelId: ctx.channelId, content: `<@${ctx.userId}> ${q}`, priority: 'high' });
          } catch (e) {
            prompts.offer({ channel_id: ctx.channelId, author_id: ctx.userId, content: 'cancel' });
            throw e;
          }
          const r = await wait;
          if (r.cancelled || r.timedOut) {
            if (!r.replaced) await budget.send({ serverId: ctx.serverId, channelId: ctx.channelId, content: r.timedOut ? 'Form timed out. Run the command again when you are ready.' : 'Canceled.', priority: 'high' });
            return;
          }
          values[f.id] = f.required === false && /^skip$/i.test(r.text) ? '' : r.text.slice(0, f.max || 4000);
        }
        const h = engine.router.handlers.get(`${ctx.app}:${action}`);
        if (!h) throw new Error(`No handler ${ctx.app}:${action} for chat form`);
        const source = { server_id: ctx.serverId, channel_id: ctx.channelId, user_id: ctx.userId, username: ctx.username, values, ...(ctx.serverId ? {} : { dm: true, reply: (content, o = {}) => budget.send({ channelId: ctx.channelId, content, opts: { embeds: o.embeds, components: o.components, files: o.files }, priority: 'high' }) }) };
        const formArgs = [].concat(args ?? []).map((a) => String(a ?? ''));
        formCtx = createContext(engine, source, { app: ctx.app, kind: 'modal_submit', values, args: formArgs });
        if (ctx.serverId && !settings.isEnabled(ctx.serverId, ctx.app)) {
          const meta = apps.get(ctx.app)?.meta;
          await formCtx.warn(`${meta?.name || ctx.app} isn't installed here`, 'An admin can install it with **/apps**.');
          return;
        }
        if (h.perm && ctx.serverId) await perms.require(ctx.serverId, ctx.userId, h.perm);
        if (h.owner && ctx.userId !== formArgs[h.ownerArg ?? 0]) {
          await formCtx.ephemeral({ embeds: [dialog.denied(null, { title: 'Not your form', body: 'Run the command yourself to get your own.' })] });
          return;
        }
        await h.run(formCtx);
      };
      void runForm().catch(async (e) => {
        try { await (formCtx || ctx).fail(e); } catch (e2) { log.error('[chat form]', e2); }
      });
      return 'chat';
    },

    async load(only = null) {
      if (only) for (const id of only) await bot.load(path.join(appsDir, `${id}.js`));
      else await bot.loadCogs(appsDir);
      log.info(`${VERSION.full}: ${apps.size} apps loaded (${apps.list().map((a) => a.meta.id).join(', ')})`);
      ensureStats(engine);
      engine.scheduler.start();
      engine.dashboard.start();
    },

    dispose() {
      engine.typing?.stopAll?.();
      engine.dashboard?.stop();
    },

    gatewayState() {
      const ws = bot._ws;
      if (ws && ws.readyState === 1) return bot._gwRequests ? 'gateway (API calls over the socket)' : 'gateway';
      return bot.running ? 'long polling' : 'offline';
    },
  };

  bot.yapos = engine;
  engine.cooldowns = createCooldowns({ now: () => engine.scheduler?.now?.() ?? Date.now() });
  engine.dashboard = createDashboard({ engine, url: config.dashboardUrl, secret: config.dashboardSecret });
  engine.scheduler = createScheduler({ store, log, engine, ...schedulerOptions });
  engine.freshness = createFreshness({ bot, engine, log, ...freshnessOptions });
  engine.freshness.install();
  installPrefixes(engine);
  const MEMBER_EVENTS = new Set(['member_update', 'ban_add', 'ban_remove']);
  const handleFresh = bot.handle;
  const handleWithUpkeep = async (ev) => {
    try {
      return await handleFresh(ev);
    } finally {
      if (MEMBER_EVENTS.has(ev?.type)) {
        const d = ev.data || {};
        const uid = d.user_id ?? d.user?.id ?? d.member?.id ?? null;
        if (d.server_id && uid) perms.invalidateKey(`m:${d.server_id}:${uid}`);
      }
    }
  };
  engine.events = createLanes({ run: handleWithUpkeep, fail: (e) => bot.fail(e), log });
  bot.handle = engine.events.dispatch;
  engine.router = createRouter({ bot, engine, log });
  engine.router.attach();

  engine.router.register('sys', 'form', {
    run: async (ctx) => {
      const s = engine.router.getSession(ctx.argv[0]);
      if (!s) return ctx.warn('This form expired', 'Run the command again.');
      if (s.userId && s.userId !== ctx.userId) return ctx.warn('Not your form', 'Run the command yourself to get one.');
      try {
        await ctx.source.showModal(s.modal);
        caps.mark(ctx.serverId, 'modals', true);
      } catch (e) {
        caps.mark(ctx.serverId, 'modals', false, e?.message);
        const appCtx = createContext(engine, ctx.source, { app: s.app, kind: 'button', args: [] });
        await engine.chatForm(appCtx, { title: s.modal.title, fields: s.fields, action: s.action, args: s.args || [] });
      }
    },
  });

  bot.on('message', (msg) => {
    stats.events++;
    if (!msg.yaposLate && prompts.offer(msg)) return;
    if (msg.command) stats.commands++;
  });
  bot.on('dm_message', (msg) => {
    if (!msg || msg.yaposLate) return;
    if (prompts.offer({ ...msg, channel_id: msg.channel_id ?? msg.dm_channel_id })) msg.yaposPrompt = true;
  });
  bot.on('command', () => { stats.commands++; });
  bot.on('interaction', () => { stats.interactions++; });
  bot.on('member_join', forgetMember);
  const forgetRoles = (ev) => { if (ev?.server_id) perms.invalidateKey(`r:${ev.server_id}`); };
  for (const name of ['role_create', 'role_update', 'role_delete']) bot.on(name, forgetRoles);
  const SERVER_GONE_DEDUPE_MS = 60_000;
  const leftServer = (sid, via) => {
    if (!sid) return;
    cache.invalidate(sid);
    const last = engine.servers.gone.get(sid);
    if (last && Date.now() - last < SERVER_GONE_DEDUPE_MS) return;
    engine.servers.gone.set(sid, Date.now());
    engine.servers.seen.delete(sid);
    engine.dashboard?.serverGone?.(sid)?.catch?.((e) => log.debug('[dashboard] unpublishing after leaving a server failed', e?.message));
    void engine.emit('server_remove', { server_id: sid, via });
  };
  bot.on('member_leave', (ev) => {
    forgetMember(ev);
    const me = bot.me?.id;
    if (me && ev?.server_id && (ev.user_id ?? ev.member?.id ?? ev.id) === me) leftServer(ev.server_id, 'member_leave');
  });
  bot.on('server_add', (ev) => {
    const sid = ev?.server_id ?? null;
    if (!sid) return;
    cache.invalidate(sid);
    engine.servers.gone.delete(sid);
    const fresh = !engine.servers.seen.has(sid);
    engine.servers.seen.set(sid, { name: ev.name ?? null, member_count: ev.member_count ?? null, at: Date.now() });
    if (engine.servers.seen.size > 5000) engine.servers.seen.delete(engine.servers.seen.keys().next().value);
    void engine.emit('server_add', { server_id: sid, name: ev.name ?? null, member_count: ev.member_count ?? null, fresh, late: !!ev.yaposLate });
  });
  bot.on('server_remove', (ev) => leftServer(ev?.server_id ?? null, 'server_remove'));
  bot.on('error', (e) => {
    stats.errors++;
    log.error(e?.cog ? `[${e.cog}${e.where ? ` ${e.where}` : ''}]` : '[sdk]', e);
  });

  return engine;
}

export const PREFIX_MAX = 3;
export const PREFIX_MAX_CHARS = 5;
export const BUILT_IN = Object.freeze(['/', '!']);

const LIST_FULL = 'A server can have up to 3 extra prefixes. Remove one first, like `/apps prefix remove y!`.';
const LIST_HELP = 'Add up to 3 prefixes, like y! or ?.';
const WORDY = /^[\p{L}\p{N}]+$/u;
const ENDS_WORDY = /[\p{L}\p{N}]$/u;
const BAD_CHARS = /[@#<>\\`\p{Cc}\p{Cf}]/u;
const COMMAND_RE = /^([a-z0-9_-]{1,32})(?:\s+([\s\S]*))?$/i;

const points = (s) => [...s];

export function checkPrefix(raw, existing = []) {
  const p = String(raw ?? '').trim().toLowerCase();
  if (!p) return { error: "A prefix can't be blank." };
  if (/\s/u.test(p)) return { error: "Prefixes can't have spaces in them. One that ends in a letter or number, like `yap`, already needs a space after it." };
  const n = points(p).length;
  if (n > PREFIX_MAX_CHARS) {
    const shown = points(p.replace(/[`*]/g, '')).slice(0, 10).join('');
    return { error: `Prefixes are 1 to 5 characters long, and **${shown}** is ${n}.` };
  }
  if (p.startsWith('/') || p.startsWith('!')) return { error: '`/` and `!` always work, so a prefix can\'t start with them.' };
  if (BAD_CHARS.test(p)) return { error: "Prefixes can't use @, #, <, >, \\ or backticks, so they never look like a mention, a channel or code." };
  if (WORDY.test(p) && n < 3) return { error: "A prefix made only of letters or numbers needs at least 3 of them, like `yap`, so everyday chat doesn't set it off." };
  const taken = (Array.isArray(existing) ? existing : []).some((e) => String(e ?? '').trim().toLowerCase() === p);
  if (taken) return { error: `\`${p}\` is already a prefix here.` };
  return { prefix: p };
}

export function checkPrefixList(input) {
  let items;
  if (Array.isArray(input)) items = input;
  else if (typeof input === 'string') items = input.split(/[\s,]+/);
  else return { error: LIST_HELP };
  const list = [];
  for (const item of items) {
    if (item === null || item === undefined) continue;
    if (typeof item !== 'string' && typeof item !== 'number') return { error: LIST_HELP };
    if (!String(item).trim()) continue;
    const r = checkPrefix(item, list);
    if (r.error) return { error: r.error };
    if (list.length >= PREFIX_MAX) return { error: LIST_FULL };
    list.push(r.prefix);
  }
  return { list };
}

export function cleanPrefixes(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (out.length >= PREFIX_MAX) break;
    if (typeof item !== 'string') continue;
    const r = checkPrefix(item, out);
    if (r.prefix) out.push(r.prefix);
  }
  return out;
}

export function serverPrefixes(engine, sid) {
  if (!sid) return [];
  return cleanPrefixes(engine.settings.core(sid).prefixes);
}

export function setPrefixes(engine, sid, list) {
  const saved = cleanPrefixes(list);
  engine.settings.patchCore(sid, { prefixes: saved });
  return saved;
}

export function prefixText(list) {
  return `${[...BUILT_IN, ...cleanPrefixes(list)].map((p) => `\`${p}\``).join(', ')} or @YapOS`;
}

export function matchPrefix(content, { prefixes = [], botId = null, isCommand = () => false, isAlias = () => false } = {}) {
  const text = String(content ?? '');
  const candidates = [...(Array.isArray(prefixes) ? prefixes : [])]
    .filter((p) => typeof p === 'string' && p)
    .sort((a, b) => b.length - a.length)
    .map((p) => ({ p, via: p, mention: false }));
  if (botId) for (const p of [`<@${botId}>`, `<@!${botId}>`]) candidates.push({ p, via: 'mention', mention: true });
  for (const { p, via, mention } of candidates) {
    if (text.slice(0, p.length).toLowerCase() !== p.toLowerCase()) continue;
    let rest = text.slice(p.length);
    const spaced = /^\s/.test(rest);
    if (mention) rest = rest.trimStart();
    else if (ENDS_WORDY.test(p)) {
      if (!spaced) continue;
      rest = rest.trimStart();
    } else if (spaced) continue;
    const m = COMMAND_RE.exec(rest);
    if (!m) continue;
    const name = m[1].toLowerCase();
    const args = (m[2] || '').trim();
    if (isCommand(name)) return { command: name, args, via };
    if (isAlias(name) && isCommand('yap')) return { command: 'yap', args: args ? `${name} ${args}` : name, via };
    return null;
  }
  return null;
}

export function rewriteMessage(engine, ev) {
  try {
    if (!ev || typeof ev !== 'object' || ev.type !== 'message') return ev;
    const data = ev.data;
    if (!data || typeof data !== 'object' || !data.server_id) return ev;
    if (data.command || data.command_denied) return ev;
    const bot = engine.bot;
    const me = bot?.me?.id ?? null;
    if (Array.isArray(data.command_for) && !data.command_for.includes(me)) return ev;
    if (data.author_bot || data.webhook_id || data.author?.bot === true) return ev;
    if (me && data.author_id === me) return ev;
    const content = typeof data.content === 'string' ? data.content : '';
    if (!content) return ev;
    if ([...(bot.prefixes || BUILT_IN)].some((p) => p && content.startsWith(p))) return ev;
    const prefixes = serverPrefixes(engine, data.server_id);
    if (!prefixes.length && !content.startsWith('<@')) return ev;
    if (engine.prompts?.isWaiting?.(data.channel_id, data.author_id)) return ev;
    const hit = matchPrefix(content, {
      prefixes,
      botId: me,
      isCommand: (n) => !!bot.commands?.has(n),
      isAlias: (w) => !!engine.yap?.find?.(w),
    });
    if (!hit) return ev;
    return { ...ev, data: { ...data, command: hit.command, args: hit.args, yaposPrefix: hit.via } };
  } catch (e) {
    engine?.log?.debug?.('[prefixes] could not read a message prefix', e?.message);
    return ev;
  }
}

export function installPrefixes(engine) {
  if (engine.bot.handle?.yaposPrefixes) return;
  const inner = engine.bot.handle;
  const wrapped = async (ev) => inner.call(engine.bot, rewriteMessage(engine, ev));
  wrapped.yaposPrefixes = true;
  engine.bot.handle = wrapped;
}

import { looksLikeFeatureOff } from './errors.js';

export const TYPING_EVERY_MS = 5000;
export const TYPING_MIN_GAP_MS = 3000;
export const TYPING_MAX_MS = 60000;

const MAX_CHANNELS = 2000;
const QUIET = new Set([403, 404, 429]);

export function createTyping({ bot, caps, log, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout, everyMs = TYPING_EVERY_MS, maxSessions = 25 } = {}) {
  const last = new Map();
  const sessions = new Set();

  const isOff = (serverId) => caps?.state?.(serverId, 'typing') === false;

  function remember(channelId) {
    last.delete(channelId);
    last.set(channelId, now());
    while (last.size > MAX_CHANNELS) last.delete(last.keys().next().value);
  }

  async function attempt(channelId, serverId) {
    if (!channelId || isOff(serverId)) return 'stop';
    const prev = last.get(channelId);
    if (prev !== undefined && now() - prev < TYPING_MIN_GAP_MS) return 'skipped';
    remember(channelId);
    try {
      if (typeof bot?.typing === 'function') await bot.typing(channelId);
      else await bot.api('POST', `/channels/${channelId}/typing`);
      if (caps && caps.state(serverId, 'typing') !== true) caps.mark(serverId, 'typing', true);
      return 'sent';
    } catch (e) {
      if (looksLikeFeatureOff(e)) caps?.mark?.(serverId, 'typing', false, e?.message);
      else if (!QUIET.has(e?.status)) log?.debug?.('[typing] could not show typing', e?.message);
      return 'stop';
    }
  }

  async function ping(channelId, { serverId = null } = {}) {
    try {
      return (await attempt(channelId, serverId)) === 'sent';
    } catch {
      return false;
    }
  }

  function start(channelId, { serverId = null, maxMs = TYPING_MAX_MS } = {}) {
    const noop = () => {};
    try {
      if (!channelId || isOff(serverId) || sessions.size >= maxSessions) return noop;
      const limit = Number.isFinite(Number(maxMs)) && Number(maxMs) > 0 ? Number(maxMs) : TYPING_MAX_MS;
      const s = { stopped: false, timer: null, startedAt: now() };
      sessions.add(s);
      const stop = () => {
        if (s.stopped) return;
        s.stopped = true;
        if (s.timer) {
          try { clearTimer(s.timer); } catch {}
        }
        s.timer = null;
        sessions.delete(s);
      };
      const tick = async () => {
        s.timer = null;
        if (s.stopped) return;
        if (now() - s.startedAt >= limit) { stop(); return; }
        const r = await attempt(channelId, serverId);
        if (s.stopped) return;
        if (r === 'stop') { stop(); return; }
        const left = limit - (now() - s.startedAt);
        if (left <= 0) { stop(); return; }
        s.timer = setTimer(() => { tick().catch(stop); }, Math.min(everyMs, left));
        s.timer?.unref?.();
      };
      tick().catch(stop);
      return stop;
    } catch {
      return noop;
    }
  }

  async function during(channelId, fn, { serverId = null, maxMs = TYPING_MAX_MS } = {}) {
    const stop = start(channelId, { serverId, maxMs });
    try {
      return await fn();
    } finally {
      stop();
    }
  }

  function stopAll() {
    for (const s of [...sessions]) {
      s.stopped = true;
      if (s.timer) {
        try { clearTimer(s.timer); } catch {}
      }
      s.timer = null;
      sessions.delete(s);
    }
  }

  return {
    ping,
    start,
    during,
    stopAll,
    get active() { return sessions.size; },
  };
}

import { h, replace, nextId } from '../dom.js';
import { icon } from '../icons.js';
import { avatar, badge, button, card, confirmDialog, emptyState, linkButton, pageHeader, setBusy, statCard, toast } from '../ui.js';
import { ApiError, isPending } from '../api.js';
import { formatDate, formatNumber, plural, relativeTime } from '../format.js';
import { state } from '../state.js';
import { mountAsync } from './common.js';
import { SAFETY_API, NO_ACCESS_TEXT, guard, deniedView, dmError } from './safety.js';

export const HELPERS_API = `${SAFETY_API}/helpers`;
export const RANGES = Object.freeze([[7, '7 days'], [30, '30 days']]);
export const PRESENCE_TEXT = "Yapin' doesn't share online or offline status with bots, so this page uses messages and voice time instead.";
export const FALLBACK_ZONES = Object.freeze(['UTC', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Sao_Paulo', 'Europe/London', 'Europe/Berlin', 'Europe/Moscow', 'Africa/Johannesburg', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Singapore', 'Asia/Tokyo', 'Australia/Sydney', 'Pacific/Auckland']);
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const str = (v) => (typeof v === 'string' ? v : '');
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export function browserZone() {
  try {
    const tz = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === 'string' && tz ? tz : 'UTC';
  } catch {
    return 'UTC';
  }
}

export function zoneList(current) {
  let list = [];
  try {
    if (typeof Intl.supportedValuesOf === 'function') list = Intl.supportedValuesOf('timeZone');
  } catch {
    list = [];
  }
  if (!list.length) list = [...FALLBACK_ZONES];
  const out = list.includes('UTC') ? [...list] : ['UTC', ...list];
  if (current && !out.includes(current)) out.unshift(current);
  return out;
}

export function dayLabel(key, long = false) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!m) return String(key || '');
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const base = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  return long ? `${WEEKDAYS[d.getUTCDay()]}, ${base}` : base;
}

export function hourLabel(hour) {
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12} ${hour < 12 ? 'AM' : 'PM'}`;
}

export function statusOf(helper, inactiveDays) {
  if (helper.neverSeen) return { tone: helper.inactive ? 'danger' : 'neutral', text: 'Never seen', key: 'never' };
  if (helper.inactive) return { tone: 'warning', text: `Inactive ${plural(helper.daysSince, 'day')}`, key: 'inactive' };
  return { tone: 'success', text: 'Active', key: 'active', hint: inactiveDays };
}

export function readHelper(x) {
  if (!x || typeof x !== 'object' || typeof x.id !== 'string') return null;
  const daily = (Array.isArray(x.daily) ? x.daily : []).filter((d) => d && typeof d.day === 'string').map((d) => ({ day: d.day, messages: Math.max(0, Math.floor(num(d.messages))), voice: Math.max(0, Math.floor(num(d.voice_minutes))) }));
  const hours = Array.from({ length: 24 }, (_, i) => Math.max(0, Math.floor(num(Array.isArray(x.hours) ? x.hours[i] : 0))));
  return {
    id: x.id,
    name: str(x.name) || str(x.username) || 'Unknown helper',
    avatar: str(x.avatar),
    lastMessageAt: num(x.last_message_at),
    lastVoiceAt: num(x.last_voice_at),
    lastActiveAt: num(x.last_active_at) || Math.max(num(x.last_message_at), num(x.last_voice_at)),
    daysSince: x.days_since === null || x.days_since === undefined ? null : Math.max(0, Math.floor(num(x.days_since))),
    neverSeen: x.never_seen === true,
    inactive: x.inactive === true,
    totals: { messages: Math.max(0, Math.floor(num(x.totals?.messages))), voice: Math.max(0, Math.floor(num(x.totals?.voice_minutes))) },
    daily,
    hours,
  };
}

export function readHelpers(data) {
  const d = data && typeof data === 'object' ? data : {};
  const helpers = (Array.isArray(d.helpers) ? d.helpers : []).map(readHelper).filter(Boolean);
  return {
    hq: d.hq && typeof d.hq === 'object' && typeof d.hq.id === 'string' ? { id: d.hq.id, name: str(d.hq.name), found: d.hq.found === true ? true : d.hq.found === false ? false : null } : null,
    tz: str(d.tz) || 'UTC',
    tzSet: d.tz_set === true,
    time: /^\d{2}:\d{2}$/.test(str(d.time)) ? d.time : '09:00',
    inactiveDays: Math.max(1, Math.floor(num(d.inactive_days)) || 3),
    notify: (Array.isArray(d.notify) ? d.notify : []).filter((p) => p && typeof p.id === 'string').map((p) => ({ id: p.id, name: str(p.name) })),
    days: num(d.days) === 30 ? 30 : 7,
    range: (Array.isArray(d.range) ? d.range : []).filter((k) => typeof k === 'string'),
    bot: d.bot && typeof d.bot === 'object' ? d.bot : null,
    summary: d.summary && typeof d.summary === 'object' ? d.summary : null,
    presence: str(d.presence_note) || PRESENCE_TEXT,
    helpers,
    max: num(d.max) || 200,
  };
}

export function sortHelpers(list) {
  return [...list].sort((a, b) => (b.totals.messages + b.totals.voice) - (a.totals.messages + a.totals.voice) || a.name.localeCompare(b.name));
}

export function teamTotals(view) {
  const inactive = view.helpers.filter((x) => x.inactive).length;
  const messages = view.helpers.reduce((s, x) => s + x.totals.messages, 0);
  const voice = view.helpers.reduce((s, x) => s + x.totals.voice, 0);
  const top = sortHelpers(view.helpers).find((x) => x.totals.messages + x.totals.voice > 0) || null;
  return { count: view.helpers.length, inactive, messages, voice, top };
}

export function dailyChart(daily, { label = 'Messages per day', field = 'messages', unit = 'messages', single = 'message' } = {}) {
  if (!daily.length) return h('p', { class: 'field-help', text: 'No days to show.' });
  const max = Math.max(1, ...daily.map((d) => d[field]));
  const total = daily.reduce((s, d) => s + d[field], 0);
  return h('div', { class: 'pulse-chart safety-chart' },
    h('ol', { class: ['pulse-bars', 'safety-bars', daily.length > 14 ? 'is-dense' : ''], attrs: { role: 'img', 'aria-label': `${label} for the last ${daily.length} days, ${formatNumber(total)} in total` } },
      ...daily.map((d, i) => h('li', {
        class: ['pulse-bar-col', d[field] ? '' : 'is-zero'],
        title: `${dayLabel(d.day, true)}: ${formatNumber(d[field])} ${d[field] === 1 ? single : unit}`,
        style: { '--h': `${Math.round((d[field] / max) * 100)}%`, '--i': String(i) },
      }, h('span', { class: 'pulse-bar' })))),
    h('div', { class: 'pulse-axis' }, h('span', { text: dayLabel(daily[0].day) }), h('span', { text: 'Today' })));
}

export function hoursChart(hours) {
  const max = Math.max(1, ...hours);
  const peak = hours.indexOf(Math.max(...hours));
  const any = hours.some((n) => n > 0);
  return h('div', { class: 'safety-hours-wrap' },
    h('ol', { class: 'safety-hours', attrs: { role: 'img', 'aria-label': any ? `Messages by hour of day. Busiest around ${hourLabel(peak)}.` : 'Messages by hour of day. No messages yet.' } },
      ...hours.map((n, i) => h('li', {
        class: ['safety-hour', n ? '' : 'is-zero'],
        title: `${hourLabel(i)}: ${formatNumber(n)} ${n === 1 ? 'message' : 'messages'}`,
        style: { '--h': `${Math.round((n / max) * 100)}%` },
      }))),
    h('div', { class: 'pulse-axis safety-hours-axis' }, h('span', { text: '12 AM' }), h('span', { text: '6 AM' }), h('span', { text: '12 PM' }), h('span', { text: '6 PM' }), h('span', { text: '11 PM' })));
}

function lastActiveText(x) {
  if (!x.lastActiveAt) return 'Never seen';
  return relativeTime(x.lastActiveAt);
}

function noAccess() {
  return emptyState({ icon: 'lock', title: NO_ACCESS_TEXT, body: 'Helper activity is only for the owner and Shizu.' });
}

function message(err, fallback = 'That did not work. Try again.') {
  return err instanceof ApiError ? err.message : fallback;
}

export function helperDetail(x, view) {
  return h('div', { class: 'safety-helper-detail' },
    h('div', { class: 'safety-detail-grid' },
      h('section', { class: 'safety-detail-block' }, h('h4', { class: 'section-title', text: 'Messages per day' }), dailyChart(x.daily)),
      h('section', { class: 'safety-detail-block' }, h('h4', { class: 'section-title', text: 'Voice minutes per day' }), dailyChart(x.daily, { label: 'Voice minutes per day', field: 'voice', unit: 'minutes', single: 'minute' })),
      h('section', { class: 'safety-detail-block safety-detail-wide' }, h('h4', { class: 'section-title', text: 'Active hours' }), hoursChart(x.hours), h('p', { class: 'field-help', text: `Messages by hour in ${view.tz}, over the last ${view.days} days.` }))),
    h('dl', { class: 'kv' },
      h('div', { class: 'kv-row' }, h('dt', { class: 'kv-key', text: 'Last message' }), h('dd', { class: 'kv-value', text: x.lastMessageAt ? `${relativeTime(x.lastMessageAt)} (${formatDate(x.lastMessageAt)})` : 'None seen' })),
      h('div', { class: 'kv-row' }, h('dt', { class: 'kv-key', text: 'Last in voice' }), h('dd', { class: 'kv-value', text: x.lastVoiceAt ? `${relativeTime(x.lastVoiceAt)} (${formatDate(x.lastVoiceAt)})` : 'None seen' })),
      h('div', { class: 'kv-row' }, h('dt', { class: 'kv-key', text: 'User id' }), h('dd', { class: 'kv-value' }, h('code', { text: x.id })))));
}

export function helpersTable(view, { open = new Set(), onToggle, onRemove } = {}) {
  if (!view.helpers.length) {
    return emptyState({ icon: 'users', title: 'No helpers yet', body: 'Add community helpers by their user id above. YapOS starts counting their messages and voice time in the HQ server right away.', compact: true });
  }
  const rows = [];
  for (const x of sortHelpers(view.helpers)) {
    const st = statusOf(x, view.inactiveDays);
    const expanded = open.has(x.id);
    const toggle = h('button', { type: 'button', class: 'safety-helper-name', attrs: { 'aria-expanded': expanded ? 'true' : 'false', title: 'Show charts' } },
      avatar({ name: x.name, url: x.avatar, id: x.id, size: 'sm' }),
      h('span', { text: x.name }),
      icon(expanded ? 'chevron-up' : 'chevron-down', { size: 14 }));
    toggle.addEventListener('click', () => onToggle?.(x));
    rows.push(h('tr', { class: ['safety-helper-row', `is-${st.key}`], dataset: { id: x.id } },
      h('td', { class: 'cell-name' }, toggle),
      h('td', null, h('span', { title: x.lastActiveAt ? formatDate(x.lastActiveAt) : '', text: lastActiveText(x) })),
      h('td', { class: 'col-n', text: x.daysSince === null ? '-' : formatNumber(x.daysSince) }),
      h('td', null, badge(st.text, st.tone)),
      h('td', { class: 'col-n', text: formatNumber(x.totals.messages) }),
      h('td', { class: 'col-n', text: formatNumber(x.totals.voice) }),
      h('td', { class: 'col-n' }, button({ label: 'Remove', size: 'sm', variant: 'ghost', icon: 'x', ariaLabel: `Stop watching ${x.name}`, onClick: (e) => onRemove?.(x, e.currentTarget) }))));
    if (expanded) rows.push(h('tr', { class: 'safety-helper-more' }, h('td', { attrs: { colspan: '7' } }, helperDetail(x, view))));
  }
  return h('div', { class: 'table-wrap safety-table-wrap', tabIndex: 0, attrs: { role: 'region', 'aria-label': 'Community helpers' } },
    h('table', { class: 'table safety-table' },
      h('thead', null, h('tr', null,
        h('th', { text: 'Helper' }),
        h('th', { text: 'Last active' }),
        h('th', { class: 'col-n', text: 'Days since' }),
        h('th', { text: 'Status' }),
        h('th', { class: 'col-n', text: `Messages (${view.days}d)` }),
        h('th', { class: 'col-n', text: `Voice min (${view.days}d)` }),
        h('th', { class: 'col-n' }, h('span', { class: 'sr-only', text: 'Actions' })))),
      h('tbody', null, ...rows)));
}

async function loadServers(api, signal) {
  try {
    const first = await api.get('/api/servers', { signal });
    const data = isPending(first) ? await api.job(first.job, { signal }) : first;
    return (Array.isArray(data?.servers) ? data.servers : []).filter((s) => s && typeof s.id === 'string').map((s) => ({ id: s.id, name: str(s.name) || s.id }));
  } catch {
    return [];
  }
}

export function settingsForm(ctx, view, { onSaved } = {}) {
  const { api } = ctx;
  const ids = { hq: nextId('hq'), hqId: nextId('hq-id'), tz: nextId('tz'), time: nextId('time'), days: nextId('days') };
  const hqSelect = h('select', { id: ids.hq, class: 'input select' }, h('option', { value: '', text: 'Loading your servers...' }));
  const hqInput = h('input', { type: 'text', id: ids.hqId, class: 'input input-mono', autocomplete: 'off', spellcheck: false, placeholder: 'Or paste a server id', value: view.hq ? view.hq.id : '' });
  const zone = view.tzSet ? view.tz : browserZone();
  const tzSelect = h('select', { id: ids.tz, class: 'input select' }, ...zoneList(zone).map((z) => h('option', { value: z, text: z.replace(/_/g, ' ') })));
  tzSelect.value = zone;
  const timeInput = h('input', { type: 'time', id: ids.time, class: 'input input-narrow', value: view.time, step: 60 });
  const daysInput = h('input', { type: 'number', id: ids.days, class: 'input input-number', min: 1, max: 60, step: 1, value: String(view.inactiveDays) });
  const save = button({ label: 'Save', icon: 'check', variant: 'primary', type: 'submit' });
  const shell = (sel) => h('div', { class: 'select-shell' }, sel, icon('chevron-down', { size: 14, className: 'select-caret' }));
  const field = (id, label, control, help) => h('div', { class: 'safety-field' }, h('label', { class: 'field-label', htmlFor: id, text: label }), control, help ? h('p', { class: 'field-help', text: help }) : null);
  let servers = [];
  hqSelect.addEventListener('change', () => {
    if (hqSelect.value) hqInput.value = hqSelect.value;
  });
  loadServers(api, ctx.signal).then((list) => {
    servers = list;
    const current = view.hq ? view.hq.id : '';
    const options = [['', list.length ? 'Pick a server' : 'Paste the server id below'], ...list.map((s) => [s.id, s.name])];
    if (current && !list.some((s) => s.id === current)) options.push([current, view.hq.name || current]);
    replace(hqSelect, ...options.map(([v, text]) => h('option', { value: v, text })));
    hqSelect.value = current;
  });
  const form = h('form', { class: 'safety-settings', attrs: { novalidate: true } },
    h('div', { class: 'safety-kw-grid' },
      field(ids.hq, 'HQ server', shell(hqSelect), 'Only activity in this server counts.'),
      field(ids.hqId, 'HQ server id', hqInput, ''),
      field(ids.tz, 'Time zone', shell(tzSelect), view.tzSet ? 'Days and hours on this page use this zone.' : `Not saved yet. Your browser says ${zone}; press Save to use it.`),
      field(ids.time, 'Daily summary time', timeInput, 'Shizu gets a DM with yesterday\'s activity at this time.'),
      field(ids.days, 'Inactive after (days)', daysInput, 'Helpers with no messages or voice for this long are marked inactive.')),
    h('div', { class: 'safety-actions' }, save));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const hq = hqInput.value.trim().toLowerCase();
    const payload = {
      hq: hq || null,
      tz: tzSelect.value,
      time: timeInput.value,
      inactive_days: Math.floor(Number(daysInput.value)),
    };
    const picked = servers.find((s) => s.id.toLowerCase() === hq);
    if (picked) payload.hq_name = picked.name;
    setBusy(save, true, 'Saving');
    try {
      await api.patch(`${HELPERS_API}/settings`, payload, { signal: ctx.signal });
      toast('Saved. YapOS picks this up within a few minutes.');
      onSaved?.();
    } catch (err) {
      if (ctx.signal?.aborted) return;
      toast(message(err), { tone: 'danger', title: "Couldn't save" });
    } finally {
      if (save.isConnected) setBusy(save, false);
    }
  });
  return form;
}

export function addHelperForm(ctx, { onAdded } = {}) {
  const id = nextId('helper-id');
  const input = h('input', { type: 'text', id, class: 'input input-mono', autocomplete: 'off', spellcheck: false, placeholder: '1a2b3c4d-1a2b-1a2b-1a2b-1a2b3c4d5e6f' });
  const reviewer = h('input', { type: 'checkbox' });
  const submit = button({ label: 'Add helper', icon: 'plus', variant: 'primary', type: 'submit' });
  const form = h('form', { class: 'party-add', attrs: { novalidate: true } },
    h('label', { class: 'field-label', htmlFor: id, text: "Add a community helper by their Yapin' user id" }),
    h('div', { class: 'inline-form' }, input, submit),
    h('label', { class: 'safety-check-row' }, reviewer, h('span', { text: 'Also let them review flags on the safety reports page' })));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const value = input.value.trim();
    if (!value) {
      toast('Paste a user id first.', { tone: 'danger' });
      return;
    }
    setBusy(submit, true, 'Adding');
    try {
      const data = await ctx.api.post(HELPERS_API, { user_id: value, also_reviewer: reviewer.checked === true }, { signal: ctx.signal });
      input.value = '';
      toast(data?.added === false ? (data?.reviewer ? 'They can review flags now.' : "They're already on the list.") : 'Helper added.');
      onAdded?.();
    } catch (err) {
      if (ctx.signal?.aborted) return;
      toast(message(err), { tone: 'danger', title: "Couldn't add them" });
    } finally {
      if (submit.isConnected) setBusy(submit, false);
    }
  });
  return form;
}

function statusNotices(view) {
  const out = [];
  out.push(h('div', { class: 'notice notice-info safety-notice' }, icon('info', { size: 16 }), h('span', { text: view.presence })));
  if (!view.hq) out.push(h('div', { class: 'notice notice-warning safety-notice' }, icon('alert', { size: 16 }), h('span', { text: 'Pick the HQ server below so YapOS knows where to count activity.' })));
  else if (view.hq.found === false) out.push(h('div', { class: 'notice notice-warning safety-notice' }, icon('alert', { size: 16 }), h('span', { text: "YapOS isn't in the HQ server, so it can't count activity there. Add YapOS to that server or pick another one." })));
  const b = view.bot;
  if (b && b.dm && typeof b.dm === 'object' && b.dm.ok === false && (b.dm.failing_since || b.dm.error)) {
    out.push(h('div', { class: 'notice notice-warning safety-notice' }, icon('alert', { size: 16 }), h('span', { text: `YapOS couldn't DM Shizu${b.dm.failing_since ? ` since ${formatDate(b.dm.failing_since)}` : ''}: ${dmError(b.dm.error)}. The numbers are still here.` })));
  }
  if (view.summary && view.summary.ok === false && view.summary.error) {
    out.push(h('div', { class: 'notice notice-warning safety-notice' }, icon('alert', { size: 16 }), h('span', { text: `The last daily summary didn't send: ${view.summary.error}` })));
  }
  return out;
}

export function renderSafetyHelpers(ctx) {
  const { main, api } = ctx;
  ctx.setChrome({ variant: 'plain', section: 'safety-helpers', crumbs: [{ label: 'Servers', href: '/servers' }, state.safetyRole ? { label: 'Safety reports', href: '/safety' } : null, { label: 'Helper activity' }].filter(Boolean) });
  if (!state.safetyHelpers) {
    main.replaceChildren(h('div', { class: 'page page-narrow safety-page' }, noAccess()));
    return;
  }
  const asked = Number(new URLSearchParams(window.location.search).get('days'));
  let days = asked === 30 ? 30 : 7;
  const open = new Set();
  let view = null;
  const rangeBar = h('div', { class: 'segmented', attrs: { role: 'group', 'aria-label': 'Time range' } });
  const body = h('div', { class: 'page-body safety-helpers' });
  main.replaceChildren(h('div', { class: 'page safety-page' },
    pageHeader({
      title: 'Helper activity',
      description: 'How active each community helper is in the HQ server. YapOS only counts messages and voice minutes here. It never keeps what helpers say.',
      actions: h('div', { class: 'safety-head-actions' }, rangeBar, linkButton({ label: 'Safety reports', href: '/safety', icon: 'shield', size: 'sm' })),
    }),
    body));

  function drawRange() {
    replace(rangeBar, ...RANGES.map(([value, label]) => {
      const b = button({ label, size: 'sm', variant: days === value ? 'segment-active' : 'segment', onClick: () => {
        if (days === value) return;
        days = value;
        const url = new URL(window.location.href);
        if (days === 7) url.searchParams.delete('days');
        else url.searchParams.set('days', String(days));
        window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}`);
        drawRange();
        load();
      } });
      b.setAttribute('aria-pressed', days === value ? 'true' : 'false');
      return b;
    }));
  }

  async function remove(x, btn) {
    const ok = await confirmDialog({ title: `Stop watching ${x.name}?`, body: 'YapOS stops counting their activity. Numbers already counted stay until they age out.', confirmLabel: 'Stop watching' });
    if (!ok) return;
    setBusy(btn, true);
    try {
      await api.request('DELETE', `${HELPERS_API}/${encodeURIComponent(x.id)}`, { signal: ctx.signal });
      toast(`Stopped watching ${x.name}.`);
      load();
    } catch (err) {
      if (ctx.signal?.aborted) return;
      if (btn.isConnected) setBusy(btn, false);
      toast(message(err), { tone: 'danger', title: "Couldn't remove them" });
    }
  }

  const tableSlot = h('div');

  function drawTable() {
    replace(tableSlot, helpersTable(view, {
      open,
      onToggle: (x) => {
        if (open.has(x.id)) open.delete(x.id);
        else open.add(x.id);
        drawTable();
      },
      onRemove: remove,
    }));
  }

  function draw() {
    const totals = teamTotals(view);
    const notify = view.notify.map((p) => p.name || p.id).join(', ') || 'nobody';
    drawTable();
    replace(body,
      ...statusNotices(view),
      h('div', { class: 'stat-grid safety-stats' },
        statCard({ label: 'Helpers watched', value: formatNumber(totals.count), icon: 'users', hint: view.hq ? `In ${view.hq.name || 'the HQ server'}` : 'No HQ server yet' }),
        statCard({ label: `Messages, last ${view.days} days`, value: formatNumber(totals.messages), icon: 'message' }),
        statCard({ label: `Voice minutes, last ${view.days} days`, value: formatNumber(totals.voice), icon: 'volume' }),
        statCard({ label: 'Inactive', value: formatNumber(totals.inactive), icon: 'clock', tone: totals.inactive ? 'warning' : '', hint: `No activity for ${plural(view.inactiveDays, 'day')}` })),
      totals.top ? h('p', { class: 'safety-intro', text: `Most active over the last ${view.days} days: ${totals.top.name} with ${plural(totals.top.totals.messages, 'message')} and ${plural(totals.top.totals.voice, 'voice minute')}.` }) : null,
      card({ title: 'Community helpers', icon: 'users' }, addHelperForm(ctx, { onAdded: load }), tableSlot),
      card({ title: 'HQ and daily summary', icon: 'sliders' },
        settingsForm(ctx, view, { onSaved: load }),
        h('p', { class: 'field-help', text: `The daily summary DM goes to ${notify}. It covers the day before, in ${view.tz}.` })));
  }

  function load() {
    mountAsync(body, {
      signal: ctx.signal,
      skeleton: () => h('div', { class: 'stat-grid' }, h('div', { class: 'stat-card is-skeleton' }), h('div', { class: 'stat-card is-skeleton' })),
      load: ({ signal }) => guard(api.get(`${HELPERS_API}?days=${days}`, { signal })),
      render: (data) => {
        if (data?.denied) {
          replace(body, data.code === 'no_access' ? noAccess() : deniedView(data));
          return;
        }
        view = readHelpers(data);
        draw();
      },
    });
  }

  drawRange();
  load();
}

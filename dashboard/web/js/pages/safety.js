import { h, replace, nextId } from '../dom.js';
import { icon } from '../icons.js';
import { badge, button, card, confirmDialog, copyText, emptyState, errorState, linkButton, loadingRegion, pageHeader, setBusy, skeleton, switchControl, toast } from '../ui.js';
import { ApiError } from '../api.js';
import { formatDate, formatNumber, plural, relativeTime } from '../format.js';
import { tabBar, debounce } from '../kit.js';
import { state } from '../state.js';
import { mountAsync } from './common.js';

export const SAFETY_API = '/api/safety';
export const CATS = Object.freeze(['slur', 'sexual', 'custom']);
export const CAT_LABELS = Object.freeze({ slur: 'Slur', sexual: 'Sexual', custom: 'Custom' });
export const CAT_SECTIONS = Object.freeze({ slur: 'Slurs', sexual: 'Sexual', custom: 'Custom' });
export const CAT_TONES = Object.freeze({ slur: 'danger', sexual: 'warning', custom: 'accent' });
export const STATUSES = Object.freeze(['open', 'reviewed', 'false_positive', 'action_taken']);
export const STATUS_LABELS = Object.freeze({ open: 'Open', reviewed: 'Reviewed', false_positive: 'False positive', action_taken: 'Action taken', all: 'All' });
export const STATUS_TONES = Object.freeze({ open: 'caution', reviewed: 'success', false_positive: 'neutral', action_taken: 'accent' });
export const LEVELS = Object.freeze(['high', 'normal', 'low']);
export const LEVEL_LABELS = Object.freeze({ high: 'High', normal: 'Normal', low: 'Low' });
export const LEVEL_HELP = Object.freeze({ high: 'High: listed first in DMs', normal: 'Normal: DMed and shown here', low: 'Low: shown here only, never DMed' });
export const MODES = Object.freeze(['word', 'prefix', 'inside']);
export const MODE_LABELS = Object.freeze({ word: 'Whole word', prefix: 'Starts with', inside: 'Anywhere inside' });
export const KIND_LABELS = Object.freeze({ term: 'Word', phrase: 'Phrase', regex: 'Pattern' });
export const ROLE_LABELS = Object.freeze({ viewer: 'Viewer', reviewer: 'Reviewer', manager: 'Manager', lead: 'Community manager', owner: 'Owner' });
export const ROLE_HELP = Object.freeze({
  viewer: 'Can read flags and keywords.',
  reviewer: 'Can also mark flags reviewed, false positive or action taken, and leave notes.',
  manager: 'Can also change keywords and add or remove viewers and reviewers.',
});
export const DELETED_SINGLE = 'Deleted (by the author or a moderator)';
export const DELETED_BULK = 'Removed in a bulk delete';
export const SWEAR_NOTE = 'Swearing is allowed on YapOS and is never flagged. Add slurs, sexual terms and other things the safety team needs to see.';
export const KEYWORD_NOTE = 'YapOS cleans up messages before checking them: look-alike letters, 1337 speak (1 for i, 0 for o, 3 for e, @ for a, $ for s), stretched letters and s p a c e d or d.o.t.t.e.d letters all still match. Whole word keywords never fire inside longer words, so "loli" doesn\'t catch "lollipop". Use "unless" words for normal uses, like "dinner" for a food phrase.';
export const NO_ACCESS_TEXT = "You don't have access to this page.";
export const LOG_AREAS = Object.freeze(['flags', 'keywords', 'people', 'settings', 'helpers', 'log']);
const LOG_AREA_LABELS = Object.freeze({ flags: 'Flags', keywords: 'Keywords', people: 'People', settings: 'Settings', helpers: 'Helpers', log: 'Access log' });
const LINK_HOST = 'www.yapper.website';

const str = (v) => (typeof v === 'string' ? v : '');
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const atLeast = (role, min) => {
  const rank = { viewer: 1, reviewer: 2, manager: 3, lead: 4, owner: 5 };
  return (rank[role] || 0) >= (rank[min] || 99);
};

export function safeLink(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && u.hostname === LINK_HOST ? u.href : null;
  } catch {
    return null;
  }
}

function readLine(l) {
  if (!l || typeof l !== 'object') return null;
  return { name: str(l.author_name) || 'Someone', id: str(l.author_id), content: str(l.content), at: num(l.at) };
}

export function readFlag(f) {
  if (!f || typeof f !== 'object' || typeof f.id !== 'string') return null;
  const ctx = f.context && typeof f.context === 'object' ? f.context : {};
  const lines = (list) => (Array.isArray(list) ? list : []).map(readLine).filter(Boolean).slice(0, 3);
  const content = str(f.content);
  return {
    id: f.id,
    server: { id: str(f.server?.id), name: str(f.server?.name) || 'Unknown server' },
    channel: { id: str(f.channel?.id), name: str(f.channel?.name) || 'unknown-channel' },
    author: { id: str(f.author?.id), name: str(f.author?.name) || 'Unknown member' },
    content,
    edited: f.edited && typeof f.edited === 'object' ? { at: num(f.edited.at), content: typeof f.edited.content === 'string' ? f.edited.content : null } : null,
    files: (Array.isArray(f.files) ? f.files : []).filter((x) => typeof x === 'string'),
    matches: (Array.isArray(f.matches) ? f.matches : []).filter((m) => m && Number.isInteger(m.start) && Number.isInteger(m.end) && m.start >= 0 && m.end > m.start && m.end <= content.length),
    cat: CATS.includes(f.cat) ? f.cat : 'custom',
    level: LEVELS.includes(f.level) ? f.level : 'normal',
    context: { before: lines(ctx.before), after: lines(ctx.after) },
    repeats: Math.max(0, Math.floor(num(f.repeats))),
    deleted: f.deleted && typeof f.deleted === 'object' ? { at: num(f.deleted.at), how: f.deleted.how === 'bulk' ? 'bulk' : 'single' } : null,
    status: STATUSES.includes(f.status) ? f.status : 'open',
    review: f.review && typeof f.review === 'object' ? { name: str(f.review.name) || 'Staff', at: num(f.review.at) } : null,
    note: str(f.note),
    sentAt: num(f.sent_at) || num(f.created),
    created: num(f.created),
    link: safeLink(f.link),
  };
}

export function readFlags(data) {
  const d = data && typeof data === 'object' ? data : {};
  const counts = {};
  for (const s of STATUSES) counts[s] = Math.max(0, Math.floor(num(d.counts?.[s])));
  return {
    flags: (Array.isArray(d.flags) ? d.flags : []).map(readFlag).filter(Boolean),
    next: typeof d.next === 'string' && d.next ? d.next : null,
    counts,
    servers: (Array.isArray(d.servers) ? d.servers : []).filter((s) => s && typeof s.id === 'string').map((s) => ({ id: s.id, name: str(s.name) || s.id, count: Math.floor(num(s.count)) })),
    bot: d.bot && typeof d.bot === 'object' ? d.bot : null,
    canReview: d.can_review === true,
  };
}

export function flagsUrl(filter = {}, before = null) {
  const q = new URLSearchParams();
  q.set('status', filter.status || 'open');
  if (filter.cat) q.set('cat', filter.cat);
  if (filter.server) q.set('server', filter.server);
  if (filter.q) q.set('q', filter.q);
  if (before) q.set('before', before);
  return `${SAFETY_API}/flags?${q.toString()}`;
}

export function highlightSegments(text, matches) {
  const s = String(text ?? '');
  const spans = (Array.isArray(matches) ? matches : [])
    .filter((m) => m && Number.isInteger(m.start) && Number.isInteger(m.end) && m.start >= 0 && m.end > m.start && m.start < s.length)
    .map((m) => ({ start: m.start, end: Math.min(m.end, s.length), term: str(m.term) }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const merged = [];
  for (const sp of spans) {
    const last = merged[merged.length - 1];
    if (last && sp.start <= last.end) {
      last.end = Math.max(last.end, sp.end);
      if (sp.term && !last.terms.includes(sp.term)) last.terms.push(sp.term);
    } else merged.push({ start: sp.start, end: sp.end, terms: sp.term ? [sp.term] : [] });
  }
  const out = [];
  let at = 0;
  for (const m of merged) {
    if (m.start > at) out.push({ text: s.slice(at, m.start), hit: false });
    out.push({ text: s.slice(m.start, m.end), hit: true, terms: m.terms });
    at = m.end;
  }
  if (at < s.length) out.push({ text: s.slice(at), hit: false });
  return out;
}

export function markedText(text, matches, className = 'safety-text') {
  return h('p', { class: className }, ...highlightSegments(text, matches).map((p) => (p.hit
    ? h('mark', { class: 'safety-hit', title: p.terms.length ? `Matched: ${p.terms.join(', ')}` : 'Matched', text: p.text })
    : h('span', { text: p.text }))));
}

export function deletedLabel(deleted) {
  if (!deleted) return '';
  return deleted.how === 'bulk' ? DELETED_BULK : DELETED_SINGLE;
}

export function matchedTerms(flag) {
  return [...new Set(flag.matches.map((m) => str(m.term)).filter(Boolean))];
}

export function dmError(error) {
  return (str(error) || "Yapin' refused the DM").trim().replace(/[.\s]+$/, '');
}

export function botBanner(bot, now = Date.now()) {
  if (!bot || typeof bot !== 'object') return { tone: 'info', text: "YapOS hasn't checked in with this page yet. New flags show up a minute or so after YapOS connects." };
  const at = num(bot.at);
  const dm = bot.dm && typeof bot.dm === 'object' ? bot.dm : null;
  const parts = [];
  if (!at || now - at > 10 * 60000) {
    parts.push(`YapOS hasn't checked in for ${at ? relativeTime(at, now).replace(/ ago$/, '') : 'a while'}. It may be offline or restarting, so new flags can take longer to show up.`);
  }
  if (dm && dm.ok === false && (num(dm.failing_since) || str(dm.error))) {
    const since = num(dm.failing_since);
    parts.push(`YapOS couldn't DM Shizu${since ? ` since ${formatDate(since)}` : ''}: ${dmError(dm.error)}. Flags are still saved here.`);
  }
  if (parts.length) return { tone: 'warning', text: parts.join(' ') };
  return null;
}

export function readKeywords(data) {
  const d = data && typeof data === 'object' ? data : {};
  const keywords = (Array.isArray(d.keywords) ? d.keywords : []).filter((k) => k && typeof k.id === 'string' && typeof k.text === 'string').map((k) => ({
    id: k.id,
    cat: CATS.includes(k.cat) ? k.cat : 'custom',
    kind: KIND_LABELS[k.kind] ? k.kind : 'term',
    text: k.text,
    mode: MODES.includes(k.mode) ? k.mode : 'word',
    level: LEVELS.includes(k.level) ? k.level : 'normal',
    unless: (Array.isArray(k.unless) ? k.unless : []).filter((w) => typeof w === 'string'),
    plural: k.plural !== false,
    enabled: k.enabled !== false,
    seed: k.seed === true,
    by: str(k.added_name) || (k.seed ? 'YapOS' : 'Staff'),
    created: num(k.created),
  }));
  return {
    keywords,
    max: num(d.max) || 500,
    regexMax: num(d.regex_max) || 50,
    chars: num(d.chars) || 60,
    regexChars: num(d.regex_chars) || 120,
    canEdit: d.can_edit === true,
    canRegex: d.can_regex === true,
    canForce: d.can_force === true,
  };
}

export function matchKeywords(list, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return list;
  return list.filter((k) => k.text.toLowerCase().includes(q) || k.unless.some((w) => w.includes(q)));
}

export function keywordSummary(k) {
  const bits = [KIND_LABELS[k.kind]];
  if (k.kind === 'term') bits.push(MODE_LABELS[k.mode]);
  if (k.kind !== 'regex' && k.plural) bits.push('plurals too');
  bits.push(`${LEVEL_LABELS[k.level]} level`);
  return bits.join(' · ');
}

export function splitUnless(text) {
  return String(text || '').split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
}

export function readPeople(data) {
  const d = data && typeof data === 'object' ? data : {};
  const person = (p) => (p && typeof p === 'object' && typeof p.id === 'string' ? { id: p.id, name: str(p.name) || str(p.username) || '', avatar: str(p.avatar), role: str(p.role), by: str(p.added_name), created: num(p.created) } : null);
  return {
    owner: person(d.owner),
    lead: person(d.lead),
    people: (Array.isArray(d.people) ? d.people : []).map(person).filter(Boolean),
    admins: (Array.isArray(d.party_admins) ? d.party_admins : []).map(person).filter(Boolean),
    canManage: d.can_manage === true,
    canAddManagers: d.can_add_managers === true,
    max: num(d.max) || 100,
  };
}

const STATUS_WORDS = { open: 'open', reviewed: 'reviewed', false_positive: 'a false positive', action_taken: 'action taken' };

export function logSentence(e) {
  const d = e.detail && typeof e.detail === 'object' ? e.detail : {};
  const target = e.target ? String(e.target) : '';
  switch (e.action) {
    case 'flags_list': return 'opened the safety reports';
    case 'flag_view': return 'opened a flagged message';
    case 'flag_status': return `marked a flag as ${STATUS_WORDS[d.status] || 'changed'}`;
    case 'flag_note': return 'changed the note on a flag';
    case 'flag_bulk': return `marked ${plural(num(d.count), 'flag')} as ${STATUS_WORDS[d.status] || 'changed'}`;
    case 'keywords_view': return 'opened the keyword list';
    case 'keyword_add': return `added a ${CAT_LABELS[d.cat] ? CAT_LABELS[d.cat].toLowerCase() : ''} ${KIND_LABELS[d.kind] ? KIND_LABELS[d.kind].toLowerCase() : 'keyword'}${d.forced ? ' (allowed a swear anyway)' : ''}`.replace(/\s+/g, ' ');
    case 'keyword_edit': return d.enabled === false ? 'changed a keyword (turned off)' : 'changed a keyword';
    case 'keyword_remove': return `removed a ${d.seed ? 'built-in ' : ''}keyword`;
    case 'person_add': return `gave ${target} ${ROLE_LABELS[d.role] ? ROLE_LABELS[d.role].toLowerCase() : 'some'} access`;
    case 'person_role': return `changed ${target} to ${ROLE_LABELS[d.role] ? ROLE_LABELS[d.role].toLowerCase() : 'a new role'}`;
    case 'person_remove': return `removed ${target}'s access`;
    case 'settings_change': return `changed safety settings (${Object.keys(d).join(', ').replace(/_/g, ' ') || 'nothing'})`;
    case 'helpers_view': return 'opened helper activity';
    case 'helpers_settings': return `changed helper settings (${Object.keys(d).join(', ').replace(/_/g, ' ') || 'server name'})`;
    case 'helper_add': return `started watching helper ${target}${d.reviewer ? ' and let them review flags' : ''}`;
    case 'helper_reviewer': return `let helper ${target} review flags`;
    case 'helper_remove': return `stopped watching helper ${target}`;
    case 'log_view': return 'opened the access log';
    default: return String(e.action || 'did something').replace(/_/g, ' ');
  }
}

export function readLog(data) {
  const d = data && typeof data === 'object' ? data : {};
  return {
    entries: (Array.isArray(d.entries) ? d.entries : []).filter((e) => e && typeof e.id === 'string').map((e) => ({
      id: e.id,
      actor: { id: str(e.actor?.id), name: str(e.actor?.name) || 'Staff' },
      area: str(e.area),
      action: str(e.action),
      target: e.target ? String(e.target) : null,
      detail: e.detail && typeof e.detail === 'object' ? e.detail : null,
      created: num(e.created),
    })),
    next: typeof d.next === 'string' && d.next ? d.next : null,
  };
}

function timeEl(ts, className = 'safety-time') {
  if (!ts) return null;
  return h('time', { class: className, attrs: { datetime: new Date(ts).toISOString(), title: formatDate(ts) }, text: relativeTime(ts) });
}

function message(err, fallback = 'That did not work. Try again.') {
  return err instanceof ApiError ? err.message : fallback;
}

function selectField({ label, options, value, onChange, className = '' }) {
  const id = nextId('safety-select');
  const sel = h('select', { id, class: 'input select' }, ...options.map(([v, text]) => h('option', { value: v, text })));
  sel.value = value;
  for (const o of sel.childNodes) if (o.value === value) o.selected = true;
  sel.addEventListener('change', () => onChange(sel.value));
  return h('div', { class: ['safety-field', className] },
    h('label', { class: 'field-label', htmlFor: id, text: label }),
    h('div', { class: 'select-shell' }, sel, icon('chevron-down', { size: 14, className: 'select-caret' })));
}

function noAccess() {
  return emptyState({ icon: 'lock', title: NO_ACCESS_TEXT, body: 'This page is only for the YapOS safety team. If you should have access, ask the owner or Shizu to add you.' });
}

export async function guard(promise) {
  try {
    return await promise;
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) return { denied: true, code: str(err.data?.error), message: err.message };
    throw err;
  }
}

export function deniedView(d) {
  if (d.code === 'no_access') return noAccess();
  return emptyState({ icon: 'lock', title: "You can't open this part", body: d.message || NO_ACCESS_TEXT, compact: true });
}

function listSkeleton(label) {
  return loadingRegion(label, h('div', { class: 'safety-skeleton' },
    ...[0, 1, 2].map(() => h('div', { class: 'safety-flag is-skeleton' }, skeleton('skeleton-text skeleton-w-40'), skeleton('skeleton-text skeleton-w-90'), skeleton('skeleton-text skeleton-w-60')))));
}

function idChip(id, label) {
  if (!id) return null;
  const btn = h('button', { type: 'button', class: 'safety-id', title: `Copy ${label} id`, attrs: { 'aria-label': `Copy ${label} id ${id}` } }, h('code', { text: id }), icon('copy', { size: 12 }));
  btn.addEventListener('click', async () => {
    const ok = await copyText(id);
    toast(ok ? 'Id copied to your clipboard.' : "Couldn't copy the id. Select it and copy it yourself.", { tone: ok ? 'success' : 'danger' });
  });
  return btn;
}

function contextBlock(lines, label) {
  if (!lines.length) return null;
  return h('ol', { class: 'safety-context', attrs: { 'aria-label': label } },
    ...lines.map((l) => h('li', { class: 'safety-context-line' },
      h('span', { class: 'safety-context-who', text: `${l.name}:` }),
      h('span', { class: 'safety-context-text', text: ` ${l.content}` }))));
}

export function flagCard(flag, { canReview = false, selected = false, veiled = true, onSelect, onStatus, onNote } = {}) {
  const terms = matchedTerms(flag);
  const body = h('div', { class: ['safety-body', veiled ? 'is-veiled' : ''] },
    contextBlock(flag.context.before, 'Messages just before'),
    h('div', { class: 'safety-message' },
      h('span', { class: 'safety-message-who', text: flag.author.name }),
      markedText(flag.content, flag.matches)),
    contextBlock(flag.context.after, 'Messages just after'),
    terms.length ? h('p', { class: 'safety-matched', text: `Matched: ${terms.join(', ')}` }) : null);
  const veilBtn = button({ label: veiled ? 'Show' : 'Hide', icon: veiled ? 'eye' : 'eye-off', size: 'sm', variant: 'ghost', className: 'safety-veil-btn' });
  veilBtn.setAttribute('aria-pressed', veiled ? 'false' : 'true');
  veilBtn.addEventListener('click', () => {
    const now = body.classList.toggle('is-veiled');
    veilBtn.querySelector('.btn-label').textContent = now ? 'Show' : 'Hide';
    veilBtn.setAttribute('aria-pressed', now ? 'false' : 'true');
  });
  const badges = [];
  if (flag.deleted) badges.push(badge(deletedLabel(flag.deleted), 'neutral', 'trash'));
  let editedBox = null;
  let editedBtn = null;
  if (flag.edited) {
    badges.push(badge(flag.edited.content === null ? 'Flagged after an edit' : 'Edited', 'neutral', 'sliders'));
    if (flag.edited.content !== null) {
      editedBox = h('div', { class: 'safety-edited', hidden: true }, h('p', { class: 'field-help', text: `Edited ${relativeTime(flag.edited.at)} to:` }), h('p', { class: 'safety-text', text: flag.edited.content }));
      body.append(editedBox);
      editedBtn = button({ label: 'Show edited text', size: 'sm', variant: 'ghost', onClick: () => {
        editedBox.hidden = !editedBox.hidden;
        editedBtn.querySelector('.btn-label').textContent = editedBox.hidden ? 'Show edited text' : 'Hide edited text';
      } });
    }
  }
  if (flag.repeats > 0) badges.push(badge(`Repeated ${plural(flag.repeats, 'time')}`, 'caution', 'refresh'));
  if (flag.files.length) badges.push(badge(`${plural(flag.files.length, 'file')} attached (not checked)`, 'neutral', 'folder'));
  const check = canReview ? h('input', { type: 'checkbox', class: 'safety-check', checked: selected, attrs: { 'aria-label': `Select the flag from ${flag.author.name}` } }) : null;
  if (check) check.addEventListener('change', () => onSelect?.(flag, check.checked));
  const actions = [];
  if (canReview) {
    for (const s of ['reviewed', 'false_positive', 'action_taken']) {
      if (flag.status === s) continue;
      actions.push(button({ label: STATUS_LABELS[s], size: 'sm', variant: s === 'action_taken' ? 'primary' : 'secondary', icon: s === 'reviewed' ? 'check' : s === 'false_positive' ? 'x' : 'shield', onClick: (e) => onStatus?.(flag, s, e.currentTarget) }));
    }
    if (flag.status !== 'open') actions.push(button({ label: 'Reopen', size: 'sm', variant: 'ghost', icon: 'refresh', onClick: (e) => onStatus?.(flag, 'open', e.currentTarget) }));
    actions.push(button({ label: flag.note ? 'Edit note' : 'Add note', size: 'sm', variant: 'ghost', icon: 'message', onClick: () => onNote?.(flag) }));
  }
  if (flag.link) actions.push(h('a', { href: flag.link, class: 'btn btn-ghost btn-sm', target: '_blank', rel: 'noopener noreferrer' }, icon('external', { size: 14 }), h('span', { class: 'btn-label', text: "Open in Yapin'" })));
  if (editedBtn) actions.push(editedBtn);
  return h('article', { class: ['safety-flag', `is-${flag.cat}`, `is-${flag.status}`, flag.level === 'high' ? 'is-high' : ''], dataset: { id: flag.id }, attrs: { 'aria-label': `${CAT_LABELS[flag.cat]} flag from ${flag.author.name} in ${flag.server.name}` } },
    h('header', { class: 'safety-flag-head' },
      check,
      h('span', { class: 'safety-chips' },
        badge(CAT_LABELS[flag.cat], CAT_TONES[flag.cat], 'flag'),
        flag.level !== 'normal' ? badge(`${LEVEL_LABELS[flag.level]} level`, flag.level === 'high' ? 'danger' : 'neutral') : null,
        flag.status !== 'open' ? badge(STATUS_LABELS[flag.status], STATUS_TONES[flag.status]) : null),
      timeEl(flag.sentAt),
      veilBtn),
    h('div', { class: 'safety-where' },
      h('span', { class: 'safety-server', text: flag.server.name }),
      h('span', { class: 'safety-sep', text: ' > ', attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'safety-channel', text: `#${flag.channel.name}` })),
    h('div', { class: 'safety-who' },
      h('span', { class: 'safety-author', text: flag.author.name }),
      idChip(flag.author.id, 'member')),
    body,
    badges.length ? h('div', { class: 'safety-badges' }, ...badges) : null,
    flag.review || flag.note ? h('div', { class: 'safety-review' },
      flag.review ? h('span', { class: 'field-help', text: `${STATUS_LABELS[flag.status]} by ${flag.review.name} ${relativeTime(flag.review.at)}` }) : null,
      flag.note ? h('p', { class: 'safety-note', text: flag.note }) : null) : null,
    actions.length ? h('div', { class: 'safety-actions' }, ...actions) : null);
}

function noteEditor(flag, { onSave, onCancel }) {
  const id = nextId('safety-note');
  const area = h('textarea', { id, class: 'input textarea', rows: 3, maxLength: 500, value: flag.note || '', placeholder: 'What did you do or find?' });
  const save = button({ label: 'Save note', size: 'sm', variant: 'primary' });
  save.addEventListener('click', () => onSave(area.value, save));
  return h('div', { class: 'safety-note-edit' },
    h('label', { class: 'field-label', htmlFor: id, text: 'Note for the safety team' }),
    area,
    h('div', { class: 'safety-actions' }, save, button({ label: 'Cancel', size: 'sm', variant: 'ghost', onClick: onCancel })));
}

export function flagsPanel(ctx, { onCounts, onBot, focusId = null, onClearFocus } = {}) {
  const { api } = ctx;
  const filter = { status: 'open', cat: '', server: '', q: '' };
  let view = readFlags(null);
  let focus = null;
  let showAll = false;
  const selected = new Set();
  const notes = new Set();
  const tools = h('div', { class: 'safety-tools' });
  const bulk = h('div', { class: 'safety-bulk', hidden: true, attrs: { role: 'region', 'aria-label': 'Change selected flags' } });
  const focusSlot = h('div', { class: 'safety-focus' });
  const list = h('div', { class: 'safety-list', attrs: { 'aria-live': 'polite' } });
  const root = h('div', { class: 'safety-panel' }, tools, bulk, focusSlot, list);
  const search = h('input', { type: 'search', class: 'input', placeholder: 'Search text, names or a member id', autocomplete: 'off', spellcheck: false, attrs: { 'aria-label': 'Search flags' } });
  const runSearch = debounce(() => {
    filter.q = search.value.trim();
    reload();
  }, 400);
  search.addEventListener('input', runSearch);

  function drawTools() {
    const statusOptions = [...STATUSES.map((s) => [s, `${STATUS_LABELS[s]} (${formatNumber(view.counts[s] || 0)})`]), ['all', 'All']];
    const serverOptions = [['', 'Every server'], ...view.servers.map((s) => [s.id, `${s.name} (${formatNumber(s.count)})`])];
    if (filter.server && !serverOptions.some(([v]) => v === filter.server)) serverOptions.push([filter.server, filter.server]);
    const unveil = switchControl({ checked: showAll, label: 'Show message text without blur', onChange: (v) => {
      showAll = v;
      draw();
    } });
    replace(tools,
      selectField({ label: 'Status', options: statusOptions, value: filter.status, onChange: (v) => { filter.status = v; reload(); } }),
      selectField({ label: 'Category', options: [['', 'Every category'], ...CATS.map((c) => [c, CAT_SECTIONS[c]])], value: filter.cat, onChange: (v) => { filter.cat = v; reload(); } }),
      selectField({ label: 'Server', options: serverOptions, value: filter.server, onChange: (v) => { filter.server = v; reload(); } }),
      h('div', { class: 'safety-field safety-search' }, h('span', { class: 'field-label', text: 'Search', attrs: { 'aria-hidden': 'true' } }), search),
      h('label', { class: 'safety-unveil' }, unveil.el, h('span', { text: 'Show text' })));
  }

  function drawBulk() {
    const n = selected.size;
    bulk.hidden = !n || !view.canReview;
    if (bulk.hidden) {
      replace(bulk);
      return;
    }
    replace(bulk,
      h('span', { class: 'safety-bulk-count', text: `${plural(n, 'flag')} selected` }),
      ...['reviewed', 'false_positive', 'action_taken'].map((s) => button({ label: STATUS_LABELS[s], size: 'sm', variant: s === 'action_taken' ? 'primary' : 'secondary', onClick: (e) => setMany(s, e.currentTarget) })),
      button({ label: 'Clear', size: 'sm', variant: 'ghost', onClick: () => { selected.clear(); draw(); } }));
  }

  function cardFor(flag) {
    const el = flagCard(flag, {
      canReview: view.canReview,
      selected: selected.has(flag.id),
      veiled: !showAll,
      onSelect: (f, on) => {
        if (on) selected.add(f.id);
        else selected.delete(f.id);
        drawBulk();
      },
      onStatus: setStatus,
      onNote: (f) => {
        notes.add(f.id);
        draw();
      },
    });
    if (notes.has(flag.id)) {
      el.append(noteEditor(flag, {
        onSave: (text, btn) => saveNote(flag, text, btn),
        onCancel: () => {
          notes.delete(flag.id);
          draw();
        },
      }));
    }
    return el;
  }

  function drawFocus() {
    if (!focus) {
      replace(focusSlot);
      return;
    }
    replace(focusSlot,
      h('div', { class: 'safety-focus-head' },
        h('h3', { class: 'section-title', text: 'The flag you opened' }),
        button({ label: 'Show all flags', size: 'sm', variant: 'ghost', icon: 'x', onClick: () => {
          focus = null;
          onClearFocus?.();
          drawFocus();
        } })),
      cardFor(focus));
  }

  function draw() {
    drawTools();
    drawBulk();
    drawFocus();
    const flags = view.flags.filter((f) => !focus || f.id !== focus.id);
    if (!flags.length) {
      const filtered = filter.cat || filter.server || filter.q || filter.status !== 'open';
      replace(list, emptyState({
        icon: filtered ? 'search' : 'shield',
        title: filtered ? 'Nothing matches' : 'No open flags',
        body: filtered ? 'Try another status, category, server or search.' : 'Nice and quiet. New flags show up here within a minute or two of being sent.',
        compact: true,
      }));
      return;
    }
    replace(list,
      ...flags.map(cardFor),
      view.next ? h('div', { class: 'report-more' }, button({ label: 'Show older', icon: 'chevron-down', size: 'sm', onClick: (e) => more(e.currentTarget) })) : null);
  }

  function replaceFlag(next) {
    view.flags = view.flags.map((f) => (f.id === next.id ? next : f));
    if (focus && focus.id === next.id) focus = next;
  }

  function moveCounts(from, to, n = 1) {
    if (from === to) return;
    view.counts[from] = Math.max(0, (view.counts[from] || 0) - n);
    view.counts[to] = (view.counts[to] || 0) + n;
    onCounts?.(view.counts);
  }

  async function setStatus(flag, status, btn) {
    if (btn) setBusy(btn, true);
    try {
      const data = await api.patch(`${SAFETY_API}/flags/${encodeURIComponent(flag.id)}`, { status }, { signal: ctx.signal });
      const next = readFlag(data?.flag) || { ...flag, status };
      moveCounts(flag.status, next.status);
      replaceFlag(next);
      if (filter.status !== 'all' && next.status !== filter.status) {
        view.flags = view.flags.filter((f) => f.id !== next.id);
        selected.delete(next.id);
      }
      draw();
      toast(status === 'open' ? 'Flag reopened.' : `Marked ${STATUS_LABELS[status].toLowerCase()}.`);
    } catch (err) {
      if (ctx.signal?.aborted) return;
      if (btn?.isConnected) setBusy(btn, false);
      toast(message(err), { tone: 'danger', title: "Couldn't change that flag" });
    }
  }

  async function saveNote(flag, text, btn) {
    setBusy(btn, true, 'Saving');
    try {
      const data = await api.patch(`${SAFETY_API}/flags/${encodeURIComponent(flag.id)}`, { note: text.trim() ? text : null }, { signal: ctx.signal });
      replaceFlag(readFlag(data?.flag) || { ...flag, note: text.trim() });
      notes.delete(flag.id);
      draw();
      toast('Note saved.');
    } catch (err) {
      if (ctx.signal?.aborted) return;
      if (btn.isConnected) setBusy(btn, false);
      toast(message(err), { tone: 'danger', title: "Couldn't save the note" });
    }
  }

  async function setMany(status, btn) {
    const ids = [...selected].slice(0, 100);
    if (!ids.length) return;
    setBusy(btn, true, 'Saving');
    try {
      await api.post(`${SAFETY_API}/flags/bulk`, { ids, status }, { signal: ctx.signal });
      selected.clear();
      toast(`Marked ${plural(ids.length, 'flag')} ${STATUS_LABELS[status].toLowerCase()}.`);
      reload();
    } catch (err) {
      if (ctx.signal?.aborted) return;
      if (btn.isConnected) setBusy(btn, false);
      toast(message(err), { tone: 'danger', title: "Couldn't change those flags" });
    }
  }

  function more(btn) {
    if (!view.next) return;
    setBusy(btn, true, 'Loading');
    api.get(flagsUrl(filter, view.next), { signal: ctx.signal }).then((data) => {
      const next = readFlags(data);
      view = { ...view, flags: view.flags.concat(next.flags), next: next.next };
      draw();
    }).catch((err) => {
      if (ctx.signal?.aborted) return;
      if (btn.isConnected) setBusy(btn, false);
      toast(message(err), { tone: 'danger', title: "Couldn't load more" });
    });
  }

  function reload() {
    selected.clear();
    drawTools();
    drawBulk();
    mountAsync(list, {
      signal: ctx.signal,
      skeleton: () => listSkeleton('Loading flags'),
      load: ({ signal }) => guard(api.get(flagsUrl(filter), { signal })),
      render: (data) => {
        if (data?.denied) {
          replace(tools);
          replace(list, deniedView(data));
          return;
        }
        view = readFlags(data);
        onCounts?.(view.counts);
        onBot?.(view.bot);
        draw();
      },
    });
  }

  if (focusId) {
    api.get(`${SAFETY_API}/flags/${encodeURIComponent(focusId)}`, { signal: ctx.signal }).then((data) => {
      focus = readFlag(data?.flag);
      if (focus && data?.can_review === true) view.canReview = true;
      draw();
    }).catch((err) => {
      if (ctx.signal?.aborted) return;
      toast(message(err, "That flag couldn't be opened."), { tone: 'danger', title: "Couldn't open that flag" });
    });
  }
  drawTools();
  reload();
  return { el: root, reload };
}

export function keywordForm({ canRegex = false, chars = 60, regexChars = 120, onSubmit, onCancel } = {}) {
  let editing = null;
  const ids = { cat: nextId('kw-cat'), kind: nextId('kw-kind'), text: nextId('kw-text'), mode: nextId('kw-mode'), level: nextId('kw-level'), unless: nextId('kw-unless'), err: nextId('kw-err') };
  const mk = (id, options, value) => {
    const sel = h('select', { id, class: 'input select' }, ...options.map(([v, text]) => h('option', { value: v, text })));
    sel.value = value;
    return sel;
  };
  const cat = mk(ids.cat, CATS.map((c) => [c, CAT_SECTIONS[c]]), 'custom');
  const kinds = [['term', 'Word'], ['phrase', 'Phrase (2 to 4 words)'], ...(canRegex ? [['regex', 'Pattern (owner only)']] : [])];
  const kind = mk(ids.kind, kinds, 'term');
  const text = h('input', { type: 'text', id: ids.text, class: 'input', maxLength: chars, autocomplete: 'off', spellcheck: false, placeholder: 'A word or short phrase', attrs: { 'aria-describedby': ids.err } });
  const mode = mk(ids.mode, MODES.map((m) => [m, MODE_LABELS[m]]), 'word');
  const level = mk(ids.level, LEVELS.map((l) => [l, LEVEL_HELP[l]]), 'normal');
  const unless = h('input', { type: 'text', id: ids.unless, class: 'input', autocomplete: 'off', spellcheck: false, placeholder: 'dinner, lunch, order' });
  const pluralBox = h('input', { type: 'checkbox', checked: true });
  const errorEl = h('p', { class: 'field-error', id: ids.err, attrs: { role: 'alert' } });
  const submit = button({ label: 'Add keyword', icon: 'plus', variant: 'primary', type: 'submit' });
  const cancel = button({ label: 'Cancel', size: 'sm', variant: 'ghost', onClick: () => { reset(); onCancel?.(); } });
  const forceBtn = button({ label: 'Allow this swear anyway', size: 'sm', variant: 'danger' });
  cancel.hidden = true;
  forceBtn.hidden = true;
  const field = (id, label, control, help = '') => h('div', { class: 'safety-field' }, h('label', { class: 'field-label', htmlFor: id, text: label }), control, help ? h('p', { class: 'field-help', text: help }) : null);
  const shell = (sel) => h('div', { class: 'select-shell' }, sel, icon('chevron-down', { size: 14, className: 'select-caret' }));
  const modeField = field(ids.mode, 'Match', shell(mode));
  const pluralRow = h('label', { class: 'safety-check-row' }, pluralBox, h('span', { text: 'Also catch plurals (s, es)' }));
  const form = h('form', { class: 'safety-kw-form', attrs: { novalidate: true } },
    h('div', { class: 'safety-kw-grid' },
      field(ids.cat, 'Category', shell(cat)),
      field(ids.kind, 'Type', shell(kind)),
      h('div', { class: 'safety-field safety-kw-input' }, h('label', { class: 'field-label', htmlFor: ids.text, text: 'Keyword' }), text),
      modeField,
      field(ids.level, 'Level', shell(level)),
      field(ids.unless, 'Unless the message also has', unless, 'Comma separated. If any of these words are in the message, this keyword is skipped.')),
    pluralRow,
    errorEl,
    h('div', { class: 'safety-actions' }, submit, forceBtn, cancel),
    h('p', { class: 'field-help', text: SWEAR_NOTE }));

  function sync() {
    const isRegex = kind.value === 'regex';
    modeField.hidden = kind.value !== 'term';
    pluralRow.hidden = isRegex;
    text.maxLength = isRegex ? regexChars : chars;
    text.placeholder = isRegex ? 'Like n[o0]pe+' : kind.value === 'phrase' ? 'Two to four words' : 'A single word';
  }
  kind.addEventListener('change', sync);
  text.addEventListener('input', () => setError(''));

  function setError(msg, canForce = false) {
    errorEl.textContent = msg || '';
    text.classList.toggle('is-invalid', Boolean(msg));
    forceBtn.hidden = !canForce;
  }

  function values() {
    return {
      cat: cat.value,
      kind: kind.value,
      text: text.value.trim(),
      mode: kind.value === 'term' ? mode.value : 'word',
      level: level.value,
      unless: splitUnless(unless.value),
      plural: pluralBox.checked === true,
    };
  }

  function reset() {
    editing = null;
    cat.value = 'custom';
    kind.value = 'term';
    kind.disabled = false;
    text.value = '';
    mode.value = 'word';
    level.value = 'normal';
    unless.value = '';
    pluralBox.checked = true;
    submit.querySelector('.btn-label').textContent = 'Add keyword';
    cancel.hidden = true;
    setError('');
    sync();
  }

  function edit(k) {
    editing = k;
    cat.value = k.cat;
    kind.value = k.kind;
    kind.disabled = k.kind === 'regex';
    text.value = k.text;
    mode.value = k.mode;
    level.value = k.level;
    unless.value = k.unless.join(', ');
    pluralBox.checked = k.plural;
    submit.querySelector('.btn-label').textContent = 'Save keyword';
    cancel.hidden = false;
    setError('');
    sync();
    text.focus();
  }

  async function send(force) {
    const v = values();
    if (!v.text) {
      setError('Type the keyword first.');
      text.focus();
      return;
    }
    setBusy(submit, true, 'Saving');
    try {
      await onSubmit({ ...v, ...(force ? { force: true } : {}) }, editing);
      reset();
    } catch (err) {
      const data = err instanceof ApiError ? err.data : null;
      setError(message(err), Boolean(data && data.error === 'is_swear' && data.can_force === true));
    } finally {
      if (submit.isConnected) setBusy(submit, false);
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    send(false);
  });
  forceBtn.addEventListener('click', () => send(true));
  sync();
  return { el: form, edit, reset, get editing() { return editing; } };
}

function keywordTester(ctx) {
  const id = nextId('kw-test');
  const area = h('textarea', { id, class: 'input textarea', rows: 3, maxLength: 4000, placeholder: 'Paste a message to see what YapOS would flag' });
  const out = h('div', { class: 'safety-test-out', attrs: { 'aria-live': 'polite' } });
  const run = button({ label: 'Test', icon: 'search', size: 'sm', variant: 'primary' });
  run.addEventListener('click', async () => {
    const text = area.value;
    if (!text.trim()) {
      replace(out, h('p', { class: 'field-help', text: 'Type or paste a message first.' }));
      return;
    }
    setBusy(run, true, 'Testing');
    try {
      const data = await ctx.api.post(`${SAFETY_API}/keywords/test`, { text }, { signal: ctx.signal });
      const matches = Array.isArray(data?.matches) ? data.matches : [];
      replace(out,
        markedText(text, matches, 'safety-text safety-test-text'),
        h('p', { class: ['field-help', matches.length ? 'is-bad' : ''], text: matches.length
          ? `Would be flagged: ${matches.map((m) => `${str(m.term)} (${CAT_LABELS[m.cat] || 'Custom'})`).join(', ')}.`
          : 'Nothing in that message would be flagged.' }));
    } catch (err) {
      if (ctx.signal?.aborted) return;
      replace(out, h('p', { class: 'field-error', text: message(err) }));
    } finally {
      if (run.isConnected) setBusy(run, false);
    }
  });
  return h('div', { class: 'safety-tester' },
    h('label', { class: 'field-label', htmlFor: id, text: 'Test a message' }),
    area,
    h('div', { class: 'safety-actions' }, run),
    out);
}

export function keywordsPanel(ctx) {
  const { api } = ctx;
  let view = readKeywords(null);
  let query = '';
  let reveal = false;
  let form = null;
  const formSlot = h('div', { class: 'safety-kw-add' });
  const testSlot = h('div');
  const listSlot = h('div', { class: 'safety-kw-lists' });
  const search = h('input', { type: 'search', class: 'input', placeholder: 'Search keywords', autocomplete: 'off', spellcheck: false, attrs: { 'aria-label': 'Search keywords' } });
  search.addEventListener('input', () => {
    query = search.value;
    drawLists();
  });
  const revealSwitch = switchControl({ checked: false, label: 'Show keywords without blur', onChange: (v) => {
    reveal = v;
    drawLists();
  } });
  const root = h('div', { class: 'safety-panel' },
    h('p', { class: 'safety-intro', text: KEYWORD_NOTE }),
    formSlot,
    testSlot,
    h('div', { class: 'safety-tools' }, h('div', { class: 'safety-field safety-search' }, search), h('label', { class: 'safety-unveil' }, revealSwitch.el, h('span', { text: 'Show words' }))),
    listSlot);

  async function submit(values, editing) {
    const data = editing
      ? await api.patch(`${SAFETY_API}/keywords/${encodeURIComponent(editing.id)}`, values, { signal: ctx.signal })
      : await api.post(`${SAFETY_API}/keywords`, values, { signal: ctx.signal });
    view = readKeywords(data);
    drawLists();
    toast(editing ? 'Keyword saved.' : 'Keyword added. YapOS picks it up within a few minutes.');
  }

  async function toggle(k, on, sw) {
    sw.setDisabled(true);
    try {
      view = readKeywords(await api.patch(`${SAFETY_API}/keywords/${encodeURIComponent(k.id)}`, { enabled: on }, { signal: ctx.signal }));
      drawLists();
    } catch (err) {
      if (ctx.signal?.aborted) return;
      sw.set(!on);
      sw.setDisabled(false);
      toast(message(err), { tone: 'danger', title: "Couldn't change that keyword" });
    }
  }

  async function remove(k, btn) {
    const ok = await confirmDialog({ title: 'Remove this keyword?', body: k.seed ? 'This is one of the built-in keywords. Once removed it stays removed, and YapOS stops flagging it within a few minutes.' : 'YapOS stops flagging it within a few minutes. Flags it already made stay on this page.', confirmLabel: 'Remove' });
    if (!ok) return;
    setBusy(btn, true);
    try {
      view = readKeywords(await api.request('DELETE', `${SAFETY_API}/keywords/${encodeURIComponent(k.id)}`, { signal: ctx.signal }));
      drawLists();
      toast('Keyword removed.');
    } catch (err) {
      if (ctx.signal?.aborted) return;
      if (btn.isConnected) setBusy(btn, false);
      toast(message(err), { tone: 'danger', title: "Couldn't remove that keyword" });
    }
  }

  function row(k) {
    const editable = view.canEdit && (k.kind !== 'regex' || view.canRegex);
    const sw = editable ? switchControl({ checked: k.enabled, label: `Check messages for ${k.kind === 'regex' ? 'this pattern' : 'this keyword'}`, onChange: (on, api2) => toggle(k, on, api2) }) : null;
    return h('li', { class: ['party-row', 'safety-kw-row', k.enabled ? '' : 'is-off'], dataset: { id: k.id } },
      h('span', { class: 'party-row-main' },
        h('span', { class: ['party-row-title', 'safety-kw-text', reveal ? '' : 'is-veiled'] }, k.kind === 'regex' ? h('code', { text: k.text }) : h('span', { text: k.text })),
        h('span', { class: 'party-row-sub', text: `${keywordSummary(k)}${k.enabled ? '' : ' · off'}` }),
        k.unless.length ? h('span', { class: ['party-row-sub', 'safety-unless', reveal ? '' : 'is-veiled'], text: `Unless: ${k.unless.join(', ')}` }) : null,
        h('span', { class: 'party-row-sub', text: `Added by ${k.by}${k.created ? ` ${relativeTime(k.created)}` : ''}` })),
      h('span', { class: 'party-row-end' },
        sw ? sw.el : (k.enabled ? null : badge('Off')),
        editable ? button({ label: 'Edit', size: 'sm', variant: 'ghost', ariaLabel: `Edit ${k.kind === 'regex' ? 'pattern' : 'keyword'}`, onClick: () => form?.edit(k) }) : null,
        editable ? button({ label: 'Remove', icon: 'trash', size: 'sm', variant: 'ghost', ariaLabel: `Remove ${k.kind === 'regex' ? 'pattern' : 'keyword'}`, onClick: (e) => remove(k, e.currentTarget) }) : null));
  }

  function section(title, items, emptyText) {
    return h('section', { class: 'safety-kw-section' },
      h('h3', { class: 'section-title' }, h('span', { text: title }), h('span', { class: 'party-count', text: formatNumber(items.length) })),
      items.length ? h('ul', { class: 'party-list' }, ...items.map(row)) : h('p', { class: 'field-help', text: emptyText }));
  }

  function drawLists() {
    const shown = matchKeywords(view.keywords, query);
    const plain = shown.filter((k) => k.kind !== 'regex');
    const patterns = shown.filter((k) => k.kind === 'regex');
    const filtered = Boolean(query.trim());
    replace(listSlot,
      ...CATS.map((c) => section(CAT_SECTIONS[c], plain.filter((k) => k.cat === c), filtered ? 'Nothing matches.' : c === 'custom' ? 'No custom keywords yet. Add one above.' : 'None yet.')),
      view.canRegex || patterns.length ? section('Patterns', patterns, view.canRegex ? 'No patterns yet. Patterns are regular expressions, only for the owner, and are checked for being too slow or too broad before they save.' : 'None.') : null,
      h('p', { class: 'field-help', text: `${formatNumber(view.keywords.filter((k) => k.kind !== 'regex').length)} of ${formatNumber(view.max)} keywords used.` }));
  }

  mountAsync(listSlot, {
    signal: ctx.signal,
    skeleton: () => listSkeleton('Loading keywords'),
    load: ({ signal }) => guard(api.get(`${SAFETY_API}/keywords`, { signal })),
    render: (data) => {
      if (data?.denied) {
        replace(listSlot, deniedView(data));
        return;
      }
      view = readKeywords(data);
      if (view.canEdit) {
        form = keywordForm({ canRegex: view.canRegex, chars: view.chars, regexChars: view.regexChars, onSubmit: submit });
        replace(formSlot, card({ title: 'Add a keyword', icon: 'plus' }, form.el));
        replace(testSlot, card({ title: 'Try it out', icon: 'search' }, keywordTester(ctx)));
      } else {
        replace(formSlot, h('p', { class: 'field-help', text: 'Only safety managers, Shizu and the owner can change keywords.' }));
      }
      drawLists();
    },
  });
  return { el: root };
}

export function peoplePanel(ctx) {
  const { api } = ctx;
  let view = readPeople(null);
  const body = h('div', { class: 'safety-panel' });

  function personRow(p, { role = '', end = null } = {}) {
    return h('li', { class: 'party-row safety-person', dataset: { id: p.id } },
      h('span', { class: 'party-row-main' },
        h('span', { class: 'party-row-title', text: p.name || 'Unknown user' }),
        h('span', { class: 'party-row-sub' }, role ? h('span', { text: `${role} · ` }) : null, h('code', { class: 'party-row-id', text: p.id }))),
      end ? h('span', { class: 'party-row-end' }, end) : null);
  }

  async function change(method, path, payload, btn, done) {
    if (btn) setBusy(btn, true);
    try {
      view = readPeople(await api.request(method, path, { body: payload, signal: ctx.signal }));
      draw();
      if (done) toast(done);
    } catch (err) {
      if (ctx.signal?.aborted) return;
      if (btn?.isConnected) setBusy(btn, false);
      toast(message(err), { tone: 'danger', title: "Couldn't change access" });
    }
  }

  function addForm() {
    const id = nextId('safety-person');
    const input = h('input', { type: 'text', id, class: 'input input-mono', autocomplete: 'off', spellcheck: false, placeholder: '1a2b3c4d-1a2b-1a2b-1a2b-1a2b3c4d5e6f' });
    const roles = view.canAddManagers ? ['viewer', 'reviewer', 'manager'] : ['viewer', 'reviewer'];
    const roleSel = h('select', { class: 'input select', attrs: { 'aria-label': 'Access level' } }, ...roles.map((r) => h('option', { value: r, text: ROLE_LABELS[r] })));
    roleSel.value = 'reviewer';
    const submit = button({ label: 'Add', icon: 'plus', variant: 'primary', type: 'submit' });
    const form = h('form', { class: 'party-add', attrs: { novalidate: true } },
      h('label', { class: 'field-label', htmlFor: id, text: 'Give someone access by their Yapin\' user id' }),
      h('div', { class: 'inline-form' }, input, h('div', { class: 'select-shell' }, roleSel, icon('chevron-down', { size: 14, className: 'select-caret' })), submit),
      h('ul', { class: 'safety-role-help' }, ...roles.map((r) => h('li', null, h('strong', { text: `${ROLE_LABELS[r]}: ` }), h('span', { text: ROLE_HELP[r] })))));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const value = input.value.trim();
      if (!value) {
        toast('Paste a user id first.', { tone: 'danger' });
        return;
      }
      change('POST', `${SAFETY_API}/people`, { user_id: value, role: roleSel.value }, submit, 'Access updated.');
    });
    return form;
  }

  function draw() {
    const fixed = [view.owner ? personRow(view.owner, { role: 'Owner' }) : null, view.lead ? personRow(view.lead, { role: 'Community manager (Shizu)' }) : null].filter(Boolean);
    const editable = (p) => view.canManage && (p.role !== 'manager' || view.canAddManagers);
    replace(body,
      card({ title: 'Always have access', icon: 'crown' }, h('ul', { class: 'party-list' }, ...fixed), h('p', { class: 'field-help', text: 'The owner and Shizu can see everything, including helper activity, settings and the access log.' })),
      card({ title: 'Added people', icon: 'users' },
        view.canManage ? addForm() : null,
        view.people.length
          ? h('ul', { class: 'party-list' }, ...view.people.map((p) => personRow(p, {
            role: ROLE_LABELS[p.role] || 'Viewer',
            end: editable(p) ? button({ label: 'Remove', icon: 'x', size: 'sm', ariaLabel: `Remove ${p.name || p.id}`, onClick: async (e) => {
              const btn = e.currentTarget;
              const ok = await confirmDialog({ title: 'Remove their access?', body: `${p.name || 'They'} won't be able to open the safety reports any more.`, confirmLabel: 'Remove' });
              if (ok) change('DELETE', `${SAFETY_API}/people/${encodeURIComponent(p.id)}`, undefined, btn, 'Access removed.');
            } }) : null,
          })))
          : emptyState({ icon: 'users', title: 'Nobody added yet', body: 'Add community helpers or other trusted people so they can read or review flags.', compact: true })),
      card({ title: 'Party admins (automatic reviewers)', icon: 'shield' },
        h('p', { class: 'field-help', text: 'Everyone on the YapOS team (Party admins) can review flags automatically. Change this list on the Party admins page.' }),
        view.admins.length ? h('ul', { class: 'party-list' }, ...view.admins.map((p) => personRow(p, { role: 'Reviewer' }))) : h('p', { class: 'field-help', text: 'No Party admins yet.' })));
  }

  mountAsync(body, {
    signal: ctx.signal,
    skeleton: () => listSkeleton('Loading people'),
    load: ({ signal }) => guard(api.get(`${SAFETY_API}/people`, { signal })),
    render: (data) => {
      if (data?.denied) {
        replace(body, deniedView(data));
        return;
      }
      view = readPeople(data);
      draw();
    },
  });
  return { el: body };
}

export function settingsPanel(ctx, { bot = () => null, onBot = null } = {}) {
  const { api } = ctx;
  const body = h('div', { class: 'safety-panel' });

  function numberField(label, value, min, max, help) {
    const id = nextId('safety-num');
    const input = h('input', { type: 'number', id, class: 'input input-number', min, max, step: 1, value: String(value) });
    return { input, el: h('div', { class: 'safety-field' }, h('label', { class: 'field-label', htmlFor: id, text: label }), input, h('p', { class: 'field-help', text: help })) };
  }

  function statusCard(b) {
    if (!b) return card({ title: 'YapOS connection', icon: 'signal' }, h('p', { class: 'field-help', text: "YapOS hasn't checked in yet." }));
    const dm = b.dm && typeof b.dm === 'object' ? b.dm : null;
    const rows = [
      ['Last check in', b.at ? `${relativeTime(b.at)} (${formatDate(b.at)})` : 'Never'],
      ['Version', str(b.version) || 'Unknown'],
      ['Servers watched', formatNumber(num(b.servers))],
      ['Flags waiting to upload', formatNumber(num(b.outbox))],
      ['Flags dropped (too many at once)', formatNumber(num(b.dropped) + num(b.overflow))],
      ['DMs to Shizu', dm ? (dm.ok === false ? `Not working${dm.error ? `: ${dm.error}` : ''}` : 'Working') : 'Unknown'],
    ];
    return card({ title: 'YapOS connection', icon: 'signal' }, h('dl', { class: 'kv' }, ...rows.map(([k, v]) => h('div', { class: 'kv-row' }, h('dt', { class: 'kv-key', text: k }), h('dd', { class: 'kv-value', text: v })))));
  }

  function draw(data) {
    const s = data?.settings || {};
    const canEdit = data?.can_edit === true;
    const canNotify = data?.can_notify === true;
    const retention = numberField('Keep flags for (days)', num(s.retention_days) || 90, 7, 365, 'Older flags are deleted for good. 7 to 365 days.');
    const digest = numberField('Wait before sending a DM (minutes)', num(s.digest_minutes) || 5, 1, 60, 'New flags are bundled into one DM after this wait, so a burst becomes one message.');
    const perHour = numberField('Most DMs per hour', num(s.dm_per_hour) || 6, 1, 30, 'Extra flags wait for the next DM. Everything is always on this page.');
    let notify = Array.isArray(s.notify) ? s.notify.filter((x) => typeof x === 'string') : [];
    const people = new Map((Array.isArray(data?.notify_people) ? data.notify_people : []).map((p) => [p.id, str(p.name)]));
    const notifyList = h('ul', { class: 'chip-list safety-notify' });
    const notifyInput = h('input', { type: 'text', class: 'input input-mono', placeholder: 'User id to add', autocomplete: 'off', spellcheck: false, attrs: { 'aria-label': 'User id to DM' } });
    function drawNotify() {
      replace(notifyList, ...notify.map((id) => h('li', { class: 'chip' },
        h('span', { class: 'chip-text', text: people.get(id) || id }),
        canNotify ? h('button', { type: 'button', class: 'chip-remove', attrs: { 'aria-label': `Stop DMing ${people.get(id) || id}` }, on: { click: () => { notify = notify.filter((x) => x !== id); drawNotify(); } } }, icon('x', { size: 12 })) : null)));
      if (!notify.length) notifyList.append(h('li', { class: 'field-help', text: 'Nobody. Flags are only shown on this page.' }));
    }
    drawNotify();
    for (const f of [retention, digest, perHour]) f.input.disabled = !canEdit;
    const save = button({ label: 'Save settings', variant: 'primary', icon: 'check', type: 'submit' });
    save.hidden = !canEdit;
    const form = h('form', { class: 'safety-settings', attrs: { novalidate: true } },
      h('div', { class: 'safety-kw-grid' }, retention.el, digest.el, perHour.el),
      h('div', { class: 'safety-field' },
        h('span', { class: 'field-label', text: 'Who gets flag DMs' }),
        notifyList,
        canNotify ? h('div', { class: 'inline-form' }, notifyInput, button({ label: 'Add', size: 'sm', icon: 'plus', onClick: () => {
          const v = notifyInput.value.trim().toLowerCase();
          if (!v || notify.includes(v)) return;
          notify = [...notify, v].slice(0, 5);
          notifyInput.value = '';
          drawNotify();
        } })) : null,
        h('p', { class: 'field-help', text: canNotify ? 'Up to 5 people. Only the owner can change this list.' : 'Only the owner can change who gets DMs. By default only Shizu does.' })),
      save);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = { retention_days: Math.floor(Number(retention.input.value)), digest_minutes: Math.floor(Number(digest.input.value)), dm_per_hour: Math.floor(Number(perHour.input.value)) };
      if (canNotify) payload.notify = notify;
      setBusy(save, true, 'Saving');
      try {
        const next = await api.patch(`${SAFETY_API}/settings`, payload, { signal: ctx.signal });
        toast('Settings saved.');
        draw(next);
      } catch (err) {
        if (ctx.signal?.aborted) return;
        if (save.isConnected) setBusy(save, false);
        toast(message(err), { tone: 'danger', title: "Couldn't save the settings" });
      }
    });
    replace(body,
      card({ title: 'Flags and DMs', icon: 'sliders' }, form),
      statusCard(data?.bot && typeof data.bot === 'object' ? data.bot : bot()));
    if (data?.bot && typeof data.bot === 'object') onBot?.(data.bot);
  }

  mountAsync(body, {
    signal: ctx.signal,
    skeleton: () => listSkeleton('Loading settings'),
    load: ({ signal }) => guard(api.get(`${SAFETY_API}/settings`, { signal })),
    render: (data) => {
      if (data?.denied) replace(body, deniedView(data));
      else draw(data);
    },
  });
  return { el: body };
}

export function logPanel(ctx) {
  const { api } = ctx;
  let area = '';
  let view = readLog(null);
  const tools = h('div', { class: 'safety-tools' });
  const list = h('div', { class: 'safety-list' });
  const url = (before) => {
    const q = new URLSearchParams();
    if (area) q.set('area', area);
    if (before) q.set('before', before);
    const s = q.toString();
    return `${SAFETY_API}/log${s ? `?${s}` : ''}`;
  };

  function row(e) {
    return h('li', { class: 'party-row safety-log-row', dataset: { id: e.id } },
      h('span', { class: 'party-row-main' },
        h('span', { class: 'party-row-title' }, h('strong', { text: e.actor.name }), h('span', { text: ` ${logSentence(e)}` })),
        h('span', { class: 'party-row-sub' }, timeEl(e.created, 'report-time'), h('span', { text: ` · ${LOG_AREA_LABELS[e.area] || e.area}` }))));
  }

  function draw() {
    if (!view.entries.length) {
      replace(list, emptyState({ icon: 'list', title: 'Nothing logged yet', body: 'Every view and change on the safety pages is logged here.', compact: true }));
      return;
    }
    replace(list,
      h('ul', { class: 'party-list' }, ...view.entries.map(row)),
      view.next ? h('div', { class: 'report-more' }, button({ label: 'Show older', icon: 'chevron-down', size: 'sm', onClick: (ev) => {
        const btn = ev.currentTarget;
        setBusy(btn, true, 'Loading');
        api.get(url(view.next), { signal: ctx.signal }).then((data) => {
          const next = readLog(data);
          view = { entries: view.entries.concat(next.entries), next: next.next };
          draw();
        }).catch((err) => {
          if (ctx.signal?.aborted) return;
          if (btn.isConnected) setBusy(btn, false);
          toast(message(err), { tone: 'danger', title: "Couldn't load more" });
        });
      } })) : null);
  }

  function reload() {
    mountAsync(list, {
      signal: ctx.signal,
      skeleton: () => listSkeleton('Loading the access log'),
      load: ({ signal }) => guard(api.get(url(), { signal })),
      render: (data) => {
        if (data?.denied) {
          replace(list, deniedView(data));
          return;
        }
        view = readLog(data);
        draw();
      },
    });
  }

  replace(tools, selectField({ label: 'Area', options: [['', 'Everything'], ...LOG_AREAS.map((a) => [a, LOG_AREA_LABELS[a]])], value: '', onChange: (v) => { area = v; reload(); } }));
  reload();
  return { el: h('div', { class: 'safety-panel' }, h('p', { class: 'safety-intro', text: 'Who opened or changed anything on the safety pages, newest first. Kept for a year. Flagged message text is never copied into this log.' }), tools, list) };
}

export function safetyTabs(role) {
  const tabs = [
    { id: 'flags', label: 'Flags', icon: 'flag' },
    { id: 'keywords', label: 'Keywords', icon: 'tag' },
    { id: 'people', label: 'People', icon: 'users' },
  ];
  if (atLeast(role, 'manager')) tabs.push({ id: 'settings', label: 'Settings', icon: 'sliders' });
  if (atLeast(role, 'lead')) tabs.push({ id: 'log', label: 'Access log', icon: 'list' });
  return tabs;
}

export function renderSafety(ctx) {
  const { main } = ctx;
  ctx.setChrome({ variant: 'plain', section: 'safety', crumbs: [{ label: 'Servers', href: '/servers' }, { label: 'Safety reports' }] });
  const role = state.safetyRole;
  if (!role) {
    main.replaceChildren(h('div', { class: 'page page-narrow safety-page' }, noAccess()));
    return;
  }
  const params = new URLSearchParams(window.location.search);
  const tabs = safetyTabs(role);
  const askedTab = params.get('tab');
  let current = tabs.some((t) => t.id === askedTab) ? askedTab : 'flags';
  const focusId = params.get('flag');
  if (focusId) current = 'flags';
  let lastBot = null;
  const banner = h('div', { class: 'notice-slot safety-banner', attrs: { role: 'status' } });
  const panelSlot = h('div', { class: 'safety-tab-panel', attrs: { role: 'tabpanel' } });
  const panels = new Map();

  function setBanner(bot) {
    lastBot = bot;
    const b = botBanner(bot);
    replace(banner, b ? h('div', { class: ['notice', `notice-${b.tone}`, 'safety-notice'] }, icon(b.tone === 'warning' ? 'alert' : 'info', { size: 16 }), h('span', { text: b.text })) : null);
  }

  const bar = tabBar({
    items: tabs.map((t) => (t.id === 'flags' ? { ...t, count: state.safetyOpen || null } : t)),
    value: current,
    label: 'Safety sections',
    idPrefix: 'safety-tab',
    onChange: (id) => show(id),
  });

  function setUrlTab(id) {
    const url = new URL(window.location.href);
    if (id === 'flags') url.searchParams.delete('tab');
    else url.searchParams.set('tab', id);
    if (id !== 'flags') url.searchParams.delete('flag');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}`);
  }

  function clearFocus() {
    const url = new URL(window.location.href);
    url.searchParams.delete('flag');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}`);
  }

  function build(id) {
    if (id === 'flags') return flagsPanel(ctx, {
      focusId: focusId || null,
      onClearFocus: clearFocus,
      onCounts: (counts) => {
        state.safetyOpen = counts.open || 0;
        bar.setCount('flags', counts.open || null);
      },
      onBot: setBanner,
    });
    if (id === 'keywords') return keywordsPanel(ctx);
    if (id === 'people') return peoplePanel(ctx);
    if (id === 'settings') return settingsPanel(ctx, { bot: () => lastBot, onBot: setBanner });
    return logPanel(ctx);
  }

  function show(id) {
    current = id;
    setUrlTab(id);
    let panel = panels.get(id);
    if (!panel) {
      panel = build(id);
      panels.set(id, panel);
    }
    panelSlot.setAttribute('aria-labelledby', `safety-tab-${id}`);
    replace(panelSlot, panel.el);
  }

  main.replaceChildren(h('div', { class: 'page safety-page' },
    pageHeader({
      title: 'Safety reports',
      description: "Messages YapOS flagged for slurs or sexual content in every server it's in. Swearing is never flagged. YapOS keeps only flagged messages, with a few lines around them for context, and never deletes or punishes anyone on its own.",
      actions: state.safetyHelpers ? linkButton({ label: 'Helper activity', href: '/safety/helpers', icon: 'chart', size: 'sm' }) : null,
    }),
    banner,
    bar.el,
    panelSlot));
  show(current);
}

export function safetyErrorView(err, onRetry) {
  if (err instanceof ApiError && err.status === 403) return noAccess();
  return errorState({ title: 'Something went wrong', body: message(err), onRetry });
}

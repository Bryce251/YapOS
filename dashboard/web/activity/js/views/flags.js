import flags, { SHOW_MS, resolveCountry, countryName } from '../games/flags.js';
import { h, memo, timer, plural, button, profileButton } from '../ui/dom.js';

export const FLAGS_SHEET = '/activity/css/flags.css';
const LETTERS = ['A', 'B', 'C', 'D'];
const QUIET = { play() {}, burst() {}, float() {} };
const MODE_CHIPS = { choice: '🗺️ Pick from 4', type: '⌨️ Type the name', hard: '🔍 Look-alikes' };

function addSheet(doc, href, mark) {
  if (!doc || typeof doc.createElement !== 'function') return false;
  const found = typeof doc.querySelector === 'function' ? doc.querySelector(`link[${mark}]`) : null;
  if (found) return true;
  const host = doc.head || doc.body;
  if (!host) return false;
  const link = doc.createElement('link');
  link.setAttribute('rel', 'stylesheet');
  link.setAttribute('href', href);
  link.setAttribute(mark, '');
  host.append(link);
  return true;
}

function num(n) {
  return Math.abs(Number(n) || 0).toLocaleString('en-US');
}

export function secs(ms) {
  return `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(1)} s`;
}

export function footText(m) {
  if (m.phase === 'ask') {
    const count = `${m.count} of ${plural(m.players, 'player', 'players')} answered`;
    if (m.waiting) return `You joined near the end of this flag, so you're in from the next one. ${count}`;
    if (m.watching) return `You're watching this one. ${count}`;
    if (m.typedRight) return `Got it! ${count}`;
    if (m.answered || m.myPick !== null) return `Locked in! ${count}`;
    return m.mode === 'type' ? `Type the country. ${count}` : `Pick the country. ${count}`;
  }
  if (m.myRight) return m.streak >= 2 ? `Nice spotting! +${num(m.myGain)} · 🔥 ${m.streak} in a row` : `Nice spotting! +${num(m.myGain)}`;
  if (m.answered || m.myPick !== null) return 'Not this time. On to the next one!';
  if (m.waiting) return "You're in from the next flag.";
  return "Time's up!";
}

export function triesText(m) {
  if (!m || m.mode !== 'type' || m.phase !== 'ask' || !m.playing) return '';
  if (m.typedRight) return '✓ Got it!';
  if (!m.wrongTries) return '';
  const left = m.triesLeft;
  if (left <= 0) return '✗ Out of tries. The answer shows soon.';
  return `✗ Not quite (${left} ${left === 1 ? 'try' : 'tries'} left)`;
}

export function flagsMoment(was, m) {
  const now = { n: m.n, phase: m.phase, tries: m.wrongTries, right: Boolean(m.typedRight) };
  if (!was) return { now, cue: null };
  const same = was.n === m.n;
  if (m.phase === 'ask' && !same) return { now, cue: 'whoosh' };
  if (m.phase === 'ask' && m.wrongTries > (was.tries || 0)) return { now, cue: 'wrong' };
  if (m.phase === 'ask' && m.typedRight && !was.right) return { now, cue: 'correct' };
  if (m.phase === 'show' && (!same || was.phase !== 'show')) {
    if (!m.answered && m.myPick === null) return { now, cue: null };
    if (same && was.right && m.myRight) return { now, cue: 'coin' };
    return { now, cue: m.myRight ? 'correct' : 'wrong' };
  }
  return { now, cue: null };
}

function faces(list) {
  if (!list.length) return null;
  return h('span', { class: 'faces' }, list.slice(0, 7).map((p) => profileButton(p, 'sm')), list.length > 7 ? h('span', { class: 'faces-more', text: `+${list.length - 7}` }) : null);
}

function gotList(list) {
  return h(
    'ul',
    { class: 'got-list fg-got' },
    list.slice(0, 8).map((p, i) =>
      h(
        'li',
        { class: ['got-item', p.isMe ? 'is-me' : null, p.best ? 'is-best' : null], vars: { '--i': i } },
        profileButton(p, 'xs'),
        h('span', { class: 'got-name', text: p.isMe ? 'You' : p.name }),
        h('span', { class: 'fg-got-time muted', text: secs(p.ms) }),
        h('span', { class: 'got-tick fx-num', text: `+${num(p.pts)}` }),
      ),
    ),
    list.length > 8 ? h('li', { class: 'tag', text: `+${list.length - 8} more` }) : null,
  );
}

export function createFlagsView({ engine, fx, win, cues }) {
  const cue = cues && typeof cues.play === 'function' ? cues : QUIET;
  const doc = (win && win.document) || (typeof document !== 'undefined' ? document : null);
  addSheet(doc, FLAGS_SHEET, 'data-flags-sheet');
  const el = h('section', { class: 'game game-flags', attrs: { 'aria-label': 'Flag Spotter' } });
  const head = h('div', { class: 'fg-headwrap' });
  const notice = h('div', { class: 'fg-notice' });
  const img = h('img', { class: 'fg-flag', alt: 'Mystery flag', attrs: { decoding: 'async', loading: 'eager', draggable: 'false' } });
  const missing = h('span', { class: 'fg-missing muted', text: 'This flag is still on its way...' });
  const postNum = h('span', { class: 'fg-postmark-num fx-num' });
  const postOf = h('span', { class: 'fg-postmark-of' });
  const stamp = h(
    'figure',
    { class: 'fg-stamp' },
    h('div', { class: 'fg-stamp-paper' }, h('div', { class: 'fg-stamp-window' }, img, missing)),
    h('span', { class: 'fg-postmark', attrs: { 'aria-hidden': 'true' } }, postNum, postOf),
  );
  const preload = h('img', { class: 'fg-preload', alt: '', attrs: { hidden: true, loading: 'eager', decoding: 'async', 'aria-hidden': 'true' } });
  const input = h('input', {
    class: 'word-input fg-input',
    dataset: { key: 'flags-input' },
    attrs: { type: 'text', maxlength: 48, autocomplete: 'off', autocapitalize: 'words', spellcheck: 'false', enterkeyhint: 'send', 'aria-label': 'Country name', placeholder: 'Which country is it?' },
  });
  const sendBtn = button('Guess', { variant: 'primary', key: 'flags-send', on: () => submit() });
  const feedback = h('p', { class: 'entry-hint fg-feedback', attrs: { role: 'status', 'aria-live': 'polite' } });
  const entry = h('div', { class: 'fg-entry is-hidden' }, h('div', { class: 'entry-row' }, input, sendBtn), feedback);
  const body = h('div', { class: 'fg-body' });
  el.append(head, notice, stamp, preload, entry, body);
  const local = { n: null, pick: null, tried: [], msg: null, msgTries: -1 };
  let snap = null;
  let model = null;
  let heard = null;
  let shownSrc = null;
  let nextSrc = null;
  let cheered = null;

  img.addEventListener('load', () => stamp.classList.remove('is-missing'));
  img.addEventListener('error', () => stamp.classList.add('is-missing'));

  function say(text) {
    local.msg = text;
    local.msgTries = model ? model.wrongTries : 0;
    feedback.textContent = text;
  }

  function submit() {
    const m = model;
    if (!m || !m.canAnswer || m.mode !== 'type') return;
    const text = input.value.trim();
    if (!text) return;
    const code = resolveCountry(text);
    if (!code) {
      cue.play('error');
      say("We don't know that country. Check the spelling?");
      return;
    }
    if (local.tried.includes(code)) {
      cue.play('error');
      say(`You already tried ${countryName(code)}.`);
      return;
    }
    local.tried.push(code);
    cue.play('send');
    engine.act({ type: 'guess', n: m.n, t: text });
    input.value = '';
    say(`Checking ${countryName(code)}...`);
  }

  function choose(m, i) {
    if (!m || !m.canAnswer || m.mode === 'type') return;
    local.n = m.n;
    local.pick = i;
    cue.play('tap');
    engine.act({ type: 'pick', n: m.n, i });
    if (snap) update(snap);
  }

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  });

  const paintHead = memo((m) =>
    h(
      'div',
      { class: 'game-head' },
      h('span', { class: 'chip chip-static fg-mode', text: MODE_CHIPS[m.mode] || MODE_CHIPS.choice }),
      h('span', { class: 'game-count', text: `Flag ${m.number} of ${m.total}` }),
      m.streak >= 2 ? h('span', { class: 'chip chip-static fg-streak', text: `🔥 ${m.streak}`, attrs: { title: `${m.streak} right in a row` } }) : null,
      timer(m.phase === 'show' ? m.ends - SHOW_MS : m.starts, m.ends, m.phase === 'show' ? 'Next flag in' : 'Time left'),
    ),
  );

  const paintNotice = memo((m) => (m.note === 'host' && m.phase === 'ask' ? h('p', { class: 'notice', text: 'The host changed, so this flag starts again.' }) : null));

  const paintBody = memo((m) => {
    const shown = m.phase === 'show';
    return [
      shown
        ? h(
            'div',
            { class: 'fg-answer card glass' },
            h('span', { class: 'fg-answer-kicker muted', text: 'This flag belongs to' }),
            h('strong', { class: 'fg-answer-name fx-display', text: m.answer || '?' }),
            m.region ? h('span', { class: 'fg-answer-region', text: m.region }) : null,
            m.near ? h('span', { class: 'fg-answer-near muted', text: `Your last guess was ${m.near}.` }) : null,
          )
        : null,
      m.options
        ? h(
            'div',
            { class: ['options', 'fg-options', shown ? 'is-reveal' : null] },
            m.options.map((o) =>
              h(
                'button',
                {
                  class: ['option', `option-${o.i}`, 'spot', 'fx-lift', o.mine ? 'is-mine' : null, o.correct === true ? 'is-right' : null, shown && o.correct === false ? (o.mine ? 'is-wrong' : 'is-dim') : null],
                  type: 'button',
                  vars: { '--i': o.i },
                  disabled: shown || !m.canAnswer,
                  dataset: { key: `flag-opt-${o.i}` },
                  attrs: { 'aria-pressed': o.mine ? 'true' : 'false' },
                  on: { click: () => choose(model, o.i) },
                },
                h('span', { class: 'option-letter', text: LETTERS[o.i], attrs: { 'aria-hidden': 'true' } }),
                h('span', { class: 'option-text', text: o.name }),
                o.count !== null ? h('span', { class: 'option-count', text: String(o.count), attrs: { 'aria-label': plural(o.count, 'pick', 'picks') } }) : null,
              ),
            ),
          )
        : null,
      shown && m.best ? h('p', { class: 'fg-fastest' }, h('span', { class: 'fg-fastest-icon', text: '⚡', attrs: { 'aria-hidden': 'true' } }), profileButton(m.best, 'xs'), h('span', { text: `${m.best.isMe ? 'You were' : `${m.best.name} was`} fastest at ${secs(m.best.ms)}` })) : null,
      shown ? (m.right.length ? h('div', { class: 'got-it' }, h('span', { class: 'got-label', text: 'Got it:' }), gotList(m.right)) : h('p', { class: 'fg-none muted', text: 'Nobody spotted this one.' })) : null,
      h(
        'div',
        { class: ['game-foot', shown && m.myRight ? 'is-good' : null], attrs: { role: 'status', 'aria-live': 'polite' } },
        h('span', { class: 'foot-text', text: footText(m) }),
        !shown ? faces(m.answeredBy) : null,
      ),
    ];
  });

  function update(nextSnap) {
    snap = nextSnap;
    const m = flags.model(nextSnap, local);
    model = m;
    if (!m) {
      body.replaceChildren(h('p', { class: 'waiting', text: 'Unpacking the first flag...' }));
      return;
    }
    if (local.n !== m.n) {
      local.n = m.n;
      local.pick = null;
      local.tried = [];
      local.msg = null;
      local.msgTries = -1;
      input.value = '';
    }
    if (m.src !== shownSrc) {
      shownSrc = m.src;
      stamp.classList.remove('is-missing');
      if (m.src) img.src = m.src;
    }
    if (m.next && m.next !== nextSrc) {
      nextSrc = m.next;
      preload.src = m.next;
    }
    postNum.textContent = String(m.number);
    postOf.textContent = `of ${m.total}`;
    stamp.classList.toggle('is-show', m.phase === 'show');
    stamp.classList.toggle('is-right', m.phase === 'show' && m.myRight);
    paintHead(head, { number: m.number, total: m.total, phase: m.phase, starts: m.starts, ends: m.ends, mode: m.mode, streak: m.streak });
    paintNotice(notice, { note: m.note, phase: m.phase });
    paintBody(body, m);
    const typing = m.mode === 'type' && m.phase === 'ask' && m.playing;
    entry.classList.toggle('is-hidden', !typing);
    entry.classList.toggle('is-locked', typing && !m.canAnswer);
    input.disabled = !m.canAnswer || m.mode !== 'type';
    sendBtn.disabled = input.disabled;
    const tries = triesText(m);
    feedback.textContent = m.typedRight || !local.msg || local.msgTries !== m.wrongTries ? tries : local.msg;
    if (local.msg && local.msgTries !== m.wrongTries) local.msg = null;
    el.dataset.phase = m.phase;
    el.dataset.mode = m.mode;
    const { now, cue: moment } = flagsMoment(heard, m);
    heard = now;
    if (moment) {
      cue.play(moment);
      if (m.phase === 'show' && m.myRight && m.myGain) cue.float(stamp, `+${m.myGain}`);
    }
    if (m.phase === 'show' && m.myRight && m.streak >= 3 && cheered !== m.n) {
      cheered = m.n;
      cue.burst(stamp, { count: Math.min(18, 6 + m.streak * 2), emoji: ['🔥', '✨'] });
      if (m.streak >= 5 && fx && typeof fx.confetti === 'function') fx.confetti(24);
    }
  }

  return {
    el,
    update,
    destroy() {},
  };
}

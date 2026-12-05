import haystack, { REVEAL_MS, ANSWER_MAX, DAILY_PICKS, DAILY_PROMPTS } from '../games/haystack.js';
import { judgeAnswer, POINT_STEPS } from '../games/haystack-core.js';
import { h, memo, timer, plural, button, profileButton } from '../ui/dom.js';
import { noteDaily, finishDaily, createDailyBox } from '../ui/daily.js';

const QUIET = { play() {}, burst() {}, float() {} };
export const SHEET = '/activity/css/haystack.css';
export const PIPS = POINT_STEPS.length;

export const FEEDBACK = Object.freeze({
  ok: '✓ Counts!',
  wrong: '✗ Not on our list',
  hidden: '✗ Not on our list',
  dupe: 'Already picked',
  blank: 'Type an answer first.',
  full: 'No picks left this round.',
});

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

export function footText(m) {
  if (m.phase === 'play') {
    const count = `${m.done} of ${plural(m.players, 'player', 'players')} done`;
    if (m.waiting) return "You joined near the end of this round, so you're in from the next one.";
    if (m.watching) return `You're watching this round. ${count}`;
    if (m.iDone || !m.left) return `Locked in! ${count}`;
    return `Pick ${m.pk} answers. Rare ones score big!`;
  }
  if (m.daily && m.number >= m.total) return 'That was the last daily prompt. Your score is saved below.';
  if (m.myGain) return `You scored +${m.myGain.toLocaleString('en-US')} this round.`;
  return m.playing ? 'No points this round. Dig deeper next time!' : 'Round over.';
}

export function localCheck(m, picks, text) {
  if (!m || !m.canPick) return { code: 'full' };
  if (picks.length >= m.pk) return { code: 'full' };
  const r = judgeAnswer(m.prompt.id, text);
  if (r.code === 'blank') return { code: 'blank' };
  if (r.code === 'ok' && picks.some((p) => p.k === r.k)) return { code: 'dupe' };
  return r;
}

export function hsMoment(was, m) {
  const now = { n: m.n, phase: m.phase };
  if (!was || (was.n === m.n && was.phase === m.phase)) return { now, cue: null };
  if (m.phase === 'reveal') return { now, cue: m.playing && m.myGain ? 'coin' : 'reveal' };
  if (m.phase === 'play') return { now, cue: 'turn' };
  return { now, cue: null };
}

function pips(n, label) {
  const kids = [];
  for (let i = 1; i <= PIPS; i += 1) kids.push(h('span', { class: ['hs-pip', i <= n ? 'is-on' : null] }));
  return h('span', { class: 'hs-pips', attrs: { role: 'img', 'aria-label': label ? `Rarity: ${label}` : 'Rarity' } }, kids);
}

function meter() {
  return h(
    'div',
    { class: 'hs-meter', attrs: { 'aria-hidden': 'true' } },
    h('span', { class: 'hs-meter-end', text: 'Common' }),
    pips(PIPS, ''),
    h('span', { class: 'hs-meter-end', text: '🪡 Needle' }),
  );
}

function pickChip(p, i) {
  return h(
    'li',
    { class: ['hs-chip', p.ok ? `hs-t${p.pips || 1}` : 'is-miss', p.pts !== null && p.ok ? 'fx-pop' : null], vars: { '--i': i } },
    h('span', { class: 'hs-chip-mark', text: p.ok ? '✓' : '✗', attrs: { 'aria-hidden': 'true' } }),
    h('span', { class: 'hs-chip-text', text: p.text }),
    p.pts !== null && p.ok ? pips(p.pips, p.label) : null,
    p.lone ? h('span', { class: 'hs-tag', text: 'only you' }) : null,
    p.pts !== null ? h('span', { class: 'hs-pts fx-num', text: p.pts ? `+${p.pts}` : '0' }) : null,
  );
}

function answerChip(g, i) {
  return h(
    'li',
    { class: ['hs-chip', 'hs-answer', `hs-t${g.pips || 1}`, g.mine ? 'is-mine' : null], vars: { '--i': i } },
    h('span', { class: 'hs-chip-text', text: g.name }),
    pips(g.pips, g.label),
    h('span', { class: 'hs-pts fx-num', text: `+${g.pts}` }),
    h('span', { class: 'hs-faces' }, g.who.slice(0, 6).map((p) => profileButton(p, 'xs'))),
    g.who.length > 6 ? h('span', { class: 'hs-more', text: `+${g.who.length - 6}` }) : null,
  );
}

export function createHaystackView({ engine, fx, cues, win } = {}) {
  const cue = cues && typeof cues.play === 'function' ? cues : QUIET;
  const w = win || (typeof window !== 'undefined' ? window : {});
  const doc = (w && w.document) || (typeof document !== 'undefined' ? document : null);
  addSheet(doc, SHEET, 'data-haystack-sheet');
  const el = h('section', { class: 'game game-haystack', attrs: { 'aria-label': 'Haystack' } });
  const head = h('div', { class: 'hs-headwrap' });
  const card = h('div', { class: 'hs-cardwrap' });
  const input = h('input', {
    class: 'word-input hs-input',
    dataset: { key: 'hs-input' },
    attrs: { type: 'text', maxlength: ANSWER_MAX, autocomplete: 'off', autocapitalize: 'words', spellcheck: 'false', enterkeyhint: 'send', 'aria-label': 'Your answer', placeholder: 'Type an answer' },
  });
  const addBtn = button('Add', { variant: 'primary', key: 'hs-add', on: () => submit() });
  const doneBtn = button("I'm done", { variant: 'ghost', size: 'sm', key: 'hs-done', on: () => finish() });
  const say = h('p', { class: 'hs-say', attrs: { 'aria-live': 'polite' } });
  const dots = h('div', { class: 'hs-dots', attrs: { role: 'img' } });
  const mineList = h('ul', { class: 'hs-picks', attrs: { 'aria-label': 'Your picks' } });
  const entry = h('div', { class: 'hs-entry card glass' }, h('div', { class: 'hs-row' }, input, addBtn), say, h('div', { class: 'hs-row hs-row-foot' }, dots, doneBtn));
  const board = h('div', { class: 'hs-board' });
  const foot = h('div', { class: 'hs-footwrap' });
  const daily = createDailyBox();
  el.append(head, card, entry, mineList, board, daily.el, foot);
  const local = { n: null, picks: [], done: false, rq: 0, sent: false };
  const today = { date: null, answers: Array(DAILY_PROMPTS * DAILY_PICKS).fill(''), ms: [], sent: false };
  let snap = null;
  let model = null;
  let heard = null;
  let cheered = null;

  function now() {
    return typeof engine.now === 'function' ? engine.now() : Date.now();
  }

  function tell(code) {
    const text = FEEDBACK[code] || '';
    say.textContent = text;
    say.classList.toggle('is-ok', code === 'ok');
    say.classList.toggle('is-bad', code === 'wrong' || code === 'hidden');
  }

  function submit() {
    const m = model;
    const text = String(input.value || '').slice(0, ANSWER_MAX);
    const r = localCheck(m, local.picks, text);
    if (r.code === 'blank' || r.code === 'dupe' || r.code === 'full') {
      tell(r.code);
      if (r.code !== 'blank') cue.play('error');
      return;
    }
    local.picks.push({ t: text, k: r.k, code: r.code, name: r.name });
    input.value = '';
    tell(r.code);
    cue.play(r.code === 'ok' ? 'correct' : 'wrong');
    engine.act({ type: 'pick', n: m.n, t: text });
    if (local.picks.length >= m.pk) local.done = true;
    if (snap) update(snap);
    if (typeof input.focus === 'function' && !local.done) input.focus();
  }

  function finish() {
    const m = model;
    if (!m || !m.canPick) return;
    local.done = true;
    cue.play('send');
    engine.act({ type: 'done', n: m.n });
    if (snap) update(snap);
  }

  input.addEventListener('input', () => {
    if (say.textContent) tell('');
  });

  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    submit();
  });

  const paintHead = memo((m) =>
    h(
      'div',
      { class: 'game-head' },
      h('span', { class: 'chip chip-static', text: m.daily ? '📅 Daily Haystack' : m.phase === 'reveal' ? '🌾 The haystack' : '🌾 Haystack' }),
      h('span', { class: 'game-count', text: `Round ${m.number} of ${m.total}` }),
      timer(m.phase === 'reveal' ? m.ends - REVEAL_MS : m.starts, m.ends, m.phase === 'play' ? 'Time left to answer' : 'Next round in'),
    ),
  );

  const paintCard = memo((m) =>
    h(
      'div',
      { class: 'hs-card card' },
      m.note === 'host' && m.phase === 'play' ? h('p', { class: 'notice', text: 'The host changed. Your answers are being sent again.' }) : null,
      h('span', { class: 'hs-emoji', text: m.prompt.emoji, attrs: { 'aria-hidden': 'true' } }),
      h('div', { class: 'hs-card-text' }, m.prompt.cat ? h('span', { class: 'eyebrow hs-cat', text: m.prompt.cat }) : null, h('h2', { class: 'hs-prompt fx-display', text: m.prompt.text })),
      meter(),
    ),
  );

  function paintDots(m) {
    const kids = [];
    for (let i = 0; i < m.pk; i += 1) {
      const p = local.n === m.n ? local.picks[i] : null;
      const used = i < m.used;
      kids.push(h('span', { class: ['hs-dot', p ? (p.code === 'ok' ? 'is-ok' : 'is-bad') : used ? 'is-used' : null] }));
    }
    dots.replaceChildren(...kids);
    dots.setAttribute('aria-label', `${plural(m.left, 'pick', 'picks')} left`);
  }

  const paintMine = memo((m) => m.myPicks.map((p, i) => pickChip(p, i)));

  const paintBoard = memo((m) => {
    if (m.phase !== 'reveal') {
      if (!m.progress.length) return null;
      return h(
        'ul',
        { class: 'hs-progress', attrs: { 'aria-label': 'Picks so far' } },
        m.progress.map((p) =>
          h('li', { class: ['hs-prog', p.done ? 'is-done' : null] }, profileButton(p.who, 'xs'), h('span', { class: 'hs-prog-n fx-num', text: `${p.n}/${m.pk}` }), p.done ? h('span', { class: 'hs-tag', text: 'done' }) : null),
        ),
      );
    }
    if (m.empty) return h('p', { class: 'hs-empty muted', text: 'Nobody found a single straw. Bold strategy.' });
    return h(
      'div',
      { class: 'hs-reveal' },
      m.rarest
        ? h(
            'div',
            { class: 'hs-callout card fx-pop' },
            h('span', { class: 'hs-callout-emoji', text: m.rarest.pts >= 250 ? '🪡' : '🔎', attrs: { 'aria-hidden': 'true' } }),
            h('div', { class: 'hs-callout-text' }, h('span', { class: 'eyebrow', text: 'Rarest find' }), h('strong', { class: 'hs-callout-name', text: m.rarest.name }), h('span', { class: 'hs-callout-meta', text: `${m.rarest.label} · +${m.rarest.pts}` })),
            h('span', { class: 'hs-faces' }, m.rarest.who.slice(0, 4).map((p) => profileButton(p, 'sm'))),
          )
        : null,
      h('ul', { class: 'hs-answers', attrs: { 'aria-label': 'Answers found' } }, m.groups.map(answerChip)),
      m.board.length > 1
        ? h(
            'ol',
            { class: 'hs-scores', attrs: { 'aria-label': 'Round scores' } },
            m.board.map((r) => h('li', { class: 'hs-score' }, profileButton(r.who, 'xs'), h('span', { class: 'hs-score-name', text: r.who.isMe ? 'You' : r.who.name }), h('span', { class: 'hs-score-meta muted', text: `${r.hits} right · ${r.misses} wrong` }), h('span', { class: 'hs-pts fx-num', text: `+${r.total}` }))),
          )
        : null,
      h(
        'div',
        { class: 'hs-lists' },
        m.top.length ? h('section', { class: 'hs-list card' }, h('h3', { class: 'hs-list-title', text: 'Popular answers' }), h('ol', { class: 'hs-list-items' }, m.top.map((t) => h('li', {}, h('span', { text: t.name }), h('span', { class: 'hs-pct fx-num', text: `${t.pct}%` }))))) : null,
        m.gems.length ? h('section', { class: 'hs-list card' }, h('h3', { class: 'hs-list-title', text: 'Hidden gems nobody found' }), h('ul', { class: 'hs-list-items' }, m.gems.map((g) => h('li', { text: `💎 ${g}` })))) : null,
      ),
    );
  });

  const paintFoot = memo((m) =>
    h(
      'div',
      { class: ['game-foot', m.phase === 'reveal' && m.myGain ? 'is-good' : null], attrs: { role: 'status', 'aria-live': 'polite' } },
      h('span', { class: 'foot-text', text: footText(m) }),
      m.phase === 'play' && m.doneBy.length ? h('span', { class: 'faces' }, m.doneBy.slice(0, 7).map((p) => profileButton(p, 'sm'))) : null,
    ),
  );

  function trackDaily(m, s) {
    if (!m.daily) {
      daily.show(null);
      return;
    }
    if (today.date !== m.daily) {
      today.date = m.daily;
      today.answers = Array(DAILY_PROMPTS * DAILY_PICKS).fill('');
      today.ms = [];
      today.sent = false;
    }
    if (m.playing && m.i < DAILY_PROMPTS && local.n === m.n) {
      for (let j = 0; j < DAILY_PICKS; j += 1) today.answers[m.i * DAILY_PICKS + j] = local.picks[j] ? local.picks[j].t : '';
      if (m.phase === 'play') today.ms[m.i] = Math.max(0, Math.min(m.ends, now()) - m.starts);
    }
    const me = (s.players || []).find((p) => p.isMe);
    if (me && m.playing) {
      const ms = today.ms.reduce((a, b) => a + (Number(b) || 0), 0);
      noteDaily('haystack', m.daily, { user: { id: me.id, name: me.name, username: me.username || null }, answers: today.answers.slice(), ms });
    }
    const last = m.phase === 'reveal' && m.number >= m.total;
    if (last && !today.sent) {
      today.sent = true;
      finishDaily('haystack', m.daily);
    }
    daily.show(last ? 'haystack' : null, { date: m.daily, compact: true });
  }

  function update(next) {
    snap = next;
    const m = haystack.model(next, local);
    model = m;
    if (!m) {
      board.replaceChildren(h('p', { class: 'waiting', text: 'Raking up the first prompt…' }));
      return;
    }
    if (local.n !== m.n) {
      local.n = m.n;
      local.picks = [];
      local.done = false;
      local.rq = m.rq;
      input.value = '';
      tell(null);
      if (m.canPick && typeof input.focus === 'function') input.focus();
    } else if (m.rq !== local.rq) {
      local.rq = m.rq;
      if (m.phase === 'play' && m.playing && (local.picks.length || local.done)) engine.act({ type: 'sync', n: m.n, t: local.picks.map((p) => p.t), d: local.done });
    }
    const view = haystack.model(next, local);
    model = view;
    paintHead(head, { daily: view.daily, number: view.number, total: view.total, phase: view.phase, starts: view.starts, ends: view.ends });
    paintCard(card, { prompt: view.prompt, note: view.note, phase: view.phase });
    paintDots(view);
    paintMine(mineList, { myPicks: view.myPicks });
    paintBoard(board, view.phase === 'play' ? { phase: 'play', progress: view.progress, pk: view.pk } : view);
    paintFoot(foot, { phase: view.phase, done: view.done, players: view.players, waiting: view.waiting, watching: view.watching, iDone: view.iDone, left: view.left, pk: view.pk, playing: view.playing, myGain: view.myGain, doneBy: view.doneBy, daily: view.daily, number: view.number, total: view.total });
    const open = view.canPick;
    input.disabled = !open;
    addBtn.disabled = !open;
    doneBtn.disabled = !open;
    entry.classList.toggle('is-hidden', view.phase !== 'play' || !view.playing);
    entry.classList.toggle('is-locked', view.iDone);
    mineList.classList.toggle('is-hidden', !view.myPicks.length);
    el.dataset.phase = view.phase;
    trackDaily(view, next);
    const { now: seen, cue: moment } = hsMoment(heard, view);
    heard = seen;
    if (moment) cue.play(moment);
    if (view.phase === 'reveal' && view.rarest && view.rarest.mine && view.rarest.pts >= 250 && cheered !== view.n) {
      cheered = view.n;
      if (fx && typeof fx.confetti === 'function') fx.confetti(30);
    }
  }

  return {
    el,
    update,
    destroy() {
      daily.destroy();
    },
  };
}

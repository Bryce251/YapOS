import alibi from '../games/alibi.js';
import { h, memo, timer, profileButton, button, plural } from '../ui/dom.js';
import { board as scoreBoard } from '../ui/board.js';
import { boardRows, BOARD_MAX } from './draw.js';

const QUIET = { play() {}, burst() {}, float() {} };
export const SHEET = '/activity/css/alibi.css';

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

function nameOf(p, me = 'You') {
  if (!p) return 'Someone';
  return p.isMe ? me : p.name;
}

export function phaseLabel(m) {
  if (m.phase === 'brief') return 'Read your file';
  if (m.phase === 'talk') return m.stages > 1 ? `Talk ${m.stage} of ${m.stages}` : 'Talk it out';
  if (m.phase === 'clue') return 'New evidence';
  if (m.phase === 'vote') return 'Vote';
  return 'Case closed';
}

export function timerLabel(m) {
  if (m.phase === 'brief') return 'Talking starts in';
  if (m.phase === 'talk') return m.lastTalk ? 'Voting starts in' : 'Next evidence in';
  if (m.phase === 'clue') return 'Talking resumes in';
  if (m.phase === 'vote') return 'Time left to vote';
  return m.r < m.rounds ? 'Next case in' : 'Results in';
}

export function headline(m) {
  const rv = m.reveal;
  const who = rv && rv.culprit ? rv.culprit : null;
  if (m.note === 'left') return `${who ? nameOf(who, 'You') : 'The culprit'} left the party, so this case closes early. No points this time.`;
  if (m.note === 'few') return 'Too many people left, so this case ends here.';
  if (!rv) return '';
  if (rv.caught) return who && who.isMe ? 'Busted! They caught you.' : `Caught! ${nameOf(who)} did it.`;
  return who && who.isMe ? 'You got away with it!' : `${nameOf(who)} got away with it!`;
}

export function bannerText(m) {
  if (m.phase === 'brief') {
    if (m.role === 'culprit') return 'Shh! You did it. Read your file and get your story straight.';
    if (m.role === 'innocent') return 'Read your case file. The talking starts soon.';
    return m.waiting ? "You'll get a case file when the next case starts." : "You're watching this case.";
  }
  if (m.phase === 'talk') return m.role === 'culprit' ? 'Talk in voice. Stick to your cover story and point the finger elsewhere.' : 'Talk it out in voice! Share clues, compare alibis and look for gaps.';
  if (m.phase === 'clue') return 'New evidence just came in! Check the evidence board.';
  if (m.phase === 'vote') {
    if (m.note === 'host' && m.canVote) return 'The host changed, so the vote started over. Please vote again!';
    if (m.canVote) return 'Who did it? Pick a suspect. Guess the object too for a bonus.';
    if (m.iVoted) return 'Vote locked in. Waiting for the others...';
    return 'The suspects are voting...';
  }
  return headline(m);
}

export function footText(m) {
  if (m.phase === 'brief') return m.playing ? `Case ${m.r} of ${m.rounds}. Read your file carefully.` : "You'll get a case file when the next case starts.";
  if (m.phase === 'talk') return `${m.readyCount} of ${plural(m.players, 'player', 'players')} ready to ${m.lastTalk ? 'vote' : 'move on'}`;
  if (m.phase === 'clue') return 'Fresh evidence on the board.';
  if (m.phase === 'vote') {
    const count = `${m.votedCount} of ${plural(m.players, 'player', 'players')} voted`;
    return m.playing ? count : `You're watching. ${count}`;
  }
  if (m.gained) return `+${m.gained} for you this case.`;
  if (!m.playing || m.note) return 'Nobody scores this case.';
  return 'No points for you this case.';
}

export function wonCase(m) {
  if (m.phase !== 'reveal' || m.note || !m.reveal) return false;
  if (m.reveal.culprit && m.reveal.culprit.isMe) return !m.reveal.caught;
  return m.playing && m.reveal.caught;
}

export function alibiMoments(was, m) {
  const now = { r: m.r, phase: m.phase, ev: m.evidence.length };
  if (!was) return { now, cues: [] };
  const cues = [];
  const moved = was.r !== m.r || was.phase !== m.phase;
  if (moved && m.phase === 'brief') cues.push({ name: m.role === 'culprit' ? 'turn' : 'whoosh' });
  if (was.r === m.r && m.evidence.length > was.ev) cues.push({ name: 'reveal' });
  if (moved && m.phase === 'vote') cues.push({ name: 'whoosh' });
  if (moved && m.phase === 'reveal') {
    cues.push({ name: 'reveal' });
    if (m.playing && !m.note) cues.push({ name: m.gained > 0 ? 'correct' : 'wrong', opts: { at: 360 } });
  }
  return { now, cues };
}

function seatChip(s) {
  return h(
    'li',
    { class: ['ab-suspect', s.isMe ? 'is-me' : null, s.gone ? 'is-gone' : null, s.isCulprit ? 'is-culprit' : null] },
    profileButton(s, 'sm'),
    h(
      'span',
      { class: 'ab-suspect-body' },
      h('span', { class: 'ab-suspect-char', text: s.char }),
      h('span', { class: 'ab-suspect-who', text: `${s.isMe ? 'You' : s.name}, ${s.role}` }),
      h('span', { class: 'ab-traits' }, s.traits.filter(Boolean).map((t) => h('span', { class: 'ab-trait', text: t }))),
    ),
    s.ready ? h('span', { class: 'ab-tick', text: '✓', attrs: { 'aria-label': 'Ready', title: 'Ready' } }) : null,
    s.voted ? h('span', { class: 'ab-tick', text: '🗳️', attrs: { 'aria-label': 'Voted', title: 'Voted' } }) : null,
    s.gone ? h('span', { class: 'ab-gone', text: 'Left' }) : null,
  );
}

export function createAlibiView({ engine, fx, win, cues }) {
  const cue = cues && typeof cues.play === 'function' ? cues : QUIET;
  const w = win || globalThis;
  const doc = (w && w.document) || (typeof document !== 'undefined' ? document : null);
  addSheet(doc, SHEET, 'data-alibi-sheet');
  const el = h('section', { class: 'game game-alibi', attrs: { 'aria-label': 'Midnight Alibi' } });
  const head = h('div', { class: 'ab-head' });
  const scene = h('div', { class: 'ab-scenewrap', attrs: { 'aria-live': 'polite' } });
  const fileBox = h('div', { class: 'ab-filewrap' });
  const boards = h('div', { class: 'ab-boardswrap' });
  const act = h('div', { class: 'ab-act' });
  const foot = h('div', { class: 'game-foot', attrs: { role: 'status', 'aria-live': 'polite' } });
  const scores = h('div', { class: 'ab-scores' });
  el.append(head, scene, fileBox, act, boards, foot, scores);
  const local = { at: null, vote: null, o: null, readyAt: null, pick: null, obj: null, pickAt: null, hidden: false };
  let snapLast = null;
  let model = null;
  let heard = null;
  let cheered = null;

  function again() {
    if (snapLast) update(snapLast);
  }

  function toggleFile() {
    local.hidden = !local.hidden;
    cue.play('toggle');
    again();
  }

  function setReady() {
    const m = model;
    if (!m || !m.canReady) return;
    local.readyAt = m.starts;
    cue.play('send');
    engine.act({ type: 'ready', r: m.r });
    again();
  }

  function pick(slot) {
    const m = model;
    if (!m || !m.canVote) return;
    local.pick = local.pick === slot ? null : slot;
    cue.play('tap');
    again();
  }

  function pickObj(i) {
    const m = model;
    if (!m || !m.canVote) return;
    local.obj = local.obj === i ? null : i;
    cue.play('tap');
    again();
  }

  function cast() {
    const m = model;
    if (!m || !m.canVote || !Number.isInteger(local.pick)) return;
    local.at = m.voteAt;
    local.vote = local.pick;
    local.o = Number.isInteger(local.obj) ? local.obj : null;
    cue.play('send');
    const action = { type: 'vote', r: m.r, target: local.pick };
    if (Number.isInteger(local.obj)) action.o = local.obj;
    engine.act(action);
    again();
  }

  const paintHead = memo((m) =>
    h(
      'div',
      { class: 'game-head' },
      h('span', { class: 'chip chip-static', text: `Case ${m.r} of ${m.rounds}` }),
      h('span', { class: 'chip chip-static ab-setchip', text: `${m.emoji} ${m.name}` }),
      h('span', { class: 'game-count', text: m.label }),
      timer(m.ends - m.span, m.ends, m.timerLabel),
    ),
  );

  const paintScene = memo((m) =>
    h(
      'div',
      { class: ['ab-scene', `is-${m.phase}`] },
      m.phase === 'brief' ? h('p', { class: 'ab-intro muted', text: m.intro }) : null,
      h('p', { class: 'ab-scream', text: m.scream }),
      h('p', { class: ['ab-banner', m.culprit ? 'is-culprit' : null], text: m.banner }),
    ),
  );

  const paintFile = memo((m) => {
    if (m.phase === 'reveal') return null;
    if (!m.file) {
      return h('div', { class: 'ab-nofile' }, h('span', { class: 'ab-nofile-icon', text: '🗂️', attrs: { 'aria-hidden': 'true' } }), h('p', { text: m.waiting ? "You'll get a case file when the next case starts." : "You're watching. Case files are only for the suspects." }));
    }
    const f = m.file;
    const hideBtn = button(m.hidden ? 'Show my file' : 'Hide', { variant: 'ghost', size: 'sm', key: 'ab-hide', on: toggleFile, attrs: { 'aria-pressed': m.hidden ? 'true' : 'false' } });
    if (m.hidden) return h('div', { class: ['ab-file', 'is-closed'] }, h('span', { class: 'ab-file-tab', text: 'CASE FILE' }), h('p', { class: 'ab-file-shut', text: 'Your case file is closed.' }), hideBtn);
    return h(
      'article',
      { class: ['ab-file', f.culprit ? 'is-culprit' : 'is-innocent'], attrs: { 'aria-label': 'Your secret case file' } },
      h('div', { class: 'ab-file-top' }, h('span', { class: 'ab-file-tab', text: 'CASE FILE' }), hideBtn),
      h('span', { class: 'ab-stamp', text: f.culprit ? 'CULPRIT' : 'CONFIDENTIAL', attrs: { 'aria-hidden': 'true' } }),
      h('p', { class: 'ab-file-name' }, h('strong', { text: f.char }), h('span', { class: 'ab-file-role', text: `, ${f.role}` })),
      h('p', { class: 'ab-traits' }, f.traits.filter(Boolean).map((t) => h('span', { class: 'ab-trait', text: t }))),
      f.culprit ? h('p', { class: 'ab-culprit-line', text: 'You did it. Nobody can know.' }) : null,
      f.crime ? h('p', { class: 'ab-line', text: f.crime }) : null,
      h(
        'table',
        { class: 'ab-timeline', attrs: { 'aria-label': 'Where you were' } },
        h('tbody', null, f.timeline.map((row) => h('tr', { class: row.key ? 'is-key' : null }, h('th', { text: row.time, attrs: { scope: 'row' } }), h('td', { text: row.cover ? `${row.room} (say: ${row.cover})` : row.room })))),
      ),
      f.clues.length ? h('ul', { class: 'ab-clues', attrs: { 'aria-label': 'Your private clues' } }, f.clues.map((c) => h('li', { class: 'ab-line', text: c }))) : null,
      f.cover ? h('p', { class: 'ab-line is-cover', text: f.cover }) : null,
      f.point ? h('p', { class: 'ab-line', text: f.point }) : null,
    );
  });

  const paintBoards = memo((m) =>
    h(
      'div',
      { class: 'ab-boards' },
      h('section', { class: 'ab-board card', attrs: { 'aria-label': 'Suspects' } }, h('h3', { class: 'ab-board-title', text: '🕵️ Suspects' }), h('ul', { class: 'ab-suspects' }, m.seats.map(seatChip))),
      h(
        'section',
        { class: 'ab-board ab-evidence card', attrs: { 'aria-label': 'Evidence board' } },
        h('h3', { class: 'ab-board-title', text: '📌 Evidence board' }),
        m.evidence.length ? h('ol', { class: 'ab-pins' }, m.evidence.map((e) => h('li', { class: ['ab-pin', `is-${e.kind}`], vars: { '--tilt': `${((e.i % 3) - 1) * 1.2}deg` }, text: e.text }))) : h('p', { class: 'muted', text: 'No evidence yet.' }),
      ),
    ),
  );

  function votePanel(m) {
    const picks = m.seats.filter((s) => !s.isMe);
    return h(
      'div',
      { class: 'ab-vote' },
      h(
        'div',
        { class: 'ab-vote-grid', attrs: { role: 'group', 'aria-label': 'Vote for the culprit' } },
        picks.map((s) =>
          h(
            'button',
            {
              class: ['ab-pick', 'spot', m.sel === s.slot ? 'is-on' : null, s.gone ? 'is-gone' : null],
              type: 'button',
              disabled: !m.canVote,
              dataset: { key: `ab-vote-${s.slot}` },
              attrs: { 'aria-pressed': m.sel === s.slot ? 'true' : 'false', 'aria-label': `Accuse ${s.char}, played by ${s.name}` },
              on: { click: () => pick(s.slot) },
            },
            profileButton(s, 'sm'),
            h('span', { class: 'ab-pick-char', text: s.char }),
            h('span', { class: 'ab-pick-who', text: s.name }),
          ),
        ),
      ),
      h('p', { class: 'ab-vote-sub muted', text: 'Bonus: which object did it? (optional)' }),
      h(
        'div',
        { class: 'ab-objs', attrs: { role: 'group', 'aria-label': 'Guess the object' } },
        m.objects.map((o) =>
          h(
            'button',
            {
              class: ['ab-obj', 'spot', m.obj === o.i ? 'is-on' : null],
              type: 'button',
              disabled: !m.canVote,
              dataset: { key: `ab-obj-${o.i}` },
              attrs: { 'aria-pressed': m.obj === o.i ? 'true' : 'false' },
              on: { click: () => pickObj(o.i) },
              text: o.name,
            },
          ),
        ),
      ),
      m.canVote ? button('Lock in vote', { variant: 'primary', key: 'ab-cast', disabled: !Number.isInteger(m.sel), on: cast }) : h('p', { class: 'ab-voted', text: m.iVoted ? 'Your vote is in.' : 'Only suspects vote this case.' }),
    );
  }

  function revealCard(m) {
    const rv = m.reveal;
    return h(
      'div',
      { class: ['reveal-card', 'ab-reveal', rv.caught ? 'is-caught' : 'is-escaped'] },
      h('p', { class: 'ab-reveal-head fx-display', text: headline(m) }),
      rv.culprit
        ? h(
            'div',
            { class: 'ab-unmask' },
            profileButton(rv.culprit, 'md'),
            h('span', { class: 'ab-unmask-name', text: `${rv.culprit.char} (${nameOf(rv.culprit)})` }),
            h('span', { class: 'ab-unmask-stamp', text: rv.caught ? 'CAUGHT' : 'ESCAPED', attrs: { 'aria-hidden': 'true' } }),
          )
        : null,
      h('p', { class: 'ab-line', text: `It happened in the ${rv.room} at ${rv.time} with ${rv.object}.` }),
      rv.cover ? h('p', { class: 'ab-line muted', text: `Their cover story was the ${rv.cover}.` }) : null,
      rv.objRight.length ? h('p', { class: 'ab-line', text: `Named the object: ${rv.objRight.map((s) => nameOf(s)).join(', ')}` }) : null,
      rv.tally.length
        ? h(
            'ul',
            { class: 'ab-tally', attrs: { 'aria-label': 'Votes' } },
            rv.tally.map((t) =>
              h(
                'li',
                { class: ['ab-bar', t.isCulprit ? 'is-culprit' : null], vars: { '--w': `${Math.round((t.count / rv.max) * 100)}%` } },
                h('span', { class: 'ab-bar-name', text: `${t.char} (${nameOf(t)})` }),
                h('span', { class: 'ab-bar-count fx-num', text: plural(t.count, 'vote', 'votes') }),
              ),
            ),
          )
        : m.note
          ? null
          : h('p', { class: 'muted', text: 'Nobody voted this case.' }),
      rv.timelines.length
        ? h(
            'table',
            { class: 'ab-alibis', attrs: { 'aria-label': 'Where everyone really was' } },
            h('thead', null, h('tr', null, h('th', { text: 'Suspect' }), m.times.map((t, i) => h('th', { class: i === rv.crimeTime ? 'is-key' : null, text: t })))),
            h('tbody', null, rv.timelines.map((row) => h('tr', { class: row.isCulprit ? 'is-culprit' : null }, h('th', { text: row.char, attrs: { scope: 'row' } }), row.rooms.map((x, i) => h('td', { class: i === rv.crimeTime ? 'is-key' : null, text: x }))))),
          )
        : null,
      rv.gains.length ? h('ul', { class: 'reveal-got' }, rv.gains.map((g) => h('li', { class: ['reveal-guess', g.seat.isMe ? 'is-me' : null] }, profileButton(g.seat, 'xs'), h('span', { class: 'reveal-name', text: nameOf(g.seat) }), h('span', { class: 'reveal-pts fx-num', text: `+${g.pts}` })))) : null,
    );
  }

  const paintAct = memo((m) => {
    if (m.phase === 'talk' && m.playing) {
      return h('div', { class: 'ab-ready' }, m.canReady ? button(m.lastTalk ? 'Ready to vote' : 'Ready for more evidence', { variant: 'primary', key: 'ab-ready', on: setReady }) : h('p', { class: 'ab-voted', text: 'You are ready. Waiting for the others...' }));
    }
    if (m.phase === 'vote') return votePanel(m);
    if (m.phase === 'reveal' && m.reveal) return revealCard(m);
    return null;
  });

  const paintFoot = memo((m) => h('span', { class: 'foot-text', text: m.text }));
  const paintScores = memo((m) => scoreBoard(m.rows, { empty: 'Points show up here after each case.', label: 'Points this game', max: BOARD_MAX }));

  function update(next) {
    snapLast = next;
    const m = alibi.model(next, local);
    model = m;
    if (!m) {
      fileBox.replaceChildren(h('p', { class: 'waiting', text: 'Setting the scene...' }));
      return;
    }
    if (m.voteAt !== local.pickAt) {
      local.pickAt = m.voteAt;
      local.pick = null;
      local.obj = null;
    }
    const strip = (s) => ({ slot: s.slot, id: s.id, name: s.name, initials: s.initials, hue: s.hue, avatar: s.avatar, isMe: s.isMe, present: s.present, char: s.char, role: s.role, traits: s.traits, ready: s.ready, voted: s.voted, gone: s.gone, isCulprit: s.isCulprit });
    paintHead(head, { r: m.r, rounds: m.rounds, emoji: m.setting.emoji, name: m.setting.name, label: phaseLabel(m), ends: m.ends, span: m.span, timerLabel: timerLabel(m) });
    paintScene(scene, { phase: m.phase, intro: m.setting.intro, scream: m.scream, banner: bannerText(m), culprit: m.role === 'culprit' && m.phase !== 'reveal' });
    paintFile(fileBox, { phase: m.phase, file: m.file, waiting: m.waiting, hidden: local.hidden });
    paintBoards(boards, { seats: m.seats.map(strip), evidence: m.evidence });
    paintAct(act, {
      phase: m.phase,
      playing: m.playing,
      canReady: m.canReady,
      lastTalk: m.lastTalk,
      canVote: m.canVote,
      iVoted: m.iVoted,
      sel: m.canVote ? local.pick : m.myVote,
      obj: m.canVote ? local.obj : m.myObj,
      seats: m.seats.map(strip),
      objects: m.objects,
      reveal: m.reveal ? { ...m.reveal, culprit: m.reveal.culprit ? strip(m.reveal.culprit) : null, tally: m.reveal.tally.map((t) => ({ ...strip(t), count: t.count })), timelines: m.reveal.timelines.map((t) => ({ char: t.char, isCulprit: t.isCulprit, rooms: t.rooms })), objRight: m.reveal.objRight.map(strip), gains: m.reveal.gains.map((g) => ({ seat: strip(g.seat), pts: g.pts })) } : null,
      note: m.note,
      times: m.times,
      r: m.r,
    });
    paintFoot(foot, { text: footText(m) });
    foot.classList.toggle('is-good', m.phase === 'reveal' && m.gained > 0);
    paintScores(scores, { rows: boardRows(next, null) });
    el.dataset.phase = m.phase;
    el.classList.toggle('is-culprit', m.role === 'culprit' && m.phase !== 'reveal' && !local.hidden);
    const first = heard === null;
    const { now, cues: list } = alibiMoments(heard, m);
    heard = now;
    for (const c of list) if (c && c.name) cue.play(c.name, c.opts);
    if (wonCase(m) && cheered !== m.r) {
      cheered = m.r;
      if (!first && fx && typeof fx.confetti === 'function') fx.confetti(40);
      const card = act.querySelector('.ab-reveal');
      if (card && !first) cue.burst(card, { count: 14, emoji: m.role === 'culprit' ? ['🕯️', '🎭'] : ['🔍', '🎉'] });
    }
  }

  return {
    el,
    update,
    destroy() {
      snapLast = null;
    },
  };
}

import pitch, { NAME_MAX, SLOGAN_MAX, PREP_MS, VOTE_MS, REVEAL_MS, inkKey as pitchInkKey, seatInk } from '../games/pitch.js';
import { GRID_W, GRID_H, SIZES, SIZE_NAMES, CUSTOM, FILL, encodeParts, decodeStroke, quantise, strokeOn as inkStroke, fillOn, paintInk, createPainter } from '../games/ink.js';
import { fillTool, markTool, flagModel, flagButton, flagDrawing, tintOfPen, pickTint, HIDDEN_TEXT } from './draw.js';
import { createPalette, dropTool, pixelAt, canvasPixel } from './palette.js';
import { decodeAll, inkSig, newSheet, emptySheet, refit, restoreSheet, writeSheet, sheetStale } from './telephone.js';
import { textFlag } from '../ui/report.js';
import { h, memo, timer, profileButton, button, plural } from '../ui/dom.js';

export const SCALE = 2;
export const MINI_SCALE = 1;
export const WRITE_GAP_MS = 700;
export const TEXT_GAP_MS = 1200;
export const FLUSH_LEFT_MS = 1000;
export const TICK_MS = 400;
export const SHEET = '/activity/css/pitch.css';

const QUIET = { play() {}, burst() {}, float() {} };

function nameOfFace(p) {
  return p ? (p.isMe ? 'You' : p.name) : 'Someone';
}

export function headline(m) {
  if (m.phase === 'make') {
    if (m.making) return m.mineDone ? 'Locked in! Waiting for the other makers.' : "Make three secret pieces for other people's products.";
    if (m.waiting) return "You joined mid-round. You'll still get to vote on every pitch!";
    return 'The makers are busy inventing things…';
  }
  if (m.phase === 'prep') return m.cur && m.cur.mine ? "You're up next! Here's what you're selling." : `Next up: ${m.cur ? m.cur.presenter.name : 'a pitcher'}`;
  if (m.phase === 'pitch') return m.cur && m.cur.mine ? 'Sell it! Pitch your product out loud.' : `${m.cur ? m.cur.presenter.name : 'Someone'} is pitching. Listen up!`;
  if (m.phase === 'vote') {
    if (m.canVote) return 'Which pitch would you invest in?';
    return m.iVoted ? 'Vote in! Waiting for the other investors.' : 'The investors are voting…';
  }
  if (m.phase === 'reveal') return 'The investors have spoken!';
  if (m.phase === 'lost') return 'Not enough players to keep pitching.';
  return '';
}

export function footText(m) {
  if (m.phase === 'lost') return 'Heading to the results in a moment.';
  if (m.phase === 'make') {
    if (m.pass) return 'Everyone is done! Shuffling the pieces…';
    const left = Math.max(0, m.needCount - m.doneCount);
    if (m.making) return m.mineDone ? `Waiting for ${plural(left, 'maker', 'makers')}…` : `${m.doneCount} of ${plural(m.needCount, 'maker', 'makers')} done. Your pieces go to other pitchers.`;
    return `${plural(m.needCount, 'maker is', 'makers are')} working. ${m.doneCount} done.`;
  }
  if (m.phase === 'prep') return `Pitch ${m.at + 1} of ${m.total}. Get ready!`;
  if (m.phase === 'pitch') return m.cur && m.cur.mine ? 'Tap Done pitching when you finish.' : `Pitch ${m.at + 1} of ${m.total}.`;
  if (m.phase === 'vote') return `${m.voted} of ${plural(m.voters, 'investor', 'investors')} voted.${m.decks.some((d) => d.mine) ? " You can't invest in your own pitch." : ''}`;
  if (m.phase === 'reveal') return m.gain ? `You earned +${m.gain} this round!` : 'Nice pitching, everyone.';
  return '';
}

export function creditLine(e) {
  const by = (f, label, house) => (f ? `${label} by ${f.isMe ? 'you' : f.name}` : `${label} ${house}`);
  const text = [by(e.makers && e.makers.n, 'name', 'from the house'), by(e.makers && e.makers.d, 'sketch', 'missing'), by(e.makers && e.makers.s, 'slogan', 'from the house')].join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function pitchMoments(was, m) {
  const key = `${m.run}:${m.r}:${m.phase}:${m.at}`;
  const now = { key, done: m.doneCount, voted: m.voted };
  if (!was) return { now, cues: [] };
  const cues = [];
  if (key !== was.key) {
    if (m.phase === 'make') cues.push(m.making ? 'turn' : 'whoosh');
    else if (m.phase === 'prep') cues.push(m.cur && m.cur.mine ? 'turn' : 'whoosh');
    else if (m.phase === 'pitch') cues.push('start');
    else if (m.phase === 'vote') cues.push('whoosh');
    else if (m.phase === 'reveal') cues.push(m.decks.some((d) => d.mine && d.win) ? 'win' : 'reveal');
    else if (m.phase === 'lost') cues.push('leave');
  } else if (m.phase === 'make' && m.doneCount > was.done && !m.pass) {
    cues.push('tap');
  } else if (m.phase === 'vote' && m.voted > was.voted) {
    cues.push('tap');
  }
  return { now, cues };
}

function contextOf(canvas) {
  try {
    return typeof canvas.getContext === 'function' ? canvas.getContext('2d', { willReadFrequently: true }) : null;
  } catch {
    return null;
  }
}

function paintStrokes(ctx, strokes, painter = null, scale = SCALE) {
  if (!ctx) return;
  if (painter) painter.paint(ctx, strokes);
  else paintInk(ctx, strokes, scale);
}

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

function slim(e) {
  if (!e) return null;
  const { ink, ...rest } = e;
  return { ...rest, sig: Array.isArray(ink) ? inkSig(ink) : '' };
}

export function createPitchView({ engine, fx, toast, win, cues }) {
  const cue = cues && typeof cues.play === 'function' ? cues : QUIET;
  const say = typeof toast === 'function' ? toast : () => {};
  const w = win || globalThis;
  addSheet(w.document || (typeof document !== 'undefined' ? document : null), '/activity/css/pitch.css', 'data-pitch-sheet');
  const el = h('section', { class: 'game game-pitch', attrs: { 'aria-label': 'Frankenpitch' } });
  const head = h('div', { class: 'fp-headwrap' });
  const task = h('div', { class: 'fp-task', attrs: { 'aria-live': 'polite' } });

  const canvas = h('canvas', { class: 'ink-canvas', attrs: { width: GRID_W * SCALE, height: GRID_H * SCALE, role: 'img', 'aria-label': 'Your sketch' } });
  const paper = h('div', { class: 'paper fp-paper' }, canvas);
  const ctx = contextOf(canvas);
  const painter = createPainter(SCALE);
  const pen = { c: 1, z: 1, fill: false, drop: false };
  const palette = createPalette({ pen, onPick: (t) => setPen(pickTint(t)) });
  const sizes = SIZES.map((z, i) =>
    h(
      'button',
      {
        class: ['size', i === pen.z ? 'is-on' : null],
        type: 'button',
        dataset: { key: `size-${i}` },
        vars: { '--dot': `${Math.max(4, Math.min(26, z))}px` },
        attrs: { 'aria-label': `${SIZE_NAMES[i]} pen`, 'aria-pressed': i === pen.z ? 'true' : 'false', title: SIZE_NAMES[i] },
        on: { click: () => setPen({ z: i, fill: false, drop: false }) },
      },
      h('span', { class: 'size-dot', attrs: { 'aria-hidden': 'true' } }),
    ),
  );
  const fillBtn = fillTool(pen.fill, () => setPen({ fill: !pen.fill, drop: false }));
  const dropBtn = dropTool(pen.drop, () => setPen({ drop: !pen.drop }));
  const undoBtn = button('Undo', { variant: 'ghost', size: 'sm', key: 'undo', on: () => undo() });
  const redoBtn = button('Redo', { variant: 'ghost', size: 'sm', key: 'redo', on: () => redo() });
  const clearBtn = button('Clear', { variant: 'ghost', size: 'sm', key: 'clear', on: () => clearAll() });
  const tools = h(
    'div',
    { class: 'draw-tools', attrs: { role: 'toolbar', 'aria-label': 'Drawing tools' } },
    palette.el,
    palette.pop,
    h('div', { class: 'tool-row' }, h('div', { class: 'sizes' }, sizes, fillBtn, dropBtn), h('div', { class: 'tool-actions' }, undoBtn, redoBtn, clearBtn)),
  );
  const board = h('div', { class: 'draw-board fp-pad' }, paper, tools);

  const inputs = {
    n: h('input', {
      class: 'word-input fp-input',
      dataset: { key: 'fp-name' },
      attrs: { type: 'text', maxlength: NAME_MAX, autocomplete: 'off', autocapitalize: 'words', spellcheck: 'false', enterkeyhint: 'next', 'aria-label': 'Product name', placeholder: 'Name a product' },
    }),
    s: h('input', {
      class: 'word-input fp-input',
      dataset: { key: 'fp-slogan' },
      attrs: { type: 'text', maxlength: SLOGAN_MAX, autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'done', 'aria-label': 'Slogan', placeholder: 'Write a catchy slogan' },
    }),
  };
  const sparks = { n: h('p', { class: 'fp-spark' }), d: h('p', { class: 'fp-spark' }), s: h('p', { class: 'fp-spark' }) };
  const rerolls = {
    n: button('New idea', { variant: 'ghost', size: 'sm', key: 'fp-reroll-n', on: () => reroll('n') }),
    d: button('New idea', { variant: 'ghost', size: 'sm', key: 'fp-reroll-d', on: () => reroll('d') }),
    s: button('New idea', { variant: 'ghost', size: 'sm', key: 'fp-reroll-s', on: () => reroll('s') }),
  };
  const saved = { n: h('span', { class: 'fp-saved', attrs: { 'aria-live': 'polite' } }), s: h('span', { class: 'fp-saved', attrs: { 'aria-live': 'polite' } }) };
  const piece = (kind, num, label, body) =>
    h(
      'div',
      { class: ['fp-piece', 'card', 'glass', `fp-piece-${kind}`], dataset: { piece: kind } },
      h('div', { class: 'fp-piece-head' }, h('span', { class: 'fp-piece-num', text: String(num), attrs: { 'aria-hidden': 'true' } }), h('strong', { class: 'fp-piece-label', text: label }), saved[kind] || null),
      h('div', { class: 'fp-spark-row' }, sparks[kind], rerolls[kind]),
      body,
    );
  const doneBtn = button('Done!', { variant: 'primary', size: 'lg', key: 'fp-done', on: () => finishMaking() });
  const editBtn = button('Keep editing', { variant: 'ghost', key: 'fp-edit', on: () => keepMaking() });
  const make = h(
    'div',
    { class: 'fp-make fp-off' },
    h('div', { class: 'fp-pieces' }, piece('n', 1, 'Product name', inputs.n), piece('d', 2, 'Sketch', board), piece('s', 3, 'Slogan', inputs.s)),
    h('div', { class: 'fp-done-row' }, doneBtn, editBtn),
  );
  const stage = h('div', { class: 'fp-stagewrap' });
  const gallery = h('div', { class: 'fp-gallerywrap' });
  const foot = h('div', { class: 'game-foot', attrs: { role: 'status', 'aria-live': 'polite' } });
  el.append(head, task, make, stage, gallery, foot);

  const mine = newSheet();
  const local = { key: null, d: null };
  const flagged = new Set();
  const sent = { n: null, s: null };
  let textKey = null;
  let redoStack = [];
  let cur = null;
  let model = null;
  let snap = null;
  let writeTimer = null;
  let textTimer = null;
  let lastWrite = 0;
  let heard = null;
  let warned = null;
  let ticker = null;
  let gone = false;
  let shownInk = null;
  let cheered = null;

  function later(fn, ms) {
    return typeof w.setTimeout === 'function' ? w.setTimeout(fn, ms) : null;
  }

  function stop(id) {
    if (id !== null && typeof w.clearTimeout === 'function') w.clearTimeout(id);
  }

  function setPen(p) {
    Object.assign(pen, p);
    palette.mark(pen);
    sizes.forEach((b, i) => markTool(b, !pen.fill && !pen.drop && i === pen.z));
    markTool(fillBtn, pen.fill && !pen.drop);
    markTool(dropBtn, pen.drop);
    board.classList.toggle('is-filling', pen.fill && !pen.drop);
    board.classList.toggle('is-dropping', pen.drop);
  }

  function stepKey(m) {
    return `${m.run}:${m.r}:${m.k}`;
  }

  function canMake() {
    return Boolean(model && model.phase === 'make' && model.making && !model.mineDone && !model.pass);
  }

  function canDraw() {
    return canMake() && mine.key === stepKey(model);
  }

  function paintMine() {
    paintStrokes(ctx, cur ? mine.shown.concat([cur]) : mine.shown, painter);
  }

  function release(id) {
    if (id === undefined || id === null || typeof canvas.releasePointerCapture !== 'function') return;
    try {
      canvas.releasePointerCapture(id);
    } catch {
      return;
    }
  }

  function samePointer(e) {
    return !cur || cur.id === undefined || !e || e.pointerId === undefined || e.pointerId === cur.id;
  }

  function pointOf(e) {
    const r = canvas.getBoundingClientRect();
    if (!r || !r.width || !r.height) return null;
    return quantise(((e.clientX - r.left) / r.width) * GRID_W, ((e.clientY - r.top) / r.height) * GRID_H);
  }

  function sample(e) {
    const at = canvasPixel(canvas, e);
    const hex = at ? pixelAt(ctx, at[0], at[1]) : null;
    if (!hex) return;
    palette.take(hex);
    setPen({ drop: false, fill: false });
  }

  function fillAt(p) {
    const parts = encodeParts({ ...tintOfPen(pen), z: FILL, pts: [p] });
    const s = parts.length ? decodeStroke(parts[0]) : null;
    if (!s) return;
    paintMine();
    if (fillOn(ctx, s, SCALE) === 0) return;
    redoStack = [];
    mine.strokes.push(s);
    if (refit(mine, model.k, model.budget)) paintMine();
    queueWrite();
  }

  function onDown(e) {
    if (cur) commitStroke();
    if (!canDraw()) return;
    if (pen.drop) {
      e.preventDefault();
      sample(e);
      return;
    }
    const p = pointOf(e);
    if (!p) return;
    e.preventDefault();
    if (pen.fill) {
      fillAt(p);
      return;
    }
    let held = false;
    if (typeof canvas.setPointerCapture === 'function' && e.pointerId !== undefined) {
      try {
        canvas.setPointerCapture(e.pointerId);
        held = true;
      } catch {
        held = false;
      }
    }
    cur = { ...tintOfPen(pen), z: pen.z, pts: [p], id: e.pointerId, key: mine.key, held };
    inkStroke(ctx, cur, SCALE);
  }

  function onMove(e) {
    if (!cur || !samePointer(e)) return;
    if (!canDraw() || cur.key !== mine.key) {
      const id = cur.id;
      cur = null;
      release(id);
      paintMine();
      return;
    }
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      commitStroke();
      return;
    }
    e.preventDefault();
    const before = cur.pts.length;
    const evs = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
    for (const x of evs.length ? evs : [e]) {
      const p = pointOf(x);
      const last = cur.pts[cur.pts.length - 1];
      if (p && (!last || last[0] !== p[0] || last[1] !== p[1])) cur.pts.push(p);
    }
    if (cur.pts.length > before) inkStroke(ctx, cur, SCALE, before);
  }

  function onUp(e) {
    if (!cur || !samePointer(e)) return;
    commitStroke();
  }

  function commitStroke(keep = false) {
    if (!cur) return false;
    const s = cur.c === CUSTOM ? { c: cur.c, rgb: cur.rgb, z: cur.z, pts: cur.pts } : { c: cur.c, z: cur.z, pts: cur.pts };
    const { id, key, held } = cur;
    cur = null;
    if (!keep) release(id);
    if (!canDraw() || key !== mine.key) {
      paintMine();
      return false;
    }
    if (keep) cur = { ...s, pts: [s.pts[s.pts.length - 1]], id, key, held };
    redoStack = [];
    mine.strokes.push(s);
    refit(mine, model.k, model.budget);
    paintMine();
    queueWrite();
    return true;
  }

  function queueWrite() {
    if (writeTimer !== null) return;
    const wait = Math.max(0, lastWrite + WRITE_GAP_MS - Date.now());
    writeTimer = later(writeNow, wait);
    if (writeTimer === null) writeNow();
  }

  function writeNow() {
    stop(writeTimer);
    writeTimer = null;
    if (!model || model.phase !== 'make' || !model.making || !model.inkKey || mine.key !== stepKey(model)) return;
    lastWrite = Date.now();
    mine.dirty = false;
    const seat = model.seat;
    if (writeSheet(engine, (i) => pitchInkKey(seat, i), mine)) return;
    mine.dirty = true;
    if (warned === mine.key) return;
    warned = mine.key;
    cue.play('error');
    say('Your sketch did not save. Keep going, it will try again.');
  }

  function changed(fresh = false) {
    refit(mine, model.k, model.budget, fresh);
    paintMine();
    queueWrite();
  }

  function undo() {
    if (!canDraw() || cur || !mine.strokes.length) return;
    redoStack.push(mine.strokes.pop());
    changed();
  }

  function redo() {
    if (!canDraw() || cur || !redoStack.length) return;
    mine.strokes.push(redoStack.pop());
    changed();
  }

  function clearAll() {
    if (!canDraw() || cur || !mine.strokes.length) return;
    redoStack = [];
    mine.strokes = [];
    changed(true);
  }

  function sendTexts() {
    stop(textTimer);
    textTimer = null;
    if (!canMake()) return;
    for (const kind of ['n', 's']) {
      const v = inputs[kind].value;
      if (v === sent[kind]) continue;
      sent[kind] = v;
      engine.act({ type: kind === 'n' ? 'name' : 'slogan', r: model.r, t: v });
    }
  }

  function typed() {
    stop(textTimer);
    textTimer = later(sendTexts, TEXT_GAP_MS);
  }

  function onEnter(kind, e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    sendTexts();
    if (kind === 'n' && typeof inputs.s.focus === 'function') inputs.s.focus();
  }

  for (const kind of ['n', 's']) {
    inputs[kind].addEventListener('input', typed);
    inputs[kind].addEventListener('blur', sendTexts);
    inputs[kind].addEventListener('keydown', (e) => onEnter(kind, e));
  }

  function reroll(kind) {
    if (!canMake() || !model.rerolls[kind]) return;
    cue.play('pop');
    engine.act({ type: 'reroll', r: model.r, kind });
  }

  function finishMaking() {
    if (!canMake()) return;
    if (cur) commitStroke();
    writeNow();
    stop(textTimer);
    textTimer = null;
    sent.n = inputs.n.value;
    sent.s = inputs.s.value;
    cue.play('send');
    engine.act({ type: 'done', r: model.r, n: inputs.n.value, s: inputs.s.value });
    refresh();
  }

  function keepMaking() {
    if (!model || model.phase !== 'make' || !model.mineDone || model.pass) return;
    cue.play('toggle');
    engine.act({ type: 'edit', r: model.r });
  }

  function endPitch() {
    if (!model || model.phase !== 'pitch' || !model.cur || !model.cur.mine) return;
    cue.play('send');
    engine.act({ type: 'end', r: model.r, at: model.at });
  }

  function vote(i) {
    const d = model && model.decks.find((x) => x.i === i);
    if (!d || !d.canVote) return;
    local.key = model.voteKey;
    local.d = i;
    cue.play('coin');
    engine.act({ type: 'vote', r: model.r, d: i });
    refresh();
  }

  function flag(item) {
    if (!snap || !item) return;
    flagDrawing({ engine, snap, game: 'pitch', item, local: flagged, toast, after: () => update(engine.snapshot()) });
  }

  function onKeys(e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const tag = e.target && e.target.tagName ? String(e.target.tagName).toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || (e.target && e.target.isContentEditable)) return;
    const k = String(e.key || '').toLowerCase();
    if (k === 'z' && !e.shiftKey) {
      e.preventDefault();
      undo();
    } else if ((k === 'z' && e.shiftKey) || k === 'y') {
      e.preventDefault();
      redo();
    }
  }
  if (typeof w.addEventListener === 'function') w.addEventListener('keydown', onKeys);
  canvas.addEventListener('pointerdown', onDown);
  const holdPage = (e) => {
    if ((cur || canDraw()) && e.cancelable) e.preventDefault();
  };
  canvas.addEventListener('touchstart', holdPage, { passive: false });
  canvas.addEventListener('touchmove', holdPage, { passive: false });
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('lostpointercapture', onUp);
  const lifted = (e) => onUp(e);
  if (typeof w.addEventListener === 'function') {
    w.addEventListener('pointerup', lifted);
    w.addEventListener('pointercancel', lifted);
  }

  const paintHead = memo((m) =>
    h(
      'div',
      { class: 'game-head' },
      h('span', { class: 'chip chip-static', text: m.phase === 'lost' ? 'Frankenpitch' : `Round ${m.r + 1} of ${m.rounds}` }),
      m.count ? h('span', { class: 'game-count', text: m.count }) : null,
      m.pass ? h('span', { class: 'game-count', text: 'Wrapping up…' }) : m.ends ? timer(m.from, m.ends, m.label) : null,
    ),
  );

  const paintTask = memo((m) =>
    h(
      'div',
      { class: ['fp-task-card', `is-${m.phase}`] },
      h('p', { class: 'fp-lead', text: m.text }),
      m.note === 'host' ? h('p', { class: 'notice', text: 'The host changed, so voting starts again. Vote again!' }) : null,
      m.makers.length
        ? h(
            'ul',
            { class: 'fp-makers', attrs: { 'aria-label': 'Makers' } },
            m.makers.map((x) => h('li', { class: ['fp-maker', x.done ? 'is-done' : null] }, profileButton(x.p, 'xs'), h('span', { class: 'fp-maker-name', text: nameOfFace(x.p) }), x.done ? h('span', { class: 'fp-maker-check', text: '✓', attrs: { 'aria-label': 'done' } }) : null)),
          )
        : null,
    ),
  );

  function textReport(ref, by, me) {
    if (!ref || by === me || by === null) return null;
    return textFlag(engine, ref, { toast, corner: true });
  }

  function productCard(e, me, opts = {}) {
    return h(
      'article',
      { class: ['fp-product', opts.mini ? 'is-mini' : null, opts.picked ? 'is-picked' : null, opts.win ? 'is-win' : null], dataset: { deck: e.i } },
      opts.win ? h('span', { class: 'fp-stamp', text: 'Best pitch', attrs: { 'aria-hidden': 'true' } }) : null,
      h('div', { class: 'fp-name-row has-flag' }, h('h3', { class: 'fp-name', text: e.name }), textReport(e.nameRef, e.nameBy, me)),
      h(
        'div',
        { class: ['paper', 'fp-frame', e.hidden ? 'is-hidden' : null] },
        h('canvas', { class: 'ink-canvas', dataset: { deck: e.i, scale: opts.mini ? MINI_SCALE : SCALE }, attrs: { width: GRID_W * (opts.mini ? MINI_SCALE : SCALE), height: GRID_H * (opts.mini ? MINI_SCALE : SCALE), role: 'img', 'aria-label': e.hidden ? 'Hidden sketch' : `Sketch for ${e.name}` } }),
        e.hidden ? h('p', { class: 'paper-hidden', text: HIDDEN_TEXT }) : e.blank ? h('p', { class: 'fp-blank', text: e.houseSketch ? model.houseSketch : 'Blank sketch!' }) : null,
      ),
      h('div', { class: 'fp-ribbon has-flag' }, h('span', { class: 'fp-slogan', text: e.slogan }), textReport(e.sloganRef, e.sloganBy, me)),
      h('div', { class: 'flag-slot', dataset: { flag: e.i } }),
    );
  }

  const paintStage = memo((m) => {
    if (!m) return null;
    const c = m.cur;
    return h(
      'div',
      { class: ['fp-stage', 'card', 'glass', `is-${m.phase}`, c.mine ? 'is-mine' : null] },
      h(
        'div',
        { class: 'fp-spot' },
        profileButton(c.presenter, 'lg'),
        h('div', { class: 'fp-spot-text' }, h('span', { class: 'fp-spot-label', text: m.phase === 'prep' ? 'Up next' : 'Now pitching' }), h('strong', { class: 'fp-spot-name', text: c.mine ? 'You' : c.presenter.name })),
        h('span', { class: 'game-count', text: `${m.at + 1} of ${m.total}` }),
      ),
      c.veiled ? h('p', { class: 'fp-veil', text: 'The mash-up is a surprise. Wait for the pitch!' }) : productCard(c, m.me),
      c.mine && m.phase === 'pitch' ? h('div', { class: 'fp-done-row' }, button('Done pitching', { variant: 'primary', size: 'lg', key: 'fp-end', on: () => endPitch() })) : null,
    );
  });

  function cell(e, m) {
    const picked = m.myVote === e.i;
    const reveal = m.phase === 'reveal';
    return h(
      'div',
      { class: ['fp-cell', e.mine ? 'is-mine' : null, reveal && e.win ? 'is-win' : null] },
      productCard(e, m.me, { mini: true, picked, win: reveal && e.win }),
      h(
        'div',
        { class: 'fp-cell-foot' },
        h('span', { class: 'fp-by' }, profileButton(e.presenter, 'xs'), h('span', { class: 'fp-by-name', text: e.mine ? 'Pitched by you' : `Pitched by ${e.presenter.name}` })),
        reveal
          ? h('span', { class: 'fp-coins' }, h('span', { class: 'fp-coin fx-pop', text: `🪙 ${plural(e.votes, 'vote', 'votes')}` }), e.votes && m.gained[e.presenterSlot] ? h('span', { class: 'fp-gain fx-num', text: `+${m.gained[e.presenterSlot]}` }) : null)
          : button(e.mine ? 'Your pitch' : picked ? 'Invested!' : 'Invest', {
              variant: picked ? 'primary' : 'secondary',
              size: 'sm',
              key: `fp-vote-${e.i}`,
              disabled: !e.canVote,
              attrs: { 'aria-pressed': picked ? 'true' : 'false', 'aria-label': e.mine ? 'Your own pitch' : `Invest in ${e.name}` },
              on: () => vote(e.i),
            }),
      ),
      reveal ? h('p', { class: 'fp-credit', text: creditLine(e) }) : null,
    );
  }

  const paintGallery = memo((m) => {
    if (!m) return null;
    return h(
      'div',
      { class: ['fp-gallery', `is-${m.phase}`] },
      h('h2', { class: 'fp-gallery-title', text: m.phase === 'reveal' ? 'The results are in' : 'Pick your favorite pitch' }),
      h('div', { class: 'fp-grid' }, m.decks.map((e) => cell(e, m))),
    );
  });

  const paintFoot = memo((t) => h('span', { class: 'foot-text', text: t.text }));

  function inkSigs(list) {
    return list.map((e) => `${e.i}:${e.hidden ? 'h' : inkSig(e.ink)}`).join('|');
  }

  function paintCanvases(m) {
    const all = (m.cur && !m.cur.veiled ? [m.cur] : []).concat(m.decks);
    for (const root of [stage, gallery]) {
      for (const c of root.querySelectorAll('canvas')) {
        const e = all.find((x) => String(x.i) === c.dataset.deck);
        paintStrokes(contextOf(c), e && !e.hidden ? decodeAll(e.ink) : [], null, Number(c.dataset.scale) || SCALE);
      }
    }
  }

  function paintFlags(next, m) {
    const items = pitch.drawingsOf(next);
    const all = (m.cur && !m.cur.veiled ? [m.cur] : []).concat(m.decks);
    for (const root of [stage, gallery]) {
      for (const slot of root.querySelectorAll('.flag-slot')) {
        const e = all.find((x) => String(x.i) === slot.dataset.flag);
        const item = e && e.d ? items.find((x) => x.d === e.d) : null;
        const f = item ? flagModel(next, item, flagged) : null;
        const sig = JSON.stringify(f);
        if (slot.dataset.sig === sig) continue;
        slot.dataset.sig = sig;
        slot.replaceChildren(...[flagButton(f, () => flag(item))].filter(Boolean));
      }
    }
  }

  function syncMake(m) {
    const making = m.phase === 'make' && m.making;
    if (cur && (!canDraw() || cur.key !== stepKey(m))) {
      const id = cur.id;
      cur = null;
      release(id);
    }
    make.classList.toggle('fp-off', !making);
    board.classList.toggle('is-drawing', canDraw());
    if (!canDraw()) palette.close(false);
    if (!making) {
      mine.key = null;
      return;
    }
    const key = stepKey(m);
    if (mine.key !== key) {
      cur = null;
      warned = null;
      redoStack = [];
      emptySheet(mine, key);
      restoreSheet(mine, seatInk(snap.state, m.seat, m.k));
    }
    if (textKey !== key) {
      textKey = key;
      inputs.n.value = m.myName || '';
      inputs.s.value = m.mySlogan || '';
      sent.n = inputs.n.value;
      sent.s = inputs.s.value;
    }
    paintMine();
    if (writeTimer === null && !m.pass && sheetStale(snap.state, (i) => pitchInkKey(m.seat, i), mine, m.k)) queueWrite();
    const open = canMake();
    for (const kind of ['n', 'd', 's']) {
      const text = m.sparks ? m.sparks[kind] : '';
      if (sparks[kind].textContent !== `💡 ${text}`) sparks[kind].textContent = `💡 ${text}`;
      rerolls[kind].disabled = !open || !m.rerolls[kind];
    }
    inputs.n.disabled = !open;
    inputs.s.disabled = !open;
    saved.n.textContent = m.myName ? '✓ Saved' : '';
    saved.s.textContent = m.mySlogan ? '✓ Saved' : '';
    undoBtn.disabled = !canDraw() || !mine.strokes.length;
    redoBtn.disabled = !canDraw() || !redoStack.length;
    clearBtn.disabled = !canDraw() || !mine.strokes.length;
    doneBtn.disabled = !open;
    doneBtn.classList.toggle('fp-off', m.mineDone);
    editBtn.classList.toggle('fp-off', !m.mineDone || m.pass);
  }

  function autoFlush(m) {
    const now = typeof engine.now === 'function' ? engine.now() : Date.now();
    if (m.phase !== 'make' || !m.making || m.pass || !m.ends) return;
    if (now >= m.ends - FLUSH_LEFT_MS) {
      if (cur && cur.pts.length > 1 && canDraw()) commitStroke(true);
      if (mine.dirty) writeNow();
      sendTexts();
    }
  }

  function refresh() {
    if (snap) update(snap);
  }

  function labelOf(m) {
    if (m.phase === 'make') return 'Time left to make';
    if (m.phase === 'prep') return 'Pitch starts in';
    if (m.phase === 'pitch') return 'Pitch time left';
    if (m.phase === 'vote') return 'Time left to vote';
    if (m.phase === 'reveal') return 'Next up in';
    return 'Results in';
  }

  function fromOf(m) {
    if (m.phase === 'prep') return m.ends - PREP_MS;
    if (m.phase === 'vote') return m.ends - VOTE_MS;
    if (m.phase === 'reveal') return m.ends - REVEAL_MS;
    return m.starts;
  }

  function update(next) {
    if (gone) return;
    snap = next;
    const m = pitch.model(next, local);
    model = m;
    if (!m) {
      paintTask(task, { phase: 'none', text: 'Setting up the pitch room…', note: null, makers: [] });
      return;
    }
    const me = next.meSlot === undefined ? null : next.meSlot;
    paintHead(head, { phase: m.phase, r: m.r, rounds: m.rounds, count: m.phase === 'make' ? plural(m.needCount, 'maker', 'makers') : '', pass: m.pass, from: fromOf(m), ends: m.ends, label: labelOf(m) });
    paintTask(task, { phase: m.phase, text: headline(m), note: m.phase === 'vote' ? m.note : null, makers: m.phase === 'make' && !m.making ? m.makers : [] });
    syncMake(m);
    const stageModel = (m.phase === 'prep' || m.phase === 'pitch') && m.cur ? { phase: m.phase, at: m.at, total: m.total, me, cur: slim(m.cur) } : null;
    const decks = m.decks.map(slim);
    const galleryModel = m.phase === 'vote' || m.phase === 'reveal' ? { phase: m.phase, me, myVote: m.myVote, gained: m.gained, decks } : null;
    const a = paintStage(stage, stageModel);
    const b = paintGallery(gallery, galleryModel);
    const sig = `${m.phase}:${m.at}:${inkSigs((m.cur && !m.cur.veiled ? [m.cur] : []).concat(m.decks))}`;
    if (a || b || sig !== shownInk) paintCanvases(m);
    shownInk = sig;
    paintFlags(next, m);
    paintFoot(foot, { text: footText(m) });
    foot.classList.toggle('is-good', m.phase === 'reveal' && m.gain > 0);
    el.dataset.phase = m.phase;
    const { now, cues: list } = pitchMoments(heard, m);
    heard = now;
    list.forEach((name) => cue.play(name));
    if (list.includes('win') && cheered !== now.key) {
      cheered = now.key;
      const won = gallery.querySelector('.fp-cell.is-win');
      if (won) cue.burst(won, { count: 16, emoji: ['🪙', '📣'] });
      if (fx && typeof fx.confetti === 'function') fx.confetti(30);
    }
    autoFlush(m);
  }

  if (typeof w.setInterval === 'function') ticker = w.setInterval(() => snap && update(engine.snapshot()), TICK_MS);
  paintStrokes(ctx, [], painter);

  return {
    el,
    update,
    destroy() {
      gone = true;
      if (ticker !== null && typeof w.clearInterval === 'function') w.clearInterval(ticker);
      if (typeof w.removeEventListener === 'function') {
        w.removeEventListener('keydown', onKeys);
        w.removeEventListener('pointerup', lifted);
        w.removeEventListener('pointercancel', lifted);
      }
      stop(writeTimer);
      stop(textTimer);
      writeTimer = null;
      textTimer = null;
    },
  };
}

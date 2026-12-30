// One spoken turn (original + translation) rendered in two places:
// - the conversation feed: one block per turn, translation first
// - the face-to-face halves: each half shows only the language its reader understands
//   (partner half = langB text, my half = langA text)
import { FOREIGN_LETTER_RE, writtenBy } from './engine/lang-classifier.js';
import { textDirection } from './partner-strings.js';
import { layoutText, sizeStep } from './text-layout.js';

const joinText = (a, b) => [a, b].filter(Boolean).join(' ');
/** Japanese and Chinese have no space between two parts. */
const joinOutput = (a, b) => (/[\u3000-\u30ff\u4e00-\u9fff\uff00-\uffef]$/.test(a) ? a + b : joinText(a, b));

const SIZE_ORDER = ['s', 'm', 'l', 'xl'];
const NEAR_END_PX = 80;
const PAUSE_MS = 3000; // an interpreter waits inside a long sentence
const LONG_OUTPUT = 200; // characters; a talk without an end still gets its own blocks
const KEEP_SOUND = 10; // one minute of sound is 3.8 MB of text

function setText(el, text, lang) {
  if (el.textContent === text && el.lang === lang) return;
  el.lang = lang;
  el.dir = textDirection(lang);
  layoutText(el, text, lang);
}

const make = (tag, className) => Object.assign(document.createElement(tag), { className });

export class TurnView {
  /**
   * @param feed conversation container
   * @param mine face-to-face half read by me (langA)
   * @param partner face-to-face half read by the partner (langB)
   * @param speakerLabel (pane, turn) => string, "me" or "partner"
   * @param cueLabel () => string, shown above my newest translation ("show this to the other person")
   * @param ownPrefix (lang) => string, marks a person's own words in the face-to-face halves
   * @param buildActions (turn) => Node[] buttons for a finished turn
   * @param onFinished (turn, added) => void, a live turn got its final translation. It comes again for the same
   *   turn (same `ts`) when the translation went on after a pause: `added` is then only the new part.
   * @param onFaceChange () => void, the text shown in a half was finished or replaced
   */
  constructor({
    feed, mine, partner, speakerLabel,
    cueLabel = () => '', ownPrefix = () => '', buildActions = () => [],
    onFinished = () => {}, onFaceChange = () => {},
  }) {
    this.feed = feed;
    this.halves = { mine, partner };
    this.speakerLabel = speakerLabel;
    this.cueLabel = cueLabel;
    this.ownPrefix = ownPrefix;
    this.onFaceChange = onFaceChange;
    this.buildActions = buildActions;
    this.onFinished = onFinished;
    this.byElement = new WeakMap();
    if (typeof ResizeObserver !== 'undefined') {
      // The notice bar makes the feed shorter. Keep the newest turn in view when the reader is at the end.
      let height = feed.clientHeight;
      new ResizeObserver(() => {
        const lost = height - feed.clientHeight;
        height = feed.clientHeight;
        if (feed.scrollHeight - feed.scrollTop - feed.clientHeight <= NEAR_END_PX + Math.max(0, lost)) this.scrollToEnd();
      }).observe(feed);
    }
    this.latest = null; // newest turn that has a translation, shown large
    this.last = null; // newest turn of all, receives late audio
    this.sounding = []; // turns whose sound is kept, oldest first
    this.restoring = false;
    this.reset();
  }

  /** Ends the running turn. Finished turns stay on screen. */
  reset() {
    for (const turn of [this.inputTurn, this.outputTurn, ...(this.waiting || [])]) {
      if (turn) this._settle(turn);
    }
    this.inputTurn = null; // receives recognized speech
    this.outputTurn = null; // receives the translation
    this.tail = null; // {turn, at}: the newest finished translation, which can go on after a pause
    this.waiting = []; // turns with speech but no translation yet, oldest first
  }

  clear() {
    this.reset();
    this.last = null;
    this.latest = null;
    this.sounding = [];
    this.feed.querySelectorAll('.turn').forEach((el) => el.remove());
    this.clearFaces();
  }

  /** Empties both halves. The feed keeps every turn. */
  clearFaces() {
    for (const half of Object.values(this.halves)) {
      half.querySelectorAll('.face-line').forEach((el) => el.remove());
    }
    this.onFaceChange();
  }

  get isEmpty() {
    return !this.feed.querySelector('.turn');
  }

  setInput(text, { finished = false, pane = 'A', langA, langB } = {}) {
    let turn = this.inputTurn;
    // Speech that starts after the previous sentence ended AND its translation began is a new turn.
    if (turn && turn.inputDone && (turn.output || turn.answered || turn.pane !== pane)) turn = null;
    if (!turn) {
      turn = this._create({ pane, langA, langB });
      this.waiting = [...this.waiting, turn];
      this.inputTurn = turn;
    }
    if (turn.inputDone) {
      turn.inputHead = turn.input;
      turn.inputDone = false;
    }
    turn.pane = pane;
    turn.input = joinText(turn.inputHead, text.trim());
    turn.inputDone = finished;
    this._render(turn);
    return turn;
  }

  setOutput(text, { finished = false, pane = 'A', langA, langB } = {}) {
    // A Korean sentence can start with "Google Pay", so Latin letters tell something only at the end.
    const written = finished || FOREIGN_LETTER_RE.test(text) ? writtenBy(text, langA, langB) : '';
    const speaker = written && (written === 'A' ? 'B' : 'A'); // a translation is in the language of the other person
    if (this.outputTurn && speaker && this.outputTurn.pane !== speaker) this._giveBack();
    if (!this.outputTurn) {
      this.outputTurn = this._takeWaiting(written, speaker) || this._continueTail(speaker) || this._answer({ pane: speaker || pane, langA, langB });
    }
    const turn = this.outputTurn;
    turn.output = joinOutput(turn.outputHead, text);
    turn.outputDone = finished;
    if (finished) {
      this.outputTurn = null;
      this._settle(turn);
      if (text.trim()) {
        this.tail = { turn, at: Date.now() };
        this.onFinished(turn, text);
        this.onFaceChange();
      }
    } else {
      this._render(turn);
    }
    return turn;
  }

  /**
   * The oldest waiting turn that this translation can belong to. The model leaves some speech untranslated
   * ("um, wait"), so older turns that do not fit end here. Otherwise every later translation would slip by one.
   */
  _takeWaiting(written, speaker) {
    const fits = (t) => !speaker || t.pane === speaker;
    let at = this.waiting.findIndex((t) => fits(t) && !t.answered);
    if (at < 0) at = this.waiting.findIndex(fits);
    // The speaker of a word like "OK" was only a guess. But no translation is in the language of its original.
    if (at < 0) at = this.waiting.findIndex((t) => writtenBy(t.input, t.langA, t.langB) !== written);
    const turn = this.waiting[at];
    if (!turn) return null;
    const skipped = this.waiting.slice(0, at);
    this.waiting = this.waiting.slice(at + 1);
    turn.chunks = [...skipped.flatMap((t) => t.chunks), ...turn.chunks]; // sound that came before its text
    for (const old of skipped) {
      old.chunks = [];
      this._settle(old);
    }
    if (speaker) turn.pane = speaker;
    if (turn.chunks.length) this._keepSound(turn);
    return turn;
  }

  _continueTail(speaker) {
    const { turn, at } = this.tail || {};
    if (!turn || (speaker && turn.pane !== speaker) || Date.now() - at > PAUSE_MS || turn.output.length > LONG_OUTPUT) return null;
    turn.outputHead = turn.output;
    turn.live = true;
    return turn;
  }

  /** The interpreter speaks for itself: an answer about the picture, or "please say it again". What was said before is over. */
  _answer(place) {
    const turn = this._create(place);
    for (const asked of this.waiting) asked.answered = true;
    return turn;
  }

  /** The turn is the wrong one. It waits for its own translation again, or ends as it was before the pause. */
  _giveBack() {
    const turn = this.outputTurn;
    this.outputTurn = null;
    turn.output = turn.outputHead;
    turn.outputDone = Boolean(turn.output);
    if (turn.output) {
      this._settle(turn);
      return;
    }
    this.waiting = [turn, ...this.waiting];
    this._render(turn);
  }

  /** Lets a turn that ended without a translation receive one after all ("try again"). */
  reopen(turn) {
    if (turn.output || this.waiting.includes(turn) || !this.feed.contains(turn.dom.el)) return;
    turn.live = true;
    this.waiting = [...this.waiting, turn];
    this._render(turn);
  }

  /** Audio can arrive before, during or after its transcript. */
  addAudio(base64) {
    const turn = this.outputTurn || this.waiting[0] || this.last;
    if (!turn) return null;
    turn.chunks.push(base64);
    if (turn.chunks.length === 1) this._keepSound(turn);
    return turn;
  }

  _keepSound(turn) {
    this.sounding = [...this.sounding.filter((t) => t !== turn), turn];
    if (turn.outputDone) this._render(turn);
    if (this.sounding.length <= KEEP_SOUND) return;
    const [oldest, ...rest] = this.sounding;
    this.sounding = rest;
    oldest.chunks = [];
    this._render(oldest); // its replay button goes away
  }

  /** Adds finished turns (saved history, ready-made phrases). `showInHalves` filters the face-to-face view. */
  restore(turns, showInHalves = () => true) {
    const stick = this._isNearEnd();
    this.restoring = true; // every reading of the height makes the browser lay out the page again
    for (const saved of turns) {
      const turn = this._create(saved);
      turn.input = saved.inputText;
      turn.output = saved.outputText;
      turn.outputDone = true;
      this._settle(turn);
      if (!showInHalves(turn)) {
        turn.dom.mine.remove();
        turn.dom.partner.remove();
      }
    }
    this.restoring = false;
    this._markNow(this.halves.mine);
    this._markNow(this.halves.partner);
    if (stick) this.scrollToEnd();
    this.onFaceChange();
  }

  /** Re-applies labels and buttons after the UI language changed. */
  refresh() {
    for (const el of this.feed.querySelectorAll('.turn')) {
      const turn = this.byElement.get(el);
      el.removeAttribute('data-speaker');
      if (turn) this._render(turn);
    }
  }

  _create({ pane, langA, langB, ts = Date.now() }) {
    const el = make('article', 'turn is-waiting');
    const cue = make('p', 'turn-cue');
    const output = make('p', 'turn-output');
    const meta = make('p', 'turn-meta');
    const who = make('span', 'turn-who');
    const input = make('span', 'turn-input');
    const actions = make('div', 'turn-actions');
    output.hidden = true;
    meta.append(who, input);
    el.append(cue, output, meta, actions);

    const turn = {
      ts, pane, langA, langB,
      input: '', inputHead: '', inputDone: false, answered: false,
      output: '', outputHead: '', outputDone: false, live: true, chunks: [],
      dom: { el, cue, who, output, input, meta, actions, mine: make('p', 'face-line'), partner: make('p', 'face-line') },
    };
    this.last = turn;
    this.tail = null;
    this.byElement.set(el, turn);
    const stick = !this.restoring && this._isNearEnd();
    this.feed.append(el);
    this.halves.mine.append(turn.dom.mine);
    this.halves.partner.append(turn.dom.partner);
    if (stick) this.scrollToEnd();
    return turn;
  }

  _settle(turn) {
    turn.live = false;
    if (!turn.input && !turn.output) {
      turn.dom.el.remove();
      turn.dom.mine.remove();
      turn.dom.partner.remove();
      return;
    }
    this._render(turn);
  }

  _promote(turn) {
    if (this.latest === turn) return;
    this.latest?.dom.el.classList.remove('is-latest');
    turn.dom.el.classList.add('is-latest');
    this.latest = turn;
  }

  _render(turn) {
    const { el, cue, who, output, input, meta, actions, mine, partner } = turn.dom;
    const stick = !this.restoring && this._isNearEnd();
    const fromMe = turn.pane === 'A';
    const [inLang, outLang] = fromMe ? [turn.langA, turn.langB] : [turn.langB, turn.langA];

    if (el.dataset.speaker !== turn.pane) {
      el.dataset.speaker = turn.pane;
      const name = this.speakerLabel(turn.pane, turn);
      who.textContent = name;
      el.setAttribute('aria-label', name);
      cue.textContent = fromMe ? this.cueLabel() : '';
    }
    el.classList.toggle('is-waiting', turn.live && !turn.output);
    output.hidden = !turn.output;
    meta.hidden = !turn.input;
    setText(output, turn.output, outLang);
    setText(input, turn.input, inLang);
    if (turn.output) {
      // A growing sentence only steps down in size, so the text does not jump while it streams.
      const next = sizeStep(turn.output);
      const now = el.dataset.size;
      if (turn.outputDone || !now || SIZE_ORDER.indexOf(next) > SIZE_ORDER.indexOf(now)) el.dataset.size = next;
      if (turn.live || !this.latest || this.latest.ts <= turn.ts) this._promote(turn);
    }

    const own = fromMe ? mine : partner;
    const translated = fromMe ? partner : mine;
    setText(own, turn.input, inLang);
    setText(translated, turn.output, outLang);
    own.className = 'face-line is-own';
    own.dataset.prefix = this.ownPrefix(inLang);
    own.hidden = !turn.input;
    translated.className = `face-line is-translation${turn.live ? ' is-streaming' : ''}`;
    translated.hidden = !turn.output;
    if (!this.restoring) {
      this._markNow(this.halves.mine);
      this._markNow(this.halves.partner);
    }

    if (turn.outputDone && turn.output) actions.replaceChildren(...this.buildActions(turn));
    if (stick) this.scrollToEnd();
  }

  /** Each half shows its newest translation and its reader's newest own words. */
  _markNow(half) {
    const lines = [...half.querySelectorAll('.face-line')].reverse();
    for (const kind of ['is-translation', 'is-own']) {
      const newest = lines.find((l) => l.classList.contains(kind) && l.textContent);
      for (const l of lines) if (l.classList.contains(kind)) l.classList.toggle('is-now', l === newest);
    }
  }

  _isNearEnd() {
    const { scrollHeight, scrollTop, clientHeight } = this.feed;
    return scrollHeight - scrollTop - clientHeight <= NEAR_END_PX;
  }

  scrollToEnd() {
    if (this.isEmpty) return;
    this.feed.scrollTop = this.feed.scrollHeight;
  }
}

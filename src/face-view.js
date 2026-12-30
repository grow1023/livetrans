// Face-to-face view: two halves, each in the language of the person who reads it.
import { getHalfStrings, textDirection } from './partner-strings.js';
import { layoutText, sizeStep } from './text-layout.js';
import { halfGuide, talkButtonState } from './ui-state.js';

const STEPS = [1, 2, 3, 4, 5, 6, 7];
const HEIGHT_SHARE = { s: 1, m: 1, l: 1.2, xl: 1.45 };
const LOOK_CLASSES = ['is-live', 'is-other', 'is-busy', 'is-blocked'];

function write(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function fits(box, el) {
  if (box.scrollHeight > box.clientHeight + 1) return false;
  // With wrapping inside words off, a phrase that is too wide makes the text overflow sideways.
  el.style.overflowWrap = 'normal';
  const wide = el.scrollWidth > el.clientWidth + 1;
  el.style.overflowWrap = '';
  return !wide;
}

/** Sets --name to the largest value at which the text fits its box and no phrase is cut. */
export function fitText(box, el, name, values) {
  for (const value of values) {
    box.style.setProperty(name, value);
    if (fits(box, el)) return value;
  }
  return values.at(-1);
}

export class FaceView {
  /** @param sides {{A: {section, text, guide, note, button, label, sub}, B: {...}}} */
  constructor({ root, sides }) {
    this.root = root;
    this.sides = sides;
    this.strings = {};
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => this.fit());
      ro.observe(root);
    }
  }

  setLanguages(langA, langB) {
    this.strings = { A: getHalfStrings(langA, langB), B: getHalfStrings(langB, langA) };
    for (const side of ['A', 'B']) {
      const t = this.strings[side];
      const { section, guide, note } = this.sides[side];
      section.lang = t.lang;
      section.dir = textDirection(t.lang);
      section.setAttribute('aria-label', t.section);
      note.textContent = t.seenIn;
    }
    this.fit();
  }

  ownPrefix(lang) {
    return Object.values(this.strings).find((t) => t.lang === lang.split('-')[0])?.own || '';
  }

  render({ uiCase, activeSpeaker, holdMode }) {
    for (const side of ['A', 'B']) {
      const t = this.strings[side];
      if (!t) continue;
      const { button, label, sub, guide } = this.sides[side];
      const s = talkButtonState(side, { uiCase, activeSpeaker, holdMode, strings: t });
      button.classList.remove(...LOOK_CLASSES);
      if (s.look !== 'normal') button.classList.add(`is-${s.look}`);
      button.classList.toggle('is-hold', holdMode);
      button.setAttribute('aria-pressed', String(s.look === 'live'));
      // Only the owner of the phone can repair a blocked microphone.
      button.setAttribute('aria-disabled', String(s.look === 'blocked' && side === 'B'));
      write(label, s.label);
      write(sub, s.sub);
      const text = halfGuide(side, s.look, { uiCase, holdMode, strings: t });
      if (guide.textContent !== text) {
        layoutText(guide, text, t.lang);
        this.fit();
      }
    }
  }

  /** Runs when a turn is finished, when the view opens and on resize. Never for a streaming chunk. */
  fit() {
    if (!this.sides.A.section.offsetParent && !this.sides.B.section.offsetParent) return;
    const now = (side) => this.sides[side].text.querySelector('.is-translation.is-now');
    const share = (side) => `${HEIGHT_SHARE[sizeStep(now(side)?.textContent || '')]}fr`;
    this.root.style.setProperty('--fr-me', share('A'));
    this.root.style.setProperty('--fr-them', share('B'));
    for (const side of ['A', 'B']) {
      const { text, guide } = this.sides[side];
      fitText(text, now(side) || guide, '--fs', STEPS.map((n) => `var(--face-${n})`));
    }
  }
}

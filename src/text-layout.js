// Line breaks and size steps for translated text.
// Japanese phrase breaks: BudouX (Google, Apache-2.0).
// The package entry loads the models of every language (+144 KB gzip), so only the Japanese parts are imported.
import { model as jaModel } from '../node_modules/budoux/module/data/models/ja.js';
import { Parser } from '../node_modules/budoux/module/parser.js';

const ja = new Parser(jaModel);
const CUT = '\u0000';
const WIDE = /[ᄀ-ᇿ⺀-鿿가-힣豈-﫿︰-﹏＀-｠]/;

/** Sentences keep their trailing space, so joining them gives the original text. */
export const splitSentences = (text) =>
  text.replace(/([。？！?!]+|\.(?=\s))\s*(?=\S)/g, (m) => m + CUT).split(CUT);

/** The parser cuts 禁煙席 after 禁. A phrase of one kanji belongs to the next phrase. */
const joinLoneKanji = (parts) =>
  parts.reduce((out, p) => (/^[一-鿿]$/.test(out.at(-1) || '') ? [...out.slice(0, -1), out.at(-1) + p] : [...out, p]), []);

/** Places where a line may break. Only Japanese needs help. No lookbehind: old iOS cannot parse it. */
export const splitPhrases = (text, lang) =>
  lang === 'ja'
    ? joinLoneKanji(ja.parse(text)).flatMap((p) =>
        p.length > 10 ? p.replace(/([てで])(?=いただ|くださ|おり|もら)/g, `$1${CUT}`).split(CUT) : [p])
    : [text];

/** Fills el with <span class="s"> sentences and <wbr> break points. el.textContent stays equal to text. */
export function layoutText(el, text, lang) {
  el.replaceChildren(...splitSentences(text).map((sentence) => {
    const s = document.createElement('span');
    s.className = 's';
    splitPhrases(sentence, lang).forEach((phrase, i) => {
      if (i) s.append(document.createElement('wbr'));
      s.append(phrase);
    });
    return s;
  }));
}

/** 's' | 'm' | 'l' | 'xl' from the text length. A streaming text can only move to a smaller size. */
export function sizeStep(text) {
  const units = [...text].reduce((n, c) => n + (WIDE.test(c) ? 1 : 0.55), 0);
  return units <= 12 ? 's' : units <= 26 ? 'm' : units <= 44 ? 'l' : 'xl';
}

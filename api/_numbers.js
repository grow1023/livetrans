// Numbers as they stand on menus and signs. Used to check that a translation holds no number that is not in the original:
// a wrong price or time is worse than a line that is not translated.
const DIGIT = { 〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNIT = { 十: 10, 百: 100, 千: 1000 };
const TIMES = { 万: 1e4, 萬: 1e4, 만: 1e4, 億: 1e8, 亿: 1e8, 억: 1e8, 千: 1e3, 천: 1e3, k: 1e3, K: 1e3, rb: 1e3, ribu: 1e3, jt: 1e6, juta: 1e6, ダース: 12 };
const TOKEN = /(\d(?:[\d.,'’、 ]*\d)?|[〇零一二三四五六七八九十百千]+)\s*(万|萬|만(?!두)|億|亿|억|千|천|rb|ribu|jt|juta|ダース|[kK](?!\p{L})|割)?/gu;
const WORDS = [
  [/\b(?:one|once|first)\b/i, 1], [/\b(?:two|twice|double|second)\b/i, 2], [/\b(?:three|triple|third)\b/i, 3], [/\bfour\b/i, 4], [/\bfive\b/i, 5], [/\bsix\b/i, 6],
  [/\bseven\b/i, 7], [/\beight\b/i, 8], [/\bnine\b/i, 9], [/\bten\b/i, 10], [/\beleven\b/i, 11], [/\b(?:twelve|dozen|noon)\b|正午/i, 12], [/\bhalf\b|半額|半价|半價/i, 50], [/時半|点半|點半/, 30],
  ...['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].map((name, i) => [new RegExp(`\\b${name}[a-z]*\\b`, 'i'), i + 1]),
];
/** The zero of other scripts: Arabic, Persian, Hindi, Thai, Lao, Khmer, Burmese. */
const ZEROS = [0x660, 0x6f0, 0x966, 0xe50, 0xed0, 0x17e0, 0x1040];

// Numbers in a circle, in brackets or with a dot, all in one sign: ① ⑴ ⒈ ⓪ ⓫ ⓵ ❶ ➀ ➊ ㈠ ㉑ ㊀ ㊿. They number a dish or a set.
const ENCLOSED = /([\u2460-\u249b\u24ea-\u24ff\u2776-\u2793\u3220-\u3229\u3251-\u325f\u3280-\u3289\u32b1-\u32bf])/;
// Before a unit it is a value: ③割引 is 30%, ㊿円 is a price. But ②千円 is dish 2 for 1000.
const DISH = new RegExp(`${ENCLOSED.source}(?!\\s*(?:[円割%]|折(?!詰)|時(?![価間])))`, 'g');

function enclosedValue(sign) {
  const plain = sign.normalize('NFKC').replace(/[().]/g, '');
  if (plain !== sign) return /\d/.test(plain) ? Number(plain) : kanji(plain);
  const code = sign.codePointAt(0); // the black and the double circles have no plain form
  if (code >= 0x2776) return ((code - 0x2776) % 10) + 1;
  return code === 0x24ff ? 0 : code >= 0x24f5 ? code - 0x24f4 : code - 0x24e0;
}

/** The text without the numbers of its dishes: what is left can be a price. The ; keeps its two sides apart. */
export const withoutDish = (text) => String(text || '').replace(DISH, ' ; ').trim();

/** The same text in plain signs. $9⁹⁹ is 9.99 and not 999, and ① is the number of a set, not a part of its price. */
export function plainText(value) {
  return String(value || '').split(ENCLOSED).map((part, i) => (i % 2 ? `${part} ` : part
    .replace(/(\d)([⁰¹²³⁴-⁹]{2})(?![\d⁰¹²³⁴-⁹])/g, '$1.$2').replace(/(\d)(?=[¼-¾⅐-⅞])/g, '$1 ').normalize('NFKC')
    .replace(/\p{Nd}/gu, (c) => {
      const zero = ZEROS.find((z) => c.codePointAt(0) >= z && c.codePointAt(0) < z + 10);
      return zero ? c.codePointAt(0) - zero : c;
    }))).join('').replace(/\s+/g, ' ').trim();
}

/** 八〇〇 is 800, 千二百 is 1200. */
function kanji(text) {
  if (!/[十百千]/.test(text)) return Number([...text].map((c) => DIGIT[c]).join(''));
  let [sum, digit] = [0, 0];
  for (const c of text) {
    if (c in DIGIT) digit = DIGIT[c];
    else { sum += (digit || 1) * UNIT[c]; digit = 0; }
  }
  return sum + digit;
}

/** 1,480 and 1.480 and 1 480 are one thousand and more, 12.50 and 12,5 are not. */
function western(text) {
  const joined = text.replace(/[.,'’、 ](?=\d{3}(?!\d))/g, '');
  return [joined, ...(/[ 、]/.test(text) ? text.split(/[ 、]+/).map((part) => part.replace(/[.,'’](?=\d{3}(?!\d))/g, '')) : [])]
    .map((part) => Number(part.replace(',', '.'))).filter(Number.isFinite);
}

// The ; keeps the number away from what follows it: "① 만두" is not 1만.
const spelled = (text) => plainText(text).replace(DISH, (c) => ` ${enclosedValue(c)} ; `).replace(new RegExp(ENCLOSED, 'g'), (c) => ` ${enclosedValue(c)} `);

/** Every value that the numbers of a text can have. "12 900円" can be 12900, or the number 12 and the price 900. */
export function numbersIn(text) {
  const found = new Set();
  const clean = spelled(text);
  let before = 0; // 2万5千 is also 25000
  for (const [, digits, unit] of clean.matchAll(TOKEN)) {
    const values = /\d/.test(digits) ? western(digits) : [kanji(digits)];
    for (const value of values) {
      found.add(value);
      if (unit === '割') found.add(value * 10); // 3割 is 30 percent
      else if (unit) {
        const whole = Math.round(value * TIMES[unit] * 100) / 100;
        found.add(whole);
        found.add(before + whole);
      } else if (before) found.add(before + value);
    }
    before = unit in TIMES ? before + values[0] * TIMES[unit] : 0;
  }
  for (const [word, value] of WORDS) if (word.test(clean)) found.add(value);
  const era = /令和\s*(\d+|[一二三四五六七八九十]+)/.exec(clean);
  if (era) found.add(2018 + (Number(era[1]) || kanji(era[1])));
  for (const [, hour] of clean.matchAll(/(\d{1,2})\s*(?=時|时|点|點|시|:|h\b)/g)) if (hour > 12 && hour <= 24) found.add(hour - 12);
  if (/午後|下午|晚上|(?:\b|\d)p\.?m\b/i.test(clean)) for (const value of [...found]) if (value < 12) found.add(value + 12);
  return found;
}

/** Is every number of the translation also in the original? */
export function numbersAgree(original, translation) {
  const known = numbersIn(original);
  const clean = spelled(original);
  // 8折 means that 80 percent are paid, so it is a discount of 20 percent.
  const paid = /([\d.]+|[一二三四五六七八九])\s*折/.exec(clean);
  if (paid) {
    const share = Number(paid[1]) || kanji(paid[1]);
    const percent = share < 10 ? share * 10 : share;
    if (/할인|off|discount/i.test(translation)) { known.delete(share); known.delete(percent); known.add(100 - percent); } else known.add(percent);
  }
  // Without digits in the original small numbers are often words: ワンドリンク is 1잔.
  const dishes = [...plainText(original).matchAll(DISH)].map(([c]) => enclosedValue(c));
  const named = dishes.length ? numbersIn(translation) : null;
  const words = !/\d/.test(spelled(withoutDish(original))) && dishes.every((n) => named.has(n));
  return [...spelled(translation).matchAll(TOKEN)].every(([, digits, unit]) => {
    if (!/\d/.test(digits)) return true;
    const values = western(digits).flatMap((v) => (unit in TIMES ? [Math.round(v * TIMES[unit] * 100) / 100] : [v]));
    return values.some((v) => (words && v < 10) || known.has(v));
  });
}

/** The value of the first price that stands at the sign of its currency (980円, 八〇〇円, 1万2千円, ¥980), or of a number alone. */
export function priceBeside(text) {
  const bare = text.replace(/;/g, ' ').trim();
  const [piece] = /^[\d.,]+$/.test(bare) ? [bare] : /[\d〇零一二三四五六七八九十百千](?:[\d.,〇零一二三四五六七八九十百千万萬kK]*)\s?(?:円|元|บาท|đ|\p{Sc})|\p{Sc}\s?\d[\d.,]*/u.exec(bare) || [''];
  return Math.max(0, ...numbersIn(piece)) || null;
}

/** The price as it stands in the text, for a translation that lost it. */
export const pricePiece = (text) => /(?:[A-Z]{0,3}\p{Sc}|RM|Rp|CHF|THB)\s?\d(?:[\d.,'’]*\d)?|\d(?:[\d.,'’]*\d)?\s?(?:円|元|엔|บาท|kr|\p{Sc})/u.exec(text)?.[0] || '';

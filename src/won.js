// Prices in won. The model only reads the amount and the currency. The sum is done here with a dated rate.
const KEY = 'live-translator.rates';
const DAY_MS = 86_400_000;
const MAX_AGE_DAYS = 7; // an older rate would mislead, so the original price stays on the screen
const ASK_AGAIN_MS = 15_000;

const ageDays = (date, now) => (now - Date.parse(`${date}T00:00:00Z`)) / DAY_MS;

let failedAt = -Infinity;
let running = null;

/** The rates of today, or the saved ones while they are not too old, or null. Requests at the same time share one. */
export function loadRates(options = {}) {
  const old = savedRates(options);
  running ||= readRates(options, old).finally(() => { running = null; });
  // On a slow network nobody waits long, but the request goes on and stores its result.
  return Promise.race([running, new Promise((done) => { setTimeout(done, old ? 1000 : 4000, old); })]);
}

function savedRates({ now = Date.now(), store = globalThis.localStorage }) {
  try {
    const saved = JSON.parse(store.getItem(KEY));
    return saved?.won && ageDays(saved.date, now) < MAX_AGE_DAYS ? saved : null;
  } catch {
    return null; // storage can be blocked
  }
}

async function readRates({ fetchImpl = (...a) => fetch(...a), now = Date.now(), store = globalThis.localStorage }, old) {
  if (old && ageDays(old.date, now) < 1.2 && !(old.isPartly && now - old.at > 600_000)) return old;
  if (now - failedAt < ASK_AGAIN_MS) return old; // the translation must not wait for the rate again and again
  try {
    const resp = await fetchImpl('/api/rates', { method: 'POST', signal: AbortSignal.timeout(10_000) });
    if (resp.status === 401) return old; // before the login. The rate must be there for the first photo after it.
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const { date, won, isPartly = false } = await resp.json();
    // The spare source knows fewer currencies. Those of the last days are better than none.
    const rates = { date, won: isPartly ? { ...old?.won, ...won } : won, ...(isPartly ? { isPartly, at: now } : {}) };
    try {
      store.setItem(KEY, JSON.stringify(rates));
    } catch { /* works without storage */ }
    return rates;
  } catch {
    failedAt = now;
    return old;
  }
}

/** Won for a price, rounded the way people say it. null when it cannot be known. */
export function toWon(amount, currency, rates) {
  const rate = rates?.won?.[currency];
  if (!(amount > 0) || !(rate > 0) || currency === 'KRW') return null;
  const won = amount * rate;
  const step = won >= 10_000 ? 100 : won >= 1000 ? 10 : 1;
  return Math.max(1, Math.round(won / step) * step);
}

export const wonText = (won) => `${won.toLocaleString('ko-KR')}원`;

/** How each currency stands beside a number, before it and behind it. The code itself works for all of them. */
const SIGNS = {
  JPY: [['¥', '￥'], ['円', '엔']], CNY: [['¥', '￥', 'RMB'], ['元', '위안', '块']], TWD: [['NT$', 'NT', '$'], ['元', '위안', '대만달러', '대만 달러', '달러']],
  HKD: [['HK$', '$'], ['元', '홍콩달러', '홍콩 달러', '달러']], USD: [['US$', '$'], ['달러', '$']], EUR: [['€'], ['€', '유로']], GBP: [['£'], ['파운드']],
  THB: [['฿'], ['฿', '바트', 'บาท']], VND: [['₫'], ['₫', 'đ', '동']], IDR: [['Rp.', 'Rp'], ['루피아']], PHP: [['₱', 'P'], ['페소']], SGD: [['S$', '$'], ['싱가포르달러', '싱가포르 달러', '달러']],
  MYR: [['RM'], ['링깃']], INR: [['₹', 'Rs.', 'Rs'], ['루피']], AUD: [['A$', 'AU$', '$'], ['호주달러', '호주 달러', '달러']], CHF: [['Fr.'], ['프랑']],
};
const TIMES = { 만: 1e4, 천: 1e3, k: 1e3, K: 1e3, rb: 1e3, jt: 1e6 };
const quote = (list) => [...list].sort((a, b) => b.length - a.length).map((s) => s.replace(/[$.]/g, '\\$&')).join('|');
// What may follow the unit directly: 380엔에, 500엔부터.
const PARTICLE = '에|으로|로|부터|까지|의|이|은|을|를|씩|짜리';

function pricePattern(currency) {
  const [before, behind] = SIGNS[currency] || [[], []];
  return new RegExp(`(^|[^\\p{L}\\p{Sc}\\d.,])(?:(${quote([...before, currency])})\\s?)?(\\d(?:[\\d.,'’]*\\d)?)(?:\\s?(만|천|k|K|rb|jt))?(?:\\s?(${quote([...behind, currency])})(?=$|[^\\p{L}]|${PARTICLE})|(?![\\p{L}\\p{Sc}\\d]))`, 'gu');
}

const valueOf = (digits) => Number(digits.replace(/[.,'’](?=\d{3}(?!\d))/g, '').replace(',', '.'));

/**
 * What to write over a price: {text, plain}. null means that the original stays. `plain` is a line that is only a price.
 * Every price of the line that stands directly at the sign of its currency becomes won: "980엔(세금 포함 1,078엔)" is
 * "8,090원(세금 포함 8,890원)". When no price can be told apart for sure, the won goes behind the line.
 */
export function priceLabel({ label, amount, currency }, rates) {
  const won = toWon(amount, currency, rates);
  if (!won) return null;
  if (/^\s*\d[\d.,'’]*\s*$/.test(label)) return { text: wonText(won), plain: true };
  // "980~1,280엔": the first number has no sign, so one price in won would be half of a range.
  const range = /(\d[\d.,]*)\s*[~〜～–—-]\s*\p{Sc}?\s?(\d[\d.,]*)/u.exec(label);
  if (range && [range[1], range[2]].some((part) => valueOf(part) === amount)) return { text: label, plain: false };
  let hasAmount = false;
  const signed = [];
  const text = label.replace(pricePattern(currency), (all, start, sign, digits, times, unit) => {
    const value = Math.round(valueOf(digits) * (TIMES[times] || 1) * 100) / 100;
    if (!sign && !unit && !(times && value === amount)) return all;
    hasAmount ||= value === amount;
    signed.push(value);
    return `${start}${wonText(toWon(value, currency, rates) || 0)}`;
  });
  if (hasAmount) return { text, plain: /^[\d,]+원$/.test(text.trim()) };
  // "3번 1,080엔" with the amount 3: the model took the number of the dish for the price. The price at the sign counts.
  // A larger amount is right: "1만 2천엔" is 12000, and "980 (곱빼기 +100엔)" is 980.
  if (signed.length && signed.every((value) => value > amount)) return { text, plain: false };
  if (new RegExp(`(?:^|\\D)${amount}\\s?(?:번|호)(?!\\p{L})`, 'u').test(label)) return { text: label, plain: false };
  return { text: `${label} (${wonText(won)})`, plain: false };
}

// Daily exchange rates to Korean won. Rates By Exchange Rate API (https://www.exchangerate-api.com).
import { ApiError } from './_openai.js';

const FRESH_MS = 6 * 3600_000; // the source changes once a day
const SPARE_AFTER_MS = 1200;
let cached = null; // {at, date, won}

async function read(url, toRates) {
  const resp = await fetch(url, { signal: AbortSignal.timeout(4000) });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const { date, rates } = toRates(await resp.json());
  // Both sources say how much foreign money one won buys.
  const won = Object.fromEntries(Object.entries(rates || {}).filter(([, v]) => v > 0).map(([code, v]) => [code, 1 / v]));
  if (!won.USD || !won.JPY || !/^\d{4}-\d\d-\d\d$/.test(date)) throw new Error('unexpected rates');
  return { at: Date.now(), date, won };
}

const main = () => read('https://open.er-api.com/v6/latest/KRW', (d) => ({ date: new Date(d.time_last_update_unix * 1000).toISOString().slice(0, 10), rates: d.rates }));
/** European Central Bank. It has no rate for Taiwan and Vietnam, among others. */
const spare = () => read('https://api.frankfurter.dev/v1/latest?base=KRW', (d) => ({ date: d.date, rates: d.rates }));

/** {date, won: {JPY: 8.25, …}} The price of one unit of each currency in won. `isPartly` tells that currencies are missing. */
export async function getRates() {
  if (cached && Date.now() - cached.at < FRESH_MS) return answer(cached);
  const first = main();
  // The phone waits only some seconds, so the spare source starts when the main one is late and not when it has failed.
  const second = Promise.race([first.then(() => true, () => false), new Promise((done) => { setTimeout(done, SPARE_AFTER_MS, false); })]).then(async (isHere) => {
    if (isHere) throw new Error('not needed');
    return { ...await spare(), isPartly: true };
  });
  second.catch(() => {});
  try {
    cached = await Promise.any([first, second]);
    if (cached.isPartly) cached = { ...cached, at: Date.now() - FRESH_MS + 600_000 }; // asked again soon
    void first.then((full) => { cached = full; }, () => {});
  } catch {
    if (!cached) throw new ApiError(502, 'The exchange rates could not be read');
  }
  return answer(cached);
}

const answer = ({ date, won, isPartly }) => ({ date, won, ...(isPartly ? { isPartly } : {}) });

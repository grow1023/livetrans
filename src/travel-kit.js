// Small helpers for a journey that work without a network: emergency numbers, and a price in won for each person.
import { toWon, wonText } from './won.js';

/** Numbers to call. Checked on 2026-12-25 with the pages of the Korean foreign ministry and of the Japan tourism office. */
const CALLS = {
  ja: [
    { ko: '구급차·화재', en: 'Ambulance, fire', tel: '119' },
    { ko: '경찰', en: 'Police', tel: '110' },
    { ko: '여행자 도움 전화 (24시간, 한국어)', en: 'Japan Visitor Hotline (24 h)', tel: '050-3816-2787' },
  ],
};
const CONSULAR = { ko: '영사콜센터 (24시간)', en: 'Korean consular call center (24 h)', tel: '+82-2-3210-0404', region: 'ko' };

/** The numbers for the place where `langB` is spoken. Korean offices only for a traveler who speaks Korean. */
export function emergencyCalls(langA, langB, uiLang) {
  return [...(CALLS[langB] || []), CONSULAR].filter((c) => !c.region || c.region === langA)
    .map(({ ko, en, tel }) => ({ label: uiLang === 'ko' ? ko : en, tel, href: `tel:${tel.replace(/-/g, '')}` }));
}

/** The money of the place, for languages that are spoken in one country or mainly in one. */
const MONEY = { ja: 'JPY', zh: 'CNY', 'zh-Hans': 'CNY', 'zh-Hant': 'TWD', th: 'THB', vi: 'VND', id: 'IDR', fil: 'PHP', tl: 'PHP', ms: 'MYR', en: 'USD', de: 'EUR', fr: 'EUR', it: 'EUR', es: 'EUR' };
export const moneyOf = (lang) => MONEY[lang] || '';

/** "3,200" for four people: {total: '29,800원', each: '7,440원'}. null when there is no rate or no number. */
export function splitBill(input, people, currency, rates) {
  const amount = Number(String(input).normalize('NFKC').replace(/[^\d.]/g, ''));
  const total = toWon(amount, currency, rates);
  if (!total) return null;
  return { total: wonText(total), each: people > 1 ? wonText(toWon(amount / people, currency, rates)) : '' };
}

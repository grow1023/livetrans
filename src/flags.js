// Maps BCP-47 language codes to ISO 3166-1 alpha-2 country codes for `flag-icons`.
// style.css holds one rule for each country in this map. A new country needs a new rule there.

export const LANG_COUNTRY_MAP = {
  ko: 'kr',
  ja: 'jp',
  en: 'us',
  zh: 'cn',
  'zh-hans': 'cn',
  'zh-hant': 'tw',
  es: 'es',
  fr: 'fr',
  de: 'de',
  it: 'it',
  pt: 'br',
  'pt-br': 'br',
  'pt-pt': 'pt',
  vi: 'vn',
  th: 'th',
  id: 'id',
  hi: 'in',
  ar: 'sa',
  ru: 'ru',
  tr: 'tr',
  nl: 'nl',
  pl: 'pl',
  uk: 'ua',
  sv: 'se',
  no: 'no',
  da: 'dk',
  fi: 'fi',
  he: 'il',
  iw: 'il',
  fil: 'ph',
  ms: 'my',
  my: 'mm',
  km: 'kh',
  lo: 'la',
  mn: 'mn',
  ne: 'np',
  el: 'gr',
  cs: 'cz',
  hu: 'hu',
  ro: 'ro',
  bg: 'bg',
  hr: 'hr',
  sk: 'sk',
  sl: 'si',
  sr: 'rs',
  ur: 'pk',
  bn: 'bd',
  ta: 'in',
  te: 'in',
  fa: 'ir',
  kk: 'kz',
  uz: 'uz',
  ka: 'ge',
  hy: 'am',
  az: 'az',
  et: 'ee',
  lv: 'lv',
  lt: 'lt',
  is: 'is',
  ga: 'ie',
  cy: 'gb-wls',
  sq: 'al',
  mk: 'mk',
  bs: 'ba',
  af: 'za',
  sw: 'ke',
  am: 'et',
};

export function langToCountryCode(langCode) {
  const clean = String(langCode || '').trim().toLowerCase();
  if (!clean) return '';
  if (LANG_COUNTRY_MAP[clean]) return LANG_COUNTRY_MAP[clean];
  const base = clean.split('-')[0];
  return LANG_COUNTRY_MAP[base] || '';
}

const VOICE_NAMES = { iw: 'he', no: 'nb', fil: 'tl' }; // some systems use the other code of the language

/** The voice of the phone for a language, with the accent of its flag when there is one. null when the phone has none. */
export function pickVoice(voices, langCode) {
  const base = String(langCode || '').toLowerCase().split('-')[0];
  const country = langToCountryCode(langCode);
  const parts = (voice) => voice.lang.toLowerCase().split(/[-_]/);
  const known = voices.filter((voice) => [base, VOICE_NAMES[base]].includes(parts(voice)[0]));
  return known.find((voice) => parts(voice).includes(country)) || known[0] || null;
}

export function renderFlagElement(langCode, doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return null;
  const cc = langToCountryCode(langCode);
  const wrap = doc.createElement('span');
  wrap.className = 'flag-avatar';
  wrap.setAttribute('aria-hidden', 'true');
  if (cc) {
    const icon = doc.createElement('span');
    icon.className = `fi fi-${cc} fis`;
    wrap.appendChild(icon);
  } else {
    const codeBadge = doc.createElement('span');
    codeBadge.className = 'flag-fallback';
    codeBadge.textContent = String(langCode || '?').slice(0, 2).toUpperCase();
    wrap.appendChild(codeBadge);
  }
  return wrap;
}

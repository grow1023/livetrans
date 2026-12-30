// Script/language classifier to route Auto Bidirectional transcripts cleanly
// into Left Pane (A: Me -> Partner language) vs Right Pane (B: Partner -> My language).

const HANGUL_RE = /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/g;
const KANA_RE = /[\u3040-\u309F\u30A0-\u30FF]/g;
const HAN_RE = /[\u4E00-\u9FFF]/g;
const CYRILLIC_RE = /[\u0400-\u04FF]/g;
const ARABIC_RE = /[\u0600-\u06FF]/g;
const THAI_RE = /[\u0E00-\u0E7F]/g;
const DEVANAGARI_RE = /[\u0900-\u097F]/g;
const LATIN_RE = /[A-Za-zÀ-ÖØ-öø-ÿ]/g;

function countMatches(text, re) {
  return (text.match(re) || []).length;
}

function normalizePairCode(code) {
  if (!code) return '';
  if (code === 'zh-Hans' || code === 'zh-Hant') return 'zh';
  if (code === 'pt-BR' || code === 'pt-PT') return 'pt';
  if (code === 'he') return 'iw';
  return code;
}

function scriptOf(code) {
  try {
    return new Intl.Locale(code).maximize().script || '';
  } catch {
    return '';
  }
}
const isLatin = (code) => scriptOf(code) === 'Latn';
export const FOREIGN_LETTER_RE = /(?!\p{Script=Latin})\p{L}/u;

/** In a pair with Korean, everything that is not Korean is the other language. '' when a word like "OK" does not tell. */
function besideKorean(text, langA, langB) {
  const other = langA === 'ko' ? langB : langB === 'ko' ? langA : '';
  if (!other || other === 'ko') return '';
  return FOREIGN_LETTER_RE.test(text) || (/\p{L}/u.test(text) && isLatin(other)) ? other : '';
}

/** Without a pair it only names the script of the text. */
export function detectTextScriptLang(text, langA, langB, serverLangCode = '') {
  const srv = normalizePairCode(serverLangCode);
  const normA = normalizePairCode(langA);
  const normB = normalizePairCode(langB);
  if (srv && (srv === normA || srv === normB)) {
    return srv;
  }

  const str = String(text || '');
  if (!str.trim()) return '';

  const hangul = countMatches(str, HANGUL_RE);
  const kana = countMatches(str, KANA_RE);
  const han = countMatches(str, HAN_RE);
  const cyrillic = countMatches(str, CYRILLIC_RE);
  const arabic = countMatches(str, ARABIC_RE);
  const thai = countMatches(str, THAI_RE);
  const devanagari = countMatches(str, DEVANAGARI_RE);
  const latin = countMatches(str, LATIN_RE);

  if (hangul > 0 && hangul >= kana) return 'ko';
  const other = besideKorean(str, normA, normB);
  if (other) return other;
  if (kana > 0) return 'ja';
  if (han > 0) {
    if (normA === 'ja' || normB === 'ja' || !normB) return 'ja';
    if (normA === 'zh' || normB === 'zh') return 'zh';
  }
  if (cyrillic > 0) return 'ru';
  if (arabic > 0) return 'ar';
  if (thai > 0) return 'th';
  if (devanagari > 0) return 'hi';
  if (latin > 0) {
    if (normB && isLatin(normA) !== isLatin(normB)) return isLatin(normA) ? normA : normB;
    return 'en';
  }
  return '';
}

/** The side whose language the text is written in: 'A', 'B', or '' when the letters do not tell. */
export function writtenBy(text, langA, langB) {
  const [normA, normB] = [normalizePairCode(langA), normalizePairCode(langB)];
  if (scriptOf(normA) === scriptOf(normB)) return '';
  const found = detectTextScriptLang(text, langA, langB);
  return found && found === normA ? 'A' : found && found === normB ? 'B' : '';
}

/**
 * Resolve which split pane ('A' Left or 'B' Right) owns this transcript fragment:
 * - Left pane ('A'): My speech (langA) -> Partner language output (langB)
 * - Right pane ('B'): Partner speech (langB) -> My language output (langA)
 */
export function resolvePaneTarget({
  kind,
  text = '',
  langCode = '',
  langA = 'ko',
  langB = 'ja',
  explicitSpeaker = null,
} = {}) {
  if (explicitSpeaker === 'A' || explicitSpeaker === 'B') {
    return explicitSpeaker;
  }

  const normA = normalizePairCode(langA);
  const normB = normalizePairCode(langB);
  const detected = detectTextScriptLang(text, langA, langB, langCode);

  if (kind === 'input' || kind === 'interim') {
    if (detected === normB) return 'B';
    return 'A';
  }

  // Output translation: langB output belongs on Left pane (A's translated output);
  // langA output belongs on Right pane (B's translated output).
  if (detected === normA) return 'B';
  if (detected === normB) return 'A';
  return 'A';
}

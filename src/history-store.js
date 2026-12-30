export const HISTORY_STORAGE_KEY = 'live-translator.history.v1';
export const MAX_HISTORY_TURNS = 100;

function normalizeTurn(turn) {
  if (!turn || typeof turn !== 'object') return null;
  const outputText = String(turn.outputText || '').trim();
  const inputText = String(turn.inputText || '').trim();
  if (!outputText && !inputText) return null;
  return {
    id: String(turn.id || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`),
    ts: Number(turn.ts) || Date.now(),
    pane: turn.pane === 'B' ? 'B' : 'A',
    langA: String(turn.langA || 'ko'),
    langB: String(turn.langB || 'ja'),
    inputText,
    outputText,
  };
}

export function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeTurn).filter(Boolean).slice(-MAX_HISTORY_TURNS);
  } catch {
    return [];
  }
}

export function saveHistory(turns = []) {
  const cleaned = (Array.isArray(turns) ? turns : []).map(normalizeTurn).filter(Boolean).slice(-MAX_HISTORY_TURNS);
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(cleaned));
  } catch {
    /* ignore storage quota errors */
  }
  return cleaned;
}

/** A translation can go on after a pause. The turn then comes again and takes the place of its first part. */
export function appendHistoryTurn(turn, existing = loadHistory()) {
  const norm = normalizeTurn(turn);
  const turns = Array.isArray(existing) ? existing : [];
  if (!norm) return turns;
  const isSame = (t) => t.ts === turn.ts && t.pane === norm.pane;
  if (!turns.some(isSame)) return saveHistory([...turns, norm].slice(-MAX_HISTORY_TURNS));
  return saveHistory(turns.map((t) => (isSame(t) ? { ...norm, id: t.id } : t)));
}

export function clearHistory() {
  try {
    localStorage.removeItem(HISTORY_STORAGE_KEY);
  } catch {
    /* ignore storage errors */
  }
  return [];
}

const EXPORT_LABELS = { title: 'Live Translator Conversation', saved: 'Exported', turns: 'Turns', original: 'Original', translation: 'Translation' };

/** `nameOf(code)` names the languages of each turn. Without it the two fixed names are used. */
export function formatHistoryMarkdown(turns = [], {
  langAName = 'My Language', langBName = 'Partner Language', nameOf = null, labels = EXPORT_LABELS,
} = {}) {
  const list = (Array.isArray(turns) ? turns : []).map(normalizeTurn).filter(Boolean);
  const header = [
    `# ${labels.title}${nameOf ? '' : ` (${langAName} ↔ ${langBName})`}`,
    `${labels.saved}: ${new Date().toLocaleString()} · ${labels.turns}: ${list.length}`,
    '',
  ];
  const lines = list.map((t) => {
    const time = new Date(t.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const [a, b] = nameOf ? [nameOf(t.langA), nameOf(t.langB)] : [langAName, langBName];
    const body = [`## [${time}] ${t.pane === 'B' ? `${b} → ${a}` : `${a} → ${b}`}`];
    if (t.inputText) body.push(`- **${labels.original}:** ${t.inputText}`);
    if (t.outputText) body.push(`- **${labels.translation}:** ${t.outputText}`);
    body.push('');
    return body.join('\n');
  });
  return [...header, ...lines].join('\n');
}

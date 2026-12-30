// Changed from live-translator (Apache-2.0, Copyright 2025 Google LLC). See THIRD_PARTY_NOTICES.md.
// Client-side glossary CSV parser, localStorage persistence, and cross-chunk TranscriptRewriter.

export const GLOSSARY_KEY = 'live-translator.glossary.v2';
export const GLOSSARY_ENABLED_KEY = 'live-translator.glossaryEnabled';
export const GLOSSARY_ROUTING_KEY = 'live-translator.glossaryRouting';
export const MAX_GLOSSARY_ENTRIES = 1000;

export function normalizeGlossaryEntry(entry) {
  if (!entry || typeof entry.source !== 'string' || typeof entry.target !== 'string') return null;
  const source = entry.source.trim();
  const target = entry.target.trim();
  if (!source || !target) return null;
  const transcription =
    typeof entry.transcription === 'string' && entry.transcription.trim()
      ? entry.transcription.trim()
      : target;
  return { source, target, transcription };
}

/** Cuts a line at the commas outside of quotation marks. Excel writes "Kim, Son" and doubles a quotation mark inside. */
function csvFields(line) {
  const fields = line.match(/(?:^|,)(?:\s*"(?:[^"]|"")*"\s*(?=,|$)|[^,]*)/g) || [];
  return fields.map((f) => f.replace(/^,/, '').trim().replace(/^"([^]*)"$/, (all, inner) => inner.replace(/""/g, '"')).trim());
}

export function parseGlossaryCsv(text) {
  const pairs = [];
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const parts = csvFields(line);
    if (parts.length < 2) {
      throw new Error(`Line ${i + 1} must be 'source,target[,transcription]'.`);
    }
    const source = parts[0].trim();
    const target = parts[1].trim();
    const transcription = (parts.length >= 3 ? parts.slice(2).join(',').trim() : '') || target;
    if (!source || !target) {
      throw new Error(`Line ${i + 1} is missing source or target.`);
    }
    pairs.push({ source, target, transcription });
    if (pairs.length > MAX_GLOSSARY_ENTRIES) {
      throw new Error(`Too many entries (max ${MAX_GLOSSARY_ENTRIES}).`);
    }
  }
  return pairs;
}

export function loadGlossaryFromStorage() {
  try {
    const raw = localStorage.getItem(GLOSSARY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.map(normalizeGlossaryEntry).filter(Boolean);
  } catch {
    return null;
  }
}

export function saveGlossaryToStorage(pairs) {
  try {
    localStorage.setItem(GLOSSARY_KEY, JSON.stringify(pairs));
  } catch {
    /* ignore storage quota errors */
  }
}

export function buildDisplayMap(pairs) {
  const map = [];
  for (const p of pairs || []) {
    if (p.transcription && p.transcription !== p.target) {
      map.push([p.target.normalize('NFKC'), p.transcription]);
    }
  }
  map.sort((a, b) => b[0].length - a[0].length);
  return map;
}

export function applyDisplayMap(text, displayMap) {
  if (!text || !displayMap?.length) return text;
  let out = String(text).normalize('NFKC');
  for (const [from, to] of displayMap) {
    if (out.includes(from)) out = out.split(from).join(to);
  }
  return out;
}

/**
 * Rewrites streaming transcript fragments across chunk boundaries so glossary
 * display replacements match even when a term spans multiple fragments.
 */
export class TranscriptRewriter {
  constructor(pairs = []) {
    this.displayMap = buildDisplayMap(pairs);
    this._pending = '';
    this._prefixes = new Set();
    this._maxHold = 0;
    for (const [target] of this.displayMap) {
      for (let i = 1; i < target.length; i++) {
        this._prefixes.add(target.slice(0, i));
      }
      if (target.length - 1 > this._maxHold) {
        this._maxHold = target.length - 1;
      }
    }
  }

  _holdLen(text) {
    for (let n = Math.min(this._maxHold, text.length); n > 0; n--) {
      if (this._prefixes.has(text.slice(-n))) return n;
    }
    return 0;
  }

  feed(text) {
    if (!this.displayMap.length) return text;
    const buf = applyDisplayMap(this._pending + text, this.displayMap);
    const hold = this._holdLen(buf);
    const cut = buf.length - hold;
    this._pending = buf.slice(cut);
    return buf.slice(0, cut);
  }

  supersede(text) {
    this._pending = '';
    return applyDisplayMap(text, this.displayMap);
  }

  flush() {
    const out = this._pending;
    this._pending = '';
    return out;
  }
}

// Dual-Auth WebSocket URL resolver:
// 1. Mock mode (`?mock=1` or server `mock: true`) -> local `/mock-live`
// 2. Browser localStorage API key (`live-translator.apiKey`) -> direct v1beta BidiGenerateContent?key=...
// 3. Backend ephemeral token (`POST /api/token`) -> BidiGenerateContentConstrained?access_token=...

export const API_KEY_STORAGE_KEY = 'live-translator.apiKey';
export const OPENAI_API_KEY_STORAGE_KEY = 'live-translator.openaiApiKey';
export const DIRECT_LIVE_ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export function getSavedApiKey() {
  try {
    return (localStorage.getItem(API_KEY_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setSavedApiKey(key) {
  try {
    const clean = String(key || '').trim();
    if (clean) localStorage.setItem(API_KEY_STORAGE_KEY, clean);
    else localStorage.removeItem(API_KEY_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function clearSavedApiKey() {
  return setSavedApiKey('');
}

export function getSavedOpenAiKey() {
  try {
    return (localStorage.getItem(OPENAI_API_KEY_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setSavedOpenAiKey(key) {
  try {
    const clean = String(key || '').trim();
    if (clean) localStorage.setItem(OPENAI_API_KEY_STORAGE_KEY, clean);
    else localStorage.removeItem(OPENAI_API_KEY_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function clearSavedOpenAiKey() {
  return setSavedOpenAiKey('');
}

export function buildDirectApiKeyUrl(apiKey) {
  const clean = String(apiKey || '').trim();
  if (!clean) throw new Error('Gemini API key is empty.');
  return `${DIRECT_LIVE_ENDPOINT}?key=${encodeURIComponent(clean)}`;
}

/**
 * Resolve the Gemini Live WebSocket URL for a new session.
 * Never hardcodes or logs keys.
 */
export async function resolveSessionUrl({
  mock = false,
  apiKey = getSavedApiKey(),
  location = typeof window !== 'undefined' ? window.location : null,
  fetchImpl = typeof fetch !== 'undefined' ? fetch : null,
} = {}) {
  const urlParams = location?.search ? new URLSearchParams(location.search) : null;
  if (mock || urlParams?.get('mock') === '1') {
    const wsProto = location?.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = location?.host || 'localhost:5174';
    return `${wsProto}//${host}/mock-live?access_token=mock-${Date.now()}`;
  }

  if (apiKey) {
    return buildDirectApiKeyUrl(apiKey);
  }

  if (!fetchImpl) {
    throw new Error('No API key in localStorage and fetch is unavailable.');
  }

  let response;
  try {
    response = await fetchImpl('/api/token', { method: 'POST', signal: AbortSignal.timeout(12_000) });
  } catch {
    throw new Error('Local token server unreachable. Enter a Gemini API key in Settings or start server.js.');
  }

  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.url) {
    const fatal = Boolean(body.fatal);
    throw Object.assign(
      new Error(body.error || `Token request failed (HTTP ${response.status})`),
      { fatal, immediate: fatal },
    );
  }
  return body.url;
}

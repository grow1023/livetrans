import { describe, expect, it } from 'vitest';
import { classifyError, getNotice } from '../src/notices.js';
import { getHalfStrings, getReaderStrings, languageName, textDirection, withParticle } from '../src/partner-strings.js';
import { splitPhrases, splitSentences, sizeStep } from '../src/text-layout.js';
import { resolveUiCase, talkButtonState, uiCaseText, uiLook } from '../src/ui-state.js';

const named = (name, message = '') => Object.assign(new Error(message), { name });

describe('Phase 9: failures reach the user', () => {
  it.each([
    [named('NotAllowedError', 'Permission denied'), 'mic-denied'],
    [named('NotFoundError', 'Requested device not found'), 'mic-missing'],
    [named('NotReadableError', 'Could not start audio source'), 'mic-busy'],
    [named('OverconstrainedError'), 'mic-device'],
    [new TypeError("Cannot read properties of undefined (reading 'getUserMedia')"), 'insecure'],
    [new Error('GEMINI_API_KEY is not set on server. Configure .env or enter an API key in Settings.'), 'key-missing'],
    [new Error('Gemini rejected token request: API key not valid. Please pass a valid API key.'), 'key-rejected'],
    [new Error('Too many token requests, try again shortly'), 'busy'],
    [new Error('Local token server unreachable. Enter a Gemini API key in Settings or start server.js.'), 'server'],
    [new Error('Gemini Live setup handshake timed out'), 'server'],
    [new Error('something new'), 'unknown'],
    ['plain string', 'unknown'],
    [null, 'unknown'],
  ])('classifies %s', (err, code) => {
    expect(classifyError(err, { online: true })).toBe(code);
  });

  it('prefers the microphone cause over offline, and offline over a server cause', () => {
    expect(classifyError(named('NotAllowedError'), { online: false })).toBe('mic-denied');
    expect(classifyError(new Error('Failed to fetch'), { online: false })).toBe('offline');
  });

  it('gives a title and a next step in both UI languages', () => {
    for (const lang of ['ko', 'en']) {
      const n = getNotice('mic-denied', lang);
      expect(n.title && n.hint).toBeTruthy();
      expect(n.action).toBe('retry');
      expect(getNotice('nope', lang).code).toBe('unknown');
    }
  });
});

describe('Phase 9: each half speaks the language of its reader', () => {
  it('returns guidance in the partner language and falls back to English', () => {
    expect(getReaderStrings('ja').talk).toBe('話す');
    expect(getReaderStrings('pt-BR').lang).toBe('pt');
    expect(getReaderStrings('zh-Hant').guide).toContain('說話');
    expect(getReaderStrings('sw').lang).toBe('en');
  });

  it('names languages for the reader and knows the text direction', () => {
    expect(languageName('ja', 'ko')).toBe('일본어');
    expect(languageName('ko', 'ja')).toBe('韓国語');
    expect(textDirection('ar')).toBe('rtl');
    expect(textDirection('ja')).toBe('ltr');
  });
});

describe('Phase 9: one state for the header, the dock and both halves', () => {
  const base = { error: '', online: true, connection: 'DISCONNECTED', live: false, starting: false, hearing: false, retrying: false };
  it.each([
    [{}, 'idle'],
    [{ simul: true }, 'idleSimul'],
    [{ starting: true }, 'connecting'],
    [{ live: true, connection: 'CONNECTED' }, 'paused'],
    [{ live: true, connection: 'CONNECTED', starting: true }, 'connecting'],
    [{ live: true, connection: 'CONNECTED', hearing: true }, 'listening'],
    [{ live: true, connection: 'CONNECTED', hearing: true, playing: true }, 'playing'],
    [{ live: true, connection: 'PENDING_RECONNECT', hearing: true, speaker: 'B' }, 'listeningPartner'],
    [{ live: true, connection: 'RECONNECTING', hearing: true }, 'reconnecting'],
    [{ live: true, connection: 'ERROR', retrying: true }, 'reconnecting'],
    [{ live: true, connection: 'CONNECTED', hearing: true, online: false }, 'offline'],
    [{ holdMode: true }, 'holdReady'],
    [{ holdMode: true, holding: true, hearing: true, live: true, connection: 'CONNECTED' }, 'holding'],
    [{ error: 'mic-denied' }, 'micOff'],
    [{ error: 'server', live: true }, 'serverOff'],
    [{ error: 'key-missing' }, 'needsKey'],
    [{ error: 'mic-device' }, 'needsSettings'],
  ])('%o -> %s', (facts, expected) => {
    expect(resolveUiCase({ ...base, ...facts })).toBe(expected);
    for (const lang of ['ko', 'en']) expect(Object.values(uiCaseText(expected, lang)).every(Boolean)).toBe(true);
  });

  it('never claims to listen before audio is captured', () => {
    const facts = { ...base, live: true, connection: 'CONNECTED', starting: true };
    expect(uiLook(resolveUiCase(facts))).toBe('connecting');
  });
});

describe('Phase 9: the partner half never shows Korean', () => {
  const cases = ['idle', 'connecting', 'listening', 'paused', 'micOff', 'serverOff', 'offline', 'holdReady'];
  it.each(['ja', 'en', 'zh', 'fr', 'th', 'sw', 'ar'])('%s', (lang) => {
    const strings = getHalfStrings(lang, 'ko');
    const shown = cases.flatMap((uiCase) => [null, 'A', 'B'].flatMap((activeSpeaker) =>
      [true, false].flatMap((holdMode) => Object.values(talkButtonState('B', { uiCase, activeSpeaker, holdMode, strings })))));
    expect([...shown, ...Object.values(strings)].join('')).not.toMatch(/[가-힣]/);
  });

  it('fills language names with the right Korean particle', () => {
    expect(getHalfStrings('ko', 'ja').seenIn).toBe('상대에게는 일본어로 보여요.');
    expect(getHalfStrings('ja', 'ko').seenIn).toBe('相手には韓国語で表示されます。');
    expect(withParticle('라틴로 말해')).toBe('라틴으로 말해');
  });
});

describe('Phase 9: text layout', () => {
  it('keeps the text and breaks Japanese between phrases', () => {
    const text = '禁煙席でお願いします。それからピーナッツが入っていないメニューをおすすめしていただけますか?';
    expect(splitSentences(text).join('')).toBe(text);
    const phrases = splitPhrases(text, 'ja');
    expect(phrases.join('')).toBe(text);
    expect(phrases.some((p) => p.startsWith('禁煙席'))).toBe(true);
    expect(phrases.some((p) => p.includes('いただけますか?'))).toBe(true);
    expect(splitSentences('3.5달러예요. 네.')).toEqual(['3.5달러예요. ', '네.']);
  });

  it('picks a smaller step for longer text', () => {
    expect(['네', '이 튀김 정식에는 들어 있지 않습니다.', 'a'.repeat(200)].map(sizeStep)).toEqual(['s', 'm', 'xl']);
  });
});

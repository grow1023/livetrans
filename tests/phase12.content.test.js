import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildLiveSession, createLiveSession } from '../api/_openai.js';
import { Companion, backendCost, idleStep } from '../src/companion.js';
import { resolvePaneTarget } from '../src/engine/lang-classifier.js';
import { CONVO_LANGUAGES, SIMUL_LANGUAGES, toConvoLanguageCode, toSimulLanguageCode } from '../src/languages.js';
import { getHalfStrings, languageName } from '../src/partner-strings.js';
import { TRAVEL_PHRASE_CATEGORIES, fixedPhrase, getTravelCategories } from '../src/travel-phrases.js';

const allPhrases = TRAVEL_PHRASE_CATEGORIES.flatMap((cat) => cat.phrases);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Phase 12: ready-made phrases', () => {
  it('has every phrase in Korean, Japanese and English, and no phrase twice', () => {
    for (const phrase of allPhrases) {
      expect(phrase.ko).toMatch(/[가-힣]/);
      expect(phrase.ja).toMatch(/[ぁ-んァ-ヶ]/);
      expect(phrase.ja).not.toMatch(/[가-힣]/);
      expect(phrase.en).toMatch(/^[\x20-\x7e]+$/);
    }
    for (const lang of ['ko', 'ja', 'en']) expect(new Set(allPhrases.map((p) => p[lang])).size).toBe(allPhrases.length);
  });

  it('puts the calls for help first and covers an ambulance, breath, a hospital, the police and allergies', () => {
    const { phrases } = TRAVEL_PHRASE_CATEGORIES.find((cat) => cat.id === 'emergency');
    expect(phrases[0].ja).toContain('救急車');
    for (const word of ['救急車', '息', '病院', '警察', 'アレルギー']) expect(phrases.some((p) => p.ja.includes(word)), word).toBe(true);
    const food = TRAVEL_PHRASE_CATEGORIES.find((cat) => cat.id === 'food').phrases;
    for (const p of food.filter(({ en }) => en.includes('allergic'))) expect([p.ko, p.ja, p.en].every((text) => text.endsWith('?'))).toBe(true);
  });

  it('gives a fixed translation for a tapped phrase only when both languages exist', () => {
    const [first] = getTravelCategories('ko').find((cat) => cat.id === 'emergency').phrases;
    expect(fixedPhrase(first, 'ko', 'ja')).toEqual({ mine: '구급차를 불러 주세요.', theirs: '救急車を呼んでください。' });
    expect(fixedPhrase('Please call an ambulance.', 'ko', 'ja').theirs).toBe('救急車を呼んでください。');
    expect(fixedPhrase(first, 'ko', 'en').theirs).toBe('Please call an ambulance.');
    expect(fixedPhrase(first, 'ko', 'th')).toBeNull();
    expect(fixedPhrase('안녕하세요', 'ko', 'ja')).toBeNull();
  });
});

describe('Phase 12: words for the local person', () => {
  it.each(['zh', 'zh-Hant', 'es', 'fr', 'de', 'it', 'pt', 'ru', 'vi', 'th', 'id', 'ar', 'hi', 'ms', 'fil', 'tr'])('%s has its own text and says when there is no connection', (lang) => {
    const strings = getHalfStrings(lang, 'ko');
    expect(strings.lang).toBe(lang);
    expect(Object.values(strings).every((text) => typeof text === 'string')).toBe(true);
    expect(strings.noLink).toBeTruthy();
    expect(strings.noLink).not.toBe(strings.wait);
    expect(strings.noLinkGuide).toBe(strings.noLink);
  });

  it('makes one name formatter for each reader', () => {
    let made = 0;
    const { DisplayNames } = Intl;
    vi.stubGlobal('Intl', { DisplayNames: class extends DisplayNames { constructor(...args) { super(...args); made += 1; } } });
    const names = Object.keys(CONVO_LANGUAGES).map((code) => languageName(code, 'sv'));
    expect(names).toContain('japanska');
    expect(made).toBe(1);
  });
});

describe('Phase 12: traditional Chinese', () => {
  it('stays traditional in both modes and is told to the models', () => {
    expect(CONVO_LANGUAGES['zh-Hant']).toContain('繁體中文');
    expect(toConvoLanguageCode('zh-Hant')).toBe('zh-Hant');
    expect(toSimulLanguageCode('zh-Hant') in SIMUL_LANGUAGES).toBe(true);
    expect(toConvoLanguageCode(toSimulLanguageCode('zh'))).toBe('zh');
    expect(languageName('zh-Hant', 'en')).toBe('Traditional Chinese');
    expect(resolvePaneTarget({ kind: 'input', text: '你好', langA: 'ko', langB: 'zh-Hant' })).toBe('B');
    expect(resolvePaneTarget({ kind: 'output', text: '你好', langA: 'ko', langB: 'zh-Hant' })).toBe('A');
  });
});

describe('Phase 12: server side of the live session', () => {
  it('lets the setting of the owner win over the name that the browser sends', () => {
    vi.stubEnv('OPENAI_LIVE_MODEL', '');
    expect(buildLiveSession({ model: 'gpt-live-9' }).model).toBe('gpt-live-9');
    expect(buildLiveSession({ model: 'gpt-6-sol' }).model).toBe('gpt-live-1.2');
    vi.stubEnv('OPENAI_LIVE_MODEL', 'gpt-live-2');
    expect(buildLiveSession({ model: 'gpt-live-1.2' }).model).toBe('gpt-live-2');
  });

  it('knows the rates of the other usual destinations', () => {
    const won = Object.fromEntries(['AUD', 'NZD', 'CAD', 'CHF', 'TRY', 'MOP', 'KHR', 'LAK', 'MNT', 'NPR', 'AED'].map((code) => [code, 2]));
    const rules = buildLiveSession({ mode: 'companion' }, { date: '2026-12-22', won }).delegation.responses.instructions;
    for (const code of Object.keys(won)) expect(rules).toContain(`${code} 2.000`);
  });

  it('forbids an amount in won when a Korean traveler has no rates, and says nothing about won to others', () => {
    const rules = (me) => buildLiveSession({ mode: 'companion', me }).delegation.responses.instructions;
    expect(rules('Korean')).toContain('do not say an amount in won');
    expect(rules('English')).not.toContain('Korean won');
  });

  it('does not wait for a silent rate service, and does not ask it when no won is shown', async () => {
    vi.useFakeTimers();
    const asked = [];
    vi.stubGlobal('fetch', vi.fn((url) => {
      asked.push(new URL(url).host);
      return String(url).includes('api.openai.com')
        ? Promise.resolve(new Response(JSON.stringify({ transport: { sdp: 'answer' } })))
        : new Promise(() => {});
    }));
    const start = (me) => createLiveSession({ sdp: 'offer', session: { mode: 'companion', me, other: 'Japanese' } }, 'test-key');
    await start('English');
    expect(asked).toEqual(['api.openai.com']);
    const korean = start('Korean');
    await vi.advanceTimersByTimeAsync(2000);
    expect((await korean).sdp).toBe('answer');
    expect(asked.at(-1)).toBe('api.openai.com');
    expect(asked.length).toBeGreaterThan(2);
  });
});

describe('Phase 12: companion', () => {
  let guide;
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
    const el = () => ({ classList: { toggle() {} }, insertBefore() {}, set textContent(v) { this.text = v; } });
    vi.stubGlobal('document', { createElement: el });
    vi.stubGlobal('localStorage', { getItem: () => null });
    guide = new Companion({
      dom: { root: el(), video: { ...el(), videoWidth: 0 }, feed: el(), intro: el(), working: el() },
      strings: () => ({}), getSnapshot: () => ({ langB: 'ja' }), showPhrase() {}, onIdle() {}, announce() {},
    });
    guide.touch();
  });

  it('ends after the silence of the companion, also when strangers talk near the phone', () => {
    for (let t = 0; t < 180; t += 20) {
      vi.advanceTimersByTime(20_000);
      guide.session.emit('transcript', { kind: 'input', text: '옆 테이블 이야기', finished: true });
    }
    expect(idleStep(Date.now() - guide.lastActivity, false)).toBe('end');
    guide.session.emit('transcript', { kind: 'output', text: '네, 맵습니다.', finished: true });
    expect(idleStep(Date.now() - guide.lastActivity, false)).toBe('');
  });

  it('gives up a photo question whose connection is dead, so the model can go on', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort(new DOMException('late', 'TimeoutError')));
    vi.stubGlobal('fetch', vi.fn((url, { signal }) => (signal?.aborted ? Promise.reject(signal.reason) : new Promise(() => {}))));
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/jpeg;base64,AA==' }) });
    guide.session.cameraEnabled = true;
    guide.dom.video.videoWidth = 100;
    await expect(guide._runTool('read_photo', { question: '이거 매운가요?' })).rejects.toThrow('late');
    expect(timeout.mock.calls[0][0]).toBeGreaterThan(40_000); // the server stops at 40 s and says why
  });

  it('does not hand an empty answer to the model when the connection dies after the headers', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ start: (c) => c.error(new DOMException('late', 'TimeoutError')) }))));
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ drawImage() {} }), toDataURL: () => 'data:image/jpeg;base64,AA==' }) });
    guide.session.cameraEnabled = true;
    guide.dom.video.videoWidth = 100;
    await expect(guide._runTool('read_photo', { question: '땅콩이 있나요?' })).rejects.toThrow();
  });

  it('counts a web search and the tokens of the delegated model', () => {
    const costs = [];
    guide.session.addEventListener('work-cost', ({ detail }) => costs.push(detail));
    guide.session.emit('working', { what: 'delegation' });
    guide.session.emit('working', { what: 'web-search' });
    guide.session.emit('backend-usage', { input_tokens: 10_000, output_tokens: 400 });
    expect(costs[0]).toBe(0.01);
    expect(costs[1]).toBeCloseTo(0.0012, 8);
    expect(backendCost(null)).toBe(0);
  });
});

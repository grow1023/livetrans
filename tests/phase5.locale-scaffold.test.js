import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { attachMockGemini } from '../mock/gemini-mock.js';
import { HalfDuplexGate } from '../src/audio/half-duplex.js';
import { AdaptiveNoiseGate } from '../src/audio/noise-gate.js';
import { PcmPlayer } from '../src/audio/player.js';
import { arrayBufferToBase64 } from '../src/audio/resampler.js';
import { DualSpeakerCoordinator } from '../src/engine/dual-speaker.js';
import { LiveSession } from '../src/engine/live-session.js';
import { resolvePaneTarget } from '../src/engine/lang-classifier.js';
import { buildSetupPayload } from '../src/engine/model-router.js';
import { LIVE_MODEL, TRANSLATE_MODEL, buildConversationInstruction } from '../src/engine/protocol.js';
import { langToCountryCode } from '../src/flags.js';
import {
  detectBrowserUiLang,
  resolveDefaultLanguagePair,
  resolveSimulTarget,
} from '../src/locale-scaffold.js';

describe('Phase 5: Korean Locale Scaffolding & Simul Direction', () => {
  it('defaults Korean browsers to Korean UI and ko -> en pair', () => {
    expect(detectBrowserUiLang('ko-KR')).toBe('ko');
    expect(detectBrowserUiLang('en-US')).toBe('en');
    expect(resolveDefaultLanguagePair('ko-KR')).toEqual({ myLang: 'ko', partnerLang: 'en' });
    expect(resolveDefaultLanguagePair('ja-JP')).toEqual({ myLang: 'ja', partnerLang: 'en' });
  });

  it('resolves Simul output target without Korean->Korean collision in speak mode', () => {
    expect(resolveSimulTarget({ myLang: 'ko', partnerLang: 'ja', simulDirection: 'speak' })).toBe('ja');
    expect(resolveSimulTarget({ myLang: 'ko', partnerLang: 'ko', simulDirection: 'speak' })).toBe('en');
    expect(resolveSimulTarget({ myLang: 'ko', partnerLang: 'ja', simulDirection: 'listen' })).toBe('ko');
  });
});

describe('Phase 5: Strict 2-Language Lock & Deterministic Conversation Config', () => {
  it('locks Korean <-> Japanese conversation strictly to Korean and Japanese and forbids 3rd languages', () => {
    const prompt = buildConversationInstruction('ko', 'ja', []);
    expect(prompt).toContain('STRICT 2-LANGUAGE LOCK');
    expect(prompt).toContain('ALLOWED OUTPUT LANGUAGES: ONLY Korean (한국어) and Japanese (日本語)');
    expect(prompt).toContain('English');
    expect(prompt).toContain('stay completely silent');
    expect(prompt).toContain('Korean (한국어)');

    const { setup } = buildSetupPayload({
      mode: 'conversation',
      sourceLang: 'ko',
      targetLang: 'ja',
      glossaryEnabled: false,
    });
    expect(setup.model).toBe(`models/${LIVE_MODEL}`);
    expect(setup.generationConfig.temperature).toBe(0.1);
  });
});

describe('Phase 5: DualSpeakerCoordinator (Person A <-> Person B) against Mock Gemini', () => {
  let server;

  afterEach(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      server = null;
    }
  });

  it('routes Speaker A (ko->ja) and Speaker B (ja->ko) via gemini-4-live-translate with instant voice replication', async () => {
    server = http.createServer();
    const wss = attachMockGemini(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    const coordinator = new DualSpeakerCoordinator({
      getUrl: async () => `ws://127.0.0.1:${port}/mock-live?access_token=mock-dual`,
      getPairSnapshot: () => ({ sourceLang: 'ko', targetLang: 'ja', voice: '', glossaryEnabled: false }),
      WebSocketImpl: WebSocket,
    });

    const pcm = new Int16Array(1600).buffer;
    expect(coordinator.pushAudio(pcm, 0.2, 100)).toBe(false);

    await coordinator.activateSpeaker('A');
    expect(coordinator.activeSpeaker).toBe('A');
    expect(coordinator.pushAudio(pcm, 0.2, 100)).toBe(true);
    expect(wss.seenSetups[0].model).toBe(`models/${TRANSLATE_MODEL}`);
    expect(wss.seenSetups[0].generationConfig.translationConfig.targetLanguageCode).toBe('ja');
    expect(wss.seenSetups[0].generationConfig.speechConfig).toBeUndefined();
    expect(wss.seenSetups[0].systemInstruction?.parts?.[0]?.text).toContain('STRICT SOURCE & TARGET LANGUAGE LOCK');
    expect(wss.seenSetups[0].systemInstruction?.parts?.[0]?.text).toContain('Korean (한국어)');

    await coordinator.activateSpeaker('B');
    expect(coordinator.activeSpeaker).toBe('B');
    expect(coordinator.pushAudio(pcm, 0.2, 100)).toBe(true);
    expect(wss.seenSetups).toHaveLength(2);
    expect(wss.seenSetups[1].model).toBe(`models/${TRANSLATE_MODEL}`);
    expect(wss.seenSetups[1].generationConfig.translationConfig.targetLanguageCode).toBe('ko');
    expect(wss.seenSetups[1].generationConfig.speechConfig).toBeUndefined();
    expect(wss.seenSetups[1].systemInstruction?.parts?.[0]?.text).toContain('Japanese (日本語)');

    coordinator.deactivate();
    expect(coordinator.activeSpeaker).toBeNull();
    expect(coordinator.pushAudio(pcm, 0.2, 100)).toBe(false);

    coordinator.stopAll();
  });
});

describe('Phase 5: Half-Duplex Echo Guard & Audible-Only Playback Tracking', () => {
  it('mutes only in PTT mode by default (allowing simultaneous streaming) and supports opt-in alwaysEnforce', () => {
    const defaultGate = new HalfDuplexGate({ guardMs: 250, enabled: true });
    const fakePlayer = { isPlaying: (tail) => tail >= 0.25 };
    expect(defaultGate.shouldMuteMic(fakePlayer, { pttMode: false })).toBe(false);
    expect(defaultGate.shouldMuteMic(fakePlayer, { pttMode: true })).toBe(true);

    const optInGate = new HalfDuplexGate({ guardMs: 250, enabled: true, alwaysEnforce: true });
    expect(optInGate.shouldMuteMic(fakePlayer, { pttMode: false })).toBe(true);
  });

  it('ignores silent 24kHz PCM padding frames in PcmPlayer.isPlaying() and detects audible speech frames', () => {
    vi.stubGlobal('AudioContext', class {
      constructor() { this.state = 'running'; this.currentTime = 1.0; this.destination = {}; }
      createGain() { return { gain: { value: 1, cancelScheduledValues() {}, setTargetAtTime() {} }, connect() {} }; }
      createBuffer(_ch, len, rate) { return { duration: len / rate, getChannelData: () => new Float32Array(len) }; }
      createBufferSource() { return { buffer: null, connect() {}, start() {}, stop() {} }; }
      async resume() { this.state = 'running'; }
      async suspend() { this.state = 'suspended'; }
      async close() { this.state = 'closed'; }
    });

    try {
      const player = new PcmPlayer(24000, 4);
      const silentPcm = arrayBufferToBase64(new Int16Array(2400).buffer);
      player.enqueue(silentPcm);
      expect(player.lastChunkAudible).toBe(false);
      expect(player.isPlaying(0.25)).toBe(false);

      const loud = new Int16Array(2400);
      loud.fill(5000);
      player.enqueue(arrayBufferToBase64(loud.buffer));
      expect(player.lastChunkAudible).toBe(true);
      expect(player.isPlaying(0.25)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('ignores empty {} mid-word keepalives on gemini-4-live and emits boundary only when languageCode or finished is set', () => {
    const sess = new LiveSession({ getUrl: async () => '', getConfigSnapshot: () => ({}) });
    const events = [];
    sess.addEventListener('transcript', (e) => events.push(e.detail));

    // gemini-4-live emits `{}` mid-word — must NOT emit boundary
    sess._onMessage({ id: 1 }, { serverContent: { outputTranscription: { text: 'お手洗いはど' } } });
    sess._onMessage({ id: 1 }, { serverContent: { outputTranscription: {} } });
    sess._onMessage({ id: 1 }, { serverContent: { outputTranscription: { text: 'こですか？' } } });
    // gemini-4-live-translate emits `{ languageCode: 'ja' }` at phrase end — MUST emit boundary
    sess._onMessage({ id: 1 }, { serverContent: { outputTranscription: { languageCode: 'ja' } } });

    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({ kind: 'output', text: 'お手洗いはど', finished: false });
    expect(events[1]).toMatchObject({ kind: 'output', text: 'こですか？', finished: false });
    expect(events[2]).toMatchObject({ kind: 'output', text: '', lang: 'ja', finished: true, boundary: true });
  });
});

describe('Phase 5: Flag Profiles, L/R Split Routing, Naturalness Register & Noise Gate', () => {
  it('maps language codes to ISO country codes for flag-icons', () => {
    expect(langToCountryCode('ko')).toBe('kr');
    expect(langToCountryCode('ja')).toBe('jp');
    expect(langToCountryCode('en')).toBe('us');
    expect(langToCountryCode('zh-Hans')).toBe('cn');
    expect(langToCountryCode('zh-Hant')).toBe('tw');
  });

  it('routes Korean input + Japanese output to Left pane (A) and Japanese input + Korean output to Right pane (B)', () => {
    expect(resolvePaneTarget({ kind: 'input', text: '안녕하세요', langA: 'ko', langB: 'ja' })).toBe('A');
    expect(resolvePaneTarget({ kind: 'output', text: 'こんにちは', langA: 'ko', langB: 'ja' })).toBe('A');
    expect(resolvePaneTarget({ kind: 'input', text: 'こんにちは', langA: 'ko', langB: 'ja' })).toBe('B');
    expect(resolvePaneTarget({ kind: 'output', text: '안녕하세요', langA: 'ko', langB: 'ja' })).toBe('B');

    expect(resolvePaneTarget({ kind: 'output', text: 'こんにちは', langA: 'ko', langB: 'ja', explicitSpeaker: 'A' })).toBe('A');
    expect(resolvePaneTarget({ kind: 'output', text: '안녕하세요', langA: 'ko', langB: 'ja', explicitSpeaker: 'B' })).toBe('B');
  });

  it('applies AdaptiveNoiseGate with 450ms hangover tail and blocks sustained ambient noise', () => {
    const gate = new AdaptiveNoiseGate({ threshold: 0.008, hangoverMs: 450, enabled: true });
    expect(gate.shouldPass(0.002, 100)).toBe(false);
    expect(gate.shouldPass(0.05, 100)).toBe(true);
    // 400ms within 450ms hangover -> still passes soft endings
    expect(gate.shouldPass(0.002, 200)).toBe(true);
    expect(gate.shouldPass(0.002, 200)).toBe(true);
    // Past hangover -> blocked
    expect(gate.shouldPass(0.002, 100)).toBe(true);
    expect(gate.shouldPass(0.002, 100)).toBe(false);
  });

  it('injects natural spoken register guides, forbids parenthetical alternatives, and includes split view DOM elements', () => {
    const polite = buildConversationInstruction('ko', 'ja', [], 'polite');
    const casual = buildConversationInstruction('ko', 'ja', [], 'casual');
    expect(polite).toContain('해요체');
    expect(polite).toContain('NEVER include parenthetical alternatives');
    expect(polite).toContain('loanwords');
    expect(casual).toContain('タメ口');

    const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8');
    for (const id of ['paneMe', 'panePartner', 'messagesA', 'messagesB', 'flipPartnerBtn', 'toggleSplitViewBtn', 'paneAFlag', 'paneBFlag']) {
      expect(html).toContain(id);
    }
  });
});

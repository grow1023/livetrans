import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import { WebSocket } from 'ws';
import {
  LIVE_MODEL,
  TRANSLATE_MODEL,
  buildSetupPayload,
  resolveRoute,
} from '../src/engine/model-router.js';
import { DualSpeakerCoordinator } from '../src/engine/dual-speaker.js';
import { LiveSession } from '../src/engine/live-session.js';
import { attachMockGemini } from '../mock/gemini-mock.js';

const SAMPLE_GLOSSARY = [
  { source: 'Kubernetes', target: '쿠버네티스', transcription: 'Kubernetes' },
  { source: 'Cloud Run', target: '클라우드 런', transcription: 'Cloud Run' },
];

describe('Phase 3: Glossary Compatibility & Model Router', () => {
  it('routes Simul + Glossary OFF to gemini-4-live-translate without systemInstruction', () => {
    const snap = { mode: 'simul', targetLang: 'ko', glossary: SAMPLE_GLOSSARY, glossaryEnabled: false };
    const { setup, route } = buildSetupPayload(snap);

    expect(route.model).toBe(TRANSLATE_MODEL);
    expect(route.reason).toBe('simul-no-glossary');
    expect(setup.model).toBe(`models/${TRANSLATE_MODEL}`);
    expect(setup.generationConfig.translationConfig).toEqual({
      targetLanguageCode: 'ko',
      echoTargetLanguage: false,
    });
    expect(setup.systemInstruction).toBeUndefined();
  });

  it('routes Simul + Glossary ON (live-fallback) directly to gemini-4-live without translationConfig', () => {
    const snap = {
      mode: 'simul',
      targetLang: 'ko',
      glossary: SAMPLE_GLOSSARY,
      glossaryEnabled: true,
      glossaryRoutingMode: 'live-fallback',
    };
    const { setup, route } = buildSetupPayload(snap);

    expect(route.model).toBe(LIVE_MODEL);
    expect(route.reason).toBe('glossary-live-fallback');
    expect(setup.model).toBe(`models/${LIVE_MODEL}`);
    expect(setup.generationConfig.translationConfig).toBeUndefined();
    expect(setup.systemInstruction.parts[0].text).toContain('Kubernetes');
    expect(setup.systemInstruction.parts[0].text).toContain('Cloud Run');
  });

  it('routes Simul + Glossary ON (translate-first) to gemini-4-live-translate with fallbackModel=gemini-4-live', () => {
    const snap = {
      mode: 'simul',
      targetLang: 'ko',
      glossary: SAMPLE_GLOSSARY,
      glossaryEnabled: true,
      glossaryRoutingMode: 'translate-first',
    };
    const route = resolveRoute(snap);
    expect(route.model).toBe(TRANSLATE_MODEL);
    expect(route.fallbackModel).toBe(LIVE_MODEL);

    const { setup } = buildSetupPayload(snap);
    expect(setup.model).toBe(`models/${TRANSLATE_MODEL}`);
    expect(setup.generationConfig.translationConfig.targetLanguageCode).toBe('ko');
    expect(setup.systemInstruction.parts[0].text).toContain('Kubernetes');
  });

  it('routes Conversation mode to gemini-4-live and injects glossary only when enabled', () => {
    const off = buildSetupPayload({
      mode: 'conversation',
      sourceLang: 'en',
      targetLang: 'ja',
      glossary: SAMPLE_GLOSSARY,
      glossaryEnabled: false,
    });
    expect(off.setup.model).toBe(`models/${LIVE_MODEL}`);
    expect(off.setup.generationConfig.translationConfig).toBeUndefined();
    expect(off.setup.systemInstruction.parts[0].text).not.toContain('Kubernetes');

    const on = buildSetupPayload({
      mode: 'conversation',
      sourceLang: 'en',
      targetLang: 'ja',
      glossary: SAMPLE_GLOSSARY,
      glossaryEnabled: true,
    });
    expect(on.setup.systemInstruction.parts[0].text).toContain('Kubernetes');
  });

  it('takes the model names from the server settings, and keeps the wire format of a renamed model', () => {
    const names = { translateModel: 'gemini-9-live-translate', liveModel: 'gemini-9-live' };
    const simul = buildSetupPayload({ mode: 'simul', sourceLang: 'ko', targetLang: 'ja', glossary: SAMPLE_GLOSSARY, ...names });
    expect(simul.setup.model).toBe('models/gemini-9-live-translate');
    expect(simul.setup.generationConfig.translationConfig.targetLanguageCode).toBe('ja');
    expect(simul.setup.systemInstruction.parts[0].text).toContain('Kubernetes -> 쿠버네티스');
    expect(simul.route.fallbackModel).toBe('gemini-9-live');
    expect(buildSetupPayload({ mode: 'conversation', ...names }).setup.model).toBe('models/gemini-9-live');
  });

  it('turns the glossary around when the partner is the one who is translated', () => {
    const glossary = [{ source: '비빔밥', target: 'ビビンバ', transcription: 'ビビンバ' }];
    const textOf = (snap) => buildSetupPayload(snap).setup.systemInstruction.parts[0].text;
    const dual = new DualSpeakerCoordinator({ getUrl: async () => '', getPairSnapshot: () => ({ sourceLang: 'ko', targetLang: 'ja', glossary, glossaryEnabled: true }) });
    expect(textOf(dual._snapshotFor('A'))).toContain('비빔밥 → ビビンバ');
    expect(textOf(dual._snapshotFor('B'))).toContain('ビビンバ → 비빔밥');
    expect(textOf({ mode: 'simul', sourceLang: 'ko', targetLang: 'ko', glossary })).toContain('ビビンバ -> 비빔밥'); // "listen"
  });
});

describe('Phase 3: Runtime 1007 Auto-Fallback Integration', () => {
  let server;

  afterEach(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      server = null;
    }
  });

  it('automatically falls back from gemini-4-live-translate to gemini-4-live when server rejects systemInstruction with 1007', async () => {
    server = http.createServer();
    const wss = attachMockGemini(server, { rejectSystemInstructionOnTranslate: true });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    const fallbacks = [];
    const session = new LiveSession({
      getUrl: async () => `ws://127.0.0.1:${port}/mock-live?access_token=mock-phase3`,
      getConfigSnapshot: () => ({
        mode: 'simul',
        targetLang: 'ko',
        glossary: SAMPLE_GLOSSARY,
        glossaryEnabled: true,
        glossaryRoutingMode: 'translate-first',
      }),
      WebSocketImpl: WebSocket,
    });
    session.addEventListener('model-fallback', (e) => fallbacks.push(e.detail));

    await session.start();

    expect(session.state).toBe('CONNECTED');
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0].from).toBe(TRANSLATE_MODEL);
    expect(fallbacks[0].to).toBe(LIVE_MODEL);
    expect(wss.seenSetups).toHaveLength(1);
    expect(wss.seenSetups[0].model).toBe(`models/${LIVE_MODEL}`);
    expect(wss.seenSetups[0].generationConfig.translationConfig).toBeUndefined();
    expect(wss.seenSetups[0].systemInstruction.parts[0].text).toContain('Kubernetes');

    session.stop();
  });
});

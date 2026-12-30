import { describe, expect, it, afterEach } from 'vitest';
import http from 'node:http';
import { WebSocket } from 'ws';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { arrayBufferToBase64, base64ToInt16, int16ToFloat32 } from '../src/audio/resampler.js';
import { PcmPlayer } from '../src/audio/player.js';
import { buildDirectApiKeyUrl, resolveSessionUrl } from '../src/engine/auth.js';
import { DEFAULT_VOICE } from '../src/languages.js';
import { LIVE_MODEL, TRANSLATE_MODEL } from '../src/engine/protocol.js';
import { buildSetupPayload } from '../src/engine/model-router.js';
import { LiveSession } from '../src/engine/live-session.js';
import { attachMockGemini } from '../mock/gemini-mock.js';

describe('Phase 1: PCM Resampling & 16kHz/24kHz Audio Alignment', () => {
  /** Runs the real worklet file on one second of sound. */
  function capture(sampleRate, level, seconds = 1) {
    const chunks = [];
    let Processor;
    vm.runInNewContext(readFileSync('public/pcm-worklet.js', 'utf8'), {
      sampleRate,
      AudioWorkletProcessor: class { constructor() { this.port = { postMessage: (data) => chunks.push(data) }; } },
      registerProcessor: (name, type) => { Processor = type; },
    });
    const node = new Processor({ processorOptions: { targetRate: 16000, chunkMs: 100 } });
    for (let i = 0; i < (sampleRate * seconds) / 100; i++) node.process([[new Float32Array(100).fill(level)]]);
    return chunks;
  }

  it('sends ten 100 ms chunks for one second of sound at every device rate', () => {
    for (const rate of [48000, 44100, 24000, 16000, 8000]) {
      const chunks = capture(rate, 0.5);
      expect([rate, Math.abs(chunks.length - 10) <= 1]).toEqual([rate, true]);
      expect(chunks[0].pcm.byteLength).toBe(3200);
      expect(chunks[0].rms).toBeCloseTo(0.5, 2);
    }
    expect(capture(8000, 0.5)).toHaveLength(10); // a headset at 8 kHz gave only 5, so the speech was twice as fast
  });

  it('keeps the level from the microphone to the player', () => {
    const [{ pcm }] = capture(16000, -0.5, 0.1);
    expect(int16ToFloat32(new Int16Array(pcm))[7]).toBeCloseTo(-0.5, 3);
  });

  it('decodes 24 kHz base64 PCM and schedules AudioBufferSourceNode on PcmPlayer', async () => {
    const scheduled = [];
    class FakeAudioContext {
      constructor({ sampleRate } = {}) {
        this.sampleRate = sampleRate || 24000;
        this.state = 'running';
        this.currentTime = 0;
        this.destination = {};
      }
      createGain() {
        return {
          gain: { value: 1, cancelScheduledValues() {}, setTargetAtTime() {} },
          connect() {},
        };
      }
      createBuffer(channels, length, rate) {
        const data = new Float32Array(length);
        return {
          numberOfChannels: channels,
          length,
          sampleRate: rate,
          duration: length / rate,
          getChannelData: () => data,
        };
      }
      createBufferSource() {
        return {
          buffer: null,
          connect() {},
          start: (at) => scheduled.push({ at, duration: 0.1 }),
          stop() {},
        };
      }
      async resume() {}
      async suspend() { this.state = 'suspended'; }
      async close() { this.state = 'closed'; }
    }
    const prevAudioContext = globalThis.AudioContext;
    globalThis.AudioContext = FakeAudioContext;
    try {
      const player = new PcmPlayer(24000);
      const pcm24 = new Int16Array(2400).fill(16384); // 100ms @ 24kHz
      const b64 = arrayBufferToBase64(pcm24.buffer);
      expect(base64ToInt16(b64).length).toBe(2400);

      const bytes = player.enqueue(b64);
      expect(bytes).toBe(4800);
      expect(player.context.sampleRate).toBe(24000);
      expect(scheduled).toHaveLength(1);
      expect(player.isPlaying(0)).toBe(true);
      await player.close();
    } finally {
      globalThis.AudioContext = prevAudioContext;
    }
  });
});

describe('Phase 1: Dual-Auth & gemini-4-live-translate Setup Protocol', () => {
  it('builds valid gemini-4-live-translate setup payload for Simul mode and omits speechConfig for instant voice replication', () => {
    expect(DEFAULT_VOICE).toBe('');
    const defaultPayload = buildSetupPayload({
      mode: 'simul',
      targetLang: 'ko',
      glossaryEnabled: false,
    }).setup;
    expect(defaultPayload.model).toBe(`models/${TRANSLATE_MODEL}`);
    expect(defaultPayload.generationConfig.speechConfig).toBeUndefined();

    const payload = buildSetupPayload({
      mode: 'simul',
      targetLang: 'ko',
      voice: 'Kore',
      echoTargetLanguage: false,
    });
    expect(payload.setup.model).toBe(`models/${TRANSLATE_MODEL}`);
    expect(payload.setup.generationConfig.responseModalities).toEqual(['AUDIO']);
    expect(payload.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Kore');
    expect(payload.setup.generationConfig.translationConfig).toEqual({
      targetLanguageCode: 'ko',
      echoTargetLanguage: false,
    });
    expect(payload.setup.inputAudioTranscription).toEqual({});
    expect(payload.setup.outputAudioTranscription).toEqual({});
    expect(payload.setup.systemInstruction).toBeUndefined();
  });

  it('builds valid gemini-4-live setup payload for bidirectional Conversation mode', () => {
    const payload = buildSetupPayload({
      mode: 'conversation',
      sourceLang: 'en',
      targetLang: 'ja',
      glossary: [{ source: 'Kubernetes', target: 'クバネティス', transcription: 'Kubernetes' }],
    });
    expect(payload.setup.model).toBe(`models/${LIVE_MODEL}`);
    expect(payload.setup.generationConfig.translationConfig).toBeUndefined();
    expect(payload.setup.systemInstruction.parts[0].text).toContain('Kubernetes');
  });

  it('resolves direct API key URL, ephemeral token URL, and mock URL', async () => {
    const direct = await resolveSessionUrl({ apiKey: 'test-key-123' });
    expect(direct).toBe(buildDirectApiKeyUrl('test-key-123'));
    expect(direct).toContain('BidiGenerateContent?key=test-key-123');

    const mockUrl = await resolveSessionUrl({
      mock: true,
      location: { protocol: 'http:', host: 'localhost:5174', search: '' },
    });
    expect(mockUrl).toMatch(/^ws:\/\/localhost:5174\/mock-live\?access_token=mock-/);

    const tokenUrl = await resolveSessionUrl({
      apiKey: '',
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ url: 'wss://example.test/constrained?access_token=ephem-1' }),
      }),
    });
    expect(tokenUrl).toBe('wss://example.test/constrained?access_token=ephem-1');
  });
});

describe('Phase 1: LiveSession WebSocket Integration against Mock Gemini', () => {
  let server;
  let port;

  afterEach(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      server = null;
    }
  });

  it('completes setup handshake, streams 16 kHz PCM, and receives translated transcripts & 24 kHz audio', async () => {
    server = http.createServer();
    attachMockGemini(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;

    const events = { statuses: [], transcripts: [], audio: [], usage: [], turns: 0 };
    const session = new LiveSession({
      getUrl: async () => `ws://127.0.0.1:${port}/mock-live?access_token=mock-phase1`,
      getConfigSnapshot: () => ({ mode: 'simul', targetLang: 'ko', voice: 'Kore' }),
      WebSocketImpl: WebSocket,
    });

    session.addEventListener('status', (e) => events.statuses.push(e.detail.state));
    session.addEventListener('transcript', (e) => events.transcripts.push(e.detail));
    session.addEventListener('audio', (e) => events.audio.push(e.detail));
    session.addEventListener('usage', (e) => events.usage.push(e.detail.usageMetadata));
    session.addEventListener('turn', () => {
      events.turns++;
    });

    await session.start();
    expect(session.state).toBe('CONNECTED');

    const pcmChunk = new Int16Array(1600).buffer; // 100ms @ 16kHz
    for (let i = 0; i < 16; i++) {
      session.pushAudio(pcmChunk, 0.2, 100);
    }

    await new Promise((resolve) => {
      const check = setInterval(() => {
        if (events.turns >= 1) {
          clearInterval(check);
          resolve();
        }
      }, 20);
      setTimeout(() => {
        clearInterval(check);
        resolve();
      }, 3000);
    });

    session.stop();
    expect(events.statuses).toContain('CONNECTED');
    expect(events.transcripts.some((t) => t.kind === 'input')).toBe(true);
    expect(events.transcripts.some((t) => t.kind === 'output')).toBe(true);
    expect(events.audio.length).toBeGreaterThan(0);
    expect(events.usage.length).toBeGreaterThan(0);
  });
});

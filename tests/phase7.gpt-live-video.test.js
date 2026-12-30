import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CostTracker,
  GPT_LIVE_AUDIO_USD_PER_MIN,
  GPT_LIVE_VIDEO_USD_PER_MIN,
} from '../src/engine/cost-tracker.js';
import { parseGptLiveEvent } from '../src/engine/gpt-live-session.js';
import { GPT_LIVE_MODEL, buildGptLiveInstruction } from '../src/engine/protocol.js';

describe('Phase 7: GPT-Live 1.2 Cost Tracker ($0.05/min audio, $0.07/min video)', () => {
  it('accumulates flat per-minute charges for audio and video modes and resets cleanly', () => {
    const tracker = new CostTracker({ limitUsd: 5.0 });
    tracker.recordFlatDurationCost(60_000, GPT_LIVE_AUDIO_USD_PER_MIN);
    expect(tracker.getSummary().totalUsd).toBeCloseTo(0.05, 5);

    tracker.recordFlatDurationCost(60_000, GPT_LIVE_VIDEO_USD_PER_MIN);
    expect(tracker.getSummary().totalUsd).toBeCloseTo(0.12, 5);

    tracker.reset();
    expect(tracker.getSummary().totalUsd).toBe(0);
  });
});

describe('Phase 7: parseGptLiveEvent & Live Camera Vision Prompt', () => {
  it('maps OpenAI oai-events schema and Realtime fallback events cleanly', () => {
    expect(parseGptLiveEvent({ type: 'session.started', session: { model: GPT_LIVE_MODEL } })).toMatchObject({
      kind: 'session-started',
      session: { model: GPT_LIVE_MODEL },
    });
    expect(parseGptLiveEvent({ type: 'session.input_transcript.delta', delta: '안녕' })).toMatchObject({
      kind: 'transcript',
      stream: 'input',
      text: '안녕',
      finished: false,
    });
    expect(parseGptLiveEvent({ type: 'session.output_transcript.delta', delta: 'こんにちは' })).toMatchObject({
      kind: 'transcript',
      stream: 'output',
      text: 'こんにちは',
      finished: false,
    });
    expect(parseGptLiveEvent({ type: 'session.closed', reason: 'normal' })).toMatchObject({
      kind: 'closed',
      reason: 'normal',
    });
    expect(parseGptLiveEvent({ type: 'response.output_audio_transcript.delta', delta: 'はい' })).toMatchObject({
      kind: 'transcript',
      stream: 'output',
      text: 'はい',
      finished: false,
    });
    expect(parseGptLiveEvent({ type: 'response.done' })).toEqual({ kind: 'turn' });
    expect(parseGptLiveEvent({ type: 'error', error: { message: 'bad key' } })).toEqual({
      kind: 'error',
      message: 'bad key',
    });
  });

  it('says if the camera is on when the session starts', () => {
    const off = buildGptLiveInstruction('ko', 'ja');
    const on = buildGptLiveInstruction('ko', 'ja', [], 'polite', { cameraOn: true });
    expect(off).toContain('The camera is OFF now');
    expect(on).toContain('The camera is ON now');
    expect(on).not.toContain('The camera is OFF now');
  });
});

describe('Phase 7: Server Proxy Endpoints & UI Controls', () => {
  let server;

  afterEach(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      server = null;
    }
  });

  it('serves hasOpenAiKey in /api/config and validates /api/openai/session in mock mode', async () => {
    const prevMock = process.env.MOCK_GEMINI;
    const prevModel = process.env.OPENAI_LIVE_MODEL;
    process.env.MOCK_GEMINI = '1';
    process.env.OPENAI_LIVE_MODEL = GPT_LIVE_MODEL; // the owner may have another one in .env
    try {
      vi.resetModules();
      const mod = await import('../server.js');
      server = mod.createAppServer({ useHttps: false });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();

      const cfg = await fetch(`http://127.0.0.1:${port}/api/config`).then((r) => r.json());
      expect(cfg.openaiLiveModel).toBe(GPT_LIVE_MODEL);
      expect(typeof cfg.hasOpenAiKey).toBe('boolean');

      const bad = await fetch(`http://127.0.0.1:${port}/api/openai/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sdp: '' }),
      });
      expect(bad.status).toBe(400);

      const ok = await fetch(`http://127.0.0.1:${port}/api/openai/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n', session: { model: GPT_LIVE_MODEL } }),
      });
      expect(ok.status).toBe(201);
      const body = await ok.json();
      expect(body.model).toBe(GPT_LIVE_MODEL);
      expect(body.transport?.sdp).toContain('v=0');
    } finally {
      if (prevMock === undefined) delete process.env.MOCK_GEMINI;
      else process.env.MOCK_GEMINI = prevMock;
      if (prevModel === undefined) delete process.env.OPENAI_LIVE_MODEL;
      else process.env.OPENAI_LIVE_MODEL = prevModel;
    }
  });

  it('contains engine switch, camera preview, OpenAI key, and eagerness controls in index.html', () => {
    const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8');
    for (const id of [
      'engineSwitch',
      'engineGeminiBtn',
      'engineGptBtn',
      'cameraToggleBtn',
      'cameraPreviewWrap',
      'cameraPreviewVideo',
      'cameraFlipBtn',
      'openaiApiKeyInput',
      'gptVoiceSelect',
      'eagernessSelect',
    ]) {
      expect(html).toContain(id);
    }
  });
});

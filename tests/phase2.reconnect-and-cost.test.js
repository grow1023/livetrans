import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveSession, resolveReconnectTimings } from '../src/engine/live-session.js';
import { CostTracker, formatCostDurationBadge } from '../src/engine/cost-tracker.js';

class MockWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0; // CONNECTING
    this.sent = [];
    this.binaryType = 'arraybuffer';
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.onclose = null;
    MockWebSocket.instances.push(this);

    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1; // OPEN
      this.onopen?.({});
    });
  }
  send(raw) {
    const parsed = JSON.parse(raw);
    this.sent.push(parsed);
    if (parsed.setup) {
      queueMicrotask(() => {
        if (this.readyState === 1) {
          this.onmessage?.({ data: JSON.stringify({ setupComplete: {} }) });
        }
      });
    }
  }
  close(code = 1000, reason = '') {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  emitServer(msg) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

describe('Phase 2: Zero-Drop VAD Auto-Reconnect State Machine', () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves production (8m30s / 9m45s) and VITE_RECONNECT_TEST_SEC=60 timings', () => {
    const prod = resolveReconnectTimings({}, {});
    expect(prod.softReconnectMs).toBe(510_000);
    expect(prod.hardReconnectMs).toBe(585_000);
    expect(prod.vadSilenceMs).toBe(1_000);

    const testTimings = resolveReconnectTimings({}, { VITE_RECONNECT_TEST_SEC: '60' });
    expect(testTimings.softReconnectMs).toBe(60_000);
    expect(testTimings.hardReconnectMs).toBe(75_000);
  });

  it('transitions CONNECTED -> PENDING_RECONNECT -> RECONNECTING -> CONNECTED on 1.0s VAD silence and preserves config snapshot', async () => {
    const timings = resolveReconnectTimings({}, { VITE_RECONNECT_TEST_SEC: '60' });
    const snapshotConfig = {
      mode: 'conversation',
      sourceLang: 'en',
      targetLang: 'ko',
      voice: 'Aoede',
      glossary: [{ source: 'Cloud Run', target: '클라우드 런', transcription: 'Cloud Run' }],
    };
    const transitions = [];
    const handoffs = [];

    const session = new LiveSession({
      getUrl: async () => 'wss://mock.test/live',
      getConfigSnapshot: () => snapshotConfig,
      WebSocketImpl: MockWebSocket,
      timings,
    });
    session.addEventListener('status', (e) => transitions.push(e.detail.state));
    session.addEventListener('handoff', (e) => handoffs.push(e.detail));

    await session.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(session.state).toBe('CONNECTED');
    expect(MockWebSocket.instances).toHaveLength(1);

    // At 59s, still CONNECTED
    await vi.advanceTimersByTimeAsync(59_000);
    expect(session.state).toBe('CONNECTED');

    // At 60s, enters PENDING_RECONNECT
    await vi.advanceTimersByTimeAsync(1_000);
    expect(session.state).toBe('PENDING_RECONNECT');

    const pcm = new Int16Array(1600).buffer;
    // 600ms silence -> speech burst -> 600ms silence should NOT trigger handoff
    for (let i = 0; i < 6; i++) session.pushAudio(pcm, 0.002, 100);
    session.pushAudio(pcm, 0.25, 100);
    for (let i = 0; i < 6; i++) session.pushAudio(pcm, 0.002, 100);
    await vi.advanceTimersByTimeAsync(10);
    expect(session.state).toBe('PENDING_RECONNECT');
    expect(MockWebSocket.instances).toHaveLength(1);

    // Continuous 1.0s silence (4 more 100ms silent chunks after 600ms = 1000ms total)
    for (let i = 0; i < 4; i++) session.pushAudio(pcm, 0.002, 100);
    expect(session.state).toBe('RECONNECTING');

    await vi.advanceTimersByTimeAsync(10);
    expect(session.state).toBe('CONNECTED');
    expect(MockWebSocket.instances).toHaveLength(2);
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0].reason).toBe('vad-silence');

    const newSetup = MockWebSocket.instances[1].sent[0].setup;
    expect(newSetup.model).toBe('models/gemini-4-live');
    expect(newSetup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Aoede');
    expect(newSetup.systemInstruction.parts[0].text).toContain('Cloud Run');

    expect(transitions).toEqual([
      'CONNECTING',
      'CONNECTED',
      'PENDING_RECONNECT',
      'RECONNECTING',
      'CONNECTED',
    ]);

    session.stop();
  });

  it('forces handoff at hard deadline during continuous speech and prevents duplicate handoffs via lock', async () => {
    const timings = resolveReconnectTimings({}, { VITE_RECONNECT_TEST_SEC: '60' });
    const session = new LiveSession({
      getUrl: async () => 'wss://mock.test/live',
      getConfigSnapshot: () => ({ mode: 'simul', targetLang: 'ja', voice: 'Kore' }),
      WebSocketImpl: MockWebSocket,
      timings,
    });

    const handoffs = [];
    session.addEventListener('handoff', (e) => handoffs.push(e.detail));

    await session.start();
    await vi.advanceTimersByTimeAsync(10);

    // Soft trigger at 60s + simultaneous goAway shouldn't spawn duplicate connections
    await vi.advanceTimersByTimeAsync(60_000);
    MockWebSocket.instances[0].emitServer({ goAway: { timeLeft: '10s' } });
    expect(session.state).toBe('PENDING_RECONNECT');

    // Continuous speech (rms 0.25) -> never triggers VAD silence
    const pcm = new Int16Array(1600).buffer;
    session.pushAudio(pcm, 0.25, 100);

    // Advance past 75s hard deadline
    await vi.advanceTimersByTimeAsync(16_000);
    expect(session.state).toBe('CONNECTED');
    expect(MockWebSocket.instances).toHaveLength(2);
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0].reason).toBe('hard-timeout');

    session.stop();
  });
});

describe('Phase 2: Real-Time Cost Tracker & $5 Budget Alert', () => {
  it('tracks audio fallback and usageMetadata without double-counting across rotated connections', () => {
    let clock = 1000;
    const tracker = new CostTracker({ limitUsd: 5.0, nowFn: () => clock });
    const alerts = [];
    tracker.addEventListener('budget-alert', (e) => alerts.push(e.detail));

    tracker.startSession();
    // 60 seconds of input audio = 1500 tokens ($0.00525), 60 seconds of output = 2,880,000 bytes ($0.0315)
    tracker.recordInputAudio(60_000, 1);
    tracker.recordOutputAudioBytes(24000 * 2 * 60, 1);
    clock += 65_000;

    let summary = tracker.getSummary();
    expect(summary.totalUsd).toBeCloseTo(0.03675, 4);
    expect(summary.badgeText).toBe('$0.04 · 01:05');

    //usageMetadata supersedes duration estimate for conn 1 without double counting
    tracker.recordUsageMetadata({ promptTokenCount: 2000, responseTokenCount: 2000 }, 1);
    summary = tracker.getSummary();
    // 2000 * 3.5 / 1M + 2000 * 21 / 1M = 0.007 + 0.042 = 0.049
    expect(summary.totalUsd).toBeCloseTo(0.049, 5);

    // A report for one short turn does not replace the estimate of a long talk.
    const talk = new CostTracker({ limitUsd: 5 });
    talk.recordInputAudio(600_000, 1);
    talk.recordOutputAudioBytes(24000 * 2 * 300, 1);
    const before = talk.getSummary().totalUsd;
    talk.recordUsageMetadata({ promptTokenCount: 300, responseTokenCount: 100 }, 1);
    expect(before).toBeCloseTo(0.21, 2);
    expect(talk.getSummary().totalUsd).toBeCloseTo(before, 6);

    // Connection 2 rotates in and adds another $5.00 worth of output tokens
    tracker.recordUsageMetadata({ promptTokenCount: 10000, responseTokenCount: 240000 }, 2);
    summary = tracker.getSummary();
    expect(summary.limitExceeded).toBe(true);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].totalUsd).toBeGreaterThanOrEqual(5.0);

    // Subsequent updates do not re-fire alert
    tracker.recordUsageMetadata({ promptTokenCount: 20000, responseTokenCount: 250000 }, 2);
    expect(alerts).toHaveLength(1);

    expect(formatCostDurationBadge(1.234, 3665)).toBe('$1.23 · 1:01:05');
  });
});

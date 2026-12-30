import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WakeLockController } from '../src/mobile/wake-lock.js';
import { HalfDuplexGate } from '../src/audio/half-duplex.js';
import { NetworkRecoveryController } from '../src/engine/network-recovery.js';
import { AudioRecorder } from '../src/audio/recorder.js';

describe('Phase 4: Wake Lock & Idle AudioContext Suspension', () => {
  it('acquires screen wake lock, re-acquires on visibilitychange, and releases on idle', async () => {
    const releasedFlags = [];
    let requestCount = 0;
    const listeners = {};

    const doc = {
      visibilityState: 'visible',
      addEventListener: (ev, fn) => { listeners[ev] = fn; },
      removeEventListener: (ev) => { delete listeners[ev]; },
    };
    const nav = {
      wakeLock: {
        request: async (type) => {
          expect(type).toBe('screen');
          requestCount++;
          const sentinel = {
            released: false,
            addEventListener: () => {},
            release: async () => {
              sentinel.released = true;
              releasedFlags.push(true);
            },
          };
          return sentinel;
        },
      },
    };

    const controller = new WakeLockController({ nav, doc });
    const ok = await controller.acquire();
    expect(ok).toBe(true);
    expect(controller.isHeld).toBe(true);
    expect(requestCount).toBe(1);

    // Simulate OS dropping lock on background, then returning visible
    controller.sentinel.released = true;
    listeners.visibilitychange?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(requestCount).toBe(2);

    await controller.release();
    expect(controller.isHeld).toBe(false);
    expect(releasedFlags.length).toBeGreaterThanOrEqual(1);
    controller.destroy();
  });

  it('requests echoCancellation & noiseSuppression and suspends AudioContext on idle', async () => {
    let capturedConstraints = null;
    let suspended = false;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: async (c) => {
          capturedConstraints = c;
          return { getAudioTracks: () => [{ addEventListener() {}, getSettings: () => ({ deviceId: 'mic-1' }) }], getTracks: () => [{ stop() {} }] };
        },
      },
    });
    vi.stubGlobal('AudioContext', class {
      constructor() { this.state = 'running'; this.destination = {}; this.audioWorklet = { addModule: async () => {} }; }
      createMediaStreamSource() { return { connect: () => ({ connect: () => ({ connect() {} }) }) }; }
      createGain() { return { gain: { value: 1 }, connect() {} }; }
      async suspend() { this.state = 'suspended'; suspended = true; }
      async resume() { this.state = 'running'; }
      async close() { this.state = 'closed'; }
    });
    vi.stubGlobal('AudioWorkletNode', class {
      constructor() { this.port = { onmessage: null }; }
      connect(n) { return n; }
      disconnect() {}
    });

    try {
      const rec = new AudioRecorder();
      await rec.start();
      expect(capturedConstraints.audio.echoCancellation).toBe(true);
      expect(capturedConstraints.audio.noiseSuppression).toBe(true);
      expect(capturedConstraints.audio.autoGainControl).toBe(true);

      await rec.suspend();
      expect(suspended).toBe(true);
      expect(rec.context.state).toBe('suspended');
      await rec.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('Phase 4: Half-Duplex Echo Loop Guard (250ms)', () => {
  it('mutes mic during playback + 250ms guard tail in PTT mode', () => {
    const gate = new HalfDuplexGate({ guardMs: 250, enabled: true });
    let playingUntil = 10.5; // playing up to 10.5s
    let now = 10.2;

    const fakePlayer = {
      isPlaying: (tailSec) => playingUntil + tailSec > now,
    };

    // During active playback
    expect(gate.shouldMuteMic(fakePlayer, { pttMode: true })).toBe(true);

    // 150ms after playback stopped (within 250ms guard) -> still muted
    now = 10.65;
    expect(gate.shouldMuteMic(fakePlayer, { pttMode: true })).toBe(true);

    // 300ms after playback stopped (past 250ms guard) -> unmuted
    now = 10.8;
    expect(gate.shouldMuteMic(fakePlayer, { pttMode: true })).toBe(false);

    // Disabled -> never mutes
    gate.setEnabled(false);
    now = 10.2;
    expect(gate.shouldMuteMic(fakePlayer, { pttMode: true })).toBe(false);
  });
});

describe('Phase 4: Network Offline/Online Exponential Backoff (1s -> 2s -> 4s, max 3)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('schedules 1000ms, 2000ms, 4000ms retries then triggers retries-exhausted', async () => {
    const winListeners = {};
    const navState = { onLine: true };
    const win = {
      addEventListener: (ev, fn) => { winListeners[ev] = fn; },
      removeEventListener: (ev) => { delete winListeners[ev]; },
    };

    const reconnectCalls = [];
    const scheduledDelays = [];
    let exhaustedDetail = null;

    const recovery = new NetworkRecoveryController({
      onReconnect: () => reconnectCalls.push(Date.now()),
      win,
      nav: navState,
    });
    recovery.addEventListener('retry-scheduled', (e) => scheduledDelays.push(e.detail.delayMs));
    recovery.addEventListener('retries-exhausted', (e) => { exhaustedDetail = e.detail; });

    recovery.setSessionActive(true);

    // Attempt 1: 1000ms
    const r1 = recovery.scheduleRetry('drop 1');
    expect(r1).toMatchObject({ scheduled: true, delayMs: 1000, attempt: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(reconnectCalls).toHaveLength(1);

    // Attempt 2: 2000ms
    const r2 = recovery.scheduleRetry('drop 2');
    expect(r2).toMatchObject({ scheduled: true, delayMs: 2000, attempt: 2 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(reconnectCalls).toHaveLength(2);

    // Attempt 3: 4000ms
    const r3 = recovery.scheduleRetry('drop 3');
    expect(r3).toMatchObject({ scheduled: true, delayMs: 4000, attempt: 3 });
    await vi.advanceTimersByTimeAsync(4000);
    expect(reconnectCalls).toHaveLength(3);

    // Attempt 4: exhausted -> triggers Retry Toast event
    const r4 = recovery.scheduleRetry('drop 4');
    expect(r4.exhausted).toBe(true);
    expect(exhaustedDetail).toMatchObject({ attempts: 3 });
    expect(scheduledDelays).toEqual([1000, 2000, 4000]);

    // Offline -> online resets attempts and immediately reconnects
    navState.onLine = false;
    winListeners.offline?.();
    navState.onLine = true;
    winListeners.online?.();
    expect(reconnectCalls).toHaveLength(4);
    expect(recovery.attempts).toBe(0);

    recovery.destroy();
  });
});

describe('Phase 4: PWA Manifest, Icons & HTML Meta Tags', () => {
  it('validates manifest.json, generated PNG icons, service worker, and PWA meta tags', () => {
    const root = process.cwd();
    const manifestPath = join(root, 'public', 'manifest.json');
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.some((i) => i.sizes === '192x192')).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable')).toBe(true);

    expect(existsSync(join(root, 'public', 'icons', 'icon-192.png'))).toBe(true);
    expect(existsSync(join(root, 'public', 'icons', 'icon-512.png'))).toBe(true);
    expect(existsSync(join(root, 'public', 'icons', 'icon-maskable-512.png'))).toBe(true);
    expect(existsSync(join(root, 'public', 'sw.js'))).toBe(true);

    const html = readFileSync(join(root, 'index.html'), 'utf8');
    expect(html).toMatch(/<link rel="manifest" href="\/manifest\.json"[^>]*>/);
    expect(html).toContain('apple-mobile-web-app-capable');
    expect(html).toContain('mobilePttDock');
    expect(html).toContain('retryToast');
  });
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { attachMockGemini } from '../mock/gemini-mock.js';
import { PcmPlayer } from '../src/audio/player.js';
import { arrayBufferToBase64 } from '../src/audio/resampler.js';
import { LiveSession } from '../src/engine/live-session.js';
import {
  HISTORY_STORAGE_KEY,
  MAX_HISTORY_TURNS,
  appendHistoryTurn,
  clearHistory,
  formatHistoryMarkdown,
  loadHistory,
  saveHistory,
} from '../src/history-store.js';
import { getTravelCategories } from '../src/travel-phrases.js';

describe('Phase 6: PcmPlayer Playback Speed', () => {
  it('applies playbackRate to AudioBufferSourceNode and scales nextTime / isPlaying duration', () => {
    const createdSources = [];
    vi.stubGlobal('AudioContext', class {
      constructor() { this.state = 'running'; this.currentTime = 1.0; this.destination = {}; }
      createGain() { return { gain: { value: 1, cancelScheduledValues() {}, setTargetAtTime() {} }, connect() {} }; }
      createBuffer(_ch, len, rate) { return { duration: len / rate, getChannelData: () => new Float32Array(len) }; }
      createBufferSource() {
        const src = { buffer: null, playbackRate: { value: 1 }, connect() {}, start() {}, stop() {} };
        createdSources.push(src);
        return src;
      }
      async resume() { this.state = 'running'; }
      async suspend() { this.state = 'suspended'; }
      async close() { this.state = 'closed'; }
    });

    try {
      const player = new PcmPlayer(24000, 4);
      const loud = new Int16Array(24000); // 1.0s buffer at 24kHz
      loud.fill(4000);
      const b64 = arrayBufferToBase64(loud.buffer);

      expect(player.setPlaybackRate(0.85)).toBe(0.85);
      player.enqueue(b64);
      expect(createdSources[0].playbackRate.value).toBe(0.85);
      expect(player.nextTime).toBeCloseTo(1.04 + 1.0 / 0.85, 2);
      expect(player.isPlaying()).toBe(true);

      player.flush();
      expect(player.setPlaybackRate(1.15)).toBe(1.15);
      player.enqueue(b64);
      expect(createdSources[1].playbackRate.value).toBe(1.15);
      expect(player.nextTime).toBeCloseTo(1.04 + 1.0 / 1.15, 2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('Phase 6: Text Turn Translation (clientContent) via LiveSession & Mock Gemini', () => {
  let server;

  afterEach(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      server = null;
    }
  });

  it('sends text phrase via sendText() and receives translated transcript + turnComplete', async () => {
    server = http.createServer();
    attachMockGemini(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    const session = new LiveSession({
      getUrl: async () => `ws://127.0.0.1:${port}/mock-live?access_token=mock-text`,
      getConfigSnapshot: () => ({ mode: 'conversation', sourceLang: 'ko', targetLang: 'ja', glossaryEnabled: false }),
      WebSocketImpl: WebSocket,
    });

    const outputs = [];
    let turnDone = false;
    session.addEventListener('transcript', (e) => {
      if (e.detail.kind === 'output') outputs.push(e.detail.text);
    });
    session.addEventListener('turn', () => { turnDone = true; });

    expect(session.sendText('계산해 주세요.')).toBe(false);
    await session.start();
    expect(session.sendText('계산해 주세요.')).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(outputs.join('')).toContain('계산해 주세요.');
    expect(turnDone).toBe(true);
    session.stop();
  });
});

describe('Phase 6: Travel Phrasebook, History Store & UI Elements', () => {
  it('provides 7 localized travel phrase categories in Korean and English', () => {
    const koCats = getTravelCategories('ko');
    const enCats = getTravelCategories('en');
    expect(koCats).toHaveLength(7);
    expect(enCats).toHaveLength(7);
    expect(koCats[0].label).toBe('식당·카페');
    expect(koCats[0].phrases.length).toBeGreaterThanOrEqual(5);
    expect(enCats[0].phrases.length).toBe(koCats[0].phrases.length);
  });

  it('saves, caps at 100 turns, exports Markdown, and clears conversation history', () => {
    const mem = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k),
    });

    try {
      let list = [];
      for (let i = 0; i < MAX_HISTORY_TURNS + 15; i++) {
        list = appendHistoryTurn({
          pane: i % 2 === 0 ? 'A' : 'B',
          langA: 'ko',
          langB: 'ja',
          inputText: `입력 ${i}`,
          outputText: `出力 ${i}`,
        }, list);
      }
      expect(list).toHaveLength(MAX_HISTORY_TURNS);
      expect(loadHistory()).toHaveLength(MAX_HISTORY_TURNS);
      expect(loadHistory()[0].inputText).toBe('입력 15');

      const md = formatHistoryMarkdown(saveHistory(list.slice(-2)), { langAName: 'Korean', langBName: 'Japanese' });
      expect(md).toContain('# Live Translator Conversation (Korean ↔ Japanese)');
      expect(md).toContain('입력 114');
      expect(md).toContain('出力 114');

      clearHistory();
      expect(mem.has(HISTORY_STORAGE_KEY)).toBe(false);
      expect(loadHistory()).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('includes Show Card, Phrasebook Drawer, Speed, Quick Tone, and Export controls in index.html', () => {
    const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8');
    for (const id of [
      'showCardOverlay',
      'showCardPrimary',
      'showCardFlipBtn',
      'quickPhraseDrawer',
      'togglePhraseDrawerBtn',
      'textTranslateInput',
      'quickToneBtn',
      'speedBtn',
      'exportChatBtn',
    ]) {
      expect(html).toContain(id);
    }
  });
});

import http from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { attachMockGemini } from '../mock/gemini-mock.js';
import { AudioRecorder } from '../src/audio/recorder.js';
import { DualSpeakerCoordinator } from '../src/engine/dual-speaker.js';
import { GptLiveSession } from '../src/engine/gpt-live-session.js';
import { LiveSession } from '../src/engine/live-session.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

describe('Phase 10: Gemini session under fast changes', () => {
  let server, wss, getUrl;
  beforeEach(async () => {
    server = http.createServer();
    wss = attachMockGemini(server);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    getUrl = async () => {
      await wait(60);
      return `ws://127.0.0.1:${port}/mock-live?access_token=mock-x`;
    };
  });
  afterEach(() => new Promise((r) => {
    wss.clients.forEach((c) => c.terminate());
    server.close(r);
  }));

  it('uses the newest language when it changes twice while connecting', async () => {
    let targetLang = 'en';
    const session = new LiveSession({
      getUrl, WebSocketImpl: WebSocket,
      getConfigSnapshot: () => ({ mode: 'simul', sourceLang: 'ko', targetLang, glossaryEnabled: false }),
    });
    const first = session.start();
    targetLang = 'ja';
    void session.restart();
    targetLang = 'fr';
    await Promise.all([first, session.restart()]);
    expect(session.state).toBe('CONNECTED');
    expect(wss.seenSetups.at(-1).generationConfig.translationConfig.targetLanguageCode).toBe('fr');
    session.stop();
  });

  it('gives a second start the same pending connection', async () => {
    const session = new LiveSession({ getUrl, WebSocketImpl: WebSocket, getConfigSnapshot: () => ({ mode: 'simul', sourceLang: 'ko', targetLang: 'ja' }) });
    void session.start();
    await session.start();
    expect(session.state).toBe('CONNECTED');
    session.stop();
  });

  it('reconnects a speaker whose session dropped while nobody was talking', async () => {
    const dual = new DualSpeakerCoordinator({ getUrl, WebSocketImpl: WebSocket, getPairSnapshot: () => ({ sourceLang: 'ko', targetLang: 'ja' }) });
    await dual.activateSpeaker('A');
    dual.deactivate();
    wss.clients.forEach((c) => c.close());
    await vi.waitFor(() => expect(dual.sessions.A.state).toBe('ERROR'));
    await dual.activateSpeaker('A');
    expect(dual.sessions.A.state).toBe('CONNECTED');
    dual.stopAll();
  });
});

describe('Phase 10: GPT-Live never opens a second paid session', () => {
  it('ignores an error about one request while the session runs, but reports it before the connection', () => {
    const session = new GptLiveSession({ getConfigSnapshot: () => ({}) });
    const states = [];
    session.addEventListener('status', (e) => states.push(e.detail.state));
    session.stopped = false;
    session.state = 'CONNECTED';
    session._handleDataMessage(JSON.stringify({ type: 'error', error: { message: 'busy response' } }));
    expect(states).toEqual([]);
    session.state = 'CONNECTING';
    session._handleDataMessage(JSON.stringify({ type: 'error', error: { message: 'bad key' } }));
    expect(states).toEqual(['ERROR']);
  });
});

describe('Phase 10: the microphone is released', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('stops a stream that arrives after stop(), and shares one pending start', async () => {
    const tracks = [];
    const getUserMedia = vi.fn(async () => {
      await wait(20);
      const track = { stop: vi.fn(), addEventListener() {} };
      tracks.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    });
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    const recorder = new AudioRecorder();
    const starts = [recorder.start(), recorder.start()];
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    await recorder.stop();
    expect(await Promise.all(starts)).toEqual([false, false]);
    expect(tracks[0].stop).toHaveBeenCalled();
    expect(recorder.running).toBe(false);
  });
});

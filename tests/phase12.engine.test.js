import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PcmPlayer } from '../src/audio/player.js';
import { resolveSessionUrl } from '../src/engine/auth.js';
import { GptLiveSession } from '../src/engine/gpt-live-session.js';
import { detectTextScriptLang, resolvePaneTarget, writtenBy } from '../src/engine/lang-classifier.js';
import { LiveSession } from '../src/engine/live-session.js';
import { JOURNEY_DELAYS_MS, NetworkRecoveryController } from '../src/engine/network-recovery.js';
import { buildConversationInstruction } from '../src/engine/protocol.js';
import { classifyError } from '../src/notices.js';

class FakeTrack extends EventTarget {
  constructor(kind, options = {}) {
    super();
    Object.assign(this, { kind, readyState: 'live', muted: false, enabled: true }, options);
  }
  stop() { this.readyState = 'ended'; }
  happen(type) {
    if (type === 'ended') this.readyState = 'ended';
    else this.muted = type === 'mute';
    this.dispatchEvent(new Event(type));
  }
}

class FakePeer extends EventTarget {
  static all = [];
  constructor() {
    super();
    Object.assign(this, { connectionState: 'new', iceGatheringState: 'complete', localDescription: { sdp: 'offer' }, tracks: [], transceivers: [] });
    FakePeer.all.push(this);
  }
  addTrack(track) { this.tracks.push(track); }
  addTransceiver(kind, init) {
    const sender = { track: null, replaceTrack: vi.fn(async (track) => { sender.track = track; }) };
    this.transceivers.push({ kind, init, sender });
    return { sender };
  }
  createDataChannel() {
    this.dc = { readyState: 'open', sent: [], send(raw) { this.sent.push(JSON.parse(raw)); }, close() { this.readyState = 'closed'; this.onclose?.(); } };
    return this.dc;
  }
  async createOffer() { return { type: 'offer', sdp: 'offer' }; }
  async setLocalDescription() {}
  async setRemoteDescription() {}
  close() { this.connectionState = 'closed'; }
  become(state) {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }
}

let mics, cameras, getUserMedia, answer, snapshot;
const peer = () => FakePeer.all.at(-1);
const say = (session, event) => session._handleDataMessage(JSON.stringify(event));
const context = (session) => peer().dc.sent.filter((e) => e.type === 'session.thinking.append').map((e) => e.content);

function open(options = {}) {
  const session = new GptLiveSession({ getConfigSnapshot: () => snapshot, fetchImpl: (...args) => answer(...args), ...options });
  session.seen = [];
  for (const type of ['status', 'mic-lost', 'mic-back', 'idle', 'camera-change', 'camera-failed', 'flat-cost']) {
    session.addEventListener(type, ({ detail }) => session.seen.push([type, detail.state || detail]));
  }
  session.states = () => session.seen.filter(([type]) => type === 'status').map(([, state]) => state);
  return session;
}
async function connected(options, start) {
  const session = open(options);
  await session.start(start);
  peer().become('connected');
  say(session, { type: 'session.started', session: { model: 'gpt-live-1.2' } });
  return session;
}

beforeEach(() => {
  vi.useFakeTimers();
  FakePeer.all = [];
  mics = [];
  cameras = [];
  snapshot = { sourceLang: 'ko', targetLang: 'ja' };
  getUserMedia = vi.fn(async ({ audio }) => {
    const track = new FakeTrack(audio ? 'audio' : 'video');
    (audio ? mics : cameras).push(track);
    return { getTracks: () => [track], getAudioTracks: () => (audio ? [track] : []), getVideoTracks: () => (audio ? [] : [track]) };
  });
  answer = vi.fn(async () => ({ ok: true, json: async () => ({ sdp: 'answer', model: 'gpt-live-1.2' }) }));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('RTCPeerConnection', FakePeer);
  vi.stubGlobal('document', { visibilityState: 'visible', createElement: () => ({ paused: true, play: vi.fn(async () => {}) }) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Phase 12: GPT-Live notices what no longer works', () => {
  it('reports a lost connection after some seconds, but not a short gap', async () => {
    const session = await connected();
    peer().become('disconnected');
    expect(session.isCutOff).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    peer().become('connected');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(session.state).toBe('CONNECTED');
    peer().become('disconnected');
    await vi.advanceTimersByTimeAsync(7000);
    expect(session.state).toBe('ERROR');
    await session.restart();
    peer().become('connected');
    expect([session.state, FakePeer.all.length]).toEqual(['CONNECTED', 2]);
    session.stop();
    expect(session.states().at(-1)).toBe('DISCONNECTED');
  });

  it('reports a data channel that the other side closed, and stays silent about its own close', async () => {
    const session = await connected();
    await session.restart();
    peer().become('connected');
    expect(session.states()).not.toContain('ERROR');
    peer().dc.onclose();
    expect(session.state).toBe('ERROR');
  });

  it('gives up a request without an answer, so that the retry and the other engine can start', async () => {
    let signal;
    answer = vi.fn((url, init) => new Promise((resolve, reject) => {
      signal = init.signal;
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const session = open();
    let message = '';
    session.addEventListener('status', ({ detail }) => { message = detail.message; });
    void session.start();
    await vi.advanceTimersByTimeAsync(26_000);
    expect(session.states()).toEqual(['CONNECTING', 'ERROR']);
    expect(classifyError(message, { online: true })).toBe('server');
    expect([signal.aborted, mics[0].readyState]).toEqual([true, 'ended']);

    void session.restart();
    await vi.advanceTimersByTimeAsync(10);
    session.stop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(signal.aborted).toBe(true);
    expect(session.states()).toEqual(['CONNECTING', 'ERROR', 'CONNECTING', 'DISCONNECTED']);
  });

  it('gives up when the network blocks the sound, and not while the browser asks for the microphone', async () => {
    let allow;
    const real = getUserMedia.getMockImplementation();
    getUserMedia.mockImplementationOnce((c) => new Promise((resolve) => { allow = () => resolve(real(c)); }));
    const session = open();
    void session.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(session.state).toBe('CONNECTING');
    allow();
    await vi.advanceTimersByTimeAsync(26_000);
    expect(session.state).toBe('ERROR');
  });

  it('tells about a microphone that a call or an unplugged headset took', async () => {
    const session = await connected();
    mics[0].happen('mute');
    await vi.advanceTimersByTimeAsync(1000);
    mics[0].happen('unmute');
    await vi.advanceTimersByTimeAsync(5000);
    mics[0].happen('mute');
    await vi.advanceTimersByTimeAsync(4000);
    expect(session.micLost).toBe(true);
    mics[0].happen('ended');
    const news = session.seen.filter(([type]) => type.startsWith('mic-'));
    expect(news).toEqual([['mic-back', {}], ['mic-lost', { ended: false }], ['mic-lost', { ended: true }]]);
    session.stop();
    mics[0].happen('unmute');
    expect(session.seen.filter(([type]) => type.startsWith('mic-'))).toHaveLength(3);
  });

  it('starts the voice again after another app, and says when the browser wants a tap', async () => {
    const session = await connected();
    const el = session._ensureAudioEl();
    el.srcObject = {};
    expect(await session.resumeMedia()).toBe(true);
    expect(el.play).toHaveBeenCalled();
    el.play = async () => { throw new DOMException('no tap', 'NotAllowedError'); };
    expect(await session.resumeMedia()).toBe(false);
    session.stop();
    expect(await session.resumeMedia()).toBe(true);
  });

  it('tells when nobody talks any more, sooner while it is paused', async () => {
    const session = await connected();
    const idle = () => session.seen.filter(([type]) => type === 'idle').length;
    await vi.advanceTimersByTimeAsync(500_000);
    say(session, { type: 'session.input_transcript.delta', delta: '네' });
    await vi.advanceTimersByTimeAsync(590_000);
    expect(idle()).toBe(0);
    session.setMicMuted(true);
    await vi.advanceTimersByTimeAsync(170_000);
    expect(idle()).toBe(0);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(idle()).toBeGreaterThan(0);
  });
});

describe('Phase 12: the microphone of GPT-Live', () => {
  it('keeps an open microphone in a restart, and asks again for another or a lost one', async () => {
    const session = await connected();
    await session.restart();
    expect([getUserMedia.mock.calls.length, peer().tracks[0] === mics[0], mics[0].readyState]).toEqual([1, true, 'live']);
    snapshot = { ...snapshot, deviceId: 'headset' };
    await session.restart();
    expect([getUserMedia.mock.calls.length, mics[0].readyState]).toEqual([2, 'ended']);
    mics[1].muted = true;
    await session.restart();
    expect([getUserMedia.mock.calls.length, mics[1].readyState]).toEqual([3, 'ended']);
    session.stop();
    expect(mics[2].readyState).toBe('ended');
  });

  it('translates typed text without a microphone, and opens it when the traveler wants to talk', async () => {
    const blocked = async () => { throw new DOMException('denied', 'NotAllowedError'); };
    getUserMedia.mockImplementationOnce(blocked);
    const session = await connected({}, { listen: false });
    expect(session.state).toBe('CONNECTED');
    expect(peer().transceivers[0]).toMatchObject({ kind: 'audio', init: { direction: 'sendrecv' } });
    expect(session.sendText('배가 아파요')).toBe(true);
    await session.start();
    expect([FakePeer.all.length, peer().tracks[0] === mics[0]]).toEqual([2, true]);
    await session.start(); // listens already
    expect(FakePeer.all).toHaveLength(2);
    session.stop();

    getUserMedia.mockImplementationOnce(blocked);
    await session.start();
    expect(session.state).toBe('ERROR'); // to talk needs the microphone
  });
});

describe('Phase 12: the camera of GPT-Live', () => {
  it('goes back to the first camera when the other one is busy, and is off when none opens', async () => {
    const busy = async () => { throw new DOMException('busy', 'NotReadableError'); };
    const session = open();
    await session.setCameraEnabled(true);
    getUserMedia.mockImplementationOnce(busy);
    expect(await session.flipCamera()).toBe('environment');
    expect([session.cameraEnabled, session.localVideoStream.getTracks()[0] === cameras[1]]).toEqual([true, true]);
    getUserMedia.mockImplementationOnce(busy).mockImplementationOnce(busy);
    await expect(session.flipCamera()).rejects.toThrow('busy');
    expect([session.cameraEnabled, session.facingMode]).toEqual([false, 'environment']);
    expect(session.seen.at(-1)[1]).toMatchObject({ enabled: false, stream: null });
  });

  it('comes back when the phone mutes or ends it, but not behind a held photo', async () => {
    const session = await connected({ keepCamera: true });
    await session.setCameraEnabled(true);
    cameras[0].muted = true;
    await session.reviveCamera();
    expect(cameras).toHaveLength(2);
    cameras[1].happen('ended');
    await vi.advanceTimersByTimeAsync(1);
    expect(cameras).toHaveLength(3);
    await session.setVideoHeld(true);
    cameras[2].happen('ended');
    await vi.advanceTimersByTimeAsync(1);
    expect(cameras).toHaveLength(3);
  });

  it('sends no live picture and counts no video while a photo is held', async () => {
    const session = await connected({ keepCamera: true });
    await session.setCameraEnabled(true);
    const { sender } = peer().transceivers.at(-1);
    const price = async () => {
      await vi.advanceTimersByTimeAsync(1000);
      return session.seen.filter(([type]) => type === 'flat-cost').at(-1)[1].usdPerMin;
    };
    expect([sender.track, await price()]).toEqual([cameras[0], 0.07]);
    await session.setVideoHeld(true);
    expect([sender.track, cameras[0].readyState, cameras[0].enabled, await price()]).toEqual([null, 'live', true, 0.05]);
    await session.restart();
    expect(peer().transceivers.at(-1).sender.track).toBeNull();
    await session.setVideoHeld(false);
    expect(peer().transceivers.at(-1).sender.track).toBe(cameras[0]);
  });

  it('closes with stop() also when no call was started', async () => {
    const session = open();
    await session.setCameraEnabled(true);
    session.stop();
    expect([session.cameraEnabled, cameras[0].readyState]).toEqual([false, 'ended']);
    const opening = session.setCameraEnabled(true);
    session.stop();
    await opening;
    expect([session.cameraEnabled, cameras.map((t) => t.readyState)]).toEqual([false, ['ended', 'ended']]);
  });

  it('leaves no camera open when it is switched off or opened again while a call starts', async () => {
    const session = open();
    await session.setCameraEnabled(true);
    let allow;
    const real = getUserMedia.getMockImplementation();
    const slow = () => getUserMedia.mockImplementationOnce(real).mockImplementationOnce((c) => new Promise((resolve) => { allow = () => resolve(real(c)); }));
    session._stopVideoTracks(); // as in a restart
    slow();
    let starting = session.start();
    await vi.advanceTimersByTimeAsync(1);
    await session.setCameraEnabled(false);
    allow();
    await starting;
    expect(cameras.map((t) => t.readyState)).toEqual(['ended', 'ended']);
    session.stop();

    await session.setCameraEnabled(true);
    session._stopVideoTracks();
    slow();
    starting = session.start();
    await vi.advanceTimersByTimeAsync(1);
    await session.reviveCamera();
    allow();
    await starting;
    expect(cameras.filter((t) => t.readyState === 'live')).toEqual(session.localVideoStream.getTracks());
    session.stop();
    expect(cameras.every((t) => t.readyState === 'ended')).toBe(true);
  });

  it('limits what a call sends, and tells the model when the camera changed during the start', async () => {
    const session = open();
    await session.start();
    expect(peer().transceivers.at(-1).init.sendEncodings[0].maxBitrate).toBeLessThanOrEqual(1_000_000);
    peer().dc.readyState = 'connecting';
    await session.setCameraEnabled(true);
    peer().dc.readyState = 'open';
    say(session, { type: 'session.started' });
    expect(context(session)).toEqual(['The camera is now on.']);
  });

  it('tells a call that starts behind a held photo why it sees nothing', async () => {
    snapshot = { mode: 'companion', me: 'Korean', other: 'Japanese' };
    const session = open({ keepCamera: true });
    await session.setCameraEnabled(true);
    await session.setVideoHeld(true);
    await session.start();
    say(session, { type: 'session.started' });
    expect(context(session).join()).toMatch(/still photo.*read_photo/);
  });
});

describe('Phase 12: the reading speed reaches the model', () => {
  it('is in the instructions of a new session, and goes out silently on a change', async () => {
    const session = open();
    session.setPlaybackRate(0.85);
    await session.start();
    const body = JSON.parse(answer.mock.calls[0][1].body);
    expect(body.session.instructions).toMatch(/slowly/i);
    peer().become('connected');
    session.setPlaybackRate(1.15);
    session.setPlaybackRate(1.15);
    expect(peer().dc.sent.map((e) => e.type)).toEqual(['session.thinking.append']);
  });

  it('is told to the companion when its session starts, because the server writes those instructions', async () => {
    snapshot = { mode: 'companion', me: 'Korean', other: 'Japanese' };
    const session = open({ keepCamera: true });
    session.setPlaybackRate(0.85);
    await session.start();
    say(session, { type: 'session.started' });
    expect(context(session).join()).toMatch(/slowly/i);
  });

  it('is not lost when it changes while the session opens', async () => {
    const session = open();
    await session.start();
    peer().dc.readyState = 'connecting';
    session.setPlaybackRate(0.85);
    peer().dc.readyState = 'open';
    say(session, { type: 'session.started' });
    expect(context(session).join()).toMatch(/slowly/i);
  });
});

describe('Phase 12: the Gemini engine on a bad network', () => {
  class Socket {
    static all = [];
    constructor() {
      Object.assign(this, { readyState: 1, bufferedAmount: 0, sent: [] });
      Socket.all.push(this);
      queueMicrotask(() => this.onopen?.({}));
    }
    send(raw) {
      this.sent.push(JSON.parse(raw));
      if (raw.includes('"setup"')) queueMicrotask(() => this.onmessage?.({ data: '{"setupComplete":{}}' }));
    }
    close() { this.readyState = 2; } // a dead socket reports its end much later
  }

  it('leaves a socket that no longer sends, and gives the newest speech to the next one', async () => {
    const session = new LiveSession({ getUrl: async () => 'wss://x', getConfigSnapshot: () => ({ mode: 'conversation' }), WebSocketImpl: Socket });
    await session.start();
    const pcm = new Int16Array(1600).buffer;
    session.pushAudio(pcm);
    Socket.all[0].bufferedAmount = 230_000;
    session.pushAudio(pcm);
    session.pushAudio(pcm);
    expect(session.state).toBe('ERROR');
    await session.connect();
    expect(session.state).toBe('CONNECTED');
    expect(Socket.all.map((s) => s.sent.filter((m) => m.realtimeInput).length)).toEqual([1, 2]);
    Socket.all[0].onclose?.({ code: 1006 });
    expect(session.state).toBe('CONNECTED');
    session.stop();
  });

  it('does not take the speech that waited in a tunnel for a dead socket', async () => {
    class SlowSocket extends Socket {
      send(raw) { super.send(raw); this.bufferedAmount += raw.length; }
    }
    const session = new LiveSession({ getUrl: async () => 'wss://x', getConfigSnapshot: () => ({ mode: 'conversation' }), WebSocketImpl: SlowSocket });
    const pcm = new Int16Array(1600).buffer;
    const starting = session.start();
    for (let i = 0; i < 150; i++) session.pushAudio(pcm); // 15 s, the most that is kept
    await starting;
    const socket = Socket.all.at(-1);
    for (let i = 0; i < 60; i++) {
      socket.bufferedAmount = Math.max(0, socket.bufferedAmount - 12_500); // 1 Mbit/s for 100 ms
      session.pushAudio(pcm);
    }
    expect(session.state).toBe('CONNECTED');
    for (let i = 0; i < 60; i++) session.pushAudio(pcm); // now nothing goes out any more
    expect(session.state).toBe('ERROR');
    session.stop();
  });

  it('limits the wait for a token', async () => {
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
    const fetchImpl = (url, { signal } = {}) => new Promise((resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason)));
    const outcome = vi.fn();
    resolveSessionUrl({ apiKey: '', location: null, fetchImpl }).catch((err) => outcome(classifyError(err, { online: true })));
    limit.abort();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toHaveBeenCalledWith('server');
    timeout.mockRestore();
  });

  it('does not wait without end for a sound output that needs a tap', async () => {
    vi.stubGlobal('AudioContext', class {
      constructor() { this.state = 'suspended'; }
      createGain() { return { gain: {}, connect() {} }; }
      resume() { return new Promise(() => {}); }
    });
    const player = new PcmPlayer();
    const ready = vi.fn();
    void player.init().then(() => player.resume()).then(ready);
    await vi.advanceTimersByTimeAsync(3100);
    expect(ready).toHaveBeenCalled();
  });

  it('goes on trying through a long tunnel', async () => {
    const tries = [];
    const recovery = new NetworkRecoveryController({ delaysMs: JOURNEY_DELAYS_MS, win: null, nav: { onLine: true }, onReconnect: () => { tries.push(Date.now()); recovery.scheduleRetry(); } });
    recovery.setSessionActive(true);
    recovery.scheduleRetry();
    await vi.advanceTimersByTimeAsync(110_000);
    expect(tries.length).toBeGreaterThan(10);
    expect(Math.max(...tries.slice(1).map((at, i) => at - tries[i]))).toBeLessThanOrEqual(10_000);
    recovery.destroy();
  });
});

describe('Phase 12: who speaks which language', () => {
  const samples = {
    mn: 'Сайн байна уу', km: 'សួស្តី', lo: 'ສະບາຍດີ', my: 'မင်္ဂလာပါ', ne: 'नमस्ते', cs: 'Dobrý den', hu: 'Jó napot', iw: 'שלום',
    he: 'שלום', el: 'Καλημέρα', uk: 'Доброго дня', ro: 'Bună ziua', ja: '右です', zh: '你好', 'zh-Hant': '你好', vi: 'Xin chào', tr: 'Merhaba', th: 'สวัสดี', en: 'Hello', fa: 'سلام',
  };

  it('knows the partner of a Korean traveler in every language', () => {
    for (const [langB, text] of Object.entries(samples)) {
      expect([langB, writtenBy(text, 'ko', langB), resolvePaneTarget({ kind: 'input', text, langB })]).toEqual([langB, 'B', 'B']);
      expect([langB, writtenBy('안녕하세요', 'ko', langB)]).toEqual([langB, 'A']);
      expect([langB, writtenBy(text, langB, 'ko')]).toEqual([langB, 'A']);
    }
  });

  it('does not decide by a word that both sides use, and names a script without a pair', () => {
    expect(writtenBy('OK, check-in', 'ko', 'ja')).toBe('');
    expect(writtenBy('1,000', 'ko', 'en')).toBe('');
    expect(writtenBy('hola', 'en', 'es')).toBe('');
    expect(['Google Pay 돼요', 'QR code 찍어주세요', 'Wi-Fi 비밀번호'].map((s) => writtenBy(s, 'ko', 'en'))).toEqual(['A', 'A', 'A']);
    expect([detectTextScriptLang('สวัสดี'), detectTextScriptLang('右'), detectTextScriptLang('Hello')]).toEqual(['th', 'ja', 'en']);
  });

  it('never forbids one of the two languages of the talk', () => {
    for (const [code, name] of [['zh', 'Chinese'], ['es', 'Spanish'], ['fr', 'French']]) {
      const ban = buildConversationInstruction('ko', code).split('\n').find((line) => line.includes('NEVER speak'));
      expect(ban).not.toContain(name);
    }
  });
});

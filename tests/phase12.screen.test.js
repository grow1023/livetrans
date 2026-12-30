// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CameraTools, cameraNoticeCode } from '../src/camera-tools.js';
import { LANG_COUNTRY_MAP, pickVoice } from '../src/flags.js';
import { appendHistoryTurn } from '../src/history-store.js';
import { UI_STRINGS } from '../src/locale-scaffold.js';
import { getNotice } from '../src/notices.js';
import { clearSide, isNetworkFault, needsReconnect, splitSpeakers } from '../src/ui-state.js';

const HTML = readFileSync('index.html', 'utf8');
const $ = (sel) => document.querySelector(sel);
const wait = (ms) => vi.advanceTimersByTimeAsync(ms);
const MINUTE = 60_000;
/** The clock jumps. Only the last two seconds are played, because a page has many timers. */
const later = (ms) => {
  vi.setSystemTime(Date.now() + ms - 2000);
  return wait(2000);
};

class Track extends EventTarget {
  constructor(kind) {
    super();
    Object.assign(this, { kind, readyState: 'live', muted: false, enabled: true });
  }
  stop() { this.readyState = 'ended'; }
}

/** The back camera of a phone with a lamp and a zoom. It keeps what the app asked for. */
class CameraTrack extends Track {
  constructor() {
    super('video');
    this.asked = [];
  }
  getCapabilities() { return { torch: true, zoom: { min: 1, max: 20 }, focusMode: ['continuous'] }; }
  getSettings() { return { zoom: 1 }; }
  async applyConstraints({ advanced }) {
    if (this.refuses) throw new Error('refused');
    this.asked.push(advanced[0]);
  }
}

/** jsdom has no canvas: a drawing that does nothing, on pixels that are all black. */
const fakeContext = () => new Proxy({}, {
  get: (it, name) => it[name] ?? ({
    measureText: () => ({ width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
    getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  }[name] || (() => {})),
  set: (it, name, value) => { it[name] = value; return true; },
});

class Peer extends EventTarget {
  static all = [];
  constructor() {
    super();
    Object.assign(this, { connectionState: 'new', iceGatheringState: 'complete', localDescription: { sdp: 'offer' } });
    Peer.all.push(this);
  }
  addTrack() {}
  addTransceiver() { return { sender: { replaceTrack: async () => {} } }; }
  createDataChannel() {
    this.dc = { readyState: 'open', sent: [], send(raw) { this.sent.push(JSON.parse(raw)); }, close() { this.readyState = 'closed'; } };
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
  say(event) { this.dc.onmessage({ data: JSON.stringify(event) }); }
  hear(delta) { this.say({ type: 'session.input_transcript.delta', delta }); }
  answer(delta) { this.say({ type: 'session.output_transcript.delta', delta }); }
}

/** Gemini: ready at once, and it keeps what the app sends. */
class Socket {
  static all = [];
  constructor() {
    Object.assign(this, { readyState: 1, sent: [] });
    Socket.all.push(this);
    queueMicrotask(() => {
      this.onopen();
      this.say({ setupComplete: {} });
    });
  }
  send(raw) { this.sent.push(JSON.parse(raw)); }
  say(message) { return this.onmessage({ data: JSON.stringify(message) }); }
  close() { this.readyState = 3; }
}
class FakeAudio {
  constructor() { Object.assign(this, { state: 'running', currentTime: 0, destination: {}, audioWorklet: { addModule: async () => {} } }); }
  node() { return { gain: { value: 1, cancelScheduledValues() {}, setTargetAtTime() {} }, fftSize: 0, getFloatTimeDomainData() {}, connect: (next) => next, disconnect() {} }; }
  createMediaStreamSource() { return this.node(); }
  createGain() { return this.node(); }
  createAnalyser() { return this.node(); }
  async resume() {}
  async suspend() {}
  async close() {}
}

/** The microphone meter runs ten times a second, so only the tests that need sound have it. */
async function withSound(test) {
  globalThis.AudioContext = FakeAudio;
  try {
    await test();
  } finally {
    delete globalThis.AudioContext;
  }
}

let loginStatus = 200;
let config, sessionAnswer, mics, asked, lock, spoken, micQuestion, cameraError, cameras, photoAnswer, shared;
const peer = () => Peer.all.at(-1);
const calls = (path, method = 'GET') => asked.filter((a) => a.path === path && a.method === method).length;
const paidStarts = () => calls('/api/openai/session', 'POST');
const look = () => document.body.dataset.ui;
const label = () => $('#micBtnLabel').textContent;
const notice = () => ($('#retryToast').hidden ? '' : $('#retryToastTitle').textContent);
const rows = () => [...document.querySelectorAll('#messages .turn')].map((el) => [el.dataset.speaker, el.querySelector('.turn-input').textContent, el.querySelector('.turn-output').textContent]);
const typed = () => peer().dc.sent.filter((e) => e.type === 'session.instructions.append').length;
const ko = UI_STRINGS.ko;

function show(visible) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: visible ? 'visible' : 'hidden' });
  Object.defineProperty(document, 'hidden', { configurable: true, value: !visible });
  document.dispatchEvent(new Event('visibilitychange'));
}
async function listen() {
  $('#startAudioButton').click();
  await wait(10);
  peer().become('connected');
  await wait(10);
}
async function type(text) {
  $('#textTranslateInput').value = text;
  $('#textTranslateForm').dispatchEvent(new Event('submit', { cancelable: true }));
  await wait(10);
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  document.documentElement.innerHTML = HTML.replace(/<script[\s\S]*?<\/script>/g, '');
  localStorage.setItem('live-translator.uiLang', 'ko');
  localStorage.setItem('live-translator.langPicked', 'true');
  localStorage.setItem('live-translator.sourceLang', 'ko');
  localStorage.setItem('live-translator.targetLang', 'ja');
  config = null; // the first start has no signal
  asked = [];
  mics = [];
  spoken = [];
  lock = { held: 0 };
  micQuestion = null;
  sessionAnswer = async () => ({ ok: true, status: 201, json: async () => ({ sdp: 'answer', model: 'gpt-live-1.2' }) });
  cameraError = null;
  cameras = [];
  shared = [];
  HTMLCanvasElement.prototype.getContext = function getContext() { return (this.fakeContext ||= fakeContext()); };
  HTMLCanvasElement.prototype.toBlob = function toBlob(done) { done(new Blob(['jpeg'], { type: 'image/jpeg' })); };
  vi.stubGlobal('ImageData', class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } });
  vi.stubGlobal('createImageBitmap', async (file) => {
    if (file.type === 'text/plain') throw new Error('no picture');
    return { width: 300, height: 400, close() {} };
  });
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
  Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ files }) => {
    if (shared.error) throw shared.error;
    shared.push(files[0].name);
  } });
  HTMLDialogElement.prototype.showModal = function open() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() { this.open = false; };
  HTMLMediaElement.prototype.play = vi.fn(async () => {});
  window.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('RTCPeerConnection', Peer);
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(text) { this.text = text; } });
  vi.stubGlobal('speechSynthesis', Object.assign(new EventTarget(), {
    getVoices: () => [{ lang: 'ja-JP' }, { lang: 'ko-KR' }], cancel() {}, speak: (words) => spoken.push(words),
  }));
  vi.stubGlobal('fetch', vi.fn(async (url, { method = 'GET' } = {}) => {
    asked.push({ path: url, method });
    if (url === '/api/config') return config ? { ok: true, json: async () => config } : Promise.reject(new TypeError('Failed to fetch'));
    if (url === '/api/openai/session' && method === 'POST') return sessionAnswer();
    if (url === '/api/rates') return { ok: true, status: 200, json: async () => ({ date: '2026-12-24', won: { JPY: 8.25 } }) };
    if (url === '/api/camera-text' && method === 'POST') return photoAnswer();
    if (url === '/api/login' && method === 'POST') return { ok: loginStatus === 200, status: loginStatus, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({}) };
  }));
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('AudioWorkletNode', class { constructor() { this.port = {}; } connect(next) { return next; } disconnect() {} });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
    enumerateDevices: async () => [], addEventListener() {},
    getUserMedia: async ({ video }) => {
      if (video) {
        if (cameraError) throw cameraError;
        const track = new CameraTrack();
        cameras.push(track);
        return { getTracks: () => [track], getAudioTracks: () => [], getVideoTracks: () => [track] };
      }
      await micQuestion;
      const track = new Track('audio');
      mics.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
    },
  } });
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => {
    lock.held += 1;
    const sentinel = Object.assign(new EventTarget(), { released: false, release: async () => { sentinel.released = true; lock.held -= 1; } });
    return sentinel;
  } } });
  HTMLMediaElement.prototype.pause = () => {};
  const main = await import('../src/main.js');
  expect(main).toBeTruthy();
  await wait(10);
}, 60_000);

beforeEach(() => {
  asked.length = 0;
  spoken.length = 0;
});

afterEach(async () => {
  micQuestion = null;
  if (!$('#stopSessionButton').hidden) $('#stopSessionButton').click();
  await wait(2000);
  if (!$('#retryToast').hidden) ($('#dismissRetryToast').hidden ? $('#retryNowBtn') : $('#dismissRetryToast')).click();
  $('#clearChatBtn').click();
  $('#clearChatBtn').click();
  await wait(4000);
});

describe('Phase 12: the server settings and the login', () => {
  it('reads the settings later when the start had no signal, and asks for the password before the microphone', async () => {
    config = { hasKey: false, hasOpenAiKey: true, loginRequired: true };
    window.dispatchEvent(new Event('online'));
    await wait(10);
    expect(calls('/api/config')).toBe(1);
    $('#startAudioButton').click();
    await wait(10);
    expect([$('#loginSheet').open, mics.length, paidStarts(), look()]).toEqual([true, 0, 0, 'error']);

    loginStatus = 503;
    const send = async () => {
      $('#loginForm').dispatchEvent(new Event('submit', { cancelable: true }));
      await wait(10);
    };
    await send();
    expect($('#loginError').textContent).toBe(ko.loginUnavailable);
    loginStatus = 200;
    await send();
    expect([$('#loginSheet').open, mics.length, paidStarts(), $('#logoutRow').hidden]).toEqual([false, 1, 1, false]);

    $('#logoutBtn').click();
    await wait(10);
    expect([calls('/api/login', 'DELETE'), look(), label()]).toEqual([1, 'error', '비밀번호가 필요해요']);
    $('#startAudioButton').click();
    await send();
    expect(paidStarts()).toBe(2);
    window.dispatchEvent(new Event('online'));
    await wait(10);
    expect(calls('/api/config')).toBe(1); // one time is enough
  });
});

describe('Phase 12: a paid session ends, and never starts again without an end', { timeout: 60_000 }, () => {
  it('stops a service that opens each session and closes it again', async () => {
    await listen();
    for (let i = 0; i < 40 && paidStarts() < 40; i++) {
      peer().say({ type: 'session.closed', reason: 'fault' });
      await wait(11_000);
      peer().become('connected');
      await wait(1000);
    }
    expect(paidStarts()).toBeLessThan(20);
    expect(label()).toBe('연결 안 됨');
  });

  it('gives the full number of retries again after a connection that held', async () => {
    await listen();
    for (let i = 0; i < 16; i++) {
      peer().say({ type: 'session.closed', reason: 'fault' });
      await wait(1100);
      peer().become('connected');
      peer().hear('네');
      await wait(21_000);
    }
    expect(paidStarts()).toBe(17);
    expect(look()).toBe('listening');
  });

  it('ends a forgotten call after ten minutes, a paused one after three, and says so', async () => {
    await listen();
    await later(9 * MINUTE);
    expect(label()).toBe('듣고 있어요');
    peer().hear('안녕하세요');
    await later(9 * MINUTE);
    expect(look()).toBe('listening');
    await later(1.1 * MINUTE);
    expect([label(), notice(), lock.held]).toEqual(['통역 시작', ko.idleTitle, 0]);

    await listen();
    expect([notice(), lock.held]).toEqual(['', 1]);
    $('#startAudioButton').click();
    await wait(10);
    expect([label(), lock.held]).toEqual(['이어서 통역하기', 0]);
    await later(3.1 * MINUTE);
    expect([label(), notice()]).toEqual(['통역 시작', ko.idleTitle]);
    expect(peer().connectionState).toBe('closed');
  });

  it('ends a forgotten call also when the service drops it again and again', async () => {
    await listen();
    for (let i = 0; i < 12 && label() !== '통역 시작'; i++) {
      await later(2 * MINUTE);
      await wait(21_000);
      peer().say({ type: 'session.closed', reason: 'fault' });
      await wait(1100);
      peer().become('connected');
    }
    expect(paidStarts()).toBeLessThan(7);
    expect(notice()).toBe(ko.idleTitle);
  });

  it('leaves a healthy call alone when the phone was offline for a moment, and opens a dead one again', async () => {
    await listen();
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
    await wait(100);
    expect(paidStarts()).toBe(1);
    await wait(160_000);
    expect(lock.held).toBe(1); // the call is healthy, so the screen stays on
    window.dispatchEvent(new Event('offline'));
    peer().connectionState = 'disconnected';
    window.dispatchEvent(new Event('online'));
    await wait(100);
    expect(paidStarts()).toBe(2);
  });
});

describe('Phase 12: a lost connection', { timeout: 60_000 }, () => {
  it('keeps the screen on while it reconnects, but not without an end', async () => {
    await listen();
    sessionAnswer = async () => { throw new TypeError('Failed to fetch'); };
    window.dispatchEvent(new Event('offline'));
    peer().dc.onclose();
    await wait(20_000);
    expect(lock.held).toBe(1);
    await wait(140_000);
    expect(lock.held).toBe(0);
    sessionAnswer = async () => ({ ok: true, status: 201, json: async () => ({ sdp: 'answer' }) });
  });

  it('tells soon when a first start does not reach the server, and does not change the engine', async () => {
    localStorage.setItem('live-translator.apiKey', 'test');
    const answer = sessionAnswer;
    sessionAnswer = async () => { throw new TypeError('Failed to fetch'); };
    await listen();
    await wait(8000);
    expect([look(), notice(), paidStarts()]).toEqual(['error', '통역 서버에 연결하지 못했어요', 4]);
    expect($('#engineGptBtn').checked).toBe(true);
    localStorage.removeItem('live-translator.apiKey');
    sessionAnswer = answer;
  });

  it('changes the engine for a fault of the service, but not for a lost signal', () => withSound(async () => {
    localStorage.setItem('live-translator.apiKey', 'test');
    const answer = sessionAnswer;
    await listen();
    sessionAnswer = async () => { throw new TypeError('Failed to fetch'); };
    peer().dc.onclose();
    await wait(20_000);
    expect([paidStarts() > 3, $('#engineGptBtn').checked]).toEqual([true, true]);
    sessionAnswer = async () => ({ ok: false, status: 503, json: async () => ({ error: 'OpenAI is down' }) });
    await wait(11_000);
    expect([$('#engineGeminiBtn').checked, notice()]).toEqual([true, 'Gemini로 바꿨어요']);
    sessionAnswer = answer;
    $('#stopSessionButton').click();
    expect($('#engineGptBtn').checked).toBe(true);
    localStorage.removeItem('live-translator.apiKey');
  }));

  it('sends a typed phrase again after the connection broke, and offers the same by a button', async () => {
    await type('역이 어디예요');
    peer().become('connected');
    await wait(10);
    expect(typed()).toBe(1);
    peer().dc.onclose();
    await wait(1100);
    peer().become('connected');
    await wait(10);
    expect([Peer.all.length > 1, typed(), paidStarts()]).toEqual([true, 1, 2]);

    await wait(31_000); // nobody answers
    expect(notice()).toBe('통역 서버에 연결하지 못했어요');
    $('#retryNowBtn').click();
    await wait(10);
    peer().become('connected');
    await wait(10);
    expect([typed(), paidStarts()]).toEqual([1, 3]);
    peer().answer('駅はどこですか');
    await wait(1200);
    expect(rows()).toEqual([['A', '역이 어디예요', '駅はどこですか']]);
    await wait(31_000);
    expect([notice(), label(), paidStarts()]).toEqual(['', '통역 시작', 3]);
  });
});

describe('Phase 12: what the main button and the notice say', () => {
  it('asks for the microphone only while the question is open', () => withSound(async () => {
    let allow;
    let open;
    micQuestion = new Promise((resolve) => { allow = resolve; });
    const answer = sessionAnswer;
    sessionAnswer = () => new Promise((resolve) => { open = () => resolve(answer()); });
    $('#startAudioButton').click();
    await wait(500);
    expect(label()).toBe('연결하고 있어요');
    await wait(200);
    expect(label()).toBe('마이크를 허용해 주세요');
    allow();
    await wait(200);
    expect(label()).toBe('연결하고 있어요');
    open();
    await wait(10);
    sessionAnswer = answer;
  }));

  it('offers a tap when the browser keeps the voice silent after a call', async () => {
    await listen();
    const audio = { srcObject: {}, paused: true };
    const { play } = HTMLMediaElement.prototype;
    HTMLMediaElement.prototype.play = async () => { throw new DOMException('tap first', 'NotAllowedError'); };
    peer().ontrack({ streams: [audio.srcObject] });
    await wait(10);
    expect([notice(), $('#retryNowBtn').textContent]).toEqual([ko.soundTitle, ko.soundOnBtn]);
    HTMLMediaElement.prototype.play = play;
    $('#retryNowBtn').click();
    await wait(10);
    expect(notice()).toBe('');
  });

  it('takes the microphone again after a phone call, and tells when it was unplugged', async () => {
    await listen();
    show(false);
    mics.at(-1).stop();
    mics.at(-1).dispatchEvent(new Event('ended'));
    await wait(100);
    expect(notice()).toBe('');
    show(true);
    await wait(1100);
    peer().become('connected');
    expect([label(), paidStarts(), mics.at(-1).readyState]).toEqual(['듣고 있어요', 2, 'live']);
    mics.at(-1).stop();
    mics.at(-1).dispatchEvent(new Event('ended'));
    await wait(10);
    expect([label(), notice()]).toEqual(['마이크 꺼짐', '마이크를 찾지 못했어요']);
  });
});

describe('Phase 12: who said it', () => {
  it('makes a quick answer in the other language a turn of its own', async () => {
    await listen();
    peer().hear('얼마예요?');
    await wait(500);
    peer().hear('はい、');
    peer().hear('千五百円です');
    peer().answer('いくらですか?');
    await wait(1200);
    peer().answer('네, 천오백 엔이에요.');
    await wait(1200);
    expect(rows()).toEqual([['A', '얼마예요?', 'いくらですか?'], ['B', 'はい、千五百円です', '네, 천오백 엔이에요.']]);
  });

  it('keeps my sentence mine when the partner button is tapped at once', async () => {
    $('#toggleSplitViewBtn').click();
    $('#speakerABtn').click();
    await wait(10);
    peer().become('connected');
    peer().hear('화장실이 어디에 ');
    $('#speakerBBtn').click();
    await wait(10);
    peer().hear('있나요?');
    await wait(1000);
    peer().answer('トイレはどこですか');
    await wait(1200);
    expect(rows()).toEqual([['A', '화장실이 어디에 있나요?', 'トイレはどこですか']]);
    expect($('#messagesB').textContent).toContain('トイレはどこですか');
    $('#toggleSplitViewBtn').click();
  });

  it.each([
    ['얼마예요?はい、千五百円です', 'ja', ['얼마예요?', 'はい、千五百円です']],
    ['얼마예요? 1,500円です', 'ja', ['얼마예요?', ' 1,500円です']],
    ['How much is it? 천오백원이에요', 'en', ['How much is it?', ' 천오백원이에요']],
    ['얼마예요? It is fifteen dollars', 'en', ['얼마예요?', ' It is fifteen dollars']],
    ['여기 Wi-Fi 있어요?', 'en', null],
    ['괜찮아요. OK', 'ja', null],
    ['이거 ラーメン', 'ja', null],
    ['안녕하세요. 반갑습니다', 'ja', null],
    ['저는 Wi-Fi 되나요 Yes we have it', 'en', ['저는 Wi-Fi 되나요 ', 'Yes we have it']],
    ['저는 ラーメン을 정말 좋아해요', 'ja', null], // one person who names a foreign thing
    ['私は김치が大好きですよね', 'ja', null],
    ['Can I get 비빔밥 without the egg please', 'en', null],
    ['Can I get 비빔밥? Thank you very much', 'en', null],
    ['With 비빔밥 instead of the rice', 'en', null],
    ['', 'ja', null],
  ])('splits %s', (text, langB, expected) => {
    expect(splitSpeakers(text, 'ko', langB)).toEqual(expected);
  });

  it.each(['cs:Dobrý den, jak se máte', 'hu:Jó napot kívánok önnek', 'el:Γειά σας', 'mn:Сайн байна уу', 'km:សួស្តី', 'lo:ສະບາຍດີ', 'ka:გამარჯობა', 'ne:नमस्ते', 'iw:שלום'])('knows the partner by the letters: %s', (line) => {
    const [lang, text] = line.split(':');
    expect(clearSide(text, 'ko', lang)).toBe('B');
    expect(clearSide('안녕하세요', 'ko', lang)).toBe('A');
    expect(clearSide('OK', 'ko', lang)).toBe('');
  });

  it('leaves a foreign word in a sentence to the button that was pressed', () => {
    expect(['Do you want 김치 with that', 'This is 비빔밥'].map((text) => clearSide(text, 'ko', 'en'))).toEqual(['', '']);
    expect([clearSide('여기 Wi-Fi 있어요?', 'ko', 'en'), clearSide('저는 라멘이 좋아요 ラメン', 'ko', 'ja')]).toEqual(['A', 'A']);
  });
});

describe('Phase 12: Gemini', () => {
  it('ends only the turn of the person whose session says so, and tells the end of a held sentence', () => withSound(async () => {
    localStorage.setItem('live-translator.apiKey', 'test');
    $('#engineGeminiBtn').checked = true;
    $('#engineGeminiBtn').dispatchEvent(new Event('change', { bubbles: true }));
    $('#toggleSplitViewBtn').click();
    const press = async (id) => {
      $(id).click();
      await wait(20);
      return Socket.all.at(-1);
    };
    const mine = await press('#speakerABtn');
    await mine.say({ serverContent: { inputTranscription: { text: '화장실이 어디예요?' } } });
    await mine.say({ serverContent: { outputTranscription: { text: 'トイレは' } } });
    const theirs = await press('#speakerBBtn');
    expect(theirs).not.toBe(mine);
    await theirs.say({ serverContent: { inputTranscription: { text: 'まっすぐ行って' } } });
    await mine.say({ serverContent: { outputTranscription: { text: 'どこですか' }, turnComplete: true } });
    await theirs.say({ serverContent: { inputTranscription: { text: '右です' } } });
    await theirs.say({ serverContent: { outputTranscription: { text: '쭉 가서 오른쪽이에요' }, turnComplete: true } });
    expect(rows()).toEqual([['A', '화장실이 어디예요?', 'トイレはどこですか'], ['B', 'まっすぐ行って右です', '쭉 가서 오른쪽이에요']]);
    $('#toggleSplitViewBtn').click();
    $('#stopSessionButton').click();

    $('#pttToggle').checked = true;
    $('#pttToggle').dispatchEvent(new Event('change', { bubbles: true }));
    $('#startAudioButton').dispatchEvent(new Event('pointerdown', { cancelable: true }));
    await wait(20);
    const held = Socket.all.at(-1);
    const ends = () => held.sent.filter((m) => m.realtimeInput?.audioStreamEnd).length;
    expect(ends()).toBe(0);
    $('#startAudioButton').dispatchEvent(new Event('pointerup'));
    await wait(400);
    expect(ends()).toBe(1);

    $('#engineGptBtn').checked = true;
    $('#engineGptBtn').dispatchEvent(new Event('change', { bubbles: true }));
    localStorage.removeItem('live-translator.apiKey');
  }));
});

describe('Phase 12: read the translation again', () => {
  it('reads aloud with the voice of the phone while the interpreter does not listen', async () => {
    await listen();
    peer().hear('감사합니다');
    peer().answer('ありがとうございます');
    await wait(1200);
    const mic = mics.at(-1);
    $('#messages .act-replay').click();
    await wait(10);
    expect([spoken[0].text, spoken[0].lang, mic.enabled, label()]).toEqual(['ありがとうございます', 'ja', false, '통역을 들려드려요']);
    spoken[0].onend();
    expect([mic.enabled, label()]).toEqual([true, '듣고 있어요']);

    $('#messages .act-replay').click();
    await wait(30_000); // the phone never reports the end
    expect(mic.enabled).toBe(true);
    $('#messages .act-replay').click();
    $('#stopSessionButton').click();
    spoken.at(-1).onend();
    expect(label()).toBe('통역 시작');
  });

  it('picks the voice of the right country', () => {
    const voices = ['pt-PT', 'pt_BR', 'zh-CN', 'zh-TW', 'he-IL', 'en-GB'].map((lang) => ({ lang }));
    const of = (code) => pickVoice(voices, code)?.lang;
    expect([of('pt-BR'), of('pt-PT'), of('zh-Hant'), of('zh-Hans'), of('iw'), of('en'), of('mn')]).toEqual(['pt_BR', 'pt-PT', 'zh-TW', 'zh-CN', 'he-IL', 'en-GB', undefined]);
  });
});

describe('Phase 12: settings and glossary', () => {
  it('checks and saves a pasted key, keeps it when the field is empty, and takes it away with the button', async () => {
    const saved = () => Object.values(localStorage).filter((v) => v === 'sk-new').length;
    const save = async (value) => {
      $('#openAudio').click();
      $('#openKeysBtn').click();
      $('#openaiApiKeyInput').value = value;
      $('#keyForm').dispatchEvent(new Event('submit', { cancelable: true }));
      await wait(10);
      return [saved(), $('#keySheet').open];
    };
    expect(await save(' sk-new ')).toEqual([1, false]);
    expect(asked.map(({ path }) => path)).toContain('https://api.openai.com/v1/models/gpt-live-1.2');
    expect(await save('')).toEqual([1, false]);
    $('#clearOpenAiKeyBtn').click();
    expect(saved()).toBe(0);
  });

  it('reads a glossary of Korean Excel, and deletes it only at the second tap', async () => {
    const cp949 = Uint8Array.from([0xb6, 0xf3, 0xb8, 0xe0, 0x2c, ...new TextEncoder().encode('ramen')]); // 라멘,ramen
    const load = async (bytes) => {
      Object.defineProperty($('#glossaryFile'), 'files', { configurable: true, value: [{ arrayBuffer: async () => bytes.buffer }] });
      $('#glossaryFile').dispatchEvent(new Event('change'));
      await wait(1);
    };
    await load(cp949);
    expect($('#glossaryList td').textContent).toBe('라멘');
    await load(new TextEncoder().encode('김치,kimchi'));
    expect($('#glossaryList td').textContent).toBe('김치');
    $('#resetGlossary').click();
    expect([$('#glossaryCount').textContent, $('#resetGlossary').textContent]).toEqual(['1', ko.clearConfirm]);
    $('#resetGlossary').click();
    expect([$('#glossaryCount').textContent, $('#glossaryStatus').textContent]).toEqual(['0', ko.glossaryCleared]);
  });

  it('shows a ready-made phrase without a connection', async () => {
    $('#togglePhraseDrawerBtn').click();
    const phrase = $('#phraseChips button').textContent;
    $('#phraseChips button').click();
    await wait(10);
    expect(rows()).toEqual([['A', phrase, expect.stringMatching(/[ぁ-ん]/)]]);
    expect(paidStarts()).toBe(0);
  });

  it('keeps the camera button at the right edge during a call', () => {
    expect([...$('#mobilePttDock').children].at(-1).id).toBe('guideBtn');
  });
});

describe('Phase 12: the camera view', { timeout: 30_000 }, () => {
  const box = (top) => [[0.1, top], [0.9, top], [0.9, top + 0.05], [0.1, top + 0.05]];
  const lines = [
    { quad: box(0.1), label: '새우튀김 정식', text: '海老天定食' },
    { quad: box(0.3), label: '1,480엔', text: '1,480円', amount: 1480, currency: 'JPY' },
  ];
  const answer = (...rows) => async () => new Response([{ lines: lines.map((l) => l.quad) }, ...lines, ...rows, { end: true }].map((row) => `${JSON.stringify(row)}\n`).join(''));
  const photos = () => calls('/api/camera-text', 'POST');
  const state = () => $('#camState').textContent;
  const labels = () => [...document.querySelectorAll('.cam-label')];
  const shown = (sel) => !$(sel).hidden;
  const lamp = () => cameras.at(-1).asked.at(-1);
  async function open() {
    $('#guideBtn').click();
    await wait(50);
  }
  async function choose(file = new File(['x'], 'menu.jpg', { type: 'image/jpeg' })) {
    Object.defineProperty($('#camFile'), 'files', { configurable: true, value: [file] });
    Object.defineProperty($('#camFile'), 'value', { configurable: true, writable: true, value: 'menu.jpg' });
    $('#camFile').dispatchEvent(new Event('change'));
    await wait(2000);
  }
  beforeEach(() => {
    photoAnswer = answer();
    shared.length = 0;
  });
  afterEach(async () => {
    cameraError = null;
    delete shared.error;
    config = { hasOpenAiKey: true };
    if (document.body.classList.contains('view-guide')) $('#guideBackBtn').click();
    await wait(50);
  });

  it('says why the camera did not open, opens a photo without it, and opens the camera at the next try', async () => {
    cameraError = Object.assign(new Error('in use'), { name: 'NotReadableError' });
    await open();
    expect(notice()).toBe(getNotice('camera-busy', 'ko').title);
    await choose();
    expect([labels().map((el) => el.dataset.text), photos(), shown('#camShot'), state()]).toEqual([['海老天定食', '1,480円'], 1, true, ko.camShotDoneWon('12/24')]);
    cameraError = null;
    $('#camAgainBtn').click();
    await wait(50);
    expect([cameras.length, shown('#camShot'), shown('#camFreezeBtn'), labels().length]).toEqual([1, false, true, 0]);
  });

  it('sends a photo again by itself when the signal is back', async () => {
    await open();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    photoAnswer = async () => { throw new TypeError('Failed to fetch'); };
    await choose();
    expect([notice(), $('#retryNowBtn').textContent]).toEqual([ko.camOfflineTitle, ko.retryBtn]);
    delete navigator.onLine;
    photoAnswer = answer();
    window.dispatchEvent(new Event('online'));
    await wait(2000);
    expect([photos(), notice(), labels().length]).toEqual([2, '', 2]);
    await choose(new File(['x'], 'list.txt', { type: 'text/plain' }));
    expect([notice(), labels().length]).toEqual([ko.camOpenFailed, 2]); // the photo before it is still there
  });

  it('never says that all is done when lines are missing, and shows the original in the large card', async () => {
    photoAnswer = answer({ missed: 3 });
    await open();
    await choose();
    expect(state()).toBe(ko.camMissed(3));
    expect($('#announcer').textContent).toBe(ko.camMissed(3));
    labels()[1].click();
    expect([$('#camBigText').textContent, $('#camBigFrom').textContent, $('#camBigFrom').lang, shown('#camBigRate')]).toEqual(['12,200원', '1,480円', 'ja', true]);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(shown('#camBig')).toBe(false);
    labels()[0].click();
    expect([shown('#camBig'), shown('#camBigRate')]).toEqual([true, false]);
    $('#camBigClose').click();
    expect(shown('#camBig')).toBe(false);
  });

  it('keeps a finished photo when the camera is switched off and on the way to the interpreter', async () => {
    await open();
    expect([shown('#guideFlipBtn'), shown('#camLastBtn')]).toEqual([true, false]);
    await choose();
    expect(shown('#guideFlipBtn')).toBe(false);
    $('#guideCameraBtn').click();
    await wait(50);
    expect([cameras.at(-1).readyState, labels().length, shown('#camShot')]).toEqual(['ended', 2, true]);
    $('#guideBackBtn').click();
    await wait(50);
    expect(labels()).toHaveLength(0);
    await open();
    expect([cameras.at(-1).readyState, shown('#camLastBtn'), photos()]).toEqual(['live', true, 1]); // one tap still opens the live camera
    $('#camLastBtn').click();
    await wait(10);
    expect([$('#lastPhoto').open, photos()]).toEqual([true, 1]);
    $('#lastPhoto').close();
  });

  it('saves the picture that is on the screen, and says so', async () => {
    await open();
    await choose();
    $('#camOriginalBtn').click();
    expect([$('#camOriginalBtn').textContent, state()]).toEqual([ko.camTranslated, ko.camShowsOriginal]);
    $('#camSaveBtn').click();
    await wait(10);
    expect($('#camSaveBtn').textContent.trim()).toBe(ko.camSaved);
    $('#camOriginalBtn').click();
    $('#camSaveBtn').click();
    await wait(10);
    expect(shared.map((name) => name.split('-')[0])).toEqual([ko.camFileOriginal, ko.camFile]);
    shared.error = new Error('no space');
    $('#camSaveBtn').click();
    await wait(10);
    expect($('#retryToastMsg').textContent).toBe(ko.camSaveFailedText);
  });

  it('hides the controls over a held photo and brings them back', async () => {
    const isBare = () => document.body.classList.contains('cam-bare');
    const tap = () => $('.cam-text').dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 900, clientY: 900 }));
    await open();
    tap();
    expect(isBare()).toBe(false); // not over the live camera
    await choose();
    tap();
    expect(isBare()).toBe(true);
    labels()[0].click();
    expect([isBare(), shown('#camBig')]).toEqual([true, true]);
    $('#camBareBtn').click();
    expect(isBare()).toBe(false);
    $('#camBareBtn').click();
    $('#camAgainBtn').click();
    expect(isBare()).toBe(false);
  });

  it('lights the lamp only for the live picture', async () => {
    await open();
    $('#camLightBtn').click();
    await wait(10);
    expect(lamp()).toEqual({ focusMode: 'continuous', torch: true, zoom: 1 });
    await choose();
    expect([lamp().torch, shown('#camLightBtn')]).toEqual([false, false]);
    $('#camAgainBtn').click();
    await wait(10);
    expect([lamp().torch, $('#camLightBtn').getAttribute('aria-pressed')]).toEqual([true, 'true']);
    $('#guideFlipBtn').click();
    await wait(10);
    expect(shown('#camLightBtn')).toBe(false); // the front camera
    $('#guideFlipBtn').click();
    await wait(10);
  });

  it('asks for the password before a photo is sent', async () => {
    await open();
    $('#logoutBtn').click();
    await wait(10);
    $('#loginSheet').close();
    asked.length = 0;
    await choose();
    expect([$('#loginSheet').open, photos()]).toEqual([true, 0]);
    loginStatus = 200;
    $('#loginForm').dispatchEvent(new Event('submit', { cancelable: true }));
    await wait(2000);
    expect([$('#loginSheet').open, photos(), labels().length]).toEqual([false, 1, 2]);
  });

  it('reads the live picture also when the login came from another button', async () => {
    $('#logoutBtn').click();
    await wait(10);
    await open();
    expect($('#loginSheet').open).toBe(true);
    $('#loginSheet').close();
    asked.length = 0;
    $('#camFreezeBtn').click();
    expect([$('#loginSheet').open, shown('#camShot'), calls('/api/camera-text')]).toEqual([true, false, 0]);
    $('#loginSheet').close();
    $('#startAudioButton').click();
    $('#loginForm').dispatchEvent(new Event('submit', { cancelable: true }));
    await wait(50);
    expect([$('#loginSheet').open, calls('/api/camera-text'), state()]).toEqual([false, 1, ko.camLooking]);
  });

  it('shows what a phrase for the staff means, and keeps it until the conversation is cleared', async () => {
    await open();
    $('#startAudioButton').click();
    await wait(10);
    peer().become('connected');
    peer().say({ type: 'response.event', event: { type: 'response.output_item.done', item: { type: 'function_call', name: 'show_phrase', call_id: 'c1', arguments: JSON.stringify({ phrase: 'ピーナッツは入っていますか', meaning: '땅콩이 들어 있나요' }) } } });
    peer().say({ type: 'response.event', event: { type: 'response.completed' } });
    await wait(10);
    expect([$('#showCardOverlay').open, $('#showCardPrimary').lang, $('#showCardMeaning').textContent]).toEqual([true, 'ja', '땅콩이 들어 있나요']);
    $('#showCardOverlay').close();
    $('#guideBackBtn').click();
    await wait(50);
    await open();
    expect(document.querySelectorAll('.guide-phrase')).toHaveLength(1);
    $('#clearChatBtn').click();
    $('#clearChatBtn').click();
    expect(document.querySelectorAll('.guide-phrase')).toHaveLength(0);
  });
});

describe('Phase 12: lamp and zoom', () => {
  const tick = () => new Promise((done) => { queueMicrotask(() => queueMicrotask(done)); });

  it('asks the camera only for the newest zoom of a pinch, and stays in its range', async () => {
    const track = new CameraTrack();
    const tools = new CameraTools(() => {});
    tools.use(track);
    for (const zoom of [1.5, 2, 2.5, 3]) tools.zoomTo(zoom);
    await tick();
    expect(track.asked.map((set) => set.zoom)).toEqual([1.5, 3]);
    tools.zoomTo(99);
    expect(tools.times).toBe(8);
    tools.zoomTo(0.1);
    expect(tools.times).toBe(1);
  });

  it('zooms at the second tap on the same place, and back at the next two', () => {
    const tools = new CameraTools(() => {});
    tools.use(new CameraTrack());
    const tap = (timeStamp, clientX = 100) => tools.tap({ timeStamp, clientX, clientY: 100 });
    tap(0);
    tap(1000); // too late
    tap(1100, 300); // somewhere else
    expect(tools.times).toBe(1);
    tap(1200, 302);
    expect(tools.times).toBe(2);
    tap(2000);
    tap(2100);
    expect(tools.times).toBe(1);
  });

  it('offers nothing that the camera cannot do, and shows a refused lamp as off', async () => {
    const tools = new CameraTools(() => {});
    tools.use(new Track('video'));
    expect([tools.hasLight, tools.canZoom]).toEqual([false, false]);
    const track = new CameraTrack();
    track.refuses = true;
    tools.use(track);
    await tools.setLight(true);
    expect([tools.hasLight, tools.isLit]).toEqual([true, false]);
  });

  it('knows a camera that is taken from one that is not allowed', () => {
    const code = (name) => cameraNoticeCode(Object.assign(new Error(), { name }));
    expect(['NotReadableError', 'NotFoundError', 'NotAllowedError'].map(code)).toEqual(['camera-busy', 'camera-missing', 'camera']);
    expect(cameraNoticeCode(undefined)).toBe('camera');
    for (const lang of ['ko', 'en']) expect(getNotice('camera', lang, { installed: true }).hint).not.toBe(getNotice('camera', lang).hint);
  });
});

describe('Phase 12: small rules of the screen', () => {
  it('has a flag rule and a flag file for each country', () => {
    const css = readFileSync('src/style.css', 'utf8');
    for (const country of new Set(Object.values(LANG_COUNTRY_MAP))) {
      expect(css).toContain(`.fi-${country}{background-image:url(../node_modules/flag-icons/flags/1x1/${country}.svg)}`);
      expect(existsSync(`node_modules/flag-icons/flags/1x1/${country}.svg`)).toBe(true);
    }
  });

  it('has the same texts in both languages', () => {
    expect(Object.keys(UI_STRINGS.en).sort()).toEqual(Object.keys(UI_STRINGS.ko).sort());
    const used = [...HTML.matchAll(/data-i18n(?:-aria)?="(\w+)"/g)].map((m) => m[1]);
    expect(used.filter((key) => !UI_STRINGS.ko[key])).toEqual([]);
  });

  it('replaces a saved turn that went on, and keeps another one of the same moment', () => {
    const turn = (pane, outputText) => ({ ts: 5, pane, langA: 'ko', langB: 'ja', inputText: 'x', outputText });
    const one = appendHistoryTurn(turn('A', 'first'), []);
    const two = appendHistoryTurn(turn('A', 'first and second'), one);
    expect(two.map((t) => [t.id, t.outputText])).toEqual([[one[0].id, 'first and second']]);
    expect(appendHistoryTurn(turn('B', 'other'), two)).toHaveLength(2);
  });

  it('knows a dead session from one that works or still opens, and a lost signal from a fault', () => {
    const session = (state, more = {}) => ({ stopped: false, state, isCutOff: false, ...more });
    expect([session('CONNECTED'), session('CONNECTING'), session('ERROR', { stopped: true })].map(needsReconnect)).toEqual([false, false, false]);
    expect([session('ERROR'), session('CONNECTED', { isCutOff: true })].map(needsReconnect)).toEqual([true, true]);
    expect(['TypeError: Failed to fetch', 'Load failed', 'Local token server unreachable.'].map(isNetworkFault)).toEqual([true, true, true]);
    expect(['WebRTC connection failed', 'OpenAI session failed (HTTP 503)', ''].map(isNetworkFault)).toEqual([false, false, false]);
  });
});

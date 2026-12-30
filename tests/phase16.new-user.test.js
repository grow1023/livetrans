// @vitest-environment jsdom
// The whole app for somebody who has just installed it: no key on the server and none in the browser.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const $ = (sel) => document.querySelector(sel);
const wait = (ms = 20) => vi.advanceTimersByTimeAsync(ms);
const click = (sel) => { $(sel).click(); return wait(); };
const notice = () => ($('#retryToast').hidden ? '' : $('#retryToastTitle').textContent);
const engine = () => ($('#engineGptBtn').checked ? 'gpt-live' : 'gemini');
const keys = { openai: 'live-translator.openaiApiKey', gemini: 'live-translator.apiKey' };

class Track extends EventTarget {
  constructor(kind) { super(); Object.assign(this, { kind, readyState: 'live', enabled: true }); }
  stop() { this.readyState = 'ended'; }
  getCapabilities() { return {}; }
  getSettings() { return {}; }
  async applyConstraints() {}
}
class Peer extends EventTarget {
  constructor() { super(); Object.assign(this, { connectionState: 'new', iceGatheringState: 'complete', localDescription: { sdp: 'offer' } }); }
  addTrack() {}
  addTransceiver() { return { sender: { replaceTrack: async () => {} } }; }
  createDataChannel() { return { readyState: 'open', send() {}, close() {} }; }
  async createOffer() { return {}; }
  async setLocalDescription() {}
  async setRemoteDescription() {}
  close() {}
}

let cameras, starts, refused, server;
async function start(saved = {}, onServer = {}) {
  server = onServer;
  vi.resetModules();
  localStorage.clear();
  for (const [name, value] of Object.entries({ 'live-translator.uiLang': 'ko', ...saved })) localStorage.setItem(name, value);
  document.documentElement.innerHTML = readFileSync('index.html', 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  await import('../src/main.js');
  await wait(50);
}
const save = async ({ openai, gemini } = {}) => {
  if (openai !== undefined) $('#openaiApiKeyInput').value = openai;
  if (gemini !== undefined) $('#apiKeyInput').value = gemini;
  $('#keyForm').dispatchEvent(new Event('submit', { cancelable: true }));
  await wait(50);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  [cameras, starts, refused] = [[], [], null];
  const drawing = () => new Proxy({}, { get: (it, name) => it[name] ?? (name === 'measureText' ? () => ({ width: 10 }) : name === 'getImageData' ? (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) : () => {}), set: (it, name, value) => { it[name] = value; return true; } });
  HTMLCanvasElement.prototype.getContext = function getContext() { return (this.fake ||= drawing()); };
  HTMLDialogElement.prototype.showModal = function open() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() { this.open = false; this.dispatchEvent(new Event('close')); };
  HTMLMediaElement.prototype.play = async () => {};
  HTMLMediaElement.prototype.pause = () => {};
  Element.prototype.scrollIntoView = () => {};
  window.matchMedia = () => ({ matches: false, addEventListener() {} });
  vi.stubGlobal('RTCPeerConnection', Peer);
  vi.stubGlobal('WebSocket', class { constructor(url) { starts.push(`gemini ${new URL(url).searchParams.get('key')}`); this.readyState = 1; queueMicrotask(() => { this.onopen(); this.onmessage({ data: '{"setupComplete":{}}' }); }); } send() {} close() { this.readyState = 3; } });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
    enumerateDevices: async () => [], addEventListener() {},
    getUserMedia: async ({ video }) => {
      const track = new Track(video ? 'video' : 'audio');
      if (video) cameras.push(track);
      return { getTracks: () => [track], getAudioTracks: () => (video ? [] : [track]), getVideoTracks: () => (video ? [track] : []) };
    },
  } });
  vi.stubGlobal('fetch', vi.fn(async (url, { method = 'GET', headers = {} } = {}) => {
    if (url === '/api/config') return { ok: true, json: async () => ({ model: 'gemini-4-live-translate', liveModel: 'gemini-4-live', openaiLiveModel: 'gpt-live-1.2', mock: false, hasKey: false, hasOpenAiKey: false, ...server }) };
    if (url === '/api/openai/session' && method === 'POST') {
      starts.push(`openai ${headers['x-openai-key']}`);
      return refused ? { ok: false, status: 502, json: async () => ({ error: refused }) } : { ok: true, status: 201, json: async () => ({ sdp: 'answer' }) };
    }
    return { ok: !refused, status: refused ? 401 : 200, json: async () => ({}) };
  }));
});
afterEach(async () => {
  $('#stopSessionButton').click();
  await wait(3000);
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Phase 16: a new user with an own key', () => {
  it('asks for a key before the microphone, and starts with the service of that key', async () => {
    await start();
    expect(notice()).toBe('API 키를 넣으면 시작할 수 있어요');
    await click('#startAudioButton');
    expect([$('#keySheet').open, starts.length]).toEqual([true, 0]);
    await save({ gemini: 'AIza-mine' });
    expect([$('#keySheet').open, engine()]).toEqual([false, 'gemini']);
    expect(notice()).not.toContain('키'); // jsdom has no sound, so the talk itself cannot start
    expect(localStorage.getItem('live-translator.mainEngine')).toBe(null); // nobody has chosen it
  });

  it('starts GPT-Live with an OpenAI key alone', async () => {
    await start();
    await click('#startAudioButton');
    await save({ openai: 'sk-mine' });
    expect([starts, engine()]).toEqual([['openai sk-mine'], 'gpt-live']);
  });

  it('reads the camera view also when the key was asked for by the talk', async () => {
    await start();
    await click('#guideBtn');
    expect($('#keySheet').open).toBe(true);
    $('#keySheet').close();
    await click('#startAudioButton');
    await save({ openai: 'sk-mine' });
    expect([$('#camState').textContent, notice()]).toEqual(['글자를 비춰 주세요', '']);
  });

  it('keeps the sheet open when asking aloud needs the other key', async () => {
    await start({ [keys.gemini]: 'AIza-mine' });
    await click('#guideBtn');
    await click('#startAudioButton');
    await save();
    expect([$('#keySheet').open, $('#openaiApiKeyStatus').textContent, starts]).toEqual([true, '이 기능에는 이 키가 필요해요.', []]);
  });

  it('remembers the live mode of somebody who never chose the engine', async () => {
    const saved = { [keys.gemini]: 'AIza-mine' };
    await start(saved);
    $('#simulToggle').click();
    await wait();
    await start({ ...saved, 'live-translator.simul': localStorage.getItem('live-translator.simul'), 'live-translator.mainEngine': localStorage.getItem('live-translator.mainEngine') });
    expect([engine(), $('#simulToggle').checked]).toEqual(['gemini', true]);
  });

  it('asks for the key of an engine that is chosen by hand, and uses it then', async () => {
    await start({ [keys.openai]: 'sk-mine' });
    $('#engineGeminiBtn').click();
    await wait();
    expect([$('#keySheet').open, document.activeElement.id, engine()]).toEqual([true, 'apiKeyInput', 'gpt-live']);
    await save({ gemini: 'AIza-mine' });
    expect(engine()).toBe('gemini');
  });

  it('changes the engine also when its key is entered during a talk', async () => {
    await start({ [keys.openai]: 'sk-mine' });
    await click('#startAudioButton');
    $('#engineGeminiBtn').click();
    await wait();
    await save({ gemini: 'AIza-mine' });
    expect([engine(), localStorage.getItem('live-translator.mainEngine')]).toEqual(['gemini', 'gemini']);
  });

  it('forgets nothing when the choice of an engine is cancelled', async () => {
    await start({ [keys.gemini]: 'AIza-mine' });
    $('#simulToggle').click();
    $('#engineGptBtn').click();
    await wait();
    $('#keySheet').close();
    expect([engine(), localStorage.getItem('live-translator.mainEngine'), localStorage.getItem('live-translator.simul')]).toEqual(['gemini', 'gemini', 'true']);
  });

  it('takes the key of the other service in the place of a refused one', async () => {
    await start({ [keys.openai]: 'sk-old' });
    refused = 'OpenAI rejected the request: Incorrect API key provided';
    await click('#startAudioButton');
    await click('#retryNowBtn');
    refused = null;
    await click('#clearOpenAiKeyBtn');
    await save({ gemini: 'AIza-mine' });
    expect([$('#keySheet').open, engine()]).toEqual([false, 'gemini']);
  });

  it('chooses the engine again after a talk in which a key was removed', async () => {
    await start({ [keys.openai]: 'sk-mine', [keys.gemini]: 'AIza-mine' });
    await click('#startAudioButton');
    await click('#openKeysBtn');
    await click('#clearOpenAiKeyBtn');
    expect(engine()).toBe('gpt-live'); // the talk goes on
    await click('#stopSessionButton');
    expect(engine()).toBe('gemini');
  });

  it('opens with hold to talk when that was chosen last', async () => {
    await start({ [keys.gemini]: 'AIza-mine', 'live-translator.simul': 'true' });
    $('#pttToggle').click();
    await wait();
    expect(['simul', 'hold', 'mainEngine'].map((name) => localStorage.getItem(`live-translator.${name}`))).toEqual(['false', 'true', 'gemini']);
  });

  it('stays with Gemini when hold to talk is chosen while it stands in', async () => {
    globalThis.AudioContext = class {
      constructor() { Object.assign(this, { state: 'running', currentTime: 0, destination: {}, audioWorklet: { addModule: async () => {} } }); }
      node() { return { gain: { value: 1, cancelScheduledValues() {}, setTargetAtTime() {} }, port: {}, getFloatTimeDomainData() {}, connect: (next) => next, disconnect() {} }; }
      createMediaStreamSource() { return this.node(); }
      createGain() { return this.node(); }
      createAnalyser() { return this.node(); }
      async resume() {}
      async suspend() {}
      async close() {}
    };
    vi.stubGlobal('AudioWorkletNode', class { constructor() { this.port = {}; } connect(next) { return next; } disconnect() {} });
    try {
      await start({ [keys.gemini]: 'AIza-mine' }, { hasOpenAiKey: true, hasKey: true });
      refused = 'OpenAI rejected the request: Incorrect API key provided';
      await click('#startAudioButton');
      expect([engine(), notice()]).toEqual(['gemini', 'Gemini로 바꿨어요']);
      expect(localStorage.getItem('live-translator.mainEngine')).toBe(null);
      $('#pttToggle').click();
      await wait();
      await click('#stopSessionButton');
      expect([engine(), $('#pttToggle').checked, localStorage.getItem('live-translator.mainEngine')]).toEqual(['gemini', true, 'gemini']);
    } finally {
      delete globalThis.AudioContext;
    }
  });

  it('names the key that was refused', async () => {
    await start({ [keys.openai]: 'sk-old' });
    refused = 'OpenAI rejected the request: Incorrect API key provided';
    await click('#startAudioButton');
    expect([notice(), $('#retryToastMsg').textContent]).toEqual(['API 키가 거절됐어요', 'OpenAI API 키가 맞는지 확인해 주세요.']);
    await click('#retryNowBtn');
    await save();
    expect([$('#keySheet').open, $('#openaiApiKeyStatus').textContent]).toEqual([true, '맞지 않는 키예요. 빠진 글자가 없는지 확인해 주세요.']);
  });

  it('closes only the sheet with Escape, not the settings behind it', async () => {
    await start();
    await click('#openAudio');
    await click('#openKeysBtn');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect($('#audioOverlay').classList.contains('hidden')).toBe(false);
  });

  it('turns the camera of GPT-Live off when the app changes to Gemini', async () => {
    await start();
    await click('#cameraToggleBtn');
    expect(cameras.map((c) => c.readyState)).toEqual(['live']);
    await click('#openKeysBtn');
    await save({ gemini: 'AIza-mine' });
    expect(cameras.map((c) => c.readyState)).toEqual(['ended']);
  });

  it('writes the first notice in the chosen language', async () => {
    await start();
    await click('#openAudio');
    $('#uiLangSelect').value = 'en';
    await click('#applyAudio');
    expect(notice()).toBe('Add an API key to start');
  });
});

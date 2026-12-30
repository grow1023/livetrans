// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import cameraHandler from '../api/camera-text.js';
import configHandler from '../api/config.js';
import loginHandler from '../api/login.js';
import photoHandler from '../api/openai-photo.js';
import sessionHandler from '../api/openai-session.js';
import ratesHandler from '../api/rates.js';
import tokenHandler from '../api/token.js';
import { ApiError } from '../api/_openai.js';
import { geminiKey, openAiKey } from '../api/_handler.js';
import { checkKey, createKeySheet } from '../src/key-sheet.js';
import { getStrings } from '../src/locale-scaffold.js';

const PHOTO = `data:image/jpeg;base64,${Buffer.from('jpeg').toString('base64')}`;

async function call(handler, { method = 'POST', body = {}, headers = {} } = {}) {
  const res = {
    code: 0, body: null,
    setHeader() {}, end() {},
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
  };
  await handler({ method, body, headers: { 'content-type': 'application/json', ...headers } }, res);
  return res;
}

let upstream;
const sentKeys = () => upstream.mock.calls.map(([, options]) => options?.headers?.Authorization || options?.headers?.['x-goog-api-key']).filter(Boolean);

beforeEach(() => {
  vi.stubEnv('APP_PASSWORD', '');
  vi.stubEnv('SESSION_SECRET', '');
  vi.stubEnv('GEMINI_API_KEY', 'server-gemini');
  vi.stubEnv('GOOGLE_API_KEY', 'server-google');
  vi.stubEnv('OPENAI_API_KEY', 'server-openai');
  upstream = vi.fn(async () => ({ ok: true, json: async () => ({ sdp: 'answer', name: 'token', output: [{ content: [{ type: 'output_text', text: 'menu' }] }] }) }));
  vi.stubGlobal('fetch', upstream);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Phase 15: an open server never spends its own keys', () => {
  it('refuses paid work without a key of the visitor, although the server has keys', async () => {
    for (const [handler, body] of [[sessionHandler, { sdp: 'offer' }], [photoHandler, { image: PHOTO, question: 'x' }], [tokenHandler, {}]]) {
      const res = await call(handler, { body });
      expect([res.code, res.body.error]).toEqual([500, expect.stringMatching(/API_KEY is not (set|configured)/)]);
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it('pays with the key of the visitor, and never adds a server key for the other service', async () => {
    const headers = { 'x-openai-key': 'visitor-openai' };
    expect((await call(sessionHandler, { body: { sdp: 'offer' }, headers })).code).toBe(201);
    expect((await call(photoHandler, { body: { image: PHOTO, question: 'x' }, headers })).code).toBe(200);
    expect(sentKeys()).toEqual(['Bearer visitor-openai', 'Bearer visitor-openai']);
    expect([openAiKey({ headers }), geminiKey({ headers })]).toEqual(['visitor-openai', '']);
    expect([openAiKey({ headers: { 'x-gemini-key': 'g' } }), geminiKey({ headers: { 'x-gemini-key': 'g' } })]).toEqual(['', 'g']);
  });

  it('refuses a photo without a key before any work', async () => {
    const meta = Buffer.from(JSON.stringify({ language: 'Korean' }));
    const size = Buffer.alloc(4);
    size.writeUInt32BE(meta.length);
    const res = await call(cameraHandler, { body: Buffer.concat([size, meta, Buffer.from([0xff, 0xd8, 0xff])]) });
    expect([res.code, res.body.error]).toEqual([500, expect.stringContaining('API_KEY is not set')]);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('tells the app that there is no login and no server key, and still gives the exchange rates', async () => {
    const { body } = await call(configHandler, { method: 'GET' });
    expect(body).toMatchObject({ hasKey: false, hasOpenAiKey: false });
    expect(body).not.toHaveProperty('loginRequired');
    upstream.mockImplementation(async () => ({ ok: true, json: async () => ({ time_last_update_unix: 1.7e9, rates: { USD: 0.0007, JPY: 0.11 } }) }));
    expect((await call(ratesHandler)).code).toBe(200);
  });

  it('counts the calls of each address, so one visitor cannot lock out the others', async () => {
    const from = (ip) => call(sessionHandler, { body: { sdp: 'offer' }, headers: { 'x-openai-key': 'k', 'x-forwarded-for': ip } });
    for (let i = 0; i < 40; i++) expect((await from('192.0.2.1')).code).toBe(201);
    expect([(await from('192.0.2.1')).code, (await from('192.0.2.2')).code]).toEqual([429, 201]);
  });

  it.each([['APP_PASSWORD', '4821'], ['APP_PASSWORD', '1'], ['SESSION_SECRET', 'a-long-random-value-for-tests-0123456789']])('stays closed with only %s, also for a visitor with a key', async (name, value) => {
    vi.stubEnv(name, value);
    expect((await call(sessionHandler, { body: { sdp: 'offer' }, headers: { 'x-openai-key': 'k' } })).code).toBe(503);
    expect((await call(loginHandler, { body: { password: value } })).code).toBe(503);
    expect((await call(configHandler, { method: 'GET' })).body.loginRequired).toBe(true);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('takes the key out of a refusal', () => {
    expect(new ApiError(502, 'Incorrect API key provided: sk-proj-ab*****yz. See').message).toBe('Incorrect API key provided: … See');
    expect(new ApiError(502, 'Key AIzaSyA-12_3 is blocked').message).toBe('Key … is blocked');
  });
});

describe('Phase 15: the sheet for the keys', () => {
  const answer = (status) => async () => ({ ok: status === 200, status });

  it('knows a wrong key, a key without the model, and a check that says nothing', async () => {
    const check = (name, status) => checkKey(name, 'key', 'model', answer(status));
    expect(await Promise.all([200, 401, 403, 404, 429, 500].map((s) => check('openai', s)))).toEqual(['ok', 'bad', 'unknown', 'no-model', 'unknown', 'unknown']);
    expect(await Promise.all([200, 400, 403, 404, 503].map((s) => check('gemini', s)))).toEqual(['ok', 'bad', 'bad', 'no-model', 'unknown']);
    expect(await checkKey('openai', 'key', 'model', async () => { throw new TypeError('Failed to fetch'); })).toBe('unknown');
    const never = vi.fn();
    expect(await checkKey('openai', '내 키는 sk-1', 'model', never)).toBe('bad');
    expect(never).not.toHaveBeenCalled();
  });

  const open = (status = 200, hasKey = false, { stored = {}, ...options } = {}) => {
    localStorage.clear();
    for (const [name, value] of Object.entries(stored)) localStorage.setItem(`live-translator.${name}`, value);
    document.documentElement.innerHTML = readFileSync('index.html', 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
    const sheet = document.querySelector('#keySheet');
    sheet.showModal = () => { sheet.open = true; };
    sheet.close = () => { sheet.open = false; sheet.dispatchEvent(new Event('close')); };
    vi.stubGlobal('fetch', typeof status === 'function' ? status : answer(status));
    const then = vi.fn();
    const onChange = vi.fn(() => keys.refresh()); // as the app does
    const keys = createKeySheet({
      sheet, onChange, strings: () => getStrings('ko'),
      getServer: () => ({ openai: { model: 'gpt-live-1.2', hasKey }, gemini: { model: 'gemini-4-live', hasKey } }),
    });
    keys.open(then, 'openai', options);
    const save = async (fields) => {
      for (const [id, value] of Object.entries(fields)) document.querySelector(id).value = value;
      document.querySelector('#keyForm').dispatchEvent(new Event('submit', { cancelable: true }));
      await vi.waitFor(() => expect(document.querySelector('#keySubmit').disabled).toBe(false));
    };
    return { sheet, then, onChange, save, text: (id) => document.querySelector(id).textContent };
  };

  it('goes on with one good key', async () => {
    const { sheet, then, save } = open();
    await save({ '#apiKeyInput': ' AIza-mine ' });
    expect([sheet.open, then.mock.calls.length, localStorage.getItem('live-translator.apiKey'), localStorage.getItem('live-translator.openaiApiKey')]).toEqual([false, 1, 'AIza-mine', null]);
  });

  it('does not store a refused key, and stays open', async () => {
    const { sheet, then, save, text } = open(401);
    await save({ '#openaiApiKeyInput': 'sk-wrong' });
    expect([sheet.open, then.mock.calls.length, localStorage.length, text('#openaiApiKeyStatus')]).toEqual([true, 0, 0, getStrings('ko').keyBad]);
  });

  it('stores a key that cannot be checked now, and says when the model is not allowed', async () => {
    const offline = open(async () => { throw new TypeError('Failed to fetch'); });
    await offline.save({ '#openaiApiKeyInput': 'sk-1' });
    expect([offline.sheet.open, localStorage.getItem('live-translator.openaiApiKey')]).toEqual([false, 'sk-1']);
    const noModel = open(404);
    await noModel.save({ '#openaiApiKeyInput': 'sk-2' });
    expect([noModel.sheet.open, noModel.then.mock.calls.length, noModel.text('#openaiApiKeyStatus')]).toEqual([true, 0, getStrings('ko').keyNoModel('gpt-live-1.2')]);
  });

  it('asks for at least one key, but not when the server has one', async () => {
    const none = open();
    await none.save({});
    expect([none.sheet.open, none.text('#keyError')]).toEqual([true, getStrings('ko').keysEmpty]);
    const server = open(200, true);
    await server.save({});
    expect([server.sheet.open, server.then.mock.calls.length]).toEqual([false, 1]);
  });

  it('stays open when the function needs the key of the other service', async () => {
    const { sheet, then, save, text } = open(200, false, { stored: { apiKey: 'AIza-1' }, isNeeded: true });
    await save({});
    expect([sheet.open, then.mock.calls.length, text('#openaiApiKeyStatus'), document.activeElement.id]).toEqual([true, 0, getStrings('ko').keyNeededHere, 'openaiApiKeyInput']);
    await save({ '#openaiApiKeyInput': 'sk-1' });
    expect([sheet.open, then.mock.calls.length]).toEqual([false, 1]);
  });

  it('checks a stored key again after it was refused', async () => {
    const { sheet, save, text } = open(401, false, { stored: { openaiApiKey: 'sk-revoked' }, wasRefused: true });
    await save({});
    expect([sheet.open, text('#openaiApiKeyStatus'), document.activeElement.id]).toEqual([true, getStrings('ko').keyBad, 'openaiApiKeyInput']);
  });

  it('starts nothing when the sheet was closed during the check', async () => {
    let finish;
    const slow = open(() => new Promise((done) => { finish = done; }));
    const saving = slow.save({ '#openaiApiKeyInput': 'sk-late' });
    slow.sheet.close();
    finish({ ok: true, status: 200 });
    await saving;
    expect([slow.then.mock.calls.length, localStorage.length]).toEqual([0, 0]);
  });
});

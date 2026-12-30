import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { build } from 'vite';
import { normalizeSettings, visibleRows, wrapCaption } from '../src/caption-layout.mjs';

const ORIGIN = 'https://app.test';
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

/** A phone with one cache storage. `net` answers a path with a body, null (404), or a promise that never ends. */
function makePhone() {
  const store = new Map(); // cache name -> Map(path with query -> body)
  const phone = { store, net: () => null, asked: [] };
  const urlOf = (input) => new URL(typeof input === 'string' ? input : input.url, ORIGIN);
  const answer = (body) => ({ ok: body !== null, body, clone: () => answer(body) });
  const fetch = async (input) => {
    const url = urlOf(input);
    phone.asked.push(url.pathname);
    return answer(await phone.net(url.pathname));
  };
  const open = async (name) => {
    if (!store.has(name)) store.set(name, new Map());
    const files = store.get(name);
    const keyOf = (input) => urlOf(input).pathname + urlOf(input).search;
    return {
      match: async (input) => (files.has(keyOf(input)) ? answer(files.get(keyOf(input))) : undefined),
      put: async (input, response) => { files.set(keyOf(input), response.body); },
      addAll: async (inputs) => {
        const loaded = await Promise.all(inputs.map(async (input) => [keyOf(input), await fetch(input)]));
        if (loaded.some(([, response]) => !response.ok)) throw new TypeError('a file is missing');
        for (const [key, response] of loaded) files.set(key, response.body);
      },
    };
  };
  const caches = {
    open,
    keys: async () => [...store.keys()],
    delete: async (name) => store.delete(name),
    match: async (input) => {
      for (const name of store.keys()) {
        const hit = await (await open(name)).match(input);
        if (hit) return hit;
      }
      return undefined;
    },
  };

  /** Installs a worker, and activates it when the install succeeded. */
  phone.install = async (code) => {
    const listeners = {};
    const self = {
      location: new URL(ORIGIN), skipWaiting: async () => {}, clients: { claim: async () => {} },
      addEventListener: (type, listener) => { listeners[type] = listener; },
    };
    const Request = class { constructor(url, options) { Object.assign(this, { url: new URL(url, ORIGIN).href }, options); } };
    vm.runInNewContext(code, { self, caches, fetch, Request, URL });
    const run = async (type) => {
      let work;
      listeners[type]({ waitUntil: (promise) => { work = promise; } });
      await work;
    };
    await run('install');
    await run('activate');
    phone.request = async (path, { mode = 'no-cors', method = 'GET' } = {}) => {
      let response = 'not handled';
      const late = [];
      const request = { url: new URL(path, ORIGIN).href, mode, method };
      listeners.fetch({ request, respondWith: (r) => { response = r; }, waitUntil: (promise) => late.push(promise) });
      const result = await response;
      await Promise.all(late);
      return result?.body ?? result;
    };
    phone.open = (path) => phone.request(path, { mode: 'navigate' });
  };
  return phone;
}

const SOURCE = readFileSync('public/sw.js', 'utf8');
const workerOf = (id) => SOURCE.replace("{ id: 'dev', files: [] }", JSON.stringify({ id, files: ['/', '/caption.html', `/assets/main-${id}.js`] }));
const serverOf = (id) => (path) => ({ '/': `page ${id}`, '/caption.html': `caption ${id}`, [`/assets/main-${id}.js`]: `script ${id}`, '/assets/fr-1.svg': 'flag' }[path] ?? null);
const offline = () => { throw new TypeError('Failed to fetch'); };
const silent = () => new Promise(() => {});

describe('Phase 12: the installed app opens without the network', () => {
  let phone;
  beforeEach(async () => {
    phone = makePhone();
    phone.net = serverOf('one');
    await phone.install(workerOf('one'));
  });

  it.each([['without a signal', offline], ['when the network never answers', silent]])('opens complete after one visit %s, also from a shortcut', async (_, net) => {
    phone.net = net;
    for (const path of ['/', '/index.html', '/?view=guide', '/?langA=ko&langB=ja']) expect(await phone.open(path)).toBe('page one');
    expect(await phone.open('/caption')).toBe('caption one');
    expect(await phone.request('/assets/main-one.js')).toBe('script one');
  });

  it('leaves the API, other sites and unknown pages to the browser', async () => {
    for (const path of ['/api/config', '/mock-live', 'https://api.openai.com/v1']) expect(await phone.request(path)).toBe('not handled');
    expect(await phone.request('/', { method: 'POST' })).toBe('not handled');
    expect(await phone.open('/unknown')).toBe('not handled');
  });

  it('keeps a flag that was shown one time', async () => {
    expect(await phone.request('/assets/fr-1.svg')).toBe('flag');
    phone.net = offline;
    expect(await phone.request('/assets/fr-1.svg')).toBe('flag');
  });

  it('does not store a missing file', async () => {
    await phone.request('/assets/main-gone.js');
    expect([...phone.store.get('livetrans-one').keys()]).not.toContain('/assets/main-gone.js');
  });

  it('never mixes a page with the script of another build', async () => {
    phone.net = serverOf('two');
    expect(await phone.open('/')).toBe('page one'); // the new build is online, but not on the phone yet
    expect(await phone.request('/assets/main-one.js')).toBe('script one');
    await phone.install(workerOf('two'));
    expect(await phone.open('/')).toBe('page two');
    phone.net = offline;
    expect(await phone.request('/assets/main-two.js')).toBe('script two');
    expect(await phone.request('/assets/main-one.js')).toBe('script one'); // for a page that was opening during the change
  });

  it('keeps the complete old build when one file of the new one is lost', async () => {
    phone.net = (path) => (path === '/caption.html' ? null : serverOf('two')(path));
    await expect(phone.install(workerOf('two'))).rejects.toThrow();
    expect([...phone.store.keys()]).toEqual(['livetrans-one']);
    phone.net = offline;
    expect(await phone.open('/')).toBe('page one');
  });

  it('keeps the files when a repaired worker with the same files cannot be installed', async () => {
    phone.net = offline;
    await expect(phone.install(`${workerOf('one')}\n// repaired`)).rejects.toThrow();
    expect(await phone.open('/')).toBe('page one');
    expect(await phone.request('/assets/main-one.js')).toBe('script one');
  });

  it('removes old builds, also the storage of the first worker', async () => {
    phone.store.set('live-translator-v2-shell-v5', new Map([['/', 'old page']]));
    for (const id of ['two', 'three', 'four']) {
      phone.net = serverOf(id);
      await phone.install(workerOf(id));
    }
    expect([...phone.store.keys()]).toEqual(['livetrans-three', 'livetrans-four']);
  });

  it('stores the files again when the browser removed them', async () => {
    phone.store.clear();
    expect(await phone.open('/')).toBe('page one');
    phone.net = offline;
    expect(await phone.request('/assets/main-one.js')).toBe('script one');
  });
});

describe('Phase 12: the built files', () => {
  let dir;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'livetrans-build-'));
    await build({ configFile: 'vite.config.js', logLevel: 'error', build: { outDir: dir, emptyOutDir: true } });
  }, 60_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('holds every script and style of both pages in the worker, and the worker installs from them', async () => {
    const read = (path) => {
      const file = join(dir, path === '/' ? 'index.html' : path);
      return existsSync(file) ? readFileSync(file, 'utf8') : null;
    };
    const phone = makePhone();
    phone.net = read;
    await phone.install(read('sw.js'));
    phone.net = offline;
    for (const page of ['/', '/caption']) {
      const names = [...(await phone.open(page)).matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) expect(await phone.request(name)).toBe(read(name));
    }
  });

  it('keeps the flags out of the style sheet, because it blocks the first picture', () => {
    const css = /\/assets\/main-[^"]+\.css/.exec(readFileSync(join(dir, 'index.html'), 'utf8'))[0];
    expect(readFileSync(join(dir, css), 'utf8')).not.toContain('data:image');
  });

  it.each(['index.html', 'caption.html'])('allows exactly the inline scripts of %s', (name) => {
    const html = readFileSync(join(dir, name), 'utf8');
    const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)[1].replaceAll('&#39;', "'");
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, code]) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`);
    expect(inline.length).toBeGreaterThan(0);
    expect(policy).toBe(["script-src 'self'", ...inline].join(' '));
    expect(html.indexOf('http-equiv="Content-Security-Policy"')).toBeLessThan(html.indexOf('<script'));
    expect(html).not.toMatch(/<[^>]+\son[a-z]+="/); // an inline handler would be blocked
  });
});

describe('Phase 12: server.js', () => {
  const get = (port, path, headers = {}) => new Promise((resolve, reject) => {
    http.get({ port, path, headers, host: '127.0.0.1' }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk)).on('end', () => resolve({ status: res.statusCode, headers: res.headers, size: Buffer.concat(chunks).length }));
    }).on('error', reject);
  });

  it('sends the same security headers as the hosted app, and compresses text', async () => {
    const { createAppServer } = await import('../server.js');
    const server = createAppServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address();
      const plain = await get(port, '/pcm-worklet.js');
      const packed = await get(port, '/pcm-worklet.js', { 'accept-encoding': 'gzip, br' });
      expect(packed.headers['content-encoding']).toBe('gzip');
      expect(packed.size).toBeLessThan(plain.size);
      const hosted = JSON.parse(readFileSync('vercel.json', 'utf8')).headers.find((rule) => rule.source === '/(.*)').headers;
      for (const { key, value } of hosted.filter((h) => h.key !== 'Strict-Transport-Security')) expect(plain.headers[key.toLowerCase()]).toBe(value);
      expect(plain.headers['content-security-policy']).not.toMatch(/\swss?:[\s;]/); // no socket to an unknown host
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('does not start on a public address with a short password', () => {
    const dir = mkdtempSync(join(tmpdir(), 'livetrans-env-'));
    writeFileSync(join(dir, 'empty.env'), '');
    try {
      const env = { PATH: process.env.PATH, ENV_FILE: join(dir, 'empty.env'), HOST: '0.0.0.0', PORT: '59999', APP_PASSWORD: '4821' };
      const run = spawnSync(process.execPath, ['server.js'], { env, timeout: 10_000, encoding: 'utf8' });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain('APP_PASSWORD');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Phase 12: the paid endpoints', () => {
  const call = async (handler, cookie) => {
    const res = {
      code: 0, body: null,
      setHeader() {},
      status(code) { this.code = code; return this; },
      json(body) { this.body = body; return this; },
    };
    await handler({ method: 'POST', body: {}, headers: { cookie } }, res);
    return res;
  };
  let ownerPost, cookie;
  beforeEach(async () => {
    vi.resetModules();
    vi.stubEnv('APP_PASSWORD', '4821');
    vi.stubEnv('SESSION_SECRET', 'a-long-random-value-for-tests-0123456789');
    ({ ownerPost } = await import('../api/_handler.js'));
    cookie = (await import('../api/_auth.js')).login('4821').split(';')[0];
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('stops a page that calls in a loop, and opens again after a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const run = vi.fn(async () => ({ ok: true }));
    const handler = ownerPost(run);
    for (let i = 0; i < 50; i++) await call(handler, 'no login'); // a stranger does not use up the calls
    for (let i = 0; i < 40; i++) expect((await call(handler, cookie)).code).toBe(200);
    expect((await call(handler, cookie)).code).toBe(429);
    expect(run).toHaveBeenCalledTimes(40);
    vi.setSystemTime(Date.now() + 60_001);
    expect((await call(handler, cookie)).code).toBe(200);
  });

  it('logs an unexpected error, and does not send internal paths to the browser', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fails = (err) => ownerPost(async () => { throw err; });
    const res = await call(fails(new Error("Cannot find module '/var/task/api/x.js'")), cookie);
    expect([res.code, res.body.error]).toEqual([502, 'The request failed']);
    expect(log).toHaveBeenCalled();
    const slow = await call(fails(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), cookie);
    expect(slow.body.error).toContain('timeout'); // the app shows "server" for this word
  });
});

describe('Phase 12: the lines of the caption window', () => {
  const measure = (text) => [...text].length * 10;

  it('has defaults and limits', () => {
    expect(normalizeSettings()).toEqual({ maxChars: 32, maxLines: 3, fontSize: 32 });
    expect(normalizeSettings({ maxChars: 999, maxLines: 1, fontSize: 'bad' })).toEqual({ maxChars: 120, maxLines: 2, fontSize: 32 });
  });

  it('wraps long text and keeps joined characters together', () => {
    expect(wrapCaption('日本語の字幕です', 4, 1000, measure)).toEqual(['日本語の', '字幕です']);
    expect(wrapCaption('abcdef\r\nghijkl', 4, 30, measure)).toEqual(['abc', 'def', 'ghi', 'jkl']);
    expect(wrapCaption('👨‍👩‍👧‍👦e\u0301あ', 1, 1000, measure)).toEqual(['👨‍👩‍👧‍👦', 'e\u0301', 'あ']);
  });

  it('shows only the newest rows', () => {
    const settings = { maxChars: 5, maxLines: 4 };
    const entries = [{ text: 'old', expires: 100 }, { text: '1234567890abcdefghijk', expires: Infinity }];
    expect(visibleRows(entries, settings, 1000, measure, 10)).toEqual(['67890', 'abcde', 'fghij', 'k']);
    expect(visibleRows([{ text: 'old', expires: 100 }], settings, 1000, measure, 101)).toEqual([]);
  });
});

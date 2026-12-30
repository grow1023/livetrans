import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import configHandler from '../api/config.js';
import loginHandler from '../api/login.js';
import openAiHandler from '../api/openai-session.js';
import tokenHandler from '../api/token.js';
import { countAttempt, isOwner, login } from '../api/_auth.js';

const limiter = vi.hoisted(() => vi.fn());
vi.mock('@vercel/firewall', () => ({ checkRateLimit: limiter }));

const PASSWORD = '4821';
const SECRET = 'a-long-random-value-for-tests-0123456789';

async function call(handler, { method = 'POST', body, cookie, headers = {} } = {}) {
  const res = {
    code: 0, body: null, headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
  };
  await handler({ method, body, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers } }, res);
  return res;
}
const cookieOf = (res) => res.headers['set-cookie'].split(';')[0];

let upstream;
beforeEach(() => {
  vi.stubEnv('APP_PASSWORD', PASSWORD);
  vi.stubEnv('SESSION_SECRET', SECRET);
  limiter.mockReset().mockResolvedValue({ rateLimited: false });
  vi.stubEnv('GEMINI_API_KEY', 'test-key');
  vi.stubEnv('OPENAI_API_KEY', 'test-key');
  upstream = vi.fn(async () => ({ ok: true, json: async () => ({ name: 'tok', sdp: 'answer' }) }));
  vi.stubGlobal('fetch', upstream);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Phase 10: only the owner can spend the keys', () => {
  it('refuses the paid endpoints without a login and never calls the provider', async () => {
    for (const handler of [tokenHandler, openAiHandler]) {
      const res = await call(handler, { body: { sdp: 'offer' } });
      expect(res.code).toBe(401);
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it('opens the paid endpoints after a correct login', async () => {
    const res = await call(loginHandler, { body: { password: PASSWORD } });
    expect(res.code).toBe(200);
    expect(res.headers['set-cookie']).toMatch(/HttpOnly; Secure; SameSite=Strict/);
    const cookie = cookieOf(res);
    expect((await call(tokenHandler, { cookie })).code).toBe(200);
    expect((await call(openAiHandler, { cookie, body: { sdp: 'offer' } })).code).toBe(201);
    expect((await call(configHandler, { method: 'GET', cookie })).body.loginRequired).toBe(false);
    expect((await call(configHandler, { method: 'GET' })).body.loginRequired).toBe(true);
  });

  it('refuses a wrong password, a form post and a missing password', async () => {
    const wrong = await call(loginHandler, { body: { password: 'wrong' } });
    expect(wrong.code).toBe(401);
    expect(wrong.headers['set-cookie']).toBeUndefined();
    expect((await call(loginHandler, { body: { password: PASSWORD }, headers: { 'content-type': 'text/plain' } })).code).toBe(415);
    expect((await call(loginHandler, { body: { password: { a: 1 } } })).code).toBe(400);
    expect((await call(loginHandler, { method: 'GET' })).code).toBe(405);
  });

  it('signs this device out with DELETE', async () => {
    const res = await call(loginHandler, { method: 'DELETE' });
    expect(res.code).toBe(200);
    expect(res.headers['set-cookie']).toMatch(/^__Host-lt-owner=; Path=\/; Max-Age=0; HttpOnly; Secure/);
    expect((await call(tokenHandler, { cookie: cookieOf(res) })).code).toBe(401);
  });

  it('refuses forged, changed and expired cookies, and all cookies after a password change', () => {
    const now = Date.now();
    const cookie = login(PASSWORD, now).split(';')[0];
    const [name, value] = cookie.split('=');
    const [expiry, sig] = value.split('.');
    const check = (c, at = now) => isOwner({ headers: { cookie: c } }, at);
    expect(check(`other=1; ${cookie}`)).toBe(true);
    expect(check(`${name}=${Number(expiry) + 1}.${sig}`)).toBe(false);
    expect(check(`${name}=${expiry}.`)).toBe(false);
    expect(check(`${name}=${expiry}.${'A'.repeat(43)}`)).toBe(false);
    expect(check(cookie, Number(expiry) + 1)).toBe(false);
    vi.stubEnv('APP_PASSWORD', '9999');
    expect(check(cookie)).toBe(false);
  });

  it('does not accept a cookie that was signed by someone who only knows the short code', () => {
    vi.stubEnv('SESSION_SECRET', 'a-guess-of-the-signing-value-000000000000');
    const forged = login(PASSWORD).split(';')[0];
    vi.stubEnv('SESSION_SECRET', SECRET);
    expect(isOwner({ headers: { cookie: forged } })).toBe(false);
  });

  it('refuses even the right code when the attempt limit is reached or does not work', async () => {
    const attempt = () => call(loginHandler, { body: { password: PASSWORD } });
    for (const [result, code] of [[{ rateLimited: true }, 429], [{ rateLimited: true, error: 'blocked' }, 429], [{ rateLimited: false, error: 'not-found' }, 503]]) {
      limiter.mockResolvedValueOnce(result);
      const res = await attempt();
      expect(res.code).toBe(code);
      expect(res.headers['set-cookie']).toBeUndefined();
    }
    limiter.mockRejectedValueOnce(new Error('timeout'));
    expect((await attempt()).code).toBe(503);
  });

  it('counts the attempts of all visitors together', async () => {
    await countAttempt({ headers: { 'x-real-ip': '1.1.1.1' } });
    await countAttempt({ headers: { 'x-real-ip': '2.2.2.2' } });
    const keys = limiter.mock.calls.map(([, options]) => options.rateLimitKey);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[0]).not.toContain(SECRET);
  });

  it.each([['APP_PASSWORD', ''], ['APP_PASSWORD', '12'], ['SESSION_SECRET', ''], ['SESSION_SECRET', 'short']])('stays closed when %s is "%s"', async (name, value) => {
    vi.stubEnv(name, value);
    expect((await call(tokenHandler)).code).toBe(503);
    expect((await call(loginHandler, { body: { password: value || 'x' } })).code).toBe(503);
    expect(upstream).not.toHaveBeenCalled();
  });
});

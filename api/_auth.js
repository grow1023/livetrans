// Who may use the paid endpoints of the hosted app. The page itself holds no secret.
// With APP_PASSWORD and SESSION_SECRET only the owner may, after a login, and the keys of the server pay.
// Without both the app is open: everybody brings an own key, and the keys of the server are never used.
// The cookie is `<expiry>.<HMAC of expiry>`. It is signed with SESSION_SECRET, a long random value:
// APP_PASSWORD can be a short code, and a cookie signed with a short code could be forged by trying all codes.
// The password is part of the key too, so a new password signs every device out.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { checkRateLimit } from '@vercel/firewall';

const COOKIE = '__Host-lt-owner';
const MAX_AGE_SEC = 180 * 24 * 60 * 60;
const RATE_LIMIT_ID = 'login'; // the firewall rule with this ID holds the limit
const MIN_PASSWORD_LENGTH = 4;
const MIN_SECRET_LENGTH = 32;

const digest = (text) => createHash('sha256').update(String(text)).digest();
const sameText = (a, b) => timingSafeEqual(digest(a), digest(b));

/** null when a setting is missing or too short. Every caller then refuses. */
function settings() {
  const password = process.env.APP_PASSWORD || '';
  const secret = process.env.SESSION_SECRET || '';
  return password.length >= MIN_PASSWORD_LENGTH && secret.length >= MIN_SECRET_LENGTH ? { password, secret } : null;
}

/** Nobody has set up a login. One setting without the other is a mistake, so that keeps the app closed. */
export const isOpen = () => !process.env.APP_PASSWORD && !process.env.SESSION_SECRET;

/** A key of this server, the first name that is set. An open app must not spend it for strangers. */
export const serverKey = (...names) => (isOpen() ? '' : names.map((name) => process.env[name]).find(Boolean) || '');

const hmac = (secret, text) => createHmac('sha256', secret).update(text).digest('base64url');
const sign = (expiry, { password, secret }) => hmac(secret, `cookie:${expiry}:${digest(password).toString('hex')}`);

export function isOwner(req, now = Date.now()) {
  const config = settings();
  if (!config) return false;
  const raw = String(req.headers?.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`));
  const [expiry, signature] = (raw?.slice(COOKIE.length + 1) || '').split('.');
  if (!/^\d{13}$/.test(expiry || '') || !signature) return false;
  return sameText(signature, sign(expiry, config)) && Number(expiry) > now;
}

/** Returns the Set-Cookie value for the right password, or '' for a wrong one. */
export function login(password, now = Date.now()) {
  const config = settings();
  if (!config || !sameText(password, config.password)) return '';
  const expiry = now + MAX_AGE_SEC * 1000;
  return `${COOKIE}=${expiry}.${sign(expiry, config)}; Path=/; Max-Age=${MAX_AGE_SEC}; HttpOnly; Secure; SameSite=Strict`;
}

/** The Set-Cookie value that signs this device out. A copied cookie stays valid until SESSION_SECRET changes. */
export const LOGOUT_COOKIE = `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;

/**
 * Counts one login attempt. All visitors share one counter, because a short code can be guessed from many addresses.
 * @returns {Promise<'ok' | 'limited' | 'unavailable'>} without a working limit nobody may log in
 */
export async function countAttempt(req, check = checkRateLimit) {
  const config = settings();
  if (!config) return 'unavailable';
  try {
    const { rateLimited, error } = await check(RATE_LIMIT_ID, {
      headers: req.headers,
      rateLimitKey: hmac(config.secret, 'login-attempts'),
      firewallHostForDevelopment: 'ignore-for-testing', // else the package skips the check when NODE_ENV is not "production"
      timeout: 5000,
    });
    if (error === 'not-found') return 'unavailable';
    return rateLimited ? 'limited' : 'ok';
  } catch {
    return 'unavailable';
  }
}

/** Stops the request unless the owner is signed in or the app is open. Half of the settings close the endpoint. */
export function requireOwner(req, res) {
  if (isOpen()) return true;
  if (!settings()) {
    res.status(503).json({ error: 'APP_PASSWORD is not set on the server, or SESSION_SECRET is missing', fatal: true });
    return false;
  }
  if (!isOwner(req)) {
    res.status(401).json({ error: 'Login required', fatal: true });
    return false;
  }
  return true;
}

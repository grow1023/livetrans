import { isOpen, requireOwner, serverKey } from './_auth.js';
import { ApiError } from './_openai.js';

const MAX_CALLS_PER_MINUTE = 40; // the camera sends at most one photo every two seconds

let calls = []; // {at, from}
/**
 * Stops a page that calls in a loop. Each server instance counts for itself, so this is a safety net:
 * the hard limit is the budget in the OpenAI and Google projects. In an open app each address counts for itself.
 */
export function takeCall(req, res, now = Date.now()) {
  const from = isOpen() ? String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim().slice(0, 64) : '';
  calls = calls.filter(({ at }) => now - at < 60_000);
  if (calls.filter((call) => call.from === from).length >= MAX_CALLS_PER_MINUTE) {
    res.setHeader('Retry-After', '60');
    res.status(429).json({ error: 'Too many requests, try again shortly', fatal: false });
    return false;
  }
  calls = [...calls, { at: now, from }];
  return true;
}

function isSameOrigin(req) {
  const origin = req.headers?.origin;
  if (!origin) return true;
  const host = String(req.headers?.['x-forwarded-host'] || req.headers?.host || '').split(',')[0].trim();
  try {
    return Boolean(host) && new URL(origin).host === host;
  } catch {
    return false;
  }
}

const sentKey = (req, name) => String(req.headers?.[name] || '').trim();
export const openAiKey = (req) => sentKey(req, 'x-openai-key') || serverKey('OPENAI_API_KEY');
export const geminiKey = (req) => sentKey(req, 'x-gemini-key') || serverKey('GEMINI_API_KEY', 'GOOGLE_API_KEY');

/** A POST endpoint for the signed-in owner, or for everybody with an own key when the app is open. `run(body, apiKey)` returns the answer. */
export const ownerPost = (run, { status = 200, key = openAiKey, send = null } = {}) => async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Use POST' });
    return;
  }
  if (!isSameOrigin(req)) {
    res.status(403).json({ error: 'Origin not allowed' });
    return;
  }
  if (!requireOwner(req, res) || !takeCall(req, res)) return;
  try {
    const body = Buffer.isBuffer(req.body) ? req.body : typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    if (send) await send(res, (signal) => run(body, key(req), signal));
    else res.status(status).json(await run(body, key(req)));
  } catch (err) {
    if (err instanceof SyntaxError) res.status(400).json({ error: 'Invalid JSON body' });
    else if (err instanceof ApiError) res.status(err.status).json({ error: err.message, fatal: err.fatal });
    else {
      console.error(err); // the message can name internal paths, so only the log gets it
      res.status(502).json({ error: err?.name === 'TimeoutError' ? err.message : 'The request failed', fatal: false });
    }
  }
};

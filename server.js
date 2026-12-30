// Zero-dependency Node server for Live-Translator v2:
// - Serves production build (`dist/`) or dev static assets
// - Mints single-use ephemeral tokens via POST /api/token (API key never leaves server)
// - Optional HTTPS via SSL_CERT + SSL_KEY, optional Basic Auth & Edge Secret
// - Attaches local mock Gemini Live endpoint with --mock or MOCK_GEMINI=1

import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { readCameraText, sendLines, unpackPhoto } from './api/_camera-text.js';
import { getRates } from './api/_rates.js';
import { ApiError, buildLiveSession, createLiveSession, readPhoto, requireSdp } from './api/_openai.js';

if (process.env.ENV_FILE) {
  process.loadEnvFile(process.env.ENV_FILE);
} else {
  try {
    process.loadEnvFile();
  } catch {
    /* .env is optional */
  }
}

const env = process.env;
const PORT = Number(env.PORT) || 5174;
const HOST = env.HOST || '127.0.0.1';
const API_KEY = env.GEMINI_API_KEY || env.GOOGLE_API_KEY || '';
const MODEL = env.GEMINI_MODEL || 'gemini-4-live-translate';
const LIVE_MODEL = env.GEMINI_LIVE_MODEL || 'gemini-4-live';
const OPENAI_API_KEY = env.OPENAI_API_KEY || '';
const OPENAI_LIVE_MODEL = env.OPENAI_LIVE_MODEL || 'gpt-live-1.2';
const APP_PASSWORD = env.APP_PASSWORD || '';
const EDGE_SECRET = env.EDGE_SECRET || '';
const TOKEN_TTL_MIN = Math.min(Math.max(Number(env.TOKEN_TTL_MIN) || 30, 1), 120);
const MOCK = env.MOCK_GEMINI === '1' || process.argv.includes('--mock');

const API_VERSION = 'v1beta';
const TOKEN_ENDPOINT = `https://generativelanguage.googleapis.com/${API_VERSION}/auth_tokens`;
const LIVE_ENDPOINT = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.${API_VERSION}.GenerativeService.BidiGenerateContentConstrained`;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_CALLS_PER_MINUTE = 40; // the camera sends at most one photo every two seconds
const MIN_PUBLIC_PASSWORD_LENGTH = 12; // Basic Auth here has no limit on wrong passwords
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

const ROOT_DIR = fileURLToPath(new URL('.', import.meta.url));
const DIST_DIR = join(ROOT_DIR, 'dist');
const PUBLIC_DIR = join(ROOT_DIR, 'public');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.csv': 'text/csv; charset=utf-8',
};

const COMPRESSIBLE = /^(text\/|image\/svg|application\/(json|manifest))/;
const compress = promisify(gzip);

const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "connect-src 'self' https://generativelanguage.googleapis.com wss://generativelanguage.googleapis.com https://api.openai.com",
    "img-src 'self' data:",
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "font-src 'self' data:",
    "object-src 'none'",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self' 'unsafe-inline'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'microphone=(self), camera=(self), display-capture=(self), geolocation=(), payment=(), usb=()',
  ...BASE_SECURITY_HEADERS,
};

function isHttpsRequest(req) {
  return Boolean(req.socket?.encrypted) || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

class HttpError extends Error {
  constructor(status, message, fatal = false) {
    super(message);
    this.status = status;
    this.fatal = fatal;
  }
}

let slots = []; // {at, from}
/** Each address counts for itself, so one visitor cannot lock out the others. A forwarded address could be made up here. */
function takeTokenSlot(req) {
  const now = Date.now();
  const from = req.socket.remoteAddress;
  slots = slots.filter(({ at }) => now - at < 60_000);
  if (slots.filter((slot) => slot.from === from).length >= MAX_CALLS_PER_MINUTE) return false;
  slots = [...slots, { at: now, from }];
  return true;
}

async function createSessionUrl() {
  const now = Date.now();
  const response = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': API_KEY },
    body: JSON.stringify({
      uses: 1,
      expireTime: new Date(now + TOKEN_TTL_MIN * 60_000).toISOString(),
      newSessionExpireTime: new Date(now + 60_000).toISOString(),
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.name) {
    const reason = body.error?.message || `HTTP ${response.status}`;
    throw new HttpError(
      502,
      `Gemini rejected the token request: ${reason}`,
      [400, 401, 403].includes(response.status),
    );
  }
  return `${LIVE_ENDPOINT}?access_token=${encodeURIComponent(body.name)}`;
}

function safeEqual(value, expected) {
  const a = Buffer.from(String(value ?? ''));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function isAuthorized(req) {
  if (!APP_PASSWORD) return true;
  const [scheme, encoded = ''] = (req.headers.authorization || '').split(' ');
  if (scheme !== 'Basic') return false;
  return safeEqual(Buffer.from(encoded, 'base64').toString().replace(/^[^:]*:/, ''), APP_PASSWORD);
}

function isFromEdge(req) {
  const { 'x-edge-secret': secret, 'x-original-host': originalHost } = req.headers;
  delete req.headers['x-edge-secret'];
  delete req.headers['x-original-host'];
  if (!EDGE_SECRET) return true;
  if (!safeEqual(secret, EDGE_SECRET)) return false;
  if (originalHost) req.headers.host = originalHost;
  return true;
}

function isAllowedHost(req) {
  if (!LOOPBACK.has(HOST)) return true;
  const host = (req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return LOOPBACK.has(host);
}

function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

async function readBody(req, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new HttpError(413, 'Request body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  const text = (await readBody(req, maxBytes)).toString('utf8');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Invalid JSON body');
  }
}

// An unexpected error can name internal paths. The log keeps it, and the browser gets only what it can act on.
const publicMessage = (err) =>
  (err instanceof HttpError || err instanceof URIError || err?.name === 'TimeoutError' ? err.message : 'The request failed');

const asHttpError = (err) => (err instanceof ApiError ? new HttpError(err.status, err.message, err.fatal) : err);

/** Runs a shared OpenAI call with the key of this server or of the browser. */
async function runOpenAi(req, call, maxBytes) {
  const payload = await readJsonBody(req, maxBytes);
  try {
    return await call(payload, String(req.headers['x-openai-key'] || '').trim() || OPENAI_API_KEY);
  } catch (err) {
    throw asHttpError(err);
  }
}

async function* mockCameraText() {
  const box = (left, top, right, bottom) => [[left, top], [right, top], [right, bottom], [left, bottom]];
  const lines = [box(0.06, 0.08, 0.46, 0.15), box(0.06, 0.3, 0.7, 0.35), box(0.76, 0.3, 0.94, 0.35)];
  yield { lines };
  yield { quad: lines[0], label: '메뉴' };
  yield { quad: lines[1], label: '새우와 채소 튀김 정식' };
  yield { quad: lines[2], label: '1,480円', amount: 1480, currency: 'JPY' };
  yield { usd: 0 };
  yield { end: true };
}

function mockLiveSession(payload) {
  const sdp = requireSdp(payload);
  const { model } = buildLiveSession(payload.session);
  return { id: `mock-gpt-live-${Date.now()}`, model, sdp, transport: { type: 'webrtc', sdp } };
}

function sendJson(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...BASE_SECURITY_HEADERS,
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

async function resolveStaticFile(pathname) {
  const clean = decodeURIComponent(pathname);
  const rel = clean === '/' ? 'index.html' : clean === '/caption' ? 'caption.html' : clean.replace(/^\/+/, '');
  for (const baseDir of [DIST_DIR, PUBLIC_DIR]) {
    const file = normalize(join(baseDir, rel));
    if (!file.startsWith(baseDir + sep) || !TYPES[extname(file)]) continue;
    try {
      const info = await stat(file);
      if (info.isFile()) return file;
    } catch {
      /* try next dir */
    }
  }
  throw new HttpError(404, 'Not found');
}

async function serveStatic(req, res, pathname) {
  const file = await resolveStaticFile(pathname);
  let data = await readFile(file);
  const isHashed = file.startsWith(join(DIST_DIR, 'assets') + sep);
  const headers = {
    'Content-Type': TYPES[extname(file)],
    'Cache-Control': isHashed ? 'public, max-age=31536000, immutable' : file.endsWith('sw.js') ? 'no-cache' : 'public, max-age=0',
    ...SECURITY_HEADERS,
  };
  if (COMPRESSIBLE.test(headers['Content-Type'])) {
    headers.Vary = 'Accept-Encoding';
    if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      data = await compress(data);
      headers['Content-Encoding'] = 'gzip';
    }
  }
  if (isHttpsRequest(req)) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : data);
}

async function handle(req, res) {
  const { pathname } = new URL(req.url, 'http://localhost');

  if (pathname === '/api/health') {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Use GET');
    const body = JSON.stringify({ status: 'ok', uptimeSec: Math.floor(process.uptime()), mock: MOCK });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...BASE_SECURITY_HEADERS,
    });
    return res.end(req.method === 'HEAD' ? undefined : body);
  }

  if (!isFromEdge(req)) throw new HttpError(403, 'Forbidden');
  if (!isAllowedHost(req)) throw new HttpError(403, 'Host not allowed');
  if (!isAuthorized(req)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Live Translator v2", charset="UTF-8"' });
    return res.end();
  }

  if (pathname === '/api/config') {
    return sendJson(res, 200, {
      model: MODEL,
      liveModel: LIVE_MODEL,
      openaiLiveModel: OPENAI_LIVE_MODEL,
      mock: MOCK,
      hasKey: MOCK || Boolean(API_KEY),
      hasOpenAiKey: !MOCK && Boolean(OPENAI_API_KEY), // only Gemini Live is imitated, so the app chooses that,
    });
  }
  if (pathname === '/api/openai/session') {
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST');
    if (!isSameOrigin(req)) throw new HttpError(403, 'Origin not allowed');
    if (!takeTokenSlot(req)) throw new HttpError(429, 'Too many session requests, try again shortly');
    return sendJson(res, 201, await runOpenAi(req, MOCK ? mockLiveSession : createLiveSession));
  }
  if (pathname === '/api/openai/photo') {
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST');
    if (!isSameOrigin(req)) throw new HttpError(403, 'Origin not allowed');
    if (!takeTokenSlot(req)) throw new HttpError(429, 'Too many photo requests, try again shortly');
    return sendJson(res, 200, await runOpenAi(req, MOCK ? () => ({ text: 'mock photo text' }) : readPhoto, 4 * 1024 * 1024));
  }
  if (pathname === '/api/rates') {
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST');
    if (!isSameOrigin(req)) throw new HttpError(403, 'Origin not allowed');
    if (MOCK) return sendJson(res, 200, { date: new Date().toISOString().slice(0, 10), won: { JPY: 8.25, USD: 1333 } });
    return sendJson(res, 200, await getRates().catch((err) => { throw asHttpError(err); }));
  }
  if (pathname === '/api/camera-text') {
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST');
    if (!isSameOrigin(req)) throw new HttpError(403, 'Origin not allowed');
    if (!takeTokenSlot(req)) throw new HttpError(429, 'Too many photo requests, try again shortly');
    const body = await readBody(req, 4 * 1024 * 1024);
    try {
      const keys = {
        gemini: String(req.headers['x-gemini-key'] || '').trim() || API_KEY,
        openai: String(req.headers['x-openai-key'] || '').trim() || OPENAI_API_KEY,
      };
      return await sendLines(res, (signal) => (MOCK ? mockCameraText() : readCameraText(unpackPhoto(body), keys, signal)), BASE_SECURITY_HEADERS);
    } catch (err) {
      throw asHttpError(err);
    }
  }
  if (pathname === '/api/token') {
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST');
    if (!isSameOrigin(req)) throw new HttpError(403, 'Origin not allowed');
    if (!takeTokenSlot(req)) throw new HttpError(429, 'Too many token requests, try again shortly');
    const proto = req.socket?.encrypted ? 'wss' : 'ws';
    if (MOCK) return sendJson(res, 200, { url: `${proto}://${req.headers.host}/mock-live?access_token=mock-${Date.now()}` });
    if (!API_KEY) {
      throw new HttpError(500, 'GEMINI_API_KEY is not set on server. Configure .env or enter an API key in Settings.', false);
    }
    return sendJson(res, 200, { url: await createSessionUrl() });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
  return serveStatic(req, res, pathname);
}

export function createAppServer({ useHttps = false, certPath = env.SSL_CERT, keyPath = env.SSL_KEY } = {}) {
  const listener = (req, res) =>
    handle(req, res).catch((error) => {
      if (!(error instanceof HttpError || error instanceof URIError)) console.error(error);
      const status = error instanceof HttpError ? error.status : error instanceof URIError ? 400 : 500;
      if (!res.headersSent) sendJson(res, status, { error: publicMessage(error), fatal: Boolean(error.fatal) });
      else res.end();
    });

  if (useHttps && certPath && keyPath) {
    return https.createServer({ cert: readFileSync(certPath), key: readFileSync(keyPath) }, listener);
  }
  return http.createServer(listener);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hasOwnKey = Boolean(API_KEY || OPENAI_API_KEY); // without one each visitor brings a key, and there is nothing to protect
  if (!LOOPBACK.has(HOST) && !APP_PASSWORD && !EDGE_SECRET && !MOCK && hasOwnKey) {
    console.error(`HOST=${HOST} lets the network spend the API keys of this server: set APP_PASSWORD or EDGE_SECRET, or remove the keys.`);
    process.exit(1);
  }
  if (!LOOPBACK.has(HOST) && !EDGE_SECRET && !MOCK && APP_PASSWORD && APP_PASSWORD.length < MIN_PUBLIC_PASSWORD_LENGTH) {
    console.error(`HOST=${HOST} exposes the server on the network: APP_PASSWORD needs at least ${MIN_PUBLIC_PASSWORD_LENGTH} characters.`);
    process.exit(1);
  }
  const useHttps = Boolean(env.SSL_CERT && env.SSL_KEY);
  const server = createAppServer({ useHttps });
  if (MOCK) {
    const { attachMockGemini } = await import('./mock/gemini-mock.js');
    attachMockGemini(server, {
      goAwayAfterMs: Number(env.MOCK_GOAWAY_MS) || 0,
      rejectSystemInstructionOnTranslate: env.MOCK_REJECT_SYS_TRANSLATE === '1',
    });
  } else {
    // Load the detector now, so the first photo does not wait for it.
    import('./api/_text-finder.js').then((finder) => finder.loadFinder()).catch((err) => console.error('text finder:', err.message));
  }
  server.listen(PORT, HOST, () => {
    const host = LOOPBACK.has(HOST) ? 'localhost' : HOST;
    const proto = useHttps ? 'https' : 'http';
    console.log(`Live Translator v2 server on ${proto}://${host}:${PORT}${MOCK ? ' (mock mode)' : ''}`);
  });
  const shutdown = (signal) => {
    console.log(`Received ${signal}, shutting down gracefully...`);
    const forceTimer = setTimeout(() => process.exit(1), 10_000);
    forceTimer.unref();
    server.close(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

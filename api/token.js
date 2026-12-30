import { requireOwner, serverKey } from './_auth.js';
import { takeCall } from './_handler.js';

const API_VERSION = 'v1beta';
const TOKEN_ENDPOINT = `https://generativelanguage.googleapis.com/${API_VERSION}/auth_tokens`;
const LIVE_ENDPOINT = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.${API_VERSION}.GenerativeService.BidiGenerateContentConstrained`;

function setSecurityHeaders(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

function isSameOrigin(req) {
  const origin = req.headers?.origin;
  if (!origin) return true;
  const host = String(req.headers?.['x-forwarded-host'] || req.headers?.host || '').split(',')[0].trim();
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  setSecurityHeaders(res);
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
  const apiKey = serverKey('GEMINI_API_KEY', 'GOOGLE_API_KEY');
  if (!apiKey) {
    res.status(500).json({
      error: 'GEMINI_API_KEY is not configured on the server. Enter a Gemini API key in Settings to connect directly.',
      fatal: false,
    });
    return;
  }
  const ttlMin = Math.min(Math.max(Number(process.env.TOKEN_TTL_MIN) || 30, 1), 120);
  const now = Date.now();
  try {
    const response = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        uses: 1,
        expireTime: new Date(now + ttlMin * 60_000).toISOString(),
        newSessionExpireTime: new Date(now + 60_000).toISOString(),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.name) {
      console.error(body.error?.message || `HTTP ${response.status}`); // only the log gets the reason
      const fatal = [400, 401, 403].includes(response.status);
      res.status(502).json({ error: `Gemini rejected token request: ${fatal ? 'API key not valid' : `HTTP ${response.status}`}`, fatal });
      return;
    }
    res.status(200).json({ url: `${LIVE_ENDPOINT}?access_token=${encodeURIComponent(body.name)}` });
  } catch (err) {
    console.error(err);
    res.status(502).json({ error: 'Token request failed', fatal: false });
  }
}

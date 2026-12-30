import { isOpen, isOwner, serverKey } from './_auth.js';

function setSecurityHeaders(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

export default function handler(req, res) {
  setSecurityHeaders(res);
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const hasKey = Boolean(serverKey('GEMINI_API_KEY', 'GOOGLE_API_KEY'));
  const hasOpenAiKey = Boolean(serverKey('OPENAI_API_KEY'));
  const model = process.env.GEMINI_MODEL || 'gemini-4-live-translate';
  const liveModel = process.env.GEMINI_LIVE_MODEL || 'gemini-4-live';
  const openaiLiveModel = process.env.OPENAI_LIVE_MODEL || 'gpt-live-1.2';
  // An open app has no login at all, so it does not send `loginRequired`.
  res.status(200).json({ model, liveModel, openaiLiveModel, mock: false, hasKey, hasOpenAiKey, ...(isOpen() ? {} : { loginRequired: !isOwner(req) }) });
}

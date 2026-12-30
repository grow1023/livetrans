import { countAttempt, login, LOGOUT_COOKIE } from './_auth.js';

const WRONG_PASSWORD_DELAY_MS = 800;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', LOGOUT_COOKIE);
    res.status(200).json({ ok: true });
    return;
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, DELETE');
    res.status(405).json({ error: 'Use POST' });
    return;
  }
  // A cross-site form cannot send JSON without a preflight, so this also blocks login CSRF.
  if (!String(req.headers?.['content-type'] || '').startsWith('application/json')) {
    res.status(415).json({ error: 'Use JSON' });
    return;
  }
  const password = req.body?.password;
  if (typeof password !== 'string' || !password || password.length > 200) {
    res.status(400).json({ error: 'Missing password' });
    return;
  }
  const attempt = await countAttempt(req);
  if (attempt !== 'ok') {
    res.status(attempt === 'limited' ? 429 : 503).json({ error: attempt === 'limited' ? 'Too many attempts' : 'Login is not available' });
    return;
  }
  const cookie = login(password);
  if (!cookie) {
    await new Promise((resolve) => setTimeout(resolve, WRONG_PASSWORD_DELAY_MS));
    res.status(401).json({ error: 'Wrong password' });
    return;
  }
  res.setHeader('Set-Cookie', cookie);
  res.status(200).json({ ok: true });
}

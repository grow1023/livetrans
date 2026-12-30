import { geminiKey, openAiKey, ownerPost } from './_handler.js';
import { readCameraText, sendLines, timed, unpackPhoto } from './_camera-text.js';

const read = ownerPost((body, keys, signal) => {
  const ask = unpackPhoto(body);
  return timed(ask, readCameraText(ask, keys, signal), signal);
}, {
  key: (req) => ({ gemini: geminiKey(req), openai: openAiKey(req) }),
  send: sendLines,
});

/** The phone sends a GET when the camera opens. The answer comes when the detector is ready, so the first photo need not wait. */
export default async function cameraText(req, res) {
  if (req.method !== 'GET') return read(req, res);
  await import('./_text-finder.js').then((finder) => finder.loadFinder()).catch((err) => console.error('text finder:', err.message));
  res.setHeader('Cache-Control', 'no-store');
  res.status(204).end();
  return null;
}

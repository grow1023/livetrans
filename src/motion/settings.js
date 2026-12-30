// How much the screen moves: the choice in Settings, and the setting of the phone for less motion.
const STORAGE_KEY = 'live-translator.motionIntensity';
const CHOICES = ['full', 'subtle', 'off'];
const known = (choice) => (CHOICES.includes(choice) ? choice : 'full');

let current = null;

export function getMotionIntensity() {
  if (current) return current;
  try {
    return known(localStorage.getItem(STORAGE_KEY));
  } catch {
    return 'full'; // storage can be blocked
  }
}

export function setMotionIntensity(choice, doc = globalThis.document) {
  current = known(choice);
  try {
    localStorage.setItem(STORAGE_KEY, current);
  } catch { /* works until the page is closed */ }
  if (doc) doc.documentElement.dataset.motion = current;
  return current;
}

export function canMove() {
  return getMotionIntensity() !== 'off' && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
}

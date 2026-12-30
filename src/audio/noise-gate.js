// Adaptive ambient noise gate with hangover tail so soft word endings aren't clipped.

export const NOISE_GATE_STORAGE_KEY = 'live-translator.noiseGate.v2';

export class AdaptiveNoiseGate {
  constructor({ threshold = 0.003, hangoverMs = 600, enabled = false } = {}) {
    this.threshold = threshold;
    this.hangoverMs = hangoverMs;
    this.enabled = Boolean(enabled);
    this.remainingHangoverMs = 0;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled) {
      this.remainingHangoverMs = 0;
    }
  }

  reset() {
    this.remainingHangoverMs = 0;
  }

  shouldPass(rms, durationMs = 100) {
    if (!this.enabled) return true;
    if (rms >= this.threshold) {
      this.remainingHangoverMs = this.hangoverMs;
      return true;
    }
    if (this.remainingHangoverMs > 0) {
      this.remainingHangoverMs = Math.max(0, this.remainingHangoverMs - durationMs);
      return true;
    }
    return false;
  }
}

export function loadNoiseGateSetting() {
  try {
    const raw = localStorage.getItem(NOISE_GATE_STORAGE_KEY);
    return raw === 'true';
  } catch {
    return false;
  }
}

export function saveNoiseGateSetting(enabled) {
  try {
    localStorage.setItem(NOISE_GATE_STORAGE_KEY, String(Boolean(enabled)));
  } catch {}
}

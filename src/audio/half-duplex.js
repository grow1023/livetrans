// Half-duplex echo-loop gate: suppresses mic capture while translated audio is
// playing (plus a 250ms room-echo guard tail), especially when using PTT on speakers.

export const DEFAULT_GUARD_MS = 250;
export const HALF_DUPLEX_STORAGE_KEY = 'live-translator.halfDuplex';

export class HalfDuplexGate {
  constructor({ guardMs = DEFAULT_GUARD_MS, enabled = true, alwaysEnforce = false } = {}) {
    this.guardMs = guardMs;
    this.enabled = enabled;
    this.alwaysEnforce = alwaysEnforce;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
  }

  /**
   * Returns true when microphone frames should be muted to prevent feedback loop
   * in either PTT mode or always-on Conversation mode.
   */
  shouldMuteMic(player, { pttMode = false } = {}) {
    if (!this.enabled || !player) return false;
    if (!pttMode && !this.alwaysEnforce) return false;
    // The sound leaves the speaker later than the player's clock says, on Bluetooth much later.
    return Boolean(player.isPlaying(this.guardMs / 1000 + (player.outputDelay || 0)));
  }
}

export function loadHalfDuplexSetting() {
  try {
    const raw = localStorage.getItem(HALF_DUPLEX_STORAGE_KEY);
    return raw === null ? true : raw !== 'false';
  } catch {
    return true;
  }
}

export function saveHalfDuplexSetting(enabled) {
  try {
    localStorage.setItem(HALF_DUPLEX_STORAGE_KEY, String(Boolean(enabled)));
  } catch {}
}

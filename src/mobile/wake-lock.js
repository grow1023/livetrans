// Screen Wake Lock controller: keeps screen awake during active translation
// and releases on Idle/Stopped. Re-acquires automatically on visibility restore.

export class WakeLockController {
  constructor({
    nav = typeof navigator !== 'undefined' ? navigator : null,
    doc = typeof document !== 'undefined' ? document : null,
  } = {}) {
    this.nav = nav;
    this.doc = doc;
    this.sentinel = null;
    this.desiredActive = false;
    this._onVisibility = () => {
      if (this.desiredActive && this.doc?.visibilityState === 'visible') {
        void this._request();
      }
    };
    this.doc?.addEventListener?.('visibilitychange', this._onVisibility);
  }

  get isHeld() {
    return Boolean(this.sentinel && !this.sentinel.released);
  }

  async _request() {
    if (!this.desiredActive || !this.nav?.wakeLock?.request) return false;
    if (this.isHeld) return true;
    try {
      const sentinel = await this.nav.wakeLock.request('screen');
      if (!this.desiredActive) {
        await sentinel.release?.().catch(() => {});
        return false;
      }
      this.sentinel = sentinel;
      sentinel.addEventListener?.('release', () => {
        if (this.sentinel === sentinel) this.sentinel = null;
      });
      return true;
    } catch {
      return false;
    }
  }

  async acquire() {
    this.desiredActive = true;
    return this._request();
  }

  async release() {
    this.desiredActive = false;
    const s = this.sentinel;
    this.sentinel = null;
    if (s) {
      await s.release?.().catch(() => {});
    }
  }

  destroy() {
    this.doc?.removeEventListener?.('visibilitychange', this._onVisibility);
    void this.release();
  }
}

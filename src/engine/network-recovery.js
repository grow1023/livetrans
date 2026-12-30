// Network recovery & exponential backoff controller (1s -> 2s -> 4s, max 3 retries).

export const BACKOFF_DELAYS_MS = [1000, 2000, 4000];
/** A train can be in a tunnel for two minutes while the phone still says that it is online. */
export const JOURNEY_DELAYS_MS = [...BACKOFF_DELAYS_MS, ...Array(11).fill(10_000)];

export class NetworkRecoveryController extends EventTarget {
  constructor({
    delaysMs = BACKOFF_DELAYS_MS,
    onReconnect,
    win = typeof window !== 'undefined' ? window : null,
    nav = typeof navigator !== 'undefined' ? navigator : null,
  } = {}) {
    super();
    this.delaysMs = delaysMs;
    this.onReconnect = onReconnect;
    this.win = win;
    this.nav = nav;
    this.attempts = 0;
    this.timer = null;
    this.active = false;
    this.waitingForOnline = false;

    this._onOffline = () => this._handleOffline();
    this._onOnline = () => this._handleOnline();
    this.win?.addEventListener?.('offline', this._onOffline);
    this.win?.addEventListener?.('online', this._onOnline);
  }

  get maxAttempts() {
    return this.delaysMs.length;
  }

  get isOnline() {
    return this.nav?.onLine !== false;
  }

  setSessionActive(active) {
    this.active = Boolean(active);
    if (!this.active) {
      this.reset();
    }
  }

  reset() {
    clearTimeout(this.timer);
    this.timer = null;
    this.attempts = 0;
    this.waitingForOnline = false;
    this.dispatchEvent(new CustomEvent('recovered'));
  }

  _handleOffline() {
    if (!this.active) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.waitingForOnline = true;
    this.dispatchEvent(new CustomEvent('offline'));
  }

  _handleOnline() {
    if (!this.active) return;
    const wasWaiting = this.waitingForOnline || this.attempts > 0;
    this.waitingForOnline = false;
    if (wasWaiting) {
      this.attempts = 0;
      clearTimeout(this.timer);
      this.timer = null;
      this.dispatchEvent(new CustomEvent('online-reconnect'));
      void this.onReconnect?.();
    }
  }

  /**
   * Schedule next retry after an unexpected disconnect / error.
   * Returns `{ scheduled, delayMs, attempt, exhausted }`.
   */
  scheduleRetry(reason = 'Network disconnected') {
    if (!this.active) return { scheduled: false, exhausted: false };

    if (!this.isOnline) {
      this.waitingForOnline = true;
      this.dispatchEvent(new CustomEvent('offline'));
      return { scheduled: false, offline: true, exhausted: false };
    }

    if (this.attempts >= this.maxAttempts) {
      this.dispatchEvent(new CustomEvent('retries-exhausted', { detail: { attempts: this.attempts, reason } }));
      return { scheduled: false, exhausted: true, attempts: this.attempts };
    }

    const delayMs = this.delaysMs[this.attempts];
    this.attempts += 1;
    const attempt = this.attempts;

    clearTimeout(this.timer);
    this.dispatchEvent(
      new CustomEvent('retry-scheduled', {
        detail: { attempt, maxAttempts: this.maxAttempts, delayMs, reason },
      }),
    );

    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.active) return;
      if (!this.isOnline) {
        this.waitingForOnline = true;
        this.dispatchEvent(new CustomEvent('offline'));
        return;
      }
      void this.onReconnect?.();
    }, delayMs);

    return { scheduled: true, delayMs, attempt, exhausted: false };
  }

  destroy() {
    this.reset();
    this.win?.removeEventListener?.('offline', this._onOffline);
    this.win?.removeEventListener?.('online', this._onOnline);
  }
}

// Mobile PWA installability controller (iOS Safari 3-step guide + Android/Desktop beforeinstallprompt).

export function isRunningStandalone(nav = globalThis.navigator, win = globalThis.window) {
  const iosStandalone = Boolean(nav?.standalone);
  const displayStandalone = Boolean(win?.matchMedia?.('(display-mode: standalone)')?.matches);
  return iosStandalone || displayStandalone;
}

export function isIosDevice(nav = globalThis.navigator) {
  const ua = String(nav?.userAgent || '');
  const isTouchMac = /Macintosh/.test(ua) && Number(nav?.maxTouchPoints || 0) > 1;
  return /iPhone|iPad|iPod/i.test(ua) || isTouchMac;
}

export function detectPlatformInstallMode(nav = globalThis.navigator, win = globalThis.window) {
  if (isRunningStandalone(nav, win)) return 'standalone';
  if (isIosDevice(nav)) return 'ios-guide';
  return 'manual';
}

export class PwaInstallController extends EventTarget {
  constructor({ nav = globalThis.navigator, win = globalThis.window } = {}) {
    super();
    this.nav = nav;
    this.win = win;
    this.deferredPrompt = null;
    this.installed = isRunningStandalone(nav, win);

    this._onBeforeInstall = (event) => {
      event?.preventDefault?.();
      this.deferredPrompt = event;
      this.dispatchEvent(new CustomEvent('can-install', { detail: { mode: this.getMode() } }));
    };

    this._onAppInstalled = () => {
      this.deferredPrompt = null;
      this.installed = true;
      this.dispatchEvent(new CustomEvent('installed', { detail: {} }));
    };

    win?.addEventListener?.('beforeinstallprompt', this._onBeforeInstall);
    win?.addEventListener?.('appinstalled', this._onAppInstalled);
  }

  getMode() {
    if (this.installed || isRunningStandalone(this.nav, this.win)) return 'standalone';
    if (this.deferredPrompt) return 'android-prompt';
    if (isIosDevice(this.nav)) return 'ios-guide';
    return 'desktop-guide';
  }

  async promptInstall() {
    const mode = this.getMode();
    if (mode === 'standalone') {
      return { outcome: 'already-installed' };
    }
    if (this.deferredPrompt) {
      const promptEvent = this.deferredPrompt;
      this.deferredPrompt = null;
      try {
        await promptEvent.prompt();
        const choice = await promptEvent.userChoice;
        const outcome = choice?.outcome === 'accepted' ? 'accepted' : 'dismissed';
        if (outcome === 'accepted') {
          this.installed = true;
          this.dispatchEvent(new CustomEvent('installed', { detail: {} }));
        }
        return { outcome };
      } catch {
        return { outcome: 'dismissed' };
      }
    }
    if (mode === 'ios-guide') {
      return { outcome: 'ios-guide' };
    }
    return { outcome: 'manual' };
  }

  destroy() {
    this.win?.removeEventListener?.('beforeinstallprompt', this._onBeforeInstall);
    this.win?.removeEventListener?.('appinstalled', this._onAppInstalled);
  }
}

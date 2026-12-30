import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PwaInstallController,
  detectPlatformInstallMode,
} from '../src/mobile/pwa-install.js';
import { showLoudness } from '../src/motion/effects.js';
import { canMove, getMotionIntensity, setMotionIntensity } from '../src/motion/settings.js';

describe('Phase 8: movement of the interface', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the choice, and falls back to the default for an unknown one', () => {
    const page = { documentElement: { dataset: {} } };
    expect([setMotionIntensity('subtle', page), page.documentElement.dataset.motion, getMotionIntensity()]).toEqual(['subtle', 'subtle', 'subtle']);
    expect([setMotionIntensity('wild', page), page.documentElement.dataset.motion]).toEqual(['full', 'full']);
  });

  it('stands still when the user or the phone wants no motion', () => {
    const bars = [0, 1, 2].map(() => ({ style: {} }));
    const heights = () => { showLoudness({ querySelectorAll: () => bars }, 0.2, true); return bars.map((b) => b.style.transform); };
    expect(heights()[1]).toBe('scaleY(1.00)');
    setMotionIntensity('off', null);
    expect([canMove(), ...new Set(heights())]).toEqual([false, 'scaleY(0.30)']);
    setMotionIntensity('full', null);
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    expect(canMove()).toBe(false);
  });
});

describe('Phase 8: Mobile PWA Installability Controller & Manifest', () => {
  it('detects standalone, iOS Safari guide, and Android/Chrome beforeinstallprompt flows', async () => {
    expect(
      detectPlatformInstallMode(
        { userAgent: 'Mozilla/5.0 iPhone', maxTouchPoints: 5, standalone: true },
        { matchMedia: () => ({ matches: false }) },
      ),
    ).toBe('standalone');

    expect(
      detectPlatformInstallMode(
        { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', maxTouchPoints: 5 },
        { matchMedia: () => ({ matches: false }) },
      ),
    ).toBe('ios-guide');

    const listeners = {};
    const win = {
      addEventListener: (ev, fn) => { listeners[ev] = fn; },
      removeEventListener: (ev) => { delete listeners[ev]; },
      matchMedia: () => ({ matches: false }),
    };
    const ctrl = new PwaInstallController({ nav: { userAgent: 'Android Chrome' }, win });
    let canInstall = false;
    let installed = false;
    ctrl.addEventListener('can-install', () => { canInstall = true; });
    ctrl.addEventListener('installed', () => { installed = true; });

    expect(ctrl.getMode()).toBe('desktop-guide');
    const promptFn = vi.fn(async () => {});
    listeners.beforeinstallprompt({
      preventDefault: vi.fn(),
      prompt: promptFn,
      userChoice: Promise.resolve({ outcome: 'accepted' }),
    });
    expect(canInstall).toBe(true);
    expect(ctrl.getMode()).toBe('android-prompt');

    const res = await ctrl.promptInstall();
    expect(promptFn).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ outcome: 'accepted' });
    expect(installed).toBe(true);
    expect(ctrl.getMode()).toBe('standalone');
    ctrl.destroy();
  });

  it('validates manifest.json shortcuts, display_override, and index.html install/motion UI', () => {
    const root = process.cwd();
    const manifest = JSON.parse(readFileSync(join(root, 'public', 'manifest.json'), 'utf8'));
    expect(manifest.display_override).toContain('standalone');
    expect(manifest.shortcuts.length).toBeGreaterThanOrEqual(2);
    expect(manifest.shortcuts.some((s) => s.url.includes('view=guide'))).toBe(true);

    const html = readFileSync(join(root, 'index.html'), 'utf8');
    for (const id of ['installAppBtn', 'installOverlay', 'installDirectBtn', 'micVoiceEq', 'motionIntensitySelect']) {
      expect(html).toContain(id);
    }
  });
});

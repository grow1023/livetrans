// Small movements of the interface. They use only CSS transitions and the Web Animations API.
import { canMove, getMotionIntensity } from './settings.js';

const play = (el, frames, ms) => {
  if (canMove()) el?.animate?.(frames, { duration: ms, easing: 'ease-out' });
};

/** A new word on a label fades in. */
export function changeText(el, text) {
  if (!el || el.textContent === text) return;
  el.textContent = text;
  play(el, [{ opacity: 0.35 }, { opacity: 1 }], 180);
}

/** Answers a tap that worked. Not with reduced motion. */
export function confirmTap(el) {
  if (getMotionIntensity() === 'full') play(el, [{ opacity: 1 }, { opacity: 0.55, offset: 0.3 }, { opacity: 1 }], 260);
}

/** A mark behind the chosen tab. `sync()` moves it there. */
export function attachTabMark(tabs, chosen) {
  const mark = document.createElement('span');
  mark.className = 'tab-mark';
  mark.setAttribute('aria-hidden', 'true');
  tabs.prepend(mark);
  const sync = () => {
    const tab = tabs.querySelector(chosen);
    mark.hidden = !tab;
    if (!tab) return;
    mark.style.left = `${tab.offsetLeft}px`;
    mark.style.width = `${tab.offsetWidth}px`;
  };
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(sync).observe(tabs);
  return { sync };
}

/** Pulling a sheet down by its head closes it. */
export function attachPullToClose(sheet, close) {
  if (!sheet) return;
  const FAR_PX = 80;
  let from = null;
  const pulled = (e) => Math.max(0, e.changedTouches[0].clientY - from);
  sheet.addEventListener('touchstart', (e) => {
    const isControl = e.target.closest('button, a, input, select, textarea, .modal-body');
    from = e.touches.length === 1 && !isControl ? e.touches[0].clientY : null;
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (from !== null) sheet.style.translate = `0 ${pulled(e)}px`;
  }, { passive: true });
  const letGo = (e) => {
    if (from === null) return;
    const isFar = e.type === 'touchend' && pulled(e) > FAR_PX;
    from = null;
    sheet.style.translate = '';
    if (isFar) close();
  };
  sheet.addEventListener('touchend', letGo, { passive: true });
  sheet.addEventListener('touchcancel', letGo, { passive: true });
}

const HEARD_RMS = 0.09; // the loudness that fills the bars

/** Bars that show how loud the microphone hears. The middle one is the tallest. */
export function showLoudness(meter, rms = 0, isOn = false) {
  const bars = meter ? [...meter.querySelectorAll('i')] : [];
  const loud = isOn && canMove() ? Math.min(1, rms / HEARD_RMS) : 0;
  bars.forEach((bar, i) => {
    const fromMiddle = Math.abs(i - (bars.length - 1) / 2) / bars.length;
    bar.style.transform = `scaleY(${(0.3 + loud * (0.7 - fromMiddle)).toFixed(2)})`;
  });
}

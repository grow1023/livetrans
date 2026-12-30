// The lamp and the zoom of the back camera. A phone offers them only for some cameras, so the view asks `hasLight` and `canZoom`.

const MOST_ZOOM = 8; // times the start. Beyond it a phone only makes the same pixels larger
const TAP_ZOOM = 2;
const TAP_MS = 320;
const TAP_AWAY_PX = 40;

/** The error of a camera that did not open -> the notice that helps. */
export function cameraNoticeCode(err) {
  if (['NotReadableError', 'AbortError'].includes(err?.name)) return 'camera-busy';
  if (['NotFoundError', 'OverconstrainedError'].includes(err?.name)) return 'camera-missing';
  return 'camera';
}

export class CameraTools {
  /** @param onChange () => void when a control has to be drawn again */
  constructor(onChange) {
    this.onChange = () => {};
    this.fingers = new Map();
    this.use(null);
    this.onChange = onChange;
  }

  /** @param track the picture of the back camera, or null while there is none */
  use(track) {
    this.track = track || null;
    this.isHeld = false;
    this.isLit = false;
    this.start = 1;
    this.zoom = 1;
    this.lastTap = null;
    this.fingers.clear();
    this.refresh();
  }

  /** Some phones report the lamp only when the first picture is there, and switch it off while another app is open. */
  refresh() {
    const { torch, zoom, focusMode } = this.track?.getCapabilities?.() || {};
    if (this.zoom === this.start) this.zoom = this.start = this.track?.getSettings?.().zoom || 1;
    this.hasLight = Boolean(torch);
    this.range = zoom?.max > zoom?.min ? { min: zoom.min, max: Math.min(zoom.max, this.start * MOST_ZOOM) } : null;
    this.hasFocus = Boolean(focusMode?.includes?.('continuous'));
    if (this.isLit) void this._apply();
    this.onChange();
  }

  get canZoom() {
    return Boolean(this.range) && !this.isHeld;
  }

  /** How much larger the picture is than without zoom, for the traveler: 2.4 */
  get times() {
    return Math.round((this.zoom / this.start) * 10) / 10;
  }

  setLight(on) {
    this.isLit = on;
    this.onChange();
    return this._apply();
  }

  /** While the screen shows a photo the lamp only costs battery. It comes back with the live picture. */
  setHeld(held) {
    if (held === this.isHeld) return;
    this.isHeld = held;
    this.fingers.clear();
    if (this.isLit) void this._apply();
  }

  zoomTo(zoom) {
    if (!this.canZoom) return;
    this.zoom = Math.min(this.range.max, Math.max(this.range.min, zoom));
    this.onChange();
    void this._apply();
  }

  resetZoom() {
    this.zoomTo(this.start);
  }

  /** One request at a time and always with the newest values: a pinch asks for more changes than a camera can follow. */
  async _apply() {
    this.isWaiting = true;
    if (this.isBusy) return;
    this.isBusy = true;
    while (this.isWaiting && this.track) {
      this.isWaiting = false;
      const { track } = this;
      // Each call replaces the one before, so everything that is wanted goes along.
      const wanted = {
        ...(this.hasFocus ? { focusMode: 'continuous' } : {}),
        ...(this.hasLight ? { torch: this.isLit && !this.isHeld } : {}),
        ...(this.range ? { zoom: this.zoom } : {}),
      };
      try {
        await track.applyConstraints({ advanced: [wanted] });
      } catch {
        if (track !== this.track) continue;
        this.isLit = false;
        this.zoom = track.getSettings?.().zoom || this.start;
        this.onChange();
      }
    }
    this.isBusy = false;
  }

  /** Two fingers on `view` zoom the camera. */
  watch(view) {
    const spread = () => {
      const [a, b] = [...this.fingers.values()];
      return Math.hypot(a.x - b.x, a.y - b.y) || 1;
    };
    const put = ({ pointerId, clientX: x, clientY: y }) => this.fingers.set(pointerId, { x, y });
    view.addEventListener('pointerdown', (e) => {
      if (!this.canZoom) return;
      put(e);
      if (this.fingers.size === 2) this.pinch = { spread: spread(), zoom: this.zoom };
    });
    view.addEventListener('pointermove', (e) => {
      if (!this.fingers.has(e.pointerId)) return;
      put(e);
      if (this.fingers.size === 2) this.zoomTo((this.pinch.zoom * spread()) / this.pinch.spread);
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) view.addEventListener(type, (e) => this.fingers.delete(e.pointerId));
  }

  /** A tap on the picture where nothing else is. The second one at the same place zooms in, or back. */
  tap({ timeStamp, clientX: x, clientY: y }) {
    const before = this.lastTap;
    this.lastTap = { timeStamp, x, y };
    if (!before || timeStamp - before.timeStamp > TAP_MS || Math.hypot(x - before.x, y - before.y) > TAP_AWAY_PX) return;
    this.lastTap = null;
    this.zoomTo(this.times > 1 ? this.start : this.start * TAP_ZOOM);
  }
}

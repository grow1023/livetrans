// Camera text translation: the letters in the camera picture are replaced by their translation, in place.
// The phone may keep moving. Each photo that was sent is followed in the camera picture (page-tracker.js), so its
// translation stays on the text. When new text comes into view another photo is sent, and lines that are
// translated already are carried over: only the new ones are read. A held picture is a finished one that can be saved.
import { Frame, PageTracker, invert, project, warmUp } from './page-tracker.js';
import { PhotoPage } from './photo-page.js';
import { priceLabel } from './won.js';
import { getSavedApiKey, getSavedOpenAiKey } from './engine/auth.js';

const WORK_WIDTH = 200; // pixels of the picture that is followed. Measured: 390 px gave no smaller error, only more work
const MIN_GAP_MS = 2000; // a paid request is never sent faster than this
const RETRY_GAP_MS = 6000; // twice as long after each failure in a row, up to a minute
const SILENCE_MS = 15_000; // without a word from the server the connection is dead
const UPLOAD_MS = 30_000; // until the first word: in a crowd the photo itself can take 20 s
const RATES_WAIT_MS = 1200; // a price waits so long for the exchange rate, the other lines do not wait at all
const NEW_SHARE = 0.3; // so much of the view must be unread before another photo is sent
const DWELL_MS = 220; // a place that only flies by is not read
const SHARP_WAIT_MS = 700; // then a blurred photo is better than none
const CLOSER = 1.45; // the phone came so much closer that small print may be readable now
const PHOTO_SIDE = 1920; // the full camera picture. At 1280 small print could not be read any more
const KEPT_PAGES = 3; // large pictures are what fills the memory of a phone
const SLICE_MS = 9; // of each camera picture for erasing letters, so the labels move on smoothly
const SLOW_MS = 60; // for one camera picture. Such a phone reads without a look at how it moves
const FLAT = 3; // a wall, a table or a covered lens: nothing to read
const PRICE_ONLY = /^(?!\d{1,3}동$)(?:\p{Sc}\s?[\d.,]+|[\d.,]+\s?(?:\p{Sc}|엔|円|元|원|위안|달러|유로|바트|동|파운드))$/u;
const LEFT_PHOTO_USD = 0.01; // at least so much for a photo that the traveler left before its bill arrived
const LEFT_LINE_USD = 0.0007; // and so much for each line of it

/** Mean strength of the strokes. It falls when the picture is blurred, and is near zero without text. */
export function strokeStrength(flat) {
  let sum = 0;
  for (let i = 0; i < flat.length; i += 3) sum += Math.abs(flat[i] - 128);
  return (sum * 3) / flat.length;
}

/** The share of the view that no photo in `places` covers. Each place is where the photo is in the view now. */
export function unreadShare(places, w, h) {
  const back = places.map(invert);
  let [open, all] = [0, 0];
  for (let y = 0.5; y < 10; y++) {
    for (let x = 0.5; x < 6; x++) {
      all += 1;
      const inside = back.some((m) => {
        const [u, v] = project(m, (x / 6) * w, (y / 10) * h);
        return u >= 0 && v >= 0 && u <= w && v <= h;
      });
      if (!inside) open += 1;
    }
  }
  return open / all;
}

/** How much larger the photo looks now than when it was taken. */
export function zoomOf(m, w, h) {
  const [a, b, c] = [project(m, 0, 0), project(m, w, 0), project(m, 0, h)];
  return Math.sqrt((Math.hypot(b[0] - a[0], b[1] - a[1]) / w) * (Math.hypot(c[0] - a[0], c[1] - a[1]) / h));
}

/** The lines of a photo as they lie in the view now, for those that are completely in it. Corners are shares of the view. */
export function carryOver(lines, m, w, h) {
  return lines.flatMap((line) => {
    const quad = line.quad.map(([x, y]) => project(m, x * w, y * h)).map(([x, y]) => [x / w, y / h]);
    return quad.every(([x, y]) => x > 0.005 && y > 0.005 && x < 0.995 && y < 0.995) ? [{ ...line, quad }] : [];
  });
}

/** The question and the photo in one body: 4 bytes for the length of the JSON, the JSON, the JPEG. Base64 would be a third larger. */
export async function packPhoto(ask, jpeg) {
  const text = new TextEncoder().encode(JSON.stringify(ask));
  const head = new Uint8Array(4);
  new DataView(head.buffer).setUint32(0, text.length);
  return new Blob([head, text, jpeg], { type: 'application/octet-stream' });
}

/** AbortSignal.any is missing in Safari before 17.4. */
function either(a, b) {
  const both = new AbortController();
  for (const signal of [a, b]) signal.addEventListener('abort', () => both.abort(signal.reason), { once: true });
  if (a.aborted) both.abort(a.reason);
  return both.signal;
}

export class TextCamera extends EventTarget {
  /**
   * @param dom {{video, layer}}
   * @param getLanguages () => {{language, place}} the language of the labels and of the place, in English
   * @param getRates () => Promise of the rates for prices in won, or of null when prices stay as they are
   */
  constructor({ video, layer, getLanguages, getRates = async () => null, fetchImpl = (...a) => fetch(...a), nowFn = () => performance.now() }) {
    super();
    Object.assign(this, { video, layer, getLanguages, getRates, fetchImpl, nowFn });
    this.on = false;
    this.frozen = false;
    this.rates = null;
    this.loop = 0;
    this.eye = document.createElement('canvas');
    this._clear();
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this._resized()).observe(video);
  }

  start() {
    if (this.on) return;
    this.on = true;
    this.nextAt = 0;
    this._clear();
    this.ratesAt = this.nowFn() + RATES_WAIT_MS;
    // Wakes the server and gets the rates, so the first photo does not wait for them.
    void this.fetchImpl('/api/camera-text').catch(() => {});
    void this.getRates().then((rates) => { this.rates = rates; }).catch(() => {});
    this._state('looking');
    warmUp();
    this._next(++this.loop);
  }

  stop() {
    this.on = false;
    this.loop += 1;
    if (this.frozen) this.setFrozen(false);
    this._clear();
    this._state('off');
  }

  _clear() {
    for (const page of this.pages || []) {
      page.request?.abort();
      page.page.close();
    }
    this.pages = []; // the newest first
    this.held = null;
    this.spot = null; // a new place that the phone looks at, not sent yet
    this.sharpest = 0;
    this.failures = 0;
    this.blind = 0; // camera pictures in a row in which no photo was found
    this.frame = null;
    this.layer.replaceChildren();
    this.layer.classList.remove('is-original');
    this.layer.style.cssText = '';
  }

  /** Holds the picture. The translation of everything on it comes by itself. */
  setFrozen(frozen) {
    if (frozen === this.frozen) return;
    this.frozen = frozen;
    if (frozen) {
      this.video.pause();
      this._hold();
    } else {
      this._release();
      void this.video.play?.()?.catch?.(() => {});
    }
    this._state(this.state);
  }

  _hold() {
    const page = this.pages[0];
    const { w, h } = this.frame || {};
    const near = page && page.isSeen && !page.tooSmall && !page.isCut && !page.failed && unreadShare([page.tracker.at], w, h) < 0.1 && Math.abs(Math.log(zoomOf(page.tracker.at, w, h))) < 0.18;
    // The photo that is translated already shows the same. Another one would only cost time.
    const before = this.pages.find((p) => p.isSeen && p.isShown && p.count);
    this.held = near ? page : this._capture() || page;
    this._readOnlyHeld();
    for (const other of this.pages) other.el.hidden = other !== this.held;
    if (!this.held) return;
    if (before && before !== this.held) { // its lines stay where they are until the first new ones are there
      before.el.hidden = false;
      before.el.style.zIndex = 1;
      this.held.bridge = before;
    }
    this.held.el.prepend(this.held.photo);
    this.held.el.inert = false;
    Object.assign(this.held.el.style, { transform: '', opacity: '' });
    this._resized();
  }

  /** The traveler waits for the held photo. One that is still being read would keep the server busy: measured, 1.8 s later. */
  _readOnlyHeld() {
    if (!this.held) return;
    for (const other of this.pages.filter((p) => p.request && p !== this.held)) {
      other.request.abort();
      if (other.isShown) { // its lines stay in view until the new ones are there
        other.isLeft = true;
        this._cut(other);
        other.isRead = true; // _work draws what has arrived and then ends it
      } else this._drop(other);
    }
  }

  /** Shows and translates a photo from the phone as a held photo. It fails when the file is no picture. */
  async openPhoto(file) {
    const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
    if (this.frozen) this._release();
    this.frozen = true;
    this.video.pause();
    const scale = Math.min(1, PHOTO_SIDE / Math.max(image.width, image.height));
    const photo = Object.assign(document.createElement('canvas'), { className: 'cam-photo', width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
    photo.getContext('2d', { willReadFrequently: true }).drawImage(image, 0, 0, photo.width, photo.height);
    image.close();
    const w = this.layer.parentElement.clientWidth || 390;
    this.held = this._add(photo, { w, h: (w * photo.height) / photo.width }, [], null);
    this.held.el.prepend(photo);
    this._readOnlyHeld();
    for (const other of this.pages) other.el.hidden = other !== this.held;
    if (!this.on) { // the picture is worked on also without a camera
      this.on = true;
      this.ratesAt = this.nowFn() + RATES_WAIT_MS;
      this._next(++this.loop);
    }
    this._resized();
  }

  _release() {
    this.held?.photo.remove();
    // A photo that was given up for the held one is replaced by it. Without a signal the held one has nothing, and the old lines stay.
    if (this.held?.tracker && this.held.count) for (const page of this.pages.filter((p) => p.isLeft)) this._drop(page);
    // A photo from the phone is not in the camera picture, and one that failed must be read again.
    if (this.held && (!this.held.tracker || this.held.failed)) this._drop(this.held);
    this.held = null;
    this.showOriginal(false);
    this.layer.style.cssText = '';
    // The phone was lowered to read. Each photo has to be found again before its lines may show.
    for (const page of this.pages) {
      page.el.hidden = false;
      page.el.inert = true; // until it is seen again
      Object.assign(page.el.style, { opacity: 0, zIndex: '' });
      page.bridge = null;
      page.isSeen = false;
      page.tracker.lost = 3;
    }
    this.blind = 0;
  }

  /** The held picture without the translation, to compare. */
  showOriginal(on) {
    this.layer.classList.toggle('is-original', on);
  }

  /** The translated photo as a JPEG, or null while there is none. */
  async picture() {
    return this.held && this.state === 'done' ? this.held.page.toBlob() : null;
  }

  /** Reads what is in view again. */
  retry() {
    this.nextAt = 0;
    this.failures = 0;
    const { held } = this;
    if (held) { // the same photo, not a new one from the camera
      const { photo, size, tracker } = held;
      const copy = Object.assign(document.createElement('canvas'), { className: 'cam-photo', width: photo.width, height: photo.height });
      copy.getContext('2d', { willReadFrequently: true }).drawImage(photo, 0, 0);
      this._drop(held);
      this.held = this._add(copy, size, [], tracker);
      this.held.el.prepend(copy);
      this._resized();
      return;
    }
    for (const page of [...this.pages]) this._drop(page);
    if (this.frozen) this._hold();
    this._refresh();
  }

  _drop(page) {
    page.request?.abort();
    page.el.remove();
    page.page.close();
    this.pages = this.pages.filter((p) => p !== page);
    if (this.held === page) this.held = null;
  }

  get detail() {
    const page = this.held || this.pages.find((p) => p.isSeen) || null;
    return { state: this.state, count: page?.count || 0, total: page?.page.places.length || 0, missed: page?.missed || 0, frozen: this.frozen };
  }

  /** What the traveler is told: the held photo counts, else the photo that is in view. */
  _refresh() {
    const page = this.held || this.pages.find((p) => p.isSeen);
    this._state(!page ? 'looking' : page.failed ? 'failed' : page.request ? 'reading' : page.tooSmall ? 'small' : page.count ? 'done' : 'none');
  }

  _state(state) {
    this.state = state;
    const now = JSON.stringify(this.detail);
    if (now === this.told) return;
    this.told = now;
    this.dispatchEvent(new CustomEvent('state', { detail: this.detail }));
  }

  /** The size of the camera view changed: the phone was turned, or a panel opened. */
  _resized() {
    const { clientWidth: w, clientHeight: h } = this.layer.parentElement || this.video;
    if (!w || !h) return;
    if (!this.held) {
      if (this.frame && this.view && (this.view.w !== w || this.view.h !== h)) this._clear();
      return;
    }
    // A held photo is always shown completely. Only when it has nearly the shape of the view it fills it.
    const { size } = this.held;
    const [byWidth, byHeight] = [w / size.w, h / size.h];
    const scale = Math.abs(Math.log(byWidth / byHeight)) < 0.12 ? Math.max(byWidth, byHeight) : Math.min(byWidth, byHeight);
    Object.assign(this.layer.style, {
      inset: 'auto', left: `${(w - size.w * scale) / 2}px`, top: `${(h - size.h * scale) / 2}px`,
      width: `${size.w}px`, height: `${size.h}px`, transformOrigin: '0 0', scale: String(scale),
    });
  }

  /** The line of text at or next to a point of the screen. The lines of a menu are thinner than a finger. */
  labelNear(x, y, reach = 22) {
    const page = this.held || this.pages.find((p) => p.isSeen && p.isShown);
    let best = null;
    for (const el of page?.el.querySelectorAll('.cam-label') || []) {
      const r = el.getBoundingClientRect();
      const away = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom)) + Math.abs(y - (r.top + r.bottom) / 2) * 0.01;
      if (away < reach && (!best || away < best.away)) best = { el, away };
    }
    return best?.el || null;
  }

  /* ---------- the loop: once for each new camera picture ---------- */

  _next(loop) {
    if (loop !== this.loop) return;
    const run = () => {
      if (loop !== this.loop) return;
      const begun = performance.now();
      try {
        if (document.visibilityState !== 'hidden') this._tick();
      } finally { // one picture that fails must not end the camera
        const spent = performance.now() - begun;
        this.pace = (this.pace || 0) * 0.8 + spent * 0.2;
        // A slow phone needs time for everything else too.
        if (spent > 24) setTimeout(() => this._next(loop), spent);
        else this._next(loop);
      }
    };
    if (!this.frozen && this.video.requestVideoFrameCallback) {
      let done = false;
      const once = () => { if (!done) { done = true; run(); } };
      this.video.requestVideoFrameCallback(once);
      setTimeout(once, 250); // a camera that stands still or was taken away gives no new picture
    } else setTimeout(run, 40);
  }

  _tick() {
    if (!this.frozen && this.video.videoWidth) {
      const frame = this._look();
      if (frame) {
        this._follow(frame);
        this._watch(frame);
      }
    }
    this._work();
  }

  /** The part of the camera picture that the screen shows (object-fit: cover). */
  _visiblePart() {
    const { videoWidth: vw, videoHeight: vh, clientWidth: cw, clientHeight: ch } = this.video;
    if (!vw || !cw || !ch) return null;
    const scale = Math.max(cw / vw, ch / vh);
    const [w, h] = [cw / scale, ch / scale];
    return { x: (vw - w) / 2, y: (vh - h) / 2, w, h };
  }

  _look() {
    const part = this._visiblePart();
    if (!part) return null;
    const w = WORK_WIDTH;
    const h = Math.max(96, Math.min(440, Math.round((w * part.h) / part.w)));
    if (!this.frame || this.frame.w !== w || this.frame.h !== h) {
      if (this.frame) this._clear();
      this.frame = new Frame(w, h);
      this.view = { w: this.video.clientWidth, h: this.video.clientHeight };
      Object.assign(this.eye, { width: w * 2, height: h * 2 });
    }
    // A browser skips pixels when it makes a picture much smaller, and then a tiny hand movement changes every stroke.
    // So the picture is read twice as large and averaged here.
    const ctx = this.eye.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'medium';
    ctx.drawImage(this.video, part.x, part.y, part.w, part.h, 0, 0, w * 2, h * 2);
    const { data } = ctx.getImageData(0, 0, w * 2, h * 2);
    const gray = new Uint8Array(w * h);
    for (let y = 0, to = 0; y < h; y++) {
      for (let x = 0; x < w; x++, to++) {
        const a = (y * 4 * w + x * 2) * 4;
        const b = a + w * 8;
        gray[to] = ((data[a] + data[a + 4] + data[b] + data[b + 4]) * 77 + (data[a + 1] + data[a + 5] + data[b + 1] + data[b + 5]) * 150 + (data[a + 2] + data[a + 6] + data[b + 2] + data[b + 6]) * 29) >> 10;
      }
    }
    this.frame.set(gray);
    return this.frame;
  }

  /** Moves each translation with its text. One that cannot be found is hidden: on a menu the next line looks alike. */
  _follow(frame) {
    const { w, h } = frame;
    // Two are enough: the one on the screen, and the one that is being read.
    const near = this.pages.filter((p) => p.isSeen || p.request).slice(0, 2);
    for (const page of near) {
      const found = page.tracker.follow(frame);
      if (found) page.isSeen = true;
      else if (page.tracker.lost > 2) page.isSeen = false;
      this._place(page, w, h);
    }
    if (this.pages.some((p) => p.isSeen)) { this.blind = 0; return; }
    // The way back to a photo that was read costs no request. A quick movement is made up for at once: the newest photo
    // is looked for in each picture. Later all of them get their turn, one in every second picture.
    this.blind += 1;
    if (!this.pages.length || (this.blind > 5 && this.blind % 2)) return;
    const page = this.blind > 5 ? this.pages[(this.blind / 2) % this.pages.length] : this.pages[0];
    if (page.tracker.isUsable && page.tracker.find(frame)) {
      page.isSeen = true;
      this.blind = 0;
      this._place(page, w, h);
    }
  }

  _place(page, w, h) {
    const newest = this.pages.find((p) => p.isSeen && p.isShown);
    // On a slow phone the lines would trail behind a quick movement and lie on the wrong text. Then they wait until it ends.
    const middle = page.tracker ? project(page.tracker.at, w / 2, h / 2) : [0, 0];
    const trails = this.pace > SLOW_MS && page.middle && Math.hypot(middle[0] - page.middle[0], middle[1] - page.middle[1]) > w * 0.03;
    page.middle = middle;
    const isVisible = page.isSeen && page === newest && !trails;
    page.el.style.opacity = isVisible ? '' : 0;
    page.el.inert = !isVisible; // a tap must not reach the lines of a photo that nobody sees
    if (!page.isSeen || !page.tracker || page.tracker.lost) return;
    const [sx, sy] = [page.size.w / w, page.size.h / h];
    const [a, b, c, d, e, f, g, i, j] = page.tracker.at;
    page.el.style.transform = `matrix3d(${[a, (d * sy) / sx, 0, g / sx, (b * sx) / sy, e, 0, i / sy, 0, 0, 1, 0, c * sx, f * sy, 0, j].map((v) => v.toFixed(8)).join()})`;
  }

  /** Decides when there is something new to read. The phone need not hold still, it must only not fly by. */
  _watch(frame) {
    const { w, h } = frame;
    const now = this.nowFn();
    const strength = strokeStrength(frame.pixels);
    this.sharpest = Math.max(strength, this.sharpest * 0.97);
    const seen = this.pages.filter((p) => p.isSeen);
    this._refresh();
    const top = seen[0];
    const closer = top && (top.tooSmall || top.count) && zoomOf(top.tracker.at, w, h) > (top.tooSmall ? 1.2 : CLOSER) * (top.zoomRead || 1);
    const isPartly = top?.isLeft && !top.request; // given up for a held photo that brought nothing
    const fresh = !seen.length || closer || isPartly || unreadShare(seen.map((p) => p.tracker.at), w, h) > NEW_SHARE;
    // A photo that was only lost for a moment comes back by itself. Another one would be paid for nothing.
    const patience = this.pages.some((p) => p.request) ? 25 : this.pages.length ? 10 : 0;
    if (document.querySelector('dialog[open], .modal-overlay:not(.hidden)')) return; // something else covers the camera
    if (!fresh || strength < FLAT || (!seen.length && this.blind < patience) || this.pages.filter((p) => p.request).length > 1 || (top?.request && !closer && seen.length)) {
      this.spot = null;
      return;
    }
    const isSlow = this.pace > SLOW_MS;
    if (this.spot?.tracker && !isSlow && !this.spot.tracker.follow(frame)) this.spot = null;
    if (this.spot?.tracker && !isSlow) {
      const [x, y] = project(this.spot.tracker.at, w / 2, h / 2);
      if (Math.hypot(x - w / 2, y - h / 2) > w * 0.45) this.spot = null;
    }
    if (!this.spot) {
      const tracker = isSlow ? null : new PageTracker(frame);
      this.spot = isSlow || tracker.isUsable ? { tracker, since: now } : null;
      return;
    }
    const waited = now - this.spot.since;
    if (waited < DWELL_MS || now < this.nextAt) return;
    if (strength < this.sharpest * 0.85 && waited < SHARP_WAIT_MS) return;
    this._capture();
  }

  /** Takes a photo of the view and sends it. Lines that are translated already go along as known. */
  _capture() {
    const part = this._visiblePart();
    if (!part) return null;
    if (this.frozen || !this.frame) this._look(); // the paused picture can be a little newer than the last one that was followed
    const { frame } = this;
    if (!frame) return null;
    const { w, h } = frame;
    const known = [];
    for (const page of this.pages) {
      if (!page.isSeen || !(page.tracker.follow(frame) || page.tracker.find(frame))) continue;
      for (const line of carryOver([...page.lines, ...page.queue], page.tracker.at, w, h)) {
        const middle = (q) => [(q[0][0] + q[2][0]) / 2, (q[0][1] + q[2][1]) / 2];
        const [x, y] = middle(line.quad);
        if (!known.some((k) => Math.hypot(middle(k.quad)[0] - x, (middle(k.quad)[1] - y) * (h / w)) < 0.02)) known.push(line);
      }
    }
    const scale = Math.min(1, PHOTO_SIDE / Math.max(part.w, part.h));
    const photo = Object.assign(document.createElement('canvas'), { className: 'cam-photo', width: Math.round(part.w * scale), height: Math.round(part.h * scale) });
    const pen = photo.getContext('2d', { willReadFrequently: true });
    if (!pen) { // the phone has no memory left for a picture
      photo.width = 0;
      this.nextAt = this.nowFn() + RETRY_GAP_MS;
      return null;
    }
    pen.drawImage(this.video, part.x, part.y, part.w, part.h, 0, 0, photo.width, photo.height);
    const page = this._add(photo, { w: this.video.clientWidth, h: this.video.clientHeight }, known, new PageTracker(frame));
    this.nextAt = this.nowFn() + MIN_GAP_MS;
    return page;
  }

  /** A new photo with its own layer. Its translation begins at once. */
  _add(photo, size, known, tracker) {
    const el = Object.assign(document.createElement('div'), { className: 'cam-page', inert: !this.frozen });
    Object.assign(el.style, { width: `${size.w}px`, height: `${size.h}px`, opacity: this.frozen ? '' : 0 });
    const page = {
      photo, el, size, known, page: new PhotoPage(photo), tracker,
      begun: this.nowFn(), isHeld: this.frozen, isSeen: true, isShown: this.frozen, lines: [], queue: [], count: 0, missed: 0, isCut: false, tooSmall: false, failed: false, request: new AbortController(),
    };
    el.append(page.page.view);
    this.layer.append(el);
    this.pages = [page, ...this.pages];
    for (const old of this.pages.filter((p) => p !== page && (!p.isSeen || p.isShown)).slice(KEPT_PAGES - 1)) this._drop(old);
    this.spot = null;
    void this._translate(page);
    this._refresh();
    return page;
  }

  /* ---------- reading ---------- */

  async _translate(page) {
    const { request } = page;
    let open = false; // paid work may be running whose bill has not arrived
    let begun = false; // a model has answered, so something was paid
    const silence = new AbortController();
    let timer;
    const heard = (limit = SILENCE_MS) => { clearTimeout(timer); timer = setTimeout(() => silence.abort(new Error('timeout')), limit); };
    try {
      if (!this.rates) void this.getRates().then((now) => { this.rates = now; this.ratesAt = 0; }).catch(() => {});
      const jpeg = await new Promise((done) => { page.photo.toBlob(done, 'image/jpeg', 0.82); });
      if (request.signal.aborted) return;
      if (!jpeg) throw new Error('The photo could not be made');
      const [key, backupKey] = [getSavedApiKey(), getSavedOpenAiKey()];
      heard(UPLOAD_MS);
      const resp = await this.fetchImpl('/api/camera-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', ...(key ? { 'x-gemini-key': key } : {}), ...(backupKey ? { 'x-openai-key': backupKey } : {}) },
        body: await packPhoto({ ...this.getLanguages(), last: this.last, known: page.known.map((l) => l.quad.map((p) => p.map((v) => Number(v.toFixed(4))))) }, jpeg),
        signal: either(request.signal, silence.signal),
      });
      this._time(page, 'up');
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw Object.assign(new Error(body.error || `HTTP ${resp.status}`), { status: resp.status });
      }
      open = true;
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let text = '';
      let ended = false;
      for (let step = await reader.read(); !step.done; step = await reader.read()) {
        heard();
        text += decoder.decode(step.value, { stream: true });
        const rows = text.split('\n');
        text = rows.pop();
        for (const row of rows) {
          const item = JSON.parse(row);
          ended ||= Boolean(item.end);
          begun ||= Boolean(item.label) || item.usd !== undefined;
          if (item.error && !begun) open = false; // refused before any work
          this._take(page, item);
        }
      }
      if (request.signal.aborted) return;
      open = false;
      if (!ended) this._cut(page);
      page.isRead = true;
      this.failures = 0;
    } catch (err) {
      if (request.signal.aborted) return;
      this.failures += 1;
      // Without the login or with a refused key every further photo is refused too. The traveler decides when to try again.
      this.nextAt = [401, 403, 503].includes(err.status) ? Infinity : this.nowFn() + Math.min(60_000, RETRY_GAP_MS * 2 ** (this.failures - 1));
      this._cut(page);
      page.isRead = true;
      this._time(page, 'failed');
      if (!page.lines.length && !page.queue.length) this._failed(page, err);
    } finally {
      clearTimeout(timer);
      if (open) this._cost(Math.max(LEFT_PHOTO_USD, (page.page.places?.length || 0) * LEFT_LINE_USD));
    }
    this._work();
  }

  /** The connection broke off. A new photo can bring the rest, but not the lines that the server could not read. */
  _cut(page) {
    page.isCut = true;
    page.missed ||= 1;
  }

  /** Nothing of this photo could be read. The place is free again, so the next look at it is a new try. */
  _failed(page, err) {
    page.request = null;
    page.failed = true;
    if (!this.held) this._drop(page);
    this._state('failed');
    this.dispatchEvent(new CustomEvent('failed', { detail: err }));
  }

  _cost(usd) {
    this.dispatchEvent(new CustomEvent('cost', { detail: usd }));
  }

  _take(page, item) {
    if (item.error) throw new Error(item.error);
    if (item.tooSmall) page.tooSmall = true;
    else if (item.usd !== undefined) this._cost(item.usd);
    else if (item.missed) page.missed = item.missed;
    else if (item.lines) page.page.setPlaces(item.lines);
    else if (item.known !== undefined && page.known[item.known]) page.queue.push({ ...page.known[item.known], quad: item.quad });
    else if (item.quad && item.label) page.queue.push(item);
  }

  /** Puts waiting lines into their pictures, a few at a time, so that the camera picture never stops. */
  _work() {
    const until = performance.now() + SLICE_MS;
    for (const page of this.pages) {
      let changed = false;
      // Prices wait a moment for the exchange rate, at the end of the queue.
      const waits = !this.rates && this.nowFn() < (this.ratesAt || 0);
      for (let i = 0; i < page.queue.length && (performance.now() < until || this.frozen);) {
        if (waits && page.queue[i].amount > 0) { i += 1; continue; }
        this._draw(page, page.queue.splice(i, 1)[0]);
        changed = true;
      }
      const isDone = page.isRead && page.request && !page.queue.length;
      // The first lines come at once, then the picture is drawn anew only now and then.
      if (changed || page.waits) {
        page.waits = !isDone && performance.now() - (page.drawnAt || 0) < 120;
        if (!page.waits) {
          page.page.draw();
          page.drawnAt = performance.now();
          page.isShown = true;
          if (page.count) this._time(page, 'first');
        }
      }
      if (isDone) this._finish(page);
      if (page.bridge && (page.drawnAt || isDone)) {
        Object.assign(page.bridge.el, { hidden: page.bridge !== this.held });
        page.bridge.el.style.zIndex = '';
        page.bridge = null;
      }
    }
    this._refresh();
  }

  /** How long the traveler waited for this photo. The next photo takes it to the server's log: only numbers, nothing of the photo. */
  _time(page, step) {
    page.times ||= { held: Number(page.isHeld), pace: Math.round(this.pace || 0) };
    page.times[step] ??= Math.round(this.nowFn() - page.begun);
    this.last = page.times;
  }

  _finish(page) {
    if (!page.request?.signal.aborted) this._time(page, 'all');
    page.request = null;
    page.isShown = true; // also when it has no text: then the old labels do not belong here any more
    page.page.finish();
    page.known = [];
  }

  /** The new letters are part of the picture. A button without colour lies over each line, to tap it and to read it aloud. */
  _draw(page, { quad, label, text, amount, currency }) {
    const price = priceLabel({ label, amount, currency }, this.rates);
    const line = page.page.add({ quad, text: price?.text || label, price: Boolean(price?.plain) || PRICE_ONLY.test(label) });
    const scale = page.size.w / page.photo.width;
    const el = Object.assign(document.createElement('button'), { type: 'button', className: 'cam-label', textContent: line.text });
    Object.assign(el.style, {
      left: `${(line.cx - line.w / 2) * scale}px`,
      top: `${(line.cy - line.h / 2) * scale}px`,
      width: `${line.w * scale}px`,
      height: `${line.h * scale}px`,
      rotate: `${line.angle.toFixed(4)}rad`,
    });
    if (text) el.dataset.text = text;
    if (price) Object.assign(el.dataset, { original: label, currency });
    page.lines.push({ quad, label, text, amount, currency });
    page.count += 1;
    // In the order of the photo, whatever the order of the answers: for a screen reader and the keyboard.
    el.order = page.page.places.findIndex((p) => Math.hypot(p.cx - line.cx, p.cy - line.cy) < 3);
    page.el.insertBefore(el, [...page.el.querySelectorAll('.cam-label')].find((other) => other.order > el.order) || null);
  }
}

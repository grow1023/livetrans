// Follows a photo in the moving camera picture: shift, zoom, roll and tilt, 20 to 30 times a second.
// The photo is bent to where it should be now, and small patches show how far that is from the real picture.
// The photo itself is always the reference, so the error does not add up while the phone moves on.
// Optical flow, perspective fit and point search: jsfeat by Eugene Zatepyakin (MIT).
import jsfeat from 'jsfeat';

const { matrix_t: Matrix, motion_model: models, motion_estimator: estimator } = jsfeat;
const BYTES = jsfeat.U8_t | jsfeat.C1_t;
const LEVELS = 3;
const MOST_POINTS = 90;
const FEWEST = 14; // points that must agree on one movement
const WINDOW = 15;
const ALIKE = 0.35; // measured on moving, blurred pictures of three menus: the right place gave 0.43 to 0.9

export const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function multiply(a, b) {
  const out = new Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return out.map((v) => v / out[8]);
}

export function invert([a, b, c, d, e, f, g, h, i]) {
  const [A, B, C] = [e * i - f * h, f * g - d * i, d * h - e * g];
  const det = a * A + b * B + c * C;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map((v) => v / det);
}

/** Where a point of the photo is in the picture now. */
export function project(m, x, y) {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

/** Brightness without the light: what is left are strokes and edges, so a lamp or a new exposure is no movement. */
export function flatten(gray, w, h, r = 6) {
  const sums = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += gray[y * w + x];
      sums[(y + 1) * (w + 1) + x + 1] = sums[y * (w + 1) + x + 1] + row;
    }
  }
  const out = new Uint8Array(w * h);
  // This and the bending below run for every pixel of every camera picture, so they make no arrays.
  for (let y = 0; y < h; y++) {
    const top = Math.max(0, y - r);
    const bottom = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const left = x > r ? x - r : 0;
      const right = x + r + 1 < w ? x + r + 1 : w;
      const sum = sums[bottom * (w + 1) + right] - sums[top * (w + 1) + right] - sums[bottom * (w + 1) + left] + sums[top * (w + 1) + left];
      const v = 128 + (gray[y * w + x] - sum / ((right - left) * (bottom - top))) * 1.5;
      out[y * w + x] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
  return out;
}

const pyramid = (w, h) => {
  const p = new jsfeat.pyramid_t(LEVELS);
  p.allocate(w, h, BYTES);
  return p;
};

function fill(p, pixels) {
  p.data[0].data.set(pixels);
  p.build(p.data[0], true);
}

let pool = []; // jsfeat fills objects that must exist. Making them anew for each photo would stop the picture

/** Strong corners, spread over the whole picture: a heading must not take all points. */
function corners(pixels, w, h, border = 4) {
  const image = new Matrix(w, h, BYTES);
  image.data.set(pixels);
  if (pool.length < w * h) pool = Array.from({ length: w * h }, () => new jsfeat.keypoint_t(0, 0, 0, 0));
  jsfeat.fast_corners.set_threshold(18);
  const count = jsfeat.fast_corners.detect(image, pool, border);
  const [cols, rows] = [8, Math.max(8, Math.round((8 * h) / w))];
  const cells = new Map();
  for (const p of pool.slice(0, count).map(({ x, y, score }) => ({ x, y, score })).sort((a, b) => b.score - a.score)) {
    const key = Math.floor((p.y / h) * rows) * cols + Math.floor((p.x / w) * cols);
    const cell = cells.get(key) || [];
    if (cell.length < 4 && cell.every((q) => Math.hypot(q.x - p.x, q.y - p.y) > 5)) cells.set(key, [...cell, p]);
  }
  // The best one of each part first, then the second ones.
  return [0, 1, 2, 3].flatMap((i) => [...cells.values()].map((cell) => cell[i]).filter(Boolean)).map(({ x, y }) => [x, y]);
}

/** The one movement on which most pairs agree: {m, agree}, or null when fewer than `fewest` do. */
function agreeing(pairs, fewest, reach, tries = 300) {
  if (pairs.length < fewest) return null;
  const model = new Matrix(3, 3, jsfeat.F32_t | jsfeat.C1_t);
  const mask = new Matrix(pairs.length, 1, BYTES);
  const params = new jsfeat.ransac_params_t(4, reach, 0.45, 0.995);
  if (!estimator.ransac(params, new models.homography2d(), pairs.map((p) => p[0]), pairs.map((p) => p[1]), pairs.length, model, mask, tries)) return null;
  let agree = 0;
  for (let i = 0; i < pairs.length; i++) agree += mask.data[i];
  return agree < fewest ? null : { m: Array.from(model.data), agree };
}

/** A movement that a hand can make: not mirrored, not folded, not extremely small or large. */
export function isPlausible(m, w, h) {
  const p = [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => (m[6] * x + m[7] * y + m[8] > 0.2 ? project(m, x, y) : null));
  if (p.some((v) => !v || !v.every(Number.isFinite))) return false;
  const turns = p.map((a, i) => {
    const [b, c] = [p[(i + 1) % 4], p[(i + 2) % 4]];
    return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
  });
  const area = Math.abs(p.reduce((sum, a, i) => sum + a[0] * p[(i + 1) % 4][1] - a[1] * p[(i + 1) % 4][0], 0) / 2) / (w * h);
  return turns.every((v) => v > 0) && area > 0.12 && area < 9;
}

/** Finds points that look alike in two pictures, whatever their place, roll and (within limits) size. */
function describe(pixels, w, h, scale, most = 260) {
  const [sw, sh] = [Math.round(w * scale), Math.round(h * scale)];
  const full = new Matrix(w, h, BYTES);
  full.data.set(pixels);
  const small = new Matrix(sw, sh, BYTES);
  if (scale === 1) small.data.set(pixels);
  else jsfeat.imgproc.resample(full, small, sw, sh);
  const smooth = new Matrix(sw, sh, BYTES);
  jsfeat.imgproc.gaussian_blur(small, smooth, 5);
  const points = corners(small.data, sw, sh, 18).slice(0, most).map(([x, y]) => new jsfeat.keypoint_t(x, y, 0, 0, angleAt(smooth.data, sw, x, y)));
  const codes = new Matrix(32, Math.max(1, points.length), BYTES);
  jsfeat.orb.describe(smooth, points, points.length, codes);
  return { points: points.map(({ x, y }) => ({ x: x / scale, y: y / scale })), codes: new Int32Array(codes.buffer.u8.slice(0, points.length * 32).buffer) };
}

/** The direction in which the dark side of a corner lies, so that a rolled picture gives the same code. */
function angleAt(data, w, x, y) {
  let mx = 0;
  let my = 0;
  for (let dy = -15; dy <= 15; dy++) {
    const reach = Math.floor(Math.sqrt(225 - dy * dy));
    for (let dx = -reach; dx <= reach; dx++) {
      const v = data[(y + dy) * w + x + dx];
      mx += dx * v;
      my += dy * v;
    }
  }
  return Math.atan2(my, mx);
}

const bits = (v) => {
  let n = v - ((v >> 1) & 0x55555555);
  n = (n & 0x33333333) + ((n >> 2) & 0x33333333);
  return (((n + (n >> 4)) & 0xf0f0f0f) * 0x1010101) >> 24;
};

/** Pairs of points that fit each other clearly better than anything else. A menu repeats itself, so "clearly" matters. */
function match(a, b) {
  const pairs = [];
  for (let i = 0; i < a.points.length; i++) {
    let best = 256;
    let second = 256;
    let at = -1;
    for (let j = 0; j < b.points.length; j++) {
      let d = 0;
      for (let k = 0; k < 8 && d < second; k++) d += bits(a.codes[i * 8 + k] ^ b.codes[j * 8 + k]);
      if (d < best) { second = best; best = d; at = j; } else if (d < second) second = d;
    }
    if (best < 64 && best < second * 0.8) pairs.push([a.points[i], b.points[at]]);
  }
  return pairs;
}

/** The camera picture of this moment, shared by all photos that are followed. */
export class Frame {
  constructor(w, h) {
    Object.assign(this, { w, h, pixels: null, levels: pyramid(w, h) });
  }

  set(gray) {
    this.pixels = flatten(gray, this.w, this.h);
    this.looks = null;
    fill(this.levels, this.pixels);
  }

  /** Made only when a photo has to be found again. */
  looksAt(scale) {
    this.looks ||= new Map();
    if (!this.looks.has(scale)) this.looks.set(scale, describe(this.pixels, this.w, this.h, scale));
    return this.looks.get(scale);
  }
}

export class PageTracker {
  /** @param frame a Frame that holds the picture of the photo itself */
  constructor(frame) {
    const { w, h } = frame;
    Object.assign(this, { w, h, pixels: frame.pixels, at: IDENTITY, before: IDENTITY, bent: new Matrix(w, h, BYTES), levels: pyramid(w, h) });
    this.image = new Matrix(w, h, BYTES);
    this.image.data.set(this.pixels);
    this.points = corners(this.pixels, w, h);
    this.lost = 0;
  }

  /** Enough strokes to follow. A wall or a covered lens has none. */
  get isUsable() {
    return this.points.length >= FEWEST;
  }

  /** Finds the photo in the frame. True when `at` is right for this frame. */
  follow(frame) {
    // The hand goes on moving as it did, at least for a moment. After a failure the last sure place is the better guess.
    const step = multiply(this.at, invert(this.before));
    const guesses = this.lost ? [this.at] : [multiply(step, this.at), this.at];
    for (const guess of guesses) {
      const found = isPlausible(guess, this.w, this.h) && this._refine(frame, guess);
      if (!found) continue;
      this.before = this.lost ? found : this.at;
      this.at = found;
      this.lost = 0;
      return true;
    }
    this.lost += 1;
    this.before = this.at;
    return false;
  }

  /** Looks for the photo anywhere in the frame, without a guess. Slower, so it is for a photo that was lost. */
  find(frame) {
    // The codes stand a difference in size of about a tenth, so both pictures are also tried smaller.
    this.looks ||= new Map();
    for (const [mine, its] of [[1, 1], [1, 0.84], [0.84, 1], [1, 0.7], [0.7, 1], [1, 0.59], [0.59, 1]]) {
      if (!this.looks.has(mine)) this.looks.set(mine, describe(this.pixels, this.w, this.h, mine));
      const guess = agreeing(match(this.looks.get(mine), frame.looksAt(its)), 9, 3.5, 1200);
      const found = guess && isPlausible(guess.m, this.w, this.h) && this._refine(frame, guess.m);
      if (!found) continue;
      Object.assign(this, { at: found, before: found, lost: 0 });
      return true;
    }
    return false;
  }

  _refine(frame, guess, rounds = 2) {
    let m = guess;
    for (let round = 0; round < rounds; round++) {
      const next = this._fit(frame, m, round);
      if (!next) return null;
      const moved = Math.max(...[[0, 0], [this.w, 0], [this.w, this.h], [0, this.h]].map(([x, y]) => {
        const [a, b] = [project(m, x, y), project(next, x, y)];
        return Math.hypot(a[0] - b[0], a[1] - b[1]);
      }));
      m = next;
      if (moved < 4) break; // already close, a second look would change nothing
    }
    return this._isAlike(frame, m) ? m : null;
  }

  /** The last word: do the strokes really lie on each other? On a menu a wrong line has the same height and distance. */
  _isAlike(frame, m) {
    this._bend(m);
    const [a, b] = [this.bent.data, frame.pixels];
    let [n, ab, aa, bb] = [0, 0, 0, 0];
    for (let y = 1; y < this.h; y += 2) {
      for (let i = y * this.w + (y & 2 ? 1 : 0), end = (y + 1) * this.w; i < end; i += 2) {
        if (a[i] === 128) continue; // outside of the photo, or plain paper
        const p = a[i] - 128;
        const q = b[i] - 128;
        n += 1; ab += p * q; aa += p * p; bb += q * q;
      }
    }
    return n > 200 && ab > ALIKE * Math.sqrt(aa * bb);
  }

  _fit(frame, guess) {
    const { w, h } = this;
    const seen = this.points.map(([x, y]) => project(guess, x, y)).filter(([x, y]) => x > 6 && y > 6 && x < w - 6 && y < h - 6).slice(0, MOST_POINTS);
    if (seen.length < FEWEST) return null;
    this._bend(guess);
    this.levels.build(this.bent, false);
    const from = new Float32Array(seen.flat());
    const to = new Float32Array(from.length);
    const status = new Uint8Array(seen.length);
    jsfeat.optical_flow_lk.track(this.levels, frame.levels, from, to, seen.length, WINDOW, 12, status, 0.03, 0.0004);
    const pairs = [];
    for (let i = 0; i < seen.length; i++) if (status[i]) pairs.push([{ x: from[i * 2], y: from[i * 2 + 1] }, { x: to[i * 2], y: to[i * 2 + 1] }]);
    if (pairs.length < FEWEST) return null;
    const fit = agreeing(pairs, FEWEST, 1.6);
    if (!fit || fit.agree < seen.length * 0.4) return null;
    const next = multiply(fit.m, guess);
    return isPlausible(next, w, h) ? next : null;
  }

  /** The photo as it would look from the guessed place. */
  _bend(m) {
    const { w, h, pixels } = this;
    const [a, b, c, d, e, f, g, i, j] = invert(m);
    const out = this.bent.data;
    for (let y = 0, to = 0; y < h; y++) {
      let u = b * y + c;
      let v = e * y + f;
      let s = i * y + j;
      for (let x = 0; x < w; x++, to++, u += a, v += d, s += g) {
        const px = u / s;
        const py = v / s;
        if (!(px >= 0 && py >= 0 && px < w - 1 && py < h - 1)) { out[to] = 128; continue; }
        const ix = px | 0;
        const iy = py | 0;
        const fx = px - ix;
        const fy = py - iy;
        const p = iy * w + ix;
        out[to] = (pixels[p] * (1 - fx) + pixels[p + 1] * fx) * (1 - fy) + (pixels[p + w] * (1 - fx) + pixels[p + w + 1] * fx) * fy;
      }
    }
  }
}

/** Makes the large buffers and lets the browser compile the loops before the first photo, when a pause does no harm. */
export function warmUp(w = 200, h = 388) {
  const frame = new Frame(w, h);
  frame.set(Uint8Array.from({ length: w * h }, (_, i) => ((((i % w) >> 3) * 7 + (Math.floor(i / w) >> 3) * 13) % 11 < 5 ? 40 : 200)));
  const tracker = new PageTracker(frame);
  for (let i = 0; i < 2; i++) tracker.follow(frame);
}

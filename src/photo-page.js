// One photo whose lines of text are replaced by their translation. It is drawn at the full size of the photo,
// so the picture that the traveler saves is the picture on the screen.
import { eraseInk, flatPiece, readableInk } from './photo-text.js';

const FONT = '-apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
const LETTER = 0.76; // the box of the detector is this much taller than the letters
const INK = 0.64; // and this much taller than the ink
const BENT = 0.72; // below this share of its box the line is bent or tilted in it
const NARROW = 0.86; // letters may be squeezed this far before they get smaller
const HEAVY = 0.08; // measured with kanji, kana, digits and Latin letters: 0.04 to 0.07 is regular, 0.085 to 0.18 is bold
const COMMA = /[,.]/;
const BRACKET = /[()[\]「」]/;
const TURNED = /[()[\]「」~〜–—\-ー…]/; // these lie on their side in a column
const STACKED = /[\p{scx=Hangul}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Han}]/u;
const LAST_PRICE = /\s\S*\d\S*$/;

/** A line from its corners: middle, size and tilt in photo pixels. `upright` is a line that reads from top to bottom. */
export function lineFrom(quad, width, height, label = '') {
  const p = quad.map(([x, y]) => [x * width, y * height]);
  const w = Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]);
  const h = Math.hypot(p[3][0] - p[0][0], p[3][1] - p[0][1]);
  return {
    cx: (p[0][0] + p[2][0]) / 2,
    cy: (p[0][1] + p[2][1]) / 2,
    angle: Math.atan2(p[1][1] - p[0][1], p[1][0] - p[0][0]),
    w,
    h,
    // One or two letters can stand in a box that is a little taller than wide.
    upright: h > w * 1.6 && [...label].length > 1,
  };
}

/** Lines of nearly the same height get nearly the same size and weight, as in print: the middle one of those that are alike. `lines` have {thick, heavy}. */
export function evenLetters(lines) {
  const order = [...lines].sort((a, b) => a.thick - b.thick);
  return lines.map(({ thick }) => {
    const alike = order.filter((o) => o.thick <= thick * 1.2 && thick <= o.thick * 1.2);
    return { size: alike[alike.length >> 1].thick * LETTER, weight: alike.filter((o) => o.heavy).length * 2 > alike.length ? 700 : 500 };
  });
}

/**
 * How far a line may grow to its left and right before it meets another line or leaves the block of text.
 * Seen along its own direction. `others` are all lines of the photo, `width` is the width of the photo.
 */
export function roomAround(line, others, width = Infinity) {
  const [cos, sin] = [Math.cos(line.angle), Math.sin(line.angle)];
  let [left, right] = [0, 0];
  const beside = [];
  for (const o of others) {
    const [dx, dy] = [o.cx - line.cx, o.cy - line.cy];
    const [u, v] = [dx * cos + dy * sin, dy * cos - dx * sin];
    const near = v - Math.sign(u) * (o.w / 2) * Math.sin(o.angle - line.angle); // the end of a tilted neighbour that points here
    if (Math.hypot(u, v) < Math.min(line.h, line.w) * 0.3) continue; // the line itself
    left = Math.max(left, o.w / 2 - u - line.w / 2);
    right = Math.max(right, u + o.w / 2 - line.w / 2);
    if (Math.min(Math.abs(v), Math.abs(near)) < (line.h + o.h) / 2 - Math.min(line.h, o.h) * 0.16) beside.push([u - o.w / 2, u + o.w / 2]);
  }
  const gap = line.h * 0.25;
  // The neighbour may grow too, so each of the two gets half of the space. Boxes that overlap a little both give way.
  const share = (space) => (space < -line.h * 0.6 ? 0 : Math.max(-line.w * 0.1, (space - gap) / 2));
  for (const [from, to] of beside) {
    if (from + to < 0) left = Math.min(left, share(-line.w / 2 - to));
    else right = Math.min(right, share(from - line.w / 2));
  }
  const most = Math.min(line.w * 0.4, line.h * 4); // further away it would lie on a drawing or on the table
  const fit = (room, edge) => Math.min(room, most, Math.max(0, edge / cos - line.w / 2 - gap));
  return { left: fit(left, line.cx), right: fit(right, width - line.cx) };
}

/**
 * Size, squeeze and start of a horizontal line. `natural` is the width of the text at size 1.
 * It is squeezed a little first, then it uses the free room beside it, and then it gets smaller.
 * Room below zero belongs to a neighbour whose box lies over this one.
 */
export function fitLine({ size, natural, line, room: { left, right }, align }) {
  const start = Math.max(-line.w * 0.485, -line.w / 2 - Math.min(0, left));
  const end = Math.min(line.w * 0.485, line.w / 2 + Math.min(0, right));
  const room = { left: Math.max(0, left), right: Math.max(0, right) };
  const box = end - start;
  const need = Math.max(0, natural * size * NARROW - box);
  const [first, second] = align === 'right' ? ['left', 'right'] : ['right', 'left'];
  const use = { left: 0, right: 0 };
  if (align === 'center') for (const side of ['left', 'right']) use[side] = Math.min(need / 2, room[side]);
  use[first] += Math.min(need - use.left - use.right, room[first] - use[first]);
  if (align === 'center') use[second] += Math.min(need - use.left - use.right, room[second] - use[second]);
  const free = box + use.left + use.right;
  const fit = Math.min(size, free / (natural * NARROW));
  const squeeze = Math.min(1, free / (natural * fit));
  const [from, to] = [start - use.left, end + use.right];
  const width = natural * fit * squeeze;
  return { size: fit, squeeze, x: align === 'left' ? from : align === 'right' ? to - width : (from + to - width) / 2 };
}

/** The same line with its length and its height exchanged, so a column can be measured like a flat line. */
const onItsSide = ({ cx, cy, w, h, angle }) => ({ cx: cy, cy: cx, w: h, h: w, angle: -angle });

/**
 * How far the paper of a line goes on beside its box, looked at up to `most` pixels away: beyond it the new letters
 * cannot be read. `along` is the half length of the line in its direction. Strokes of other text do not stop it.
 */
export function paperReach(photo, { cx, cy }, angle, along, across, paper, most) {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const at = (u, v) => {
    const x = Math.floor(cx + u * cos - v * sin);
    const y = Math.floor(cy + u * sin + v * cos);
    return x < 0 || y < 0 || x >= photo.width || y >= photo.height ? -1 : (y * photo.width + x) * 4;
  };
  const isPaper = (u) => {
    const far = [];
    for (let k = -4; k <= 4; k++) {
      const i = at(u, (k / 9) * across);
      far.push(i < 0 ? Infinity : Math.abs(photo.data[i] - paper[0]) + Math.abs(photo.data[i + 1] - paper[1]) + Math.abs(photo.data[i + 2] - paper[2]));
    }
    return far.sort((a, b) => a - b)[4] < 110;
  };
  const walk = (side) => {
    let far = 0;
    while (far < most && isPaper(side * (along + far + 2))) far += 2;
    return Math.max(0, far - 2);
  };
  return { left: walk(-1), right: walk(1) };
}

/** Two parts of nearly equal length, or null when there is no space in the text. */
export function inTwo(text) {
  const spaces = [...text.matchAll(/ /g)].map((found) => found.index);
  if (!spaces.length) return null;
  const at = spaces.reduce((best, i) => (Math.abs(i - text.length / 2) < Math.abs(best - text.length / 2) ? i : best));
  return [text.slice(0, at), text.slice(at + 1)];
}

const vivid = (ink) => Math.max(...ink) - Math.min(...ink);

export class PhotoPage {
  /** @param photo a canvas that holds the photo. The page keeps it. */
  constructor(photo) {
    this.photo = photo;
    this.lines = [];
    this.places = []; // of all lines, also of those that are not read yet
    this.pixels = null;
    this.clean = null; // the paper over the strokes
    this.view = Object.assign(document.createElement('canvas'), { className: 'cam-cover', width: 0 }); // the paper and the new letters
  }

  _canvas() {
    return Object.assign(document.createElement('canvas'), { width: this.photo.width, height: this.photo.height });
  }

  /** The large pictures are made when the first line arrives, not while the photo is taken and the camera must go on. */
  _open() {
    if (this.pixels) return;
    const { width, height } = this.photo;
    this.pixels = this.photo.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, width, height);
    this.clean = this._canvas();
    Object.assign(this.view, { width, height });
  }

  setPlaces(quads) {
    this.places = quads.map((quad) => lineFrom(quad, this.photo.width, this.photo.height));
  }

  /** Takes the original letters away and remembers the new ones. `draw` shows them. */
  add({ quad, text, price = false }) {
    const line = { ...lineFrom(quad, this.photo.width, this.photo.height, text), text, price };
    this._open();
    const thick = Math.min(line.w, line.h);
    const pad = Math.max(3, Math.round(thick * 0.14));
    const [w, h] = [Math.round(line.w) + pad * 2, Math.round(line.h) + pad * 2];
    const flat = flatPiece(this.pixels, line, w, h);
    const { cover, paper, ink, inkOf, ends, height, stroke } = eraseInk(flat, w, h, { left: pad, right: w - pad, top: pad, bottom: h - pad }, thick * LETTER, line.upright);
    const piece = Object.assign(document.createElement('canvas'), { width: w, height: h });
    piece.getContext('2d').putImageData(new ImageData(cover, w, h), 0, 0);
    this._at(this.clean, line, (ctx) => ctx.drawImage(piece, -w / 2, -h / 2));
    const margin = (end) => (end ? -end - thick * 0.05 : Infinity); // no letter lies on the frame
    const colour = (of) => `rgb(${readableInk(of, paper).join(' ')})`;
    // The box of a bent line is higher than its letters.
    const real = height && !line.upright && height / INK < thick * BENT ? height / INK : thick;
    const [length, across] = [Math.max(line.w, line.h), line.upright ? line.w : line.h];
    const reach = paperReach(this.pixels, line, line.angle + (line.upright ? Math.PI / 2 : 0), (line.upright ? line.h : line.w) / 2, across, paper, Math.min(length * 0.4, across * 4));
    Object.assign(line, {
      color: colour(ink),
      thick: real,
      heavy: (stroke * thick) / real > HEAVY,
      reach: { left: Math.min(reach.left, margin(ends[0])), right: Math.min(reach.right, margin(ends[1])) },
    });
    if (!line.upright && LAST_PRICE.test(text)) {
      const [name, last] = [inkOf(0, w * 0.4), inkOf(w - pad - thick * 1.2, w)];
      if (name && last && vivid(last) > vivid(name) + 14) Object.assign(line, { color: colour(name), priceColor: colour(last) });
    }
    this.lines = [...this.lines, line];
    return line;
  }

  _at(canvas, { cx, cy, angle }, paint) {
    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    paint(ctx);
    ctx.restore();
  }

  /** Draws all letters again, because each new line can change the sizes of the others. */
  draw() {
    if (!this.lines.length) return;
    const ctx = this.view.getContext('2d');
    ctx.clearRect(0, 0, this.view.width, this.view.height);
    ctx.drawImage(this.clean, 0, 0);
    const letters = evenLetters(this.lines);
    this.lines.forEach((line, i) => this._at(this.view, line, (pen) => {
      pen.fillStyle = line.color;
      pen.textBaseline = 'middle';
      if (!line.upright) this._drawFlat(pen, line, letters[i], this._align(line));
      else if (/\p{L}/u.test(line.text) && !STACKED.test(line.text)) {
        // Only signs that fill a square can be stacked. Any other script lies on its side.
        pen.rotate(Math.PI / 2);
        this._drawFlat(pen, { ...line, w: line.h, h: line.w }, letters[i], 'left');
      } else this._drawUpright(pen, line, letters[i]);
    }));
  }

  /** The free space before and after the text of a line, in its reading direction. */
  _room(line) {
    const { left, right } = line.upright
      ? roomAround(onItsSide(line), this.places.map(onItsSide), this.photo.height)
      : roomAround(line, this.places, this.photo.width);
    return { left: Math.min(left, line.reach.left), right: Math.min(right, line.reach.right) };
  }

  _drawFlat(pen, line, { size: wanted, weight }, align) {
    pen.font = `${weight} 100px ${FONT}`;
    const box = line.upright ? { ...line, w: line.h, h: line.w } : line; // as it stands in the photo
    const room = this._room(box);
    const fit = (text, size = wanted) => fitLine({ size, natural: pen.measureText(text).width / 100, line, room, align });
    const whole = { text: line.text, y: 0, ...fit(line.text) };
    const parts = whole.size < wanted * 0.6 && this._standsAlone(box) ? inTwo(line.text) : null;
    const two = (parts || []).map((text, i) => ({ text, y: (i - 0.5) * line.h * 0.48, ...fit(text, Math.min(wanted, line.h * 0.46)) }));
    // A long text in a small cell is easier to read in two rows.
    const rows = parts && Math.min(...two.map((row) => row.size)) > whole.size * 1.15 ? two : [whole];
    rows.forEach((row, i) => this._drawRow(pen, row, weight, i === rows.length - 1 ? line.priceColor : null));
  }

  /** No other line lies over the box of this one. The box of a bent line is so high that two rows would cover its neighbours. */
  _standsAlone(line) {
    const [cos, sin] = [Math.cos(line.angle), Math.sin(line.angle)];
    return !this.places.some((o) => {
      const [dx, dy] = [o.cx - line.cx, o.cy - line.cy];
      const [u, v] = [Math.abs(dx * cos + dy * sin), Math.abs(dy * cos - dx * sin)];
      return Math.hypot(dx, dy) > Math.min(line.w, line.h) * 0.3 && u < (o.w + line.w) * 0.45 && v < (o.h + line.h) * 0.45;
    });
  }

  _drawRow(pen, { text, size, squeeze, x, y }, weight, priceColor) {
    // The second of two rows can be the price alone.
    const at = priceColor ? Math.max(0, text.search(LAST_PRICE)) : text.length;
    const [name, price] = [text.slice(0, at), text.slice(at)];
    pen.save();
    pen.font = `${weight} ${size}px ${FONT}`;
    pen.translate(x, y + size * 0.04);
    pen.scale(squeeze, 1);
    if (name) pen.fillText(name, 0, 0);
    if (price) {
      const start = pen.measureText(name).width;
      pen.fillStyle = priceColor;
      pen.fillText(price, start, 0);
    }
    pen.restore();
  }

  /** Prices stand in a column on the right. A line that shares its left edge with others starts there, any other one is centred. */
  _align(line) {
    if (line.price) return 'right';
    const shift = (o) => (o.cx - line.cx) * Math.cos(line.angle) + (o.cy - line.cy) * Math.sin(line.angle);
    const others = this.places.filter((o) => Math.hypot(o.cx - line.cx, o.cy - line.cy) > line.h * 0.3);
    // The full lines of a paragraph have the same middle too. Two equal lines can be a centred sign, more are a paragraph.
    const equal = others.filter((o) => Math.abs(o.h - line.h) < line.h * 0.3 && Math.abs(shift(o)) + Math.abs(o.w - line.w) / 2 < line.h * 0.3 && Math.hypot(o.cx - line.cx, o.cy - line.cy) < line.h * 6);
    const lined = equal.length > 1 || others.some((o) => Math.abs(shift(o) - o.w / 2 + line.w / 2) < line.h * 0.6 && Math.abs(shift(o)) > line.h * 0.4);
    return lined ? 'left' : 'center';
  }

  _drawUpright(pen, line, { size: wanted, weight }) {
    const letters = [...line.text];
    // Digits are lower than letters, and a bracket on its side is flat.
    const step = (c) => (c === ' ' ? 0.35 : COMMA.test(c) ? 0.1 : BRACKET.test(c) ? 0.5 : /\d/.test(c) ? 0.84 : 1.02);
    const length = letters.reduce((sum, c) => sum + step(c), 0);
    const room = this._room(line);
    const { size, x: start } = fitLine({ size: wanted, natural: length / NARROW, line: onItsSide(line), room, align: 'left' });
    pen.font = `${weight} ${size}px ${FONT}`;
    pen.textAlign = 'center';
    let y = start;
    for (const c of letters) {
      // A comma stands at the foot of the digit above it.
      if (COMMA.test(c)) pen.fillText(c, size * 0.42, y - size * 0.34);
      else if (c !== ' ') this._drawSign(pen, c, y + (step(c) * size) / 2);
      y += step(c) * size;
    }
  }

  _drawSign(pen, c, y) {
    if (!TURNED.test(c)) { pen.fillText(c, 0, y); return; }
    pen.save();
    pen.translate(0, y);
    pen.rotate(Math.PI / 2);
    pen.fillText(c, 0, 0);
    pen.restore();
  }

  /** The photo is read. What only the drawing needs is set free, because a phone has little memory. */
  finish() {
    this._giveBack();
    this._release();
  }

  /** A line without a translation keeps its letters, also where a translated line close to it was erased. */
  _giveBack() {
    const isAt = (place) => (line) => Math.hypot(place.cx - line.cx, place.cy - line.cy) < Math.min(place.w, place.h) * 0.3;
    const left = this.clean ? this.places.filter((place) => !this.lines.some(isAt(place))) : [];
    if (!left.length || !this.lines.length) return;
    const ctx = this.clean.getContext('2d');
    for (const place of left) {
      ctx.save();
      for (const { cx, cy, angle, w, h } of this.lines) {
        if (Math.hypot(place.cx - cx, place.cy - cy) > (Math.hypot(place.w, place.h) + Math.hypot(w, h)) / 2) continue;
        const [cos, sin] = [Math.cos(angle) / 2, Math.sin(angle) / 2];
        ctx.beginPath(); // all but the box of the translated line
        ctx.rect(0, 0, this.clean.width, this.clean.height);
        [[-w, -h], [w, -h], [w, h], [-w, h]].forEach(([u, v], i) => ctx[i ? 'lineTo' : 'moveTo'](cx + u * cos - v * sin, cy + u * sin + v * cos));
        ctx.closePath();
        ctx.clip('evenodd');
      }
      this._at(this.clean, place, (pen) => pen.clearRect(-place.w / 2, -place.h / 2, place.w, place.h));
      ctx.restore();
    }
    this.draw();
  }

  _release() {
    this.pixels = null;
    if (this.clean) this.clean.width = 0;
    this.clean = null;
  }

  /** Safari keeps the memory of a canvas until much later, unless its size is zero. */
  close() {
    this._release();
    this.photo.width = 0;
    this.view.width = 0;
  }

  /** The finished picture as a JPEG. */
  toBlob() {
    const out = this._canvas();
    const ctx = out.getContext('2d');
    ctx.drawImage(this.photo, 0, 0);
    if (this.view.width) ctx.drawImage(this.view, 0, 0);
    return new Promise((done, fail) => { out.toBlob((blob) => (blob ? done(blob) : fail(new Error('The picture could not be made'))), 'image/jpeg', 0.92); });
  }
}

// Finds the lines of text in a photo and cuts them out. No paid model is needed for this step.
// Detector: PP-OCRv6 small (PaddleOCR, Apache-2.0), run on the CPU with ONNX Runtime.
import { fileURLToPath } from 'node:url';
import './_quiet.js'; // before the runtime
import * as ort from 'onnxruntime-node';
import sharp from 'sharp';

const MODEL = fileURLToPath(new URL('./_models/pp-ocrv6-small-det.onnx', import.meta.url));
const LONG_SIDE = 1280; // of the picture that the detector sees
const THRESH = 0.2; // these three come from the inference.yml of the model
const BOX_THRESH = 0.45;
const UNCLIP = 1.4;
const MOST_PIXELS = 12_000_000; // a small file can unpack to a picture that fills the memory
const MIN_THICK = 9; // photo pixels. Thinner letters cannot be read
const STRIP = { thick: 64, zoom: 2, long: 1100 }; // photo pixels of one line for the reader. Larger ones took three times the work and read no better
const AROUND = 1500; // longest side of the part of the photo around the lines. The reader needs it to understand brush writing

let loading = null;

/** Loads the model once for each server. */
export function loadFinder() {
  loading ||= ort.InferenceSession.create(MODEL).catch((err) => { loading = null; throw err; });
  return loading;
}

function hull(points) {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => {
    const out = [];
    for (const p of list) {
      while (out.length > 1 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

/** The smallest rectangle around the points: {cx, cy, w, h, angle}, with w along the direction closest to the horizontal. */
function smallestRect(points) {
  const outline = hull(points);
  let best = null;
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length];
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const [x, y] of outline) {
      const [u, v] = [x * cos + y * sin, y * cos - x * sin];
      x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v);
    }
    const area = (x1 - x0) * (y1 - y0);
    if (best && area >= best.area) return;
    const [u, v] = [(x0 + x1) / 2, (y0 + y1) / 2];
    best = { area, angle, w: x1 - x0, h: y1 - y0, cx: u * cos - v * sin, cy: u * sin + v * cos };
  });
  let { angle, w, h } = best;
  for (; angle > Math.PI / 4; angle -= Math.PI / 2) [w, h] = [h, w];
  for (; angle < -Math.PI / 4; angle += Math.PI / 2) [w, h] = [h, w];
  return { cx: best.cx, cy: best.cy, w, h, angle };
}

/** Turns the map of the detector (how likely each pixel is text) into rectangles. */
export function textRects(map, w, h) {
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const rects = [];
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || map[start] <= THRESH) continue;
    const rows = new Map();
    let [size, top, sum] = [0, 0, 0];
    stack[top++] = start;
    seen[start] = 1;
    while (top) {
      const p = stack[--top];
      const x = p % w;
      const y = (p - x) / w;
      size += 1;
      sum += map[p];
      const row = rows.get(y);
      if (!row) rows.set(y, [x, x]);
      else if (x < row[0]) row[0] = x;
      else if (x > row[1]) row[1] = x;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) {
          const q = ny * w + nx;
          if (!seen[q] && map[q] > THRESH) { seen[q] = 1; stack[top++] = q; }
        }
      }
    }
    if (size < 12 || sum / size < BOX_THRESH) continue;
    const rect = smallestRect([...rows].flatMap(([y, [a, b]]) => [[a, y], [b + 1, y], [a, y + 1], [b + 1, y + 1]]));
    // The map marks only the core of a line. The letters reach further by this much.
    const grow = (rect.w * rect.h * UNCLIP) / (rect.w + rect.h);
    rects.push({ ...rect, w: rect.w + grow, h: rect.h + grow });
  }
  return rects;
}

/** Corners: top left, top right, bottom right, bottom left, as the line is read. */
const corners = ({ cx, cy, w, h, angle }) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
  const [x, y] = [(a * w) / 2, (b * h) / 2];
  return [cx + x * Math.cos(angle) - y * Math.sin(angle), cy + x * Math.sin(angle) + y * Math.cos(angle)];
});

const jpeg = async (image) => `data:image/jpeg;base64,${(await image.jpeg({ quality: 82 }).toBuffer()).toString('base64')}`;

/**
 * @param {Buffer} photo a JPEG
 * @returns {Promise<{width, height, lines, tooSmall, strip, around}>} `lines` are rectangles in photo pixels in reading order.
 * `strip(line)` and `around(lines)` give a JPEG data URL of one line, levelled, and of the part of the photo that holds the lines.
 */
export async function findLines(photo) {
  const [finder, { data, info }] = await Promise.all([loadFinder(), sharp(photo, { limitInputPixels: MOST_PIXELS }).rotate().removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true })]);
  const { width, height } = info;
  const raw = { raw: { width, height, channels: 3 } };
  const scale = Math.min(1, LONG_SIDE / Math.max(width, height));
  const [w, h] = [width, height].map((v) => Math.max(32, Math.round((v * scale) / 32) * 32));
  const small = await sharp(data, raw).resize(w, h, { fit: 'fill' }).raw().toBuffer();
  const input = new Float32Array(w * h * 3); // blue, green, red
  [[2, 0.485, 0.229], [1, 0.456, 0.224], [0, 0.406, 0.225]].forEach(([channel, mean, dev], plane) => {
    for (let i = 0; i < w * h; i++) input[plane * w * h + i] = (small[i * 3 + channel] / 255 - mean) / dev;
  });
  const out = await finder.run({ [finder.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, h, w]) });
  const [sx, sy] = [width / w, height / h];
  const found = textRects(out[finder.outputNames[0]].data, w, h).map((r) => ({ ...r, cx: r.cx * sx, cy: r.cy * sy, w: r.w * sx, h: r.h * sy }));
  const lines = inOrder(found.filter((r) => Math.min(r.w, r.h) >= MIN_THICK)).map((r) => ({ ...r, quad: corners(r) }));

  const strip = async (line) => {
    const zoom = Math.min(STRIP.thick / Math.min(line.w, line.h), STRIP.zoom, STRIP.long / Math.max(line.w, line.h));
    const [cols, rows] = [line.w, line.h].map((v) => Math.max(8, Math.round(v * zoom)));
    const cut = Buffer.alloc(cols * rows * 3);
    const [a, b, , d] = line.quad;
    const right = [(b[0] - a[0]) / cols, (b[1] - a[1]) / cols];
    const down = [(d[0] - a[0]) / rows, (d[1] - a[1]) / rows];
    for (let y = 0, to = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const px = Math.min(width - 1.001, Math.max(0, a[0] + right[0] * (x + 0.5) + down[0] * (y + 0.5) - 0.5));
        const py = Math.min(height - 1.001, Math.max(0, a[1] + right[1] * (x + 0.5) + down[1] * (y + 0.5) - 0.5));
        const [ix, iy] = [px | 0, py | 0];
        const [fx, fy] = [px - ix, py - iy];
        const p = (iy * width + ix) * 3;
        const q = p + width * 3;
        for (let c = 0; c < 3; c++, to++) {
          cut[to] = (data[p + c] * (1 - fx) + data[p + 3 + c] * fx) * (1 - fy) + (data[q + c] * (1 - fx) + data[q + 3 + c] * fx) * fy;
        }
      }
    }
    return jpeg(sharp(cut, { raw: { width: cols, height: rows, channels: 3 } }));
  };

  const around = (group) => {
    const range = (axis, end) => {
      const values = group.flatMap((l) => l.quad.map((p) => p[axis]));
      const from = Math.max(0, Math.floor(Math.min(...values)) - 60);
      return [from, Math.max(1, Math.min(end, Math.ceil(Math.max(...values)) + 60) - from)];
    };
    const [[left, partWidth], [top, partHeight]] = [range(0, width), range(1, height)];
    return jpeg(sharp(data, raw).extract({ left, top, width: partWidth, height: partHeight })
      .resize(AROUND, AROUND, { fit: 'inside', withoutEnlargement: true }));
  };

  return { width, height, lines, tooSmall: isTooSmall(lines, found.length), strip, around };
}

/** Lines as they are read, so that a sentence over several lines stays together. Upright columns go from right to left. */
export function inOrder(lines) {
  const upright = lines.filter((r) => r.h > r.w * 1.6).length > lines.length / 2;
  if (!upright) return columns(lines).flatMap((column) => [...column].sort((a, b) => a.cy - b.cy || a.cx - b.cx));
  return [...lines].sort((a, b) => {
    // Columns that begin at about the same height belong to one block.
    const block = (r) => r.cy - r.h / 2;
    return Math.abs(block(a) - block(b)) < Math.min(a.h, b.h) * 0.5 ? b.cx - a.cx : block(a) - block(b);
  });
}

/** Blocks of text side by side are read one after the other. A price list is not: its prices are much shorter than the names. */
function columns(lines) {
  const groups = [];
  let right = -Infinity;
  for (const line of [...lines].sort((a, b) => (a.cx - a.w / 2) - (b.cx - b.w / 2))) {
    if (line.cx - line.w / 2 > right + line.h) groups.push([]);
    groups.at(-1).push(line);
    right = Math.max(right, line.cx + line.w / 2);
  }
  const middle = (group) => group.map((l) => l.w).sort((a, b) => a - b)[group.length >> 1];
  const widest = Math.max(...groups.map(middle));
  return groups.every((group) => group.length > 2 && middle(group) > widest / 2) ? groups : [lines];
}

/** Print that is too small runs together: rectangles lie over each other, or there are far too many of them. */
export function isTooSmall(lines, found = lines.length) {
  const clear = lines.filter((l) => Math.min(l.w, l.h) >= MIN_THICK * 2).length;
  if (found > 240 || (clear < found / 3 && (found > 160 || (found > 5 && lines.length < found / 2)))) return true;
  const inside = (p, r) => {
    const [x, y] = [p[0] - r.cx, p[1] - r.cy];
    return Math.abs(x * Math.cos(r.angle) + y * Math.sin(r.angle)) < r.w * 0.4 && Math.abs(y * Math.cos(r.angle) - x * Math.sin(r.angle)) < r.h * 0.4;
  };
  const covered = lines.filter((l) => lines.some((o) => o !== l && inside([l.cx, l.cy], o)));
  return lines.length > 20 && covered.length > lines.length * 0.15;
}

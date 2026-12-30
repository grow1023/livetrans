// Pixel work for the camera text: how to take the ink of a line away so that only the new letters show. Pure functions on RGBA data. All numbers are photo pixels.

const lum = (r, g, b) => (r * 77 + g * 150 + b * 29) >> 8;

function luminance([r, g, b]) {
  const lin = (v) => ((v / 255) <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrastRatio(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/**
 * The colour of the original letters, made stronger until it is easy to read on this paper.
 * Dark letters stay dark, also in a shadow. Only when black cannot be read there do they become light.
 */
export function readableInk(ink, paper) {
  const towards = luminance(ink) <= luminance(paper) ? 0 : 255;
  for (const goal of [towards, 255 - towards]) {
    const end = contrastRatio([goal, goal, goal], paper);
    if (end < 1.8) continue;
    for (let step = 0; step <= 10; step++) {
      // The same amount is taken from each channel, so washed out red print gets a stronger red and not nearly black.
      const less = (Math.max(...ink) * step) / 10;
      const colour = ink.map((v) => Math.round(goal ? v + ((goal - v) * step) / 10 : Math.max(0, v - less)));
      if (contrastRatio(colour, paper) >= Math.min(4.5, end)) return colour;
    }
  }
  return [towards, towards, towards];
}

/**
 * Cuts a tilted rectangle out of the photo and lays it flat. `line` is {cx, cy, angle} with its middle,
 * w and h are the size of the piece. Outside of the photo its edge goes on.
 */
export function flatPiece(photo, { cx, cy, angle }, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  for (let y = 0, to = 0; y < h; y++) {
    const v = y + 0.5 - h / 2;
    for (let x = 0; x < w; x++, to += 4) {
      const u = x + 0.5 - w / 2;
      const px = Math.min(photo.width - 1, Math.max(0, Math.floor(cx + u * cos - v * sin)));
      const py = Math.min(photo.height - 1, Math.max(0, Math.floor(cy + u * sin + v * cos)));
      const from = (py * photo.width + px) * 4;
      out[to] = photo.data[from]; out[to + 1] = photo.data[from + 1]; out[to + 2] = photo.data[from + 2]; out[to + 3] = 255;
    }
  }
  return out;
}

/** Wider than a stroke, also in a large heading, and small enough to follow the edge of a shadow. */
const cellFor = (size) => Math.min(80, Math.max(6, Math.round(size)));

function middle(values) {
  const order = [...values].sort((a, b) => a - b);
  return order[order.length >> 1];
}

/** Brightness of the four sides of a box, each in rows of pixels from `start` to `end`. Negative rows are inside of it. */
function sidesOf(rgba, w, h, { x0, y0, x1, y1 }, start, end) {
  const [top, bottom, left, right] = [[], [], [], []];
  const look = (side, x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = (y * w + x) * 4;
    side.push(lum(rgba[i], rgba[i + 1], rgba[i + 2]));
  };
  const skip = Math.max(1, Math.round((x1 - x0 + y1 - y0) / 200));
  for (let d = start; d < end; d++) {
    for (let x = x0; x < x1; x += skip) { look(top, x, y0 - 1 - d); look(bottom, x, y1 + d); }
    for (let y = y0; y < y1; y += skip) { look(left, x0 - 1 - d, y); look(right, x1 + d, y); }
  }
  return [top, bottom, left, right];
}

/** The brightness that at least `most` of the sides share, or null. */
function shared(sides, most) {
  const order = sides.filter((side) => side.length).map(middle).sort((a, b) => a - b);
  for (let from = 0; from + most <= order.length; from++) if (order[from + most - 1] - order[from] <= 40) return order[from + (most >> 1)];
  return null;
}

/**
 * Whether light letters stand on dark paper. null when that is not clear.
 * Letters fill the smaller part of their box. When that is not clear, the colour at the edge of the box decides, but only
 * when it is surely one of the two: a line can stand on a coloured stripe or beside the reflection of a lamp.
 */
function hasLightInk(rgba, w, h, inner, lineHeight) {
  const values = new Uint32Array(256);
  let n = 0;
  for (let y = inner.y0; y < inner.y1; y += 2) {
    for (let x = inner.x0; x < inner.x1; x += 2, n++) values[lum(rgba[(y * w + x) * 4], rgba[(y * w + x) * 4 + 1], rgba[(y * w + x) * 4 + 2])] += 1;
  }
  const count = (below) => values.subarray(0, below).reduce((sum, v) => sum + v, 0);
  const [dark, light] = [0.08, 0.92].map((part) => {
    let seen = 0;
    return values.findIndex((v) => { seen += v; return seen > n * part; });
  });
  const share = count(Math.ceil((dark + light) / 2)) / n;
  // A panel can be hardly larger than its letters, and then a frame of another colour begins right at the box.
  // One or two sides may lie on such a frame. So the sides vote, those inside of the box first.
  const outer = sidesOf(rgba, w, h, inner, 0, 3);
  const rim = sidesOf(rgba, w, h, inner, -Math.max(4, Math.round(lineHeight * 0.2)), 0);
  const [rimAll, outerAll] = [shared(rim, 4), shared(outer, 4)];
  const long = inner.y1 - inner.y0 > (inner.x1 - inner.x0) * 1.6 ? outer.slice(2) : outer.slice(0, 2);
  const edge = rimAll ?? shared(outer, 3) ?? shared(rim, 3) ?? middle(long.flat());
  const [toDark, toLight] = [Math.abs(dark - edge), Math.abs(light - edge)];
  const isClear = Math.min(toDark, toLight) < Math.max(toDark, toLight) * 0.4;
  // Very heavy letters fill more than half of their box. Then all four sides must agree.
  const isSure = isClear && outerAll !== null && (rimAll === null || Math.abs(rimAll - outerAll) <= 40);
  if (!isSure && (share < 0.32 || share > 0.7)) return share > 0.7;
  return isClear ? toDark < toLight : null;
}

/**
 * The paper without the ink, also when the light is uneven: in each cell the paper is the bright end of the values,
 * or the dark end for light letters on a dark sign. `distance` says how far each pixel is from its paper.
 * Only the `inner` part is looked at, because a small sign is surrounded by other colours. Outside, its edge goes on.
 */
function paperField(rgba, w, h, cell, inner, isLight) {
  const [iw, ih] = [inner.x1 - inner.x0, inner.y1 - inner.y0];
  const [cols, rows] = [Math.max(1, Math.ceil(iw / cell)), Math.max(1, Math.ceil(ih / cell))];
  const BINS = 64;
  const step = cell >= 40 ? 4 : cell >= 14 ? 2 : 1;
  const samples = [];
  let lean = 0; // letters fill less than half of a cell, so the longer tail of its values is the ink
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const count = new Float32Array(BINS);
      const sums = new Float32Array(BINS * 3);
      let n = 0;
      for (let y = inner.y0 + Math.max(0, Math.floor((cy - 0.5) * cell)); y < inner.y0 + Math.min(ih, (cy + 1.5) * cell); y += step) {
        for (let x = inner.x0 + Math.max(0, Math.floor((cx - 0.5) * cell)); x < inner.x0 + Math.min(iw, (cx + 1.5) * cell); x += step) {
          const i = (y * w + x) * 4;
          const bin = lum(rgba[i], rgba[i + 1], rgba[i + 2]) >> 2;
          count[bin] += 1;
          sums[bin * 3] += rgba[i];
          sums[bin * 3 + 1] += rgba[i + 1];
          sums[bin * 3 + 2] += rgba[i + 2];
          n += 1;
        }
      }
      const at = (share) => {
        let seen = 0;
        for (let b = 0; b < BINS; b++) {
          seen += count[b];
          if (seen > n * share) return b;
        }
        return BINS - 1;
      };
      lean += (at(0.96) - at(0.5)) - (at(0.5) - at(0.04));
      samples.push({ count, sums, n });
    }
  }
  const lightInk = isLight ?? lean > 0;
  const cells = samples.map(({ count, sums, n }) => {
    // The middle of the paper end: not the single brightest grain, and not the edge of a letter.
    const [from, to] = (lightInk ? [0.08, 0.34] : [0.66, 0.92]).map((v) => v * n);
    const sum = [0, 0, 0];
    let weight = 0;
    let seen = 0;
    for (let b = 0; b < BINS; b++) {
      const take = Math.min(seen + count[b], to) - Math.max(seen, from);
      seen += count[b];
      if (take <= 0) continue;
      weight += take;
      for (let c = 0; c < 3; c++) sum[c] += (sums[b * 3 + c] / count[b]) * take;
    }
    return sum.map((v) => v / Math.max(1e-6, weight));
  });
  const paper = new Float32Array(w * h * 3);
  const distance = new Float32Array(w * h);
  const paint = (from) => {
    // One row of cells is blended down first, then along the row. This runs for every pixel, so it stays plain.
    const row = new Float32Array(cols * 3);
    const flatCells = Float32Array.from(from.flat());
    for (let y = 0; y < h; y++) {
      const gy = Math.min(rows - 1, Math.max(0, (y - inner.y0) / cell - 0.5));
      const r0 = Math.floor(gy) * cols * 3;
      const r1 = Math.min(rows - 1, Math.floor(gy) + 1) * cols * 3;
      const fy = gy - Math.floor(gy);
      for (let k = 0; k < cols * 3; k++) row[k] = flatCells[r0 + k] * (1 - fy) + flatCells[r1 + k] * fy;
      for (let x = 0; x < w; x++) {
        const gx = Math.min(cols - 1, Math.max(0, (x - inner.x0) / cell - 0.5));
        const c0 = gx | 0;
        const a = c0 * 3;
        const b = Math.min(cols - 1, c0 + 1) * 3;
        const fx = gx - c0;
        const p = y * w + x;
        const red = row[a] + (row[b] - row[a]) * fx;
        const green = row[a + 1] + (row[b + 1] - row[a + 1]) * fx;
        const blue = row[a + 2] + (row[b + 2] - row[a + 2]) * fx;
        paper[p * 3] = red;
        paper[p * 3 + 1] = green;
        paper[p * 3 + 2] = blue;
        distance[p] = Math.abs(rgba[p * 4] - red) + Math.abs(rgba[p * 4 + 1] - green) + Math.abs(rgba[p * 4 + 2] - blue);
      }
    }
  };
  paint(cells);
  const spread = new Uint32Array(766);
  for (let y = inner.y0; y < inner.y1; y++) for (let x = inner.x0; x < inner.x1; x++) spread[Math.min(765, distance[y * w + x] | 0)] += 1;
  const strong = strongest(spread, iw * ih);
  const limit = Math.max(36, strong * 0.3);

  // Second look: now the ink is known, so the paper is the mean of what is left. Dense letters leave no stain this way.
  // A cell that lies inside of a very thick stroke is nearer to the ink than to the paper. It counts for nothing.
  const main = cells.reduce((sum, v) => sum.map((a, c) => a + v[c] / cells.length), [0, 0, 0]);
  const ink = [0, 0, 0, 0];
  for (let y = inner.y0; y < inner.y1; y += 2) {
    for (let x = inner.x0; x < inner.x1; x += 2) {
      const p = y * w + x;
      if (distance[p] <= strong * 0.75) continue;
      for (let c = 0; c < 3; c++) ink[c] += rgba[p * 4 + c];
      ink[3] += 1;
    }
  }
  const apart = (v, o) => Math.abs(v[0] - o[0]) + Math.abs(v[1] - o[1]) + Math.abs(v[2] - o[2]);
  const isInk = (v) => ink[3] > 0 && apart(v, ink.slice(0, 3).map((sum) => sum / ink[3])) < apart(v, main);
  const clean = Array.from({ length: cols * rows }, (_, k) => {
    const [cx, cy] = [k % cols, Math.floor(k / cols)];
    const sum = [0, 0, 0];
    let [n, all] = [0, 0];
    for (let y = inner.y0 + Math.max(0, Math.floor((cy - 0.5) * cell)); y < inner.y0 + Math.min(ih, (cy + 1.5) * cell); y += step) {
      for (let x = inner.x0 + Math.max(0, Math.floor((cx - 0.5) * cell)); x < inner.x0 + Math.min(iw, (cx + 1.5) * cell); x += step) {
        const p = y * w + x;
        all += 1;
        if (distance[p] > Math.min(30, Math.max(20, limit * 0.25))) continue; // the soft edge of a stroke is ink too
        n += 1;
        for (let c = 0; c < 3; c++) sum[c] += rgba[p * 4 + c];
      }
    }
    const value = n > all * 0.1 ? sum.map((v) => v / n) : null;
    return value && !isInk(value) ? value : null;
  });
  if (clean.some(Boolean)) {
    const nearest = (k) => {
      let best = null;
      let far = Infinity;
      clean.forEach((value, o) => {
        const d = Math.hypot((o % cols) - (k % cols), Math.floor(o / cols) - Math.floor(k / cols));
        if (value && d < far) [best, far] = [value, d];
      });
      return best;
    };
    paint(clean.map((value, k) => value || nearest(k)));
  }
  return { paper, distance, limit, lightInk };
}

/** Every pixel within `r` of the mask (0 or 1), then a soft edge. The sums move along, so a large sign costs no more per pixel. */
function growAndSoften(mask, w, h, r, soft) {
  const pass = (src, step, count, lines, lineStep, reach, mean) => {
    const out = new Float32Array(src.length);
    const all = 2 * reach + 1;
    for (let l = 0; l < lines; l++) {
      const start = l * lineStep;
      let sum = 0;
      for (let i = 0; i < Math.min(reach, count); i++) sum += src[start + i * step];
      for (let i = 0; i < count; i++) {
        if (i + reach < count) sum += src[start + (i + reach) * step];
        if (i > reach) sum -= src[start + (i - reach - 1) * step];
        out[start + i * step] = mean ? sum / all : sum > 0 ? 1 : 0;
      }
    }
    return out;
  };
  let m = pass(mask, 1, w, h, w, r, false);
  m = pass(m, w, h, w, 1, r, false);
  m = pass(m, 1, w, h, w, soft, true);
  return pass(m, w, h, w, 1, soft, true);
}

/** The distance that only a few of the pixels pass: the core of the strokes. */
function strongest(spread, all) {
  let strong = 765;
  for (let above = 0; strong > 0; strong--) {
    above += spread[strong];
    if (above > all * 0.03) break;
  }
  return strong;
}

/** All pixels beyond `cut` that hang together with `start`, marked with `id` in `label`. With the size of the box around them. */
function connected(distance, cut, w, h, label, start, id) {
  const part = [start];
  label[start] = id;
  let [x0, x1, y0, y1] = [w, 0, h, 0];
  for (let i = 0; i < part.length; i++) {
    const x = part[i] % w;
    const y = (part[i] - x) / w;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++) {
      for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) {
        const q = ny * w + nx;
        if (label[q] || distance[q] <= cut) continue;
        label[q] = id;
        part.push(q);
      }
    }
  }
  return { part, wide: x1 - x0 + 1, high: y1 - y0 + 1 };
}

/**
 * Marks what is neither paper nor letters: the lines of a table, frames, underlines and the ground beside the paper.
 * All of them go on outside of the piece. A letter can touch them, so only what lies near the edge is marked.
 */
function findSurround(distance, cut, w, h, inner, lineHeight) {
  const marks = new Uint8Array(w * h);
  const label = new Int32Array(w * h);
  const long = lineHeight * 1.2; // a letter that is cut off by the edge touches it with less
  const thin = Math.max(2.5, lineHeight * 0.12);
  const band = Math.round(lineHeight * 0.2);
  // First pixel, step along the side, step inwards, length and depth of each side.
  const sides = [[0, 1, w, w, h], [(h - 1) * w, 1, -w, w, h], [0, w, 1, h, w], [w - 1, w, -1, h, w]];
  let id = 0;
  const markGround = () => {
    for (const [start, along, inwards, length, most] of sides) {
      const depths = Array.from({ length }, (_, i) => {
        let deep = 0;
        while (deep < most && label[start + i * along + deep * inwards] === id) deep += 1;
        return deep;
      });
      const found = depths.flatMap((deep, i) => (deep ? [i] : []));
      if (found.length < Math.max(long, (found.at(-1) - found[0]) * 0.8)) continue;
      // A straight edge, which may be tilted. Following each letter that touches it would leave a ragged one.
      const half = found.length >> 1;
      const [a, b] = [found.slice(0, half), found.slice(half)].map((part) => part.map((i) => depths[i]).sort((x, y) => x - y)[part.length >> 2]);
      if (Math.max(a, b) > most * 0.45) continue;
      for (let i = found[0]; i <= found.at(-1); i++) {
        const deep = a + (b - a) * ((i - found[0]) / (found.at(-1) - found[0]) * 2 - 0.5);
        for (let k = 0; k < deep && k < most; k++) marks[start + i * along + k * inwards] = 1;
      }
    }
  };
  for (const [start, along, , length] of sides) {
    for (let i = 0; i < length; i++) {
      const p = start + i * along;
      if (label[p] || distance[p] <= cut) continue;
      const { part, wide, high } = connected(distance, cut, w, h, label, p, ++id);
      if (Math.max(wide, high) < long) continue;
      markGround();
      if (part.length > thin * 2 * (wide + high)) continue; // a frame has two lines in each direction
      const isWhole = (high >= h - 1 && wide < thin * 2 + h * 0.05) || (wide >= w - 1 && high < thin * 2 + w * 0.05);
      // Digits of a hand can hang together too, but they do not run along a side of the box.
      const alongEnds = high >= Math.min(h * 0.8, lineHeight * 3);
      const alongRows = wide >= Math.min(w * 0.8, lineHeight * 3);
      for (const q of part) {
        const x = q % w;
        const y = (q - x) / w;
        const atEnd = alongEnds && Math.min(x - inner.x0, inner.x1 - 1 - x) <= band;
        if (isWhole || atEnd || (alongRows && Math.min(y - inner.y0, inner.y1 - 1 - y) <= band)) marks[q] = 1;
      }
    }
  }
  return marks;
}

/** How far the lines around the text reach into the box at both ends of a flat line, or above and below a column. */
function intrusion(marks, w, h, inner, lineHeight, upright) {
  const across = upright ? w : h;
  const [first, last] = upright ? [inner.y0, inner.y1] : [inner.x0, inner.x1];
  const reach = Math.round(Math.min((last - first) * 0.25, lineHeight * 0.6));
  const deepest = (at) => {
    const depths = [];
    for (let i = 0; i < across; i++) {
      let deep = 0;
      for (let k = 0; k < reach; k++) {
        if (marks[upright ? at(k) * w + i : i * w + at(k)]) deep = k + 1;
        else if (deep) break;
      }
      if (deep && deep < reach) depths.push(deep); // one that goes on is a line beside the text
    }
    return depths.length > across * 0.6 ? depths.sort((a, b) => a - b)[Math.floor(depths.length * 0.8)] : 0;
  };
  return [deepest((k) => first + k), deepest((k) => last - 1 - k)];
}

/** Size of the letters themselves: their height, and the thickness of a stroke as a share of it. 0 when there is too little ink. */
function measureInk(isInk, w, { x0, x1, y0, y1 }, lineHeight) {
  const heights = [];
  const slice = Math.max(4, Math.round(lineHeight));
  const gap = Math.max(2, lineHeight * 0.1);
  let [area, outline] = [0, 0];
  for (let from = x0; from < x1; from += slice) {
    let groups = []; // of rows with ink, one below the other
    for (let y = y0; y < y1; y++) {
      let row = 0;
      for (let p = y * w + from; p < y * w + Math.min(x1, from + slice); p++) {
        if (!isInk[p]) continue;
        row += 1;
        outline += 4 - isInk[p - 1] - isInk[p + 1] - isInk[p - w] - isInk[p + w];
      }
      if (!row) continue;
      const last = groups.at(-1);
      if (last && y - last.bottom <= gap) Object.assign(last, { bottom: y, ink: last.ink + row });
      else groups.push({ top: y, bottom: y, ink: row });
      area += row;
    }
    if (!groups.length) continue;
    // The strongest group is the letter, the others belong to the lines above and below. Only a flat bar is a part: 三 has three.
    const main = groups.reduce((most, group) => (group.ink > most.ink ? group : most));
    const isBar = (group) => group.bottom - group.top < lineHeight * 0.3 && group.top > y0 && group.bottom < y1 - 1;
    groups = isBar(main) ? groups.filter(isBar) : [main];
    heights.push(groups.at(-1).bottom - groups[0].top + 1);
  }
  heights.sort((a, b) => a - b);
  // Not the middle one: small kana and a dash are lower than the letters.
  return { height: heights.length < 3 ? 0 : heights[Math.floor(heights.length * 0.8)], stroke: outline ? (2 * area) / outline / lineHeight : 0 };
}

/**
 * Takes the ink away. `cover` is a picture that is transparent everywhere but on the strokes, where it shows the paper.
 * `box` is the place of the text {left, right, top, bottom} in the patch. Rows outside belong to the neighbours.
 * Left and right of it the eraser goes on for a cut off stroke, as long as the same paper goes on.
 * `ends` is how much of the box a frame takes at the start and at the end of the text.
 * `inkOf(from, to)` is the colour of the ink in a part of the box, for a price in a colour of its own.
 */
export function eraseInk(rgba, w, h, box, lineHeight = box.bottom - box.top, upright = false) {
  const clamp = (v, max) => Math.min(max, Math.max(0, Math.round(v)));
  const inner = { x0: clamp(box.left, w - 1), x1: clamp(box.right, w), y0: clamp(box.top - 1, h - 1), y1: clamp(box.bottom + 1, h) };
  const isLight = hasLightInk(rgba, w, h, inner, lineHeight);
  const { paper, distance, limit, lightInk } = paperField(rgba, w, h, cellFor(lineHeight * 0.6), inner, isLight);
  const cut = cutFor(distance, w, inner, limit * 0.7);
  const around = findSurround(distance, cut, w, h, inner, lineHeight);
  const spread = new Uint32Array(766);
  let all = 0;
  for (let y = inner.y0; y < inner.y1; y++) {
    for (let x = inner.x0; x < inner.x1; x++) if (!around[y * w + x]) { spread[Math.min(765, distance[y * w + x] | 0)] += 1; all += 1; }
  }
  const strong = strongest(spread, all);
  const samePaper = (x) => {
    let far = 0;
    for (let y = inner.y0; y < inner.y1; y++) if (distance[y * w + x] > cut) far += 1;
    return far < (inner.y1 - inner.y0) * 0.6;
  };
  let [from, to] = [inner.x0, inner.x1];
  while (from > 0 && samePaper(from - 1)) from -= 1;
  while (to < w && samePaper(to)) to += 1;
  const mask = new Float32Array(w * h);
  const core = new Uint8Array(w * h); // without the soft edge of the strokes
  const ink = new Float64Array(w * 4);
  const near = [0, 0, 0, 0];
  for (let y = inner.y0; y < inner.y1; y++) {
    for (let x = from; x < to; x++) {
      const p = y * w + x;
      if (around[p]) continue;
      for (let c = 0; c < 3; c++) near[c] += paper[p * 3 + c];
      near[3] += 1;
      if (distance[p] > cut) mask[p] = 1;
      const lighter = rgba[p * 4] + rgba[p * 4 + 1] + rgba[p * 4 + 2] > paper[p * 3] + paper[p * 3 + 1] + paper[p * 3 + 2];
      if (lighter !== lightInk) continue;
      if (distance[p] > strong * 0.5 && x > 0 && x < w - 1 && y > 0 && y < h - 1) core[p] = 1;
      if (distance[p] <= strong * 0.75) continue;
      for (let c = 0; c < 3; c++) ink[x * 4 + c] += rgba[p * 4 + c];
      ink[x * 4 + 3] += 1;
    }
  }
  const mean = (sum, other) => (sum[3] ? sum.slice(0, 3).map((v) => Math.round(v / sum[3])) : other);
  const inkOf = (x0, x1) => {
    const sum = [0, 0, 0, 0];
    for (let i = Math.max(0, Math.round(x0)) * 4; i < Math.min(w, Math.round(x1)) * 4; i++) sum[i & 3] += ink[i];
    return mean(sum, null);
  };
  const cover = paintOver(paper, growAndSoften(mask, w, h, Math.max(2, Math.round(lineHeight * 0.09)), 1), around, w, h, from, to);
  return { cover, paper: mean(near, [255, 255, 255]), ink: inkOf(0, w) || [0, 0, 0], inkOf, ends: intrusion(around, w, h, inner, lineHeight, upright), ...measureInk(core, w, { ...inner, x0: from, x1: to }, lineHeight) };
}

/**
 * How far from the paper the ink begins. Beside the reflection of a lamp the paper itself is that far away
 * and the whole box would be painted over, so there only what is clearly ink counts.
 */
function cutFor(distance, w, { x0, y0, x1, y1 }, usual) {
  const all = (x1 - x0) * (y1 - y0);
  let cut = usual;
  for (; cut < usual * 2.8; cut *= 1.15) {
    let covered = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (distance[y * w + x] > cut) covered += 1;
    if (covered < all * (cut === usual ? 0.7 : 0.5)) break;
  }
  return cut;
}

/** The paper where the grown mask is, but never on what surrounds the text. */
function paintOver(paper, grown, around, w, h, from, to) {
  const cover = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = from; x < to; x++) {
      const p = y * w + x;
      if (!grown[p] || around[p]) continue;
      for (let c = 0; c < 3; c++) cover[p * 4 + c] = paper[p * 3 + c];
      const isBeside = (x > 0 && around[p - 1]) || (x < w - 1 && around[p + 1]) || (y > 0 && around[p - w]) || (y < h - 1 && around[p + w]);
      cover[p * 4 + 3] = isBeside ? 0 : grown[p] * 255;
    }
  }
  return cover;
}

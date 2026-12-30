import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import { PhotoPage, evenLetters, fitLine, inTwo, lineFrom, roomAround } from '../src/photo-page.js';
import { eraseInk, readableInk } from '../src/photo-text.js';

const WHITE = [240, 236, 228];
const DARK = [24, 22, 20];
const RED = [180, 20, 24];

/** A picture whose colour at each pixel is given by `at`. */
function picture(width, height, at) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set([...at(x, y), 255], (y * width + x) * 4);
  return { data, width, height };
}

/** The colour of a pixel after the cover is laid over the picture. */
const after = ({ data, width }, cover, x, y) => {
  const i = (y * width + x) * 4;
  const a = cover[i + 3] / 255;
  return [0, 1, 2].map((c) => data[i + c] * (1 - a) + cover[i + c] * a);
};
const apart = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

describe('Phase 12: the letters go, the paper stays', () => {
  it('erases very heavy letters of any size, also when they fill more than half of the box', () => {
    for (const size of [40, 160, 240]) {
      const [w, h, pad] = [size * 2 + 40, size + 40, 20];
      const inLetters = (x, y) => x >= pad + 4 && x < w - pad - 4 && y >= pad + 4 && y < h - pad - 4 && (x - pad) % (size / 2) < size * 0.4 && (y - pad) % (size / 3) < size * 0.28;
      const photo = picture(w, h, (x, y) => (inLetters(x, y) ? RED : WHITE));
      const { cover, paper, ink } = eraseInk(photo.data, w, h, { left: pad, right: w - pad, top: pad, bottom: h - pad }, size * 0.8);
      expect(apart(paper, WHITE)).toBeLessThan(15);
      expect(apart(ink, RED)).toBeLessThan(15);
      let left = 0;
      for (let y = 0; y < h; y += 3) for (let x = 0; x < w; x += 3) if (apart(after(photo, cover, x, y), WHITE) > 60) left += 1;
      expect(left).toBe(0);
    }
  });

  it('keeps a black panel black, also when its white frame begins right at the box', () => {
    for (const margin of [1, 2, 5, 12]) {
      const [w, h] = [200, 80];
      const inPanel = (x, y) => x >= 20 - margin && x < 180 + margin && y >= 16 - margin && y < 64 + margin;
      const inLetters = (x, y) => x > 26 && x < 174 && y > 22 && y < 58 && x % 24 < 9;
      const photo = picture(w, h, (x, y) => (inLetters(x, y) ? WHITE : inPanel(x, y) ? DARK : WHITE));
      const { paper, ink } = eraseInk(photo.data, w, h, { left: 20, right: 180, top: 16, bottom: 64 }, 36);
      expect(Math.max(...paper)).toBeLessThan(60);
      expect(Math.min(...ink)).toBeGreaterThan(180);
    }
  });

  it('leaves the lines of a table and an underline, but not the letters between them', () => {
    const [w, h] = [180, 50];
    const isRule = (x, y) => y === 9 || y === 10 || y === 40 || y === 41 || x === 12 || x === 13;
    const isInk = (x, y) => x > 30 && x < 150 && y > 16 && y < 34 && x % 10 < 3;
    const photo = picture(w, h, (x, y) => (isRule(x, y) || isInk(x, y) ? DARK : WHITE));
    const { cover } = eraseInk(photo.data, w, h, { left: 6, right: 174, top: 6, bottom: 44 }, 28);
    for (let x = 0; x < w; x += 7) expect(apart(after(photo, cover, x, 9), DARK)).toBeLessThan(20);
    for (let y = 0; y < h; y += 5) expect(apart(after(photo, cover, 12, y), DARK)).toBeLessThan(20);
    for (let x = 31; x < 150; x++) expect(apart(after(photo, cover, x, 25), WHITE)).toBeLessThan(20);
  });

  it('puts all letters of a line on one ground when a black badge stands beside them', () => {
    const [w, h] = [420, 60];
    const inBadge = (x, y) => x > 8 && x < 150 && y > 8 && y < 52;
    const isInk = (x, y) => x > 16 && x < 400 && y > 16 && y < 44 && x % 12 < 4;
    const photo = picture(w, h, (x, y) => (inBadge(x, y) !== isInk(x, y) ? DARK : WHITE));
    const { cover } = eraseInk(photo.data, w, h, { left: 8, right: 412, top: 8, bottom: 52 }, 34);
    for (let x = 14; x < 400; x += 4) expect(apart(after(photo, cover, x, 30), WHITE)).toBeLessThan(60);
  });

  it('does not paint a bright plate beside the reflection of a lamp', () => {
    const [w, h] = [140, 60];
    const lit = (x, y) => Math.min(250, 170 + Math.max(0, 90 - Math.hypot(x - 130, y - 60)) * 0.9 + ((x * 7 + y * 13) % 9));
    const isInk = (x, y) => x > 14 && x < 100 && y > 18 && y < 42 && x % 12 < 3;
    const photo = picture(w, h, (x, y) => (isInk(x, y) ? [lit(x, y) - 20, lit(x, y) - 75, lit(x, y) - 70] : [lit(x, y), lit(x, y), lit(x, y)]));
    const { cover } = eraseInk(photo.data, w, h, { left: 8, right: 132, top: 8, bottom: 52 }, 34);
    for (let y = 10; y < 50; y += 4) for (let x = 16; x < 130; x += 3) if (!isInk(x, y)) expect(apart(after(photo, cover, x, y), Array(3).fill(lit(x, y)))).toBeLessThan(66);
  });

  it('knows bold strokes whatever the script, and the height of the letters in a high box', () => {
    // Many thin strokes hold more ink than a few thick ones.
    const strokes = (every, thick) => {
      const photo = picture(300, 80, (x, y) => (x > 12 && x < 288 && y > 22 && y < 58 && x % every < thick ? DARK : WHITE));
      return eraseInk(photo.data, 300, 80, { left: 8, right: 292, top: 8, bottom: 72 }, 48);
    };
    expect(strokes(8, 2).stroke).toBeLessThan(strokes(30, 6).stroke);
    expect(strokes(30, 6).height).toBeGreaterThan(32);
    expect(strokes(30, 6).height).toBeLessThan(40);
  });

  it('takes the bars of 二 and 三 for one letter, not each for a tiny one', () => {
    const isBar = (x, y) => x % 40 > 4 && x % 40 < 36 && [22, 38, 54].some((top) => y >= top && y < top + 5);
    const photo = picture(240, 80, (x, y) => (x > 12 && x < 228 && isBar(x, y) ? DARK : WHITE));
    const { height } = eraseInk(photo.data, 240, 80, { left: 8, right: 232, top: 8, bottom: 72 }, 48);
    expect(height).toBeGreaterThan(32);
    expect(height).toBeLessThan(40);
  });

  it('keeps red print red when it is made darker', () => {
    const [r, g, b] = readableInk([125, 96, 91], [168, 160, 153]);
    expect(r - (g + b) / 2).toBeGreaterThanOrEqual(30);
  });
});

describe('Phase 12: every line has its own place', () => {
  const box = (left, top, right, bottom) => lineFrom([[left, top], [right, top], [right, bottom], [left, bottom]], 1, 1, '두 글자');
  const span = (line, others, natural, align) => {
    const { x, size, squeeze } = fitLine({ size: 30, natural, line, room: roomAround(line, others, 1000), align });
    return [line.cx + x, line.cx + x + natural * size * squeeze];
  };

  it('a name and the price beside it never meet, with a gap and with boxes that overlap', () => {
    for (const start of [300, 262, 243]) {
      const [name, price] = [box(50, 0, 250, 40), box(start, 0, start + 110, 40)];
      const wide = [box(20, 60, 700, 100)]; // lets both grow
      expect(span(name, [name, price, ...wide], 14, 'left')[1]).toBeLessThanOrEqual(span(price, [name, price, ...wide], 8, 'right')[0]);
    }
  });

  it('sees the near end of a tilted neighbour', () => {
    const tilted = (cx, cy, angle) => ({ cx, cy, w: 500, h: 36, angle, upright: false });
    const [a, b] = [tilted(300, 300, 0.09), tilted(820, 300, -0.1)];
    expect(roomAround(a, [a, b], 2000).right).toBeLessThan(20);
  });

  it('never lets one of many similar lines jump to another size', () => {
    const sizes = evenLetters([28, 29, 30, 31, 33, 34, 35, 36, 37, 38, 40, 41, 43, 45, 46].map((thick) => ({ thick, heavy: false }))).map((l) => l.size);
    for (let i = 1; i < sizes.length; i++) {
      expect(sizes[i]).toBeGreaterThanOrEqual(sizes[i - 1]);
      expect(sizes[i] / sizes[i - 1]).toBeLessThan(1.09);
    }
  });

  it('breaks a text at the space nearest to its middle', () => {
    expect(inTwo('와사비 있음')).toEqual(['와사비', '있음']);
    expect(inTwo('와사비')).toBeNull();
  });
});

describe('Phase 12: what is drawn', () => {
  /** A canvas that notes where each text is drawn. A letter is as wide as its height, a Latin sign half of it. */
  function canvas(photo) {
    let m = { x: 0, y: 0, turn: 0, sx: 1 };
    const kept = [];
    const c = { width: photo?.width || 0, height: photo?.height || 0, texts: [], cleared: [] };
    const size = () => Number(/([\d.]+)px/.exec(ctx.font)?.[1] || 0);
    const move = (x, y) => ({ ...m, x: m.x + x * m.sx * Math.cos(m.turn) - y * Math.sin(m.turn), y: m.y + x * m.sx * Math.sin(m.turn) + y * Math.cos(m.turn) });
    const ctx = {
      font: '',
      fillStyle: '',
      getImageData: () => photo,
      putImageData() {}, drawImage() {}, beginPath() {}, closePath() {}, rect() {}, moveTo() {}, lineTo() {}, clip() {},
      clearRect: (x, y, w, h) => c.cleared.push([m.x + x, m.y + y, w, h]),
      save: () => kept.push(m),
      restore: () => { m = kept.pop(); },
      translate: (x, y) => { m = move(x, y); },
      rotate: (turn) => { m = { ...m, turn: m.turn + turn }; },
      scale: (sx) => { m = { ...m, sx: m.sx * sx }; },
      measureText: (text) => ({ width: [...text].reduce((sum, sign) => sum + (/[\x20-\x7f]/.test(sign) ? 0.5 : 1), 0) * size() }),
      fillText: (text, x, y) => {
        const at = move(x, y);
        c.texts.push({ text, x: at.x, y: at.y, turn: m.turn, size: size(), end: at.x + ctx.measureText(text).width * m.sx, color: ctx.fillStyle });
      },
    };
    c.getContext = () => ctx;
    return c;
  }
  beforeEach(() => {
    vi.stubGlobal('ImageData', class { constructor(data) { this.data = data; } });
    vi.stubGlobal('document', { createElement: () => canvas() });
  });
  afterEach(() => vi.unstubAllGlobals());

  const quad = ([left, top, right, bottom], w, h) => [[left / w, top / h], [right / w, top / h], [right / w, bottom / h], [left / w, bottom / h]];
  /** Draws `lines` of {box, text, price} on a photo. Boxes without a text are places that are not translated. */
  function draw(photo, lines) {
    const { width, height } = photo;
    const page = new PhotoPage(canvas(photo));
    page.setPlaces(lines.map((l) => quad(l.box, width, height)));
    for (const l of lines) if (l.text) page.add({ ...l, quad: quad(l.box, width, height) });
    page.draw();
    return page;
  }
  const strokes = (boxes, colour = () => DARK, paper = () => WHITE) => (x, y) => (boxes.some(([l, t, r, b]) => x > l + 5 && x < r - 5 && y > t + 6 && y < b - 6 && (x + (y >> 3)) % 11 < 3) ? colour(x) : paper(x, y));

  it('a long price does not leave the paper', () => {
    const [price, line] = [[60, 40, 150, 80], [40, 120, 380, 160]];
    const photo = picture(400, 200, strokes([price, line], () => DARK, (x) => (x < 48 ? DARK : WHITE)));
    const page = draw(photo, [{ box: price, text: '1,211,900원', price: true }, { box: line, text: '긴 줄' }]);
    const drawn = page.view.texts.find((t) => t.text === '1,211,900원');
    expect(drawn.x).toBeGreaterThanOrEqual(48);
  });

  it('a red price after a black name stays red', () => {
    const box = [20, 40, 380, 80];
    const photo = picture(400, 120, strokes([box], (x) => (x > 280 ? RED : DARK)));
    const { texts } = draw(photo, [{ box, text: '튀김덮밥 8,910원' }]).view;
    expect(texts.map((t) => t.text)).toEqual(['튀김덮밥', ' 8,910원']);
    const [name, price] = texts.map((t) => t.color.match(/\d+/g).map(Number));
    expect(name[0]).toBeLessThan(60);
    expect(price[0] - price[1]).toBeGreaterThan(80);
  });

  it('a column uses the free paper below it, and its brackets lie on their side', () => {
    const [column, other] = [[60, 100, 90, 220], [200, 20, 230, 480]];
    const photo = picture(300, 500, strokes([column, other]));
    const { texts } = draw(photo, [{ box: column, text: '사백엔 (3,720원)' }, { box: other, text: '맥주' }]).view;
    const own = texts.filter((t) => t.x < 150);
    expect(own.at(-1).y).toBeGreaterThan(222);
    expect(own.at(-1).y).toBeLessThan(290);
    for (const t of own) expect(t.turn).toBeCloseTo('()'.includes(t.text) ? Math.PI / 2 : 0, 5);
  });

  it('a script that cannot be stacked lies on its side as one text', () => {
    const column = [60, 40, 100, 280];
    const { texts } = draw(picture(200, 320, strokes([column])), [{ box: column, text: 'ห้องน้ำ' }]).view;
    expect(texts).toHaveLength(1);
    expect(texts[0].turn).toBeCloseTo(Math.PI / 2, 5);
  });

  it('a long text in a small cell gets two rows, but not over the line below it', () => {
    const [cell, head] = [[60, 60, 104, 100], [60, 160, 300, 200]];
    const lines = [{ box: cell, text: '와사비가 있음' }, { box: head, text: '메뉴' }];
    // The paper ends at the cell.
    const paper = (x, y) => (y < 120 && (x < 58 || x > 106) ? DARK : WHITE);
    const rows = (more) => {
      const boxes = [cell, head, ...more];
      return draw(picture(320, 220, strokes(boxes, () => DARK, paper)), [...lines, ...more.map((box) => ({ box }))]).view.texts.filter((t) => t.y < 120);
    };
    expect(rows([]).map((t) => t.text)).toEqual(['와사비가', '있음']);
    expect(rows([[62, 84, 104, 118]]).map((t) => t.text)).toEqual(['와사비가 있음']);
  });

  it('keeps a red price red when it gets a row of its own', () => {
    const [box, next] = [[20, 20, 110, 60], [118, 20, 190, 60]];
    const photo = picture(200, 100, strokes([box, next], (x) => (x > 80 && x < 115 ? RED : DARK)));
    const { texts } = draw(photo, [{ box, text: '소고기덮밥 8,910원' }, { box: next, text: '면' }]).view;
    expect(texts.map((t) => t.text)).toEqual(['소고기덮밥', '8,910원', '면']);
    const [name, price] = texts.map((t) => t.color.match(/\d+/g).map(Number));
    expect(name[0]).toBeLessThan(60);
    expect(price[0] - price[1]).toBeGreaterThan(80);
  });

  it('a turned text also gets two rows when columns stand beside it', () => {
    const boxes = [[60, 60, 90, 140], [100, 60, 130, 300], [20, 60, 50, 300], [60, 150, 90, 300]];
    const { texts } = draw(picture(200, 320, strokes(boxes)), boxes.map((box, i) => ({ box, text: ['Grilled mackerel set', '맥주', '주류', '사케'][i] }))).view;
    expect(texts.slice(0, 2).map((t) => t.text)).toEqual(['Grilled', 'mackerel set']);
  });

  it('two rows of a price both end at the right edge of the cell', () => {
    const [box, next, before] = [[60, 20, 110, 60], [116, 20, 190, 60], [2, 20, 54, 60]];
    const { texts } = draw(picture(200, 100, strokes([box, next, before])), [{ box, text: '컵 백이십사원정', price: true }, { box: next, text: '면' }, { box: before, text: '밥' }]).view;
    expect(texts[0].text).toBe('컵');
    expect(texts[0].end).toBeCloseTo(texts[1].end, 0);
  });

  it('the full lines of a paragraph begin at the same place', () => {
    const boxes = [0, 1, 2, 3].map((i) => [40, 20 + i * 50, 440, 56 + i * 50]);
    const { texts } = draw(picture(480, 240, strokes(boxes)), boxes.map((box, i) => ({ box, text: '가나다라마'.slice(0, 2 + (i % 3)) }))).view;
    expect(new Set(texts.map((t) => Math.round(t.x))).size).toBe(1);
  });

  it('gives a line without a translation its letters back', () => {
    const [done, brand] = [[20, 20, 280, 60], [20, 56, 200, 90]];
    const page = draw(picture(300, 120, strokes([done, brand])), [{ box: done, text: '메뉴' }, { box: brand }]);
    const { clean } = page;
    page.finish();
    expect(clean.cleared).toHaveLength(1);
    expect(clean.cleared[0][1]).toBeCloseTo(56, 5);
    expect(page.clean).toBeNull();
    expect(page.pixels).toBeNull();
  });
});

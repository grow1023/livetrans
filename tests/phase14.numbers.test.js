// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readCameraText, takeItems, timed } from '../api/_camera-text.js';
import { numbersAgree, plainText } from '../api/_numbers.js';
import { TextCamera } from '../src/text-camera.js';
import { priceLabel } from '../src/won.js';

const SAME_PLACE = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function camera(...changes) {
  const layer = document.createElement('div');
  document.body.append(layer);
  const video = Object.assign(document.createElement('video'), { pause: () => {}, play: async () => {} });
  const cam = new TextCamera({ video, layer, getLanguages: () => ({}), fetchImpl: async () => new Response('') });
  const page = (more) => ({
    photo: document.createElement('canvas'), el: document.createElement('div'), size: { w: 390, h: 756 }, page: { close: () => {}, finish: () => {}, places: [] },
    tracker: { at: SAME_PLACE, lost: 0 }, isSeen: true, isShown: true, lines: [], queue: [], count: 2, missed: 0, isCut: false, tooSmall: false, failed: false, request: null, begun: 0, isHeld: false, ...more,
  });
  cam.frame = { w: 200, h: 388 };
  cam.pages = changes.map(page);
  cam._capture = () => {
    const fresh = page({ count: 0, request: new AbortController() });
    cam.pages = [fresh, ...cam.pages];
    return fresh;
  };
  return cam;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Phase 14: numbers, prices and names on real menus', () => {
  it('gives up the photo that is still being read when another one is held, and only then', () => {
    // The view moved, so the held photo is a new one. The older photo has nothing on the screen yet.
    const moved = { tracker: { at: [1, 0, 150, 0, 1, 0, 0, 0, 1], lost: 0, find: () => null, follow: () => null }, request: new AbortController() };
    const cam = camera({ ...moved, isShown: false, count: 0 });
    const [old] = cam.pages;
    cam.setFrozen(true);
    expect([old.request.signal.aborted, cam.pages.length, cam.held === old, cam.held.request.signal.aborted]).toEqual([true, 1, false, false]);

    // Lines that are on the screen stay until the new ones come, and are read again after the way back.
    const shown = camera({ ...moved, request: new AbortController() });
    const [before] = shown.pages;
    const { signal } = before.request;
    const drawn = [];
    before.page.draw = () => { if (drawn.includes('end')) throw new Error('drawn after the end'); drawn.push('draw'); };
    before.page.finish = () => drawn.push('end');
    before.queue = [{ label: '늦은 줄' }];
    before.waits = true;
    shown._draw = (page, line) => drawn.push(line.label);
    shown.setFrozen(true);
    shown._work();
    shown._work();
    expect(drawn).toEqual(['늦은 줄', 'draw', 'end']);
    expect([signal.aborted, before.request, before.isCut, shown.held.bridge === before]).toEqual([true, null, true, true]);
    shown.held.count = 5;
    shown.setFrozen(false);
    expect(shown.pages.includes(before)).toBe(false);

    // Without a signal nothing replaces them, so they stay.
    const offline = camera({ ...moved, request: new AbortController() });
    const [lines] = offline.pages;
    offline.setFrozen(true);
    offline.held.failed = true;
    offline.setFrozen(false);
    expect(offline.pages).toEqual([lines]);
    offline._tick = () => { throw new Error('one bad picture'); };
    offline.loop = 7;
    const next = vi.spyOn(offline, '_next');
    offline.frozen = true;
    vi.useFakeTimers();
    offline._next(7);
    expect(() => vi.advanceTimersByTime(50)).toThrow('one bad picture');
    expect(next).toHaveBeenCalledTimes(2);
    offline.loop += 1;

    // The same view: the photo that is being read is the held one.
    const same = camera({ request: new AbortController() });
    same.setFrozen(true);
    expect([same.held === same.pages[0], same.held.request.signal.aborted]).toEqual([true, false]);
  });

  it('asks for fast reading, counts its double price, and takes the normal price when OpenAI answers at normal speed', async () => {
    const photo = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    const line = { cx: 50, cy: 50, w: 50, h: 20, angle: 0, quad: [[25, 40], [75, 40], [75, 60], [25, 60]] };
    const finder = async () => ({ width: 100, height: 100, lines: [line], strip: async () => 'data:s', around: async () => 'data:a' });
    const tiers = [];
    const costOf = async (answered) => {
      vi.stubGlobal('fetch', async (_, { body }) => {
        const ask = JSON.parse(body);
        tiers.push(ask.service_tier);
        if (!ask.stream) return Response.json({ service_tier: answered, output: [{ content: [{ type: 'output_text', text: '{"prices":[]}' }] }], usage: { input_tokens: 0, output_tokens: 0 } });
        const events = [
          { type: 'response.output_text.delta', delta: '{"items":[{"id":0,"text":"入口","label":"입구","amount":null,"currency":null}]}' },
          { type: 'response.completed', response: { service_tier: answered, usage: { input_tokens: 1000, output_tokens: 1000 } } },
        ];
        return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''));
      });
      let usd = 0;
      for await (const item of readCameraText({ photo, language: 'Korean', place: 'Japanese' }, { openai: 'k' }, undefined, finder)) usd += item.usd || 0;
      return Number(usd.toFixed(4));
    };
    expect([await costOf('fast'), await costOf('default')]).toEqual([0.012, 0.006]);
    vi.stubEnv('OPENAI_READ_TIER', 'default');
    await costOf('default');
    expect(tiers).toEqual(['fast', 'fast', 'fast', 'fast', 'default', 'default']);
  });

  it('logs numbers and nothing that is written in the photo, also when the phone sends something else', async () => {
    const logs = [];
    const items = (async function* () { yield { lines: [1, 2], ms: 900 }; yield { quad: [], label: '비밀 메뉴', text: '秘密' }; yield { missed: 1 }; yield { end: true }; }());
    const last = { held: 1, first: 2500.4, all: 'secret', up: -5, other: 'text', failed: null };
    const passed = [];
    for await (const item of timed({ photo: Buffer.alloc(2048), known: { length: '비밀' }, last }, items, null, (row) => logs.push(row))) passed.push(item);
    expect(passed).toHaveLength(4);
    expect(logs).toHaveLength(1);
    const row = JSON.parse(logs[0].replace('photo ', ''));
    expect(row).toMatchObject({ kb: 2, known: 0, lines: 2, find: 900, labels: 1, missed: 1, end: 1, phone: { held: 1, first: 2500, up: 0 } });
    expect(Object.keys(row.phone)).toEqual(['held', 'up', 'first']);
    expect(logs[0]).not.toMatch(/비밀|秘密|secret|text/);
    const broken = timed({ photo: Buffer.alloc(9) }, (async function* () { throw Object.assign(new Error('x'), { status: 429 }); }()), null, (r) => logs.push(r));
    await expect(broken.next()).rejects.toThrow('x');
    expect(logs[1]).toContain('"failed":429');
  });

  it('takes the times of the last photo along with the next one', async () => {
    const cam = camera({ request: new AbortController(), known: [], count: 0 });
    let now = 0;
    cam.nowFn = () => now;
    const [page] = cam.pages;
    page.photo.toBlob = (done) => done(new Blob(['x']));
    const asks = [];
    cam.fetchImpl = async (url, { body }) => {
      const bytes = Buffer.from(await new Promise((done) => { const r = new FileReader(); r.onload = () => done(r.result); r.readAsArrayBuffer(body); }));
      asks.push(JSON.parse(bytes.toString('utf8', 4, 4 + bytes.readUInt32BE(0))));
      now += 1200;
      return new Response('{"end":true}\n');
    };
    await cam._translate(page);
    expect(cam.last).toMatchObject({ up: 1200, all: 1200 });
    Object.assign(page, { request: new AbortController(), times: null });
    await cam._translate(page);
    expect([asks[0].last, asks[1].last]).toMatchObject([undefined, { up: 1200 }]);
  });

  it('does not take the number of a dish for its price', () => {
    const rates = { won: { JPY: 9.3 } };
    expect(priceLabel({ label: '3번 1,080엔', amount: 3, currency: 'JPY' }, rates).text).toBe('3번 10,000원');
    expect(priceLabel({ label: '3번 1,080', amount: 3, currency: 'JPY' }, rates).text).toBe('3번 1,080');
    // The amount is right, and only a part of it stands at the sign.
    for (const [label, amount, won] of [['1만 2천엔 코스', 12000, '111,600원'], ['1만 2,000엔', 12000, '111,600원'], ['라멘 980 (곱빼기 +100엔)', 980, '9,110원'], ['100엔 할인 980', 980, '9,110원']]) {
      expect(priceLabel({ label, amount, currency: 'JPY' }, rates).text).toBe(`${label} (${won})`);
    }
    expect(priceLabel({ label: '라멘 980', amount: 980, currency: 'JPY' }, rates).text).toBe('라멘 980 (9,110원)');
    expect(numbersAgree('Closed 10 p.m.', '22시 종료')).toBe(true);
  });

  it('keeps the number in a circle away from the price and from the name of the dish', () => {
    const read = (text, label, amount) => takeItems(JSON.stringify({ id: 0, text, label, amount, currency: 'JPY' })).items[0];
    const shown = (...line) => { const item = read(...line); return item.refused ? 'refused' : item.label && (priceLabel(item, { won: { JPY: 9.3 } })?.text || item.label); };
    // The price is right. All of these were wrong or left out: 21980엔, 1.980엔, 1만 out of "① 만두".
    expect(shown('㉑980円', '㉑980엔', 980)).toBe('㉑ 9,110원');
    expect(shown('⒈980円', '⒈980엔', 980)).toBe('⒈ 9,110원');
    expect(shown('①餃子 480', '①만두 480', 480)).toBe('① 만두 480 (4,460원)');
    expect(shown('❸餃子 480', '3번 교자 480', 480)).toBe('3번 교자 480 (4,460원)');
    // The number of the dish was taken for the price: the price beside it counts, and without a sure one there is no won.
    expect(shown('③ 1,080', '③ 1,080', 3)).toBe('③ 1,080 (10,000원)');
    expect(shown('⑳ 1,080円', '20번 1,080엔', 20)).toBe('20번 10,000원');
    expect(shown('③餃子6個', '③ 교자 6개', 3)).toBe('③ 교자 6개');
    expect(shown('③餃子6個 480', '③ 교자 6개 480', 3)).toBe('③ 교자 6개 480');
    for (const [text, label, won] of [
      ['③八宝菜 980円', '③ 팔보채 980엔', '③ 팔보채 9,110원'], ['③餃子6個 480円', '③ 교자 6개 480엔', '③ 교자 6개 4,460원'], ['③ 八〇〇円', '③ 800엔', '③ 7,440원'], ['③ 八〇〇円', '', '③ 7,440원'],
      ['③ラーメン 980円(税込1,078円)', '③ 라멘 980엔(세금 포함 1,078엔)', '③ 라멘 9,110원(세금 포함 10,000원)'], ['③ 1.2万円', '③ 1.2만엔', '③ 111,600원'], ['③ 1万2千円', '③ 12,000엔', '③ 111,600원'],
    ]) expect(shown(text, label, 3)).toBe(won);
    // Before a unit the sign in a circle is the value itself.
    for (const [text, label, amount, won] of [['③割引 980円', '30% 할인 980엔', 980, '30% 할인 9,110원'], ['⑧折', '20% 할인', null, '20% 할인'], ['⑬時まで', '오후 1시까지', null, '오후 1시까지'], ['㊿円', '50엔', 50, '465원']]) expect(shown(text, label, amount)).toBe(won);
    for (const [text, label, amount, won] of [['❷千八百円', '❷ 1,800엔', 1800, '❷ 16,700원'], ['②千五百円', '② 1,500엔', 1500, '② 14,000원'], ['②千円札を入れてください', '② 1,000엔 지폐를 넣어 주세요', null, '② 1,000엔 지폐를 넣어 주세요'], ['❷千円', '❷ 천 엔', 2, '❷ 천 엔 (9,300원)'], ['❶時間無制限', '❶ 시간 무제한', 1, '❶ 시간 무제한'], ['② 正午から', '② 12시부터', null, '② 12시부터'], ['❶折詰 3割引', '❶ 도시락 상자 30% 할인', null, '❶ 도시락 상자 30% 할인']]) expect(shown(text, label, amount)).toBe(won);
    // Small numbers from words stay allowed beside the number of a dish.
    expect([shown('❷ワンドリンク付き', '❷ 음료 1잔 포함', null), shown('②ワンドリンク付き', '② 음료 1잔 포함', null)]).toEqual(['❷ 음료 1잔 포함', '② 음료 1잔 포함']);
    expect(read('5①500円', '5① 500엔', 5500).amount).toBeUndefined();
    expect(shown('1,480円', '', 1408)).toBe('1,480엔');
    expect(['⓪', '⑴', '⒛', '⓫', '⓴', '⓵', '⓾', '⓿', '❿', '➀', '➓', '㉟', '㊱', '㊿', '㊂', '㈩'].map((c) => plainText(`${c}80`))).toEqual(['⓪', '⑴', '⒛', '⓫', '⓴', '⓵', '⓾', '⓿', '❿', '➀', '➓', '㉟', '㊱', '㊿', '㊂', '㈩'].map((c) => `${c} 80`));
    for (const [sign, value] of [['⓪', 0], ['⑴', 1], ['⒛', 20], ['⓫', 11], ['⓴', 20], ['⓵', 1], ['⓾', 10], ['⓿', 0], ['❿', 10], ['➀', 1], ['➓', 10], ['㉟', 35], ['㊱', 36], ['㊿', 50], ['㊂', 3], ['㈩', 10]]) {
      expect([sign, numbersAgree(`${sign}丼`, `${value}번 덮밥`), numbersAgree(`${sign}丼`, `${value + 1}번 덮밥`)]).toEqual([sign, true, false]);
    }
    expect(numbersAgree('1万2千円', '1만 2천엔')).toBe(true);
  });

  it('names the lines for the second look with letters, so that a number printed on the menu is not taken for one', async () => {
    const line = (y) => ({ cx: 50, cy: y, w: 50, h: 10, angle: 0, quad: [[25, y - 5], [75, y - 5], [75, y + 5], [25, y + 5]] });
    const finder = async () => ({ width: 100, height: 100, lines: [line(20), line(60)], strip: async () => 'data:s', around: async () => 'data:a' });
    let names;
    vi.stubGlobal('fetch', async (_, { body }) => {
      const ask = JSON.parse(body);
      if (!ask.stream) {
        names = ask.text.format.schema.properties.prices.items.properties.id.enum;
        return Response.json({ output: [{ content: [{ type: 'output_text', text: '{"prices":[{"id":"A","price":890},{"id":"B","price":780}]}' }] }] });
      }
      const items = [{ id: 0, text: '❶890円', label: '❶890엔', amount: 890, currency: 'JPY' }, { id: 1, text: '❷180円', label: '❷180엔', amount: 180, currency: 'JPY' }];
      return new Response(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: JSON.stringify({ items }) })}\n\ndata: ${JSON.stringify({ type: 'response.completed', response: {} })}\n\n`);
    });
    const labels = [];
    for await (const item of readCameraText({ photo: Buffer.from([0xff, 0xd8, 0xff, 0xe0]), language: 'Korean', place: 'Japanese' }, { openai: 'k' }, undefined, finder)) if (item.label) labels.push([item.label, item.amount]);
    expect(names).toEqual(['A', 'B']);
    expect(labels).toEqual([['❶ 890엔', 890], ['❷ 180?엔', undefined]]);
  });
});

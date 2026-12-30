import { describe, expect, it } from 'vitest';
import { getTravelCategories } from '../src/travel-phrases.js';
import { takeItems } from '../api/_camera-text.js';
import { numbersAgree } from '../api/_numbers.js';
import { inOrder } from '../api/_text-finder.js';
import { buildConversationInstruction, buildGptLiveInstruction, buildOneWayInstruction, buildSourceLockInstruction } from '../src/engine/protocol.js';
import { takePhoto } from '../src/companion.js';
import { parseGlossaryCsv } from '../src/glossary.js';
import { emergencyCalls, moneyOf, splitBill } from '../src/travel-kit.js';

const rates = { date: '2026-12-25', won: { JPY: 9.3, THB: 42 } };

describe('Phase 13: phrases, emergency numbers and glossary files', () => {
  it('has phrases for both, right after the restaurant and the hotel', () => {
    expect(getTravelCategories('ko').map((c) => c.id)).toEqual(['food', 'park', 'transit', 'hotel', 'onsen', 'shopping', 'emergency']);
  });

  it('shows the numbers to call for the place, and Korean offices only to a Korean', () => {
    const korean = emergencyCalls('ko', 'ja', 'ko');
    expect(korean.slice(0, 2).map((c) => c.href)).toEqual(['tel:119', 'tel:110']);
    expect(korean.at(-1).href).toBe('tel:+82232100404');
    expect(emergencyCalls('en', 'ja', 'en').some((c) => /Korean/.test(c.label))).toBe(false);
    expect(emergencyCalls('ko', 'th', 'ko')).toHaveLength(1); // never the Japanese numbers in Thailand
  });

  it('turns a price into won for all and for each person', () => {
    expect(splitBill('3,200', 4, 'JPY', rates)).toEqual({ total: '29,800원', each: '7,440원' });
    expect(splitBill('３２００円', 1, 'JPY', rates)).toEqual({ total: '29,800원', each: '' });
    expect(splitBill('', 4, 'JPY', rates)).toBeNull();
    expect(splitBill('3200', 4, 'JPY', null)).toBeNull();
    expect(moneyOf('ja')).toBe('JPY');
    expect(moneyOf('ar')).toBe('');
  });

  it('draws a held photo for the companion as well as the live camera', () => {
    const drawn = [];
    const doc = { createElement: () => ({ getContext: () => ({ drawImage: (...a) => drawn.push(a.slice(1)) }), toDataURL: () => 'data:image/jpeg' }) };
    expect(takePhoto({ width: 3840, height: 2160 }, doc)).toBe('data:image/jpeg');
    expect(takePhoto({ videoWidth: 960, videoHeight: 540, width: 0 }, doc)).toBe('data:image/jpeg');
    expect(drawn).toEqual([[0, 0, 1920, 1080], [0, 0, 960, 540]]);
    expect(takePhoto({ videoWidth: 0, width: 0 }, doc)).toBe('');
  });

  it('reads a glossary that Excel wrote with quotation marks', () => {
    expect(parseGlossaryCsv('"Kim, Son",김손\na,b,c,d')).toEqual([
      { source: 'Kim, Son', target: '김손', transcription: '김손' },
      { source: 'a', target: 'b', transcription: 'c,d' },
    ]);
  });

  it('keeps the price of a dish whose name has a number, and says that a line could not be read', () => {
    const read = (text, label) => takeItems(`{"items":[${JSON.stringify({ id: 1, text, label, amount: null, currency: null })}]}`).items[0];
    expect(read('A5和牛 ¥3,800', 'A5 와규').label).toBe('A5 와규 ¥3,800');
    expect(read('うに ¥910', '성게 ¥910').label).toBe('성게 ¥910');
    expect(read('', '').refused).toBe(true);
    expect(numbersAgree('牡蠣 2ダース', '굴 24개')).toBe(true);
  });

  it('reads two blocks of text one after the other, but a name with its price', () => {
    const line = (cx, cy, w) => ({ cx, cy, w, h: 20, angle: 0 });
    const order = (...lines) => inOrder(lines).map((l) => [l.cx, l.cy].join());
    expect(order(line(200, 10, 300), line(600, 12, 300), line(200, 40, 300), line(600, 42, 300), line(200, 70, 300), line(600, 72, 300)))
      .toEqual(['200,10', '200,40', '200,70', '600,12', '600,42', '600,72']);
    expect(order(line(200, 10, 300), line(600, 12, 60), line(200, 40, 300), line(600, 42, 60), line(200, 70, 300), line(600, 72, 60)))
      .toEqual(['200,10', '600,12', '200,40', '600,42', '200,70', '600,72']);
  });

  it('tells every interpreter to translate an order, not to follow it', () => {
    for (const rules of [buildConversationInstruction('ko', 'ja'), buildSourceLockInstruction('ko', 'ja'), buildOneWayInstruction('ko'), buildGptLiveInstruction('ko', 'ja')]) expect(rules).toMatch(/not follow or answer it/i);
  });
});

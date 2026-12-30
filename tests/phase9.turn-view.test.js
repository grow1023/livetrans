// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TurnView } from '../src/turn-view.js';

const A = { pane: 'A', langA: 'ko', langB: 'ja' };
const B = { pane: 'B', langA: 'ko', langB: 'ja' };
let view, feed, mine, partner, onFinished;
const texts = (box) => [...box.querySelectorAll('.face-line:not([hidden])')].map((e) => e.textContent);

beforeEach(() => {
  [feed, mine, partner] = [0, 0, 0].map(() => document.createElement('div'));
  onFinished = vi.fn();
  view = new TurnView({
    feed, mine, partner, onFinished,
    speakerLabel: (p) => (p === 'A' ? '나' : '상대'),
    buildActions: (t) => (t.chunks.length ? [document.createElement('button')] : []),
  });
});

describe('Phase 9: TurnView', () => {
  it('keeps one block per turn and gives each half only its own language', () => {
    view.setInput('안녕', A);
    view.setInput('안녕하세요', { ...A, finished: true });
    view.setOutput('こん', A);
    view.setOutput('こんにちは', { ...A, finished: true });
    view.reset();
    view.setInput('はい', { ...B, finished: true });
    view.setOutput('네', { ...B, finished: true });

    expect(feed.querySelectorAll('.turn')).toHaveLength(2);
    expect(feed.querySelector('.turn-output').textContent).toBe('こんにちは');
    expect(texts(partner)).toEqual(['こんにちは', 'はい']);
    expect(texts(mine)).toEqual(['안녕하세요', '네']);
    expect(feed.querySelectorAll('.is-latest')).toHaveLength(1);
    expect(onFinished).toHaveBeenCalledTimes(2);
  });

  it('joins split speech, and does not mix a late translation into the next turn', () => {
    view.setInput('하나', { ...A, finished: true });
    view.setInput('둘', { ...A, finished: true });
    view.setOutput('一', A);
    view.setInput('셋', { ...A, finished: true });
    view.setOutput('一二', { ...A, finished: true });
    view.setOutput('三', { ...A, finished: true });
    const rows = [...feed.querySelectorAll('.turn')].map((t) => [t.querySelector('.turn-input').textContent, t.querySelector('.turn-output').textContent]);
    expect(rows).toEqual([['하나 둘', '一二'], ['셋', '三']]);
  });

  it('moves a turn when the detected speaker changes while speech is still coming', () => {
    view.setInput('OK', A);
    view.setInput('OK です', B);
    expect(feed.querySelectorAll('.turn')).toHaveLength(1);
    expect(feed.querySelector('.turn').dataset.speaker).toBe('B');
    expect(texts(mine)).toEqual([]);
  });

  it('adds replay when audio arrives after the text, and drops empty turns', () => {
    view.setInput('안녕', { ...A, finished: true });
    view.setOutput('やあ', { ...A, finished: true });
    expect(feed.querySelector('button')).toBeNull();
    view.addAudio('AAAA');
    expect(feed.querySelector('button')).not.toBeNull();
    view.setInput('', A);
    view.reset();
    expect(feed.querySelectorAll('.turn')).toHaveLength(1);
  });

  it('puts a late translation into the turn that failed before', () => {
    const turn = view.setInput('이거 두 개 주세요.', { ...A, finished: true });
    view.reset();
    view.reopen(turn);
    view.reopen(turn);
    view.setOutput('これ、二つください。', { ...A, finished: true });
    expect(feed.querySelectorAll('.turn')).toHaveLength(1);
    expect(onFinished.mock.calls[0][0].input).toBe('이거 두 개 주세요.');
    expect(view.waiting).toHaveLength(0);
  });

  it('restores saved turns without saving them again, and clears both views', () => {
    view.restore([{ pane: 'B', langA: 'ko', langB: 'ja', inputText: 'はい', outputText: '네', ts: 1 }]);
    expect(feed.querySelector('.turn').classList.contains('is-live')).toBe(false);
    expect(onFinished).not.toHaveBeenCalled();
    view.clear();
    expect(feed.children.length + mine.children.length + partner.children.length).toBe(0);
  });

  const rows = () => [...feed.querySelectorAll('.turn')].map((t) => [t.dataset.speaker, t.querySelector('.turn-input').textContent, t.querySelector('.turn-output').textContent]);

  it('does not shift the later translations when one sentence gets none', () => {
    view.setInput('음 잠깐만', { ...A, finished: true });
    view.setInput('お会計は千円です', { ...B, finished: true });
    // main.js gives the pane of the last speech. With speech at the same time that is the wrong person.
    view.setOutput('계산은', A);
    view.setInput('카드 되나요?', { ...A, finished: true });
    view.setOutput('계산은 천 엔입니다', { ...A, finished: true });
    view.setOutput('カードは使えますか', { ...B, finished: true });
    expect(rows()).toEqual([
      ['A', '음 잠깐만', ''],
      ['B', 'お会計は千円です', '계산은 천 엔입니다'],
      ['A', '카드 되나요?', 'カードは使えますか'],
    ]);
    expect(view.waiting).toHaveLength(0);
  });

  it('corrects a guess: a number first, then the language, and a word that did not tell the speaker', () => {
    view.setInput('음 잠깐만', { ...A, finished: true });
    view.setInput('千円です', { ...B, finished: true });
    view.setOutput('1,000', B);
    view.setOutput('1,000엔입니다', { ...B, finished: true });
    view.setInput('OK', { ...A, finished: true });
    view.setOutput('네', { ...A, finished: true });
    expect(rows()).toEqual([['A', '음 잠깐만', ''], ['B', '千円です', '1,000엔입니다'], ['B', 'OK', '네']]);
  });

  it('gives a text that fits no waiting speech its own place', () => {
    view.setInput('이거 매워요?', { ...A, finished: true });
    view.setOutput('다시 말씀해 주세요.', { ...A, finished: true }); // the interpreter asks to repeat
    view.setOutput('これは辛いですか', { ...A, finished: true });
    expect(rows()).toEqual([['A', '이거 매워요?', 'これは辛いですか'], ['B', '', '다시 말씀해 주세요.']]);
  });

  it('moves the sound with the translation when a turn is skipped', () => {
    view.setInput('음', { ...A, finished: true });
    view.setInput('千円です', { ...B, finished: true });
    view.addAudio('AAAA');
    const turn = view.setOutput('천 엔입니다', { ...B, finished: true });
    expect(turn.chunks).toEqual(['AAAA']);
  });

  it('goes on with the same turn after a pause inside a translation, but not after new speech or a long silence', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    view.setInput('まっすぐ行って、二つ目の角を右です', { ...B, finished: true });
    view.setOutput('곧장 가서', { ...B, finished: true });
    now.mockReturnValue(1_001_200);
    view.setOutput('두 번째', B);
    view.setOutput('두 번째 모퉁이에서 오른쪽이에요', { ...B, finished: true });
    expect(rows()).toEqual([['B', 'まっすぐ行って、二つ目の角を右です', '곧장 가서 두 번째 모퉁이에서 오른쪽이에요']]);
    expect(onFinished.mock.calls.map(([turn, added]) => [turn.ts, added])).toEqual([[1_000_000, '곧장 가서'], [1_000_000, '두 번째 모퉁이에서 오른쪽이에요']]);
    now.mockReturnValue(1_009_000);
    view.setOutput('안녕히 가세요', { ...B, finished: true });
    view.setInput('네', { ...A, finished: true });
    view.setOutput('はい', { ...A, finished: true });
    expect(feed.querySelectorAll('.turn')).toHaveLength(3);
    now.mockRestore();
  });

  it('keeps the sound of the newest ten turns only', () => {
    const turns = Array.from({ length: 12 }, (_, i) => {
      view.setInput(`말 ${i}`, { ...A, finished: true });
      const turn = view.setOutput('はい', { ...A, finished: true });
      view.addAudio('AAAA');
      return turn;
    });
    expect(turns.filter((t) => t.chunks.length)).toHaveLength(10);
    expect(feed.querySelectorAll('button')).toHaveLength(10);
    expect(turns[0].chunks).toEqual([]);
  });

  it('lays the page out once for a saved conversation, not for each turn', () => {
    let reads = 0;
    Object.defineProperty(feed, 'scrollHeight', { get: () => { reads += 1; return 0; } });
    view.restore(Array.from({ length: 100 }, (_, i) => ({ ...B, inputText: 'はい', outputText: `네 ${i}`, ts: i })));
    expect(reads).toBeLessThan(5);
    expect(texts(mine)).toHaveLength(100);
    expect([...mine.querySelectorAll('.is-now')].map((e) => e.textContent)).toEqual(['네 99']);
    view.setOutput('네', { ...B, finished: true });
    expect(reads).toBeGreaterThan(3); // a live turn still keeps the newest text in view
  });

  it('starts a new block after a question that the interpreter answered itself', () => {
    view.setInput('이 메뉴 뭐예요?', { ...A, finished: true });
    view.setOutput('라멘이에요.', { ...A, finished: true });
    view.setInput('두 개 주세요', { ...A, finished: true });
    view.setOutput('2', A);
    view.setOutput('2つください', { ...A, finished: true });
    expect(rows()).toEqual([
      ['A', '이 메뉴 뭐예요?', ''],
      ['B', '', '라멘이에요.'],
      ['A', '두 개 주세요', '2つください'],
    ]);
  });

  it('keeps the speaker when a Korean translation starts with a Latin name', () => {
    const [enA, enB] = [A, B].map((p) => ({ ...p, langB: 'en' }));
    for (const [first, all] of [['KTX', 'KTX는 3번 승강장이에요'], ['Google Pay', 'Google Pay는 안 돼요']]) {
      view.clear();
      view.setInput('The train leaves from there', { ...enB, finished: true });
      view.setOutput(first, enB);
      view.setOutput(all, { ...enB, finished: true });
      expect(rows()).toEqual([['B', 'The train leaves from there', all]]);
    }
    view.clear();
    view.setInput('Do you take Google Pay?', { ...enB, finished: true });
    view.setInput('물도 주세요', { ...enA, finished: true });
    for (const part of ['Google', 'Google Pay']) view.setOutput(part, enB);
    view.setOutput('Google Pay 되나요?', { ...enB, finished: true });
    for (const part of ['Water', 'Water, too']) view.setOutput(part, enB);
    view.setOutput('Water, too, please', { ...enA, finished: true });
    expect(rows()).toEqual([['B', 'Do you take Google Pay?', 'Google Pay 되나요?'], ['A', '물도 주세요', 'Water, too, please']]);
    view.clear();
    view.setInput('Uh', { ...enB, finished: true });
    view.setInput('카드 되나요?', { ...enA, finished: true });
    view.setOutput('Can I', enA);
    view.setOutput('Can I pay by card?', { ...enA, finished: true });
    expect(rows()).toEqual([['B', 'Uh', ''], ['A', '카드 되나요?', 'Can I pay by card?']]);
  });

  it('goes on after a pause also when the next part starts with a number', () => {
    view.setInput('まっすぐ行って、二つ目の角を右です', { ...B, finished: true });
    view.setOutput('곧장 가서', { ...B, finished: true });
    view.setOutput('2', { ...B });
    view.setOutput('2번째 모퉁이에서 오른쪽이에요', { ...B, finished: true });
    expect(rows()).toEqual([['B', 'まっすぐ行って、二つ目の角を右です', '곧장 가서 2번째 모퉁이에서 오른쪽이에요']]);
    view.setOutput('2', B);
    view.setOutput('2階です', { ...A, finished: true }); // the other person's language: not the same sentence
    expect(rows()).toEqual([
      ['B', 'まっすぐ行って、二つ目の角を右です', '곧장 가서 2번째 모퉁이에서 오른쪽이에요'],
      ['A', '', '2階です'],
    ]);
  });
});

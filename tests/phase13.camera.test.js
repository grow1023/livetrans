// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TextCamera } from '../src/text-camera.js';
import { loadRates } from '../src/won.js';

const SAME_PLACE = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** The camera view with one photo that is in view, and a counter for new photos. */
function camera(change = {}) {
  const layer = document.createElement('div');
  document.body.append(layer);
  const video = Object.assign(document.createElement('video'), { pause: () => {}, play: async () => {} });
  const cam = new TextCamera({ video, layer, getLanguages: () => ({}), fetchImpl: async () => new Response('') });
  const page = (more) => ({
    photo: document.createElement('canvas'), el: document.createElement('div'), size: { w: 390, h: 756 }, page: { close: () => {}, places: [] },
    tracker: { at: SAME_PLACE, lost: 0 }, isSeen: true, isShown: true, lines: [], queue: [], count: 2, missed: 0, tooSmall: false, failed: false, request: null, ...more,
  });
  cam.frame = { w: 200, h: 388 };
  cam.pages = [page(change)];
  let taken = 0;
  cam._capture = () => {
    taken += 1;
    const fresh = page({ count: 0 });
    cam.pages = [fresh, ...cam.pages];
    return fresh;
  };
  return { cam, taken: () => taken };
}

/** What `_translate` counts as cost for the rows that the server sent. */
async function costOf(...rows) {
  const { cam } = camera();
  const costs = [];
  cam.addEventListener('cost', ({ detail }) => costs.push(detail));
  cam.fetchImpl = async () => new Response(rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
  const [page] = cam.pages;
  Object.assign(page, { known: [], request: new AbortController(), page: { ...page.page, setPlaces: () => {} } });
  page.photo.toBlob = (done) => done(new Blob(['x']));
  cam._work = () => {};
  await cam._translate(page);
  return costs;
}

afterEach(() => vi.useRealTimers());

describe('Phase 13: what an independent check of the repairs found', () => {
  it('takes a new photo when the last one failed or broke off, and none when the server is through with it', () => {
    for (const [change, photos] of [[{}, 0], [{ missed: 1 }, 0], [{ missed: 1, isCut: true }, 1], [{ failed: true, count: 0 }, 1]]) {
      const { cam, taken } = camera(change);
      cam.setFrozen(true);
      expect([change, taken()]).toEqual([change, photos]);
    }
  });

  it('forgets a held photo that failed, and lets no hidden page take a tap', () => {
    const { cam } = camera();
    cam.setFrozen(true);
    cam.held.failed = true;
    cam.setFrozen(false);
    expect(cam.pages).toHaveLength(0);
    const other = camera().cam;
    other.setFrozen(true);
    other.setFrozen(false);
    expect(other.pages.map((p) => p.el.inert)).toEqual([true]);
  });

  it('counts nothing for a photo that was refused, and an estimate for one that broke off', async () => {
    expect(await costOf({ lines: [] }, { error: 'quota' })).toEqual([]);
    expect(await costOf({ quad: [], label: '메뉴' }, { error: 'broke off' })).toEqual([0.01]);
  });

  it('knows an answer that broke off from one that only missed lines', async () => {
    for (const [rows, isCut] of [[[{ missed: 1 }, { end: true }], false], [[{ quad: [], label: '메뉴' }], true]]) {
      const { cam } = camera();
      const [page] = cam.pages;
      Object.assign(page, { known: [], request: new AbortController() });
      page.photo.toBlob = (done) => done(new Blob(['x']));
      cam._work = () => {};
      cam.fetchImpl = async () => new Response(rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
      await cam._translate(page);
      expect([Boolean(page.isCut), page.missed]).toEqual([isCut, 1]);
    }
  });

  it('gives the photo itself more time on a weak signal than the silence after it', async () => {
    vi.useFakeTimers();
    const { cam } = camera();
    const [page] = cam.pages;
    Object.assign(page, { known: [], request: new AbortController(), count: 0 });
    page.photo.toBlob = (done) => done(new Blob(['x']));
    let gaveUp = false;
    cam.fetchImpl = (url, { signal } = {}) => new Promise((_, fail) => signal?.addEventListener('abort', () => { gaveUp = true; fail(signal.reason); }));
    void cam._translate(page);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(gaveUp).toBe(false);
    await vi.advanceTimersByTimeAsync(6000);
    expect(gaveUp).toBe(true);
  });

  it('does not wait long for a new rate when there is one of the last days, and stores the late one', async () => {
    vi.useFakeTimers();
    const store = { value: JSON.stringify({ date: '2026-12-23', won: { JPY: 9 } }), getItem() { return this.value; }, setItem(_, v) { this.value = v; } };
    const fetchImpl = () => new Promise((done) => { setTimeout(() => done(Response.json({ date: '2026-12-25', won: { JPY: 9.3 } })), 6000); });
    const rates = loadRates({ fetchImpl, store, now: Date.parse('2026-12-25T09:00:00Z') });
    await vi.advanceTimersByTimeAsync(1000);
    expect((await rates).won.JPY).toBe(9);
    await vi.advanceTimersByTimeAsync(6000);
    expect(JSON.parse(store.value).won.JPY).toBe(9.3);
  });
});

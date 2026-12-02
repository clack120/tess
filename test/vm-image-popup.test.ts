import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { openImagePopup } from '../packages/vm/src/web/image-popup.ts';

function fixture(t: import('node:test').TestContext) {
  const dom = new JSDOM('<div id="stage"></div>', { pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const document = dom.window.document;
  const canvas = dom.window.HTMLCanvasElement.prototype;
  canvas.getContext = (() => ({ drawImage() {} })) as unknown as typeof canvas.getContext;
  return { dom, parent: document.getElementById('stage')! };
}

test('image input sends one captured frame and removes its dialog when prediction finishes', async t => {
  const { parent } = fixture(t);
  let calls = 0;
  const result = [{ className: '고양이', probability: 0.75 }];
  const popup = openImagePopup({ parent, getVideo: () => ({} as CanvasImageSource), predict: async canvas => {
    calls++; assert.equal(canvas.width, 224); assert.equal(canvas.height, 224); return result;
  } });
  assert.ok(parent.querySelector('[role="dialog"]'));
  (parent.querySelector('button') as HTMLButtonElement).click();
  assert.deepEqual(await popup, result);
  assert.equal(calls, 1);
  assert.equal(parent.querySelector('[role="dialog"]'), null);
});

test('closing or aborting the popup releases the UI without producing a prediction', async t => {
  const { parent } = fixture(t);
  let calls = 0;
  const popup = openImagePopup({ parent, getVideo: () => null, predict: async () => { calls++; return []; } });
  const buttons = parent.querySelectorAll('button');
  assert.equal(buttons[0]!.disabled, true);
  buttons[1]!.click();
  assert.equal(await popup, null);
  assert.equal(calls, 0);
  const abort = new AbortController();
  const next = openImagePopup({ parent, signal: abort.signal, getVideo: () => null, predict: async () => [] });
  abort.abort();
  await assert.rejects(next, error => error instanceof Error && error.name === 'AbortError');
  assert.equal(parent.querySelector('[role="dialog"]'), null);
});

test('closing while prediction is pending ignores the eventual result', async t => {
  const { parent } = fixture(t);
  let finish!: (result: Array<{ className: string; probability: number }>) => void;
  const pending = new Promise<Array<{ className: string; probability: number }>>(resolve => { finish = resolve; });
  const popup = openImagePopup({ parent, getVideo: () => ({} as CanvasImageSource), predict: () => pending });
  const buttons = parent.querySelectorAll('button');
  buttons[0]!.click(); buttons[0]!.click(); buttons[1]!.click();
  assert.equal(await popup, null);
  finish([{ className: 'later', probability: 1 }]);
  await pending;
  assert.equal(parent.querySelector('[role="dialog"]'), null);
});

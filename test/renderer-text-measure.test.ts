import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { PixiRenderer } from '../packages/vm/src/render/renderer.ts';

const require = createRequire(new URL('../packages/vm/package.json', import.meta.url));
const { CanvasTextMetrics } = await import(path.join(path.dirname(require.resolve('pixi.js')), 'index.mjs'));

test('canvas width-only measurement prepares font metrics and retains Pixi fallbacks', () => {
  assert.equal(typeof CanvasTextMetrics.measureFont, 'function', 'Pixi must expose font metric preparation');
  assert.equal(typeof CanvasTextMetrics.measureText, 'function', 'Pixi must expose full text measurement');
  const originalText = CanvasTextMetrics.measureText;
  const originalFont = CanvasTextMetrics.measureFont;
  let textCalls = 0;
  const fontCalls: string[] = [];
  const font = { fontSize: 0, ascent: 0, descent: 0 };
  CanvasTextMetrics.measureText = () => { textCalls++; return { width: 7, height: 9 }; };
  CanvasTextMetrics.measureFont = (value: string) => { fontCalls.push(value); return font; };
  try {
    const style = { fontFamily: 'sans-serif', fontSize: 20, fontStyle: 'normal', fontVariant: 'normal', fontWeight: 'bold' };
    const fake: any = { options: { boost: false }, measureWhole: () => 13, styleFor: () => style, measureStyle: {} };
    const entity: any = { type: 'textBox', text: '', height: 42, lineBreak: false };
    const measure = (height?: boolean) => PixiRenderer.prototype.measureTextBox.call(fake, entity, height);
    assert.deepEqual(measure(false), { width: 13, height: 42 });
    assert.deepEqual(fontCalls, ['normal normal bold 20px sans-serif']);
    assert.deepEqual(font, { fontSize: 20, ascent: 20, descent: 0 });
    assert.equal(textCalls, 0);
    assert.deepEqual(measure(true), { width: 13, height: 9 });
    assert.equal(textCalls, 1);
    fake.measureWhole = () => null;
    assert.deepEqual(measure(false), { width: 7, height: 9 }, 'without a canvas context use Pixi metrics');
    entity.lineBreak = true;
    fake.measureWhole = () => { throw new Error('wrapped text must use Pixi'); };
    assert.deepEqual(measure(false), { width: 7, height: 9 });
    entity.lineBreak = false;
    fake.options.boost = true;
    assert.deepEqual(measure(false), { width: 7, height: 9 }, 'boost uses Pixi line width');
    fake.options.boost = false;
    fake.measureWhole = () => 13;
    assert.deepEqual(measure(false), { width: 13, height: 42 }, 'turning boost off restores whole-string width');
  } finally {
    CanvasTextMetrics.measureText = originalText;
    CanvasTextMetrics.measureFont = originalFont;
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(new URL('../packages/vm/package.json', import.meta.url));
const pixiRoot = path.resolve(path.dirname(require.resolve('pixi.js')), '..');
const modules = [
  ['CommonJS', await import(require.resolve('pixi.js'))],
  ['ESM', await import(path.join(pixiRoot, 'lib/index.mjs'))],
  ['browser bundle', await import(path.join(pixiRoot, 'dist/pixi.mjs'))],
] as const;

test('Pixi clearMetrics refreshes cached text widths after a font loads', () => {
  const oldConstructor = (globalThis as any).CanvasRenderingContext2D;
  (globalThis as any).CanvasRenderingContext2D ??= class CanvasRenderingContext2D {};
  try { for (const [name, pixi] of modules) {
    const metrics = pixi.CanvasTextMetrics as any;
    const oldCanvas = metrics.__canvas;
    const oldContext = metrics.__context;
    let width = 100;
    const context = { font: '', measureText: () => ({ width, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }) };
    metrics.__canvas = { getContext: () => context };
    metrics.__context = context;
    try {
      const style = new pixi.TextStyle({ fontFamily: 'Test Font', fontSize: 20 });
      metrics.clearMetrics();
      assert.equal(metrics.measureText('same text', style).width, 100, name);
      width = 50; // The browser loaded the real font.
      assert.equal(metrics.measureText('same text', style).width, 100, `${name}: test exercises cached measurements`);
      metrics.clearMetrics();
      assert.equal(metrics.measureText('same text', style).width, 50, `${name}: font load refreshes measurements`);
      width = 25;
      metrics.clearMetrics('20px Test Font');
      assert.equal(metrics.measureText('same text', style).width, 25, `${name}: named font invalidation also refreshes measurements`);
    } finally {
      metrics.__canvas = oldCanvas;
      metrics.__context = oldContext;
      metrics.clearMetrics();
    }
  } } finally {
    if (oldConstructor === undefined) delete (globalThis as any).CanvasRenderingContext2D;
    else (globalThis as any).CanvasRenderingContext2D = oldConstructor;
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { CanvasEffects, applyColorMatrices } from '../packages/vm/src/render/canvas-effects.ts';
import { PixiRenderer, colorMatrix } from '../packages/vm/src/render/renderer.ts';
import { stub } from './stub.ts';

const require = createRequire(new URL('../packages/vm/package.json', import.meta.url));
const { CanvasSource, Container, Graphics, Sprite, Texture } = await import(require.resolve('pixi.js'));

test('Canvas colour effects clamp between filters and preserve alpha', () => {
  const pixels = new Uint8ClampedArray([240, 10, 100, 128, 0, 0, 0, 0]);
  applyColorMatrices(pixels, [colorMatrix(100, 0, 0), colorMatrix(-100, 0, 0)]);
  assert.deepEqual([...pixels], [155, 10, 100, 128, 0, 0, 0, 0]);
  const rotated = new Uint8ClampedArray([255, 0, 0, 255]);
  applyColorMatrices(rotated, [colorMatrix(0, 0, 120)]);
  assert.deepEqual([...rotated], [0, 255, 0, 255]);
});

test('Canvas effects reuse pixels and release only owned textures on change, reset and removal', t => {
  let reads = 0;
  const input = { width: 2, height: 2 };
  stub(t, globalThis, 'document' as never, {
    createElement() {
      return { width: 0, height: 0, getContext: () => ({
        drawImage(resource: unknown) { assert.equal(resource, input); },
        getImageData() { reads++; return { data: new Uint8ClampedArray([40, 50, 60, 255]) }; },
        putImageData() {},
      }) };
    },
  });
  const source = new Texture({ source: new CanvasSource({ resource: input as never, resolution: 2 }) });
  const sprite = new Sprite(source), effects = new CanvasEffects();
  effects.apply(sprite, [colorMatrix(10, 0, 0)]);
  const first = sprite.texture, firstSource = first.source;
  assert.notEqual(first, source);
  assert.deepEqual([first.width, first.height, first.source.resolution], [1, 1, 2]);
  effects.apply(sprite, [colorMatrix(10, 0, 0)]);
  assert.equal(sprite.texture, first);
  assert.equal(reads, 1, 'movement with unchanged effects does not read pixels again');
  effects.apply(sprite, [colorMatrix(20, 0, 0)]);
  assert.equal(first.destroyed, true); assert.equal(firstSource.destroyed, true);
  const second = sprite.texture;
  effects.apply(sprite, []);
  assert.equal(sprite.texture, source); assert.equal(second.destroyed, true);
  effects.apply(sprite, [colorMatrix(10, 0, 0)]);
  const last = sprite.texture, lastSource = last.source;
  sprite.destroy();
  assert.equal(last.destroyed, true); assert.equal(lastSource.destroyed, true);
  assert.equal(source.destroyed, false); assert.equal(source.source.destroyed, false);
  source.destroy(true);
});

test('a replaced costume rebuilds Canvas effects even when their values are unchanged', t => {
  const drawn: unknown[] = [];
  stub(t, globalThis, 'document' as never, { createElement: () => ({
    width: 0, height: 0, getContext: () => ({
      drawImage(resource: unknown) { drawn.push(resource); },
      getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, 255]) }), putImageData() {},
    }),
  }) });
  const texture = () => new Texture({ source: new CanvasSource({ resource: { width: 1, height: 1 } as never, resolution: 1 }) });
  const original = texture(), replacement = texture(), sprite = new Sprite(original), effects = new CanvasEffects();
  const matrices = [colorMatrix(10, 0, 0)];
  effects.apply(sprite, matrices);
  const old = sprite.texture;
  sprite.texture = replacement;
  effects.apply(sprite, matrices);
  assert.equal(old.destroyed, true);
  assert.deepEqual(drawn, [original.source.resource, replacement.source.resource]);
  effects.apply(sprite, []);
  assert.equal(sprite.texture, replacement);
  sprite.destroy(); original.destroy(true); replacement.destroy(true);
});

test('large pen groups use Graphics on Canvas and retain mesh batching on GPU', () => {
  for (const canvas of [true, false]) {
    const renderer = new PixiRenderer();
    (renderer as any).canvasEffects = canvas ? new CanvasEffects() : null;
    const node = new Container(), graphics = new Graphics();
    node.addChild(graphics);
    const group = { node, graphics, segments: null, drawn: '' };
    const pieces = Array.from({ length: 20 }, (_, i) => ({
      color: '#ff0000', thickness: 2, opacity: 0, fill: false, points: [0, i, 100, i],
    }));
    (renderer as any).drawPenGroup(group, pieces[0], pieces, 0, pieces.length, pieces.length);
    assert.equal(group.segments === null, canvas);
    assert.equal(graphics.context.instructions.length > 0, canvas);
    node.destroy({ children: true, context: true });
  }
});

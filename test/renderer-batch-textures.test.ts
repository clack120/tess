import test from 'node:test';
import assert from 'node:assert/strict';
import { configureSwiftShaderBatching } from '../packages/vm/src/render/batch-textures.ts';

test('texture batches are limited only for an identifiable SwiftShader renderer', () => {
  const renderer = (name: unknown, limit = 16) => ({
    limits: { maxBatchableTextures: limit },
    gl: {
      getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 123 }),
      getParameter: (key: number) => { assert.equal(key, 123); return name; },
    } as unknown as WebGLRenderingContext,
  });
  for (const [name, before, after] of [
    ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)', 16, 4],
    ['SwiftShader', 2, 2],
    ['Intel Iris Xe Graphics', 16, 16],
    [null, 16, 16],
  ] as const) {
    const result = renderer(name, before);
    configureSwiftShaderBatching(result);
    assert.equal(result.limits.maxBatchableTextures, after);
  }
  const unavailable = renderer('SwiftShader');
  unavailable.gl.getExtension = () => null;
  configureSwiftShaderBatching(unavailable);
  assert.equal(unavailable.limits.maxBatchableTextures, 16);
  unavailable.gl.getExtension = () => { throw new Error('restricted'); };
  configureSwiftShaderBatching(unavailable);
  assert.equal(unavailable.limits.maxBatchableTextures, 16);
});

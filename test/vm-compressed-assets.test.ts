import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { gunzipSync } from '../packages/extension/node_modules/fflate/esm/browser.js';
import { hasCompressedAsset, hasCompressedAssets, unpackAsset } from '../packages/vm/src/web/embedded-assets.ts';

test('compressed optional assets decode lazily and preserve bytes', async () => {
  const globals = globalThis as unknown as { window?: unknown };
  const previous = globals.window;
  const original = Uint8Array.from([0, 1, 2, 127, 128, 255]);
  const assets = { sample: gzipSync(original).toString('base64') };
  globals.window = { __entropyCompressedAssets: assets };
  try {
    assert.equal(hasCompressedAssets(), true);
    assert.equal(hasCompressedAsset('sample'), true);
    assert.equal(hasCompressedAsset('missing'), false);
    const first = unpackAsset('sample');
    assert.equal(unpackAsset('sample'), first);
    assert.deepEqual(await first, original);
    await assert.rejects(unpackAsset('missing'), /내장 AI 파일이 없습니다/);
  } finally { globals.window = previous; }
});

test('compressed assets also work when the browser lacks DecompressionStream', async () => {
  const globals = globalThis as unknown as { window?: unknown; DecompressionStream?: typeof DecompressionStream };
  const previousWindow = globals.window;
  const previousStream = globals.DecompressionStream;
  const original = Uint8Array.from([0, 255, 42, 7]);
  globals.window = { __entropyCompressedAssets: { fallback: gzipSync(original).toString('base64') }, __entropyGunzip: gunzipSync };
  globals.DecompressionStream = undefined;
  try {
    assert.deepEqual(await unpackAsset('fallback'), original);
  } finally {
    globals.window = previousWindow;
    globals.DecompressionStream = previousStream;
  }
});

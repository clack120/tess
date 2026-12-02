import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchPixiAsset, localPixiImageResponse, setLocalPixiImageLookup } from '../packages/vm/src/web/local-pixi-asset.ts';

test('local Pixi images return the same bytes and obey response body consumption', async () => {
  const bytes = Uint8Array.from([4, 9, 16]);
  setLocalPixiImageLookup(url => url === 'image' ? { data: bytes, type: 'image/png' } : undefined);
  try {
    const response = localPixiImageResponse('image')!;
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    const copy = response.clone();
    const image = await response.blob();
    assert.equal(image.type, 'image/png');
    assert.deepEqual([...new Uint8Array(await image.arrayBuffer())], [...bytes]);
    assert.equal(response.bodyUsed, true);
    await assert.rejects(response.blob(), TypeError);
    assert.deepEqual([...new Uint8Array(await copy.arrayBuffer())], [...bytes]);
    assert.equal(localPixiImageResponse('missing'), null);
  } finally { setLocalPixiImageLookup(undefined); }
});

test('locked and aborted image responses do not bypass normal body restrictions', async () => {
  setLocalPixiImageLookup(() => ({ data: Uint8Array.of(1), type: 'image/jpeg' }));
  try {
    const locked = localPixiImageResponse('image')!;
    const reader = locked.body!.getReader();
    await assert.rejects(locked.blob(), TypeError);
    reader.releaseLock();
    // Some runtimes mark a body used even when a locked read rejects.
    const fresh = localPixiImageResponse('image')!;
    assert.deepEqual([...new Uint8Array(await (await fresh.blob()).arrayBuffer())], [1]);
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    assert.throws(() => localPixiImageResponse('image', controller.signal), /cancelled/);
    const pending = new AbortController();
    const response = localPixiImageResponse('image', pending.signal)!;
    pending.abort(new Error('cancelled while reading'));
    await assert.rejects(response.blob(), /cancelled while reading/);
    assert.equal(response.bodyUsed, false);
  } finally { setLocalPixiImageLookup(undefined); }
});

test('non-raster formats keep the standard asset fetch path', () => {
  setLocalPixiImageLookup(() => ({ data: Uint8Array.of(60), type: 'image/svg+xml' }));
  try { assert.equal(localPixiImageResponse('vector'), null); }
  finally { setLocalPixiImageLookup(undefined); }
});

test('Pixi fetch rejects lookup errors and cancellation as promises', async () => {
  setLocalPixiImageLookup(url => { new URL(url); return { data: Uint8Array.of(1), type: 'image/png' }; });
  try {
    await assert.rejects(fetchPixiAsset('not a URL'), TypeError);
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    await assert.rejects(fetchPixiAsset('https://example.test/image.png', controller.signal), /cancelled/);
    const response = await fetchPixiAsset('https://example.test/image.png');
    await response.body!.cancel();
    assert.equal(response.bodyUsed, true);
    await assert.rejects(response.blob(), TypeError);
  } finally { setLocalPixiImageLookup(undefined); }
});

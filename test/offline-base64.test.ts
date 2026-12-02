import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeOfflineBase64 } from '../packages/vm/src/offline/base64.ts';

test('offline binary data is identical with the native decoder and older-browser fallback', () => {
  const inputs = [new Uint8Array(), Uint8Array.from([0, 1, 127, 128, 254, 255]), Uint8Array.from({ length: 1025 }, (_, i) => (i * 251) % 256)];
  const samples = inputs.map(bytes => ({ bytes, base64: Buffer.from(bytes).toString('base64') }));
  for (const { bytes, base64 } of samples) assert.deepEqual(decodeOfflineBase64(base64), bytes);
  const descriptor = Object.getOwnPropertyDescriptor(Uint8Array, 'fromBase64');
  try {
    Object.defineProperty(Uint8Array, 'fromBase64', { value: undefined, configurable: true });
    for (const { bytes, base64 } of samples) assert.deepEqual(decodeOfflineBase64(base64), bytes);
  } finally {
    if (descriptor) Object.defineProperty(Uint8Array, 'fromBase64', descriptor);
    else delete (Uint8Array as typeof Uint8Array & { fromBase64?: unknown }).fromBase64;
  }
});


test('malformed Base64 retains the atob error while accepted padding decodes normally', () => {
  for (const encoded of ['YQ', 'YQ==', 'Y Q==', 'Zh==']) {
    assert.deepEqual(decodeOfflineBase64(encoded), Uint8Array.from(atob(encoded), c => c.charCodeAt(0)));
  }
  for (const encoded of ['a', 'a=', 'Y===', 'YW=', 'YQ=', '-_==', 'AA==junk', 'AAAA=', '====', 'é']) {
    let expected: unknown;
    try { atob(encoded); } catch (error) { expected = error; }
    assert.ok(expected instanceof Error);
    assert.throws(() => decodeOfflineBase64(encoded), error => error instanceof Error && error.name === expected.name);
  }
});

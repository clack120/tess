import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { makeTar } from '../packages/compiler/src/bundle.ts';
import { readArchive, readArchiveBlob } from '../packages/vm/src/offline/archive.ts';

const tar = makeTar([
  { name: 'temp/project.json', data: Buffer.from(JSON.stringify({ objects: [] })) },
  { name: 'temp/한글.png', data: Buffer.from([0, 127, 255]) },
]);
const gzip = new Uint8Array(gzipSync(tar));
const blob = (bytes: Uint8Array) => new Blob([Uint8Array.from(bytes)]);

test('file stream and byte path agree for gzip, plain tar, and short files', async () => {
  for (const bytes of [gzip, new Uint8Array(tar), new Uint8Array(), new Uint8Array([0x1f]), new Uint8Array([0x1f, 0x00])]) {
    assert.deepEqual(await readArchiveBlob(blob(bytes)), await readArchive(bytes));
  }
});

test('gzip file errors remain errors with the stream and fallback paths', async () => {
  for (const bytes of [gzip.subarray(0, 10), new Uint8Array([0x1f, 0x8b, 0, 0])]) {
    await assert.rejects(readArchiveBlob(blob(bytes)));
    const legacy = blob(bytes);
    Object.defineProperty(legacy, 'stream', { value: undefined });
    await assert.rejects(readArchiveBlob(legacy));
  }
});

test('unavailable or failed file streams retry through the original path', async () => {
  for (const stream of [undefined, () => { throw new Error('stream unavailable'); },
    () => new ReadableStream<Uint8Array>({ start(controller) { controller.error(new Error('stream failed')); } })]) {
    const file = blob(gzip);
    Object.defineProperty(file, 'stream', { value: stream });
    assert.deepEqual(await readArchiveBlob(file), await readArchive(gzip));
  }
});

test('aborting an in-flight file stream cancels it without retrying', async () => {
  const file = blob(gzip);
  const controller = new AbortController();
  let canceled = false;
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  Object.defineProperty(file, 'stream', { value: () => new ReadableStream<Uint8Array>({
    start() { started(); }, cancel() { canceled = true; },
  }) });
  Object.defineProperty(file, 'arrayBuffer', { value: () => { throw new Error('must not retry'); } });
  const result = readArchiveBlob(file, controller.signal);
  await ready;
  controller.abort();
  await assert.rejects(result, error => error instanceof Error && error.name === 'AbortError');
  assert.equal(canceled, true);
});

test('an already canceled open never reads the file', async () => {
  const file = blob(gzip);
  const controller = new AbortController(); controller.abort();
  Object.defineProperty(file, 'slice', { value: () => { throw new Error('must not read'); } });
  await assert.rejects(readArchiveBlob(file, controller.signal), error => error instanceof Error && error.name === 'AbortError');
});

test('a browser without gzip decompression keeps the existing explanatory error', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'DecompressionStream');
  try {
    Object.defineProperty(globalThis, 'DecompressionStream', { value: undefined, configurable: true });
    await assert.rejects(readArchiveBlob(blob(gzip)), /gzip 압축 해제를 지원하지 않습니다/);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'DecompressionStream', descriptor);
    else delete (globalThis as { DecompressionStream?: unknown }).DecompressionStream;
  }
});

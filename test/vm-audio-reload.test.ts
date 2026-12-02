import test from 'node:test';
import assert from 'node:assert/strict';
import { WebAudioEngine } from '../packages/vm/src/audio/sound.ts';
import type { Sound } from '../packages/vm/src/runtime/model.ts';

const sound = (id: string): Sound => ({ id, name: id, fileurl: `https://example.invalid/${id}`, duration: 1 } as Sound);
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function context(decode: (bytes: ArrayBuffer) => Promise<AudioBuffer>): AudioContext {
  return { destination: {}, state: 'running', createGain: () => ({ gain: { value: 1 }, connect() {} }),
    decodeAudioData: decode, close: async () => {} } as unknown as AudioContext;
}

test('replacing a project stops stale sound preloads and keeps a shared pending sound', async () => {
  const originalFetch = globalThis.fetch;
  const requests = new Map<string, { signal: AbortSignal; response: ReturnType<typeof deferred<Response>> }>();
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
    const response = deferred<Response>();
    const signal = init!.signal!;
    requests.set(String(url), { signal, response });
    return new Promise<Response>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      response.promise.then(resolve);
    });
  }) as typeof fetch;
  const engine = new WebAudioEngine(undefined, context(async () => ({ duration: 1 }) as AudioBuffer));
  try {
    const old = sound('old'), shared = sound('shared'), never = sound('never'), added = sound('added');
    engine.retain([old, shared, never]);
    let oldReports = 0, newReports = 0;
    const oldPreload = engine.preload([old, shared, never], 2, () => { oldReports++; });
    engine.retain([shared, added]);
    assert.equal(requests.get(old.fileurl)!.signal.aborted, true);
    assert.equal(requests.get(shared.fileurl)!.signal.aborted, false);
    const newPreload = engine.preload([shared, added], 2, () => { newReports++; });
    requests.get(shared.fileurl)!.response.resolve(new Response(new Uint8Array([1])));
    requests.get(added.fileurl)!.response.resolve(new Response(new Uint8Array([2])));
    await Promise.all([oldPreload, newPreload]);
    assert.equal(oldReports, 0);
    assert.equal(newReports, 2);
    assert.equal(requests.has(never.fileurl), false);
    const cache = (engine as unknown as { buffers: Map<string, AudioBuffer> }).buffers;
    assert.deepEqual([...cache.keys()].sort(), [shared.fileurl, added.fileurl].sort());
  } finally { engine.close(); globalThis.fetch = originalFetch; }
});

test('a removed sound whose decode finishes late cannot repopulate the cache or replace a new load', async () => {
  const originalFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = (async () => { fetches++; return new Response(new Uint8Array([1])); }) as typeof fetch;
  const firstDecode = deferred<AudioBuffer>();
  const decoding = deferred<void>();
  const engine = new WebAudioEngine(undefined, context(async () => {
    if (fetches === 1) { decoding.resolve(); return firstDecode.promise; }
    return { duration: 2 } as AudioBuffer;
  }));
  try {
    const old = sound('same');
    engine.retain([old]);
    const oldPreload = engine.preload([old]);
    await decoding.promise;
    engine.retain([]);
    engine.retain([old]);
    const newPreload = engine.preload([old]);
    await newPreload;
    firstDecode.resolve({ duration: 1 } as AudioBuffer);
    await oldPreload;
    const cache = (engine as unknown as { buffers: Map<string, AudioBuffer> }).buffers;
    assert.equal(fetches, 2);
    assert.equal(cache.get(old.fileurl)?.duration, 2);
  } finally { engine.close(); globalThis.fetch = originalFetch; }
});

test('a pending untracked sound survives project replacement without caching removed audio', async () => {
  const originalFetch = globalThis.fetch;
  const response = deferred<Response>();
  let fetchSignal: AbortSignal | undefined;
  globalThis.fetch = ((_url: string | URL | Request, init?: RequestInit) => {
    fetchSignal = init?.signal ?? undefined;
    return response.promise;
  }) as typeof fetch;
  let started = 0;
  const audio = context(async () => ({ duration: 1 }) as AudioBuffer) as unknown as Record<string, unknown>;
  audio.currentTime = 0;
  audio.createBufferSource = () => ({ playbackRate: { value: 1 }, connect() {}, start() { started++; }, stop() {}, disconnect() {} });
  const engine = new WebAudioEngine(undefined, audio as unknown as AudioContext);
  try {
    const old = sound('untracked');
    engine.retain([old]);
    engine.play(old, '', 0, undefined, false);
    engine.retain([]);
    assert.equal(fetchSignal?.aborted, false);
    response.resolve(new Response(new Uint8Array([1])));
    for (let i = 0; i < 30 && !started; i++) await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(started, 1);
    const cache = (engine as unknown as { buffers: Map<string, AudioBuffer> }).buffers;
    assert.equal(cache.has(old.fileurl), false);
  } finally { engine.close(); globalThis.fetch = originalFetch; }
});

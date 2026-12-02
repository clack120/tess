import test from 'node:test';
import assert from 'node:assert/strict';
import { stub } from './stub.ts';
import { WebAudioEngine } from '../packages/vm/src/audio/sound.ts';

function setup(t: any, fetchFile: (input?: unknown, options?: RequestInit) => Promise<Response>, initialState = 'running',
  readBuffer?: ConstructorParameters<typeof WebAudioEngine>[0]) {
  const contexts: any[] = [];
  const decodes: Array<{ bytes: ArrayBuffer; resolve: (value: AudioBuffer) => void }> = [];
  const sources: any[] = [];
  let hold = false;
  class Context {
    state = initialState;
    resumes = 0;
    currentTime = 0;
    destination = {};
    constructor() { contexts.push(this); }
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    createBufferSource() {
      const node = { buffer: null, playbackRate: { value: 1 }, stopped: false,
        connect() {}, start() {}, stop(when?: number) { if (when === undefined) this.stopped = true; }, onended: null };
      sources.push(node); return node;
    }
    decodeAudioData(bytes: ArrayBuffer) {
      const buffer = { bytes, duration: 1 } as unknown as AudioBuffer;
      if (!hold) { decodes.push({ bytes, resolve() {} }); return Promise.resolve(buffer); }
      return new Promise<AudioBuffer>(resolve => decodes.push({ bytes, resolve }));
    }
    close() { this.state = 'closed'; return Promise.resolve(); }
    resume() { this.resumes++; this.state = 'running'; return Promise.resolve(); }
    suspend() { this.state = 'suspended'; return Promise.resolve(); }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: Context });
  stub(t, globalThis, 'fetch', fetchFile);
  const engine = new WebAudioEngine(readBuffer);
  t.after(() => {
    engine.close();
    if (original) Object.defineProperty(globalThis, 'AudioContext', original);
    else delete (globalThis as any).AudioContext;
  });
  return { engine, contexts, decodes, sources, hold: () => { hold = true; } };
}
const sound = (id: string, url: string) => ({ id, name: id, fileurl: url, duration: 1 });
const bytes = () => Promise.resolve(new Response(new Uint8Array([1, 2, 3])));

test('the editor can share decoded native buffers without downloading or decoding them a second time', async t => {
  const native = { duration: 1 } as AudioBuffer;
  const { engine, decodes, contexts, sources } = setup(t, () => { throw new Error('duplicate download'); }, 'suspended', () => native);
  await engine.preload([sound('a', '/native.wav'), sound('alias', '/native.wav')]);
  assert.equal(decodes.length, 0); assert.equal(contexts.length, 1);
  engine.unlock(); assert.equal(contexts[0].resumes, 1, 'the playback context exists before the start gesture');
  engine.play(sound('a', '/native.wav'), 'actor');
  assert.equal(sources[0].buffer, native);
});

test('a replaced native audio host falls back to the normal download path', async t => {
  let requests = 0;
  const { engine, decodes } = setup(t, () => { requests++; return bytes(); }, 'running', () => { throw new Error('queue replaced'); });
  await engine.preload([sound('a', '/new.wav')]);
  assert.equal(requests, 1); assert.equal(decodes.length, 1);
});

test('preloading does not repeatedly resume suspended audio, and input unlock recovers Safari interruptions', async t => {
  const { engine, contexts, sources } = setup(t, bytes, 'suspended');
  await engine.preload(Array.from({ length: 40 }, (_, i) => sound(String(i), `/${i}.wav`)));
  const context = contexts[0];
  assert.equal(context.resumes, 0, 'background decoding does not consume or queue resume attempts');
  engine.unlock(); assert.equal(context.resumes, 1); assert.equal(context.state, 'running');
  context.state = 'interrupted';
  engine.play(sound('0', '/0.wav'), 'actor');
  assert.equal(context.resumes, 2); assert.equal(sources.length, 1);
  engine.pause(); context.state = 'interrupted';
  engine.unlock(); assert.equal(context.resumes, 2, 'input does not undo an intentional project pause');
  engine.resume(); assert.equal(context.resumes, 3);
  engine.close(); engine.unlock(); assert.equal(contexts.length, 1, 'unlock does not create contexts after disposal');
});

test('audio shares downloads and decoded buffers by URL while keeping playback instances separate', async t => {
  let requests = 0, progress = 0;
  const { engine, decodes, sources } = setup(t, () => { requests++; return bytes(); });
  const sounds = Array.from({ length: 40 }, (_, i) => sound(String(i), `/${i % 2}.wav`));
  await engine.preload(sounds, 6, () => progress++);
  assert.equal(requests, 2); assert.equal(decodes.length, 2); assert.equal(progress, 40);
  engine.play(sounds[0]!, 'first'); engine.play(sounds[2]!, 'second'); engine.playBgm(sounds[4]!);
  assert.equal(sources.length, 3);
  assert.equal(sources[0].buffer, sources[1].buffer);
  assert.equal(sources[1].buffer, sources[2].buffer);
  engine.stopEntity('first');
  assert.equal(sources[0].stopped, true); assert.equal(sources[1].stopped, false);
  engine.stopAll();
  assert.equal(sources[1].stopped, true); assert.equal(sources[2].stopped, false);
  assert.equal(requests, 2);
});

test('editor asset updates keep unchanged decoded sounds and discard removed buffers', async t => {
  let requests = 0;
  const { engine, decodes } = setup(t, () => { requests++; return bytes(); });
  const first = sound('first', '/first.wav'), second = sound('second', '/second.wav');
  await engine.preload([first, second]);
  const cached = (engine as any).buffers.get('/first.wav');
  engine.retain([first, sound('second', '/new.wav')]);
  await engine.preload([first, sound('second', '/new.wav')]);
  assert.equal(requests, 3); assert.equal(decodes.length, 3);
  assert.equal((engine as any).buffers.get('/first.wav'), cached);
  assert.equal((engine as any).buffers.has('/second.wav'), false);
  assert.equal((engine as any).buffers.size, 2);
  engine.retain([]); assert.equal((engine as any).buffers.size, 0);
});

test('zero-duration sounds are skipped without requests or playback, even when their URL is cached', async t => {
  let requests = 0;
  const { engine, contexts, sources } = setup(t, () => { requests++; return bytes(); });
  const placeholder = { ...sound('placeholder', '/tone.wav'), duration: 0 };
  const progress: boolean[] = [];
  await engine.preload([placeholder, { ...placeholder, fileurl: '/uploads///.mp3' }], 6, ok => progress.push(ok));
  assert.equal(requests, 0);
  assert.equal(contexts.length, 0);
  assert.deepEqual(progress, [true, true]);
  engine.play(placeholder, 'actor');
  engine.playBgm(placeholder);
  assert.equal(contexts.length, 0);

  const valid = sound('valid', '/tone.wav');
  await engine.preload([valid]);
  engine.play(valid, 'actor');
  engine.playBgm(valid);
  assert.equal(sources.length, 2);
  engine.play(placeholder, 'actor');
  engine.playBgm(placeholder);
  assert.equal(sources.length, 2);
  assert.equal(sources[0].stopped, false);
  assert.equal(sources[1].stopped, true, 'an unregistered BGM still stops the previous track in Entry');
  assert.equal(requests, 1);
});

test('audio rejects failed HTTP responses before decoding and allows a later retry', async t => {
  let requests = 0;
  const { engine, decodes } = setup(t, () => ++requests === 1
    ? Promise.resolve(new Response('not audio', { status: 404 })) : bytes());
  await engine.preload([sound('a', '/sound.wav')]);
  assert.equal(decodes.length, 0);
  await engine.preload([sound('b', '/sound.wav')]);
  assert.equal(requests, 2); assert.equal(decodes.length, 1);
});

test('audio waits out a rate limit within the same load', async t => {
  let requests = 0;
  const { engine, decodes } = setup(t, () => ++requests === 1
    ? Promise.resolve(new Response('slow down', { status: 429, headers: { 'retry-after': '0.01' } })) : bytes());
  let ok: boolean | undefined;
  await engine.preload([sound('a', '/sound.wav')], 6, loaded => { ok = loaded; });
  assert.equal(requests, 2); assert.equal(decodes.length, 1); assert.equal(ok, true);
});

test('closing audio discards old decodes without replacing or deleting a new in-flight load', async t => {
  let requests = 0;
  const { engine, decodes, sources, hold } = setup(t, () => { requests++; return bytes(); });
  hold();
  const first = engine.preload([sound('a', '/same.wav')]);
  while (decodes.length < 1) await new Promise(resolve => setImmediate(resolve));
  engine.close();
  const second = engine.preload([sound('b', '/same.wav')]);
  while (decodes.length < 2) await new Promise(resolve => setImmediate(resolve));
  decodes[0]!.resolve({ tag: 'old' } as never); await first;
  const third = engine.preload([sound('c', '/same.wav')]);
  assert.equal(requests, 2);
  const fresh = { tag: 'fresh', duration: 1 } as unknown as AudioBuffer;
  decodes[1]!.resolve(fresh); await Promise.all([second, third]);
  engine.play(sound('c', '/same.wav'), 'actor');
  assert.equal(sources[0].buffer, fresh);
  assert.equal(requests, 2);
});

test('individual playback stops cancel pending loads and stop only the requested instance', async t => {
  const { engine, decodes, sources, hold } = setup(t, bytes);
  hold();
  const tone = sound('tone', '/tone.wav');
  const cancelled = engine.play(tone, 'actor');
  const active = engine.play(tone, 'actor');
  cancelled?.();
  while (!decodes.length) await new Promise(resolve => setImmediate(resolve));
  decodes[0]!.resolve({ duration: 1 } as AudioBuffer);
  await engine.preload([tone]);
  assert.equal(sources.length, 1);
  engine.play(tone, 'actor');
  active?.();
  assert.equal(sources[0].stopped, true);
  assert.equal(sources[1].stopped, false);
});

test('closing during preload aborts requests without restarting audio for the remaining queue', async t => {
  let requests = 0;
  const { engine, contexts } = setup(t, (_, options) => {
    requests++;
    return new Promise<Response>((_, reject) => options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason), { once: true }));
  });
  const loading = engine.preload(Array.from({ length: 40 }, (_, i) => sound(String(i), `/${i}.wav`)), 2);
  assert.equal(requests, 2);
  engine.close(); await loading;
  assert.equal(requests, 2); assert.equal(contexts.length, 1);
  assert.equal(contexts[0].state, 'closed');
});

test('large identical URLs decode once while fetch, playback and stops remain independent', async t => {
  const counts = new Map<string, number>();
  const payload = new Uint8Array(1024 * 1024); payload[12] = 7;
  const { engine, decodes, sources } = setup(t, async input => {
    const url = String(input); counts.set(url, (counts.get(url) ?? 0) + 1);
    if (url === '/failed') return new Response(null, { status: 404 });
    const value = payload.slice(); if (url === '/different') value[20] = 9;
    return new Response(value);
  });
  const first = sound('first', '/first'), second = sound('second', '/second'), different = sound('different', '/different');
  await engine.preload([first, second, different, sound('failed', '/failed')]);
  assert.equal(counts.size, 4);
  assert.equal(decodes.length, 2);
  engine.play(first, 'first'); engine.play(second, 'second');
  assert.equal(sources.length, 2); assert.equal(sources[0].buffer, sources[1].buffer);
  engine.stopEntity('first'); assert.equal(sources[0].stopped, true); assert.equal(sources[1].stopped, false);
  engine.retain([second]);
  assert.equal((engine as any).buffers.has('/first'), false);
  assert.equal((engine as any).buffers.has('/second'), true);
  assert.equal((engine as any).sharedDecodeBytes, 0);
});

test('shared large decode keeps pending playback cancellation local to each entity', async t => {
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  let finishDigests!: () => void; let digested = 0;
  const bothDigested = new Promise<void>(resolve => { finishDigests = resolve; });
  stub(t, crypto.subtle, 'digest', async (...args: Parameters<SubtleCrypto['digest']>) => { const result = await digest(...args); if (++digested === 2) finishDigests(); return result; });
  const payload = new Uint8Array(1024 * 1024); payload[4] = 42;
  const { engine, decodes, sources, hold } = setup(t, async () => new Response(payload.slice()));
  hold();
  const first = sound('first', '/shared-one'), second = sound('second', '/shared-two');
  engine.play(first, 'first'); engine.play(second, 'second');
  for (let i = 0; i < 100 && decodes.length === 0; i++) await new Promise(r => setTimeout(r, 2));
  assert.equal(decodes.length, 1);
  await bothDigested; await Promise.resolve();
  engine.stopEntity('first');
  decodes[0]!.resolve({ duration: 1 } as AudioBuffer);
  for (let i = 0; i < 100 && sources.length === 0; i++) await new Promise(r => setTimeout(r, 2));
  assert.equal(decodes.length, 1); assert.equal(sources.length, 1);
});

test('hash collisions never share unequal audio bytes', async t => {
  stub(t, crypto.subtle, 'digest', async () => new Uint8Array(32).buffer);
  const { engine, decodes } = setup(t, async input => {
    const bytes = new Uint8Array(1024 * 1024); bytes[100] = String(input) === '/one' ? 1 : 2;
    return new Response(bytes);
  });
  await engine.preload([sound('one', '/one'), sound('two', '/two')]);
  assert.equal(decodes.length, 2);
});

test('shared decode compares the final bytes as well as full words', async t => {
  stub(t, crypto.subtle, 'digest', async () => new Uint8Array(32).buffer);
  const { engine, decodes } = setup(t, async input => {
    const bytes = new Uint8Array(1024 * 1024 + 3);
    if (String(input) === '/tail') bytes[bytes.length - 1] = 1;
    if (String(input) === '/word') bytes[bytes.length - 4] = 1;
    return new Response(bytes);
  });
  await engine.preload(['/same', '/copy', '/tail', '/word'].map(url => sound(url, url)));
  assert.equal(decodes.length, 3);
});

test('closing while hashing cannot decode or retain the removed sound', async t => {
  let resolveDigest!: (value: ArrayBuffer) => void;
  let digestStarted!: () => void;
  const started = new Promise<void>(resolve => { digestStarted = resolve; });
  stub(t, crypto.subtle, 'digest', () => { digestStarted(); return new Promise<ArrayBuffer>(resolve => { resolveDigest = resolve; }); });
  const { engine, decodes } = setup(t, async () => new Response(new Uint8Array(1024 * 1024)));
  const pending = engine.preload([sound('one', '/one')]);
  await started; engine.close(); resolveDigest(new Uint8Array(32).buffer); await pending;
  assert.equal(decodes.length, 0);
  assert.equal((engine as any).sharedDecodeBytes, 0);
  assert.equal((engine as any).buffers.size, 0);
});

test('removing one URL during a shared decode does not cancel the other', async t => {
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  let finishDigests!: () => void; let digested = 0;
  const bothDigested = new Promise<void>(resolve => { finishDigests = resolve; });
  stub(t, crypto.subtle, 'digest', async (...args: Parameters<SubtleCrypto['digest']>) => { const result = await digest(...args); if (++digested === 2) finishDigests(); return result; });
  const payload = new Uint8Array(1024 * 1024); payload[7] = 31;
  const { engine, decodes, hold } = setup(t, async () => new Response(payload.slice()));
  hold();
  const first = sound('first', '/remove'), second = sound('second', '/keep');
  engine.retain([first, second]);
  const pending = engine.preload([first, second]);
  for (let i = 0; i < 100 && decodes.length === 0; i++) await new Promise(r => setTimeout(r, 2));
  assert.equal(decodes.length, 1);
  await bothDigested; await Promise.resolve();
  engine.retain([second]);
  decodes[0]!.resolve({ duration: 1 } as AudioBuffer);
  await pending;
  assert.equal(decodes.length, 1);
  assert.equal((engine as any).buffers.has('/remove'), false);
  assert.equal((engine as any).buffers.has('/keep'), true);
});

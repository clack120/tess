import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserVideoInput } from '../packages/vm/src/web/video-input.ts';

test('video display mirrors by default, applies flips and transparency, and closes on reset', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const stream = { getTracks: () => [{ stop() {} }] } as unknown as MediaStream;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async () => stream } } });
  try {
    const video = { srcObject: null, play: async () => {} } as unknown as HTMLVideoElement;
    const events: Array<[boolean, boolean, boolean, number]> = [];
    const camera = new BrowserVideoInput(video, (image, h, v, value) => events.push([image === video, h, v, value]));
    await camera.open();
    assert.deepEqual(events.at(-1), [false, true, false, 50]);
    camera.show(); assert.deepEqual(events.at(-1), [true, true, false, 50]);
    camera.flip('hflip'); camera.flip('vflip'); camera.opacity(75);
    assert.deepEqual(events.at(-1), [true, false, true, 75]);
    camera.close(); camera.show(); await camera.open();
    assert.deepEqual(events.at(-1), [true, true, false, 75]);
    camera.reset(); camera.show(); await camera.open();
    assert.deepEqual(events.at(-1), [true, true, false, 50]);
    camera.close();
  } finally { if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor); else Reflect.deleteProperty(globalThis, 'navigator'); }
});

test('camera opens only on request, shares an in-flight request, and releases tracks on close', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let resolve!: (value: MediaStream) => void;
  let calls = 0; let stopped = 0;
  const stream = { getTracks: () => [{ stop: () => { stopped++; } }] } as unknown as MediaStream;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: (constraints: MediaStreamConstraints) => {
    calls++; assert.deepEqual(constraints, { video: { width: 640, height: 360 }, audio: false });
    return new Promise<MediaStream>(done => { resolve = done; });
  } } } });
  try {
    const video = { srcObject: null, play: async () => {} } as unknown as HTMLVideoElement;
    const camera = new BrowserVideoInput(video);
    assert.equal(calls, 0);
    const first = camera.open(), second = camera.open();
    assert.equal(calls, 1);
    resolve(stream); await Promise.all([first, second]);
    assert.equal(camera.isOpen, true); assert.equal(video.srcObject, stream);
    await camera.open(); assert.equal(calls, 1);
    camera.close(); assert.equal(stopped, 1); assert.equal(video.srcObject, null);
    camera.close(); assert.equal(stopped, 1);
  } finally { if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor); else Reflect.deleteProperty(globalThis, 'navigator'); }
});

test('a camera permission result arriving after close is discarded and its track stopped', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let resolve!: (value: MediaStream) => void; let stopped = 0;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: () => new Promise<MediaStream>(done => { resolve = done; }) } } });
  try {
    const video = { srcObject: null, play: async () => assert.fail('closed request must not play') } as unknown as HTMLVideoElement;
    const camera = new BrowserVideoInput(video); const opening = camera.open('cam'); camera.close();
    resolve({ getTracks: () => [{ stop: () => { stopped++; } }] } as unknown as MediaStream);
    await opening; assert.equal(stopped, 1); assert.equal(camera.isOpen, false); assert.equal(video.srcObject, null);
  } finally { if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor); else Reflect.deleteProperty(globalThis, 'navigator'); }
});

test('media pipe waits for initialization but does not wait for the camera stream', async () => {
  const { Vm } = await import('@entropy/vm');
  let opens = 0, closes = 0;
  let releaseInit!: () => void, releaseStream!: () => void;
  const init = new Promise<void>(resolve => { releaseInit = resolve; });
  const stream = new Promise<void>(resolve => { releaseStream = resolve; });
  const videoInput = { initialize: async () => { await init; }, open: async () => { opens++; await stream; }, close: () => { closes++; } };
  const b = (type: string, params: unknown[] = []) => ({ type, params, statements: [] });
  const vm = new Vm({ videoInput });
  vm.load({ scenes: [{ id: 's', name: 's' }], variables: [{ id: 'out', name: 'out', value: 0 }],
    messages: [], functions: [], objects: [{ id: 'o', name: 'o', scene: 's', entity: {},
      script: [[b('when_run_button_click'), b('media_pipe_video_screen', ['on']), b('set_variable', ['out', 1])]] }] } as never);
  assert.equal(opens, 0);
  vm.start(); vm.tick(); assert.equal(opens, 0); assert.equal(vm.variables[0]!.value, 0);
  releaseInit();
  for (let i = 0; i < 10 && Number(vm.variables[0]!.value) !== 1; i++) { await new Promise(resolve => setTimeout(resolve, 0)); vm.tick(); }
  assert.equal(opens, 1); assert.equal(vm.variables[0]!.value, 1); assert.deepEqual(vm.errors, []);
  releaseStream();
  vm.stop(); assert.equal(closes, 1);
});

test('camera initialization requests permission once and discards its temporary stream', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let calls = 0, stops = 0;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    permissions: { query: async () => ({ state: 'prompt' }) },
    mediaDevices: { getUserMedia: async () => { calls++; return { getTracks: () => [{ stop: () => { stops++; } }] }; },
      enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'camera' }] },
  } });
  try {
    const camera = new BrowserVideoInput({} as HTMLVideoElement);
    await Promise.all([camera.initialize(), camera.initialize()]);
    assert.equal(calls, 1); assert.equal(stops, 1); assert.equal(camera.isOpen, false);
  } finally { if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor); else Reflect.deleteProperty(globalThis, 'navigator'); }
});

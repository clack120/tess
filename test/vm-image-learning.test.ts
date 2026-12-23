import test from 'node:test';
import assert from 'node:assert/strict';
import { ImageLearning, type ImageTensor, type ImageTensorFlow } from '../packages/vm/src/runtime/image-learning.ts';

test('image inference normalizes pixels, reads sorted class probabilities, and disposes tensors', async () => {
  const calls: string[] = [];
  const tensor: ImageTensor = {
    toFloat() { calls.push('float'); return this; },
    sub() { calls.push('subtract'); return this; },
    div() { calls.push('divide'); return this; },
    expandDims(axis) { calls.push(`expand:${axis}`); return this; },
    async data() { return [0.25, 0.5, 0.25]; },
    dispose() { calls.push('dispose'); },
  };
  const tf: ImageTensorFlow = {
    async loadLayersModel(url) { calls.push(url); return { predict(input) { assert.equal(input, tensor); return { ...tensor, dispose: () => calls.push('output-dispose') }; }, dispose() { calls.push('model-dispose'); } }; },
    scalar(value) { calls.push(`scalar:${value}`); return tensor; },
    tidy(operation) { calls.push('tidy'); return operation(); },
    browser: { fromPixels() { calls.push('pixels'); return tensor; } },
  };
  const classifier = new ImageLearning(tf, ['first', 'second']);
  assert.equal(classifier.isLoaded, false);
  await classifier.load('/model.json');
  const result = await classifier.predict({} as HTMLCanvasElement);
  assert.deepEqual(result, [ { className: 'second', probability: 0.5 }, { className: 'first', probability: 0.25 }, { className: 2, probability: 0.25 } ]);
  assert.deepEqual(calls.slice(1), ['tidy', 'scalar:127.5', 'pixels', 'float', 'subtract', 'divide', 'expand:0', 'dispose', 'output-dispose']);
  classifier.setResult(result);
  assert.equal(classifier.getResult().className, 'second');
  assert.equal(classifier.getResult(0).probability, 0.25);
  classifier.dispose();
  assert.equal(classifier.isLoaded, false);
  assert.deepEqual(classifier.getResult(), { className: '', probability: 0 });
  assert.equal(calls.at(-1), 'model-dispose');
});

test('image inference disposes input even if the model fails', async () => {
  let released = false;
  const tensor = { toFloat() { return this; }, sub() { return this; }, div() { return this; }, expandDims() { return this; }, async data() { return []; }, dispose() { released = true; } } as ImageTensor;
  const tf: ImageTensorFlow = { async loadLayersModel() { return { predict() { throw new Error('model failure'); }, dispose() {} }; }, scalar: () => tensor, tidy: fn => fn(), browser: { fromPixels: () => tensor } };
  const classifier = new ImageLearning(tf, []);
  await classifier.load('/model.json');
  await assert.rejects(classifier.predict({} as HTMLCanvasElement), /model failure/);
  assert.equal(released, true);
});

test('continuous image inference uses the existing video, waits for a loaded model, and stops scheduling', async () => {
  const { ImageLearningCamera } = await import('../packages/vm/src/web/image-learning.ts');
  const saved = { document: globalThis.document, requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame };
  let callback: FrameRequestCallback | undefined;
  let cancelled = 0, drew = 0;
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: () => { drew++; } }) };
  Object.assign(globalThis, {
    document: { createElement: () => canvas },
    requestAnimationFrame: (fn: FrameRequestCallback) => { callback = fn; return 13; },
    cancelAnimationFrame: (id: number) => { cancelled = id; },
  });
  try {
    let loaded = false, result: unknown = null, count = 0;
    const classifier = { get isLoaded() { return loaded; }, async predict() { count++; return [{ className: 'a', probability: 1 }]; }, setResult(value: unknown) { result = value; }, clearResult() { result = null; } };
    const video = {} as CanvasImageSource;
    const camera = new ImageLearningCamera(classifier as unknown as ImageLearning, () => video, () => true);
    assert.equal(camera.start(), false);
    loaded = true;
    assert.equal(camera.start(), true);
    assert.equal(camera.start(), false);
    assert.equal(canvas.width, 224);
    assert.equal(canvas.height, 224);
    callback!(0); await Promise.resolve();
    assert.equal(drew, 1); assert.equal(count, 1);
    assert.deepEqual(result, [{ className: 'a', probability: 1 }]);
    camera.stop();
    assert.equal(cancelled, 13); assert.equal(result, null);
  } finally { Object.assign(globalThis, saved); }
});

test('Entry lets an already running camera prediction complete after capture stops', async () => {
  const { ImageLearningCamera } = await import('../packages/vm/src/web/image-learning.ts');
  const saved = { document: globalThis.document, requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame };
  let scheduled: FrameRequestCallback | undefined;
  let complete!: (value: Array<{ className: string; probability: number }>) => void;
  let result: unknown = null;
  const classifier = { isLoaded: true, labels: ['a'], predict: () => new Promise(resolve => { complete = resolve; }),
    setResult(value: unknown) { result = value; }, clearResult() { result = null; } };
  Object.assign(globalThis, { document: { createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {} }) }) },
    requestAnimationFrame: (callback: FrameRequestCallback) => { scheduled = callback; return 1; }, cancelAnimationFrame() {} });
  try {
    const camera = new ImageLearningCamera(classifier as unknown as ImageLearning, () => ({} as CanvasImageSource), () => true);
    assert.equal(camera.start(), true);
    scheduled!(0);
    camera.stop();
    assert.equal(result, null);
    complete([{ className: 'a', probability: 1 }]);
    await Promise.resolve();
    assert.deepEqual(result, [{ className: 'a', probability: 1 }]);
  } finally { Object.assign(globalThis, saved); }
});

test('Entry keeps the prediction flag after an animation frame encounters a paused engine', async () => {
  const { ImageLearningCamera } = await import('../packages/vm/src/web/image-learning.ts');
  const saved = { document: globalThis.document, requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame };
  let scheduled: FrameRequestCallback | undefined;
  let schedules = 0;
  let running = true;
  const classifier = { isLoaded: true, labels: [], clearResult() {} };
  Object.assign(globalThis, { document: { createElement: () => ({ width: 0, height: 0 }) },
    requestAnimationFrame: (callback: FrameRequestCallback) => { schedules++; scheduled = callback; return schedules; }, cancelAnimationFrame() {} });
  try {
    const camera = new ImageLearningCamera(classifier as unknown as ImageLearning, () => null, () => running);
    assert.equal(camera.start(), true);
    running = false;
    scheduled!(0);
    assert.equal(schedules, 1);
    running = true;
    assert.equal(camera.start(), false);
    camera.stop();
    assert.equal(camera.start(), true);
  } finally { Object.assign(globalThis, saved); }
});

test('image capture and classification blocks use the supplied host and clear it on stop', async () => {
  const { Vm } = await import('@entropy/vm');
  const block = (type: string, params: unknown[] = []) => ({ type, params, statements: [] });
  let starts = 0, stops = 0;
  const host = { labels: ['a'], start: () => { starts++; return true; }, stop: () => { stops++; }, getResult: () => ({ className: 'a', probability: 0.75 }) };
  const vm = new Vm({ imageLearning: host });
  vm.load({ scenes: [{ id: 's', name: 's' }], variables: [{ id: 'out', name: 'out', value: '-' }], messages: [], functions: [], learning: { type: 'image' },
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[block('when_run_button_click'), block('video_capture_for_image_test', ['start']), block('set_variable', ['out', block('test_result')])]] }] } as never);
  vm.start(); vm.tick();
  assert.equal(starts, 1);
  assert.equal(vm.variables[0]!.value, 'a');
  assert.deepEqual(vm.errors, []);
  const beforeStop = stops;
  vm.stop(); assert.equal(stops, beforeStop + 1);
});

test('image block reports the missing host rather than silently returning a prediction', async () => {
  const { Vm } = await import('@entropy/vm');
  const block = (type: string, params: unknown[] = []) => ({ type, params, statements: [] });
  const vm = new Vm();
  vm.load({ scenes: [{ id: 's', name: 's' }], variables: [], messages: [], functions: [], learning: { type: 'image' },
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[block('when_run_button_click'), block('video_capture_for_image_test', ['start'])]] }] } as never);
  vm.start(); vm.tick();
  assert.match(vm.errors[0]?.message ?? '', /카메라 호스트/);
});

test('image input waits for its host and the following block reads the resulting prediction', async () => {
  const { Vm } = await import('@entropy/vm');
  const block = (type: string, params: unknown[] = []) => ({ type, params, statements: [] });
  let finish!: () => void;
  let result = '';
  const host = { labels: ['cat'], start: () => true, stop: () => {},
    getResult: () => ({ className: result, probability: 1 }),
    openInput: async (_signal: AbortSignal) => { await new Promise<void>(resolve => { finish = resolve; }); result = 'cat'; } };
  const vm = new Vm({ imageLearning: host });
  vm.load({ scenes: [{ id: 's', name: 's' }], variables: [{ id: 'out', name: 'out', value: '-' }], messages: [], functions: [], learning: { type: 'image' },
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[block('when_run_button_click'), block('insert_data_for_test'), block('set_variable', ['out', block('test_result')])]] }] } as never);
  vm.start(); vm.tick();
  assert.equal(vm.variables[0]!.value, '-');
  finish();
  for (let i = 0; i < 10 && vm.variables[0]!.value === '-'; i++) { await new Promise(resolve => setTimeout(resolve, 0)); vm.tick(); }
  assert.equal(vm.variables[0]!.value, 'cat');
  assert.deepEqual(vm.errors, []);
  assert.equal(vm.unknownBlocks.size, 0);
});

test('stopping an image input aborts its dialog and prevents its old thread continuing', async () => {
  const { Vm } = await import('@entropy/vm');
  const block = (type: string, params: unknown[] = []) => ({ type, params, statements: [] });
  let signal: AbortSignal | undefined;
  let finish!: () => void;
  const host = { labels: [], start: () => true, stop: () => {}, getResult: () => ({ className: '', probability: 0 }),
    openInput: (input: AbortSignal) => { signal = input; return new Promise<void>(resolve => { finish = resolve; }); } };
  const vm = new Vm({ imageLearning: host });
  vm.load({ scenes: [{ id: 's', name: 's' }], variables: [{ id: 'out', name: 'out', value: 0 }], messages: [], functions: [], learning: { type: 'image' },
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[block('when_run_button_click'), block('insert_data_for_test'), block('set_variable', ['out', 1])]] }] } as never);
  vm.start(); vm.tick();
  assert.equal(signal?.aborted, false);
  vm.stop();
  assert.equal(signal?.aborted, true);
  finish(); await Promise.resolve();
  assert.equal(vm.variables[0]!.value, 0);
});

test('image input without a dialog host reports a runtime error', async () => {
  const { Vm } = await import('@entropy/vm');
  const block = (type: string, params: unknown[] = []) => ({ type, params, statements: [] });
  const vm = new Vm();
  vm.load({ scenes: [{ id: 's', name: 's' }], variables: [], messages: [], functions: [], learning: { type: 'image' },
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[block('when_run_button_click'), block('insert_data_for_test')]] }] } as never);
  vm.start(); vm.tick();
  assert.match(vm.errors[0]?.message ?? '', /이미지 입력 창/);
});

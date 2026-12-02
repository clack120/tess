import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createImageHost } from '../packages/vm/src/web/image-host.ts';
import { BrowserVideoInput } from '../packages/vm/src/web/video-input.ts';

const tfStub: { loadLayersModel: () => Promise<unknown> } = { loadLayersModel: async () => ({ dispose() {} }) };

test('opening an image input pauses immediately while the model loads and resumes if it fails', async () => {
  const dom = new JSDOM('<main></main>');
  const saved = { window: globalThis.window, document: globalThis.document };
  let rejectModel!: (reason: Error) => void;
  const model = new Promise<never>((_, reject) => { rejectModel = reject; });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  tfStub.loadLayersModel = () => model;
  (dom.window as unknown as { tf: unknown }).tf = tfStub;
  let state = 'run';
  let pauses = 0, resumes = 0;
  const video = { isOpen: false, open: async () => {}, close() {} } as unknown as BrowserVideoInput;
  const host = createImageHost({ url: 'learning/models/u/m/1' }, video, dom.window.document.querySelector('main')!,
    () => state === 'run', () => { state = 'pause'; pauses++; }, () => { state = 'run'; resumes++; });
  try {
    const pending = host.openInput!(new AbortController().signal);
    assert.equal(state, 'pause');
    assert.equal(pauses, 1);
    rejectModel(new Error('model failed'));
    await assert.rejects(pending, /model failed/);
    assert.equal(state, 'run');
    assert.equal(resumes, 1);
  } finally {
    host.dispose();
    Object.assign(globalThis, saved);
    dom.window.close();
  }
});


test('an old cancelled image input cannot close the camera opened by a new run', async () => {
  const dom = new JSDOM('<main></main>');
  const saved = { window: globalThis.window, document: globalThis.document };
  const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const pending: Array<(stream: MediaStream) => void> = [];
  let oldStops = 0, newStops = 0;
  const oldStream = { getTracks: () => [{ stop: () => { oldStops++; } }] } as unknown as MediaStream;
  const newStream = { getTracks: () => [{ stop: () => { newStops++; } }] } as unknown as MediaStream;
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  Object.defineProperty(globalThis, 'navigator', { configurable: true,
    value: { mediaDevices: { getUserMedia: () => new Promise<MediaStream>(resolve => pending.push(resolve)) } } });
  tfStub.loadLayersModel = async () => ({ dispose() {} });
  (dom.window as unknown as { tf: unknown }).tf = tfStub;
  const element = { srcObject: null, play: async () => {} } as unknown as HTMLVideoElement;
  const video = new BrowserVideoInput(element);
  const host = createImageHost({ url: 'learning/models/u/m/1' }, video, dom.window.document.querySelector('main')!,
    () => true, () => {}, () => {});
  try {
    const abort = new AbortController();
    const old = host.openInput!(abort.signal);
    for (let i = 0; i < 20 && pending.length === 0; i++) await Promise.resolve();
    assert.equal(pending.length, 1);
    abort.abort();
    video.reset();
    const next = video.open();
    assert.equal(pending.length, 2);
    pending[1]!(newStream);
    await next;
    pending[0]!(oldStream);
    await assert.rejects(old, { name: 'AbortError' });
    assert.equal(oldStops, 1);
    assert.equal(newStops, 0);
    assert.equal(video.isOpen, true);
    assert.equal(element.srcObject, newStream);
  } finally {
    video.close();
    host.dispose();
    if (navigator) Object.defineProperty(globalThis, 'navigator', navigator); else Reflect.deleteProperty(globalThis, 'navigator');
    Object.assign(globalThis, saved);
    dom.window.close();
  }
});

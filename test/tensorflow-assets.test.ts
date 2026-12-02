import test from 'node:test';
import assert from 'node:assert/strict';
import { imageModelUrl, loadTensorFlow } from '../packages/vm/src/web/tensorflow.ts';
import { JSDOM } from 'jsdom';
import { stub } from './stub.ts';
import { compileProject } from '@entropy/compiler';
import { exportHtml, exportZip, serveVm } from '@entropy/vm';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { withLocalLearning } from '../packages/vm/src/node/learning-asset.ts';

test('TensorFlow is isolated from Entry and reused across model loads', async t => {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'https://playentry.org/ws/test' });
  t.after(() => dom.window.close());
  stub(t, globalThis, 'window' as never, dom.window);
  stub(t, globalThis, 'document' as never, dom.window.document);
  (dom.window as any).Entry = { aiLearning: {} };
  const tf = { loadLayersModel: async () => ({}) };
  const body = dom.window.document.body;
  const append = body.appendChild.bind(body);
  body.appendChild = function <T extends Node>(node: T): T {
    const result = append(node) as T;
    const frame = node as unknown as HTMLIFrameElement;
    const head = frame.contentWindow!.document.head;
    const appendScript = head.appendChild.bind(head);
    head.appendChild = function <U extends Node>(script: U): U {
      const added = appendScript(script) as U;
      (frame.contentWindow as any).tf = tf;
      queueMicrotask(() => (script as any).onload?.());
      return added;
    };
    return result;
  };
  assert.equal(await loadTensorFlow(), tf);
  assert.equal(await loadTensorFlow(), tf);
  assert.equal((dom.window as any).tf, undefined);
  assert.equal(dom.window.document.querySelectorAll('iframe').length, 1);
});

test('image model addresses stay on Entry or an exact local archive path', () => {
  const learning = { url: 'learning/models/u/m/1' };
  assert.equal(imageModelUrl(learning), 'https://playentry.org/uploads/learning/models/u/m/1/model.json');
  assert.equal(imageModelUrl({ ...learning, _entropyModelUrl: 'assets/learning/models/u/m/1/model.json' }), 'assets/learning/models/u/m/1/model.json');
  assert.equal(imageModelUrl({ ...learning, _entropyModelUrl: 'https://evil.example/x' }), 'https://playentry.org/uploads/learning/models/u/m/1/model.json');
  assert.throws(() => imageModelUrl({ url: 'learning/models/../../private' }), /주소/);
});

test('an archived image model is mapped only if all declared weights are present', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tess-image-model-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const model = path.join(dir, 'model.json'), weights = path.join(dir, 'weights.bin');
  writeFileSync(model, JSON.stringify({ weightsManifest: [{ paths: ['./model.weights.bin'] }] }));
  writeFileSync(weights, 'weights');
  const project = { objects: [], learning: { type: 'image', url: 'learning/models/u/m/1' } };
  const assets = [
    { source: model, target: 'learning/models/u/m/1/model.json' },
    { source: weights, target: 'learning/models/u/m/1/model.weights.bin' },
  ];
  assert.equal(withLocalLearning(project as never, assets.slice(0, 1), 'assets/'), project);
  const served = withLocalLearning(project as never, assets, 'assets/');
  assert.equal(imageModelUrl(served.learning!), 'assets/learning/models/u/m/1/model.json');
  assert.equal(new URL('./model.weights.bin', new URL(imageModelUrl(served.learning!), 'https://example.test/')).pathname,
    '/assets/learning/models/u/m/1/model.weights.bin');
});

test('image works bundle TensorFlow for portable exports and the run server serves it', async () => {
  const result = compileProject('object "cat":\nend\n');
  const project = result.project!;
  project.learning = { type: 'image', url: 'learning/models/u/m/1' };
  const options = { project, assets: [], assetDirs: [], name: 'image', port: 0 };
  const server = await serveVm(options);
  try {
    const tf = await fetch(new URL('vm/tensorflow/tf.min.js', server.url));
    assert.equal(tf.status, 200);
    assert.match(tf.headers.get('content-type')!, /javascript/);
    assert.ok((await tf.text()).length > 100_000);
  } finally { await server.close(); }
  const html = exportHtml(options).data.toString();
  assert.match(html, /vm\/tensorflow\/tf\.min\.js/);
  assert.match(html, /licenses\/tensorflow-Apache-2\.0\.txt/);
  const zip = exportZip(options).data;
  assert.ok(zip.includes(Buffer.from('vm/tensorflow/tf.min.js')));
  assert.ok(zip.includes(Buffer.from('licenses/tensorflow-Apache-2.0.txt')));
});

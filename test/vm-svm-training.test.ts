import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { SvmLearning } from '../packages/vm/src/web/svm-learning.ts';
import { Table } from '../packages/vm/src/runtime/table.ts';
import { Vm } from '@entropy/vm';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';

const require = createRequire(new URL('../packages/vm/package.json', import.meta.url));
// Bun exposes self without window; libsvm otherwise mistakes Node for a browser.
const selfDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'self');
Reflect.deleteProperty(globalThis, 'self');
const SVM = require('libsvm-js/asm');
if (selfDescriptor) Object.defineProperty(globalThis, 'self', selfDescriptor);
const config = { type: 'svm', isActive: true, url: 'learning/models/u/m/1', result: { accuracy: 0.42 },
  trainParam: { testRate: 0, kernel: 'linear', C: 1, degree: 3, gamma: 1 },
  tableData: { id: 't', fieldsInfo: [{}, {}], fields: ['x', 'class'], select: [[0], [1]] } };
const table = () => new Table('t', 't', ['x', 'class'], [[0, 'a'], [10, 'b'], ['bad', 'skip']]);
const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
const serialized = (() => {
  const svm = new SVM({ type: SVM.SVM_TYPES.C_SVC, kernel: SVM.KERNEL_TYPES.LINEAR, cost: 1, probabilityEstimates: true });
  svm.train([[0], [10]], [0, 1]);
  const text = svm.serializeModel(); svm.free(); return text;
})();
const saved = { serializeModel: serialized, result: { valueMap: { 1: 'old-a', 2: 'old-b' }, accuracy: 0.7 } };

test('SVM retraining matches Entry labels, results and stop behavior', async () => {
  const host = new SvmLearning(config, async () => SVM, async () => Response.json(saved));
  await host.whenLoaded();
  await host.train([table()]);
  assert.equal(await host.predict([9]), 'old-b');
  assert.deepEqual(host.result!.valueMap, { 1: 'a', 2: 'b' });
  assert.deepEqual(host.result!.confusionMatrix, [[0, 0], [0, 0]]);
  assert.ok(Number.isNaN(host.result!.accuracy));
  assert.deepEqual([host.result!.f1, host.result!.precision, host.result!.recall], [0, 0, 0]);
  host.reset();
  assert.deepEqual(host.result, { accuracy: 0.42 });
  assert.equal(await host.predict([9]), 'old-b');
  assert.equal(host.isTrained(), true);
  host.dispose();
});

test('a late saved model replaces a retrained SVM and supplies its old label map', async () => {
  let release!: (response: Response) => void;
  const response = new Promise<Response>(resolve => { release = resolve; });
  const host = new SvmLearning(config, async () => SVM, async () => response);
  await host.whenEngineReady();
  await assert.rejects(host.predict([9]), /아직 사용할 수 없습니다/);
  await host.train([table()]);
  await assert.rejects(host.predict([9]), /기존 라벨 정보/);
  assert.deepEqual(host.result!.valueMap, { 1: 'a', 2: 'b' });
  release(Response.json(saved)); await host.whenLoaded();
  assert.equal(await host.predict([9]), 'old-b');
  assert.equal(host.result!.accuracy, 0.7);
  host.dispose();
});

test('SVM options validate Entry defaults and stop resets options and status', async () => {
  const host = new SvmLearning(config, async () => SVM, async () => Response.json(saved));
  await host.whenLoaded();
  host.setOption('degree', 2);
  await assert.rejects(host.train([table()]), /invalid kernelOption/);
  assert.equal(host.isTrained(), false);
  host.reset();
  assert.equal(host.isTrained(), true);
  await host.train([table()]);
  assert.equal(await host.predict([9]), 'old-b');
  host.dispose();
});

test('invalid SVM kernel replaces the saved model until retrained, including after stop', async () => {
  const host = new SvmLearning(config, async () => SVM, async () => Response.json(saved));
  await host.whenLoaded();
  host.setOption('kernel', 'invalid');
  await assert.rejects(host.train([table()]), /unexpected kernel type/);
  assert.equal(host.isTrained(), false);
  assert.deepEqual(host.result, saved.result);
  await assert.rejects(host.predict([9]), /must train first/);
  host.reset();
  assert.equal(host.isTrained(), true);
  assert.deepEqual(host.result, config.result);
  await assert.rejects(host.predict([9]), /must train first/);
  await host.train([table()]);
  assert.equal(await host.predict([9]), 'old-b');
  host.dispose();
});

test('a saved SVM arriving after invalid training and stop replaces the untrained model', async () => {
  let release!: (response: Response) => void;
  const response = new Promise<Response>(resolve => { release = resolve; });
  const host = new SvmLearning(config, async () => SVM, async () => response);
  await host.whenEngineReady();
  host.setOption('kernel', 'invalid');
  await assert.rejects(host.train([table()]), /unexpected kernel type/);
  await assert.rejects(host.predict([9]), /must train first/);
  assert.equal(host.isTrained(), false);
  host.reset();
  assert.equal(host.isTrained(), true);
  release(Response.json(saved));
  await host.whenLoaded();
  assert.deepEqual(host.result, saved.result);
  assert.equal(await host.predict([9]), 'old-b');
  host.dispose();
});

test('a rejected SVM retrain leaves the work running and resets its status on stop', async () => {
  const invalid = { ...config, trainParam: { ...config.trainParam, C: 0 } };
  const vm = new Vm();
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [{ id: 'out', name: 'out', value: 0 }],
    tables: [{ id: 't', fields: ['x', 'class'], data: [[0, 'a'], [10, 'b']] }], learning: invalid,
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[b('start', 'when_run_button_click'),
      b('train', 'retrain_model'), b('after', 'set_variable', ['out', 1])]] }] } as never);
  const host = new SvmLearning(invalid, async () => SVM, async () => Response.json(saved));
  await host.whenLoaded(); vm.svmLearning = host;
  vm.start(); vm.tick(); await Promise.resolve(); vm.tick();
  assert.equal(Number(vm.variables[0]!.value), 1);
  assert.equal(vm.ops.learningTrained(), false);
  assert.deepEqual(vm.errors, []);
  await vm.stop();
  assert.equal(vm.ops.learningTrained(), true);
  host.dispose();
});

test('seeded SVM split and scores match Entry', async () => {
  const host = new SvmLearning({ ...config, trainParam: { ...config.trainParam, testRate: 0.5 } }, async () => SVM, async () => Response.json(saved));
  await host.whenLoaded();
  const random = Math.random;
  try {
    let seed = 1;
    Math.random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    await host.train([new Table('t', 't', ['x', 'class'], [[0, 'a'], [2, 'a'], [4, 'a'], [6, 'b'], [8, 'b'], [10, 'b']])]);
  } finally { Math.random = random; }
  assert.deepEqual(host.result!.confusionMatrix, [[1, 0], [2, 0]]);
  assert.deepEqual([host.result!.accuracy, host.result!.f1, host.result!.precision, host.result!.recall], [0.33, 0.25, 0.5, 0.17]);
  assert.equal(await host.predict([9]), 'old-a');
  host.dispose();
});

test('polynomial and RBF training match Entry on the same points', async () => {
  for (const params of [{ kernel: 'polynomial', degree: 2, gamma: 1 }, { kernel: 'rbf', degree: 3, gamma: 0.5 }]) {
    const host = new SvmLearning({ ...config, trainParam: { ...config.trainParam, ...params } }, async () => SVM, async () => Response.json(saved));
    await host.whenLoaded(); await host.train([table()]);
    assert.equal(await host.predict([9]), 'old-b');
    assert.deepEqual(host.result!.confusionMatrix, [[0, 0], [0, 0]]);
    host.dispose();
  }
});

test('SVM option and retraining blocks execute and retain Entry predictions after stop', async () => {
  const vm = new Vm();
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [{ id: 'out', name: 'out', value: '' }],
    tables: [{ id: 't', fields: ['x', 'class'], data: [[0, 'a'], [10, 'b']] }], learning: config,
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[b('start', 'when_run_button_click'),
      b('linear', 'set_kernel_linear'), b('cost', 'set_svm_option', ['C', 1]), b('train', 'retrain_model'),
      b('answer', 'set_variable', ['out', b('predict', 'get_predict_1', [null, 9])])]] }] } as never);
  const host = new SvmLearning(config, async () => SVM, async () => Response.json(saved));
  await host.whenLoaded(); vm.svmLearning = host;
  vm.start();
  for (let i = 0; i < 30 && !vm.variables[0]!.value; i++) { vm.tick(); await new Promise(resolve => setTimeout(resolve, 0)); }
  assert.equal(vm.variables[0]!.value, 'old-b');
  assert.deepEqual(vm.errors, []); assert.equal(vm.unknownBlocks.size, 0);
  await vm.stop();
  assert.deepEqual(host.result, { accuracy: 0.42 });
  assert.equal(await host.predict([9]), 'old-b');
  host.dispose();
});

test('SVM option blocks and retraining survive ETP conversion', () => {
  const source = 'object "cat":\n when start:\n  ai_svm_kernel_linear()\n  ai_svm_set_option("C", 1)\n  ai_svm_set_kernel("polynomial", "degree", 2)\n  ai_retrain()\n end\nend\n';
  const compiled = compileProject(source); assert.deepEqual(compiled.errors, []);
  const decoded = decompileProject(compiled.project as never, [], { inline: true });
  assert.match(decoded.source, /ai_svm_kernel_linear\(\)/);
  assert.match(decoded.source, /ai_svm_set_option\("C", 1\)/);
  assert.match(decoded.source, /ai_svm_set_kernel\("polynomial", "degree", 2\)/);
  assert.deepEqual(compileProject(decoded.source).errors, []);
});

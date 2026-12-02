import test from 'node:test';
import assert from 'node:assert/strict';
import * as tensorflow from '../packages/vm/node_modules/@tensorflow/tfjs/dist/index.js';
import { RegressionLearning, regressionFloor } from '../packages/vm/src/web/regression-learning.ts';
import { Vm } from '@entropy/vm';

// tfjs's declaration re-exports cannot be resolved under this repository's
// browser module resolution, although the bundled JS exposes these functions.
const tf = tensorflow as unknown as {
  sequential(): { add(layer: unknown): void; setWeights(weights: unknown[]): void };
  layers: { dense(options: unknown): unknown };
  tensor1d(values: number[]): unknown;
  tensor2d(values: number[][]): unknown;
};

test('regression rounding uses Entry decimal exponent shifts', () => {
  assert.equal(regressionFloor(1.15), 1.15);
  assert.equal(regressionFloor(-1.151), -1.16);
  assert.equal(regressionFloor(1e-8), 0);
  assert.equal(regressionFloor(Infinity), Infinity);
  assert.ok(Number.isNaN(regressionFloor(NaN)));
});

test('regression normalizes inputs, applies model, denormalizes and floors to two decimals', async () => {
  const model = tf.sequential();
  model.add(tf.layers.dense({ units: 1, inputShape: [2], useBias: true }));
  model.setWeights([tf.tensor2d([[0.5], [0.25]]), tf.tensor1d([-0.1])]);
  const learning = { type:'regression', url:'learning/models/u/m/1', result:{rsquared:0.75, normResult:{inputMin:[0,0],inputMax:[10,20],outputMin:[-10],outputMax:[10]}} };
  const host = new RegressionLearning(learning, async () => ({ ...tf, loadLayersModel: async () => model }) as never);
  assert.equal(host.accuracy, 0.75);
  assert.equal(await host.predict([5,10]), -4.5);
  assert.equal(await host.predict([0,0]), -12);
  host.dispose();
});

test('regression reporters invoke host with all six inputs and return accuracy', async () => {
  const b = (type: string, params: unknown[] = []) => ({ type, params, statements: [] });
  const host = { accuracy: 0.73, async predict(values:number[]) { return values.reduce((a,b)=>a+b,0); } };
  const vm = new Vm({ regressionLearning: host });
  const input = Array.from({length:6},(_,i)=>[null, b('number',[i+1])]).flat();
  vm.load({scenes:[{id:'s',name:'s'}], variables:[{id:'v',name:'v',value:0},{id:'a',name:'a',value:0}], messages:[],functions:[], objects:[{id:'o',name:'o',scene:'s',entity:{},script:[[b('when_run_button_click'),b('set_variable',['v',b('get_regression_predict_6',input)]),b('set_variable',['a',b('get_regression_accuracy')])]]}]} as never);
  vm.start();
  for (let i=0;i<20 && vm.variables[1]!.value===0;i++) { vm.tick(); await new Promise(resolve=>setTimeout(resolve,0)); }
  assert.equal(vm.variables[0]!.value,21);
  assert.equal(vm.variables[1]!.value,0.73);
  assert.deepEqual(vm.errors,[]);
  assert.equal(vm.unknownBlocks.size,0);
});

test('regression training reads the live table, replaces the model, and exposes completion', async () => {
  const { Table } = await import('../packages/vm/src/runtime/table.ts');
  const initial = tf.sequential();
  initial.add(tf.layers.dense({ units: 1, inputShape: [1] }));
  initial.setWeights([tf.tensor2d([[0]]), tf.tensor1d([0])]);
  const host = new RegressionLearning({ type: 'regression', url: 'learning/models/u/m/1',
    result: { rsquared: 0.2, normResult: { inputMin: [0], inputMax: [1], outputMin: [0], outputMax: [1] } },
    tableData: { id: 't', fieldsInfo: [{}, {}], select: [[0], [1]] },
    trainParam: { learningRate: 0.1, epochs: 5, batchSize: 2, shuffle: false, validationRate: 0 },
  }, async () => ({ ...tensorflow, loadLayersModel: async () => initial }) as never);
  const table = new Table('t', 'table', ['x', 'y'], [[0, 0], [1, 2], [2, 4], [3, 6]]);
  table.rows[3]![1] = 10;
  assert.equal(host.isTrained(), true);
  const job = host.train([table]);
  assert.equal(host.isTrained(), false);
  await job;
  assert.equal(host.isTrained(), true);
  assert.equal(typeof host.accuracy, 'number');
  assert.deepEqual((host as any).norm.outputMax, [10], 'training uses the updated live rows');
  assert.ok(Number.isFinite(await host.predict([1])));
  await host.train([table]);
  assert.equal(host.isTrained(), true, 'the same model can be trained again');
  host.dispose();
});

test('regression retrain block starts training without waiting and exposes its status', async () => {
  let trained = true, finish!: () => void;
  const hold = new Promise<void>(resolve => { finish = resolve; });
  let seen: unknown = null;
  const host = { accuracy: 0.5, isTrained: () => trained, async predict() { return 1; },
    async train(tables: import('../packages/vm/src/runtime/table.ts').Table[]) {
      seen = tables[0]!.rows[0]![0]; trained = false; await hold; trained = true;
    } };
  const b = (type: string, params: unknown[] = []) => ({ type, params, statements: [] });
  const vm = new Vm({ regressionLearning: host });
  vm.load({ learning: { type: 'regression', isActive: true, url: 'learning/models/u/m/1' },
    scenes: [{ id: 's', name: 's' }], variables: [{ id: 'v', name: 'v', value: 0 }], messages: [], functions: [],
    tables: [{ id: 't', name: 't', fields: ['x'], data: [[7]] }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[b('when_run_button_click'), b('retrain_model'), b('set_variable', ['v', 1])]] }],
  } as never);
  vm.start(); vm.tick();
  assert.equal(seen, 7, JSON.stringify({ errors: vm.errors, unknown: [...vm.unknownBlocks], tables: vm.tables, type: vm.learningType }));
  assert.equal(vm.ops.learningTrained(), false);
  for (let i = 0; i < 10 && vm.variables[0]!.value !== 1; i++) { await Promise.resolve(); vm.tick(); }
  assert.equal(vm.variables[0]!.value, 1, 'caller advances while training is still pending');
  assert.equal(vm.ops.learningTrained(), false);
  finish(); await hold; await Promise.resolve();
  assert.equal(vm.ops.learningTrained(), true);
  assert.equal(vm.unknownBlocks.size, 0);
  assert.deepEqual(vm.errors, []);
});

test('regression training keeps Entry status on table validation and training failures', async () => {
  const { Table } = await import('../packages/vm/src/runtime/table.ts');
  const initial = tf.sequential();
  initial.add(tf.layers.dense({ units: 1, inputShape: [1] }));
  const host = new RegressionLearning({ type: 'regression', url: 'learning/models/u/m/1',
    tableData: { id: 't', fieldsInfo: [{}, {}], select: [[0], [1]] }, trainParam: {},
  }, async () => ({ ...tensorflow, loadLayersModel: async () => initial }) as never);
  const warn = console.warn; console.warn = () => {};
  try {
    await host.train([new Table('t', 'bad', ['x'], [[1]])]);
    assert.equal(host.isTrained(), true, 'field validation fails before training starts');
    await host.train([new Table('t', 'empty', ['x', 'y'], [])]);
    assert.equal(host.isTrained(), false, 'failure after validation leaves the model untrained');
    host.reset();
    assert.equal(host.isTrained(), true);
  } finally { console.warn = warn; host.dispose(); }
});

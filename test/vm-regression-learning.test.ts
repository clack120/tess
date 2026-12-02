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

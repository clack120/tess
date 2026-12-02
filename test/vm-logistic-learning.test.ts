import test from 'node:test';
import assert from 'node:assert/strict';
import * as tensorflow from '../packages/vm/node_modules/@tensorflow/tfjs/dist/index.js';
import { LogisticLearning } from '../packages/vm/src/web/logistic-learning.ts';
import { Vm } from '@entropy/vm';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';

const tf = tensorflow as unknown as { sequential(): { add(layer: unknown): void; setWeights(weights: unknown[]): void }; layers: { dense(options: unknown): unknown }; tensor1d(values: number[]): unknown; tensor2d(values: number[][]): unknown };
test('logistic probabilities use model values, label mapping and Entry floor', async () => {
  const model = tf.sequential(); model.add(tf.layers.dense({ units: 2, inputShape: [1], useBias: true }));
  model.setWeights([tf.tensor2d([[0.5, 0.25]]), tf.tensor1d([0.1, 0.2])]);
  const host = new LogisticLearning({ url: 'learning/models/u/m/1', result: { valueMap: { 1:'a', 2:'b' } } }, async () => ({ ...tf, loadLayersModel: async () => model }) as never);
  assert.deepEqual(await host.predict([2]), [{ className:'a', probability:1.1 }, { className:'b', probability:0.699 }]);
  host.dispose();
});
test('logistic probability and shared class blocks run and survive source conversion', async () => {
  const source='var x = 0\nobject "cat":\n when start:\n  x = ai_logistic_probability(1, "a")\n end\nend\n';
  const p=compileProject(source); assert.deepEqual(p.errors, []);
  const d=decompileProject(p.project as never, [], { inline:true });
  assert.match(d.source, /ai_logistic_probability/); assert.deepEqual(compileProject(d.source).errors, []);
  const vm=new Vm(); vm.load(p.project as never);
  vm.logisticLearning={result:{},async predict(){return [{className:'a',probability:0.81},{className:'b',probability:0.19}]}};
  vm.start(); for(let i=0;i<20 && vm.variables[0]!.value===0;i++){vm.tick(); await new Promise(resolve=>setTimeout(resolve,0));}
  assert.equal(vm.variables[0]!.value,0.81); assert.deepEqual(vm.errors, []);
});

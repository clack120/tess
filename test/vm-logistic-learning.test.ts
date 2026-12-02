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

test('logistic training reads live table, builds class metrics and resets on stop', async () => {
  const { Table } = await import('../packages/vm/src/runtime/table.ts');
  const initial = tf.sequential(); initial.add(tf.layers.dense({ units: 2, inputShape: [1] }));
  const host = new LogisticLearning({ url:'learning/models/u/m/1', result:{valueMap:{1:'old',2:'old2'}},
    tableData:{id:'t',fieldsInfo:[{},{}],fields:['x','class'],select:[[0],[1]]},
    trainParam:{learningRate:0.1,epochs:3,batchSize:2,optimizer:'sgd',validationRate:0.25,testRate:0.2},
  }, async () => ({ ...tensorflow, loadLayersModel: async () => initial }) as never);
  await host.predict([1]);
  const table = new Table('t','t',['x','class'],[[1,'a'],[2,'a'],[3,'a'],[4,'a'],[5,'b'],[6,'b'],[7,'b'],[8,'b'],[9,'b'],[10,'b']]);
  table.rows[0]![1] = 'changed';
  const job = host.train([table]); assert.equal(host.isTrained(),false); await job;
  assert.equal(host.isTrained(),true);
  assert.deepEqual(host.result?.valueMap, {'1':'changed','2':'a','3':'b'});
  const matrix = host.result?.confusionMatrix as number[][];
  assert.equal(matrix.length,3); assert.equal(matrix.flat().reduce((a,b)=>a+b),2);
  assert.equal((await host.predict([2])).length,3);
  const warn = console.warn; console.warn = () => {};
  try { await host.train([new Table('t','bad',['x'],[[1]])]); assert.equal(host.isTrained(),true);
    host.setOption('batchSize',0); await host.train([table]); assert.equal(host.isTrained(),false);
    host.reset(); assert.equal(host.isTrained(),true);
    assert.deepEqual(host.result?.valueMap, {1:'old',2:'old2'}, 'stop restores Entry’s initial result');
    await host.train([table]); assert.equal(host.isTrained(),true, 'stop restores the original options');
  } finally { console.warn = warn; host.dispose(); }
});

test('logistic training and options run asynchronously and round trip', async () => {
  let trained = true, finish!: () => void; const hold = new Promise<void>(resolve => { finish=resolve; });
  const options: unknown[][] = []; let seen:unknown;
  const host = { result:{}, isTrained:()=>trained, async predict(){return []}, setOption:(...args:unknown[])=>options.push(args),
    async train(tables:import('../packages/vm/src/runtime/table.ts').Table[]){seen=tables[0]!.rows[0]![0]; trained=false; await hold; trained=true;} };
  const b=(type:string,params:unknown[]=[])=>({type,params,statements:[]});
  const vm=new Vm(); vm.load({ learning:{type:'logisticRegression',isActive:true,url:'learning/models/u/m/1'},
    scenes:[{id:'s',name:'s'}], variables:[{id:'v',name:'v',value:0}], messages:[],functions:[],tables:[{id:'t',name:'t',fields:['x'],data:[[7]]}],
    objects:[{id:'o',name:'o',scene:'s',entity:{},script:[[b('when_run_button_click'),b('set_logistic_regression_option',['epochs',4]),b('set_logistic_regression_optimizer',['adam']),b('retrain_model'),b('set_variable',['v',1])]]}] } as never);
  vm.logisticLearning=host; vm.start(); vm.tick();
  assert.equal(seen,7); assert.equal(vm.ops.learningTrained(),false);
  for(let i=0;i<10&&vm.variables[0]!.value!==1;i++){await Promise.resolve();vm.tick();}
  assert.equal(vm.variables[0]!.value,1); assert.deepEqual(options,[['epochs',4],['optimizer','adam']]);
  finish(); await hold; await Promise.resolve(); assert.equal(vm.ops.learningTrained(),true); assert.deepEqual(vm.errors,[]);
  const source='object "cat":\n when start:\n  ai_logistic_set_option("epochs", 4)\n  ai_logistic_set_optimizer("adam")\n  ai_retrain()\n end\nend\n';
  const compiled=compileProject(source); assert.deepEqual(compiled.errors,[]); const decoded=decompileProject(compiled.project as never,[],{inline:true});
  assert.match(decoded.source,/ai_logistic_set_option\("epochs", 4\)/); assert.match(decoded.source,/ai_logistic_set_optimizer\("adam"\)/);
  assert.deepEqual(compileProject(decoded.source).errors,[]);
});

test('logistic training can start while the saved model is still loading', async () => {
  const { Table } = await import('../packages/vm/src/runtime/table.ts');
  const old = tf.sequential(); old.add(tf.layers.dense({units:2,inputShape:[1]})); old.setWeights([tf.tensor2d([[0,0]]),tf.tensor1d([0,0])]);
  let release!: (value: unknown) => void;
  const pending = new Promise(resolve => { release=resolve; });
  const host = new LogisticLearning({url:'learning/models/u/m/1',result:{valueMap:{1:'old',2:'other'}},
    tableData:{id:'t',fieldsInfo:[{},{}],fields:['x','class'],select:[[0],[1]]},
    trainParam:{epochs:2,batchSize:2,validationRate:0.25,testRate:0.2}},
    async () => ({...tensorflow,loadLayersModel:()=>pending}) as never);
  const rows=Array.from({length:10},(_,i)=>[i,i<5?'a':'b']);
  const job=host.train([new Table('t','t',['x','class'],rows)]); await job;
  assert.equal(host.isTrained(),true); assert.equal((await host.predict([2])).length,2);
  release(old); await pending; await Promise.resolve(); await Promise.resolve();
  assert.deepEqual((await host.predict([2])).map(x=>x.probability),[0,0], 'the later saved-model load replaces the trained model as in Entry');
  host.dispose();
});

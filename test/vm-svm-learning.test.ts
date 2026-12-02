import test from 'node:test';
import assert from 'node:assert/strict';
import { SvmLearning } from '../packages/vm/src/web/svm-learning.ts';
import { Vm } from '@entropy/vm';

const learning = { type:'svm', url:'learning/models/u/m/1' };
test('SVM loads the serialized model, maps labels, and frees once', async () => {
  let freed=0;
  const host=new SvmLearning(learning, async()=>({load(serialized:string) { assert.equal(serialized,'model'); return {predict(values:number[][]) { assert.deepEqual(values,[[2]]); return [1]; },free(){ freed++; }}; }}), async()=>Response.json({serializeModel:'model',result:{valueMap:{'2':'B'},accuracy:0.75}}));
  await host.whenLoaded();
  assert.equal(await host.predict([2]),'B');
  assert.equal(host.result?.accuracy,0.75);
  host.dispose(); host.dispose(); await Promise.resolve();
  assert.equal(freed,1);
  await assert.rejects(host.predict([2]),/종료/);
});

test('SVM shared prediction and info blocks use the SVM host', async () => {
  const b=(type:string,params:unknown[]=[])=>({type,params,statements:[]});
  const vm=new Vm();
  vm.load({scenes:[{id:'s',name:'s'}],messages:[],functions:[],learning,variables:[{id:'a',name:'a',value:''},{id:'b',name:'b',value:0},{id:'c',name:'c',value:0}],objects:[{id:'o',name:'o',scene:'s',entity:{},script:[[b('when_run_button_click'),b('set_variable',['a',b('get_predict_1',[null,2])]),b('set_variable',['b',b('is_result_1',[null,3,'B'])]),b('set_variable',['c',b('get_result_info',['accuracy'])])]]}]} as never);
  vm.svmLearning={result:{accuracy:0.75}, async predict(values:number[]) {return values[0]===2?'A':'B';}};
  vm.start();
  for(let i=0;i<30 && vm.variables[2]!.value===0;i++){vm.tick();await new Promise(resolve=>setTimeout(resolve,0));}
  assert.deepEqual(vm.variables.map(v=>v.value),['A',true,0.75]);
  assert.deepEqual(vm.errors,[]);
});

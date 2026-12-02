import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyTree, DecisionTreeLearning } from '../packages/vm/src/runtime/decision-tree-learning.ts';
import { Vm } from '@entropy/vm';

const model = { model: { name:'DTClassifier', root: { splitColumn:0, splitValue:3,
  left:{distribution:[[0.5,0.5]]}, right:{distribution:[[0.1,0.9]]} } },
  result:{valueMap:{'1':'A','2':'B'},accuracy:0.75} };
const learning = {type:'decisionTree',url:'learning/models/u/m/1'};

test('decision tree uses strict splits and the first maximum, matching ml-cart', () => {
  assert.equal(classifyTree(model.model.root,[2]),0);
  assert.equal(classifyTree(model.model.root,[3]),1);
  assert.equal(classifyTree(model.model.root,[NaN]),1);
});

test('decision tree loads once, selects named classes, and retries failed loads', async () => {
  let requests=0;
  const classifier = new DecisionTreeLearning(learning, (async url => {
    assert.equal(url,'https://playentry.org/uploads/learning/models/u/m/1/model.json');
    return ++requests===1 ? new Response('',{status:503}) : Response.json(model);
  }) as typeof fetch);
  await assert.rejects(classifier.predict([2]),/503/);
  assert.equal(await classifier.predict([2]),'A');
  assert.equal(await classifier.predict([3]),'B');
  assert.equal(classifier.result?.accuracy,0.75);
  assert.equal(requests,2);
});

test('decision-tree prediction and class check execute from Entry block slots', async () => {
  const b=(type:string,params:unknown[]=[])=>({type,params,statements:[]});
  const vm=new Vm();
  vm.load({scenes:[{id:'s',name:'s'}],messages:[],functions:[],learning,
    variables:[{id:'a',name:'a',value:''},{id:'b',name:'b',value:0},{id:'c',name:'c',value:0}],
    objects:[{id:'o',name:'o',scene:'s',entity:{},script:[[b('when_run_button_click'),
      b('set_variable',['a',b('get_predict_1',[null,2])]),
      b('set_variable',['b',b('is_result_1',[null,3,'B'])]),
      b('set_variable',['c',b('get_result_info',['accuracy'])])]]}]} as never);
  vm.decisionTreeLearning = new DecisionTreeLearning(learning,(async()=>Response.json(model)) as typeof fetch);
  vm.start();
  for(let i=0;i<30 && vm.variables[2]!.value===0;i++){vm.tick();await new Promise(resolve=>setTimeout(resolve,0));}
  assert.deepEqual(vm.variables.map(v=>v.value),['A',true,0.75]);
  assert.deepEqual(vm.errors,[]);
});

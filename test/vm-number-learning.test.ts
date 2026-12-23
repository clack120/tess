import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyNumbers, NumberLearning, type NumberModel } from '../packages/vm/src/runtime/number-learning.ts';
import { Table } from '../packages/vm/src/runtime/table.ts';

const model: NumberModel = { data: [[0,10],[2,10],[4,10],[6,10]], labels: ['a','a','b','b'], minVector: [0,10], maxVector: [6,10], neighbors: 3, numLabels: 2 };
// Values measured in EntryJS 4.0.26 with this exact model and inputs.
const samples = [
  { input: [0,10], result: [{ className:'a', count:2, probability:66.9 }, { className:'b', count:1, probability:33.2 }] },
  { input: [3,10], result: [{ className:'a', count:2, probability:66.54545454545455 }, { className:'b', count:1, probability:33.90909090909091 }] },
  { input: [6,10], result: [{ className:'b', count:2, probability:66.9 }, { className:'a', count:1, probability:33.2 }] },
  { input: [-1,10], result: [{ className:'a', count:2, probability:66.85714285714286 }, { className:'b', count:1, probability:33.285714285714285 }] },
];

test('normalized neighbor voting matches EntryJS, including ties and a constant feature', () => {
  for (const { input, result } of samples) assert.deepEqual(classifyNumbers(model, input), result);
  assert.ok(classifyNumbers(model, [2,1]).every(item => Number.isNaN(item.probability)));
  assert.throws(() => classifyNumbers({ ...model, neighbors: 5 }, [0,10]), TypeError);
});

test('number model loads from Entry once and retries after a failed request', async () => {
  let calls = 0;
  const classifier = new NumberLearning({ type:'number', url:'learning/models/u/m/1' }, (async url => {
    assert.equal(url, 'https://playentry.org/uploads/learning/models/u/m/1/model.json');
    return ++calls === 1 ? new Response('', { status: 503 }) : Response.json(model);
  }) as typeof fetch);
  await assert.rejects(classifier.predict([0,10]), /503/);
  assert.deepEqual(await classifier.predict([0,10]), samples[0]!.result);
  assert.deepEqual(await classifier.predict([3,10]), samples[1]!.result);
  assert.equal(calls, 2);
  await assert.rejects(new NumberLearning({ type:'number', url:'https://evil.example' }).predict([0]), /주소/);
});

test('number retraining uses live table rows and Entry ignores the neighbor option block', async () => {
  const classifier = new NumberLearning({ type: 'number', trainParam: { neighbors: 1 },
    tableData: { id: 't', fieldsInfo: [{}, {}], select: [[0], [1]] } });
  const table = new Table('t', 't', ['x', 'class'], [[0, 'a'], [4, 'a'], [10, 'b'], ['bad', 'ignored']]);
  table.replaceValue(2, 1, 8);
  classifier.train([table]);
  assert.equal((await classifier.predict([8]))[0]!.className, 'a');
  classifier.setNeighbors(2);
  assert.equal((await classifier.predict([8])).length, 1);
  classifier.reset();
  assert.equal((await classifier.predict([8])).length, 1);
  assert.equal(classifier.isTrained(), true);
});

test('number training validates table before changing status and resets a failed training status', () => {
  const classifier = new NumberLearning({ type: 'number', trainParam: { neighbors: 1 },
    tableData: { id: 't', fieldsInfo: [{}], select: [[0], [1]] } });
  assert.throws(() => classifier.train([]));
  assert.equal(classifier.isTrained(), true);
  assert.throws(() => classifier.train([new Table('t', 't', ['x'], [['bad']])]));
  assert.equal(classifier.isTrained(), false);
  classifier.reset();
  assert.equal(classifier.isTrained(), true);
});

test('retrained number probabilities match Entry before and after stop', async () => {
  const classifier = new NumberLearning({ type: 'number', trainParam: { neighbors: 2 },
    tableData: { id: 't', fieldsInfo: [{}, {}], select: [[0], [1]] } });
  classifier.setNeighbors(1);
  classifier.train([new Table('t', 't', ['x', 'class'], [[0, 'a'], [10, 'b']])]);
  const expected = [{ className: 'b', count: 1, probability: 50.48780487804878 },
    { className: 'a', count: 1, probability: 49.51219512195122 }];
  assert.deepEqual(await classifier.predict([9]), expected);
  classifier.reset();
  assert.deepEqual(await classifier.predict([9]), expected);
});

test('an in-flight saved model can replace a retrained number model when it finishes', async () => {
  let release!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { release = resolve; });
  const classifier = new NumberLearning({ type: 'number', url: 'learning/models/u/m/1', trainParam: { neighbors: 1 },
    tableData: { id: 't', fieldsInfo: [{}, {}], select: [[0], [1]] } }, (async () => pending) as typeof fetch);
  const earlier = classifier.predict([9]);
  classifier.train([new Table('t', 't', ['x', 'class'], [[0, 'new-a'], [10, 'new-b']])]);
  assert.equal((await classifier.predict([9]))[0]!.className, 'new-b');
  release(Response.json({ data: [[0], [10]], labels: ['old-a', 'old-b'], minVector: [0], maxVector: [10], neighbors: 1, numLabels: 2 }));
  await earlier;
  assert.equal((await classifier.predict([9]))[0]!.className, 'old-b');
});

test('a failed in-flight saved model does not discard newly trained points', async () => {
  let release!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { release = resolve; });
  const classifier = new NumberLearning({ type: 'number', url: 'learning/models/u/m/1', trainParam: { neighbors: 1 },
    tableData: { id: 't', fieldsInfo: [{}, {}], select: [[0], [1]] } }, (async () => pending) as typeof fetch);
  const earlier = classifier.predict([9]);
  const rejected = assert.rejects(earlier, /503/);
  classifier.train([new Table('t', 't', ['x', 'class'], [[0, 'a'], [10, 'b']])]);
  release(new Response('', { status: 503 }));
  await rejected;
  assert.equal((await classifier.predict([9]))[0]!.className, 'b');
});

test('number option and retrain blocks execute with the saved tableData and survive stop', async () => {
  const { Vm } = await import('@entropy/vm');
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const vm = new Vm();
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'out', name: 'out', value: '-' }],
    tables: [{ id: 't', fields: ['x', 'class'], data: [[0, 'a'], [10, 'b']] }],
    learning: { type: 'number', isActive: true, url: 'learning/models/u/m/1', trainParam: { neighbors: 1 },
      tableData: { id: 't', fieldsInfo: [{}, {}], select: [[0], [1]] } },
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[b('start', 'when_run_button_click'),
      b('option', 'set_number_learning_option_k', [2]), b('train', 'retrain_model'),
      b('answer', 'set_variable', ['out', b('predict', 'get_number_learning_predict_1', [null, 9])])]] }] } as never);
  vm.start();
  for (let i = 0; i < 20 && vm.variables[0]!.value === '-'; i++) { vm.tick(); await new Promise(resolve => setTimeout(resolve, 0)); }
  assert.equal(vm.variables[0]!.value, 'b');
  assert.equal(vm.unknownBlocks.size, 0);
  assert.deepEqual(vm.errors, []);
  assert.equal(vm.numberLearning!.result!.length, 1);
  await vm.stop();
  assert.equal((await vm.numberLearning!.predict([9]))[0]!.className, 'b');
});

test('number options and retraining survive ETP conversion', async () => {
  const { compileProject } = await import('@entropy/compiler');
  const { decompileProject } = await import('@entropy/decompiler');
  const source = 'object "cat":\n when start:\n  ai_number_set_k(3)\n  ai_retrain()\n end\nend\n';
  const compiled = compileProject(source);
  assert.deepEqual(compiled.errors, []);
  const decoded = decompileProject(compiled.project as never, [], { inline: true });
  assert.match(decoded.source, /ai_number_set_k\(3\)/);
  assert.match(decoded.source, /ai_retrain\(\)/);
  const rebuilt = compileProject(decoded.source);
  assert.deepEqual(rebuilt.errors, []);
  const script = JSON.parse(String(rebuilt.project!.objects[0]!.script));
  assert.deepEqual(script[0].map((item: { type: string }) => item.type),
    ['when_run_button_click', 'set_number_learning_option_k', 'retrain_model']);
});

test('bundled model takes precedence and a missing local model falls back to Entry', async () => {
  for (const available of [true, false]) {
    const calls: string[] = [];
    const classifier = new NumberLearning({ type: 'number', url: 'learning/models/u/m/1', _entropyModelUrl: '/learning/models/u/m/1/model.json' },
      (async url => { calls.push(String(url)); return calls.length === 1 && !available ? new Response('', { status: 404 }) : Response.json(model); }) as typeof fetch);
    assert.deepEqual(await classifier.predict([0, 10]), samples[0]!.result);
    assert.deepEqual(calls, available ? ['/learning/models/u/m/1/model.json'] : ['/learning/models/u/m/1/model.json', 'https://playentry.org/uploads/learning/models/u/m/1/model.json']);
  }
});

test('all numeric learning reporters evaluate alternating inputs and class/option fields in VM', async () => {
  const { Vm } = await import('@entropy/vm');
  const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const variables: Array<{id:string;name:string;value:number|string}> = [];
  const blocks = [b('start','when_run_button_click')];
  const row = (length: number) => Array.from({ length }, (_, i) => [null, b(`num${length}_${i}`, 'number', [i === 0 ? 0 : 10])]).flat();
  const sixModel: NumberModel = { data: [[0,10,10,10,10,10],[2,10,10,10,10,10],[4,10,10,10,10,10],[6,10,10,10,10,10]], labels: ['a','a','b','b'], minVector:[0,10,10,10,10,10], maxVector:[6,10,10,10,10,10], neighbors:3, numLabels:2 };
  for (let n = 1; n <= 6; n++) for (const [prefix, extra] of [
    ['get_number_learning_predict', []], ['is_number_learning_group', ['a']], ['get_number_learning_predict_param', ['a','count']],
  ] as Array<[string, string[]]>) {
    const id = `${prefix}_${n}`;
    variables.push({ id, name:id, value:'-' });
    blocks.push(b('set_'+id,'set_variable',[id,b('report_'+id,id,[...row(n),...extra])]));
  }
  const vm = new Vm();
  vm.load({ scenes:[{id:'s',name:'s'}],variables,messages:[],functions:[],objects:[{id:'o',name:'o',scene:'s',entity:{},script:[blocks]}], learning:{type:'number',url:'learning/models/u/m/1'} } as never);
  vm.numberLearning = new NumberLearning({type:'number',url:'learning/models/u/m/1'},(async()=>Response.json(sixModel)) as typeof fetch);
  vm.start();
  for (let i=0; i<200 && vm.variables.at(-1)!.value === '-'; i++) { vm.tick(); await new Promise(resolve=>setTimeout(resolve,0)); }
  for (let n=1;n<=6;n++) {
    const value = (name:string) => vm.variables.find(v=>v.id===`${name}_${n}`)!.value;
    assert.equal(value('get_number_learning_predict'),'a');
    assert.equal(value('is_number_learning_group'),true);
    assert.equal(value('get_number_learning_predict_param'),2);
  }
  assert.deepEqual(vm.errors,[]);
  assert.equal(vm.unknownBlocks.size,0);
});

test('number learning reporters survive source decompilation and recompilation', async () => {
  const { compileProject } = await import('@entropy/compiler');
  const { decompileProject } = await import('@entropy/decompiler');
  const source = `var answer1 = ""\nobject "cat":\n  when start:\n    answer1 = ai_number_class(1, 2)\n    if ai_number_group(1, 2, "a"):\n      answer1 = ai_number_value(1, 2, "a", "count")\n    end\n  end\nend\n`;
  const compiled = compileProject(source);
  assert.deepEqual(compiled.errors, []);
  const decoded = decompileProject(compiled.project as never, [], { inline: true });
  assert.match(decoded.source, /ai_number_class\(1, 2\)/);
  assert.match(decoded.source, /ai_number_group\(1, 2, "a"\)/);
  assert.match(decoded.source, /ai_number_value\(1, 2, "a", "count"\)/);
  assert.deepEqual(compileProject(decoded.source).errors, []);
});

test('stopping a pending number prediction prevents the old script from continuing after restart', async () => {
  const { Vm } = await import('@entropy/vm');
  const b = (id:string,type:string,params:unknown[]=[]) => ({id,type,params,statements:[]});
  const vm = new Vm();
  let release!: (value:Response)=>void;
  const gate = new Promise<Response>(resolve=> {release=resolve});
  vm.load({scenes:[{id:'s',name:'s'}],variables:[{id:'out',name:'out',value:'-'}],messages:[],functions:[],objects:[{id:'o',name:'o',scene:'s',entity:{},script:[[b('start','when_run_button_click'),b('set','set_variable',['out',b('predict','get_number_learning_predict_1',[null,0])])]]}],learning:{type:'number',url:'learning/models/u/m/1'}} as never);
  vm.numberLearning = new NumberLearning({type:'number',url:'learning/models/u/m/1'},(async()=>gate) as typeof fetch);
  vm.start();vm.tick();vm.stop();release(Response.json(model));
  await new Promise(resolve=>setTimeout(resolve,0));vm.tick();
  assert.equal(vm.variables[0]!.value,'-');
  vm.start();
  for(let i=0;i<30 && vm.variables[0]!.value==='-';i++){vm.tick();await new Promise(resolve=>setTimeout(resolve,0))}
  assert.equal(vm.variables[0]!.value,'a');
  assert.deepEqual(vm.errors,[]);
});

test('number learning dropdown fields are read as fields, not evaluated as input blocks', async () => {
  const { Vm } = await import('@entropy/vm');
  const b = (id:string,type:string,params:unknown[]=[]) => ({id,type,params,statements:[]});
  const vm = new Vm();
  const asBlock = b('literal','text',['a']);
  vm.load({scenes:[{id:'s',name:'s'}],variables:[{id:'out',name:'out',value:'-'}],messages:[],functions:[],objects:[{id:'o',name:'o',scene:'s',entity:{},script:[[b('start','when_run_button_click'),b('set','set_variable',['out',b('predict','is_number_learning_group_1',[null,0,asBlock])])]]}],learning:{type:'number',url:'learning/models/u/m/1'}} as never);
  vm.numberLearning = new NumberLearning({type:'number',url:'learning/models/u/m/1'},(async()=>Response.json(model)) as typeof fetch);
  vm.start();
  for(let i=0;i<30 && vm.variables[0]!.value==='-';i++){vm.tick();await new Promise(resolve=>setTimeout(resolve,0))}
  assert.equal(vm.variables[0]!.value,false);
  assert.deepEqual(vm.errors,[]);
});

test('numeric inputs use Entry parseFloat conversion while class dropdown comparison remains strict', async () => {
  const { Vm } = await import('@entropy/vm');
  const b = (id:string,type:string,params:unknown[]=[]) => ({id,type,params,statements:[]});
  const vm = new Vm();
  const numericModel: NumberModel = { data:[[0],[2],[4]], labels:[0,1,1], minVector:[0], maxVector:[4], neighbors:1, numLabels:2 };
  const input = b('input','text',['2tail']);
  vm.load({scenes:[{id:'s',name:'s'}],variables:[{id:'name',name:'name',value:'-'},{id:'match',name:'match',value:'-'}],messages:[],functions:[],objects:[{id:'o',name:'o',scene:'s',entity:{},script:[[b('start','when_run_button_click'),b('setName','set_variable',['name',b('predict','get_number_learning_predict_1',[null,input])]),b('setMatch','set_variable',['match',b('check','is_number_learning_group_1',[null,input,1])])]]}],learning:{type:'number',url:'learning/models/u/m/1'}} as never);
  vm.numberLearning = new NumberLearning({type:'number',url:'learning/models/u/m/1'},(async()=>Response.json(numericModel)) as typeof fetch);
  vm.start();
  for(let i=0;i<30 && vm.variables[1]!.value==='-';i++){vm.tick();await new Promise(resolve=>setTimeout(resolve,0))}
  assert.equal(vm.variables[0]!.value,'1');
  assert.equal(vm.variables[1]!.value,false);
  assert.deepEqual(vm.errors,[]);
});

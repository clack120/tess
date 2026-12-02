import test from 'node:test';
import assert from 'node:assert/strict';
import { DecisionTreeLearning } from '../packages/vm/src/runtime/decision-tree-learning.ts';
import { Table } from '../packages/vm/src/runtime/table.ts';
import { Vm } from '@entropy/vm';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';

const config = { type: 'decisionTree', isActive: true, url: 'learning/models/u/m/1', result: { accuracy: 0.42 },
  trainParam: { testRate: 0, maxDepth: 3, minNumSamples: 1 },
  tableData: { id: 't', fieldsInfo: [{}, {}], fields: ['x', 'class'], select: [[0], [1]] } };
const table = () => new Table('t', 't', ['x', 'class'], [[0, 'a'], [10, 'b'], ['invalid', 'skip']]);
const b = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });

test('training and stop match the Entry classifier and saved result', async () => {
  const tree = new DecisionTreeLearning(config);
  tree.setOption('maxDepth', 2);
  await tree.train([table()]);
  assert.equal(await tree.predict([9]), 'b');
  assert.deepEqual(tree.result!.confusionMatrix, [[0, 0], [0, 0]]);
  assert.ok(Number.isNaN(tree.result!.accuracy));
  assert.deepEqual([tree.result!.f1, tree.result!.precision, tree.result!.recall], [0, 0, 0]);
  assert.deepEqual(tree.result!.valueMap, { 1: 'a', 2: 'b' });
  const graph = JSON.parse(JSON.stringify(tree.result!.graphData));
  assert.deepEqual(graph.left.distribution, { data: [{ 0: 1 }], rows: 1, columns: 1 });
  assert.deepEqual(graph.right.distribution, { data: [{ 0: 0, 1: 1 }], rows: 1, columns: 2 });
  tree.reset();
  assert.deepEqual(tree.result, { accuracy: 0.42 });
  assert.equal(await tree.predict([9]), 'b');
  assert.equal(tree.isTrained(), true);
});

test('training reads the changed live table and validates the fields before training', async () => {
  const tree = new DecisionTreeLearning(config);
  await assert.rejects(tree.train([]), /표/);
  assert.equal(tree.isTrained(), true);
  const changed = table(); changed.replaceValue(2, 1, 20);
  await tree.train([changed]);
  assert.equal(await tree.predict([7]), 'a');
  assert.equal(await tree.predict([19]), 'b');
});

test('seeded training split and scores match Entry', async () => {
  const tree = new DecisionTreeLearning({ ...config, trainParam: { testRate: 0.5, maxDepth: 2, minNumSamples: 1 } });
  const random = Math.random;
  try {
    let seed = 1;
    Math.random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    await tree.train([new Table('t', 't', ['x', 'class'], [[0, 'a'], [2, 'a'], [4, 'a'], [6, 'b'], [8, 'b'], [10, 'b']])]);
  } finally { Math.random = random; }
  assert.deepEqual(tree.result!.confusionMatrix, [[1, 0], [1, 1]]);
  assert.deepEqual([tree.result!.accuracy, tree.result!.f1, tree.result!.precision, tree.result!.recall], [0.67, 0.75, 0.75, 0.75]);
  assert.equal(await tree.predict([9]), 'b');
});

test('an earlier model download can replace retraining, but a failed download cannot', async () => {
  for (const succeeds of [true, false]) {
    let release!: (response: Response) => void;
    const gate = new Promise<Response>(resolve => { release = resolve; });
    const tree = new DecisionTreeLearning(config, (async () => gate) as typeof fetch);
    const previous = tree.predict([9]);
    const observed = previous.catch(() => undefined);
    await tree.train([table()]);
    assert.equal(await tree.predict([9]), 'b');
    release(succeeds ? Response.json({ model: { root: { distribution: [[1]] } }, result: { valueMap: { 1: 'old' }, accuracy: 0.7 } })
      : new Response('', { status: 503 }));
    await observed;
    assert.equal(await tree.predict([9]), succeeds ? 'old' : 'b');
  }
});

test('retrain and option blocks run, preserve status and reset displayed metadata on stop', async () => {
  const vm = new Vm();
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [],
    variables: [{ id: 'out', name: 'out', value: '' }],
    tables: [{ id: 't', fields: ['x', 'class'], data: [[0, 'a'], [10, 'b']] }], learning: config,
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[b('start', 'when_run_button_click'),
      b('option', 'set_decisiontree_option', ['maxDepth', 2]), b('train', 'retrain_model'),
      b('answer', 'set_variable', ['out', b('predict', 'get_predict_1', [null, 9])])]] }] } as never);
  vm.start();
  for (let i = 0; i < 30 && !vm.variables[0]!.value; i++) { vm.tick(); await new Promise(resolve => setTimeout(resolve, 0)); }
  assert.equal(vm.variables[0]!.value, 'b');
  assert.equal(vm.ops.learningTrained(), true);
  assert.deepEqual(vm.errors, []); assert.equal(vm.unknownBlocks.size, 0);
  await vm.stop();
  assert.deepEqual(vm.decisionTreeLearning!.result, { accuracy: 0.42 });
  assert.equal(await vm.decisionTreeLearning!.predict([9]), 'b');
});

test('Entry does not await a rejected decision-tree train, so the next block still runs', async () => {
  const vm = new Vm();
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], tables: [], learning: config,
    variables: [{ id: 'out', name: 'out', value: 0 }], objects: [{ id: 'o', name: 'o', scene: 's', entity: {},
      script: [[b('start', 'when_run_button_click'), b('train', 'retrain_model'), b('answer', 'set_variable', ['out', 1])]] }] } as never);
  vm.start(); vm.tick(); await Promise.resolve(); vm.tick();
  assert.equal(Number(vm.variables[0]!.value), 1);
  assert.deepEqual(vm.errors, []);
});

test('decision-tree option and retraining survive ETP conversion', () => {
  const project = compileProject('object "cat":\n when start:\n  ai_decision_tree_set_option("maxDepth", 2)\n  ai_retrain()\n end\nend\n');
  assert.deepEqual(project.errors, []);
  const decoded = decompileProject(project.project as never, [], { inline: true });
  assert.match(decoded.source, /ai_decision_tree_set_option\("maxDepth", 2\)/);
  assert.match(decoded.source, /ai_retrain\(\)/);
  assert.deepEqual(compileProject(decoded.source).errors, []);
});

test('a malformed decision-tree option field is not evaluated as an input block', () => {
  const vm = new Vm();
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], tables: [], variables: [], learning: config,
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[b('start', 'when_run_button_click'),
      b('option', 'set_decisiontree_option', [b('nested', 'get_variable', ['missing']), 2])]] }] } as never);
  vm.start(); vm.tick();
  assert.deepEqual(vm.errors, []);
  assert.equal(vm.unknownBlocks.size, 0);
});

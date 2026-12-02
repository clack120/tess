import test from 'node:test';
import assert from 'node:assert/strict';
import { ClusterLearning } from '../packages/vm/src/runtime/cluster-learning.ts';
import { Vm } from '@entropy/vm';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { Table } from '../packages/vm/src/runtime/table.ts';
import { createOps } from '../packages/vm/src/runtime/ops.ts';

const learning = { type:'cluster', isActive:true, trainParam:{k:2,initialCentroids:'kmpp'}, result:{centroids:[[0,0],[10,10]]} };
test('cluster result uses squared distance, first on tie and Entry zero centroid behavior', () => {
  const cluster = new ClusterLearning(learning);
  assert.equal(cluster.predict([0,0]),1);
  assert.equal(cluster.predict([9,9]),2);
  assert.equal(cluster.predict([5,5]),1);
  assert.ok(Number.isNaN(cluster.centroid(1,0)));
  assert.equal(cluster.centroid(2,1),10);
  cluster.setOption('k',1); assert.equal(cluster.predict([9,9]),1);
  cluster.reset(); assert.equal(cluster.predict([9,9]),2);
});
test('cluster count defaults only when k is undefined', () => {
  const cluster = new ClusterLearning({ trainParam: { k: null } });
  assert.equal(cluster.count(), null);
  cluster.setOption('k', undefined);
  assert.equal(cluster.count(), 0);
});
test('cluster retraining reads live selected table values, filters invalid rows and resets', () => {
  const cluster = new ClusterLearning({ trainParam: { k: 2, initialCentroids: [[2], [12]] },
    table: { id: 't', fieldsInfo: [{}, {}], select: [[1]] }, result: { centroids: [[42], [43]] } });
  const table = new Table('t', 'data', ['unused', 'x'], [[0, 2], [0, 4], [0, 10], [0, 12], [0, 'bad']]);
  table.replaceValue(2, 2, 6);
  cluster.train([table]);
  assert.equal(cluster.centroid(1, 0), 4);
  assert.equal(cluster.centroid(2, 0), 11);
  assert.equal(cluster.predict([5]), 1);
  assert.equal(cluster.isTrained(), true);
  cluster.reset();
  assert.equal(cluster.centroid(1, 0), 42);
  assert.equal(cluster.centroid(2, 0), 43);
});

test('cluster random initialization reproduces seeded Entry centroids', () => {
  const rows = [[-8.132, 1], [0.1, 3], [3.53, 4], [7.7, 2], [10.25, 8]];
  const expected = { kmpp: [[5.39, 4.25], [-8.14, 1]], random: [[-8.14, 1], [5.39, 4.25]] };
  const random = Math.random;
  try {
    for (const method of ['kmpp', 'random'] as const) {
      let seed = 1;
      Math.random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
      const cluster = new ClusterLearning({ trainParam: { k: 2, initialCentroids: method },
        table: { id: 't', fieldsInfo: [{}, {}], select: [[0, 1]] } });
      cluster.train([new Table('t', 'data', ['x', 'y'], rows)]);
      assert.deepEqual(expected[method].map((_, i) => [cluster.centroid(i + 1, 0), cluster.centroid(i + 1, 1)]), expected[method]);
    }
  } finally { Math.random = random; }
});

test('cluster training status reflects failures after table validation', () => {
  const cluster = new ClusterLearning({ trainParam: { k: 1 }, table: { id: 't', fieldsInfo: [{}], select: [[0]] } });
  assert.throws(() => cluster.train([]));
  assert.equal(cluster.isTrained(), true);
  assert.throws(() => cluster.train([new Table('t', 'data', ['x'], [['bad']])]));
  assert.equal(cluster.isTrained(), false);
  cluster.reset();
  assert.equal(cluster.isTrained(), true);
});

test('cluster retrain block uses VM tables, yields before the next block, and stop restores saved centers', async () => {
  const block = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const vm = new Vm();
  vm.load({ scenes: [{ id: 's', name: 's' }], variables: [{ id: 'after', name: 'after', value: 0 }], messages: [], functions: [],
    learning: { type: 'cluster', isActive: true, url: 'learning/models/u/m/1',
      trainParam: { k: 1, initialCentroids: [[1]] }, tableData: { id: 't', fieldsInfo: [{}], select: [[0]] },
      result: { centroids: [[99]] } },
    tables: [{ id: 't', fields: { value: ['x'] }, data: [[2], [4]] }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: [[block('start', 'when_run_button_click'), block('train', 'retrain_model'), block('after', 'set_variable', ['after', 1])]] }],
  } as never);
  vm.tables[0]!.replaceValue(2, 1, 8);
  vm.start(); vm.tick();
  assert.equal(vm.unknownBlocks.size, 0);
  assert.deepEqual(vm.errors, []);
  assert.equal(createOps(vm).clusterCentroid(1, 0), 5);
  assert.equal(Number(vm.variables[0]!.value), 0);
  await Promise.resolve();
  vm.tick();
  assert.equal(Number(vm.variables[0]!.value), 1);
  vm.stop();
  assert.equal(createOps(vm).clusterCentroid(1, 0), 99);
});
test('cluster retrain rejects asynchronously and does not execute the following block', async () => {
  const block = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });
  const vm = new Vm();
  vm.load({ scenes: [{ id: 's', name: 's' }], variables: [{ id: 'after', name: 'after', value: 0 }], messages: [], functions: [],
    learning: { type: 'cluster', isActive: true, url: 'learning/models/u/m/1',
      trainParam: { k: 1 }, table: { id: 'missing', fieldsInfo: [{}], select: [[0]] }, result: { centroids: [[99]] } },
    tables: [], objects: [{ id: 'o', name: 'o', scene: 's', entity: {},
      script: [[block('start', 'when_run_button_click'), block('train', 'retrain_model'), block('after', 'set_variable', ['after', 1])]] },
    { id: 'other', name: 'other', scene: 's', entity: {}, script: [[block('other-start', 'when_run_button_click'),
      { ...block('loop', 'repeat_inf'), statements: [[block('move', 'move_x', [1])]] }]] }],
  } as never);
  let moves = 0;
  vm.ops.moveX = () => { moves++; };
  vm.start(); vm.tick();
  assert.equal(vm.errors.length, 0);
  assert.equal(moves, 1);
  await Promise.resolve();
  vm.tick();
  assert.equal(vm.errors.length, 1);
  assert.equal(vm.state, 'stop');
  assert.equal(moves, 1);
  assert.ok(vm.targets.every((target) => target.threads.length === 0));
  assert.equal(Number(vm.variables[0]!.value), 0);
});
test('cluster blocks execute and survive decompilation', async () => {
  const source = `project:\n learning_json ${JSON.stringify(JSON.stringify(learning))}\nend\nvar out = 0\nobject "cat":\n when start:\n  out = ai_cluster(9, 9)\n end\nend\n`;
  const compiled = compileProject(source); assert.deepEqual(compiled.errors, []);
  const decoded = decompileProject(compiled.project as never, [], {inline:true});
  const rebuilt = compileProject(decoded.source); assert.deepEqual(rebuilt.errors, []);
  const vm = new Vm(); vm.load(rebuilt.project as never); vm.start();
  for (let i=0; i<20 && vm.variables[0]!.value===0; i++) { vm.tick(); await new Promise(resolve=>setTimeout(resolve,0)); }
  assert.equal(vm.variables[0]!.value,2); assert.deepEqual(vm.errors,[]); assert.equal(vm.unknownBlocks.size,0);
});

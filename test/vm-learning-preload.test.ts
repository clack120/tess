import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@entropy/vm';

const numberModel = { data: [[0], [10]], labels: ['old-a', 'old-b'], minVector: [0], maxVector: [10], neighbors: 1, numLabels: 2 };
const treeModel = { model: { name: 'DTClassifier', root: { distribution: [[1]] } }, result: { valueMap: { 1: 'old' }, accuracy: 0.7 } };
const config = (type: 'number' | 'decisionTree', extra = {}) => ({ type, isActive: true, url: 'learning/models/u/m/1',
  trainParam: { neighbors: 1, testRate: 0, maxDepth: 2, minNumSamples: 1 },
  tableData: { id: 't', fieldsInfo: [{}, {}], fields: ['x', 'class'], select: [[0], [1]] }, ...extra });
function load(vm: Vm, learning: Record<string, unknown>) {
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [], objects: [],
    tables: [{ id: 't', fields: ['x', 'class'], data: [[0, 'new-a'], [10, 'new-b']] }], learning } as never);
}

for (const type of ['number', 'decisionTree'] as const) {
  test(`${type} requests a model at initialization, keeps it through stop, and replaces a retrained model on completion`, async () => {
    let release!: (response: Response) => void;
    const response = new Promise<Response>(resolve => { release = resolve; });
    const urls: string[] = [];
    const vm = new Vm({ modelFetcher: (async (url: string | URL | Request) => { urls.push(String(url)); return response; }) as typeof fetch });
    load(vm, config(type));
    assert.deepEqual(urls, ['https://playentry.org/uploads/learning/models/u/m/1/model.json']);
    const model = type === 'number' ? vm.numberLearning! : vm.decisionTreeLearning!;
    await assert.rejects(model.predict([9]), /아직 사용할 수 없습니다/);
    vm.start(); await vm.stop();
    assert.equal(urls.length, 1);
    if (type === 'number') vm.numberLearning!.train(vm.tables); else await vm.decisionTreeLearning!.train(vm.tables);
    assert.equal(type === 'number' ? (await vm.numberLearning!.predict([9]))[0]!.className : await vm.decisionTreeLearning!.predict([9]), 'new-b');
    release(Response.json(type === 'number' ? numberModel : treeModel));
    for (let i = 0; i < 20; i++) { await new Promise(resolve => setTimeout(resolve, 0));
      const value = type === 'number' ? (await vm.numberLearning!.predict([9]))[0]!.className : await vm.decisionTreeLearning!.predict([9]);
      if (value === (type === 'number' ? 'old-b' : 'old')) break;
    }
    assert.equal(type === 'number' ? (await vm.numberLearning!.predict([9]))[0]!.className : await vm.decisionTreeLearning!.predict([9]), type === 'number' ? 'old-b' : 'old');
    assert.equal(urls.length, 1);
  });

  test(`${type} failed initialization is not retried by stop or prediction, but retraining recovers`, async () => {
    let requests = 0;
    const vm = new Vm({ modelFetcher: (async () => { requests++; return new Response('', { status: 503 }); }) as typeof fetch });
    load(vm, config(type));
    await new Promise(resolve => setTimeout(resolve, 0));
    vm.start(); await vm.stop();
    const model = type === 'number' ? vm.numberLearning! : vm.decisionTreeLearning!;
    await assert.rejects(model.predict([9]), /아직 사용할 수 없습니다/);
    assert.equal(requests, 1);
    if (type === 'number') vm.numberLearning!.train(vm.tables); else await vm.decisionTreeLearning!.train(vm.tables);
    assert.equal(type === 'number' ? (await vm.numberLearning!.predict([9]))[0]!.className : await vm.decisionTreeLearning!.predict([9]), 'new-b');
  });

  test(`${type} initializes from the exact offline model URL without a remote request`, async () => {
    const urls: string[] = [];
    const vm = new Vm({ modelFetcher: (async (url: string | URL | Request) => { urls.push(String(url)); return Response.json(type === 'number' ? numberModel : treeModel); }) as typeof fetch });
    load(vm, config(type, { _entropyModelUrl: 'assets/learning/models/u/m/1/model.json' }));
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.deepEqual(urls, ['assets/learning/models/u/m/1/model.json']);
    assert.equal(type === 'number' ? (await vm.numberLearning!.predict([9]))[0]!.className : await vm.decisionTreeLearning!.predict([9]), type === 'number' ? 'old-b' : 'old');
  });

  test(`${type} does not request an inactive model or let an older project response replace a new model`, async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { release = resolve; });
    let requests = 0;
    const vm = new Vm({ modelFetcher: (async () => { requests++; return pending; }) as typeof fetch });
    load(vm, config(type, { isActive: false }));
    assert.equal(requests, 0);
    load(vm, config(type));
    assert.equal(requests, 1);
    const old = type === 'number' ? vm.numberLearning : vm.decisionTreeLearning;
    load(vm, config(type, { isActive: false }));
    release(Response.json(type === 'number' ? numberModel : treeModel));
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.equal(type === 'number' ? vm.numberLearning : vm.decisionTreeLearning, null);
    assert.ok(old);
    assert.equal(requests, 1);
  });
}

test('analysis mode loads number and decision tree metadata without requesting a model', () => {
  let requests = 0;
  const vm = new Vm({ preloadLearning: false, modelFetcher: (async () => { requests++; return new Response(); }) as typeof fetch });
  load(vm, config('number'));
  load(vm, config('decisionTree'));
  assert.equal(requests, 0);
  assert.ok(vm.decisionTreeLearning);
});

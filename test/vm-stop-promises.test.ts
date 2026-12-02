import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@entropy/vm';
import { TextLearning } from '../packages/vm/src/runtime/text-learning.ts';

const block = (type: string, params: unknown[] = []) => ({ type, params, statements: [] });
const model = { categories: { yes: true }, docCount: { yes: 1 }, totalDocuments: 1, vocabularySize: 1,
  wordCount: { yes: 1 }, wordFrequencyCount: { yes: { x: 1 } } };
const learning = { type: 'text', url: 'learning/models/u/m/1', labels: ['yes'] };

function setup(second = false) {
  let resolve!: () => void, reject!: (error: Error) => void;
  const gate = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
  const vm = new Vm({ textAnalyzer: async () => ({ analyze: () => [] }) });
  const scripts = [[block('when_run_button_click'), block('set_variable', ['v', 1]),
    block('insert_text_block_for_test', ['x']), block('set_variable', ['v', 2])]];
  if (second) scripts.push([block('when_run_button_click'), block('wait_second', [3])]);
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], learning,
    variables: [{ id: 'v', name: 'v', value: 0 }],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {}, script: scripts }] } as never);
  vm.textLearning = new TextLearning(learning, async () => { await gate; return { analyze: () => [] }; },
    (async () => Response.json(model)) as typeof fetch);
  vm.start(); vm.tick();
  return { vm, resolve, reject };
}

test('stop waits for a tracked text prediction before restoring the snapshot', async () => {
  const { vm, resolve } = setup();
  const stopped = vm.stop();
  assert.ok(stopped instanceof Promise);
  assert.equal(vm.state, 'stopping');
  assert.equal(Number(vm.variables[0]!.value), 1);
  vm.tick();
  assert.equal(Number(vm.variables[0]!.value), 1);
  resolve(); await stopped;
  assert.equal(vm.state, 'stop');
  assert.equal(Number(vm.variables[0]!.value), 0);
  assert.equal(vm.textLearning!.getResult().className, 'yes');
});

test('stop waits for read-aloud and a failed read does not fail the work', async () => {
  let reject!: (error: Error) => void;
  const reading = new Promise<void>((_, fail) => { reject = fail; });
  let speechStops = 0;
  const vm = new Vm({ speech: { speak: () => reading, stop: () => { speechStops++; }, pause() {}, resume() {} } as never });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [],
    objects: [{ id: 'o', name: 'o', scene: 's', entity: {},
      script: [[block('when_run_button_click'), block('read_text_wait_with_block', ['hello'])]] }] } as never);
  vm.start(); vm.tick();
  const stopped = vm.stop();
  assert.equal(vm.state, 'stopping');
  assert.equal(speechStops, 0);
  reject(new Error('speech unavailable'));
  await stopped;
  assert.equal(vm.state, 'stop');
  assert.equal(speechStops, 1);
  assert.deepEqual(vm.errors, []);
});

test('Entry registers only the last executor promise for an object tick', async () => {
  const { vm, resolve } = setup(true);
  assert.equal(vm.stop(), undefined);
  assert.equal(vm.state, 'stop');
  vm.start();
  resolve();
  for (let i = 0; i < 20 && !vm.textLearning!.getResult().className; i++) await new Promise(r => setTimeout(r, 0));
  assert.equal(vm.textLearning!.getResult().className, 'yes');
  assert.equal(vm.state, 'run');
});

test('rejected pending work completes stop without waiting forever', async () => {
  const { vm, reject } = setup();
  const stopped = vm.stop();
  reject(new Error('failed'));
  await stopped;
  assert.equal(vm.state, 'stop');
});

test('one rejected executor releases stop even when another remains pending', async () => {
  let reject!: (error: Error) => void;
  const never = new Promise<void>(() => {});
  const failed = new Promise<void>((_, fail) => { reject = fail; });
  let calls = 0;
  const vm = new Vm({ textAnalyzer: async () => ({ analyze: () => [] }) });
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], variables: [], learning,
    objects: ['a', 'b'].map(id => ({ id, name: id, scene: 's', entity: {},
      script: [[block('when_run_button_click'), block('insert_text_block_for_test', [id])]] })) } as never);
  vm.textLearning = new TextLearning(learning, async () => { await (++calls === 1 ? never : failed); return { analyze: () => [] }; },
    (async () => Response.json(model)) as typeof fetch);
  vm.start(); vm.tick();
  const stopped = vm.stop();
  assert.equal(vm.state, 'stopping');
  reject(new Error('failed'));
  await stopped;
  assert.equal(vm.state, 'stop');
  vm.forceStop();
});

test('direct restart while stopping is superseded by the pending stop', async () => {
  const { vm, resolve } = setup();
  const stopped = vm.stop();
  vm.start();
  assert.equal(vm.state, 'run');
  resolve(); await stopped;
  assert.equal(vm.state, 'stop');
});

test('forced disposal stops without waiting and old completion cannot stop a new run', async () => {
  const { vm, resolve } = setup();
  const stopped = vm.stop();
  vm.forceStop();
  vm.start();
  resolve(); await stopped;
  assert.equal(vm.state, 'run');
});

test('forced disposal releases a pending stop and cancels a queued restart', async () => {
  const { vm, resolve } = setup();
  vm.ops.restart();
  const stopped = vm.stop();
  vm.forceStop();
  await stopped;
  assert.equal(vm.state, 'stop');
  resolve();
  await Promise.resolve();
  assert.equal(vm.state, 'stop');
});

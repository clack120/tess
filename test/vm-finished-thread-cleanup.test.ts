import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { Vm } from '@entropy/vm';
import { Thread, type CompiledScript } from '../packages/vm/src/runtime/model.ts';

function runningVm() {
  const project = compileProject('object "actor":\n when start do\n end\nend').project!;
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(project as never); vm.start();
  const target = vm.targets[0]!;
  target.threads.length = 0;
  return { vm, target, template: target.scripts[0]! };
}

test('removing finished runs preserves order and exposes the current thread array to scripts', () => {
  const { vm, target, template } = runningVm();
  const order: string[] = [];
  const visible: string[][] = [];
  const script = (id: string, body: CompiledScript['body']): CompiledScript => ({ ...template, blockId: id, event: 'custom', body });
  const create = (id: string, done: boolean, body: CompiledScript['body'] = function* () {}): Thread => {
    const thread = new Thread(target, target.entity, script(id, body));
    thread.done = done;
    return thread;
  };
  const newScript = script('new', function* () { order.push('new'); });
  target.scripts = [newScript];
  const first = create('a', false, function* () {
    order.push('a');
    visible.push(target.threads.map(thread => thread.script.blockId));
    vm.fireEvent('custom');
  });
  const second = create('b', false, function* () {
    order.push('b');
    visible.push(target.threads.map(thread => thread.script.blockId));
  });
  const threads = target.threads;
  threads.push(create('dead1', true), create('dead2', true), first, create('dead3', true), create('dead4', true), second, create('dead5', true));
  vm.tick();
  assert.equal(target.threads, threads);
  assert.deepEqual(order, ['a', 'b', 'new']);
  assert.deepEqual(visible, [['a', 'dead3', 'dead4', 'b', 'dead5'], ['a', 'b', 'dead5', 'new']]);
  assert.deepEqual(threads.map(thread => thread.script.blockId), ['a', 'b', 'new']);
  vm.tick();
  assert.deepEqual(threads, []);
});

test('threads stopped by an earlier executor are removed before the next executor runs', () => {
  const { vm, target, template } = runningVm();
  const order: string[] = [];
  const make = (id: string, body: CompiledScript['body']) => new Thread(target, target.entity, { ...template, blockId: id, body });
  const stoppedA = make('stopped-a', function* () { order.push('unexpected-a'); });
  const stoppedB = make('stopped-b', function* () { order.push('unexpected-b'); });
  const stopper = make('stopper', function* () { order.push('stopper'); stoppedA.done = true; stoppedB.done = true; });
  const last = make('last', function* () { order.push('last'); assert.deepEqual(target.threads.map(thread => thread.script.blockId), ['stopper', 'last']); });
  target.threads.push(stopper, stoppedA, stoppedB, last);
  vm.tick();
  assert.deepEqual(order, ['stopper', 'last']);
});

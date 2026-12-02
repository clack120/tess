import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { Vm } from '@entropy/vm';

test('a failing engine timeout does not stop the work or prevent later timeouts', () => {
  const project = compileProject('object "actor":\n when start do\n end\nend').project!;
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(project as never);
  vm.start();
  const calls: string[] = [];
  const error = new Error('audio stop failed');
  vm.setTimeout(() => { calls.push('failed'); throw error; }, 0);
  vm.setTimeout(() => {
    calls.push('same frame');
    vm.setTimeout(() => { calls.push('nested immediate'); }, 0);
  }, 0);
  vm.setTimeout(() => { calls.push('later frame'); }, 50);
  const logs: unknown[][] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => { logs.push(args); };
  try {
    vm.advance(0);
    assert.deepEqual(calls, ['failed', 'same frame', 'nested immediate']);
    assert.equal(vm.state, 'run');
    assert.deepEqual(vm.errors, []);
    assert.deepEqual(logs, [['Engine setTimeout callback error', error]]);
    vm.advance(100);
    assert.deepEqual(calls, ['failed', 'same frame', 'nested immediate', 'later frame']);
    assert.equal(vm.state, 'run');
    assert.deepEqual(vm.errors, []);
  } finally {
    console.error = originalError;
    vm.stop();
  }
});

test('stopping cancels pending engine timeouts before the next run', () => {
  const project = compileProject('object "actor":\n when start do\n end\nend').project!;
  const vm = new Vm({ renderer: null, audio: null });
  vm.load(project as never);
  vm.start();
  let called = false;
  vm.setTimeout(() => { called = true; }, 50);
  vm.stop();
  vm.start();
  vm.advance(0);
  vm.advance(100);
  assert.equal(called, false);
  assert.equal(vm.state, 'run');
  vm.stop();
});

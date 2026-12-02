import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@entropy/vm';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';

const block = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });

test('send-and-wait in a condition starts receivers and returns a truthy scope', () => {
  const script = [
    [block('start', 'when_run_button_click'),
      block('condition', 'wait_until_true', [block('send', 'message_cast_wait', ['message'])]),
      block('continued', 'set_variable', ['continued', 1])],
    [block('receiver', 'when_message_cast', [null, 'message']),
      block('received', 'set_variable', ['received', 1]),
      block('delay', 'wait_second', [100]),
      block('finished', 'set_variable', ['finished', 1])],
  ];
  const vm = new Vm({ renderer: null, audio: null });
  vm.load({ scenes: [{ id: 'scene', name: 'scene' }],
    variables: ['continued', 'received', 'finished'].map(id => ({ id, name: id, value: 0 })),
    messages: [{ id: 'message', name: 'message' }], functions: [],
    objects: [{ id: 'actor', name: 'actor', scene: 'scene', script: JSON.stringify(script), entity: {} }],
  } as never);
  assert.equal(vm.unknownBlocks.has('message_cast_wait'), false);
  vm.start();
  vm.tick();
  const values = () => vm.variables.slice(0, 3).map(variable => Number(variable.value));
  assert.deepEqual(values(), [1, 1, 0]);
  assert.ok(vm.targets[0]!.threads.some(thread => thread.script.event === 'when_message_cast' && !thread.done));
});

test('a missing signal reports an error and stops the sending script', () => {
  for (const type of ['message_cast', 'message_cast_wait']) {
    const script = [[block('start', 'when_run_button_click'), block('send', type, ['missing']),
      block('after', 'set_variable', ['out', 1])]];
    const vm = new Vm({ renderer: null, audio: null });
    vm.load({ scenes: [{ id: 's', name: 'scene' }], variables: [{ id: 'out', name: 'out', value: 0 }],
      messages: [], functions: [], objects: [{ id: 'actor', name: 'actor', scene: 's', script: JSON.stringify(script), entity: {} }],
    } as never);
    vm.start(); vm.tick();
    assert.equal(vm.variables[0]!.value, 0, type);
    assert.equal(vm.errors[0]?.blockType, type);
    assert.match(vm.errors[0]?.message ?? '', /신호를 찾을 수 없습니다/);
  }
});

test('send-and-wait yields once even if no script receives the signal', () => {
  for (const kernel of [false, true]) {
    const vm = new Vm({ renderer: null, audio: null, kernel });
    vm.load({ scenes: [{ id: 's', name: 'scene' }], variables: [{ id: 'out', name: 'out', value: '' }],
      messages: [{ id: 'm', name: 'message' }], functions: [],
      objects: [{ id: 'actor', name: 'actor', scene: 's', entity: {}, script: [
        [block('start-a', 'when_run_button_click'), block('send', 'message_cast_wait', ['m']), block('a', 'set_variable', ['out', 'A'])],
        [block('start-b', 'when_run_button_click'), block('b', 'set_variable', ['out', 'B'])],
      ] }],
    } as never);
    vm.start(); vm.tick();
    assert.equal(vm.variables[0]!.value, 'B');
    vm.tick();
    assert.equal(vm.variables[0]!.value, 'A');
    assert.deepEqual(vm.errors, []);
  }
});

test('an unreceived signal wait keeps its scheduling after a source round trip', () => {
  const original = compileProject(`var out = ""
object "actor":
 when start do
  call "message"
  out = "A"
 end
 when start do
  out = "B"
 end
end`);
  assert.deepEqual(original.errors, []);
  const rebuilt = compileProject(decompileProject(original.project as never, [], { inline: true }).source);
  assert.deepEqual(rebuilt.errors, []);
  for (const project of [original.project!, rebuilt.project!]) {
    const vm = new Vm({ renderer: null, audio: null });
    vm.load(project as never); vm.start(); vm.tick();
    assert.equal(vm.variables.find(v => v.name === 'out')!.value, 'B');
    vm.tick();
    assert.equal(vm.variables.find(v => v.name === 'out')!.value, 'A');
  }
});

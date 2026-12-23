import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@entropy/vm';

const b = (type: string, params: unknown[] = [], statements: unknown[][] = []) => ({ type, params, statements });
const add = (id: string) => b('change_variable', [id, b('number', ['1'])]);
const stop = b('stop_repeat', [null]);
const next = b('continue_repeat', [null]);

// Expected values were read from EntryJS running the same blocks.
function run(script: unknown[], functions: unknown[][] = [], variables: unknown[] = []) {
  const vm = new Vm({ renderer: null, audio: null });
  vm.load({
    scenes: [{ id: 's', name: 's' }], messages: [],
    variables: [...['x', 'y', 'z'].map((id) => ({ id, name: id, value: 0 })), ...variables],
    functions: functions.map((body, at) => ({ id: `f${at}`, content: [[b('function_create', [b('function_field_label', ['f'])], [body])]] })),
    objects: [{ id: 'o', name: 'o', scene: 's', script: [[b('when_run_button_click'), ...script]], entity: {} }],
  } as never);
  vm.start();
  for (let i = 0; i < 6; i++) vm.tick();
  assert.deepEqual(vm.errors, []);
  return ['x', 'y', 'z'].map((id) => Number(vm.variables.find((variable) => variable.id === id)!.value));
}
const repeat = (body: unknown[]) => b('repeat_basic', [b('number', ['3'])], [body]);

test('a waiting block that holds a loop control runs the loop again at once', () => {
  for (const control of [stop, next]) {
    for (const wait of [b('hamsterlite_rest_for', [control]), b('wait_second', [control]),
      b('wait_until_true', [b('boolean_not', [null, control])])]) {
      assert.deepEqual(run([repeat([add('x'), wait, add('y')]), add('z')]), [3, 0, 1]);
    }
  }
});

test('a finished block that holds a loop control leaves the loop with its value', () => {
  assert.deepEqual(run([repeat([add('x'), b('set_variable', ['y', stop]), add('x')]), add('z')]), [1, 3, 1]);
  assert.deepEqual(run([repeat([add('x'), b('set_variable', ['y', next]), add('x')]), add('z')]), [1, 2, 1]);
});

test('a loop control outside loops leaves the outermost block', () => {
  const when = (body: unknown[]) => b('_if', [b('True')], [body]);
  for (const control of [stop, next]) {
    assert.deepEqual(run([add('x'), control, add('y'), add('z')]), [1, 1, 1]);
    assert.deepEqual(run([when([when([add('x'), control, add('y')]), add('y')]), add('z')]), [1, 0, 1]);
    assert.deepEqual(run([b('func_f0'), add('z')], [[when([add('x'), control]), add('y')]]), [1, 0, 1]);
  }
});

test('variables start as Entry reads their saved value', () => {
  const vm = new Vm({ renderer: null, audio: null });
  const saved = ['', null, '12', '1.50', 'word'];
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], objects: [],
    variables: saved.map((value, at) => ({ id: `v${at}`, name: `v${at}`, value, isRealTime: at === 0 })) } as never);
  assert.deepEqual(vm.variables.map((variable) => variable.value), [0, 0, 12, 1.5, 'word']);
});

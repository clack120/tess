import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@entropy/vm';

const b = (type: string, params: unknown[] = [], statements: unknown[][] = []) => ({ type, params, statements });
const add = (id: string) => b('change_variable', [id, b('number', ['1'])]);
const stop = b('stop_repeat', [null]);
const next = b('continue_repeat', [null]);

// Expected values were read from EntryJS running the same blocks.
function run(script: unknown[], functions: unknown[][] = [], options = {}) {
  const vm = new Vm({ renderer: null, audio: null, ...options });
  vm.load({
    scenes: [{ id: 's', name: 's' }], messages: [],
    variables: ['x', 'y', 'z'].map((id) => ({ id, name: id, value: 0 })),
    functions: functions.map((body, at) => ({ id: `f${at}`, content: [[b('function_create', [b('function_field_label', ['f'])], [body])]] })),
    objects: [{ id: 'o', name: 'o', scene: 's', script: [[b('when_run_button_click'), ...script]], entity: {} }],
  } as never);
  vm.start();
  for (let i = 0; i < 20; i++) vm.tick();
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

test('a loop control in a dropdown is not run', () => {
  const move = b('Talebot_Move', [next, next]);
  assert.deepEqual(run([repeat([repeat([add('x'), move]), add('y')]), add('z')]), [9, 3, 1]);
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

for (const options of [{}, { liveEditing: true }]) {
  test(`a control in a condition runs the body from the loop it popped to ${JSON.stringify(options)}`, () => {
    const by = (id: string, value: number) => b('change_variable', [id, b('number', [String(value)])]);
    const yes = b('True');
    const not = (value: unknown) => b('boolean_not', [null, value]);
    const both = (left: unknown, right: unknown) => b('calc_basic', [left, 'PLUS', right]);
    const when = (condition: unknown, body: unknown[]) => b('_if', [condition], [body]);
    const times = (count: unknown, body: unknown[]) => b('repeat_basic', [count], [body]);
    const until = (condition: unknown, body: unknown[], how = 'until') => b('repeat_while_true', [condition, how], [body]);
    const [two, three] = [b('number', ['2']), b('number', ['3'])];
    const x = by('x', 1), y = by('y', 1), z = by('z', 1);
    const cases: Array<[number[], unknown[], unknown[]?]> = [
      [[1, 0, 1], [when(stop, [x]), when(not(next), [y]), z]],
      [[1, 0, 1], [when(yes, [when(next, [x]), y]), z]],
      [[0, 0, 1], [when(yes, [when(not(stop), [x]), y]), z]],
      [[0, 0, 1], [when(yes, [when(next, []), y]), z]],
      [[1, 0, 1], [when(yes, [times(next, [x]), y]), z]],
      [[0, 3, 1], [times(three, [b('if_else', [not(next)], [[x], [y]]), by('x', 10)]), z]],
      [[3, 0, 1], [times(three, [until(not(stop), [x]), y]), z]],
      [[1, 1, 1], [times(three, [x, until(next, [y, stop, by('y', 10)], 'while'), by('x', 10)]), z]],
      [[2, 0, 2], [times(two, [b('func_f0'), z])], [when(next, [x]), y]],
      [[2, 0, 2], [times(two, [b('func_f0'), z])], [when(yes, [when(stop, [x]), y]), y]],
      [[3, 10, 1], [b('func_f0'), z], [times(three, [when(stop, [x]), y]), by('y', 10)]],
      // Every control pops one more level.
      [[1, 5, 1], [when(yes, [times(three, [x, b('set_variable', ['y', both(next, stop)]), by('x', 10)]), by('x', 100)]), z]],
      [[2, 2, 1], [times(two, [times(three, [x, when(both(stop, stop), [y]), by('x', 10)]), by('x', 100)]), z]],
      [[202, 4, 1], [times(two, [times(two, [times(two, [x, b('set_variable', ['y', both(next, next)])]), by('x', 10)]), by('x', 100)]), z]],
    ];
    cases.forEach(([expected, script, body], at) => {
      assert.deepEqual(run(script, body ? [body] : [], options), expected, `case ${at}`);
    });
  });
}

test('variables start as Entry reads their saved value', () => {
  const vm = new Vm({ renderer: null, audio: null });
  const saved = ['', null, '12', '1.50', 'word'];
  vm.load({ scenes: [{ id: 's', name: 's' }], messages: [], functions: [], objects: [],
    variables: saved.map((value, at) => ({ id: `v${at}`, name: `v${at}`, value, isRealTime: at === 0 })) } as never);
  assert.deepEqual(vm.variables.map((variable) => variable.value), [0, 0, 12, 1.5, 'word']);
});
